# SchoolVerse — Modules 1–2: routes, setup flow and acceptance criteria

Moved here from the README. The plans themselves are [Module1.md](Module1.md) (School & School Locations Setup) and [Module2.md](Module2.md) (Academic Structure & Session Setup); those two files are kept as they were.

## Parts

**Module 1: School & School Locations Setup**

| Part | Scope | Status |
|---|---|---|
| 1 | Platform foundation: auth, tenant isolation, RBAC, audit infra, app shell | ✅ Done |
| 2 | School & Location master domain (API) | ✅ Done |
| 3 | School Profile & Locations UI | ✅ Done |
| 4 | Setup wizard, overview, master APIs, QA | ✅ Done |

**Module 2: Academic Structure & Session Setup**

| Part | Scope | Status |
|---|---|---|
| 1 | Boards, class master, subjects, sessions, class / section / subject offerings, terms (API) | ✅ Done |
| 2 | Choice rules, programmes, clone, validation engine, lifecycle, academic context (API) | ✅ Done |
| 3 | Academic Setup UI, QA and integration hardening | ✅ Done |

## API routes

| Area | Routes |
|---|---|
| School | `GET /schools/current` · `POST /schools` · `GET`/`PATCH /schools/:schoolId` · `POST`/`DELETE /schools/:schoolId/logo` |
| Identifiers | `GET`/`POST /schools/:schoolId/identifiers` · `PATCH`/`DELETE /schools/:schoolId/identifiers/:identifierId` |
| Locations | `GET`/`POST /schools/:schoolId/locations` · `GET /schools/:schoolId/locations/code-availability` · `GET`/`PATCH`/`DELETE /locations/:locationId` |
| Lifecycle | `POST /locations/:locationId/activate` · `/deactivate` · `/archive` · `/set-primary` |
| Setup | `GET /schools/:schoolId/setup-status` · `PATCH /schools/:schoolId/setup` (wizard step) · `POST /schools/:schoolId/setup/complete` |
| Master (downstream, read-only) | `GET /master/school-context` · `GET /master/locations?scope=operational\|configuration\|all` · `GET /master/locations/:id` · `POST /master/locations/validate` |
| Audit | `GET /audit?entityType=&entityId=&cursor=&limit=` |
| Academic reference | `GET /boards` · `/boards/:id/rule-versions` · `/classes` · `POST /boards` (a school's own board) |
| Subjects | `GET`/`POST /subjects` · `GET`/`PATCH /subjects/:id` · `PUT /subjects/:id/board-codes` · `DELETE /subjects/:id/board-codes/:ruleVersionId` |
| Sessions | `GET`/`POST /academic-sessions` · `GET /academic-sessions/current` · `GET`/`PATCH`/`DELETE /academic-sessions/:id` · `GET …/overview` · `POST …/validate` · `…/publish` · `…/activate` · `…/close` · `…/archive` · `…/clone` |
| Offerings and terms | `…/class-offerings` · `/class-offerings/:id` (+ `/sections`, `/subjects`, `/subjects/copy-from/:otherId`) · `/sections/:id` · `/subject-offerings/:id` · `…/terms` · `/terms/:id` |
| Rules | `/class-offerings/:id/choice-groups` · `/choice-groups/:id` · `/class-offerings/:id/constraints` · `/constraints/:id` · `/academic-programmes` |
| Academic context | `GET /academic-context?academicSessionId=&locationId=&classId=` |

## School days

School Profile → **School days** (`/school-setup/profile#school-days`) sets the days the school is open (`PATCH /schools/:schoolId { defaultSchoolDays }`). With two or more campuses, **Days for each campus** gives one campus its own days (`PATCH /locations/:locationId { schoolDaysOverride }`, `null` = same as the school); it is also under Operational defaults on the campus page. The timetable, attendance and exams read the days from here. A day that still has lessons cannot be closed (`409 OPERATING_DAY_IN_USE`).

## Setup flow

1. **Sign up** creates a workspace and its School Admin. The admin is sent to `/setup`.
2. **Wizard** (5 steps): identity → contact & defaults → Primary Location → additional locations → review & finish.
   Steps 1–2 are kept in this browser until the school is created at the end of step 2. After that the step is saved on the server, so a refresh or re-login resumes where you stopped.
3. **Finish** calls `POST /schools/:id/setup/complete`. In one transaction it validates the profile and the Primary Location, activates it, marks setup `COMPLETED` and writes an audit event. Confetti, then **Home**. There is no School Setup overview page any more (removed 2026-12-15): `/school-setup` opens the School Profile, and `GET /schools/:schoolId/setup-status` is no longer called by the app.
4. Until then: an admin is redirected to the wizard, and Faculty/Staff see "Your school is getting set up".

## Acceptance criteria

**Acceptance criteria (PRD §20)**

| # | Criterion | Verified by |
|---|---|---|
| 1 | School created and maintained within a tenant | `school` · `school-profile.test.tsx` |
| 2 | Primary location through guided onboarding | `setup` · `locations` (QA 14) · e2e school (signup and setup wizard) |
| 3–6 | Multiple locations · unique codes · one Primary · Draft/Active/Inactive/Archived | `locations` (QA 15–23) · `unit` · `locations.test.tsx` · e2e school (locations) |
| 7, 12 | Historical locations kept, excluded from selectors | `master` (QA 24/25) |
| 8 | Tenant isolation on every query and mutation | `security` (QA 26) · `platform` (tenant-scope plugin) |
| 9 | Role permissions enforced server-side | `security` (QA 27/29) · `platform` · e2e school (faculty read-only) |
| 10 | Configuration changes audit-logged, in the same transaction | `security` (QA 28) · `locations` · `setup` |
| 11 | Stable `school_id` / `location_id` for downstream modules | `master` · `CONTRACTS.md` |
| 13 | APIs and contracts documented | `/api/docs` · `openapi.ts` (generated) · `CONTRACTS.md` · `platform` |
| 14–15 | Critical invariants and QA scenarios automated | all of the above |

**Acceptance criteria — Academic Structure (PRD §23.2 scenarios, which §24 is checked against)**

| Criterion | Verified by |
|---|---|
| QA 1 · a session with explicit dates, not tied to April–March | `academic-setup` (QA 1) |
| QA 2 · clone copies structure only and remaps ids | `academic-lifecycle` (QA 2) · e2e academics (clone) |
| QA 3–4 · one then many locations; the same class differently at two locations | `academic-setup` (QA 3, QA 4) |
| QA 5–6 · classes and sections in bulk; a duplicate section is blocked in any case | `academic-setup` (QA 5, QA 6) · `academic.test.tsx` (bulk section add) |
| QA 7–8 · subject master + board codes; mandatory and elective offerings | `academic-setup` (QA 7, QA 8) |
| QA 9–11 · language groups, CHOOSE_ONE / CHOOSE_N, REQUIRES / EXCLUDES | `academic-rules` (QA 9, 10, 11) |
| QA 12 · impossible rules are detected and named | `academic-rules` (QA 12 + engine unit tests) · `academic.test.tsx` (validation panel) |
| QA 13–14 · senior-secondary programmes and flexible combinations | `academic-rules` (QA 13, QA 14) |
| QA 15 · terms outside the session or overlapping are blocked | `academic-setup` (QA 15) |
| QA 16 · validate then publish; an error blocks publishing | `academic-lifecycle` (QA 16) · e2e academics (build → publish → activate) |
| QA 17 · unsafe change blocked on an active session with dependencies | `academic-lifecycle` (QA 17 + stub consumer) |
| QA 18 · a closed session is readable and read-only; one active session per school | `academic-lifecycle` (QA 18, concurrent activation) · e2e academics (close) · `academic.test.tsx` (Close dialog) |
| QA 19–22 · role matrix: admin edits, Faculty/Staff read-only, Parents 403 | `security` (route matrix) · `academic-setup` · e2e academics (Faculty) · `academic.test.tsx` |
| QA 23 · cross-tenant ids return 404 on every route | `security` (route matrix) |
| QA 24 · audit rows for each mutation, with old and new values | `academic-setup` · `academic-lifecycle` (QA 24) |
| Downstream contract · Location → Session → Class → Section → Subject | `academic-lifecycle` (stub consumer through `academicService`) · `ACADEMIC_CONTRACTS.md` |

## Database constraints

partial unique `one_primary_per_school`, unique `(tenantId, schoolId, locationCode)`, unique `tenantId` on schools. Tables stack to cards under 768px. Academic: partial unique `one_active_session_per_school`, unique `(sessionId, locationId, classId)` for class offerings, `(classOfferingId, sectionCode)` for sections.
