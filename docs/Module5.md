# SchoolVerse — Module 5: Building, Floor & Room Setup (built)

Source of truth: `../../School_ERP_Module_05_Building_Floor_Room_Setup_PRD_v2.1_Functional_Parity_UX_Enhanced.pdf` · Depends on Modules 1–4 (section strength comes from Module 4).
Status: complete (Parts 1–4). Routes and screens: end of this file. Security checklist: `backend/docs/SECURITY_GATE.md` (campus-data section). Contract for other modules: `backend/src/modules/spaces/CONTRACTS.md`.

**Goal:** a school builds its campus **once** (Location → Building → Floor → Room), says what each room is and how many students fit, and SchoolVerse **suggests a Home Classroom for every section**. The admin accepts the normal cases and looks only at the exceptions. Other modules ask this module which rooms exist and whether one can be used.

**Golden rules**
- There is **one** room list, `physical_spaces`. Other modules store `physicalSpaceId` only.
- A room **inherits** its settings from its Space Type; the admin sets only exceptions.
- Renaming never creates a new room. Anything used in the past is **archived**, never deleted, and moving a used room is refused.
- A dated **availability block** is not the same as **Inactive**. A block never removes a Home Classroom.
- Home Classroom history is effective-dated: close old rows, make new ones.

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Code location | `backend/src/modules/spaces/`; frontend `features/spaces/` | Same layout as Module 4 |
| Name | `PhysicalSpace` in code, **Room** in the UI ("Space" for outdoor) | Plain words |
| Hierarchy | `buildings` → `floors` → `physical_spaces`. Indoor rooms need both; outdoor types need neither | PRD §6, §17 |
| Effective status | Stored per entity; a room is effectively unavailable when its floor or building is inactive. Children are never rewritten | PRD §7 |
| Inheritance | Final value = room override, else Space Type default. The API returns the value and its `source` (`TYPE_DEFAULT` / `OVERRIDE`) | "Customize only for exceptions" |
| Features and tags | Constants in `shared/spaces.ts`, not collections | Fixed lists |
| Section strength | Counted live from Module 4 open placements; never typed or copied | Zero re-entry |
| Home Classroom | `section_space_assignments`, effective-dated, stored status `ACTIVE` / `ENDED` / `CANCELLED`, phase worked out from dates, `effectiveTo: null` = until the session ends. Names use `HOME_ASSIGNMENT_STATUSES` / `endHomeClassroomSchema` (plain names clash with Module 3) | PRD §10 |
| Concurrency | `space_assignment_locks` rows (`ROOM:` / `SECTION:`) bumped inside each transaction: `prepareLocks()` (404s unknown ids, creates rows outside the transaction) then `takeLocks()` inside | Two admins can't take one room |
| Location scope | `space:edit` / `space:create` see every campus. Faculty (`space:view` only) see their assignments' campuses and only schedulable ACTIVE rooms. Another campus = 403 + `CROSS_SCOPE_DENIED`; another tenant = 404 | One rule |
| Timetable boundary | This module says which rooms are usable. Period booking belongs to Module 6 | PRD §16 |
| Other modules | Read rooms only through `spaceService` (`getSpaceContext`, `findAvailable`, `checkAvailability`, `getHomeClassroom`, plus the timetable helpers in `timetable-support.ts`) and add archive blockers with `registerSpaceDependency` | No second room list |

## Simplifications versus the PRD

| PRD item | What we do | Later |
|---|---|---|
| Room characteristic history table | Current type + audit and `space_change_log` | Full history |
| Shift Management | `shiftId` is an opaque optional string. No shift on either side = clash; two different named shifts may share a room | Shift module |
| Availability recurrence | Stored, not evaluated (one-off blocks only) | Recurring blocks |
| Proximity preferences | Same building is only a tie-breaker | Preferences UI |
| Import | CSV in one request, safe to retry | Excel, job queue |
| Domain events | Written to `outbox_events`, no broker | Message bus |
| Exams, Attendance, Assets, Maintenance, Visitor, Events | APIs and the dependency registry only | Built with those modules |

## Behaviour worth knowing

- **Permissions:** `space:view`, `create`, `edit`, `bulk_manage`, `archive`, `capacity:manage`, `features:manage`, `availability:manage`, `import`, `export`, `audit:view`, `section_assignment:manage`. School Admin has all; Faculty get `space:view`; Staff and Parent none.
- **Structure:** multi-floor quick add (Ground, First, Second in one call; floors named "Second", not "Second floor"), codes generated when missing, floors ordered by `floorNumber`. Hard delete only for an empty, never-used `DRAFT`.
- **Rooms:** codes unique per location (same room number allowed in two buildings). Physical, academic and exam capacity are separate (academic > physical is a warning). **Schedulable** and **Home Classroom eligible** are separate values; offices are never returned for scheduling.
- **Preview + commit pairs:** the room generator (101–110, retry-safe), duplicate floor (101–110 → 201–210), copy structure from another location (never copies assignments) and import. Bulk edit takes `dryRun`. Type conversion is `PATCH /physical-spaces/:id` with `spaceTypeId` + `confirm: true` (else `CONFIRMATION_REQUIRED` with a preview).
- **Availability:** blocks have a start and end; one ending more than a year away gets `USE_INACTIVE_FOR_INDEFINITE`. `availability-check` answers with reasons. Blocks never block an archive and never end an assignment.
- **Move and archive:** moving a room with any history is refused (`GUARDED_MOVE_REQUIRED`: "archive it and create a new one"). Archive **never errors** on dependencies: it returns 200 `{ archived: false, dependencies, suggestedReplacementId, actions }`. `suggestReplacement` skips rooms holding a live Home Classroom. `POST /physical-spaces/:id/replace`: `NOW` moves everything or nothing, then archives; `AFTER_SESSION` stores `archiveAfterDate` (the room stays usable until then).
- **Assignment validation** (one transaction): room ACTIVE and its parents effectively active, same location, eligible, no overlapping assignment (`ROOM_ALREADY_ASSIGNED`), valid section, session and dates. Allowed in DRAFT sessions, refused in CLOSED / ARCHIVED (`SESSION_READ_ONLY`). Too small gives `ROOM_TOO_SMALL` with `CHOOSE_LARGER_ROOM` / `KEEP_ROOM_ANYWAY` (`capacityOverride: { reason }`); Needs Attention flags it again only if the section grows. An active block is a warning only.
- **Recommendations:** whole list at once, biggest sections first, never one room for two sections. Last session's room first (continuity), then the smallest room that fits, then same building. A section whose room became unusable is offered a replacement (`replaceExisting`). Too big for every free room → review with the closest room. Bulk accept saves the valid items and returns the failures with reasons.
- **Rollover:** maps last session's sections to the new session's (Module 2 clone mapping). Rows are READY / REVIEW (archived room, changed capacity, missing section, room taken) / DONE; new rows start on the new session's start date. Only links are copied, never rooms.
- **Academic link:** a live Home Classroom blocks switching a section off in an ACTIVE session (academic dependency registry). `registerOfferingCleanup` removes rows when a DRAFT session, class or section is deleted.
- **Needs Attention:** Classroom Allocation, Capacity, Space Setup, Availability (block in the next 7 days on a Home Classroom), Hierarchy. Each row has a `fix` (`ASSIGN_ROOM`, `CHOOSE_LARGER_ROOM`, `SET_CAPACITY`, `REVIEW_BLOCK`, `FIX_HIERARCHY`).
- **Reports:** `space-inventory`, `classroom-allocation`, `sections-without-home-classroom`, `capacity-mismatch`, `schedulable-spaces`, `temporarily-unavailable`, `archived-spaces`, `setup-completeness` (JSON and CSV, exports audited).
- **Events** (`outbox_events`, same transaction): building, floor and room created / status / capacity changes, unavailable / available, and `section.home_classroom.assigned|changed|ended`.
- **Labels:** sections show as `8-A` (class display code + section code), not `VIII-A`.
- **Gotcha:** never `Promise.all` queries that share a `session` inside `withTransaction` (Mongo "start a new transaction at the active transaction number").
- **UI:** `/spaces` is one workspace: tree (Location → Building → Floor → Room), room table with multi-select bulk bar, and a room panel that is inline at ≥1280px and a Drawer below (tests get the drawer unless they stub `matchMedia` with `wideScreen()`). The selected room is `?room=<id>`. Inspector autosaves safe fields with Undo (`useAutosave`). Also Types, Imports, Classroom Allocation (Needs a look first, then Recommended), Rollover, Reports and Needs Attention. Faculty use the same `/spaces` page read-only ("Rooms"); `attention` and `types` need `space:edit`, `imports` needs `space:import`. Room picker pieces (`roomOptions`, `PickRoomDialog`, `useAssignFlow`) live in `features/spaces/room-picker.tsx`. Wording in `features/spaces/help-copy.tsx`.
- **Seed and e2e:** the default `seedDemo()` has no Home Classrooms and no oversized sections (the clean `npm run seed` adds Home Classrooms), so e2e specs create what they need (for example cut a room to 1 seat to make a section "too big"). Sidebar groups start collapsed after each login, so click the group before a link.
- **Tests:** `spaces.test.ts` (backend), `spaces.test.tsx` (frontend), `spaces.spec.ts` (e2e), plus the route matrix and classification test.

## Assumptions still open

1. One school per tenant. Rooms belong to a **Location**; the session only affects Home Classroom assignments.
2. Section strength = students with an open section placement (Module 4). Module 2 section capacity is not used for room fit.
3. Until Shift Management exists, two sections share a room only when both name different shifts.
4. A capacity override needs `space:section_assignment:manage` and a reason.
5. Timetable owns period-level room booking. Other future modules store `physicalSpaceId` only.

---

## Routes and screens

Moved here from the README. New parts add theirs to this section.

### Parts

| Part | Scope | Status |
|---|---|---|
| 1 | Buildings, floors, rooms, space types and inheritance, generators, copy and import, bulk edit, availability blocks, guarded move and assisted archive, location scope (API) | ✅ Done |
| 2 | Space Setup workspace: campus tree, quick building and floor setup, room generator, inline inspector with autosave and undo, bulk edit, room types, import and export, availability, assisted archive, first Needs Attention | ✅ Done |
| 3 | Home Classroom assignments with shift-aware overlap and concurrency protection, best-fit recommendations, bulk accept, rollover, availability and readiness APIs, Needs Attention, reports, domain events (API) | ✅ Done |
| 4 | Classroom Allocation, exception-first Rollover, full Needs Attention, assisted archive with replacement, Reports, My Classroom, e2e, campus-data security gate | ✅ Done |

### API routes

| Area | Routes |
|---|---|
| Buildings, floors, rooms (Module 5) | `GET`/`POST /locations/:id/buildings` · `GET /locations/:id/space-tree` · `/buildings/:id` (+ `/floors`, `/floors/bulk`) · `/floors/:id` (+ `/generate/preview`, `/generate`, `/duplicate-structure…`) · `GET`/`POST /physical-spaces` · `GET`/`PATCH /physical-spaces/:id` · `PATCH /physical-spaces/bulk` · `…/status` · `…/move` · `…/archive` · `…/dependencies` · `…/history` · `…/availability-blocks` · `GET /physical-spaces/export` · `/space-types` · `/space-imports` |
| Home Classrooms (Module 5) | `GET`/`POST /section-space-assignments` · `POST …/bulk` · `…/rollover/preview` · `…/rollover/commit` · `GET`/`PATCH …/:id` · `POST …/:id/end` · `…/:id/cancel` · `…/:id/replace` · `GET /sections/:id/home-classroom` · `POST /sections/home-classroom-recommendations` · `POST /physical-spaces/:id/replace` · `GET /spaces/attention` · `GET /spaces/my-classrooms` · `GET /spaces/reports/:type?format=json\|csv` · `GET /spaces/readiness` · `GET /physical-spaces/available` · `POST /physical-spaces/recommend` |

### Space Setup screens (Part 2)

| Route | Who | What |
|---|---|---|
| `/spaces` | School Admin (everything) · Faculty (**Rooms**, read-only) | One workspace. **Left:** the campus tree (Building → Floor, status dot and room count, search). **Middle:** the rooms of what you picked, with search, type, status and timetable filters. **Right:** the room panel (`?room=<id>`). Under 1280px the panel opens in a side drawer. |
| `/spaces/attention` | School Admin | **Needs Attention** for the campus and school year in the bar (since Part 4: five groups from the server, see below). A count badge sits in the sidebar. |
| `/spaces/types` | School Admin | Room types and their defaults. Changing a default says how many rooms use it. |
| `/spaces/imports`, `/spaces/imports/:importId` | School Admin | Upload a CSV (template download), match columns, review "N ready, M need attention" with the problems grouped and the fix for each, then import the ready rows. |

**Build Campus Structure** (side panel): step 1 adds a building and several floors at once ("Ground, First, Second"); step 2 is the Room Generator (range with optional prefix, or a list of names, with a live preview of the exact codes and clashes in red); **Copy A Floor** shifts numbers (101–110 → 201–210); **Outdoor** adds a playground or ground. An empty campus offers three cards: Build Campus Structure, Import Spreadsheet, Copy From Another Location.

**Room panel.** First: Name, Type, Seats for classes, Status, Home section. **More settings**: physical and exam capacity, features, "suitable for", can be timetabled, can be a home classroom. A value that comes from the type shows "from Standard Classroom" and **Customize**; only then is it editable, and "Use … default" goes back. Safe fields save when you leave them ("Saving…" → "Saved") with an **Undo** toast; if someone else changed the room the field says so and offers **Reload**. **More actions** holds Rename, Change Type (shows what changes first), Make Unavailable, Move Room (refused for a room with history, with an "Archive instead" button) and Archive (explains what depends on the room, never a raw error).

**Things that differ from the plan.** The year and campus bar is the Module 4 bar (same stored choice). Wording for these screens is in `frontend/src/features/spaces/help-copy.tsx`.

### Classroom screens (Part 4)

| Route | Who | What |
|---|---|---|
| `/spaces/allocation` | `space:section_assignment:manage` | Opens with a summary, never an empty table: "We found 35 sections and 34 eligible rooms. 32 are ready. 3 need your attention." **Suggestions** tab: **Accept N Recommended Assignments** (confirm, then done / failed with the reason for each, safe to run again), **Needs a look** first (reason in plain words, **Choose Larger Room**, **Keep Room Anyway** with a reason, **Pick Another Room**), **Recommended** collapsed with a short reason ("Same room as last year · Best fit") and a Review link. **Current Rooms** tab (`?tab=current`): Section → Room with History, **Replace Room** and **End Assignment**. `?section=<id>` opens that section's room picker (used by Needs Attention). A banner offers to carry forward when the next year has no Home Classrooms yet. |
| `/spaces/rollover` | `space:section_assignment:manage` | Pick From → To (defaults to the next year; `?from=&to=`). "32 of 35 mappings can be carried forward. 3 need a look." Exceptions first, grouped by reason, each with **Pick Another Room**; ready rows collapsed; **Carry Forward N Assignments** and a result card. Rooms are not copied, only the section-to-room links. |
| `/spaces/attention` | `space:edit` | Five groups from `GET /spaces/attention`: Classroom Allocation (**Assign Room** → allocation picker), Capacity (**Choose Larger Room** opens a picker with only rooms that fit), Space Setup (**Add Seats** → room panel), Availability (**Review Closure**) and Hierarchy (**Open Room**). Empty state: "Nothing needs attention". The sidebar badge is the same total. |
| `/spaces/reports` | `space:export` | The eight reports as tables, a search box and **Download CSV**. Allocation reports follow the school year in the bar. |
| `/` (home) | Faculty | **My Classroom** card: the room of each section the teacher teaches today, read-only, and the sections still without a room. |

**The room picker** (one component everywhere) lists rooms that can be picked first, best fit on top, with seats; the others are greyed out with the reason ("Taken by 8-B", "Under maintenance", "Not a classroom", "Floor or building closed"). When a room is too small the same **This room is too small** dialog opens everywhere, with **Choose Larger Room** (the free room we found) and **Keep Room Anyway** (asks for a reason). The Space Setup room panel links its **Home section** to Classroom Allocation, the room search also finds a room by the section that sits in it today ("8-A"), and the KPI strip adds **Recommended automatically** and **Setup completeness**. **Archive** of a used room now offers **Choose Replacement** (the suggested room is picked already; the sections move today, then the room is archived) and **Archive After Current Session**, and shows what moved.

**Things that differ from the plan.** Shifts have no field yet (an "i" card on Current Rooms explains why two sections cannot share a room). Part 4 added two read-only API pieces: `GET /spaces/my-classrooms` (Faculty "My Classroom") and room search by section in `GET /physical-spaces?q=`. History is per section; a carried-forward row says where it came from ("Carried forward from VIII-A").
