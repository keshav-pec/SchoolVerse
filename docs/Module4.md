# SchoolVerse — Module 4: Student & Parent Management (built)

Source of truth: `../../School_ERP_Module_04_Student_Parent_Management_PRD_v2.1_Functional_Parity_UX_Enhanced.pdf` · Depends on Modules 1–3.
Status: complete (Parts 1–4). MFA is skipped. Routes and screens: end of this file. Security checklist: `backend/docs/SECURITY_GATE.md` (child-data section). Field inventory: `backend/docs/DATA_INVENTORY.md`.

**Goal:** add a student **once**, give them a permanent **Admission Number**, link **parents and guardians**, place them in a **class, section and subjects each year**, and keep the **whole history** until they leave. Parents get a login that shows **only their own children**.

**Golden rules**
- A Student exists once. Class, section and subjects change every year, so they live in **Enrollment** rows. The current class and section are calculated, never stored on the student.
- The Admission Number is for life. A Roll Number belongs to a section and can change.
- A parent is a linked **person**, never text on the student. A guardian is not a login, and an emergency contact is not portal access.
- Nothing is deleted. Moves, promotions and exits close old rows and create new ones.
- The server enforces access. Hiding something in the UI is never the control.

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Reuse | Module 1–3 plumbing (`tenantScope`, `recordAudit`, `withTransaction`, `requirePermission`, error catalog, `@shared`, dependency registries, `academicService`, `employeeService`). Accounts, tokens, private files, signed URLs, security events and CSV come from `platform/identity/` | One identity system |
| Code location | `backend/src/modules/students/`; frontend `features/students/` and `features/parent/` | Same layout as Module 3 |
| Shared person | Students, guardians and employees share the Module 3 `people` collection. What a person is comes from the rows that point to them | A teacher who is also a parent is one person |
| Entity split | `students` → `student_admissions` (`isCurrent` marks the current one) → `student_enrollments` (one per session) → `student_section_assignments` + `student_subject_enrollments` | Current class and section are calculated |
| Enrollment state | Stored `OPEN`, `COMPLETED`, `WITHDRAWN`, `TRANSFERRED`, `CANCELLED`; the shown status adds `PLANNED` and `ACTIVE`. One `OPEN` enrollment per student per session (partial unique index) | Blocks double enrollment |
| Dates, not flags | Enrollments, placements, subjects and guardian links store `effectiveFrom/To` + `cancelledAt`. The phase is worked out in the school time zone | No nightly job, history never overwritten |
| Parent login | A normal `users` row (role `PARENT`, `personId`) using the Module 3 activation, reset and suspend code. Siblings reuse one account | "Parent account reuses common IAM" |
| Parent access | Only through an active guardian link with `portalEnabled` and the capability (`ACADEMICS` or `FEES`), checked in the database on every request (`parentAccess.ts`). Any failure is **404** + `PARENT_ACCESS_DENIED` | Removing access works on the next request |
| Faculty access | `studentAccess.ts`: the student must be in a section the teacher is assigned to today (the whole class for Coordinator / HOD). Faculty get `FacultyStudentSummaryDTO` only; outside scope is 404 + `CROSS_SCOPE_DENIED`. Staff get 403 | "Faculty sees assigned students only" |
| DTOs | `toStudentDirectoryDTO`, `toStudentAdminProfileDTO`, `toStudentAcademicContextDTO`, `toFacultyStudentSummaryDTO`, `toParentStudentSummaryDTO`, `toExportRow(purpose)`. Every field is classified in `data-classification.ts` | No route sends a Mongoose document |
| Concurrency | Editable rows carry `version` (stale PATCH → `VERSION_CONFLICT`). Strict Zod rejects `status`, `admissionNumber` and unknown keys in a PATCH | No silent overwrite |
| Other modules | Read students only through `studentService` (`getStudentContext`, `listStudentsForSection`, `listGuardiansForStudent`, `assertStudentUsable`). Hooks in `students/hooks.ts` (`registerStudentHistoryCheck`, `registerEnrollmentHook`) | No second student roster |

## Simplifications versus the PRD

| PRD item | What we do | Later |
|---|---|---|
| Statuses `SUSPENDED`, `ARCHIVED` | `DRAFT → ADMISSION_PENDING → ACTIVE ↔ INACTIVE → WITHDRAWAL_INITIATED → WITHDRAWN / TRANSFERRED_OUT / COMPLETED_SCHOOLING` | Suspension, archive |
| Admission Number correction | Locked once saved | Correction with approval |
| Protected external IDs | `student_external_ids`, plain text, never in lists or exports | Encryption |
| Parent contact verification | The activation link is the verification | Phone OTP |
| Parent edits of child data | Change requests only (admin approves) | Low-risk direct edits |
| Pickup, consent, age-aware flags | `pickupAllowed` stored, unused | Gate pass, consent |
| Different-board transfer mapping | Subjects not copied; the admin picks again | Automatic mapping |
| Async import, Excel | CSV in one request, safe to retry | Job queue, XLSX |
| Malware scan, alerts, MFA | Same as Module 3 (EICAR port, events recorded), MFA skipped | ClamAV, rules, MFA |
| Student login | Not supported (PRD V1) | — |
| Email / SMS | `Notifier` port + dev outbox | Real provider |

## Behaviour worth knowing

- **Permissions:** `student:view`, `view_personal`, `manage`, `enroll`, `documents`, `lifecycle`, `approve_changes`, `import`, `export`; `guardian:manage`; `parent_access:manage`. School Admin has all. Faculty access is derived (above). Staff and Parent get none.
- **Admission Number:** `AUTO` (prefix + location code + year + sequence, e.g. `GPS/2027/00482`, counter taken inside the creating transaction) or `MANUAL`. Upper-case, unique among current admissions (partial index on `isCurrent`; an existing database runs `npm run migrate:admission-index` once), never editable.
- **Quick Add** (`POST /students`) creates person, student, admission, enrollment, section and roll, mandatory subjects and guardian in one transaction. Possible duplicates (same admission number, legacy ID, name + DOB, near name + DOB, guardian phone + first name) need `confirmNotDuplicate: true`. Migration mode keeps the original admission date and number. `draft: true` saves a `DRAFT` with just a name; `activate` needs admission, enrollment and a guardian. Only a `DRAFT` with no history can be deleted (`STUDENT_HAS_HISTORY`).
- **Guardians:** `/guardians/match` finds an existing parent as soon as a phone or email is typed; a sibling links the same person. One active primary per student (the flag moves in one transaction). Emergency contact is independent of portal access. A parent's contact is edited once for every child. Ending a link with no date ends it now (last day = yesterday); a link that began today is cancelled instead.
- **Enrollment and sections:** the class must be offered at the location (`CLASS_NOT_OFFERED_AT_LOCATION`), the section must belong to the class (`SECTION_CLASS_MISMATCH`), and a full section warns or blocks by `sectionCapacityPolicy` (default `WARN`). Roll numbers are typed or `AUTO`, unique in a section among open rows, and can be renumbered in bulk. A mid-year section change ends the old row the day before (cancels it if it began today) and writes a `student_transfer_events` row.
- **Subjects:** mandatory subjects are added automatically (safe to repeat). A save sends the full wanted set. The checker uses Module 2 rules: choice groups, requires/excludes, and programme rules for the student's **own class only**. STREAM programmes allow only their subjects plus mandatory; FLEXIBLE ones use the class groups. A programme change previews kept / added / no longer valid / undecided and saves only with `confirm: true`. Module 2's per-section subject lists are **not** enforced here yet. Faculty see the subjects they teach (`SUBJECT_FACULTY`) or all of them (class teacher, coordinator, HOD).
- **Parent portal:** `/parent/*`, role PARENT only (other roles 403). Enabling the portal needs a guardian email (`GUARDIAN_EMAIL_REQUIRED`) and reuses an existing parent user. Removing access is per child. Bulk invite returns invited / reused / skipped. Parents can also pick a child's electives (`/parent/children/:id/subject-choice`). Parents are not redirected from other routes (they land on `/restricted`). "No longer have access" vs "Not found" is decided by sessionStorage `sv.parent.seen`, because the API 404s both.
- **Documents:** Module 3 checks (5 MB, magic bytes, scan, private storage, sha256). Completeness is checked against a fixed list (birth certificate, previous school record, ID proof, photo, TC for students who joined from another school). `POST /student-documents/:id/download` has no route permission: the service checks it (`student:documents`, or a parent for a parent-visible type), else 404. The TC this school issues does not count as the previous school's TC.
- **Change requests:** a parent asks to change a legal name, DOB or their own contact. One pending per student + field + parent. Approval applies the change in one transaction.
- **Location transfer:** validate first. The old enrollment becomes `TRANSFERRED` and the new one is `MID_SESSION_TRANSFER`, keeping the same student, admission number and guardians. A different board means subjects are not copied (`SUBJECT_MAPPING_REQUIRED`).
- **Promotion:** readiness puts each student in READY or NEEDS_REVIEW with a reason. The next class is master `sequenceNumber + 1` offered at the same location; nothing higher in the FROM session means last class (`PASSED_OUT` → `COMPLETED_SCHOOLING`). The bulk run uses one transaction per student, ends the old enrollment on the FROM session's end date (only `state` and `outcome` change), carries electives only when the copied choice is fully valid (else "choice pending"), and skips students already promoted. Decisions: `PROMOTE`, `REPEAT`, `LEAVING`, `HOLD`.
- **Withdrawal:** a future leaving date stays `WITHDRAWAL_INITIATED` (completing early is `WITHDRAWAL_NOT_DUE`; `processDueWithdrawals()` runs at startup and hourly and audits as SYSTEM via `systemContext(tenantId)`). A destination school or reason `TRANSFER_TO_OTHER_SCHOOL` gives `TRANSFERRED_OUT`. Parent access ends on exit and on PASSED_OUT.
- **Transfer Certificate:** Requested → Pending Clearance (while dues are PENDING; approve again once CLEARED) → Approved → Issued. An issued TC is locked (`TC_ISSUED_LOCKED`); a duplicate is a new row with a reason. Numbers `TC/<session code>/0001` come from `student_counters` and are never reused. Finance can clear dues automatically (Module 7).
- **Readmission:** reuses the student and person, adds a `READMISSION` admission and enrollment, follows `readmissionPolicy` (`KEEP_OLD` / `ISSUE_NEW`) for the number, and asks to re-confirm the old guardians.
- **Import:** CSV → mapping (suggested from headers) → validate → issues (grouped, downloadable CSV) → commit only READY rows, one transaction per student. Parent name is required, same name + DOB is an error, and the idempotency key (file hash + row + admission number) is claimed on the row before the student is made, so a re-run never duplicates.
- **Export and logs:** purposes `DIRECTORY`, `ACADEMIC`, `GUARDIAN_CONTACTS` (`student:export`), formula cells escaped, private 15-minute link. `REDACT_PATHS` covers guardian phone and email, DOB, external IDs and import rows.
- **Routing:** `lifecycleRouter` is mounted **before** `studentRouter`, otherwise `/students/imports` reads as `/students/:id`.
- **Needs Attention:** Student setup, Family, Subjects, Parent access (invited but never signed in, or access removed; not "has no login"), Transfers, Exit, Data quality (duplicate parents). DOCUMENTS and PROMOTION are `followUp` groups: shown under "Follow up" and left out of `counts.needsAttention` and the badge. PROMOTION appears only when a PUBLISHED or ACTIVE session starts after the scoped one.
- **UI:** the context bar (year + campus, `StudentContextProvider` + `ContextBar`) is reused by Modules 5–7. Quick Add drawer with the matched-parent card and recommended section, plus a Full Admission Form (its 11 steps were designed here because the PRD PDF was unreadable) and a Migration switch. Student tabs (`?tab=`): Overview `overview` (includes Admission), Class & Subjects `academic`, Parents & Guardians `guardians` (includes Parent Access), Transport & Hostel `transport-hostel` (placeholder), Documents `documents`, Transfers & Exit `exit`, History `history`. Old `?tab=admission` and `?tab=access` still land on the merged tabs. Also Families, Promotion, Exits, Imports, Requests, My Students and the mobile-first parent portal. Wording lives in `features/students/help-copy.tsx`.
- **Tests:** QA I1–I11, E1–E12, P1–P9, S1–S9, L1–L14, M1–M9 in `students.test.ts`, `student-lifecycle.test.ts` and the `security.test.ts` route matrix; frontend `students` and `parent` tests; e2e `students.spec.ts`.

## Assumptions still open

1. One school per tenant, so routes carry no `schoolId`.
2. A parent logs in with **email only**. A guardian with no email can be a contact but not a portal user.
3. One account has one role. A teacher who is also a parent needs a second login (another email).
4. Roll numbers are unique inside a section; a new section or year gives a new one.
5. A full section is a **warning** by default; the school can make it a blocker.
6. Attendance, exams, homework, communication, transport and library read students only through `studentService.getStudentContext()`.

---

## Routes and screens

Moved here from the README. New parts add theirs to this section.

### Parts

| Part | Scope | Status |
|---|---|---|
| 1 | Student and admission master, admission numbers, guardians and sibling reuse, enrollments, sections and roll numbers, subjects with the choice checker, history, faculty-scoped access (API) | ✅ Done |
| 2 | Student & Family screens: persistent year and campus, Quick Add and Full Admission Form, student profile, Families, subject choice checker, Needs Attention, My Students | ✅ Done |
| 3 | Parent access, documents, transfers, promotion, exit and TC, readmission, CSV import, student context service (API) | ✅ Done |
| 4 | Parent portal, lifecycle screens (documents, parent access, transfers and exit with TC, promotion, imports, change requests), full Needs Attention, e2e, child-data security gate | ✅ Done |

### API routes (Parts 1–2)

| Area | Routes |
|---|---|
| Admission numbers | `GET`/`PUT /admission-number-settings` · `POST /admission-numbers/preview` |
| Students | `GET`/`POST /students` · `GET /students/attention` (Needs Attention and the counts strip) · `POST /students/duplicate-check` · `GET`/`PATCH`/`DELETE /students/:id` · `GET …/completeness` · `…/academic-context` · `…/history` · `POST …/status` · `…/activate` · `…/admission` · `GET`/`POST …/external-ids` · `POST /external-ids/:id/end` |
| Parents and guardians | `GET /guardians` (Families list) · `POST /guardians/match` · `GET /guardians/:personId/children` · `PATCH /guardians/:personId` · `GET`/`POST /students/:id/guardians` · `POST …/link-existing-guardian` · `PATCH /guardian-links/:id` · `POST …/:id/end` |
| Enrollment, section, subjects | `GET`/`POST /students/:id/enrollments` · `PATCH /student-enrollments/:id` (programme change previews until `confirm: true`) · `POST …/complete` · `…/section-assignment` · `PATCH /student-section-assignments/:id` · `POST /students/:id/section-transfer` · `POST /sections/recommend` · `/sections/roll-numbers/bulk` · `GET`/`POST /student-enrollments/:id/subjects` · `…/subjects/initialize` · `…/subjects/validate-selection` · `POST /student-subject-enrollments/:id/end` |

### Student screens (Part 2)

| Route | Who | What |
|---|---|---|
| `/students` | School Admin | The student list with search, Class, Section, Status and More Filters. A strip above it puts **Needs attention** first. `/students/new` opens the same page with **Add Student** open. |
| `/students/attention` | School Admin | **Needs Attention**, grouped as Student setup, Family and Subjects. Each row has a **Fix** button that opens the right drawer on the student (`?fix=`). A count badge sits in the sidebar. |
| `/students/:studentId` | School Admin (full record) · Faculty (short summary) | Tabs `?tab=`: `overview`, `academic` (Class & Subjects), `guardians` (Parents & Guardians), `access` (Parent Access), `documents`, `admission`, `exit` (Transfers & Exit), `history`. A student outside a teacher's sections shows **Not found**. |
| `/families`, `/families/:personId` | School Admin | Every parent once, with all their children. Parent details are edited once. **Link Existing Student** and **Add New Child** reuse the parent. |
| `/my-students` | Faculty | Cards with name, class, roll and the subjects the teacher teaches. No contact, address or birth date. |

The **year and campus bar** at the top of the admin pages ("2026-27 · Mohali Campus") is chosen once and remembered on the device. The list, Quick Add and Needs Attention follow it. Wording for these screens is in `frontend/src/features/students/help-copy.tsx`.

**Things that differ from the plan.** The **Full Admission Form** has 11 steps: Student, Personal, Admission, Previous School, Class, Subjects, Parent, Emergency, Address, Notes, Review. The "Subject choice pending" list filter is not a filter: those students are on Needs Attention → Subjects. Part 2 added two read-only backend routes the screens need: `GET /students/attention` and `GET /guardians`.

### Parent access, lifecycle and import (Part 3, API)

All routes are under `/api/v1` and return the standard `{ data }` / `{ error }` envelopes.

| Area | Routes | Needs |
|---|---|---|
| Parent logins | `POST /guardian-links/:id/enable-portal` (reuses the parent's login, or sends an activation link), `…/revoke-portal` (one child only), `…/resend-invitation`, `GET /students/:id/parent-access`, `POST /parents/invitations/bulk` | `parent_access:manage` |
| Parent portal | `GET /parent/children`, `GET /parent/children/:studentId`, `…/documents`, `POST …/change-requests`, `GET /parent/change-requests`, `POST /parent/change-requests/:id/cancel` | Parent login only. A child that is not theirs is a 404. |
| Documents | `GET/POST /students/:id/documents`, `POST /student-documents/:id/download` (signed link, 60 s), `DELETE /student-documents/:id` | `student:documents` (download: also a parent for their own child) |
| Change requests | `GET /student-change-requests`, `POST …/:id/approve`, `POST …/:id/reject` | `student:approve_changes` |
| Campus transfer | `POST /students/:id/location-transfer/validate`, `POST /students/:id/location-transfer`, `GET /students/:id/transfers` | `student:lifecycle` |
| Promotion | `GET /promotions/readiness`, `POST /promotions/recommend`, `POST /promotions/bulk`, `POST /students/:id/repeat` | `student:lifecycle` |
| Exit | `GET/POST/PATCH /students/:id/withdrawal`, `…/withdrawal/complete`, `…/withdrawal/cancel`, `POST /students/:id/readmit` | `student:lifecycle` |
| Transfer Certificate | `GET/POST /students/:id/transfer-certificates`, `PATCH /transfer-certificates/:id`, `…/approve`, `…/issue`, `…/duplicate`, `…/cancel` | `student:lifecycle` |
| Import | `GET /students/imports/template.csv`, `POST /students/imports` (CSV), `GET /students/imports/:id`, `…/map`, `…/validate`, `…/rows`, `PATCH …/rows/:rowId`, `…/issues`, `…/issues.csv`, `…/commit`, `GET /students/imports/choices?locationId=&academicSessionId=` (classes and sections before any upload) | `student:import` |
| Export | `POST /students/exports` (Directory, Academic, Parent contacts) | `student:export` |
| Context | `GET /student-context?studentId=&academicSessionId=&date=` (admin, a teacher in scope, or a parent) | — |

A sample file for the import is `backend/seed/students-sample.csv` (with a few mistakes on purpose). The hourly job `processDueWithdrawals` finishes withdrawals whose leaving date has come.

**If you already have a database from before Part 3,** run `npm run migrate:admission-index` once in `backend/`. It changes one index (the admission number is now unique among *current* admissions, so a readmitted student can keep their number) and never touches data. A fresh database needs nothing. Then run `npm run seed` again to load the Part 3 demo data.

### Lifecycle screens and the parent portal (Part 4)

| Route | Who | What |
|---|---|---|
| `/students/:id?tab=access` | `parent_access:manage` | Each parent's portal state (Not invited, Invited, Has access, Access removed). **Invite Parent** reuses an existing login ("Priya already has a login. We'll use it."), **Resend**, **Remove Access** (this child only). |
| `/students/:id?tab=documents` | `student:documents` | Completeness line ("0 of 4 done. Missing: …") with an Upload button, upload (open by itself while there are no files), download by a one-minute link, delete. |
| `/students/:id?tab=exit` | `student:lifecycle` | Moves (history), **Move To Another Campus** (check first, board change → choose subjects again), **Start Withdrawal** with its checklist, **Finish Exit**, the Transfer Certificate steps (Requested → Waiting for dues → Approved → Issued, locked after issue, **Issue Duplicate** with a reason), **Re-admit** for students who left (then confirm the parents). |
| `/students/requests` | `student:approve_changes` | **Parent requests**: changes parents asked for, values masked, **Approve** / **Reject** with a note. Sidebar badge with the pending count. |
| `/students/promotion` | `student:lifecycle` | Exception first: "N checked. N ready. N need a look." Needs-a-look rows grouped by reason with Promote / Repeat / Leaving / Hold and a section picker; the ready group is collapsed. **Promote All Ready Students** confirms, then shows done / skipped / failed with the reason. Safe to run again. |
| `/students/exits` | `student:lifecycle` | To finish (TCs and due withdrawals), leaving soon, left this year. |
| `/students/imports`, `/students/imports/:id` | `student:import` | Upload a CSV (Existing Students or New Admissions), sample template, **See Allowed Values** (classes and sections of the campus and year, gender, relationship; press to copy; also in the review page header), match only the unmatched columns, "N rows: N ready, N need attention", problems grouped by kind with the fix, **Download Error Report**, **Import Ready Rows** (never duplicates). |
| `/parent`, `/parent/documents`, `/parent/requests` | Parent | Mobile-first portal with its own layout (no admin sidebar): Home has the child switcher (kept in the URL as `?child=`), class and section, roll number and subjects (there is no separate My Child page; `/parent/children/:studentId` redirects to Home). Documents lists everything the school shared; Requests is **Ask For A Change**. Another family's child is "Not found"; a child whose access was removed during the visit says "You no longer have access to this child". |

**Needs Attention** now also has Parent access (invited but not signed in, access removed), Transfers (subjects to choose after a campus move), Leaving school (due withdrawals, TCs on their way) and Possible duplicates (same name and birth date; parents with the same phone). Missing documents and promotion review are listed under **Follow up**: they are not counted in the sidebar badge. The `/students` strip adds the share of active students with a parent login and the withdrawals this year. Parents who sign in land on `/parent`; staff and admins who open `/parent` see Not Found.
