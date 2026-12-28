# SchoolVerse — Module 9: Student Attendance (built)

Source of truth: `../../GrowwPilot_Module_08_Student_Attendance_Management_PRD_v1.0_UX_Locked.pdf` · Depends on Modules 1–4 and 6 (Module 5 is not needed; Module 7 is not used).
Status: complete (Parts 1–4). Routes and screens: end of this file.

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
| Default rules | Late counts as 1, Half-day 0.5, Excused "not counted"; mark up to 1 day back; lock after 2 days; shortage line 75%, "getting close" within 5, "not enough data" under 10 days (`shared/attendance.ts`) | The school can change each one |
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

## Assumptions still open

1. One school per tenant, one set of attendance rules per campus per session.
2. The class teacher comes from Module 3; if a section has none, any of its teachers may take the daily register.
3. There is no holiday calendar yet, so Attendance keeps its own No-School Days (a day off in Module 6 is a cancellation).
4. Messages are only **queued** as events; sending them belongs to a later Communication module.
5. Excused days are "not counted" by default; each school can change that in its rules.
6. Seeded weights, times and the 75% shortage figure are examples; nothing is hard-coded as a board rule.

---

## Routes and screens

### Rules, registers and submit (backend)

Code: `backend/src/modules/attendance/` (`context`, `policy.service`, `roster`, `target`, `register.service`, `summary`, `today.service`, `delegation.service`, `access.service`, `attendanceService`, `register`), routes in `attendance.routes.ts`, contracts in `shared/attendance.ts` and `shared/schemas/attendance.ts`. Tests: `tests/attendance-registers.test.ts`.

| Area | What it does |
|---|---|
| Rules | `GET /attendance/policies?locationId&academicSessionId`, `PUT /attendance/policies/draft` (one draft per campus + session, `revision` guards it), `POST /attendance/policies/:id/publish { effectiveFrom, revision }`. The first version may start on any session day; a later one starts today or later and ends the one before. Registers keep the version they used (`policyId`). `GET /attendance/readiness` lists blockers and warnings with fix links. |
| No-School Days | `GET/POST /attendance/no-school-days`, `DELETE …/:id`. A day with submitted attendance is refused with the count (`NO_SCHOOL_DAY_HAS_REGISTERS`). |
| A teacher's day | `GET /attendance/me/today?date=`: the daily roll call of their section (or of a section with no class teacher where they teach), their held lessons (substitutes in, cancelled out), delegated classes, and earlier days still overdue inside the back-date limit. |
| Registers | `POST /attendance/registers/resolve { kind, date, sectionOfferingId \| timetableEntryId }` finds or makes the one register (`registerKey`); `GET /attendance/registers/:id`; `PUT …/:id/draft { expectedRevision, exceptions }` (exceptions only, never counted); `POST …/:id/submit { expectedRevision, rosterHash, marks, reason? }` with an `Idempotency-Key` header. Errors: `ROSTER_CHANGED` (names who was added or removed), `NOT_AUTHORIZED`, `OCCURRENCE_CANCELLED`, `ALREADY_SUBMITTED` (with the winner's register), `CUT_OFF_PASSED`, `REVISION_CONFLICT`, `NOT_A_SCHOOL_DAY`, `DATE_IN_FUTURE`, `REGISTER_LOCKED`, `WRONG_ATTENDANCE_MODE`. |
| Who marks | Daily: class teacher (or any teacher of a section with none). Period: the lesson's teacher that day (the substitute, not the original). `attendance:mark_any` (admin, Attendance Clerk bundle via `PUT /attendance/access/:userId`) marks any class at their campus, with a reason past the back-date limit. `POST/GET/DELETE /attendance/delegations` lets another teacher mark one class on one day ("Marked by X for Y"). Another campus or school is a 404. |
| Official result | Submit writes every mark, the roster snapshot, the history, the Day Summaries, the audit row and an outbox event in one transaction. Daily and Hybrid count the roll call only; Period counts the lessons held. Other modules read `attendanceService.getDayStatus / getStudentSummary`; a missing register is `NOT_SUBMITTED`, never absent. |
| Locking | A submitted register locks `lockAfterDays` after its date (on read and write, and `lockDueRegisters` for a job). |

### Setup and teacher marking (frontend)

Code: `frontend/src/features/attendance/` (`api.ts`, `help-copy.tsx`, `setup-page.tsx`, `today-page.tsx`, `register-page.tsx`, `next-class-card.tsx`). Tests: `src/features/attendance/__tests__/attendance.test.tsx` and `e2e/attendance.spec.ts` (runs in the first Playwright project, on the fresh seed).

| Screen | Route | Who | What it does |
|---|---|---|---|
| Attendance → Today | `/attendance/today` | Teachers with `attendance:mark` | The class to do now as a big card (**Take Attendance** / **Continue**), then Now, Due soon, Overdue (earlier days too) and Done (**View Register**). Substitute and "Asked to mark" badges. Plain states for nothing to mark, no school today, rules not published and no timetable, with a Fix button only for someone who can fix it. Admins and office staff are sent to the Attendance Log. |
| Attendance → Attendance Log | `/attendance/log?date=` | `attendance:mark_any` or `report:view` | Year, campus and day bar (opens on today). Every register expected that day, with Status, Class and Teacher filters, **Open Register** and bulk **Send Reminders**. It replaces **Mark Any Class** and the old All Registers tab. |
| Register | `/attendance/registers/:registerId` | `attendance:view` (marking needs the server's say-so) | Everyone starts as Present. Big **Present / Absent / Late** buttons with words, a **More** menu for Half-day, Excused and **Add Reason or Note**. Live counts, search, "New today" and "On approved leave" badges. Exceptions autosave ("Saved 09:31"); nothing is official until **Submit Attendance** → a confirm sheet with the counts. One Idempotency-Key per screen, so **Retry Submit** after a lost answer never makes a second register. Stale roster: who joined or left + **Refresh Roster** (marks kept). Someone else first: their register, read-only, with who and when. Submitted / locked: "Submitted 09:34 · 38 of 38 marked", "Marked by X for Y", and a pointer to a correction. |
| Attendance → Setup | `/attendance/setup` | `attendance:setup` | Year and campus bar, readiness list with Fix links, rules status. Cards: how attendance is taken (three radio cards), school days (same as the timetable, or chosen days), what counts as present (a full day / half a day / nothing / not counted), roll call due time, parent alerts, shortage line. **More Options**: days back, lock after, "getting close" margin, minimum days, same-day self-fix, per-class shortage lines. A **Sample Day** box follows the choices. **Save Draft** and **Publish Rules** (asks for a start date). Holidays are on their own page. |
| Attendance → Holidays | `/attendance/holidays` | `attendance:setup` | Year and campus bar, the holiday list, **Add Holiday** (one day or a run of days) and remove. Shown as "Holidays"; the API and data still say No-School Days. |
| Home | `/` | Teachers with `attendance:mark` | "Next class to mark" card (or "All your classes are marked for today"). |

### Operations, corrections, leave, numbers and reports (backend)

Code: `backend/src/modules/attendance/` (`calc`, `expected`, `alerts`, `operations.service`, `correction.service`, `leave.service`, `stats.service`, `parent.service`, `report.service`, `attendance.seed`), contracts in `shared/attendance.ts` and `shared/schemas/attendance.ts`. Tests: `tests/attendance-ops.test.ts`, `tests/attendance-calc.test.ts`.

| Area | What it does |
|---|---|
| Expected and Needs Attention | `GET /attendance/registers/expected?locationId&academicSessionId&date` (office: `mark_any` or `report:view`): one row per register the rules expect (Daily/Hybrid: each section with students; Period: each lesson, joined lessons once), state SUBMITTED / PENDING / MISSING / EXEMPT, the teachers, today's reminder, and the pulse. `GET /attendance/operations/attention` looks back 13 days and groups rows as MISSING, CORRECTIONS, LEAVE, ROSTER_CHANGED, ALERTS, UNUSUAL, each with cause, who, age, impact and next actions. Hybrid lessons are never expected. Unusual = at least 3 absent, a third of the class and twice the usual share. |
| Admin actions | `POST /attendance/operations/reminders { items: [target] }` (one per register per day; `{ done, skipped, message, items[] }` with a plain reason per skip). `POST /attendance/operations/not-held { target, reason }` and `DELETE …/not-held/:id` (refused once attendance is in). "Let someone else mark" uses delegations. |
| Corrections | `GET/POST /attendance/corrections`, `GET …/:id` (with mark history), `POST …/:id/approve`, `/reject { message }`, `/withdraw`. Same-day self-fix by the teacher who submitted approves itself when the rules allow; otherwise someone else with `correction:approve` decides (`SELF_APPROVAL_BLOCKED`, `CORRECTION_PENDING`, `MARK_CHANGED`, `REQUEST_DECIDED`). Approving writes a new mark revision, keeps the old one, rebuilds the day, audits before/after and, if a parent alert was due, marks it CORRECTED with one event. |
| Leave | Parent: `GET /attendance/parents/me/children/:studentId/leave-days?fromDate&toDate`, `GET/POST …/leave` (7 days back to 90 ahead, at most 31 days, half day only for one day; `LEAVE_OVERLAP`, `NO_SCHOOL_DAYS_IN_RANGE`), `POST …/leave/:id/withdraw`. Office (`leave:review`): `GET /attendance/leave`, `GET …/:id`, `POST …/:id/approve { dates? }` (APPROVED or PARTLY_APPROVED), `/reject { message }`. A submitted day gets a suggestion: `POST …/:id/apply { date }` (needs `correction:approve`; a LEAVE correction with the parent as requester, to Excused or Half-day) or `/keep-mark { date }`. |
| Numbers and shortage | `GET /attendance/students/:id/summary` and `/timeline` (office at their campus, a teacher for their own classes, else 404). Percent = attended ÷ counted to two places, N/A when nothing counts; "Present on X of Y school days"; completeness in days; shortage MEETS / APPROACHING / AT_RISK / NOT_ENOUGH_DATA from the exact share. Other modules: `attendanceService.getStudentStats`. |
| Parent alerts | Decided on submit and on correction: one per student per day, QUEUED for today's absences (and Late when the rules say so), SUPPRESSED for alerts switched off or an earlier day. Delivery is Communication's job (`attendance.alert.queued` / `attendance.alert.corrected` outbox events). |
| Parents and disputes | `GET /attendance/parents/me/children`, `…/:studentId/summary?month=` (today's status or "Waiting for the school", month calendar, numbers, leave), `GET/POST …/:studentId/disputes { date, message }` (submitted days in the last 30, one open per day). Office: `GET /attendance/disputes`, `POST …/:id/accept` (makes a correction for someone else to approve), `/decline { message }`. Medical reasons show to parents as a category only. |
| Reports | `GET /attendance/reports/:type?locationId&academicSessionId&from&to&…&format=json\|csv` for `today`, `student-statement`, `class-register` (≤ 31 days), `missing-submissions`, `shortage`, `leave`, `corrections`. Each names the rules versions, dates and an incomplete warning. CSV needs `report:export`, is stamped (time, time zone, rules) and audited (`attendance_report.exported`). Medical reasons and notes are blank without `sensitive_reason:view`. |
| Demo data | `npm run seed` (clean): Daily rules at Mohali from three weeks back, every roll call submitted (today too), a few absences, one pending correction from Priya (8-A) and one pending leave for Arjun from parent@. No alerts. The test and e2e seed has no attendance. |

### Operations, corrections, leave, parents and reports (frontend)

Code: `frontend/src/features/attendance/` (`operations-page.tsx`, `leave-page.tsx`, `reports-page.tsx`, `corrections.tsx`, `student-panel.tsx`, `bits.tsx` for day chips, numbers and the month calendar; wording in `help-copy.tsx`), `frontend/src/features/parent/parent-attendance-page.tsx`. Tests: `src/features/attendance/__tests__/attendance.test.tsx`, `src/features/parent/__tests__/parent.test.tsx` (attendance block), `e2e/attendance.spec.ts` (the whole story, desktop and phone screenshots).

| Screen | Route | Who | What it does |
|---|---|---|---|
| Attendance → Needs Attention | `/attendance/operations` | `attendance:mark_any` or `report:view` | Year, campus and day bar, then what needs you, grouped, with Problem, Class and Teacher filters and a side panel with the one-click fix. Leave requests and leave suggestions are not listed here: they are on Leave Requests. The number strip is on Reports (**Today in numbers**). |
| Register (submitted or locked) | `/attendance/registers/:registerId` | `attendance:correction:request` | **Request Correction** for the register or a student row (right mark, optional reason, why). A same-day fix by the teacher who submitted applies at once when the rules allow; otherwise it waits. "Correction requests" lists them with their state and **Withdraw**. |
| Attendance → Leave Requests | `/attendance/leave` | `attendance:leave:review` | Inbox with a status filter. A waiting request has one-click **Approve**; **Choose Days** opens a panel: every date in the range, No-School Days shown but not tickable, existing marks, other leave for the same child on the same days, **Approve Selected Days (n)** / **Approve All Days**, **Reject** (message needed). **Suggested changes** (Absent on an approved leave day) → **Apply** or **Keep Mark** (`correction:approve`). `?request=` keeps the open panel. |
| Attendance → Reports | `/attendance/reports` | `attendance:report:view` | Pick one of the seven reports; dates, class, section, student or teacher as each needs (`?type=&from=&to=&cls=&sec=&student=&emp=`). Shows the rules versions, the time zone, an "Incomplete data" warning and notes. **Download CSV** only with `report:export`; otherwise a line saying who to ask. |
| Student profile → Overview (and a teacher's short view) | `/students/:studentId` | `attendance:view`, server-scoped | Attendance card: percent or N/A with "Present on X of Y school days", shortage state, last school days, by subject (Period/Hybrid). **Open Statement**: day by day with marks and reasons. Hidden when the server says the viewer may not see it. |
| Parent → Attendance | `/parent/attendance?child=` | Parent login, own children | Child switcher; today ("Present · updated 09:34", or "Waiting for school to submit"); year so far with N/A; month calendar with letters and words; **Request Leave** (dates, full or half day for one day, why, note; shows "Covers N school days" and what is left out); my leave requests with **Withdraw**; **Report An Error** (from the button or by tapping a marked day) and the days asked about. |
