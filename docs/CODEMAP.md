# SchoolVerse code map

Read this at the start of a module or part, with that module's `docs/ModuleN.md`. The README is setup notes for people; you don't need it to build.

## Layout

- **backend/** (Express 5 · TypeScript · Mongoose 9 · Zod 4 · Vitest): `src/modules/<area>/` (models, services, routes), `src/shared/` imported by both projects as `@shared` (schemas, roles, permissions, error codes, DTOs; no copy to keep in sync), `tests/`, `seed/`, `docs/` (`SECURITY_GATE.md`, `DATA_INVENTORY.md`).
- **frontend/** (React 19 · Vite 8 · Tailwind 4 · React Router · TanStack Query · react-hook-form): `src/features/<area>/` (pages, `help-copy.tsx`, `__tests__/`), `src/components/ui/` (Combobox, fields, tooltip), `src/components/sv/` (TabIntro, HelpHeading, PageHeader, BackLink, StatTile, dialogs, CSV import, documents …), `src/components/finance/` (Money, MoneyField …), `e2e/` (Playwright + `helpers.ts`).

## Where each module lives

| Module | Backend `src/modules/` | Frontend `src/features/` | Docs |
|---|---|---|---|
| 1 School & Locations | `school`, `locations`, `setup`, `master`, `audit`, `dependencies` | `school-profile`, `locations`, `setup` | `Module1.md`, `Modules1-2-routes.md` |
| 2 Academic structure | `academic` | `academic` | `Module2.md`, `Modules1-2-routes.md` |
| 3 Faculty & Staff | `staff` | `people`, `me` | `Module3.md` |
| 4 Students & Parents | `students` | `students`, `parent` | `Module4.md` |
| 5 Buildings & Rooms | `spaces` | `spaces` | `Module5.md`, `spaces/CONTRACTS.md` |
| 6 Timetable | `timetable` | `timetable` | `Module6.md`, `timetable/CONTRACTS.md` |
| 7 Finance | `finance` | `finance` | `Module7.md`, `FINANCE_RUNBOOK.md` |
| 8 GST | `gst` | `gst` | `Module8.md` |
| 9 Attendance | `attendance` | `attendance` | `Module9.md` |
| 10 Exams | `exams` | `exams` | `Module10.md` |

Shared screens: `home` (dashboards and Today cards), `auth`, `errors`.

## Reading other modules

Never query another module's collections or keep your own copy of its data. Store the id and ask its service:

- **Locations:** `masterService` (`modules/master/master.service.ts`): `getSchoolContext`, `listLocations`, `getLocation`, `validateLocations`, `assertOperationalLocation`, `getPrimaryLocation`, `registerLocationDependency`.
- **Academic structure:** `academicService` (`modules/academic/academic.service.ts`): `getContext`, `assertClassOfferingUsable`, `assertSectionUsable`, `assertSubjectOfferingUsable`, `registerAcademicDependency`.
- **Employees:** `employeeService` (`modules/staff/employee-contract.ts`): `getEmployeeSummary`, `assertEmployeeUsable`, `listFacultyForSection`.
- **Attendance:** `attendanceService` (`modules/attendance/attendanceService.ts`): `getDayStatus` (a missing register is `NOT_SUBMITTED`, never absent), `getStudentSummary`, `getStudentStats` (the official percent, "X of Y", completeness and shortage state; evidence only, never an exam decision), and `getStatsForStudents` (the same numbers for many students at once; the exam Student Lists use it).
- **Exams:** `examService` (`modules/exams/examService.ts`): `getActiveRules` (the Exam Rules in use at a campus and session, or null), `listExams`, `getExam`, `getAnnualOutcome` / `getAnnualOutcomes` (the year's outcome from "How exams add up", approved results only, with `correctedAt`; Module 4's promotion plan reads it). Marks stay inside the module: only approved sheets count. Exams store room ids only and read rooms, rosters, subject choices, attendance and school days through the services above.

### Student context for other modules

Attendance, fees, timetable, exams and every later module must read students through `studentService` (`backend/src/modules/students/context.service.ts`), never by querying the student collections or building their own roster:

- `studentService.getStudentContext(ctx, { studentId, academicSessionId?, date? })` — where the student is on that date: status, admission number, session, enrollment, campus, class and section, roll number, programme and subjects. Worked out from the effective-dated rows, so a past date gives the old section.
- `studentService.listStudentsForSection(ctx, sectionId, date?)` — the section's roster on a date.
- `studentService.listSubjectChoices(ctx, studentIds, date)` — each student's subject offerings on a date (mandatory and chosen electives). A subject not in the set is not taken: Exams show it as NA, never 0.
- `studentService.listGuardiansForStudent(ctx, studentId)` — the student's guardian links.
- `studentService.assertStudentUsable(ctx, studentId, 'NEW_RECORD' | 'HISTORICAL_READ')` — refuses new records for a student who has left, while history stays readable.

The UI gets the same data from `GET /api/v1/student-context?studentId=&academicSessionId=&date=`, with the same access rules (admin, a teacher in scope, or a parent allowed to see academics).

### Room context for other modules

Timetable, Exams, Attendance, Assets, Maintenance, Visitor, Events and every later module must read rooms through `spaceService` (`backend/src/modules/spaces/spaceService.ts`). **Do not build your own room list**: store a room's `physicalSpaceId` and nothing else. There is no `timetable_rooms` and no `exam_rooms`.

- `spaceService.getSpaceContext(ctx, physicalSpaceId)` — where the room is, its final settings with where each came from (type default or override), whether it is open, its closures and its Home Classroom today.
- `spaceService.findAvailable(ctx, { locationId, start, end, minCapacity?, suitability?, spaceTypeId? })` — schedulable, open rooms at a campus with no closure in the period (Offices and staff rooms are never offered).
- `spaceService.checkAvailability(ctx, physicalSpaceId, start, end)` — yes or no for one room and period, with every reason.
- `spaceService.getHomeClassroom(ctx, sectionOfferingId, date?)` — the section's Home Classroom on a date, or none.
- `spaceService.recommendRooms(ctx, { purpose: 'HOME_CLASSROOM' | 'TIMETABLE' | 'EXAM', … })` and `spaceService.readiness(ctx, locationId)` — ranked rooms for a purpose, and what each room still needs before the timetable can use it.

The same rules apply as on the screens: your tenant, the caller's campus, and only usable rooms. This module never checks a period for a double booking; that belongs to the Timetable. HTTP versions: `GET /physical-spaces/available`, `POST /physical-spaces/availability-check`, `POST /physical-spaces/recommend`, `GET /physical-spaces/:id`, `GET /sections/:id/home-classroom`, `GET /spaces/readiness`. What each downstream module must store is listed in `backend/src/modules/spaces/CONTRACTS.md`; a module that keeps rooms registers itself with `registerSpaceDependency` so archive can explain what still uses a room.

### Schedule for other modules

Attendance, Homework, Communication and Exams read the schedule only through `timetableService` (`getEffectiveSchedule`, `getEntryContext`, `isClassHeld`, and for Attendance `getDayLessons`, `getEntryCampus`, `getSchoolDays`, `hasPublished`, `getGroupMembers`) and store `timetableEntryId` and `date`. **Do not rebuild versions and overrides yourself**, and never read `timetable_plans` directly: a campus and year can have several setups, and only the published version's counts. See `backend/src/modules/timetable/CONTRACTS.md`.

### Finance for other modules

Every other module reads money through `financeService` (`backend/src/modules/finance/financeService.ts`). **Do not keep your own fee totals**, balances or "paid" flags: store the `studentId` (or `employeeId`) and ask.

- `financeService.getStudentBalance(ctx, studentId)` — billed, paid, outstanding, overdue and advance, worked out from the ledger.
- `financeService.getStudentClearance(ctx, studentId)` — CLEAR, DUES or PENDING_CLAIMS with a sentence; the Transfer Certificate dues check uses it.
- `financeService.getFeeSummaryForParent(ctx)` — what the signed-in parent may see for their children.

A module that adds a charge (transport, a lost library book) adds a **fee head** and bills through Finance, never its own table. Money is whole paise everywhere, journals are written only by `postJournal`, and a posted journal, an issued bill, a receipt and a payslip never change: a correction is a new document.

### GST for other modules

Only `gstService.determine(ctx, input)` (`backend/src/modules/gst/`) decides the GST on a sale or purchase, and says why. **Never work out a tax rate, a GST number or CGST/SGST/IGST yourself.** For many lines, load the book once with `loadGstBook` and use `determineWith`. Save its answer on the line, so later rate or code changes don't alter old records. A module that sells or buys something registers its lines with `registerGstSource` (see `finance/gst-sources.ts`), and the GST reports pick them up. `gstService.getMonthSummary` gives a month's sales, GST, credit and what is left to pay: the numbers of its GSTR-3B. Returns live in `gst/returns.service.ts` (what people do), `gst/return-numbers.ts` (which record belongs to which month) and `gst/returns.ts` (the sums); from the approval on, a return is read from its frozen version. The GSTR-1 file layout is only in `gst/gstr1-file.ts`. The screens ask `features/gst/return-state.tsx` what comes next for a return, and the Finance to-do list gets its GST lines from `returnReminders`. `zipFiles` (`core/zip.ts`) makes a small ZIP download. A new GST problem goes into `gstItems` (`gst/attention.service.ts`): the GST Overview, the Finance to-do list, the sidebar number and the month close all read that one list. Purchase GST moves in the books only through `finance/accounting/itc.service.ts`. On screens, put `WhyGst` (`frontend/src/features/gst/why-gst.tsx`) next to a tax amount.

## Architecture rules (carried into every module)

- **Tenant isolation is structural.** `tenantId` comes only from the verified session. A Mongoose plugin throws `TENANT_SCOPE_MISSING` on any unscoped query. Cross-tenant IDs return 404.
- **Permissions are enforced on the server** with `requirePermission(...)`. The UI's `<Can>` only decides what to show.
- **IDs are permanent UUIDs.** Labels are for display only.
- **Errors are deterministic:** `{ error: { code, message, details?, requestId } }`. Codes live in `backend/src/shared/errors.ts`.
- **Audit is append-only** and written in the same transaction as the change it records.
- **Status and Primary change only through business operations** (`/activate`, `/set-primary`, …), never through PATCH.
- **Downstream modules reference `locationId`**, never names or codes. They register a dependency checker (`modules/dependencies/registry.ts`) so archive, code-lock and delete rules account for their records.

## Tests

- **Backend:** `backend/tests/`, one file per area. All files share one in-memory MongoDB replica set (`tests/global-setup.ts`) and run in parallel. Agents, the seed school, `expectError`, `auditFor` and the per-module school builders (`scheduleSchool`, `publishedSchool`, `attendanceSchool`, `examSchool` …) are in `tests/helpers.ts`.
  - A database's collections and indexes take ~20 s to make, so `useTestDatabase()` takes a ready one from a pool and hands it back empty.
  - The school builders are wrapped in `cached(…)`: the first call in a file builds the school and keeps a copy; later calls on an empty database put the copy back (same ids and logins). A builder called with a function option, or after the test already made a tenant, builds as usual.
  - The demo seed is tested only in `demo-seed.test.ts`, which loads it once per block with `useSeededDatabase()`; add seed checks there.
- **Frontend:** `src/features/*/__tests__/` (React Testing Library, mocked `fetch`); pick dropdown options with `pickOption` from `@/test/utils`.
- **E2E:** `frontend/e2e/`, one spec per area, on one shared database in order. The people, students and spaces specs run first on purpose: they use the seeded Mohali campus and session that the later specs replace. Use `chooseOption` from `e2e/helpers.ts`.
- QA scenario ids go in test titles, so `grep -rn "<id>"` finds the test.

## Demo data

[DEMO_DATA.md](DEMO_DATA.md). `npm run seed` is the clean school; tests and e2e load the same data with deliberate exceptions.
