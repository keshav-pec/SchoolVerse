# SchoolVerse — Module 6: Timetable & Scheduling (built)

Source of truth: `../../School_ERP_Module_06_Timetable_Scheduling_PRD_v2.1_Functional_Parity_UX_Enhanced.pdf` · Depends on Modules 1–5 (not on Module 7).
Status: complete (Parts 1–6). Routes and screens: end of this file. Security checklist: `backend/docs/SECURITY_GATE.md` (timetable section). Contract for other modules: `backend/src/modules/timetable/CONTRACTS.md`.

**Goal:** the school sets up its week once (days, daily periods, periods each subject needs). SchoolVerse already knows the sections, subjects, teachers and rooms, so it **builds most of the timetable itself** (Smart Draft) or starts from last year's. The admin works only on the **exceptions**, then publishes. One-day changes (teacher absent, room closed, class cancelled) sit on the side and **never touch the weekly timetable**.

**Golden rules**
- **One clash checker.** Smart Draft, drag and drop, bulk actions, last-year copy and one-day changes all call it. No screen has its own clash logic.
- **Hard clashes are never saved.** A refused change gets a plain reason and better options. Softer problems save with a warning.
- **A stale screen never creates a hidden clash.** The server re-checks against fresh data on every save.
- **No re-typing.** Teachers come from Module 3, Home Classrooms from Module 5, students from Module 4. Entries store ids only.
- **Published never changes.** Change it through a **Revision** (a copy that becomes a new draft). One-day changes are dated **overrides**.
- **A free period is "nothing there".** No "free" rows are stored.
- **The computer suggests, the admin decides.** Publishing is always a button the admin presses.

## Words

| Shown | Meaning | Stored |
|---|---|---|
| Timetable Plan | One campus × one session | `timetable_plans` |
| Daily Periods | Bell schedule: periods, breaks, times | `bell_schedule_templates` + `_periods` |
| Subject Needs | Periods a week a subject needs in a class | `subject_schedule_requirements` |
| Lesson | One scheduled entry (who, what, where, when) | `timetable_entries` (+ `_sections`, `_faculty` claim rows) |
| Teaching Group | Students from many sections learning together | `teaching_groups` |
| Draft / Published / Revision | Version being built / version followed / copy of the published one | `timetable_versions` (`sourceVersionId`) |
| One-Day Change | A change for one date only | `timetable_overrides` |

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Code location | `backend/src/modules/timetable/`: setup services at the top, `engine/` (`snapshot`, `board`, `check` = the one checker, `build`, `rank`, `alternatives`, `coverage`, `workload`, `messages`, `effective`, `lite`), `schedule/` (`pipeline` = the one write path `runChange`, entries, versions, Smart Draft, last-year copy, attention, publish, overrides, absence, effective schedule, daily, reports, overview). Routes `timetable.routes`, `schedule.routes`, `ops.routes`. Contracts in `shared/timetable*.ts`. Frontend `features/timetable/` (`tabs/` setup, `schedule/` workspace, `ops/` publish and daily) | Flat folders instead of the planned eight |
| One plan per campus per session | `UNIQUE(tenantId, locationId, academicSessionId)` | Room clashes stay inside one plan |
| Time | API times are `"HH:MM"`; DTOs also return `startMin` / `endMin`. Dates are `YYYY-MM-DD` in the school time zone. Clashes compare **real time overlap**, not period names | Junior and Regular bells can differ |
| Daily Periods | The school default lives on the plan (`defaultBellScheduleId`); assignment rows are CLASS or SECTION only. Most specific wins (Section > Class > plan default); a weekday rule beats an all-days rule and takes those days from older weekday rules at the same level | Configure once |
| Subject Needs | Stored once per **Class**, plus real **Section** exceptions; the section value and its `source` are worked out | A new section needs no setup |
| Teacher | From Module 3 `SUBJECT_FACULTY` assignments effective on the date at this campus (section beats class). Two matches = "pick one", never a guess. Re-checked against Module 3 on every check | Zero re-entry |
| Room | General subjects use the section's Home Classroom; a subject that needs a room kind asks `spaceService`. With no Home Classroom the lesson is placed **without a room** (listed under Rooms); only a needed room kind that doesn't exist leaves lessons unplaced (`NO_ROOM_KIND`) | Zero re-entry |
| Students | Section size and subject choices read live from Module 4. Teaching Group members are worked out from subject choices; only hand-added members are stored | Never copied |
| Snapshot | Read fresh on every check and write (no cache keyed by `rev`, because upstream data changes without a `rev` bump) | Always true |
| Version safety | `rev` per version: a write locks the version, re-checks, and bumps `rev` only when something really changed. `isOpen` + partial unique index = one open version per plan. A partial unique index on (version, room, weekday, period) is the last net | No hidden clash |
| Checker modes | `RECURRING` for drafts; `ON_DATE` is `snap.onDate` (set by `loadSnapshot(…, { asOf })`). ON_DATE skips the weekly rules (WEEK_COUNT, MAX_PER_DAY, DOUBLE_PERIOD, BAND, weekly load, NOT_THIS_TEACHER, NOT_HOME_ROOM), treats any absence as `TEACHER_UNAVAILABLE` and any closure as room-blocking. RECURRING counts only closures and leave of **7+ days** | Same rules, same messages |
| Smart Draft | Deterministic, no randomness. Ties break on the item's label (e.g. "8-A Mathematics"), so two schools give the same week | PRD §53 |
| Permissions | `timetable:view`, `setup:manage`, `draft:create`, `entry:create|edit|delete`, `bulk:manage`, `smart_draft:run`, `conflict:override`, `review`, `publish`, `faculty_availability:manage`, `substitution:manage`, `override:manage`, `report:view`, `audit:view`. Faculty get `view` only. Bundles for Staff: `SCHEDULING_COORDINATOR` (all but publish, override, audit), `SUBSTITUTION_MANAGER`, `FRONT_OFFICE` | Capabilities, not roles |
| Draft visibility | Drafts are 404 for anyone with none of setup / draft / entry / smart-draft / review / publish (Faculty, Front Office, Substitution Manager read published versions only) | Drafts are admin-only |
| Other modules | Read the schedule only through `timetableService` (`getEffectiveSchedule`, `getEntryContext`, `isClassHeld`) and store `timetableEntryId` + `date` | No one rebuilds versions and overrides |

## The checker's rules

| Rule | Severity | Plain meaning | Override? |
|---|---|---|---|
| `TEACHER_BUSY` | Clash | Teacher already teaching then (also another campus's **published** timetable) | No |
| `SECTION_BUSY` / `ROOM_BUSY` | Clash | Section / room already used then | No |
| `STUDENT_BUSY` | Clash | A student would be in two groups, or a group and a class, at once | No |
| `TEACHER_UNAVAILABLE` | Clash | Availability or an absence says no | **Yes**, with a reason |
| `ROOM_UNAVAILABLE` | Clash | Room inactive, archived or blocked | No |
| `NOT_THIS_TEACHER` | Clash | No assignment for this section and subject | No (fix in Module 3) |
| `SUBJECT_NOT_OFFERED` / `WRONG_CAMPUS` | Clash | Subject not offered here / teacher, room or section from another campus | No |
| `ROOM_NOT_SUITABLE` | Clash | Subject needs a special room kind | **Yes**, with a reason |
| `PERIOD_NOT_TEACHING` / `BELL_MISMATCH` | Clash | Break or non-school day / combined sections on different bells | No |
| `ROOM_TOO_SMALL` | Warning (Clash when the plan's `capacityPolicy` is BLOCK) | Fewer seats than students | Clash: **Yes** |
| `WEEK_COUNT`, `MAX_PER_DAY`, `DOUBLE_PERIOD`, `TEACHER_LOAD`, `TEACHER_NOT_PREFERRED`, `BAND_NOT_PREFERRED`, `TRAVEL_TIME` | Warning | Count off, too often in a day, split double, heavy load, not preferred slot or band, can't reach another campus | — |
| `NOT_HOME_ROOM` | Info | General subject outside the Home Classroom | — |

Every issue is `{ rule, severity, message, who, when, overridable, fix? }`; all wording lives in `engine/messages.ts`. Overrides need `timetable:conflict:override` and a reason and are stored with a `signature` (they stop counting when the lesson changes). Double booking is never overridable.

## Simplifications versus the PRD

| PRD item | What we do | Later |
|---|---|---|
| Several plans per campus and session | One | Junior / Senior / shift plans |
| School holiday calendar | A day off is a **Cancellation** for the date | Calendar module |
| Board / school default subject counts | Class and Section level only | Board defaults |
| Teachers set their own availability | Admin only (permission exists) | Setting to allow it |
| Availability CSV | Bulk apply and copy from another teacher | CSV import |
| Smart Draft as a background job | Inside the request, 30-second limit (`SMART_DRAFT_TIME_LIMIT_MS`), `PARTIAL` when out of time, safe to re-run | Job queue, optimizer |
| Cross-campus teachers | Checked against other campuses' **published** timetables (clash) and transition time (warning) | Draft-to-draft |
| Exams, notifications, attendance, homework | Events to `outbox_events`; schedule service + contract only | Those modules |
| Recommendation / fix-this acceptance metrics | Not tracked (nothing records what was offered) | Tracking |

## Behaviour worth knowing

- **Plan and setup:** plans are allowed in DRAFT, PUBLISHED and ACTIVE sessions, not CLOSED / ARCHIVED (`SESSION_READ_ONLY`). Removing a day that has lessons is refused with a count ("12 lessons are on Saturday"). A plan blocks closing its session (academic hook on `'academic_session'`). Plan status stays DRAFT; only archive / restore exist. The period generator previews leftover minutes; breaks and lunch are never schedulable. Bell template names are unique case-insensitively. Changing a used period re-checks lessons (`registerPeriodUsage('timetable.period_in_use', …)`).
- **Subject Needs:** `apply-grade` writes class rows only; `copy-section` writes overrides only where they differ. Validation: the offering belongs to the class, min ≤ per week ≤ max, doubles × 2 ≤ per week, known suitability tags. A week total over the available periods is a warning only.
- **Teachers and groups:** teachers shown = FACULTY with a location assignment at the campus overlapping the plan dates (`loadPlanTeachers`). Availability stores exceptions only (bulk apply, copy). Workload: plan defaults (`employeeId: null`) and per-teacher rows (cleared fields delete the row). Group teacher status `OK | MISSING | PICK_ONE`; group health lists students in no group.
- **Readiness:** four areas (Classes & Subjects, Teachers, Rooms, Time) with fix links to `/timetable/setup?tab=week|periods|needs|availability|groups`, `/people`, `/spaces/allocation`, `/spaces`, `/academics`. Smart Draft is blocked only when Time isn't ready or there are no Subject Needs.
- **Safe editing:** every change is a list of ops (`create`, `update`, `move`, `delete`) through `runChange`: dry-run `POST /timetable/check` → save re-checks inside the transaction → clash is `409 TIMETABLE_CLASH` `{ blockers, warnings, alternatives, failed, canApply }` (up to 3 alternatives) → stale entry is `409 STALE_TIMETABLE` with the fresh entry. Sets (swap, multi-move, bulk) are checked together, `ALL_OR_NOTHING` or `APPLY_VALID`. `requestId` makes retries safe (accepting a last-year item uses `run-item:<id>`). Undo replays the reverse through the checker (`UNDO_NOT_POSSIBLE` when the slot was taken). Fixed lessons need `confirmUnlock`. Published versions refuse with `VERSION_PUBLISHED` + Create Revision.
- **Helpers:** `/slot-map` colours a whole week OK / Warning / Blocked; recommend-slots / room / faculty; available-faculty and available-spaces with reasons; **Fix This For Me** returns a base64url token `{ v: 1, versionId, label, ops[] }`, re-checked on apply; `explain-unplaced` works the reason out live with counts.
- **Last year's copy:** maps section (Module 2 clone mapping), subject, the **current** teacher, room and period. Clean lessons get new ids; the rest become `timetable_run_items` (`TEACHER_CHANGED`, `ROOM_PROBLEM`, `SUBJECT_CHANGED`, `SECTION_NOT_FOUND`, `PERIOD_NOT_FOUND`, `STILL_CLASHES`) to accept or dismiss, one by one or per group.
- **Smart Draft:** `FILL_GAPS` (keeps everything) or `START_FRESH` (needs `confirm`). Order: fixed → scarce rooms → doubles → teachers with few free slots → groups → big subjects → normal → activities, each into the best valid slot, with one repair step that may move a lesson made in the same run. Commits in one transaction at the starting `rev` (re-runs up to 3 times, then `SMART_DRAFT_BUSY`). The run row is written right after the commit.
- **Needs Attention:** Not Placed, Teachers, Rooms, Coverage, Workload, Last Year's Timetable, and **Changed Since You Scheduled** (health check: ended assignment, archived room, section switched off). Stable row ids (`unplaced:<key>`, `health:<entryId>:<rule>`, `item:<id>`).
- **Versions and publishing:** `DRAFT → READY → PUBLISHED`, discarded drafts kept. Validate reports clashes, warnings by rule, section completeness and empty sections (clashes carry `sectionOfferingId` / `teachingGroupId` so "Open" lands on the cell). Publish needs zero clashes (`PUBLISH_BLOCKED`, also for Mark Ready) and `acknowledgeWarnings` for warnings or unplaced periods (`ACKNOWLEDGE_REQUIRED`). `Draft N` becomes `Version N`. The new version gets `effectiveTo = plan.effectiveTo` and the earlier one ends the day before; a new version may start the same day as the running one but not before it (`EFFECTIVE_DATE_INVALID`). Phase (Upcoming / Active / Superseded) is worked out from dates. Publishing over one-day changes keeps them on unchanged lessons and cancels the rest (`movedOverrides` / `cancelledOverrides`). Revision = clone with new ids (`DRAFT_EXISTS` if a draft is open). Compare lists added, moved and removed lessons.
- **One-day changes:** substitute, room change, cancel, swap, subject change, special activity, combined class, always on a published lesson and a date from today, checked in ON_DATE mode. A new change of the same kind on a lesson + date replaces the older one; bulk uses `batchId = requestId`. Absence needs `planId` and lists affected lessons (impact is read-only); substitute and room recommendations are ranked with reasons. `checkDay` ignores clashes the lesson already had (a closed room doesn't stop naming a substitute). `GET /daily-schedule` takes `planId` or `locationId`.
- **Effective schedule:** session → published version for the date → weekday lessons → that date's overrides, each item marked `NORMAL`, `SUBSTITUTED`, `ROOM_CHANGED`, `CANCELLED`, `SWAPPED` or `CHANGED`. `GET /schedule/effective` takes section, teacher (`employeeId=me` for Faculty), room, group or student (`student:view`); a parent passes `assertParentCanAccess` (another child 404, any other target 403). Ranges up to 31 days.
- **Reports and overview:** `section-coverage`, `subject-coverage`, `teacher-workload`, `room-utilization`, `unplaced-requirements`, `conflict-overrides`, `substitution-history`, each naming its version and dates; CSV exports audited. The overview shows plan, phase, coverage, clashes, today's uncovered periods and the derivable UX numbers; `next` drives the main button.
- **UI:** Timetable group: Overview, Setup (tabs `week`, `periods`, `needs`, `availability`, `groups`; Save Needs button, teacher grid and workload autosave), Schedule, Needs Attention (badge), Daily Operations, Versions, Reports, Views; My Timetable for teachers (`/me/timetable`, plus a Today card on their home) and `/parent/timetable`. Guards: `RequireTimetableSetup`, `RequireTimetableSchedule` (`timetable:entry:edit`), `RequireTimetableAny`. Every workspace write goes through `useEditor().exec(label, run)` (one request id reused by Try Again, "Why Not Here?" with alternatives, unlock dialog, stale refresh, Undo stack of 20). Live refresh polls the version's `rev` (20 s + focus). With only a published version, Schedule shows it read-only with **Create Revision**. Daily tabs always say "The weekly timetable is not changed." Views, My Timetable and the parent page share `effective-view.tsx`. Wording in `features/timetable/help-copy.tsx`.
- **Seed:** only the clean `npm run seed` builds a timetable: Class VIII A/B/C (Maths 6, Science 5, SST 4, PE 2, Art 2) with the three existing Mohali teachers, other subjects at 0 periods, published from today with zero warnings. `seedDemo()` for tests and e2e has none.
- **E2E gotcha:** the people spec leaves Asha Verma as a second Maths teacher for VIII-A/B, so the Smart Draft spec first ends her assignments (`/academic-assignments/:id/end` with yesterday). Use `getByLabel('Day', { exact: true })`. Pick a section that has lessons (the first section is Nursery). Last-year acceptance is covered by a component test only (the seed has no previous published timetable).
- **Tests:** `timetable.test.ts` (setup), `timetable-engine.test.ts` (rules, editing, engine), `timetable-draft.test.ts` (last-year copy, Smart Draft), `timetable-ops.test.ts` (publish, one-day changes, service, reports, loose performance checks); helpers `scheduleSchool()` and `publishedSchool()` in `tests/helpers.ts`. Frontend `timetable`, `schedule`, `ops` tests; e2e `timetable.spec.ts`.

## Assumptions still open

1. One school per tenant and **one plan per campus per session**.
2. A teacher's availability starts as "available everywhere"; only the admin edits it.
3. A too-small room is a **warning** by default; a plan can switch to **Block**.
4. There is no holiday calendar; a day off is a cancellation for the day.
5. Published timetables are visible to Faculty at their campus and to a parent for their own child.
6. Smart Draft is a step-by-step method, not a guarantee. A well set-up school should see 80–90% or more placed, and every unplaced period says why.
7. Whole-school seeding needs about 15 more teachers and their payroll data, so the seed schedules Class VIII only.

---

## Routes and screens

Moved here from the README. New parts add theirs to this section.

### Timetable setup screens (Part 2)

Part 1 built the API (`/timetable-plans`, `/bell-schedules`, `/subject-schedule-requirements`, `/faculty-availability`, `/faculty-workload-rules`, `/teaching-groups`, `/timetable/access`). Part 2 adds the screens. The Schedule, Needs Attention and Daily Operations screens come in later parts.

| Route | Who | What |
|---|---|---|
| `/timetable` | School Admin, or Staff with the Scheduling Coordinator job | **Overview.** The year and campus bar, then "Timetable setup needs N actions" (or "Ready to build"), four tiles (Classes & Subjects, Teachers, Rooms, Time) and a fix button on every item. A campus with no plan sees one big **Create Timetable Plan** button. **Open Schedule** is switched off until Part 4. |
| `/timetable/setup?tab=` | same | Five tabs. The tab is kept in the address, so the fix buttons land on the right one. |

Tabs: **School Week** (school days as toggles, school hours, period length, breaks, optional assembly, a live preview of the day with a timeline, **Create Daily Periods**) · **Daily Periods** (timeline per set, inline time edits with a red reason when periods overlap, **Insert Period**, make a copy for Junior or Saturday, **Who uses which**: many classes in one save, optional day rule, one section can differ) · **Subject Needs** (pick a class, fill periods a week, special room, double periods, **More**; a live total line; a section shows "Using class default" until **Change For This Section**; Reset; **Copy To Other Sections**) · **Teacher Availability** (click a box to cycle Available, Not available, Prefers, Prefers not; saves by itself; **Apply To More Teachers**, **Copy From Teacher**; workload limits that show "Using school default (6)") · **Teaching Groups** (cards with member count, teacher source and a health badge; **Fix** lists students in no group; add by hand).

**Things that differ from the plan.** Teacher grid clicks and workload boxes save by themselves ("Saving…", "Saved"). Subject Needs uses a **Save Needs** button instead, because one wrong number would otherwise be sent before the total line is checked. Removing a school day is refused by the server with the list of lessons (a confirm dialog is not needed until lessons exist). Wording is in `frontend/src/features/timetable/help-copy.tsx`.

### Timetable lessons and the clash checker (Part 3, backend)

Code: `backend/src/modules/timetable/engine/` (the one clash checker), `schedule/` (services) and `schedule.routes.ts`.

| Area | What it does |
|---|---|
| Versions | `POST /timetable-plans/:id/versions` makes the one open Draft (`DRAFT_EXISTS` otherwise). Published versions refuse every edit with `VERSION_PUBLISHED` and a Create Revision hint. |
| Lessons | `POST /timetable-versions/:id/entries`, `PATCH`/`DELETE /timetable-entries/:id`, `POST …/:id/move` (with `swapWith`), `POST /timetable-entries/bulk` (`MOVE`, `CLEAR`, `MARK_FIXED`, `UNLOCK`, `SET_ROOM`, `DUPLICATE_TO`, `COPY_REQUIREMENTS`). Teacher and Home Classroom are filled in when left out. |
| Safe editing | Every write is checked on fresh data inside a transaction. A clash is `409 TIMETABLE_CLASH` with reasons and up to three options. Warnings are saved and listed. `expectedVersion` catches a stale screen (`STALE_TIMETABLE`), `requestId` makes a retry safe, `POST /timetable-changes/:id/undo` undoes through the same checker. |
| Dry runs | `POST /timetable/check`, `/slot-map`, `/recommend-slots`, `/recommend-room`, `/recommend-faculty`, `/conflicts/recommendations` (+ `POST /timetable-changes/apply`), `GET /timetable/available-faculty`, `/available-spaces`, `/explain-unplaced`. |
| Reads | `GET /timetable-versions/:id/grid?view=section\|teacher\|room\|group&id=`, `/changes?since=`, `/history`, `/health`, `/attention`. |
| Last year | `GET /timetable-plans/:id/previous-session`, `POST …/copy-previous-session` (`PREVIEW` or `COMMIT`), `POST /timetable-run-items/:id/accept`, `/dismiss`, `POST /timetable-run-items/accept-group`. |
| Smart Draft | `POST /timetable-versions/:id/smart-draft` (`FILL_GAPS` or `START_FRESH` with `confirm`). Deterministic; plans in memory, saves in one transaction, re-plans up to 3 times if someone edited meanwhile (`SMART_DRAFT_BUSY`), stops at 30 seconds with a `PARTIAL` run. |

### Scheduling workspace (Part 4, frontend)

Code: `frontend/src/features/timetable/schedule/` (`schedule-page`, `start`, `grid`, `rail`, `inspector`, `add-lesson`, `bulk`, `dialogs`, `pickers`, `editor`, `attention-page`, `attention-count`). Tests: `__tests__/schedule.test.tsx` (20) and the Playwright block in `e2e/timetable.spec.ts`.

| Route | Who | What |
|---|---|---|
| `/timetable/schedule` (`?view=section\|teacher\|room\|group&id=&entry=&focus=`) | School Admin, or Staff with the Scheduling Coordinator job (`timetable:entry:edit`) | With no draft: the **Start** page (Reuse Last Year, Prepare Smart Draft, Start Empty). With a draft: the weekly grid, Smart Rail (Left To Place, Needs Attention, Coverage) and the lesson inspector. Drag to move (slots turn green, amber or grey from the slot map), drop on a lesson to swap, Shift-click for several, **Add** on a free period, **Move To…** for touch and keyboard. Every change autosaves (Saving…, Saved, or Not saved yet with Try Again), has an Undo, and a clash opens **Why Not Here?** with better options. |
| `/timetable/start` | same | The Start page on its own; goes to the schedule once a draft exists. |
| `/timetable/attention` | same | Needs Attention: Not Placed (Place, Why?), Teachers, Rooms, Coverage, Workload (Fix This For Me), Changed Since You Scheduled, Last Year (Accept, Dismiss, Accept All N Teacher Changes). The sidebar badge shows the same total. |

### Publishing, one-day changes and reports (Part 5, backend)

Code: `backend/src/modules/timetable/schedule/` (`publish.service`, `override.service`, `absence.service`, `day`, `pick`, `effective.service`, `daily.service`, `report.service`, `overview.service`), `engine/effective.ts` and `engine/lite.ts`, routes in `ops.routes.ts`, seed in `timetable.seed.ts`. Tests: `tests/timetable-ops.test.ts` (20).

| Area | What it does |
|---|---|
| Versions | `POST /timetable-versions/:id/validate` (every lesson through the one checker, section completeness), `/mark-ready` (`timetable:review`, needs zero clashes, any edit sends it back to Draft), `/publish { effectiveFrom, acknowledgeWarnings }` (`timetable:publish`; `PUBLISH_BLOCKED` while a clash remains, `ACKNOWLEDGE_REQUIRED` for warnings or unplaced periods, counts stored), `/clone` (a Revision with new lesson ids; `DRAFT_EXISTS` while a draft is open), `/discard`, `GET …/compare?to=`. A future start date leaves the running timetable until the day before; the phase (Draft, Ready, Published, Upcoming, Superseded) is worked out from dates. |
| One-day changes | `POST /timetable-overrides` (`SUBSTITUTE_FACULTY`, `ROOM_CHANGE`, `CLASS_CANCELLED`, `PERIOD_SWAP`, `SUBJECT_CHANGE`, `SPECIAL_ACTIVITY`, `COMBINED_CLASS`), `PATCH`, `POST …/:id/cancel`, `POST /timetable-overrides/bulk-cancel` (a lesson list, a section, or the whole campus day), `GET /timetable-overrides?planId&date`. Each is judged by the same checker on the real date (`engine/check.ts` with `onDate`), inside a transaction that locks the plan. The weekly lessons are never touched. |
| Absence and cover | `POST /faculty-absence`, `/impact`, `/:id/cancel`, `GET /faculty-absence`; `POST /substitutions/recommend` (subject, then class, then section; free; light day; fewest covers this month) and `/bulk` (valid ones save, failures say why). |
| Room changes | `POST /room-changes/impact`, `/recommend`, `/apply`. A closed or taken room is never offered. |
| Reading | `GET /daily-schedule?planId\|locationId&date`, `GET /schedule/effective` (section, teacher or `me`, room, student, group; up to 31 days; a parent only for their own child), `GET /timetable/section\|teacher\|space\|teaching-group/:id`, `GET /timetable/reports/:type?planId&format=json\|csv` (7 reports; CSV is audited and spreadsheet-safe), `GET /timetable/overview?locationId`. |
| Drafts | Anyone without a building permission (Faculty, front office, substitution manager) gets a 404 for a draft version and sees published versions only. |

### Publishing, Daily Operations and the views (Part 6, frontend)

Code: `frontend/src/features/timetable/ops/` (`publish-page`, `versions-page`, `daily-page` with `substitutions-tab`, `rooms-tab`, `cancel-tab`, `exceptions-tab` and `change-dialog`, `views-page`, `reports-page`, `effective-view`, `today-card`, `api`), `features/me/my-timetable-page.tsx`, `features/parent/parent-timetable-page.tsx`. Tests: `features/timetable/__tests__/ops.test.tsx` (19) and the Part 6 block in `e2e/timetable.spec.ts`.

| Route | Who | What |
|---|---|---|
| `/timetable` (Overview) | School Admin, Scheduling Coordinator | Now shows the status line ("Version 1 · Published · from 1 Jul 2026"), placed %, clashes, warnings and Today. The main button follows the state: **Open Schedule**, **Review And Publish** or **Open Daily Operations**. |
| `/timetable/schedule` | same | With no draft the published timetable shows read-only under "This timetable is published. To change it, create a revision." with **Create Revision**. |
| `/timetable/versions` | `draft:create`, `review` or `publish` | Every version with its phase (Draft, Ready, Published, Upcoming, Superseded, Discarded), dates and who published it. **Create Revision** (or **Open Draft** while one exists), **Compare**, **Discard Draft**. |
| `/timetable/versions/:id/publish` | same | **Review And Publish**: "All 36 sections complete. 0 clashes. 6 warnings.", sections with bars, warnings by rule with **Open** and **Fix This For Me**, **What Changed** for a revision, **Starts on** (a later day says the current timetable keeps running), a tick for unplaced periods and warnings. **Publish** is off while a clash remains and says why. A coordinator sees **Mark Ready For Review** only. |
| `/timetable/daily` | `override:manage`, `substitution:manage` or `report:view` | **Daily Operations** for a chosen day. Tabs: Today's Exceptions (periods with no teacher, changes made, **Cancel Change**), Substitutions (Teacher Absent: periods at once, suggested teacher with reasons, **Apply Suggestions**, who failed and why), Room Changes, Cancellations & Swaps (a lesson, a class or the whole day, swap two periods, **More One-Day Changes**). Every tab says "The weekly timetable is not changed." |
| `/timetable/views` | `timetable:view` | Section, Teacher, Room or Teaching Group, week or day. Changes are marked (Substitute, Room changed, Cancelled, Swapped) with what was planned beside them. A teacher's and a room's free periods are listed. |
| `/timetable/reports` | `report:view` | The 7 reports as tables with a basis line and **Download CSV**. |
| `/me/timetable` | Faculty and Staff logins | **My Timetable**, Today first (free periods and cover marked), then the week. Read-only. A Today card is on the teacher's home page. |
| `/parent/timetable` | Parent | **Timetable** in the parent portal: child switcher, Today and Week, with notes such as "Mathematics today is taken by Meena Rao". |
