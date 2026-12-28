# SchoolVerse — Module 10: Exams, Marks & Report Cards (built)

Source of truth: `../../GrowwPilot_Module_09_Examination_Assessment_Report_Card_PRD_v1.0_UX_Locked.pdf` (the PRD calls it Module 09; in SchoolVerse it is Module 10 because Attendance is Module 9).
Depends on Modules 1–4, 5 (rooms), 6 (school days) and 9 (attendance numbers). Module 7 (Finance) is **never** used: fees never block an exam or a result.
Status: complete (Parts 1–6). Routes and screens: end of this file.

**Goal:** the admin sets up the school's exam rules once. The teacher opens **My Marks**, sees the right class and subject already filled in, types marks like in a spreadsheet and presses **Submit**. SchoolVerse adds everything up, shows what is missing, and builds the report cards. The admin only fixes problems, approves and releases. Parents see their child's date sheet, hall ticket and released report card, nothing else.

---

## Golden rules

- **Zero is a mark. Blank is not.** 0 means "scored zero". A blank cell is "Not entered" and blocks the result. Absent, Exempt and "Will take later" are their own statuses, never a hidden zero.
- **Rules are checked before they are used.** Weights must add up, grade bands must have no gaps or overlaps, and a second person approves the rules before any exam uses them.
- **No rule is hard-coded.** CBSE, ICSE, State Board or school-made: all are settings with a version number. Starter examples are labelled "Example: check with your board".
- **Theory and practical can each have their own pass mark.** Passing the total does not hide failing a part.
- **Exact sums, rounding only where the rules say.** Marks are added up exactly; rounding happens at the step the rules choose (by default only for display).
- **Nothing is released with a blocking problem.** Missing marks, unapproved sheets or stale results stop the release and say why.
- **Released marks and report cards never change in place.** A change is a **correction**: approved by someone else, recalculated, and released again as a new version. The old one stays in the history.
- **Grace marks and corrections need a second person and leave a trail.**
- **A supplementary exam never overwrites the first attempt.** Both are kept; the rules say which one counts.
- **Not everything needs a number.** Early years and co-scholastic areas can use levels and written comments with no total, no percentage and no rank.
- **Teachers see only their own classes and subjects. Parents see only their own child, and only what has been released.**
- **Attendance comes from Module 9.** Exams never count attendance themselves and never stop a child sitting an exam because of it; low attendance is shown for review only.
- **Fees never block anything.**
- **Promotion is a suggestion.** The exam result feeds Module 4's promotion screen; a person still confirms every move.
- **Rules start with safe defaults:** Absent = "result incomplete", Exempt shrinks the total, rounding only for display, grace off. The school can change each one.
- **Old results can be rebuilt exactly.** Each result remembers the rules version and the marks it used.
- **The computer suggests, people decide.** No automatic fails, no automatic grace, no automatic promotion, no automatic release.

---

## Words

| Shown | Meaning | Stored |
|---|---|---|
| Exam Rules | How a campus marks and grades this session: subjects' parts, grade scale, pass marks, how exams add up | `exam_rules` (versioned) |
| Part | One piece of a subject: Theory 80, Practical 20, Project, Oral … | inside `exam_rules` |
| Grade Scale | Bands such as A1 = 91–100 | inside `exam_rules` |
| Report Card Layout | What a report card shows and in what order | `exam_report_layouts` (versioned) |
| Exam | One exam event: "Half-Yearly 2026", "Unit Test 2" | `exams` |
| Student List | Who takes an exam in each section and subject, frozen when marks entry opens | `exam_candidates` |
| Date Sheet | Dates, times and rooms of each paper | `exam_sittings` (+ `exam_seats`, `exam_duties`) |
| Exam-Day Register | Who was present in an exam room | `exam_presence` |
| Marks Sheet | One section × one subject for one exam; columns are the parts | `exam_mark_sheets`, `exam_marks` (+ `exam_mark_history`) |
| Remarks | Class teacher's comments for the report card | cells of a Remarks sheet in `exam_marks` |
| Result | A student's worked-out totals, grades and outcome | `exam_result_runs`, `exam_results` |
| Grace Marks | Extra marks allowed by the rules, approved by someone else | `exam_grace` |
| Report Card | Frozen copy of the result in a layout, with a version number | `exam_report_cards` |
| Release | Making report cards visible to parents | `exam_releases` |
| Correction | A change to approved or released marks | `exam_corrections` |
| Result Query | A parent asking the school to check a result | `exam_queries` |

Mark statuses (what a cell can hold): **marks** (including 0), **blank** (not entered), **AB** Absent, **EX** Exempt (reason needed), **LT** Will take later, **NA** Not taking this subject (set by the system).
Result outcomes: **Pass**, **Not met**, **Incomplete**, **Not applicable**, **Needs review**, **Withheld**.

---

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Code location | `backend/src/modules/exams/`; contracts in `shared/exams.ts` and `shared/schemas/exams.ts`; frontend `features/exams/`; parent screens in `features/parent/` | Same layout as Modules 4–9 |
| Database | MongoDB with transactions and unique indexes (the PRD says PostgreSQL) | One database for the app |
| Numbers | Marks are saved as whole numbers of hundredths (64.5 → 6450), like money in paise. Totals and weights are worked out with exact fractions; rounding is done once, half-up, at the step the rules choose | No floating-point mistakes; same inputs always give the same answer |
| Rules scope | One set of Exam Rules per **campus + session**, with a section per class (or group of classes: "Apply to Classes 6–8"). Versioned: Draft → Approved (by someone else) → Active. An exam pins the version it started with | Skips the PRD's long scope tree |
| Starter rules | Three examples: **Marks + Internal (80/20)**, **Theory + Practical (70/30)**, **Grades and comments only (early years)**. Labelled "Example: check with your board"; a "Checked by / on" field shows "Needs review" until filled | Fast setup without claiming board compliance |
| Students | From `studentService.listStudentsForSection` on the exam's start date plus their subject choices; a student who does not take a subject is **NA**, never 0. The list freezes when marks entry opens; later joiners or leavers show as "List changed" for the admin to accept | One source of truth; no surprise rows |
| Who enters marks | The subject teacher of that section from Module 3 (`SUBJECT_FACULTY`); remarks and co-scholastic by the `CLASS_TEACHER`. Admin can hand a sheet to someone else (reason, audited) | The app already knows |
| One sheet per section × subject | Columns are the parts (Theory /80, Internal /20). One teacher per sheet | Matches how teachers work |
| Who approves | Marks sheets: `exam:marks:review`, never the teacher who entered them. Rules, results, grace and corrections: someone other than the person who prepared them (`SELF_APPROVAL_BLOCKED`). The seed's `approver@` is the second person | Maker-checker without new roles |
| Permissions | `exam:view`, `setup`, `plan`, `marks:enter`, `marks:review`, `result:approve`, `result:release`, `correct`, `report:view`, `report:export`, `sensitive:view`. Faculty: view, marks:enter (own sheets). Staff bundle **Exam Office**: plan, presence, print. Admin: all | Capabilities, not new roles (same as Module 9) |
| Rooms | Only `physicalSpaceId`, checked through `spaceService` (`findAvailable`, `checkAvailability`, `recommendRooms` with `EXAM`). No exam room list | CODEMAP rule |
| School days | `timetableService.getSchoolDays` warns when a paper falls on a non-school day | Reuse |
| Attendance | `attendanceService.getStudentStats` for the report card block and an "attendance low: review" flag. Never excludes a student by itself | Module 9 is the source |
| Promotion | Module 10 gives Module 4 the year's outcome (`examService.getAnnualOutcome`). Module 4's promotion run adds "Exam result: Not met / Incomplete" as a review reason. Module 4 still does the move | No enrollment writes here |
| Report card file | The report card is an HTML page (print-friendly, A4) plus a simple server PDF from the same frozen data, built the way the TC PDF is built today | No heavy PDF stack |
| Calculation | Runs straight away for one exam and one class or section (schools are small). Same inputs → same result (input hash); stale results cannot be released | Simple; a background job only if it gets slow |
| Messages | Outbox events only (`exam.datesheet.published`, `exam.results.released`, `exam.report.revised` …), no marks inside. Sending is Communication's job later | Same as Module 9 |
| Audit | Every approve, return, release, grace, correction and export is audited with who, when, before and after | Append-only |

---

## Left out on purpose (simple first release)

| PRD item | What we do instead | Later |
|---|---|---|
| Board exports, external board results, board connectors | Not built. Report cards say "School assessment" | P1/P2 |
| Automatic date-sheet solver, drag-and-drop calendar | List and grid editing with clash checks | P1 |
| Exam blocks pushed into the timetable (Module 6) | Date sheet lives in Exams only | Later |
| Seating optimiser, script custody, scanning | Simple fill by roll number with optional mixing of classes | P1 |
| Accommodations beyond extra time | Extra time (minutes) with a private note only | Later |
| Two examiners per paper, blind marking, statistical moderation | One teacher per sheet; grace marks with a cap | P1 |
| Offline marks entry | Autosave; Submit blocked until everything is saved | P1 |
| Drag-and-drop report card builder, Hindi fonts, QR verification, e-signature | Three layouts with show/hide blocks; signature as text or a picture | P1 |
| Scheduled release, partial-release wording packs | Release now, for chosen classes, sections or students | Later |
| Ranks, cohort analytics, question bank, item analysis | Not built; ranks off | P1 |
| Historical marks import | Not built | Later |
| Fees for rechecking | Not built | Later |

---

## Assumptions still open

1. One school per tenant; one set of Exam Rules per campus per session.
2. Marks are entered by the section's subject teacher from Module 3; remarks and co-scholastic by the class teacher.
3. `approver@` (from Module 7's seed) is the second person for approvals in the seed and tests.
4. Messages are only queued as events; sending belongs to a later Communication module.
5. Starter rules, pass marks and grade bands are examples only; the school checks them with its board.
6. Report card PDFs use a standard English font for now; Hindi and other scripts come later.

---

## Routes and screens

### Exam Rules, exams and the date sheet (backend)

Code: `backend/src/modules/exams/` (`models`, `context`, `calc` exact maths, `rules.check`, `starters`, `rules.service`, `layout.service`, `plan`, `exam.service`, `candidates.service`, `clash`, `datesheet.service`, `seating.service`, `hallticket.service`, `readiness.service`, `access.service`, `register`, `examService`, `exams.seed`, `exams.routes`), contracts in `shared/exams.ts` and `shared/schemas/exams.ts`. Tests: `tests/exams-setup.test.ts`; the school builder is `examSchool()` in `tests/helpers.ts`.

Reads use `exam:view` (Teachers have it); rules and layouts need `exam:setup`; approving needs `exam:setup` or `exam:result:approve` and is never done by the person who edited (`SELF_APPROVAL_BLOCKED`); exams, lists, papers, seats, duties and hall tickets need `exam:plan`. Another campus or school is 404.

| Area | Routes | What it does |
|---|---|---|
| Job bundles | `GET /exams/access` (every Staff and Faculty login, with or without a job), `GET/PUT /exams/access/:userId { bundles, locationIds? }` (`user:view` / `user:manage`) | **Exam Office** (`exam:view`, `exam:plan`, `exam:report:view`) and **Exam Approver** (`exam:view`, `exam:marks:review`, `exam:result:approve`, `exam:report:view`) for Staff and Faculty logins. `locationIds` only narrows the campuses the person works at. |
| Readiness | `GET /exams/readiness?locationId&academicSessionId`, `GET /exams/:id/readiness` | Items with `ok`, BLOCKER or WARNING, a plain message and a fix link: rules in use, rule problems, "Checked by" filled, every class subject in the rules, an approved layout, a second approver; for an exam: lists confirmed, list changes, papers with dates and rooms, clashes, date sheet published, subject teachers, seats, duties, hall tickets. |
| Exam Rules | `GET /exams/rules?locationId&academicSessionId` (in use, working draft, versions, last session to copy), `POST /exams/rules { from: STARTER\|COPY\|BLANK, starter?, classOfferingIds?, copyFromRulesId? }`, `GET/PUT/DELETE /exams/rules/:id`, `POST …/:id/classes` (apply a starter to more classes), `/submit`, `/approve`, `/send-back { note }`, `/activate`, `/simulate` (not used by the screen) | One working draft per campus and session. Starters: 80/20 (Written + Internal), Theory/Practical 70/30, Grades only, all labelled "Example: check with your board" until Checked by is filled. A draft saves with problems listed; Send For Approval and Approve refuse errors (`EXAM_RULES_INVALID`, with `details.problems`). Approve gives a version number; Activate puts it in use and retires the one before. Copy maps classes by their master class and never brings exams, lists or marks. |
| Report card layouts | `GET /exams/layouts?…`, `POST /exams/layouts { starter }`, `PUT /exams/layouts/:id`, `POST …/:id/approve`, `POST …/:id/new-version`, `GET …/:id/preview` | Marks report, Grades only, Progress card. Show/hide blocks, title, signatures, footer. Only a draft changes; approving retires the older approved version of the same layout. |
| Exams | `GET /exams?locationId&academicSessionId&includeCancelled`, `POST /exams`, `GET/PATCH /exams/:id`, `POST …/:id/papers` (generate again), `POST …/:id/cancel { reason }` | Needs rules in use (`NO_ACTIVE_EXAM_RULES`) and pins their version. Papers are made at once: one per class × subject × part that needs a sitting (60 minutes for unit tests and classwork, 180 otherwise). DRAFT → PLANNED on the first publish. |
| Student Lists | `GET /exams/:id/students?sectionId`, `POST …/students/confirm { sectionId, rosterHash }`, `POST …/students/accept-changes { sectionId, rosterHash }`, `PATCH …/students/:studentId { notTaking, notTakingReason, extraTimeMinutes, extraTimeNote }` | Each student's subjects from their own choices (not taken = NA), who joined or left during the exam, the attendance flag (review only). Confirm freezes the list you saw (`EXAM_LIST_CHANGED` otherwise); a later change shows as LIST_CHANGED until accepted. The extra-time note needs `exam:sensitive:view` to write or see. |
| Date sheet | `GET /exams/:id/date-sheet`, `PATCH …/papers/:sittingId { version, date, startTime, durationMinutes, roomIds }`, `DELETE …/papers/:sittingId` (papers no longer in the exam), `POST …/date-sheet/publish { note? }`, `GET …/date-sheet/versions` | Hard clashes (no date or room, outside the exam dates, a student in two papers at once, a room used twice, over its seats or not available, an invigilator in two places; extra time counted) stop Publish (`DATE_SHEET_CLASHES`). Warnings: more than two papers a day for a class, not a school day, a room without a seat count. Each publish is a version; nothing changed = no new version. |
| Seats and duties | `GET /exams/:id/options` (pick lists for the planner: open rooms at the campus with their exam seats, and the staff working there; `exam:plan`), `GET /exams/:id/slots?date&startTime`, `POST …/seats/fill { date, startTime, mixClasses }`, `POST …/seats/pin`, `POST …/seats/:seatId/unpin`, `POST …/duties`, `POST …/duties/:dutyId/replace { employeeId, reason }`, `DELETE …/duties/:dutyId` | A slot is the papers that start together. Fill seats room by room by roll number (pinned seats stay); needs confirmed lists. A teacher works at the campus and is never in two places (`EXAM_DUTY_CLASH`). |
| Hall tickets | `GET /exams/:id/hall-tickets?sectionId`, `POST …/hall-tickets/release` | Printable data from the published date sheet only (`DATE_SHEET_NOT_PUBLISHED`), with rooms and seats. Release sends an event and shows them to parents. |
| Demo data | `npm run seed` (clean) | approver@ is the Exam Approver. Rules for Classes VI–VIII (80/20, checked by the Principal, approved by approver@, in use), the Marks report layout approved, and Unit Test 2 (Class VIII Maths, a school day a week or more ahead, 09:00, the three Home Classrooms) with lists confirmed, the date sheet published, seats filled, Priya, Harpreet and Rajiv on duty and hall tickets released; both readiness lists are green. The test/e2e seed only gives approver@ the bundle. |

Rules go Draft → Waiting for approval → Approved → In use (Activate is its own step, so approving and switching over can happen on different days).

### Setup and planning screens (frontend)

Code: `frontend/src/features/exams/` (`api`, `help-copy`, `bits` (readiness list with Fix buttons, status badges, tick-box chips), `overview-page`, `new-exam-dialog`, `rules-page`, `rules-editor` (the rules tabs), `layout-tab`, `planner-page` (step bar and Details), `students-step`, `datesheet-step`, `rooms-step`, `halltickets-step`, `access-page`, `upcoming-exams-card`). Guard `RequireExamAny` in `routes/guards.tsx`; print-only areas use `.sv-print` (theme.css). Tests: `src/features/exams/__tests__/exams.test.tsx` (helper `renderExams`) and `e2e/exams.spec.ts` (its own Playwright project, after the first one and before the academics and school specs).

Sidebar group **Exams**: Overview, Exam Rules, Exam Access. Every screen follows the year-and-campus bar.

| Screen | Route | Who | What it does |
|---|---|---|---|
| Overview | `/exams` | `exam:plan`, `exam:setup` or `exam:result:approve` | The current exam and its next step in words ("Confirm the student lists (1 section left)", "Publish the date sheet", "Release the hall tickets"), the campus readiness list with Fix buttons, **New Exam** and **Copy Last Exam** (classes, kind, layout and instructions from the last one). No exams yet → three-step Getting started. New Exam stays off, with a link to the rules, until rules are in use. |
| Exam Rules | `/exams/rules?tab=subjects\|grades\|more\|layout` (old `pass` opens grades, `combine`/`special` open more) | `exam:setup`; approvers (`exam:result:approve`) see it read-only with Approve / Send Back | No rules yet → pick a starter (radio cards) and the classes, or Copy From last year. One **status card** at the top: the state badge, the next step in one sentence, and "Checked by / on" (until filled the status says "Example: check with your board."). Tabs: **Subjects & Marks** (per class group: parts under column headings Part, What it holds, Out of, Share of 100, Exam day (Has a paper), Total (Add to total); Add Subject; **Apply To Other Classes**: same rules or a starter), **Grades & Pass Marks** (bands and level lists, which scale each class uses, then subject % and part pass marks), **Other Settings** (how exams add up, "Adds up to 100"; absent, rounding; decimals, grace, supplementary and co-scholastic behind More Options), **Report Card**. Problems from the server show in a list and beside their subject; Send For Approval is off while red ones remain. The buttons sit in a bar that stays at the bottom of the screen: Save Draft, Send For Approval, Discard Draft → Approve, Send Back (note) → Put In Use → Change Rules (new draft from the rules in use). Readiness cards (Overview, planner) list only what is left; finished items fold behind "Show what is done (N)". |
| Report Card Layout | `/exams/rules?tab=layout` | edit: `exam:setup`; approve: setup or approver | Pick a starter, tick blocks, title, up to four signatures, footer, with a live preview (a made-up student). Save Layout, **Approve Layout** (someone else), Make A New Version once approved, Add Another Layout. |
| Exam planner | `/exams/:examId?step=details\|students\|date-sheet\|rooms\|hall-tickets` | `exam:plan` | Step bar with a tick on finished steps. **Details**: edit while Draft or Planned, Make Papers Again, the exam's readiness list (Fix opens the step), Cancel Exam with a reason. **Students** (`&section=`): per section, each student's subjects (NA with the reason), joiners and leavers, "68% — review" attendance flag (review only), not taking and extra time (private note only with `exam:sensitive:view`), **Confirm List** / **Accept Change**, **Confirm All Lists**. **Date Sheet**: papers by date (List) or class × day (Grid); clashes in words beside the paper; Set Date / Edit (date within the exam, time, minutes, rooms as chips with seats and "N seats picked for M students"); Remove for papers no longer in the rules; parts with no paper and their due date; **Publish Date Sheet** (off while red clashes remain or nothing changed; optional note); Published Versions. **Rooms & Duties** (`&slot=`): one tab per paper time; **Fill Seats** (mix classes), pin and unpin seats, invigilators per room with Add, **Replace** (reason) and remove; **Print Room Lists**, **Print Duty List**. **Hall Tickets** (`&section=`): preview of each ticket, **Print Section**, **Release Hall Tickets**; dead ends point to the date sheet. |
| Exam Access | `/exams/access` | view `user:view`, change `user:manage` | Tick **Exam Office** and **Exam Approver** for each Staff or Faculty login. |
| Home | `/` | non-teachers with `exam:plan` | "Upcoming exams" card: the next three exams with their next step and Open. |

Worth knowing: the Exam Office can't open the room and staff screens, so the planner reads `GET /exams/:id/options`. The overview list includes cancelled exams. Hall tickets and room lists print from the browser (no PDF).

### Exam day, marks entry and review (backend)

Code: `backend/src/modules/exams/` (`marks.cells` checks one typed cell, `marks.context` builds a sheet's columns, rows, counts and who may see or change it, `marks.service` open marks, autosave, paste, CSV, submit, My Marks and hand-over, `review.service`, `presence.service` exam-day registers and incidents, `marks.routes`). New collections: `exam_mark_sheets`, `exam_marks`, `exam_mark_history`, `exam_mark_sheet_snapshots`, `exam_presence`, `exam_incidents`. Tests: `tests/exams-marks.test.ts`; the builder is `marksSchool({ layout?, beforeOpen? })` in `tests/helpers.ts`.

A teacher reaches only the sheets given to them (another sheet is 404); reviewers (`exam:marks:review`) reach every sheet at their campuses; a School Admin may also type on a teacher's behalf, and then may not approve that sheet. Parents reach none of it.

| Area | Routes | What it does |
|---|---|---|
| Open marks entry | `POST /exams/:id/open-marks { revision }` (`exam:plan`) | PLANNED → OPEN (or a Draft exam with no papers). Needs every list confirmed and the published date sheet up to date. Makes one sheet per section × subject for students on the list (a section with nobody, or a subject nobody there studies, gets none), given to the subject teacher on the exam's first day; plus Remarks and Co-scholastic sheets for the class teacher when the exam's layout shows them. The plan freezes; a list change accepted later adds rows (and any missing sheet). |
| Sheets of an exam | `GET /exams/:id/mark-sheets` (`exam:plan` or `exam:marks:review`) | Each sheet with its state (Not started, In progress, Waiting for review, Sent back, Approved), counts and next action. The exam itself now carries `marks` (sheets by state). |
| My Marks | `GET /exams/me/inbox` (`exam:marks:enter`) | The caller's sheets (sent back first, then by due date) with "30 of 38 entered" counts, and their exam duties from a week ago (a register still pending) to two weeks ahead. |
| Marks sheet | `GET /exams/mark-sheets/:id` | Columns (each part with its maximum, levels, points, whether it is needed), rows with every cell (status, text, version, returned, locked), exam-day presence per paper (`PENDING` until the register is submitted), an AB suggestion for a blank cell of an absent student, students left out and why (not taking the exam, NA), counts, `rowsHash`, `revision`, why it is locked and what stops Submit. Private notes and Exempt reasons only for the teacher, reviewers or `exam:sensitive:view`. |
| Autosave | `PATCH /exams/mark-sheets/:id/cells { cells: [{ studentId, partKey, version, value, reason?, rubric? }] }` | Text checked on the server: 0 to the maximum, the decimals the rules allow, no letters, formulas or minus signs; AB, EX (reason), LT; a level code for grades and co-scholastic; "A/B" (or `rubric`) for a rubric; a length limit for comments; "" clears back to blank. One bad cell refuses the save (`EXAM_CELL_INVALID`, `details.cells`). A cell saved meanwhile by someone else is `EXAM_CELL_CONFLICT` with both values (`details.conflicts`); saving the value already there is fine. Every change goes to the history. |
| Paste | `POST /exams/mark-sheets/:id/paste-preview { partKeys, startRow, text, rowsHash }` | Tab-separated lines go onto the sheet's rows in order. A line with an error (or too many values, or no student) saves nothing and never moves marks onto another student. Returns `toSave`, ready for autosave. Nothing is saved here. |
| CSV | `GET /exams/mark-sheets/:id/template.csv`, `POST /exams/mark-sheets/:id/import` (file + `dryRun`) | The template has the sheet id, a list check and student ids (names for reading only), filled with what is saved. Import matches by student id; another sheet's file, a list that changed since download (`EXAM_LIST_CHANGED`) or a student twice is refused whole (`EXAM_IMPORT_REFUSED`). Cells starting with = + - @ and bad values are listed by line; good rows are saved together; empty cells change nothing. |
| Submit | `POST /exams/mark-sheets/:id/submit { revision, rowsHash }` + `Idempotency-Key` | Every needed cell has marks or a status, every Exempt a reason (`EXAM_SHEET_INCOMPLETE`, `details.problems`), the list and saves are the ones the teacher saw. Saves a frozen copy and returns a receipt ("Submitted 14:02 · 38 students") with the next sheet to do. The same key again gives the same receipt; another submit of a waiting sheet is `EXAM_SHEET_SUBMITTED`. |
| Review | `GET /exams/review?locationId&academicSessionId&examId?&status=SUBMITTED\|RETURNED\|APPROVED\|ALL`, `POST /exams/mark-sheets/:id/return { reason, cells? }`, `POST /exams/mark-sheets/:id/approve { revision }`, `POST /exams/review/approve { sheetIds, dryRun }` (`exam:marks:review`) | Each sheet with the class average and what stands out in words (zeros, absents, exempts, later, very high or low averages: information; marks for a student the register says was absent and a list changed since submit: check). Return the whole sheet or chosen cells (then only those can change). Approve: never by anyone who typed on the sheet (`SELF_APPROVAL_BLOCKED`), never after the list changed. Approve Selected says first "12 will be approved, 2 skipped: …". An approved sheet is frozen (`EXAM_SHEET_LOCKED`); changes go through a correction. |
| Hand over | `POST /exams/mark-sheets/:id/assign { employeeId, reason }` (`exam:plan`) | Gives a sheet to another teacher working at the campus; audited; the old teacher loses access at once. |
| Exam-day register | `GET /exams/sittings/:sittingId/register`, `PUT …/register { roomId, version, entries, bookletCount? }`, `POST …/register/submit { …, rosterHash }` + `Idempotency-Key` | One register per paper and room (students with no room or seat are their own group). The invigilator on duty sees their rooms; the exam office every room; a subject teacher the no-room group. Present, Absent, Late, Left early and a booklet count; not marked = Present at submit. Not before the day of the paper (`EXAM_PAPER_NOT_YET`). Not submitted = pending, never absent. It only suggests AB on the marks sheet and never changes Module 9 attendance. |
| Incidents | `POST /exams/sittings/:sittingId/incidents { roomId?, studentId?, kind, note }` | Came late, felt ill, left early, copying suspected, something else. Private: the note is read only with `exam:sensitive:view` (others see a count); it changes nothing by itself. |

Worth knowing: remarks are the cells of a Remarks sheet (columns REMARK and PRIVATE, the private note in its own personal field), so they autosave, submit and get reviewed like marks. Class-teacher sheets are made only when the exam's report card layout shows remarks or co-scholastic areas. Exempt can be saved without a reason (so nothing typed is lost) but Submit refuses it. Empty cells in a paste or an import never clear a saved mark. Seats and duties stay with the plan: they are set before marks entry opens.

### My Marks, marks sheet, exam-day register and review (frontend)

Code: `frontend/src/features/exams/` (`sheet-editor` checks a typed cell and autosaves, `marks-sheet-page` header, filters, grid, Submit and review bars, `sheet-phone` one student at a time, `sheet-tools` saving line, conflict note, Paste, CSV, Exempt reason, rubric levels, student panel, `remarks-view`, `marks-step` the planner's Marks step, `register-page`, `my-marks-page` (also the home "Marks due" card), `review-page`). One small backend read: `GET /exams/mark-sheets/:id/history?studentId=` (one student's changes on a sheet, newest first; private notes and Exempt reasons follow the sheet's own rules; a student not on the sheet is 404). Tests: `src/features/exams/__tests__/exams.test.tsx` and `e2e/exams.spec.ts`.

Sidebar group **Exams** adds **My Marks** (teachers) and **Marks Review** (`exam:marks:review`).

| Screen | Route | Who | What it does |
|---|---|---|---|
| My Marks | `/exams/my-marks?tab=todo\|returned\|done` | Teachers (`exam:marks:enter`) | Exam duties first (today marked, register state, **Open Exam-Day Register**), then sheet cards: "Half-Yearly · 8-A · Mathematics · Written /80, Internal /20 · 30 of 38 entered · due Fri" with **Enter Marks** / **Continue** / **Fix Returned Marks** / **Write Remarks** / View; the reason when sent back. Tabs To Do, Sent Back, Done. |
| Home | `/` | Teachers | "Marks due" card: sheets to fill in, how many were sent back, the first due date, and today's duties. Hidden when there is nothing to do. |
| Marks sheet | `/exams/mark-sheets/:sheetId?show=missing\|check\|returned` | The sheet's teacher (or an admin typing for them); reviewers read-only; other teachers 404 | Sticky header (exam, class, subject, parts with maximums, due date, progress "2 students · 1 of 4 entered · 3 missing · 1 to check", the saving line "Saving… / Saved 14:01 / Not saved — check your internet / Someone else changed this cell / fix the marks in red", **Undo Unsaved Changes**). Roll and name pinned, a column per part; Tab, Enter and arrow keys move. Each cell is checked as it is typed (most marks, decimals, codes, levels) and the status is written under it ("Not entered", "Absent", "Exempt", "Will take later", the level's name); an absent student on the register gets **Use AB**; EX asks for a reason. A cell saved meanwhile by someone else shows both values with **Keep Theirs** / **Use Mine**. Filters Everyone, Missing, To check, Sent back, and search. **Paste From Spreadsheet** (pick the columns and the first student, see every line's match and errors, then **Save Pasted Marks**; pasting several lines into a cell opens it), **Import CSV** (Download Template, Check File, Import Marks). Click a name for the student panel (marks, reasons, exam-day attendance, history). Sticky **Submit For Review**, off with the reasons in words; after submit the receipt and **Next: …**. Students not on the sheet are listed with why (NA, not taking). On a phone: one student at a time, big number box, Absent / Exempt / Later / Clear, level buttons, **Previous** / **Next Student**. |
| Remarks | `/exams/remarks/:sheetId` | Class teacher | One card per student: phrase picker, "Shown on the report card" with a count, and the private note. Saves and submits like a marks sheet. |
| Review a sheet | same sheet routes | `exam:marks:review`, never the person who typed | Read-only cells with what stands out written under each ("Zero", "Register says absent", "Exempt: reason"); tick marks → **Return Selected** (reason), **Return All**, **Approve** (off when the list changed after submit). |
| Marks Review | `/exams/review?status=SUBMITTED\|RETURNED\|APPROVED\|ALL` | `exam:marks:review` | Year-and-campus bar; sheets grouped by exam and class with teacher, class average and flags in words; your own work says someone else approves it. **Approve Selected** first says "N will be approved, M skipped: …" and lists the skipped ones. |
| Exam-day register | `/exams/sittings/:sittingId/register` | Invigilator on duty, the exam office, the subject teacher for students with no room | One card per room: everyone Present to start, **Present / Absent / Late / Left Early** buttons, extra time shown, booklet count, **Add Note** (private incident), **Save For Later**, **Submit Register** (with the counts). Before the day it says when the paper is. |
| Planner: Marks | `/exams/:examId?step=marks` | `exam:plan` | Before: dead ends to Students or Date Sheet, then **Open Marks Entry** (warns that the plan freezes). After: counts by state and each sheet with its teacher, **Hand Over** (teacher and reason) and Open; a sheet with no teacher says so. The Overview's next step follows marks ("2 marks sheets waiting for review"). |

Worth knowing: marks, remarks and review share one page (`/exams/remarks/:sheetId` is the same screen in its remarks layout). Grade cells are typed; level buttons are on the phone and in the rubric dialog.

### Results, report cards, release, corrections and parents (backend)

Code: `backend/src/modules/exams/` (`calc` exact sums for a subject, the exam total and the year, `results.engine` a section's inputs and one student's result, `results.service` calculate, approve, explain, readiness, `grace.service`, `reportcard.service` cards, PDF, release and holds, `correction.service` corrections and supplementary exams, `parent.service` the parent view and result queries, `reports.service`, `examService` the year's outcome for Module 4, `results.routes`). New collections: `exam_result_runs`, `exam_results`, `exam_grace`, `exam_report_cards`, `exam_releases`, `exam_holds`, `exam_corrections`, `exam_queries`. Tests: `tests/exams-calc.test.ts` (golden sums, no database) and `tests/exams-results.test.ts`; the builder is `resultsSchool({ rules?, exam? })` in `tests/helpers.ts` (`marksSchool` gained the same `rules` and `exam` options).

Exam statuses now run OPEN → RESULTS (first calculation) → RELEASED (every candidate released or held). Marks entry, lists and corrections keep working in RESULTS and RELEASED (`EXAM_MARKS_STATUSES`). Parents reach only the parent routes, and only their own children (anything else is 404).

| Area | Routes | What it does |
|---|---|---|
| Readiness | `GET /exams/:id/results/readiness` (view: `exam:plan`, `exam:result:approve`, `exam:result:release`, `exam:correct` or `exam:report:view`) | Per section: sheets expected vs approved, students missing marks, list changed, remarks missing, the run (status, out of date), cards made, released, held, and the next step (MARKS, CALCULATE, APPROVE, REPORT_CARDS, RELEASE, DONE). Needs Attention rows in words with who fixes it and a link (`/exams/mark-sheets/:id`, `/exams/:examId?step=students&section=`, `/exams/:examId/results?section=` with `&show=held`, `/exams/rules`). |
| Calculate | `POST /exams/:id/results/calculate { sectionIds }` (`exam:plan` or `exam:result:release`) | Refused while a subject sheet of the section is not approved (`EXAM_RESULTS_NOT_READY`, `details.sheets`). Approved marks, approved grace and chosen supplementary attempts only. The same inputs give the same run back (`replayed: true`); a change makes a new run and the old one REPLACED. |
| One run | `GET /exams/:id/results?sectionId=`, `GET /exams/result-runs/:id` | Each student's subjects, parts, totals, grade, outcome in words, reasons, and "changed since the last calculation"; `outOfDate`, `canApprove` / `whyNotApprove`. |
| Approve | `POST /exams/result-runs/:id/approve` (`exam:result:approve`) | Never by the person who calculated it (`SELF_APPROVAL_BLOCKED`); not when out of date (`EXAM_RESULT_OUT_OF_DATE`); once (`EXAM_DECISION_TAKEN`). |
| Explain | `GET /exams/student-results/:resultId/explain?subjectId=` | Every step in words (parts, total, grace, cap, percentage, rounding, pass marks, grade) with the rules version and the approved sheets used. |
| Grace | `GET/POST /exams/:id/grace` (propose: `exam:correct`), `POST /exams/grace/:id/approve\|reject` (`exam:result:approve`) | Only when the rules allow (`EXAM_GRACE_NOT_ALLOWED`); the cap counts waiting and approved grace (`EXAM_GRACE_OVER_CAP`, "at most 1 more"). Shows the subject before and after. Added to the subject total; the marks never change. |
| Report cards | `POST /exams/result-runs/:id/report-cards { studentIds? }` (`exam:result:release` or `exam:plan`), `GET /exams/:id/report-cards?sectionId=`, `GET /exams/report-cards/:id`, `GET /exams/report-cards/:id/pdf` | Frozen copy per student from an approved, up-to-date run and the approved layout: subjects, total, outcome in words, co-scholastic levels, remarks (never the private note), attendance from Module 9 from the term (or session) start to the exam's end, or a note. Unchanged content makes no new version; one student's failure is listed, not half a batch. |
| Release | `POST /exams/:id/release/preview { sectionIds? \| studentIds? }`, `POST /exams/:id/release` + `Idempotency-Key` (`exam:result:release`) | Preview: ready, updates, already released, held, blocked (with reasons). Release: refused while anyone chosen is blocked or nothing is new (`EXAM_RELEASE_BLOCKED`); one transaction sets the current cards, one audit entry, one event. The same key is the same release (`replayed: true`). |
| Holds | `GET/POST /exams/:id/holds { studentId, reason }`, `POST /exams/:id/holds/:studentId/lift` (`exam:result:release`) | A held student is left out of releases and the parent sees "not released yet"; the reason is private (`exam:sensitive:view`). |
| Corrections | `GET /exams/corrections?locationId&academicSessionId&examId?&status=`, `GET /exams/corrections/:id` (`exam:correct` or `exam:result:approve`), `POST /exams/corrections` (`exam:correct`), `POST /exams/corrections/:id/approve\|reject` (`exam:result:approve`) | On an approved sheet only; typed like a sheet cell; the impact in words (subject total and grade, exam %, outcome, report card, the year's outcome). Approved by someone else: new mark revision (history source CORRECTION), the section worked out again, and the student's new card made, waiting for release; the old card stays current until then. |
| Supplementary | `POST /exams/:id/supplementary { students: [{ studentId, subjectIds }], startDate, endDate, marksDueDate, name?, instructions? }` (`exam:plan`) | From a RELEASED exam: a Draft exam of its own for those students and subjects (same rules version, no layout), covering only their sections; then the usual lists, date sheet and marks. Once approved, the first exam's section is out of date; worked out again, the rules choose the attempt (better, new, replace failed part, cap) and the result says which. Both attempts stay. |
| Parent | `GET /exams/parents/me/children/:studentId`, `…/report-cards/:cardId`, `…/report-cards/:cardId/pdf`, `GET/POST …/queries` (sign-in only) | Published date sheets ("Changed on …"), released hall tickets, released cards (current and "Updated on …"); nothing unreleased, nothing while held. The PDF checks the guardian link every time (`private, no-store`). Up to 5 open questions an exam. |
| Result queries | `GET /exams/queries?locationId&academicSessionId&status=ACTIVE\|…`, `POST /exams/queries/:id/decide`, `POST /exams/queries/:id/close` (`exam:correct`) | No Change (with the answer) or Correction (raises a correction; the question is Being checked until it is decided, then Answered). |
| Reports | `GET /exams/reports/marks-progress\|marks-register\|tabulation\|result-analysis?locationId&academicSessionId&examId?&sectionId?&format=json\|csv` (`exam:report:view`) | "Draft" while sheets or results are not approved or up to date; "No results yet" instead of 0%. CSV needs `exam:report:export`, is audited (`exam_report.exported`) and safe from spreadsheet formulas. |

Other modules: `examService.getAnnualOutcome(s)` gives the year from "How exams add up" (approved results only). Module 4's promotion plan adds `EXAM_NOT_MET`, `EXAM_INCOMPLETE`, and `EXAM_CORRECTED_AFTER_PROMOTION` when a correction is approved after the student was moved; none of them moves anyone.

Worth knowing: calculation waits only for subject sheets; unapproved remarks or co-scholastic sheets block the release instead. Grace is added at the subject total. Approving a correction works the section out again and, when only that student's result changes and the section was approved, approves the new calculation with it (its approver saw the impact). An exam with a released card cannot be cancelled. The seeded Unit Test 1 covers every Class VIII section, so parent@ sees Arjun's card (8-A).

### Results, report cards, parents and reports (frontend)

Code: `frontend/src/features/exams/` (`results-page` the results list, steps, Needs Attention, table, Report Cards and Grace Marks tabs; `results-student` one student's panel with "How was this worked out?"; `results-dialogs` correction, grace, hold, release, supplementary and reject dialogs, `ImpactLines`; `report-card-view` the one report card used by the office, the print and the parent, plus `usePrintArea` and `useFileDownload`; `hall-ticket-view` the one hall ticket; `corrections-page`, `queries-page`, `reports-page`) and `frontend/src/features/parent/parent-exams-page.tsx`. `nextStep` and `openExam` in `overview-page` decide what an exam needs next and where "Open" goes. Tests: `exams.test.tsx`, `parent.test.tsx`, the promotion test in `students.test.tsx`, and the "exam results" block of `e2e/exams.spec.ts` (a second, one-subject exam made through the API; it ends fully released).

Sidebar group **Exams** adds **Results**, **Corrections**, **Parent Questions** and **Exam Reports**; the parent portal adds **Exams**.

| Screen | Route | Who | What it does |
|---|---|---|---|
| Results (list) | `/exams/results` | `exam:plan`, `exam:result:approve`, `exam:result:release`, `exam:correct` or `exam:report:view` | Year-and-campus bar; every exam with marks, its next step in words, **Open Results**. |
| Results of an exam | `/exams/:examId/results?section=&tab=cards\|grace&show=not-met\|incomplete\|changed\|held&kind=&student=&subject=` | the same | Steps **Marks → Check → Approve → Release** with counts. One main button does the next step this person may do: **Fix Problems**, **Calculate Results**, **Approve Results**, **Make Report Cards**, **Release Report Cards**; otherwise it says who does the next step. **Needs attention**: what is wrong, who fixes it and a button, filtered by kind. Section tabs with their state. **Results**: students × subjects with total, grade and the outcome in words; filters Not met, Incomplete, Changed since last time, On hold. Click a name or a result for the student panel: every step of the sum, the rules version and the approved sheets, **Request Correction**, **Give Grace Marks** (off with the reason when the rules do not allow it), **Hold Result** / **Remove Hold**, **View Report Card**. **Report Cards**: View, Print, PDF, **Print Section**; cards that failed are named with **Try Again**. **Grace Marks**: old → new, Approve / Reject. **Create Supplementary Exam** once the exam is released. |
| Release | dialog on Results | `exam:result:release` | Whole sections or some students → "112 ready, 2 on hold, 0 blocked", who is held, who is blocked and why → **Release Now** (off while anyone chosen is blocked). Pressing twice is one release. |
| Corrections | `/exams/corrections?status=APPROVED\|REJECTED` | `exam:correct` or `exam:result:approve` | Each correction with old → new, the reason and what will change; **Approve** / **Reject** (with a reason); once approved, **Open Results** to release the new card. |
| Parent Questions | `/exams/queries?status=DECIDED\|CLOSED&open=` | `exam:correct` | The question with the parent's report card beside it: **No Change** (an answer for the parent) or **Raise Correction**; **Close Question** once answered. |
| Exam Reports | `/exams/reports?type=&exam=&section=` | `exam:report:view` | Marks progress, Marks register, Tabulation sheet, Result analysis; "Draft" badge, "No results yet"; **Download CSV** only with `exam:report:export`. |
| Promotion | `/students/promotion` | as before | A student held back by an exam has **See Exam Result**, which opens that result. |
| Parent: Exams | `/parent/exams?child=&card=` | a parent, their own child | Exam dates ("Changed on …"), **Hall Ticket**, "Results not yet released" or **View Report Card** ("Updated on …"), older cards "Replaced by a newer version". The card page: **Download Report Card** and **Ask About This Result**; **My questions** with the school's answers. |

Reads these screens use: `POST /exams/corrections/preview` (`exam:correct`: the impact of a correction, nothing saved); `canApprove` / `whyNotApprove` on each section of the readiness; section ids on corrections and queries; the subjects of a parent's card; `supplementaryOf` on a parent's exam; the exam result behind a promotion reason. A message written with a correction now reaches the parent only once that correction is decided.

Worth knowing: teachers' corrections start from the result (or a parent's question), not from the marks sheet.
