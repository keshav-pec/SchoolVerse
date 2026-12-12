# SchoolVerse — Module 9: Student Attendance (plan)

Source of truth: `../../GrowwPilot_Module_08_Student_Attendance_Management_PRD_v1.0_UX_Locked.pdf` · Depends on Modules 1–4 and 6 (Module 5 is not needed; Module 7 is not used).
Status: Parts 1–4 built (module complete). Four parts: **1 Backend · 2 Frontend · 3 Backend · 4 Frontend**.

**Goal:** a teacher opens "Today", sees the right class with every student already shown as **Present**, taps only the exceptions (Absent, Late …) and presses **Submit**. The admin sees only what is **missing, wrong or waiting**. Parents see their child's attendance and can ask for leave. SchoolVerse already knows the students, teachers and timetable, so nobody types a class, a roster or a date.

---

## Golden rules

- **Missing is not absent.** A register nobody submitted is "Not submitted". It never counts as an absence and never sends a message.
- **"All present" is only a suggestion on screen.** Nothing official is saved until the teacher presses Submit.
- **One class, one day, one register.** A second submit returns the first one. No duplicates, ever.
- **Submitted marks never change in place.** A change is a **correction**; the old mark stays in the history.
- **Leave never overwrites a mark.** An approved leave is a hint and a suggestion, not a silent edit.
- **No re-typing.** Students come from Module 4, teachers and lessons from Modules 3 and 6. Attendance stores ids only.
- **A percentage is worked out, never typed**, and always shows "X of Y days" next to it. No eligible days = **N/A**, never 0% or 100%.
- **The computer suggests, people decide.** No automatic penalties, no "can't sit the exam" decisions.

---

## Words

| Shown | Meaning | Stored |
|---|---|---|
| Attendance Rules | How a campus takes attendance this session | `attendance_policy_versions` |
| Register | One class's attendance for one day (daily) or one lesson (period) | `attendance_registers` |
| Mark | One student's status in a register | `attendance_marks` (+ `attendance_mark_history`) |
| Correction | A request to change a submitted mark | `attendance_corrections` |
| Leave Request | A parent asking for days off | `attendance_leave_requests` |
| Day Summary | One student's official result for one day | `attendance_daily_summaries` |
| No-School Day | Holiday or closure | `attendance_no_school_days` |

Statuses: **Present, Absent, Late, Half-day, Excused**. Reasons: Medical, Personal, School activity, Transport, Other.

---

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Code location | `backend/src/modules/attendance/`; contracts in `shared/attendance.ts`; frontend `features/attendance/`; parent screens in `features/parent/` | Same layout as Modules 4–7 |
| Database | MongoDB, transactions + unique indexes (the PRD says PostgreSQL) | One database for the app |
| Three ways to take attendance | **Daily** (one roll call a day), **Period** (one per lesson), **Hybrid** (daily roll call is the official one; lessons add subject detail only) | Schools differ; hybrid never counts twice |
| Rules scope | One set of rules per **campus + session**, versioned by start date. Registers remember the version they used. Only the shortage % can differ per class | Skips the full "school → section" tree |
| Who marks | Daily: the section's class teacher (Module 3), or any teacher of that section if none is named. Period: the lesson's teacher or that day's substitute from Module 6. Office staff with the clerk bundle can mark for anyone | The timetable already knows |
| Roster | Worked out live for the date from Module 4 (open enrollment + section on that date; Teaching Groups for group lessons). A **snapshot** is saved on submit | A new student never appears before joining |
| School days | Weekdays from the timetable plan (else Mon–Sat) minus **No-School Days** that Attendance keeps itself (there is no holiday calendar in the app). A lesson cancelled in Module 6 is not held | Missing registers are never false |
| Register life | `DRAFT → SUBMITTED → LOCKED`. "Missing", "Pending" and "Exempt" are worked out from dates, not stored | Same idea as Modules 2–7 |
| Drafts | Save only the **exceptions**; everyone else is implicitly Present until Submit | Tiny and safe |
| Safe submit | `Idempotency-Key` header + `expectedRevision` + `rosterHash`. Stale roster → `ROSTER_CHANGED` listing who was added or removed. Already submitted → the existing register comes back with `ALREADY_SUBMITTED` | Two devices, bad networks |
| Permissions | `attendance:view`, `mark`, `mark_any`, `setup`, `correction:request`, `correction:approve`, `leave:review`, `report:view`, `report:export`, `sensitive_reason:view`. Faculty: view, mark (own classes), correction request. Staff bundle **Attendance Clerk**. Admin: all | Capabilities, not new roles |
| Parents | Only through a live guardian link (`assertParentCanAccess`); another child is a 404 | Existing safety net |
| Other modules | Read attendance only through `attendanceService` (`getStudentSummary`, `getDayStatus`); it returns evidence and a shortage state, never "can take exam" | One source of truth |
| Audit and events | Every submit, correction and leave decision goes to the audit log and `outbox_events` | Messages are Communication's job later |

---

## Left out on purpose (simple first release)

| PRD item | What we do instead | Later |
|---|---|---|
| Full policy tree (school → location → grade → section → student) | One set per campus + session; per-class shortage % | Overrides |
| Hybrid with "period aggregation" as the official source | Hybrid always uses the daily roll call | Option |
| Offline queue, PWA, keyboard shortcuts, Hindi/Punjabi labels | Retry Submit on the same screen; drafts saved on the server | P1 |
| Rotating cycles, shifts, extra-class days | Not built | P1 |
| Medical documents and uploads | Not built; Medical reasons are restricted text | P1 |
| Board evidence packs, signed registers, intervention suggestions, digests, historical import | Not built; shortage list + CSV only | P1 |
| Escalation tiers | One reminder, then the admin queue | Tiers |
| PDF / XLSX export | CSV only | Later |
| Policy simulation | A change only affects registers from its start date | Later |

---

# Part 1 — Backend: Rules, Registers and Submit

**What it gives:** everything a teacher's screen needs: the right class today, the roster, drafts and a safe Submit.

**Build**

1. **Foundations.** Models and indexes for the collections above (tenant, school, campus and session on every row). Permissions and the Attendance Clerk bundle. Register with the module list, `attendanceService` shell and the dependency hooks (a campus with registers blocks closing its session).
2. **Attendance Rules.** Create and publish a version: mode (Daily / Period / Hybrid), school days, submit-by time, how many days back a teacher may mark (default 1), lock-after days (default 2), what each status counts as (Present 1, Late 1, Half-day 0.5, Excused "not counted" by default, changeable), shortage % (default 75, "approaching" margin 5, "not enough data" under 10 days), same-day self-correction on/off. A new version needs a start date; old registers keep theirs. A readiness check lists what is missing (no session, no timetable in Period mode …) with a fix link.
3. **No-School Days.** Add, list, remove. Adding a day that already has submitted registers is refused with the count.
4. **Today for a teacher.** `GET /attendance/me/today` returns current, next and overdue classes: daily register for their section, period registers from `timetableService` (substitutes included, cancelled lessons dropped). Each row says: student count, state (Up next / Ready / Draft / Submitted / Overdue), and why if it cannot be marked.
5. **Open a register.** `POST /attendance/registers/resolve` finds or creates the one register for a section + date (+ lesson) and returns roster (roll, name, badges: *New today*, *On approved leave*), saved exceptions, `rosterHash` and `revision`. Teacher scope is checked on the server.
6. **Draft.** `PUT /attendance/registers/:id/draft` saves exceptions only; safe to repeat; refuses a stale `revision`.
7. **Submit.** `POST /attendance/registers/:id/submit`: checks authority, school day, held lesson, cut-off and back-date rule, roster, valid statuses. Writes marks, roster snapshot, history and audit **in one transaction**. Returns counts (Present 35 · Absent 2 · Late 1), time and who. Errors are plain: `ROSTER_CHANGED`, `NOT_AUTHORIZED`, `OCCURRENCE_CANCELLED`, `ALREADY_SUBMITTED`, `CUT_OFF_PASSED`, `REVISION_CONFLICT`, `NOT_A_SCHOOL_DAY`.
8. **Marking for someone else.** An admin or clerk can mark any class (reason needed after the back-date limit). A **Let X Mark This Class** delegation (reason, date, class) lets another teacher mark when the class teacher is away. The register shows "Marked by X for Y".
9. **Locking.** A register becomes `LOCKED` after the lock-after days; locked and submitted registers refuse any edit (use a correction).

**Rules to keep**

- Draft rows are never counted, never sent, never in a report.
- A student with no open enrollment on that date is not in the roster, and cannot be marked.
- Two people submitting at once: one wins, the other gets the winner's register.

**Tests** (`attendance-registers.test.ts`, QA ids in titles)

- All-present submit makes one register and nothing else (ATT-FAC-01); retry with the same key makes no second one (ATT-FAC-02); two parallel submits, one wins (ATT-SEC-01).
- Draft is not official: a draft changes no summary (ATT-FAC-03).
- Missing register is not an absence (ATT-OPS-01); cancelled lesson makes no register (ATT-TT-01); substitute may mark, original teacher still audited (ATT-TT-02); a teacher of another class gets 403 (ATT-SEC-02); another campus or tenant gets 404 (ATT-SEC-03).
- Student joining today is not on earlier days (ATT-CALC-01); stale roster is refused and names the change (ATT-FAC-04).
- Holiday / not a school day refuses submit (ATT-CFG-01); cut-off and back-date rules (ATT-CFG-02); locked register refuses edits (ATT-LC-01).
- Hybrid: period marks never change the daily result (ATT-CALC-02).

**Part 1 is done when** a teacher can open, draft and submit a daily and a period register through the API, and the tests above pass (new file first, full backend suite once at the end, typecheck and lint, then Playwright once at the end).
Commit lines go at the end of the part for you to commit and push yourself.

---

# Part 2 — Frontend: Setup and Teacher Marking

**What it gives:** the one-minute teacher screen and the admin's rules screen.

**Build**

1. **Navigation.** New **Attendance** group: Today, Setup (Operations, Leave Requests and Reports come in Part 4). Faculty home page gets a "Next class to mark" card.
2. **Setup** (`/attendance/setup`, needs `attendance:setup`). One screen with a readiness list and "Fix" links, then plain cards: *How do you take attendance?* (three radio cards with examples), *School days and No-School Days*, *What counts as present?* (status table with the weights), *When must it be done?*, *Alerts to parents*, *Shortage warning*. Advanced items sit behind "More Options". A **Sample Day** box shows what happens to a missing, late and half-day student. Publish asks for a start date.
3. **Today** (`/attendance/today`, mobile first). A big card for the current class ("8-A · Maths · P2 · 38 students" and **Take Attendance**), the rest in one list ordered Now / Due soon / Overdue. Friendly states: nothing to mark, up next, substitute badge, already submitted (View Register), overdue with the reason, "ask your admin to publish the timetable".
4. **Register screen.** Header (class, date, who), a live summary rail, searchable roster, **big Present / Absent / Late buttons** with words (never colour only) and a small menu for Half-day, Excused and the reason. Note "All 38 are shown as Present. Mark the exceptions, then Submit." Sticky **Submit Attendance** button. Autosaves the exceptions and says "Saved 09:31". A short confirm sheet shows the counts before it posts. "Submitted 09:34 · 38 of 38 marked" only after the server says so. **Retry Submit** on a network error keeps the same key.
5. **When the server says no.** Stale roster shows who was added or removed with a **Refresh Roster** button; "already submitted by Meena at 09:20" shows the winner's register read-only; a locked register offers **Request Correction** (made in Part 4).
6. **Wording** in `features/attendance/help-copy.tsx`; all dropdowns are the themed `Combobox`; required stars, `TabIntro`, `HelpHeading`, Title Case buttons as in the other modules.

**Tests**

- Frontend (`attendance.test.tsx`, helper `renderAttendance`): everyone starts Present and nothing is sent until Submit (ATT-UX-01); marking one Absent updates the counts (ATT-FAC-05); retry after a failed submit reuses the key (ATT-FAC-06); stale-roster and already-submitted screens (ATT-FAC-07); setup validation and Sample Day (ATT-CFG-03); no-class and no-timetable messages (ATT-UX-02).
- Playwright (`e2e/attendance.spec.ts`, written now, run at the end of the part): admin saves rules → teacher marks one absent → submits → the register shows as submitted. Also a phone-sized screenshot of the register.

**Part 2 is done when** the whole flow above works in the browser on a phone-sized screen. Run the new test files while building, the full frontend suite and then Playwright once at the end. Commit lines at the end.

---

# Part 3 — Backend: Operations, Corrections, Leave, Numbers and Reports

**What it gives:** the admin's "what needs attention" list, safe changes, parent leave, the official percentages and reports.

**Build**

1. **Expected and missing registers.** Worked out from rules, school days, sections, the timetable and cancellations. "Missing" starts only after the submit-by time. `GET /attendance/operations/attention` groups: **Missing**, **Corrections**, **Leave**, **Roster changed**, **Alerts**, **Unusual** (a class with a sudden jump in absences — shown as information, never blame). Each row has cause, class, date, who, age, impact and a next action. `GET /attendance/registers/expected` gives the pulse numbers (expected / submitted / pending / exempt).
2. **Admin actions.** Remind selected teachers (one reminder per register per day), reassign or delegate a class, close a lesson that was never held. Bulk calls give a per-item result ("12 done, 2 skipped: reason").
3. **Corrections.** `POST /attendance/corrections` (register, student, new status, reason) → approve or reject by someone else (`correction:approve`). The original teacher's same-day correction approves itself when the rules allow. Approving writes a new mark revision, keeps the old one in history, rebuilds the day summary and writes one "correction" event if a parent was told Absent before. Reject changes nothing. Requester can withdraw.
4. **Leave.** Parent creates a request (child, dates, full or half day, category, short note); the server lists eligible school days and skips No-School Days. Reviewer approves all, **approves some days**, or rejects, with a message. Approving never edits a mark: future days show the student as *On approved leave* (proposed Excused) in the register; if the register was already submitted, the admin gets a one-click **Suggested Correction** instead. Overlapping or duplicate requests are refused.
5. **Official numbers.** `attendance_daily_summaries` are rebuilt from submitted registers and corrections only. Percentage = attended ÷ eligible × 100 using the version's weights; days before joining or after leaving are left out; no eligible days = **N/A**. Daily mode counts days; Period mode counts lessons held; Hybrid counts days and keeps a separate per-subject number. Every result carries "X of Y", the rules version and **completeness** ("9 of 10 registers in"); with gaps it shows a *confirmed* percentage and a warning, never a quietly higher one.
6. **Shortage.** Meets / Approaching / At risk / Not enough data, with the days behind it and the % used. It is a warning, not an exam decision.
7. **Parent alerts.** Only a submitted absence (or late) after the alert time creates an alert decision (QUEUED or SUPPRESSED with a reason: holiday, quiet hours, duplicate, draft, missing, class cancelled). One per student per day, not one per lesson. A correction from Absent to Present writes one correction event. Delivery is Communication's job; a failed message never touches attendance.
8. **Parent reads.** `/attendance/parents/me/children`, `…/children/:id/summary` (today's status or "Awaiting school submission", month calendar, X of Y, percent or N/A, pending leave) and `…/disputes` (ask the school to review a day; this never edits a mark and becomes a correction request if accepted). Reasons are shown to parents as categories only.
9. **Student timeline and reports.** `GET /attendance/students/:id/timeline` and `/summary` (permission-scoped). Reports, each naming rules version, dates and any incomplete warning: **Today**, **Student statement**, **Class register / monthly**, **Missing submissions** (teacher on-time record), **Shortage list**, **Leave**, **Corrections log**. CSV export needs `report:export`, is audited and stamped with time, time zone and version. Medical / free-text reasons are hidden without `sensitive_reason:view`.
10. **Seed.** The clean `npm run seed` gets the rules, a few weeks of submitted Class VIII registers with a couple of absences, one pending correction, one pending leave. It must show **no alerts**; the test seed keeps a few deliberate exceptions.

**Rules to keep**

- Everything is scoped to tenant, campus and the viewer's permissions; a parent's own child only.
- A correction, leave decision or export is always audited with who, when, before and after.
- Adding a No-School Day later never rewrites submitted days; it shows a count and leaves them for the admin to review.

**Tests** (`attendance-ops.test.ts`, `attendance-calc.test.ts`)

- Percentages: 18 present + 2 absent = 90%; with a half-day = 87.5%; excused not counted = 94.74%; no days = N/A (ATT-CALC-03 to 06).
- Missing register shows pending and the student is not absent (ATT-OPS-02); 40% missing makes the report say "incomplete" (ATT-CALC-07); cancelled lesson makes no reminder (ATT-OPS-03).
- Correction keeps the original and rebuilds the day (ATT-LC-02); rejected changes nothing (ATT-LC-03); one person cannot approve their own (ATT-LC-04); locked register only changes through a correction (ATT-LC-01).
- Leave: approve some days, holiday inside the range is skipped, approved leave never overwrites a submitted mark and offers a suggestion (ATT-LC-05 to 07).
- One alert per absent student; none for a draft, missing register or cancelled lesson; correction sends one message (ATT-NOT-01 to 04).
- Parent: another child is 404, no medical text, "Awaiting school submission" before submit (ATT-PAR-01 to 03). Export needs permission and is audited (ATT-REP-01). Another tenant is 404 (ATT-SEC-04).

**Part 3 is done when** the API tests pass: unusual cases (missing, late, half-day, leave, correction) produce correct, explained numbers. New files first; full backend suite, typecheck, lint, then Playwright once at the end. Commit lines at the end.

---

# Part 4 — Frontend: Operations, Leave, Parents and Reports

**What it gives:** the admin workspace, corrections and leave screens, the parent's attendance tab and the reports.

**Build**

1. **Operations** (`/attendance/operations`). A top bar with Session · Campus · Date, a small strip of numbers (Expected, Submitted, Pending, Corrections, Alerts) and the **Needs Attention** list grouped as in the API. Click a row: a side panel explains the problem, shows history and offers the one-click fix (**Send Reminder**, **Let Someone Else Mark**, **Open Register**, **Approve**). The list keeps its place and filters in the URL. Filters: campus, session, class, teacher, status, date. A second tab, **All Registers**, shows everything. Select several rows for **Send Reminders**; the result says what worked and what was skipped.
2. **Corrections.** **Request Correction** on any submitted register or student row (new status, reason). Admin sees requests in Operations, with old and new side by side, **Approve** / **Reject** with a message, and an audit history. Teachers see the state of their own requests.
3. **Leave Requests** (`/attendance/leave`). Inbox with one-click **Approve** for simple requests, and a panel for the rest: day-by-day tick boxes ("Approve Selected Days"), holidays marked, clashes with other requests, how many school days it affects. Suggested corrections from approved leave appear here as one-click **Apply**.
4. **Parent Attendance** (new tab in the parent area; child switcher for brothers and sisters). Today's status with time ("Present · updated 09:34", or "Waiting for school to submit"), month calendar, "Present on 18 of 20 school days · 90%" with plain explanation and N/A when there is nothing yet, **Request Leave** (dates, full/half day, category, note; shows how many school days it covers), my leave requests with their decisions, and **Report An Error** for a day.
5. **Student attendance panel** on the student profile (Overview): percentage with "X of Y", shortage state, recent days, **Open Statement**. Teachers see it only for their own classes.
6. **Reports** (`/attendance/reports`). Pick a report, filters (campus, session, dates, class, teacher), table with the "incomplete data" banner when needed, **Download CSV** (needs permission). Includes the **Shortage List** (Approaching and At Risk first, with the numbers behind each).
7. **Plain-language pass.** Every new screen follows the project's UX rules (short words, examples, red stars, `TabIntro`, "i" tips, dead ends that point to the fix, themed dropdowns, compact layout). No colour-only status. Text in `help-copy.tsx`.

**Tests**

- Frontend: attention list groups and opens the side panel with filters kept (ATT-OPS-04); bulk reminder shows partial results (ATT-OPS-05); correction request and approve/reject (ATT-LC-08); approve some days of leave (ATT-LC-09); parent tab shows Waiting / Present / N/A states and a sibling switch without leaking (ATT-PAR-04 to 06); leave form shows days covered (ATT-PAR-07); reports show incomplete warning and hide the export button without permission (ATT-REP-02, ATT-SEC-05).
- Playwright (updates `e2e/attendance.spec.ts`; run once at the end): a teacher submits with one absence → the parent sees it in the tab → the parent asks for leave → the admin approves two of three days → the teacher requests a correction → the admin approves it → the student statement and shortage list show the new numbers. Desktop and phone screenshots.

**Part 4 is done when** the full story above works for an admin, a teacher and a parent, with no confusing dead ends. New test files while building; the full frontend suite and then the full Playwright suite once at the end. Commit lines at the end.

---

## Assumptions still open

1. One school per tenant, one set of attendance rules per campus per session.
2. The class teacher comes from Module 3; if a section has none, any of its teachers may take the daily register.
3. There is no holiday calendar yet, so Attendance keeps its own No-School Days (a day off in Module 6 is a cancellation).
4. Messages are only **queued** as events; sending them belongs to a later Communication module.
5. Excused days are "not counted" by default; each school can change that in its rules.
6. Seeded weights, times and the 75% shortage figure are examples; nothing is hard-coded as a board rule.

---

## Routes and screens

Moved here from the README. New parts add theirs to this section.

### Student attendance: rules, registers and submit (Part 1, backend)

Code: `backend/src/modules/attendance/` (`context`, `policy.service`, `roster`, `target`, `register.service`, `summary`, `today.service`, `delegation.service`, `access.service`, `attendanceService`, `register`), routes in `attendance.routes.ts`, contracts in `shared/attendance.ts` and `shared/schemas/attendance.ts`. Tests: `tests/attendance-registers.test.ts` (22).

| Area | What it does |
|---|---|
| Rules | `GET /attendance/policies?locationId&academicSessionId`, `PUT /attendance/policies/draft` (one draft per campus + session, `revision` guards it), `POST /attendance/policies/:id/publish { effectiveFrom, revision }`. The first version may start on any session day; a later one starts today or later and ends the one before. Registers keep the version they used (`policyId`). `GET /attendance/readiness` lists blockers and warnings with fix links. |
| No-School Days | `GET/POST /attendance/no-school-days`, `DELETE …/:id`. A day with submitted attendance is refused with the count (`NO_SCHOOL_DAY_HAS_REGISTERS`). |
| A teacher's day | `GET /attendance/me/today?date=`: the daily roll call of their section (or of a section with no class teacher where they teach), their held lessons (substitutes in, cancelled out), delegated classes, and earlier days still overdue inside the back-date limit. |
| Registers | `POST /attendance/registers/resolve { kind, date, sectionOfferingId \| timetableEntryId }` finds or makes the one register (`registerKey`); `GET /attendance/registers/:id`; `PUT …/:id/draft { expectedRevision, exceptions }` (exceptions only, never counted); `POST …/:id/submit { expectedRevision, rosterHash, marks, reason? }` with an `Idempotency-Key` header. Errors: `ROSTER_CHANGED` (names who was added or removed), `NOT_AUTHORIZED`, `OCCURRENCE_CANCELLED`, `ALREADY_SUBMITTED` (with the winner's register), `CUT_OFF_PASSED`, `REVISION_CONFLICT`, `NOT_A_SCHOOL_DAY`, `DATE_IN_FUTURE`, `REGISTER_LOCKED`, `WRONG_ATTENDANCE_MODE`. |
| Who marks | Daily: class teacher (or any teacher of a section with none). Period: the lesson's teacher that day (the substitute, not the original). `attendance:mark_any` (admin, Attendance Clerk bundle via `PUT /attendance/access/:userId`) marks any class at their campus, with a reason past the back-date limit. `POST/GET/DELETE /attendance/delegations` lets another teacher mark one class on one day ("Marked by X for Y"). Another campus or school is a 404. |
| Official result | Submit writes every mark, the roster snapshot, the history, the Day Summaries, the audit row and an outbox event in one transaction. Daily and Hybrid count the roll call only; Period counts the lessons held. Other modules read `attendanceService.getDayStatus / getStudentSummary`; a missing register is `NOT_SUBMITTED`, never absent. |
| Locking | A submitted register locks `lockAfterDays` after its date (on read and write, and `lockDueRegisters` for a job). |

### Student attendance: setup and teacher marking (Part 2, frontend)

Code: `frontend/src/features/attendance/` (`api.ts`, `help-copy.tsx`, `setup-page.tsx`, `today-page.tsx`, `register-page.tsx`, `next-class-card.tsx`). Tests: `src/features/attendance/__tests__/attendance.test.tsx` (10) and `e2e/attendance.spec.ts` (runs in the first Playwright project, on the fresh seed).

| Screen | Route | Who | What it does |
|---|---|---|---|
| Attendance → Today | `/attendance/today` | `attendance:mark` or `mark_any` | The class to do now as a big card (**Take Attendance** / **Continue**), then Now, Due soon, Overdue (earlier days too) and Done (**View Register**). Substitute and "Asked to mark" badges. Plain states for nothing to mark, no school today, rules not published and no timetable, with a Fix button only for someone who can fix it. Admins and the Attendance Clerk also get **Mark Any Class** (campus, class, section, date → the daily roll call). |
| Register | `/attendance/registers/:registerId` | `attendance:view` (marking needs the server's say-so) | Everyone starts as Present. Big **Present / Absent / Late** buttons with words, a **More** menu for Half-day, Excused and **Add Reason or Note**. Live counts, search, "New today" and "On approved leave" badges. Exceptions autosave ("Saved 09:31"); nothing is official until **Submit Attendance** → a confirm sheet with the counts. One Idempotency-Key per screen, so **Retry Submit** after a lost answer never makes a second register. Stale roster: who joined or left + **Refresh Roster** (marks kept). Someone else first: their register, read-only, with who and when. Submitted / locked: "Submitted 09:34 · 38 of 38 marked", "Marked by X for Y", and a pointer to a correction. |
| Attendance → Setup | `/attendance/setup` | `attendance:setup` | Year and campus bar, readiness list with Fix links, rules status. Cards: how attendance is taken (three radio cards), school days (same as the timetable, or chosen days), what counts as present (a full day / half a day / nothing / not counted), roll call due time, parent alerts, shortage line. **More Options**: days back, lock after, "getting close" margin, minimum days, same-day self-fix, per-class shortage lines. A **Sample Day** box follows the choices. **Save Draft** and **Publish Rules** (asks for a start date). **No-School Days**: add a day or a run of days, remove one. |
| Home | `/` | Teachers with `attendance:mark` | "Next class to mark" card (or "All your classes are marked for today"). |

### Student attendance: operations, corrections, leave, numbers and reports (Part 3, backend)

Code: `backend/src/modules/attendance/` (`calc`, `expected`, `alerts`, `operations.service`, `correction.service`, `leave.service`, `stats.service`, `parent.service`, `report.service`, `attendance.seed`), contracts in `shared/attendance.ts` and `shared/schemas/attendance.ts`. Tests: `tests/attendance-ops.test.ts` (14), `tests/attendance-calc.test.ts` (13).

| Area | What it does |
|---|---|
| Expected and Needs Attention | `GET /attendance/registers/expected?locationId&academicSessionId&date` (office: `mark_any` or `report:view`): one row per register the rules expect (Daily/Hybrid: each section with students; Period: each lesson, joined lessons once), state SUBMITTED / PENDING / MISSING / EXEMPT, the teachers, today's reminder, and the pulse. `GET /attendance/operations/attention` looks back 13 days and groups rows as MISSING, CORRECTIONS, LEAVE, ROSTER_CHANGED, ALERTS, UNUSUAL, each with cause, who, age, impact and next actions. Hybrid lessons are never expected. Unusual = at least 3 absent, a third of the class and twice the usual share. |
| Admin actions | `POST /attendance/operations/reminders { items: [target] }` (one per register per day; `{ done, skipped, message, items[] }` with a plain reason per skip). `POST /attendance/operations/not-held { target, reason }` and `DELETE …/not-held/:id` (refused once attendance is in). "Let someone else mark" reuses Part 1's delegations. |
| Corrections | `GET/POST /attendance/corrections`, `GET …/:id` (with mark history), `POST …/:id/approve`, `/reject { message }`, `/withdraw`. Same-day self-fix by the teacher who submitted approves itself when the rules allow; otherwise someone else with `correction:approve` decides (`SELF_APPROVAL_BLOCKED`, `CORRECTION_PENDING`, `MARK_CHANGED`, `REQUEST_DECIDED`). Approving writes a new mark revision, keeps the old one, rebuilds the day, audits before/after and, if a parent alert was due, marks it CORRECTED with one event. |
| Leave | Parent: `GET /attendance/parents/me/children/:studentId/leave-days?fromDate&toDate`, `GET/POST …/leave` (7 days back to 90 ahead, at most 31 days, half day only for one day; `LEAVE_OVERLAP`, `NO_SCHOOL_DAYS_IN_RANGE`), `POST …/leave/:id/withdraw`. Office (`leave:review`): `GET /attendance/leave`, `GET …/:id`, `POST …/:id/approve { dates? }` (APPROVED or PARTLY_APPROVED), `/reject { message }`. A submitted day gets a suggestion: `POST …/:id/apply { date }` (needs `correction:approve`; a LEAVE correction with the parent as requester, to Excused or Half-day) or `/keep-mark { date }`. |
| Numbers and shortage | `GET /attendance/students/:id/summary` and `/timeline` (office at their campus, a teacher for their own classes, else 404). Percent = attended ÷ counted to two places, N/A when nothing counts; "Present on X of Y school days"; completeness in days; shortage MEETS / APPROACHING / AT_RISK / NOT_ENOUGH_DATA from the exact share. Other modules: `attendanceService.getStudentStats`. |
| Parent alerts | Decided on submit and on correction: one per student per day, QUEUED for today's absences (and Late when the rules say so), SUPPRESSED for alerts switched off or an earlier day. Delivery is Communication's job (`attendance.alert.queued` / `attendance.alert.corrected` outbox events). |
| Parents and disputes | `GET /attendance/parents/me/children`, `…/:studentId/summary?month=` (today's status or "Waiting for the school", month calendar, numbers, leave), `GET/POST …/:studentId/disputes { date, message }` (submitted days in the last 30, one open per day). Office: `GET /attendance/disputes`, `POST …/:id/accept` (makes a correction for someone else to approve), `/decline { message }`. Medical reasons show to parents as a category only. |
| Reports | `GET /attendance/reports/:type?locationId&academicSessionId&from&to&…&format=json\|csv` for `today`, `student-statement`, `class-register` (≤ 31 days), `missing-submissions`, `shortage`, `leave`, `corrections`. Each names the rules versions, dates and an incomplete warning. CSV needs `report:export`, is stamped (time, time zone, rules) and audited (`attendance_report.exported`). Medical reasons and notes are blank without `sensitive_reason:view`. |
| Demo data | `npm run seed` (clean): Daily rules at Mohali from three weeks back, every roll call submitted (today too), a few absences, one pending correction from Priya (8-A) and one pending leave for Arjun from parent@. No alerts. The test and e2e seed has no attendance. |

### Student attendance: operations, corrections, leave, parents and reports (Part 4, frontend)

Code: `frontend/src/features/attendance/` (`operations-page.tsx`, `leave-page.tsx`, `reports-page.tsx`, `corrections.tsx`, `student-panel.tsx`, `bits.tsx` for day chips, numbers and the month calendar; wording in `help-copy.tsx`), `frontend/src/features/parent/parent-attendance-page.tsx`. Tests: `src/features/attendance/__tests__/attendance.test.tsx` (17), `src/features/parent/__tests__/parent.test.tsx` (attendance block, 4), `e2e/attendance.spec.ts` (the whole story, desktop and phone screenshots).

| Screen | Route | Who | What it does |
|---|---|---|---|
| Attendance → Operations | `/attendance/operations` | `attendance:mark_any` or `report:view` | Year, campus and day bar; numbers strip (Expected, Submitted, Not due yet, Not submitted, Corrections, Leave, Messages). **Needs Attention**: rows grouped as the API sends them, filters for problem, class and teacher; a row opens a side panel with why it matters and the fix (**Send Reminder**, **Let Someone Else Mark**, **Open Register**, **Mark As Not Held**, correction **Approve** / **Reject**, parent request **Accept** / **Decline**, **Change To Excused** / **Keep Mark**, **Review Leave**). Tick rows → **Send Reminders**; the answer lists what was skipped and why. **All Registers** tab: every expected register of the day with its state, **Open Register** and bulk reminders. Tab, day, filters and the open row live in the URL (`tab`, `date`, `group`/`state`, `cls`, `teacher`, `row`). |
| Register (submitted or locked) | `/attendance/registers/:registerId` | `attendance:correction:request` | **Request Correction** for the register or a student row (right mark, optional reason, why). A same-day fix by the teacher who submitted applies at once when the rules allow; otherwise it waits. "Correction requests" lists them with their state and **Withdraw**. |
| Attendance → Leave Requests | `/attendance/leave` | `attendance:leave:review` | Inbox with a status filter. A waiting request has one-click **Approve**; **Choose Days** opens a panel: every date in the range, No-School Days shown but not tickable, existing marks, other leave for the same child on the same days, **Approve Selected Days (n)** / **Approve All Days**, **Reject** (message needed). **Suggested changes** (Absent on an approved leave day) → **Apply** or **Keep Mark** (`correction:approve`). `?request=` keeps the open panel. |
| Attendance → Reports | `/attendance/reports` | `attendance:report:view` | Pick one of the seven reports; dates, class, section, student or teacher as each needs (`?type=&from=&to=&cls=&sec=&student=&emp=`). Shows the rules versions, the time zone, an "Incomplete data" warning and notes. **Download CSV** only with `report:export`; otherwise a line saying who to ask. |
| Student profile → Overview (and a teacher's short view) | `/students/:studentId` | `attendance:view`, server-scoped | Attendance card: percent or N/A with "Present on X of Y school days", shortage state, last school days, by subject (Period/Hybrid). **Open Statement**: day by day with marks and reasons. Hidden when the server says the viewer may not see it. |
| Parent → Attendance | `/parent/attendance?child=` | Parent login, own children | Child switcher; today ("Present · updated 09:34", or "Waiting for school to submit"); year so far with N/A; month calendar with letters and words; **Request Leave** (dates, full or half day for one day, why, note; shows "Covers N school days" and what is left out); my leave requests with **Withdraw**; **Report An Error** (from the button or by tapping a marked day) and the days asked about. |

