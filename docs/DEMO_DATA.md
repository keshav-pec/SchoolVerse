# SchoolVerse demo data

Moved here from the README. Sign-in accounts and the demo password are in the README under Getting started.

**Two flavours of demo data.** `npm run seed` loads a **clean** Greenfield: a school that is running smoothly, so the admin sees almost no alerts. Panchkula is archived, every section at Mohali and Chandigarh has a Home Classroom (carried forward to 2027-28), every student is placed with subjects chosen and documents on file, every class has a fee plan, October and November are billed, payments are checked and matched, everyone has a salary, and the finished months are closed. The backend tests and the Playwright e2e server load the same data **with deliberate exceptions** (drafts, a pending invitation, a leaver, plan clashes, unmatched bank lines and so on), which this page describes. Those exceptions are not in the clean seed.

## People (Module 3)

Greenfield's people (Module 3, all synthetic): about ten employees across Mohali and Chandigarh. `faculty@` and `staff@` are linked to employees; `admin@` is deliberately not. **neha.bansal@greenfield.demo** is a login that is still **waiting to be activated**: open the web app's **/dev/outbox** page (on the sign-in page: forgot password → "Open the dev outbox"), follow her link, choose a password and sign in. The lab assistant (Kavita Rani) is an employee with **no login at all**. Four faculty members have a PDF each, several staff have restricted details (IDs start with `TEST`, bank accounts look like `00000000nnnn`), and Priya has a pending legal-name request waiting in the approvals inbox.

## Students (Module 4)

**Students (Module 4, Greenfield, all synthetic).** About 40 students in 2026-27 over Mohali and Chandigarh, with the required subjects added. Emails end in `.demo` and phones look like `+91 90000 0nnnn`. Admission numbers are automatic (`GPS/2026/00001`…); most students were added as existing students with their original admission number and date. Look for these cases:

| Case | Where to look |
|---|---|
| Two siblings under one parent | Riya (VI-A) and Arjun (VIII-A) Kaur share the parent Simran Kaur (`parent@greenfield.demo`). Open **Families** → Simran Kaur. |
| A student with three guardians | Aarav Malhotra (VIII-B): primary mother, father, and an emergency-only grandmother with no access. |
| A section change in the middle of the year | Kabir Singh moved from VIII-A to VIII-B on 1 September. Open his **History** tab. |
| Drafts | Tara Mehra (a name only) and Ishaan Gill (admission pending, no section, no parent). Both are on **Needs Attention**. |
| A subject choice not made yet | Zoya Khan (VI-A) has no first language. Open **Change Subjects**: pick Hindi and Punjabi together to see the checker say what is wrong. |
| A parent with two children, already signed in | `parent@greenfield.demo` (Simran Kaur) has portal access to Riya and Arjun. Sign in: the portal opens with a switcher for the two children. |
| A pending invitation | Farah Khan (Zoya's mother) was invited and has not activated. Her link is in the dev outbox (`/dev/outbox`). Zoya is on **Needs Attention → Parent access**. |
| Access removed for one child | Meena Malhotra (Aarav's mother) was invited, then her access was removed. She keeps her login. Aarav's **Parent Access** tab shows “Access removed”. |
| A student who is leaving | A Chandigarh Class VIII student leaves on 31 March 2027 (moving to another school); their Transfer Certificate has not been requested yet. |
| A Transfer Certificate waiting for dues | Another Chandigarh student's certificate is in **Pending clearance** (dues not cleared). |
| Promotion to 2027-28 | 2027-28 is **published**: open **Students → Promotion**. |
| An import file | `backend/seed/students-sample.csv` has a few mistakes on purpose: upload it on **Students → Imports**. |

There is no student login. `faculty@greenfield.demo` sees only students in the sections they teach, on **My Students**. A parent login sees only their own children, in the parent portal.

## School, locations and academic data (Modules 1–2)

The seed also creates each tenant's School Master and the PRD §19 location dataset for Greenfield:

| Location | Code | Primary | Status |
|---|---|---|---|
| Mohali Campus | MOH | Yes | Active |
| Chandigarh Campus | CHD | No | Active |
| Panchkula Campus | PKL | No | Draft |

**Academic data (Greenfield).** The seed also loads the PRD §23 dataset: session **2026-27 (Active)** with Mohali on CBSE and Chandigarh on the state-board test template (classes Nursery–XII at Mohali, Nursery–VIII at Chandigarh, sections VIII-A/B/C, a Class VI language choice group, Class XI Science / Commerce / Humanities / Flexible programmes, two terms) and **2027-28**, created by cloning it and then published (Module 4 does this so promotion can be tried). Riverside has no academic data. Boards, rule versions and the 17-class master are built-in reference data shared by every school.

Greenfield's first-time setup is **completed**, so its admin goes straight to the app. Riverside Academy has one active campus that reuses the code `MOH` (codes only have to be unique within a school) and an unfinished setup. A workspace you create through **Sign up** always starts in the wizard.

## Campus (Module 5)

**Campus data (Greenfield).** Mohali has the Main Academic Block (Ground: G01, G02, Chemistry Lab · First: Room 101–110, Computer Lab 1, Activity Room) plus a Playground and an Assembly Ground. Room 110 is small (30 seats), Room 109 is large (60 seats) and the Activity Room has no seat count, so Needs Attention has something to show. No Home Classrooms are seeded on purpose: **Campus → Classroom Allocation** opens with suggestions ready to accept. Mohali has more sections (16) than classrooms, so a few sections land under **Needs a look** until more rooms are added (for example with the Room Generator). Section sizes are counted live from the student records, never typed in.

## Timetable (Module 6)

Seed: `npm run seed` builds Class VIII at Mohali (Maths 6, Science 5, Social Studies 4, PE 2, Art 2 a week) with the real Smart Draft and publishes it from today with zero clashes, zero warnings and zero Needs Attention. Every other subject of the campus is set to 0 periods ("not on the timetable yet"). The test and e2e seed (`seedDemo()` without `clean`) has no timetable, because the Playwright specs create their own.

## Attendance (Module 9)

Seed: `npm run seed` publishes Daily attendance rules at Mohali from three weeks back and submits the roll call of every Mohali section with students on every school day since, today included, so nothing is Missing. A few students were away now and then (one per section a day at most, nobody twice), so no one is near the 75% line and no day looks unusual. Past absences make no parent alert, and today everyone is present. Two things wait for the admin under **Needs Attention**: Priya's request to change one 8-A mark from Absent to Present, and Simran's (parent@) leave request for Arjun for the next two school days. The test and e2e seed (`seedDemo()` without `clean`) has no attendance, because the specs publish their own rules.

## Exams (Module 10)

Seed: `npm run seed` gives `approver@greenfield.demo` the **Exam Approver** bundle, puts Exam Rules for Classes VI–VIII at Mohali in use (the 80/20 starter, Checked by the Principal, approved by approver@) and approves the **Marks report** card layout. **Unit Test 2** (Class VIII, Mathematics) is on the first school day a week or more from today, 09:00 to 10:00 in the three VIII Home Classrooms: the student lists are confirmed, the date sheet is published (version 1), every student has a seat, Priya, Harpreet and Rajiv are on duty, and hall tickets are released. Both exam readiness lists are green. The test and e2e seed only gives approver@ the bundle; the specs make their own rules and exams.

## Finance (Module 7)

**Seed data (demo).** Greenfield has the standard chart, FY 2026-27, a State Bank account (••••1234), fee types, the **Class VIII plan** (published, assigned to the Class 8 students), a sibling concession, one late fee rule (“Late fee for the whole school”: ₹100 once, 5 days after the due date), October billed and November checked but not issued. Deliberate exceptions: one Class 8 student with no plan, one with two matching plans, and a Sports Fee with no tax code. `accounts@greenfield.demo` (Accountant + Fee Manager + Cashier) and `approver@greenfield.demo` (Approver) sign in with the demo password. `parent@greenfield.demo` (Simran) sees Riya and Arjun under Fees.

**Seed data (demo, Part 4).** At Mohali: a cash box; salaries for seven staff (Basic + 40% HRA, approved), this month's days for all but Rohan Gill, and Kavita has no bank account, so the payroll run opens with exactly two people who need action; the PF, ESI and PT rules stay **demo values**; Riya Kaur has a plan of her own, so the family has two children with bills; a payment reported at the office and a NEFT payment entered at the counter, both waiting for a check; a State Bank statement with five lines (those two payments, an SMS charge, interest, an unknown credit); a vendor, a posted electricity expense, a supplies purchase whose GST waits for a decision, and a vendor bill that needs approval; last month's purchases next to an uploaded government GST file, with one of each result (matched, amounts differ, not in the file, not in our books, and a bill number that is only nearly the same); GST returns filed for April to August, September's GSTR-3B waiting for its proof check, and October's GSTR-1 approved just before more bills were added, so its numbers have changed.

**Clean demo (`npm run seed`, since 2026-12-18).** The finance story is a school that has been running for a while, with almost nothing to fix:

- **Fees:** every class at both campuses billed for the last two months (bill date the 5th). Almost every family paid by UPI or NEFT in the first week, each payment verified and matched to a bank line. Three Mohali families still owe last month (₹11,000 in all, never the demo parent). Two late payers paid this week.
- **Payroll:** last month's payroll at both campuses is worked out, approved by approver@, paid on the month's last day and verified. Payslips show on My Salary.
- **GST:** set up and active, with a made-up GST number and a tax code on every fee type (example rates). Arjun and two classmates are in the **Robotics Club** (₹800 a month + 18% GST), so their bills mix exempt and taxable lines and print as "Invoice-cum-Bill of Supply".
- **GST on purchases:** last month's two purchases, one claimed and one not, are both in the government file that Gurpreet uploaded. Gurpreet (accounts@) works at both campuses, because they share one GST number. So does the Principal (approver@), who approves the returns.
- **GST returns:** every month before last month is filed and paid, and the payments are on the bank statement. Last month's GSTR-1 and GSTR-3B were prepared by Gurpreet and wait for approver@. If the data is loaded after the due date, the date is moved so the month doesn't open as late. The acknowledgement numbers and files are made up. To show the whole month: approve GSTR-1 as approver@, download the file and save a proof as accounts@, confirm it as approver@, then do the same for GSTR-3B and record its tax. The month then says **Month Done**.
- **Spending:** this month's electricity (₹3,200) and supplies (₹5,000 + GST, claimed) were paid from the bank. A ₹30,000 vendor bill was approved and is not due yet.
- **Bank and close:** every bank line is matched. Every finished month is closed. This month is open for the demo: bill it, run its payroll.

The Overview shows ₹4,000 collected today, nothing in the To do list and all setup done.

The Income and Expenditure report shows a deficit, because the demo school has few students and a full staff.
