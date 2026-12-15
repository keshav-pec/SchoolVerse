# SchoolVerse — Module 10: Exams, Marks & Report Cards (plan)

Source of truth: `../../GrowwPilot_Module_09_Examination_Assessment_Report_Card_PRD_v1.0_UX_Locked.pdf` (the PRD calls it Module 09; in SchoolVerse it is Module 10 because Attendance is Module 9).
Depends on Modules 1–4, 5 (rooms), 6 (school days) and 9 (attendance numbers). Module 7 (Finance) is **never** used: fees never block an exam or a result.
Status: Parts 1–6 built (setup and planning: backend and screens; exam day, marks entry and review: backend and screens; results, report cards, release, corrections, parents and reports: backend and screens). Module 10 is complete. Six parts: **1 Backend · 2 Frontend · 3 Backend · 4 Frontend · 5 Backend · 6 Frontend**.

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
| Remarks | Class teacher's comments for the report card | `exam_remarks` |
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

# Part 1 — Backend: Exam Rules, Exams and Date Sheet

**What it gives:** everything the admin needs before exam day: rules, report card layout, exams, student lists, date sheet, rooms, seating, duties and hall tickets.

**Build**

1. **Foundations.** Models and indexes for the collections above (tenant, school, campus and session on every row). Permissions and the **Exam Office** bundle (`PUT /exams/access/:userId`, like Attendance). Register with the module list, an `examService` shell, dependency hooks (a campus or session with exams cannot be archived). Add the Exams row to `CODEMAP.md`.
2. **Exam Rules.** Draft, edit, approve (someone else), activate; copy from last session (never copies marks or students). Per class (or "apply to classes"): subjects and their **parts** (type: Marks / Grade only / Rubric / Comment; max marks; counts in total yes/no; own pass mark optional), subject pass mark, **grade scale** (bands with clear "from / up to" ends), **how exams add up** (e.g. Term 1 = 40, Term 2 = 60), what **Absent** means (default "result incomplete"; option "count as zero"), what **Exempt** means (left out and total shrinks, shown on the card), rounding (default "only for display"; option "before grading"), grace allowed (cap per subject, default off), supplementary rule (use the better / the new / replace failed part only), co-scholastic areas (Art, Sports, Work habits …) with level scales.
3. **Rule checks.** Weights must add up exactly (99.99 or 101 is refused), bands with gaps or overlaps are refused, duplicate grade codes refused, a rubric-only subject cannot have a percentage. The simulate endpoint (`POST /exams/rules/:id/simulate`) runs sample students (scored, zero, blank, absent, exempt) step by step; the screen no longer uses it (the Try It box was taken out in the UX pass).
4. **Report Card Layouts.** Three starters: **Marks report**, **Grades only**, **Progress card (early years)**. Show/hide blocks: school header, student details, marks table (parts on/off), grade key, attendance, co-scholastic, remarks, outcome, signatures (text or picture), footer. Approve a version; later changes make a new version, never touch released cards. Preview with a sample student.
5. **Exams.** `POST /exams` (name, type: Unit Test / Half-Yearly / Final / Practical / Project / Classwork, term, classes, dates, marks due date, rules version, report layout). **Generate papers** from the rules: one per class × subject × part that needs a sitting; parts without a sitting (Internal, Project) need only a due date. States: Draft → Planned → Open for marks → Results → Released → Closed (or Cancelled with a reason; nothing deleted).
6. **Student Lists.** Preview per section and subject: who is in, who is NA and why, students who joined or left during the exam, attendance flag from Module 9 ("78% — review"; info only). **Confirm** freezes the list; a later change appears as "List changed" with **Accept**. Admin can mark a student "Not taking this exam" with a reason. Extra time per student (minutes, private note, `sensitive:view`).
7. **Date Sheet.** Add or edit sittings (paper, date, start time, duration, rooms). Clash check on save and on publish: **hard** — the same student in two papers at the same time (real students, electives included, extra time counted), a room booked twice or over capacity, a room not available (`spaceService.checkAvailability`), an invigilator in two places; **warnings** — more than two papers a day for a class, not a school day. **Publish** makes a version; a change after publishing makes a new version and an event, and keeps the old dates.
8. **Seating and duties.** Fill seats room by room by roll number (option: mix classes); pinned seats stay when refilled; no student twice. Invigilators per room from Module 3 staff, with overlap checks and **Replace**.
9. **Hall tickets.** `GET /exams/:id/hall-tickets?sectionId=` returns the printable data (name, roll, class, papers, dates, rooms, instructions, signature) from the published date sheet. Not released to parents until the admin presses **Release Hall Tickets**.
10. **Readiness.** `GET /exams/readiness` and `GET /exams/:id/readiness`: what is missing (no active rules, subjects without parts, no approved layout, no second approver, papers without dates or rooms, sections without a subject teacher) with fix links. Rooms are not needed for classwork-type exams.
11. **Seed.** Clean `npm run seed`: approved rules for Classes VI–VIII (80/20 starter), an approved Marks report layout, an upcoming "Unit Test 2" with a published date sheet and no problems.

**Rules to keep**

- An active rules version never changes; a change is a new version. Exams keep the version they started with.
- Draft lists, draft date sheets and unreleased hall tickets are never shown to parents.
- Nothing checks fees.

**Tests** (`exams-setup.test.ts`, QA ids in titles)

- Weights 99.99 refused (EXM-CFG-01); band gap or overlap refused (EXM-CFG-02); approving your own rules refused (EXM-CFG-03); active rules cannot be edited (EXM-CFG-04); copy from last session brings no marks (EXM-CFG-05).
- Student not taking an elective is NA, not 0 (EXM-PLN-01); joiner after freeze shows as "List changed" (EXM-PLN-02); low attendance flags but does not exclude (EXM-PLN-03).
- Same student in two electives at one time is a hard clash (EXM-PLN-04); extra time causes a room clash (EXM-PLN-05); invigilator in two rooms refused (EXM-PLN-06); change after publish keeps the old version (EXM-PLN-07).
- Teacher cannot change rules (EXM-SEC-01); another campus or tenant is 404 (EXM-SEC-02).

**Part 1 is done when** an admin can set up rules, a layout and an exam with a clash-free published date sheet through the API, and the tests pass (new file first, full backend suite, typecheck and lint, then Playwright once at the end). Commit lines go at the end of the part for you to commit and push yourself.

---

# Part 2 — Frontend: Setup and Planning Screens

**What it gives:** the admin's setup and exam planning screens.

**Build**

1. **Navigation.** New **Exams** group: Overview, Exam Rules, Exams (My Marks, Marks Review, Results and Reports come later). Home gets an "Upcoming exams" card for admins.
2. **Overview** (`/exams`). Current exam and its next step ("Publish the date sheet", "3 marks sheets waiting"), the readiness list with **Fix** buttons, and **New Exam** / **Copy Last Exam**. No exams yet → a short guided start.
3. **Exam Rules** (`/exams/rules`). Pick a starter or copy last session. Tabs: **Subjects & Marks** (table per class, "Apply To Other Classes"), **Grades & Pass Marks**, **Other Settings** (how exams add up; absent, exempt, rounding, grace, supplementary behind "More Options"), **Report Card**. **Send For Approval** → the approver sees **Approve** / **Send Back**. "Example: check with your board" until **Checked By** is filled.
4. **Report Card Layout** (tab under Exam Rules). Pick a layout, tick blocks on or off, school header and signatures, live preview with a sample student, **Approve Layout**.
5. **Exam planner** (`/exams/:examId`). A step bar: **Details → Students → Date Sheet → Rooms & Duties → Hall Tickets**.
   - *Students:* per section, who is in / NA / not taking, with reasons; joiners and leavers; attendance flag; **Confirm List**; **Accept Change**.
   - *Date Sheet:* list by date (and a simple grid by class × date); add or edit a paper; clashes shown in words beside the row ("Riya (8-A) also has Hindi at 10:00"); **Publish Date Sheet** blocked while hard clashes remain.
   - *Rooms & Duties:* room cards with capacity, **Fill Seats**, pin a seat, invigilators with **Replace**; **Print Room Lists** and **Print Duty List**.
   - *Hall Tickets:* preview, print a section, **Release Hall Tickets**.
6. **Wording** in `features/exams/help-copy.tsx`; themed `Combobox`; red stars; `TabIntro` with `need`; `HelpHeading` and InfoTips; Title Case buttons; dead ends point to the fix.

**Tests**

- Frontend (`exams.test.tsx`, helper `renderExams`): weights that don't add up show an error and block approval (EXM-UX-01); clashes show in words and block publish (EXM-UX-03); readiness Fix links (EXM-UX-04).
- Playwright (`e2e/exams.spec.ts`, written now, run at the end of the part): admin picks the 80/20 starter → approver approves → admin creates "Half-Yearly" for Class VIII → confirms students → adds dates → publishes → prints hall tickets.

**Part 2 is done when** the setup and planning story above works in the browser. New test files while building; full frontend suite and Playwright once at the end. Commit lines at the end.

---

# Part 3 — Backend: Exam Day, Marks Entry and Review

**What it gives:** exam-day attendance, the marks sheets with autosave, paste and import, rubric and comment entry, remarks, and the submit → review → approve flow.

**Build**

1. **Exam-Day Register.** The invigilator opens their sitting: roster prefilled, mark Present / Absent / Late / Left early, booklet count, **Submit**. Not submitted = "Pending", never absent. Short incident note (late arrival, illness, malpractice suspected …; private, `sensitive:view`) with no automatic effect. Exam-day presence never changes Module 9 attendance.
2. **My Marks inbox.** `GET /exams/me/inbox`: the teacher's marks sheets and duties: exam, class, subject, parts, entered / missing counts, due date, state, next action. Returned sheets first, then due soon.
3. **Marks Sheet.** `GET /exams/mark-sheets/:id`: students (roll, name), parts with max marks, each cell's value, status and version; Absent suggested where the exam-day register says absent (teacher confirms). **Autosave** `PATCH …/cells` with each cell's version: marks as text ("64.5") checked on the server — 0 to max, allowed decimals only, no letters, formulas or negatives; codes AB / EX / LT; blank = not entered. Same cell saved by two people → 409 with the other value; nothing is silently overwritten.
4. **Paste and import.** `POST …/paste-preview` matches pasted rows by the sheet's row order and shows every match and error before saving; a bad row never shifts marks onto the next student. CSV template with student and sheet ids (and names for reading only); import matches by id, refuses duplicates, stale lists and unsafe cells (`=`, `+`, `-`, `@` at the start); valid rows saved together, bad rows listed.
5. **Rubric, grade and comment parts.** Grade cells accept only the scale's codes; rubric cells pick a level per criterion; comment cells have a length limit and are saved as plain text. Co-scholastic areas are filled by the class teacher in their own sheet.
6. **Remarks.** The class teacher's sheet per section: one remark per student for the report card (from a school phrase list or typed), plus an optional private note never shown to parents. Submit like a marks sheet.
7. **Submit.** `POST …/submit` with an `Idempotency-Key`: every cell has marks or a status (EX needs a reason), list and rules still current, nothing unsaved. Saves a frozen copy and returns a receipt ("Submitted 14:02 · 38 students"). A retry returns the same receipt.
8. **Review.** `GET /exams/review`: submitted sheets, with what stands out (zeros, absents, exempts, missing reasons, very high or low averages as info only). **Return** the whole sheet or chosen cells with a reason (the teacher may edit only those cells); **Approve** (not the teacher who entered it); **Approve Selected** shows how many will be approved and which are skipped and why. An approved sheet is frozen; changes after that go through a correction (Part 5).
9. **Hand a sheet to someone else.** Admin reassigns a sheet (reason, audited); the old teacher loses access at once.

**Rules to keep**

- Never fill a cell with 0 or last exam's marks.
- Autosave is not submit; only approved sheets count in results.
- A teacher sees only their own sheets; another sheet is 404.

**Tests** (`exams-marks.test.ts`)

- 0 is saved as a mark, blank stays not entered (EXM-MRK-01); 81 on /80 refused (EXM-MRK-02); "=1+1" and "-5" refused (EXM-MRK-03); 3 decimals refused when 2 allowed (EXM-MRK-04).
- Same-cell conflict returns 409 and the other value (EXM-MRK-05); paste with a bad row shifts nothing (EXM-MRK-06); CSV with duplicate students refused (EXM-MRK-07); stale list refused (EXM-MRK-08).
- Submit with a blank cell refused (EXM-MRK-09); submit retry gives the same receipt (EXM-MRK-10); EX without a reason refused (EXM-MRK-11).
- Return chosen cells: teacher can edit only those (EXM-REV-01); approving your own sheet refused (EXM-REV-02); approved sheet cannot be edited (EXM-REV-03).
- Exam-day register not submitted = pending, not absent (EXM-PLN-08); teacher of another section gets 404 (EXM-SEC-03); reassigned teacher loses access (EXM-SEC-04).

**Part 3 is done when** a teacher can enter, paste, import and submit marks and a reviewer can return and approve them through the API, and the tests pass. New file first; full backend suite, typecheck, lint, then Playwright once at the end. Commit lines at the end.

---

# Part 4 — Frontend: My Marks, Marks Sheet and Review

**What it gives:** the fast teacher screen, the exam-day register and the reviewer's inbox.

**Build**

1. **My Marks** (`/exams/my-marks`). Cards: "Half-Yearly · 8-A · Maths · Written /80, Internal /20 · 30 of 38 entered · due Fri" with **Enter Marks** / **Continue** / **Fix Returned Marks**. Tabs: To Do, Returned, Done. Today's exam duties sit on top with **Open Exam-Day Register**. Teacher home gets a "Marks due" card.
2. **Marks Sheet** (`/exams/mark-sheets/:id`), desktop:
   - Sticky header: exam, class, subject, max marks, due date; a progress strip "38 students · 30 done · 6 missing · 2 to check".
   - Table with roll and name pinned, one column per part, compact cells. Tab / Enter / arrow keys move; typing AB, EX or LT sets the status (shown as words, never colour only); EX asks for a reason.
   - Filters: Missing, To check, Returned. Search by name or roll.
   - **Paste From Spreadsheet** opens a preview (rows matched, errors in red with words) before saving. **Download Template** / **Import CSV** use the shared CSV import piece.
   - A side panel for one student: status, reason, history, exam-day presence.
   - Saving line: "Saving… / Saved 14:01 / Not saved — check your internet / Someone else changed this cell". **Undo** for unsaved changes only.
   - Sticky **Submit For Review** (disabled with a reason while cells are blank or unsaved). After submit: a receipt and the next sheet to do.
3. **Marks Sheet on a phone.** One student at a time: name, big number box (number keyboard), status buttons, **Next Student** / **Previous**, saving line. No wide table squeezed in.
4. **Rubric and comment entry.** Level buttons per criterion; comment box with a character count; grade picker from the scale.
5. **Exam-Day Register** (`/exams/sittings/:id/register`). Like the attendance register: everyone shown, big **Present / Absent / Late / Left Early** buttons, booklet count, **Add Note** (incident), **Submit Register**.
6. **Remarks** (`/exams/remarks/:sheetId`). Class teacher: one row per student, phrase picker plus free text, "Shown on the report card" vs "Private note".
7. **Marks Review** (`/exams/review`). Inbox grouped by exam and class; a sheet opens read-only with what stands out highlighted in words; tick cells → **Return Selected** (reason), **Return All**, **Approve**; **Approve Selected** with a summary ("12 approved, 2 skipped: still has blanks").
8. **Plain-language pass** on every new screen (help-copy, stars, `TabIntro`, InfoTips, dead ends that point to the fix).

**Tests**

- Frontend: 0 shows as a mark and blank as missing (EXM-UX-05); 81 on /80 shows an error and is not sent (EXM-UX-06); keyboard moves between cells and AB sets Absent (EXM-UX-07); paste preview shows errors before saving (EXM-UX-08); conflict message shows both values (EXM-UX-09); Submit disabled with a reason while blanks remain (EXM-UX-10); phone view shows one student at a time (EXM-UX-11); review returns chosen cells (EXM-UX-12).
- Playwright (updates `e2e/exams.spec.ts`; run once at the end): invigilator submits the exam-day register with one absent → teacher enters marks (one 0, one AB, rest typed and pasted) → submits → admin returns one cell → teacher fixes → reviewer approves. Desktop and phone screenshots.

**Part 4 is done when** a teacher can do a 40-student sheet quickly with the keyboard or paste, and the reviewer can return and approve, in the browser. New test files while building; full frontend suite and Playwright once at the end. Commit lines at the end.

---

# Part 5 — Backend: Results, Report Cards, Release, Corrections and Parents

**What it gives:** the result engine, explanations, approval, grace marks, report cards, release, corrections, supplementary exams, the parent's results and queries, the promotion link and reports.

**Build**

1. **Result readiness.** `GET /exams/:id/results/readiness` per class and section: sheets expected vs approved, students with missing marks, "List changed", remarks missing, layout approved, attendance numbers available. Grouped **Needs Attention** rows (Missing marks, Sheet not approved, List changed, Rules problem, Result out of date, Release on hold) with who should fix it and a link.
2. **Calculate.** `POST /exams/:id/results/calculate { sectionIds }`: uses only approved sheets, the pinned rules and the chosen supplementary attempts. Per student: parts → subject total → pass checks (part and subject) → grade → exam total → outcome; for the year, exams are added up with the rules' weights. Blank required part → **Incomplete** (never a made-up %); Absent follows the rules; Exempt shrinks the total and says so; all parts exempt → no percentage. Every number stores how it was made. Same inputs → same result (input hash, no duplicate run).
3. **Explain.** `GET /exams/results/:resultId/explain?subjectId=`: each part's mark, max, share, total, pass checks, grade band used, rounding, rules version and the sheets it came from.
4. **Approve results.** `POST /exams/result-runs/:id/approve` by someone with `result:approve` who did not calculate it. If a mark, the rules or the student list changes afterwards, the run becomes **out of date** and cannot be released.
5. **Grace marks.** Only if the rules allow: propose students, subjects, amount and reason; refused over the cap; approved by someone else; the raw mark never changes; the result shows "64 + 2 grace".
6. **Report cards.** `POST /exams/result-runs/:id/report-cards`: builds a frozen copy per student from the approved result, the approved layout, remarks, co-scholastic levels and attendance from Module 9 for the exam's dates (labelled "18 of 20 days", or left out with a note if incomplete — never invented). Stores a content hash and a version; HTML view and PDF from the same copy. A failure for one student is listed and can be retried; it does not create half a batch.
7. **Release.** `POST /exams/:id/releases/preview` (classes, sections or students → counts, blockers, students on hold) then `POST /exams/:id/releases` with an `Idempotency-Key`: in one transaction, sets each student's current report card, audits and writes one outbox event. A retry is the same release. **Hold** a student (private reason) → the parent sees "Results not yet released". The exam is "Released" only when every student is released or held.
8. **Corrections.** `POST /exams/corrections` (student, subject, part, new value, reason) on an approved or released mark → **impact preview** (which totals, grades, outcome, report card and promotion suggestion change) → approved by someone else → new mark revision (old kept) → those students recalculated → new report card version → released again. The old card stays current until the new one is released; the parent sees "Updated on 14 Dec".
9. **Supplementary exam.** Create one from a released exam for chosen students and subjects (linked to the original, own date and marks sheet). The rules' choice (better / new / replace failed part, with cap) picks which attempt counts; both attempts stay and the result explains the choice.
10. **Parents.** `GET /exams/parents/me/children/:studentId/exams` (published date sheets, released hall tickets, released report cards with "current" and "updated" markers), `…/report-cards/:id` (HTML data) and `…/pdf` (checks the guardian link on every request; `private, no-store`). Nothing unreleased, no private notes, no other student. **Result Query**: `POST …/queries { reportCardId, subject, category, message }` → office `GET /exams/queries`, decide **No Change** (reason) or **Raise Correction**; states Open → Under review → Decided → Closed.
11. **Promotion link.** `examService.getAnnualOutcome(ctx, studentId, sessionId)`; Module 4's promotion plan adds review reasons `EXAM_NOT_MET` and `EXAM_INCOMPLETE`. A correction after promotion raises a review row in Module 4; it never undoes a move.
12. **Reports.** `GET /exams/reports/:type?…&format=json|csv`: **Marks progress** (sheets by state and teacher), **Marks register** (approved or labelled "Draft"), **Tabulation sheet** (students × subjects with totals and outcome), **Result analysis** (pass / not met / incomplete counts with the number of students behind each, grade spread; "No results yet" instead of 0%). CSV needs `report:export`, is audited and protected against spreadsheet formulas.
13. **Seed.** Clean seed adds a past "Unit Test 1" for 8-A, fully approved and released, so `parent@` sees a report card. Nothing waiting, no alerts.

**Rules to keep**

- Results come only from approved sheets; a preview is never a result.
- No result is released while a blocking row remains; out-of-date approvals block release.
- A released report card is never edited; only a newer version replaces it.

**Tests** (`exams-calc.test.ts` for the golden sums, `exams-results.test.ts` for the rest)

- Golden sums from the PRD (EXM-CALC-01 to 10): 64/80 + 18/20 = 82/100 = 82%; 18/25 weighted 20 + 68/80 weighted 80 = 82.4; Term 1 80% × 40 + Term 2 90% × 60 = 86%; 0/20 + 50/80 = 50/100; 50/80 + blank = Incomplete; 50/80 + Exempt 20 = 62.5% of 80; Absent counted as zero = 50/100 with the reason; theory 30/70 under a 35 pass mark = Not met despite 60/100; 79.995 shows 80.00 but the grade stays below 80; all exempt = no percentage.
- Grade-only subject gives no percentage (EXM-CALC-11); same inputs give the same run (EXM-CALC-12).
- Approving your own run refused (EXM-REL-01); a mark change after approval blocks release (EXM-REL-02); release retry makes no second release (EXM-REL-03); a held student shows "not yet released" (EXM-REL-04).
- Grace over the cap refused, raw mark unchanged (EXM-COR-01); correction keeps the old card until the new one is released (EXM-COR-02); approving your own correction refused (EXM-COR-03); supplementary keeps both attempts and uses the rule (EXM-COR-04).
- Parent: another child 404, unreleased card 404, PDF re-checks the guardian link (EXM-PAR-01 to 03); query raises a correction without changing marks (EXM-PAR-04); unpaid fees change nothing (EXM-SEC-05); another tenant 404 (EXM-SEC-06).
- Module 4 promotion shows the exam review reason and moves nobody by itself (EXM-PRO-01).

**Part 5 is done when** an exam can go from approved marks to released report cards, with a correction and a supplementary exam, through the API, and every golden sum passes. New files first; full backend suite, typecheck, lint, then Playwright once at the end. Commit lines at the end.

---

# Part 6 — Frontend: Results, Report Cards, Parents and Reports

**What it gives:** the admin's results screen, report card release, corrections, the parent's Exams tab and the reports.

**Build**

1. **Results** (`/exams/:examId/results`). A step bar **Marks → Check → Approve → Release** with exact counts. The main button changes with the state: **Fix Problems** → **Calculate Results** → **Approve Results** → **Release Report Cards**. **Needs Attention** list with a side panel and the fix; the list keeps its filters in the URL.
2. **Result table.** Students down, subjects across: total, grade, outcome in words ("Incomplete — Maths written missing", not just a colour). Click a cell → **How was this worked out?** panel (each step from Explain). Filters: Not met, Incomplete, Changed since last run.
3. **Grace Marks.** From the result table: pick students and subjects, amount, reason, cap shown; **Send For Approval**; approver sees old → new.
4. **Report cards.** Preview any student's card (HTML), **Print**, **Download PDF**; failed cards listed with **Try Again**.
5. **Release.** Choose classes, sections or students → summary ("112 ready, 2 on hold, 0 blocked") → **Release Now**. **Hold** a student with a private reason.
6. **Corrections** (`/exams/corrections`). **Request Correction** from a result cell (new value, reason) → impact preview in words ("Total 78 → 80, grade B1 → A2, report card will be updated") → approver **Approve** / **Reject** → **Recalculate And Release Update**. Supplementary exams: **Create Supplementary Exam** from Results for the chosen students.
7. **Parent → Exams** (`/parent/exams?child=`). Child switcher; upcoming date sheet ("Changed on 3 Dec" when updated); **Hall Ticket** when released; **Results**: latest report card as a readable page (subjects, grades, attendance, remarks, outcome only if the layout shows it), **Download Report Card**, older cards marked "Replaced by a newer version"; "Results not yet released" when nothing is out; **Ask About This Result** (subject, what is wrong, short message) and my questions with their answers.
8. **Query inbox** (`/exams/queries`). Office: open questions, the report card beside it, **No Change** (reason sent to the parent) or **Raise Correction**.
9. **Reports** (`/exams/reports`). The four reports with filters, "Draft" and "No results yet" labels, **Download CSV** only with `report:export`.
10. **Promotion.** Module 4's promotion screen shows the exam reason with a link to the student's result.
11. **Plain-language pass** on every new screen; no colour-only status; parents never see codes like NOT_MET.

**Tests**

- Frontend: main button follows the state (EXM-UX-13); explain panel shows each step (EXM-UX-14); release summary counts and holds (EXM-UX-15); correction impact preview (EXM-UX-16); parent sees "not yet released", a sibling switch shows only that child, and an updated card says so (EXM-PAR-05 to 07); query form (EXM-PAR-08); CSV button hidden without permission (EXM-SEC-07).
- Playwright (updates `e2e/exams.spec.ts`; run once at the end): approved marks → calculate → approver approves → release 8-A → parent sees the report card and downloads it → parent asks about Maths → office raises a correction → approver approves → update released → parent sees "Updated on …". Desktop and phone screenshots.

**Part 6 is done when** the whole story above works for an admin, an approver, a teacher and a parent, with no confusing dead ends. New test files while building; full frontend suite and the full Playwright suite once at the end. Commit lines at the end.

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

New parts add their routes and screens to this section.

### Exam Rules, exams and the date sheet (Part 1, backend)

Code: `backend/src/modules/exams/` (`models`, `context`, `calc` exact maths, `rules.check`, `starters`, `rules.service`, `layout.service`, `plan`, `exam.service`, `candidates.service`, `clash`, `datesheet.service`, `seating.service`, `hallticket.service`, `readiness.service`, `access.service`, `register`, `examService`, `exams.seed`, `exams.routes`), contracts in `shared/exams.ts` and `shared/schemas/exams.ts`. Tests: `tests/exams-setup.test.ts` (21). The school builder is `examSchool()` in `tests/helpers.ts`.

Reads use `exam:view` (Teachers have it); rules and layouts need `exam:setup`; approving needs `exam:setup` or `exam:result:approve` and is never done by the person who edited (`SELF_APPROVAL_BLOCKED`); exams, lists, papers, seats, duties and hall tickets need `exam:plan`. Another campus or school is 404.

| Area | Routes | What it does |
|---|---|---|
| Job bundles | `GET /exams/access` (every Staff and Faculty login, with or without a job), `GET/PUT /exams/access/:userId { bundles, locationIds? }` (`user:view` / `user:manage`) | **Exam Office** (`exam:view`, `exam:plan`, `exam:report:view`) and **Exam Approver** (`exam:view`, `exam:marks:review`, `exam:result:approve`, `exam:report:view`) for Staff and Faculty logins. `locationIds` only narrows the campuses the person works at. |
| Readiness | `GET /exams/readiness?locationId&academicSessionId`, `GET /exams/:id/readiness` | Items with `ok`, BLOCKER or WARNING, a plain message and a fix link: rules in use, rule problems, "Checked by" filled, every class subject in the rules, an approved layout, a second approver; for an exam: lists confirmed, list changes, papers with dates and rooms, clashes, date sheet published, subject teachers, seats, duties, hall tickets. |
| Exam Rules | `GET /exams/rules?locationId&academicSessionId` (in use, working draft, versions, last session to copy), `POST /exams/rules { from: STARTER\|COPY\|BLANK, starter?, classOfferingIds?, copyFromRulesId? }`, `GET/PUT/DELETE /exams/rules/:id`, `POST …/:id/classes` (apply a starter to more classes), `/submit`, `/approve`, `/send-back { note }`, `/activate`, `/simulate` (not used by the screen) | One working draft per campus and session. Starters: 80/20 (Written + Internal), Theory/Practical 70/30, Grades only, all labelled "Example: check with your board" until Checked by is filled. A draft saves with problems listed; Send For Approval and Approve refuse errors (`EXAM_RULES_INVALID`, with `details.problems`). Approve gives a version number; Activate puts it in use and retires the one before. Copy maps classes by their master class and never brings exams, lists or marks. |
| Report card layouts | `GET /exams/layouts?…`, `POST /exams/layouts { starter }`, `PUT /exams/layouts/:id`, `POST …/:id/approve`, `POST …/:id/new-version`, `GET …/:id/preview` | Marks report, Grades only, Progress card. Show/hide blocks, title, signatures, footer. Only a draft changes; approving retires the older approved version of the same layout. |
| Exams | `GET /exams?locationId&academicSessionId&includeCancelled`, `POST /exams`, `GET/PATCH /exams/:id`, `POST …/:id/papers` (generate again), `POST …/:id/cancel { reason }` | Needs rules in use (`NO_ACTIVE_EXAM_RULES`) and pins their version. Papers are made at once: one per class × subject × part that needs a sitting (60 minutes for unit tests and classwork, 180 otherwise). DRAFT → PLANNED on the first publish; later states come in Parts 3 and 5. |
| Student Lists | `GET /exams/:id/students?sectionId`, `POST …/students/confirm { sectionId, rosterHash }`, `POST …/students/accept-changes { sectionId, rosterHash }`, `PATCH …/students/:studentId { notTaking, notTakingReason, extraTimeMinutes, extraTimeNote }` | Each student's subjects from their own choices (not taken = NA), who joined or left during the exam, the attendance flag (review only). Confirm freezes the list you saw (`EXAM_LIST_CHANGED` otherwise); a later change shows as LIST_CHANGED until accepted. The extra-time note needs `exam:sensitive:view` to write or see. |
| Date sheet | `GET /exams/:id/date-sheet`, `PATCH …/papers/:sittingId { version, date, startTime, durationMinutes, roomIds }`, `DELETE …/papers/:sittingId` (papers no longer in the exam), `POST …/date-sheet/publish { note? }`, `GET …/date-sheet/versions` | Hard clashes (no date or room, outside the exam dates, a student in two papers at once, a room used twice, over its seats or not available, an invigilator in two places; extra time counted) stop Publish (`DATE_SHEET_CLASHES`). Warnings: more than two papers a day for a class, not a school day, a room without a seat count. Each publish is a version; nothing changed = no new version. |
| Seats and duties | `GET /exams/:id/options` (pick lists for the planner: open rooms at the campus with their exam seats, and the staff working there; `exam:plan`), `GET /exams/:id/slots?date&startTime`, `POST …/seats/fill { date, startTime, mixClasses }`, `POST …/seats/pin`, `POST …/seats/:seatId/unpin`, `POST …/duties`, `POST …/duties/:dutyId/replace { employeeId, reason }`, `DELETE …/duties/:dutyId` | A slot is the papers that start together. Fill seats room by room by roll number (pinned seats stay); needs confirmed lists. A teacher works at the campus and is never in two places (`EXAM_DUTY_CLASH`). |
| Hall tickets | `GET /exams/:id/hall-tickets?sectionId`, `POST …/hall-tickets/release` | Printable data from the published date sheet only (`DATE_SHEET_NOT_PUBLISHED`), with rooms and seats. Release sends an event; parents see them from Part 5. |
| Demo data | `npm run seed` (clean) | approver@ is the Exam Approver. Rules for Classes VI–VIII (80/20, checked by the Principal, approved by approver@, in use), the Marks report layout approved, and Unit Test 2 (Class VIII Maths, a school day a week or more ahead, 09:00, the three Home Classrooms) with lists confirmed, the date sheet published, seats filled, Priya, Harpreet and Rajiv on duty and hall tickets released; both readiness lists are green. The test/e2e seed only gives approver@ the bundle. |

Differences from the plan: Part 1 makes only the Part 1 collections (marks, results, report cards and releases come with Parts 3 and 5). Rules go Draft → Waiting for approval → Approved → In use (Activate is its own step, so approving and switching over can happen on different days).

### Setup and planning screens (Part 2, frontend)

Code: `frontend/src/features/exams/` (`api`, `help-copy`, `bits` (readiness list with Fix buttons, status badges, tick-box chips), `overview-page`, `new-exam-dialog`, `rules-page`, `rules-editor` (the rules tabs), `layout-tab`, `planner-page` (step bar and Details), `students-step`, `datesheet-step`, `rooms-step`, `halltickets-step`, `access-page`, `upcoming-exams-card`). Guard `RequireExamAny` in `routes/guards.tsx`; print-only areas use `.sv-print` (theme.css). Tests: `src/features/exams/__tests__/exams.test.tsx` (10, helper `renderExams`) and `e2e/exams.spec.ts` (its own Playwright project, after the first one and before the academics and school specs).

Sidebar group **Exams**: Overview, Exam Rules, Exam Access. Every screen follows the year-and-campus bar.

| Screen | Route | Who | What it does |
|---|---|---|---|
| Overview | `/exams` | `exam:plan`, `exam:setup` or `exam:result:approve` | The current exam and its next step in words ("Confirm the student lists (1 section left)", "Publish the date sheet", "Release the hall tickets"), the campus readiness list with Fix buttons, **New Exam** and **Copy Last Exam** (classes, kind, layout and instructions from the last one). No exams yet → three-step Getting started. New Exam stays off, with a link to the rules, until rules are in use. |
| Exam Rules | `/exams/rules?tab=subjects\|grades\|more\|layout` (old `pass` opens grades, `combine`/`special` open more) | `exam:setup`; approvers (`exam:result:approve`) see it read-only with Approve / Send Back | No rules yet → pick a starter (radio cards) and the classes, or Copy From last year. One **status card** at the top: the state badge, the next step in one sentence, and "Checked by / on" (until filled the status says "Example: check with your board."). Tabs: **Subjects & Marks** (per class group: parts under column headings Part, What it holds, Out of, Share of 100, Exam day (Has a paper), Total (Add to total); Add Subject; **Apply To Other Classes**: same rules or a starter), **Grades & Pass Marks** (bands and level lists, which scale each class uses, then subject % and part pass marks), **Other Settings** (how exams add up, "Adds up to 100"; absent, rounding; decimals, grace, supplementary and co-scholastic behind More Options), **Report Card**. Problems from the server show in a list and beside their subject; Send For Approval is off while red ones remain. The buttons sit in a bar that stays at the bottom of the screen: Save Draft, Send For Approval, Discard Draft → Approve, Send Back (note) → Put In Use → Change Rules (new draft from the rules in use). Readiness cards (Overview, planner) list only what is left; finished items fold behind "Show what is done (N)". |
| Report Card Layout | `/exams/rules?tab=layout` | edit: `exam:setup`; approve: setup or approver | Pick a starter, tick blocks, title, up to four signatures, footer, with a live preview (a made-up student). Save Layout, **Approve Layout** (someone else), Make A New Version once approved, Add Another Layout. |
| Exam planner | `/exams/:examId?step=details\|students\|date-sheet\|rooms\|hall-tickets` | `exam:plan` | Step bar with a tick on finished steps. **Details**: edit while Draft or Planned, Make Papers Again, the exam's readiness list (Fix opens the step), Cancel Exam with a reason. **Students** (`&section=`): per section, each student's subjects (NA with the reason), joiners and leavers, "68% — review" attendance flag (review only), not taking and extra time (private note only with `exam:sensitive:view`), **Confirm List** / **Accept Change**, **Confirm All Lists**. **Date Sheet**: papers by date (List) or class × day (Grid); clashes in words beside the paper; Set Date / Edit (date within the exam, time, minutes, rooms as chips with seats and "N seats picked for M students"); Remove for papers no longer in the rules; parts with no paper and their due date; **Publish Date Sheet** (off while red clashes remain or nothing changed; optional note); Published Versions. **Rooms & Duties** (`&slot=`): one tab per paper time; **Fill Seats** (mix classes), pin and unpin seats, invigilators per room with Add, **Replace** (reason) and remove; **Print Room Lists**, **Print Duty List**. **Hall Tickets** (`&section=`): preview of each ticket, **Print Section**, **Release Hall Tickets**; dead ends point to the date sheet. |
| Exam Access | `/exams/access` | view `user:view`, change `user:manage` | Tick **Exam Office** and **Exam Approver** for each Staff or Faculty login. |
| Home | `/` | non-teachers with `exam:plan` | "Upcoming exams" card: the next three exams with their next step and Open. |

Differences from the plan: two small backend additions (`GET /exams/:id/options`, and the access list now shows every Staff and Faculty login) because the Exam Office has no access to the room and staff screens. The overview list includes cancelled exams. Printing uses the browser's print with only the hall tickets or room lists on the page (no PDF yet).


### Exam day, marks entry and review (Part 3, backend)

Code: `backend/src/modules/exams/` (`marks.cells` checks one typed cell, `marks.context` builds a sheet's columns, rows, counts and who may see or change it, `marks.service` open marks, autosave, paste, CSV, submit, My Marks and hand-over, `review.service`, `presence.service` exam-day registers and incidents, `marks.routes`). New collections: `exam_mark_sheets`, `exam_marks`, `exam_mark_history`, `exam_mark_sheet_snapshots`, `exam_presence`, `exam_incidents`. Tests: `tests/exams-marks.test.ts` (12); the builder is `marksSchool({ layout?, beforeOpen? })` in `tests/helpers.ts`.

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
| Review | `GET /exams/review?locationId&academicSessionId&examId?&status=SUBMITTED\|RETURNED\|APPROVED\|ALL`, `POST /exams/mark-sheets/:id/return { reason, cells? }`, `POST /exams/mark-sheets/:id/approve { revision }`, `POST /exams/review/approve { sheetIds, dryRun }` (`exam:marks:review`) | Each sheet with the class average and what stands out in words (zeros, absents, exempts, later, very high or low averages: information; marks for a student the register says was absent and a list changed since submit: check). Return the whole sheet or chosen cells (then only those can change). Approve: never by anyone who typed on the sheet (`SELF_APPROVAL_BLOCKED`), never after the list changed. Approve Selected says first "12 will be approved, 2 skipped: …". An approved sheet is frozen (`EXAM_SHEET_LOCKED`); changes come with corrections in Part 5. |
| Hand over | `POST /exams/mark-sheets/:id/assign { employeeId, reason }` (`exam:plan`) | Gives a sheet to another teacher working at the campus; audited; the old teacher loses access at once. |
| Exam-day register | `GET /exams/sittings/:sittingId/register`, `PUT …/register { roomId, version, entries, bookletCount? }`, `POST …/register/submit { …, rosterHash }` + `Idempotency-Key` | One register per paper and room (students with no room or seat are their own group). The invigilator on duty sees their rooms; the exam office every room; a subject teacher the no-room group. Present, Absent, Late, Left early and a booklet count; not marked = Present at submit. Not before the day of the paper (`EXAM_PAPER_NOT_YET`). Not submitted = pending, never absent. It only suggests AB on the marks sheet and never changes Module 9 attendance. |
| Incidents | `POST /exams/sittings/:sittingId/incidents { roomId?, studentId?, kind, note }` | Came late, felt ill, left early, copying suspected, something else. Private: the note is read only with `exam:sensitive:view` (others see a count); it changes nothing by itself. |

Differences from the plan: remarks are the cells of a Remarks sheet (columns REMARK and PRIVATE, the private note in its own personal field), not a separate `exam_remarks` collection, so they autosave, submit and get reviewed like marks. Class-teacher sheets are made only when the exam's report card layout shows remarks or co-scholastic areas. Exempt can be saved without a reason (so nothing typed is lost) but Submit refuses it. Empty cells in a paste or an import never clear a saved mark. Seats and duties stay with the plan: they are set before marks entry opens.

### My Marks, marks sheet, exam-day register and review (Part 4, frontend)

Code: `frontend/src/features/exams/` (`sheet-editor` checks a typed cell and autosaves, `marks-sheet-page` header, filters, grid, Submit and review bars, `sheet-phone` one student at a time, `sheet-tools` saving line, conflict note, Paste, CSV, Exempt reason, rubric levels, student panel, `remarks-view`, `marks-step` the planner's Marks step, `register-page`, `my-marks-page` (also the home "Marks due" card), `review-page`). One small backend read: `GET /exams/mark-sheets/:id/history?studentId=` (one student's changes on a sheet, newest first; private notes and Exempt reasons follow the sheet's own rules; a student not on the sheet is 404). Tests: `src/features/exams/__tests__/exams.test.tsx` (20) and `e2e/exams.spec.ts`.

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

Differences from the plan: the marks sheet and the remarks share one page (`/exams/remarks/:sheetId` opens the same screen in its remarks layout), and review happens on that page too rather than a separate read-only copy. Grade cells are typed (the level names are listed above the table and shown under each cell); level buttons are on the phone and in the rubric dialog. The planner gained a sixth step, Marks, so the exam office can open marks entry and hand sheets over.

### Results, report cards, release, corrections and parents (Part 5, backend)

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

Differences from the plan: the routes are `/exams/student-results/:id/explain`, `/exams/:id/release` and `/release/preview` (not `/releases`), and the parent's list is `/exams/parents/me/children/:studentId`. Calculation waits only for subject sheets; unapproved remarks or co-scholastic sheets block the release instead. Grace is added at the subject total. Approving a correction works the section out again and, when only that student's result changes and the section was approved, approves the new calculation with it (its approver saw the impact). An exam with a released card cannot be cancelled. The seeded Unit Test 1 covers every Class VIII section, so parent@ sees Arjun's card (8-A).

### Results, report cards, parents and reports (Part 6, frontend)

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

Small backend additions: `POST /exams/corrections/preview` (`exam:correct`: the impact of a correction, nothing saved); `canApprove` / `whyNotApprove` on each section of the readiness; section ids on corrections and queries; the subjects of a parent's card; `supplementaryOf` on a parent's exam; the exam result behind a promotion reason. A message written with a correction now reaches the parent only once that correction is decided.

Differences from the plan: making report cards is its own button between Approve and Release. Needs Attention shows who fixes it and the fix button on the row itself, so there is no extra side panel. Teachers' corrections start from the result (or a parent's question), not from the marks sheet.
