# SchoolVerse — Module 3: Faculty & Staff Management (built)

Source of truth: `../../School_ERP_Faculty_Staff_Technical_PRD_Sensitive_Data.pdf` · Depends on Modules 1–2.
Status: complete (Parts 1–3). MFA is deliberately left out for now. Endpoints: `/api/docs`. Security checklist: `backend/docs/SECURITY_GATE.md`. Field inventory: `backend/docs/DATA_INVENTORY.md`.

**Goal:** one authoritative employee record per person, linked to `School → Location → Department → Designation`, and for Faculty to `Session → Class → Section → Subject` (Module 2 IDs only). It also adds the shared identity layer (accounts, activation, step-up, restricted data, private documents) that Students and Parents reuse in Module 4.

**Principle:** sensitive data is protected on the server (DTO allowlists, encryption, permissions, audit). Hiding fields in the UI is never the control.

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Reuse Modules 1–2 | Same `tenantScope`, `recordAudit`, `withTransaction`, `requirePermission`, error catalog, `@shared`, both dependency registries, `academicService` | Isolation, audit and RBAC for free |
| Code location | `backend/src/modules/staff/`; reusable identity pieces in `backend/src/platform/identity/`; frontend `features/people/` and `features/me/` | Students and Parents import `platform/identity` without touching staff code |
| Entity split | `people` (who) → `users` (optional login, gains `personId`) → `employees` (employment) → assignment collections (where / what) | Not every employee has a login. A rehire is a new employee row for the same person |
| Role vs designation | `users.role` is the only source of permissions. Designation is a label. Creating a login asks for the role | A "Principal" title never grants access |
| Effective dating | Assignments store `effectiveFrom`, `effectiveTo?`, `cancelledAt?`. Status (`PLANNED`, `ACTIVE`, `COMPLETED`, `CANCELLED`) is **computed** in the school time zone | Same as Module 2 terms |
| Never deleted | Assignments end or cancel, employees exit. Hard delete only for an `ONBOARDING` employee with no history | "Exited does not mean deleted" |
| DTOs, not documents | `toDirectoryDTO`, `toProfileDTO`, `toSelfProfileDTO`, `toRestrictedProfileDTO` (masked), `toExportRow(purpose)` | No route sends a Mongoose document |
| Field classes | `shared/data-classification.ts` gives every field `INTERNAL`, `PERSONAL`, `RESTRICTED` or `SECRET`. A unit test fails if a field has no class or a DTO leaks one | The PRD table becomes a test |
| Restricted data | Government IDs and bank details in `restricted_person_data`, encrypted per field (AES-256-GCM, keys `FIELD_ENCRYPTION_KEYS`, rotation by key id), `last4` kept for masking | Real encryption, no new dependency |
| Secrets apart | Tokens in `account_tokens` (HMAC-hashed, TTL). `passwordHash` is `select: false`. Factor data would live in `mfa_factors` | Secrets never travel with business data |
| Private files | `PrivateStorage` outside the static folder, random keys, `GET /files/:signedToken` (HMAC, 60 s, attachment, `no-store`) | Fits an S3 adapter later |
| Location scope | Admin sees the school. Faculty and Staff see a colleague **directory** of people sharing an active location. Anything else is 404 + a `CROSS_LOCATION_DENIED` security event | One simple rule |
| IDs | UUID v4, camelCase API. Employee codes are upper-case, unique per school, and other modules store `employeeId` never the code | Same as Modules 1–2 |

## Deliberate simplifications versus the PRD

| PRD item | What we do | Deferred |
|---|---|---|
| MFA (TOTP, recovery codes, restricted session) | **Left out for now.** Step-up uses password only | TOTP and screens |
| Argon2id | bcrypt cost 12 | Migrate on next login |
| Contacts and addresses tables | Embedded on `people` | Multiple addresses |
| Identity verification workflow | Encrypted values only | KYC |
| Statuses `DRAFT`, `ARCHIVED` | `ONBOARDING → ACTIVE ↔ ON_LEAVE / SUSPENDED → NOTICE_PERIOD → EXITED` | Draft, retention |
| Approval config per school | Low-risk self edits direct, high-impact always approved | Per-school toggle |
| Async import, Excel, async exports | Staff import is CSV, added in groups of 50 and safe to retry. CSV export is synchronous, private, expires in 15 min | Job queue, XLSX |
| Monitoring rules, malware scanning | Security events recorded, `scanFile()` port rejects the EICAR test file | Alerts, ClamAV |
| Email / SMS | `Notifier` port + `dev_outbox` at `/dev/outbox` | Real provider |

## Behaviour worth knowing

- **Permissions:** `employee:directory` (Faculty/Staff, location-scoped), `employee:view`, `view_personal`, `manage`, `view_restricted`, `reveal_restricted`, `manage_restricted`, `documents`, `approve_changes`, `export`, and `user:manage`. Parents: none. Self-service routes need only a linked login.
- **Employee:** `POST /employees` creates person, employee and primary location in one transaction. PATCH is an allowlist (no status or role). Category locks once an assignment exists.
- **Locations:** secondary locations, and `transfer` (ends the old primary the day before, starts the new one). No two primary assignments overlap.
- **Faculty assignments:** bulk create, each item checked by `academicService` (`NEW_ASSIGNMENT`). Types `SUBJECT_FACULTY`, `CLASS_TEACHER`, `CO_CLASS_TEACHER`, `COORDINATOR`, `HOD`. One active class teacher per section. The employee must be at that location for those dates. Registered on both dependency registries. **Staff responsibilities** are for non-teaching staff only.
- **Lifecycle:** state machine in `staff/lifecycle.ts`. `exit` today → `EXITED`, future date → `NOTICE_PERIOD` (an hourly `processDueExits()` flips it). Open assignments end on the exit date. Exited employees are read-only. The `onEmployeeExited` hook disables the login and revokes sessions in the same transaction.
- **Accounts:** the admin never sees a password. `POST /employees/:id/user-account` sends a 72 h single-use activation link. Invalid, used and expired tokens all say `TOKEN_INVALID`. Forgot-password always answers 202. Reset, suspend, disable and role change **revoke every session**. The last active School Admin can't be demoted or disabled (`LAST_ADMIN`).
- **Restricted data:** `GET …/restricted` is always masked. **Reveal** needs permission + step-up (5 min) and is audited without the value. Update needs step-up and audits `[redacted]`. Standard profile and list APIs never include these fields.
- **Self-service:** `/me/profile` edits low-risk fields directly. Legal name, DOB, government ID and bank go through **change requests** (one pending per category, value stored encrypted). Admin approve applies the change in one transaction.
- **Documents:** 5 MB, PDF/PNG/JPG, magic-byte check, scan, private storage, sha256. Every download, denial and delete is audited.
- **Export:** `employee:export` is separate from view. Purpose allowlists, no restricted fields, CSV formula characters escaped.
- **Import (CSV):** upload → match columns (suggested from headings) → check → fix on screen → import only the READY rows. It works like the student import and both use one review screen (`components/sv/import-review.tsx`).
  - Every person goes through `createEmployee`, so the rules are those of Add Employee. The row is marked imported **in the same transaction**, so nobody is added twice or half. Key: file hash + row number; a discarded employee's row gives its key back.
  - Mode `EXISTING_STAFF` adds people as Active (Onboarding when the joining date is in the future); `NEW_JOINERS` as Onboarding. No login is created.
  - Only name and joining date must be columns. Category, department and designation can be set for every row on the review screen. An empty code gets the next free `FAC-NNN` / `STF-NNN`, never one typed elsewhere in the file. An empty location uses the one chosen at upload. A location can be written without “Campus”, “Branch”, “Wing”, “Site” or “School” (“Mohali” for “Mohali Campus”) when no other location has the same short name.
  - **Private columns** (government IDs, bank, salary, date of birth) are dropped on upload and never stored (`PRIVATE_COLUMN` in `import-rules.ts`); only their headings are kept, to tell the person.
  - The sample file is built from the school's own lists. Its example people are refused (`SAMPLE_ROW`), so they can't become staff.
  - Not imported: reporting manager, confirmation date, workload, address, emergency contact.
- **Logs:** `REDACT_PATHS` extended. Audit and security events carry IDs and categories only.
- **Downstream:** in-process `employeeService` (`getEmployeeSummary`, `assertEmployeeUsable`, `listFacultyForSection`).
- **UI:** `/people` (directory with List/Grid views, 3-step Add Employee, profile tabs listed in `CLAUDE.md`: Overview with Work details, Classes & Subjects or Responsibilities, Contact, IDs & Bank with Show, Documents, Login, History), `/people/requests`, `/people/settings`, `/me`, `/colleagues`, and public pages `/activate`, `/forgot-password`, `/reset-password`. `STEP_UP_REQUIRED` opens a dialog and retries once.
- **Seed:** Greenfield staff (about 10 across Mohali and Chandigarh), `faculty@greenfield.demo`, `staff@greenfield.demo`, a transferred faculty member, a pending change request, one PDF each. Synthetic data only.
- **Tests:** QA F1–F8 (creation, duplicate code, multi-assignment, transfer, login, self profile, approval, exit) and S1–S12 (restricted access, tenant isolation, masking, reveal, signed URLs, exports, logs, session revocation, tokens, uploads, seed safety), unit tests for crypto and masks, component tests, Playwright e2e.

## Assumptions still open

1. One school per tenant, so routes carry no `schoolId`.
2. Faculty and Staff see a colleague directory limited to their locations. Drop `employee:directory` from their role to hide it.
3. Login is by email only. Real email/SMS comes later.
4. Date of birth is masked and never in lists or exports, but is not encrypted, so later modules can compute ages. Government IDs and bank details are encrypted.
5. Exiting an employee disables their login. Suspending an *employee* does not suspend the *account*; the admin does that on the Account tab.
6. Payroll, attendance, leave, recruitment, appraisal, timetable and biometrics are out of scope.

---

## Routes and screens

Moved here from the README. New parts add theirs to this section.

### Parts

| Part | Scope | Status |
|---|---|---|
| 1 | Person and employee master, departments, designations, effective-dated location and class assignments, responsibilities, lifecycle (API) | ✅ Done |
| 2 | Logins and activation, step-up, suspension, encrypted restricted data, self-service and change approval, private documents, exports (API) | ✅ Done (MFA is deliberately left out for now) |
| 3 | Faculty & Staff UI, e2e, security gate and docs | ✅ Done (MFA screens are left out with MFA) |

**Web routes.** Admin: `/people` (directory, filters, export, add), `/people/:employeeId` (tabs: Overview, Classes & Subjects or Responsibilities, Contact, IDs & Bank, Documents, Login, History; see the root CLAUDE.md for the `?tab=` values), `/people/requests`, `/people/settings`, `/people/imports` (sample file, **See Allowed Values** popup, upload, earlier imports), `/people/imports/:importId` (match columns, then review and import). Faculty and Staff: `/me`, `/colleagues`. Anyone: `/activate`, `/forgot-password`, `/reset-password`, and `/dev/outbox` on testing builds. Faculty opening an administrators-only people URL see Not Found; Parents see the restricted page. For a demo deployment set `VITE_DEV_OUTBOX=true` on the web build so the dev outbox link shows (and `DEV_OUTBOX=true` on the API).

**API routes**

| Area | Routes |
|---|---|
| Departments, designations | `GET`/`POST /departments` · `/designations` · `PATCH …/:id` · `POST …/suggested` |
| Employees | `GET`/`POST /employees` · `GET`/`PATCH`/`DELETE /employees/:id` · `GET …/history` · `POST …/status` · `…/exit` · `…/cancel-exit` · `…/transfer` |
| Import (`employee:manage`) | `GET /employees/imports/template.csv` · `GET`/`POST /employees/imports` (CSV + `mode`, `locationId`) · `GET /employees/imports/:id` · `POST …/map` · `…/validate` · `…/bulk-fix` · `…/commit` (50 per request) · `GET …/rows` · `PATCH …/rows/:rowId` · `POST …/rows/exclude\|restore\|acknowledge` · `GET …/issues` · `…/issues.csv` · `…/report.csv` · `…/preview` |
| Assignments | `…/employees/:id/location-assignments` · `/academic-assignments` (bulk) · `/responsibilities`, and `POST /location-assignments\|academic-assignments\|responsibilities/:id/end\|cancel` |
| Logins | `GET`/`POST /employees/:id/user-account` · `POST /users/:id/resend-activation` · `/suspend` · `/reactivate` · `/disable` · `PATCH /users/:id/role` |
| Sign-in extras | `GET /auth/activation/:token` · `POST /auth/activate` · `/forgot-password` · `/reset-password` · `/step-up` |
| Restricted data | `GET`/`PUT /employees/:id/restricted` (masked; PUT needs step-up) · `POST …/restricted/reveal` (step-up, audited) |
| Self-service | `GET`/`PATCH /me/profile` · `GET`/`POST /me/profile-change-requests` · `POST …/:id/cancel` · `GET`/`POST /me/documents` |
| Change approval | `GET /profile-change-requests` · `POST …/:id/approve` · `…/:id/reject` |
| Documents, exports | `GET`/`POST /employees/:id/documents` · `POST /employee-documents/:id/download` (returns a 60 s link) · `DELETE /employee-documents/:id` · `POST /employees/exports` · `GET /files/:signedToken` |

**Acceptance criteria — Faculty & Staff (Module 3; the PRD §36–37 scenarios as captured in `Module3.md`)**

| Criterion | Verified by |
|---|---|
| QA F1 · Faculty and Staff created with the minimum fields, as separate person and employee rows | `employees` (QA F1) · `people.test.tsx` (onboarding errors) · e2e people-onboarding |
| QA F2 · a duplicate employee code is blocked in any case | `employees` (QA F2) |
| QA F3 · one faculty member, many classes, sections and subjects, one profile | `employees` (QA F3) · e2e people-onboarding (Maths for VIII-A/B in one save) |
| QA F4 · several locations; a transfer keeps history | `employees` (QA F4) · e2e people-onboarding (transfer → History) |
| QA F5 · a login is created independently; a pending user cannot sign in | `identity` (QA F5) · `people.test.tsx` (no password field) · e2e people-onboarding |
| QA F6 · the self profile returns only permitted fields | `employee-data` (QA F6) |
| QA F7 · legal name, date of birth and bank details change only through approval | `employee-data` (QA F7) · `people.test.tsx` (pending state) · e2e people-sensitive |
| QA F8 · an exit closes assignments and disables the account on the effective date | `employees` (QA F8) · `identity` (QA F8, both paths) · e2e people-onboarding (signed out) |
| QA S1–S2 · no reading another employee's data by id, within or across schools | `security` (route matrix) · `employees` · `employee-data` (QA S1, S2) · e2e people-sensitive |
| QA S3 · lists and profiles carry no restricted keys; the restricted profile is masked | `employee-data` (QA S3) · `unit` (classification, DTO leak test) |
| QA S4 · reveal needs permission and step-up, and is audited without the value | `employee-data` (QA S4) · `identity` (step-up) · `people.test.tsx` (reveal and re-mask) · e2e people-sensitive |
| QA S5 · signed links: no URL without authorization; tampered or expired links fail | `employee-data` (QA S5) · `unit` (signed file links) |
| QA S6 · default exports have no restricted columns; formulas are neutralised | `employee-data` (QA S6) · `unit` (CSV) |
| QA S7 · logs, audit rows and security events hold no raw values | `employee-data` (QA S7, two tests) |
| QA S8 · suspending revokes live sessions | `identity` (QA S8) |
| QA S9 · activation and reset links are single use and expire | `identity` (QA S9, two tests) |
| QA S10 · wrong type, oversize and EICAR uploads are rejected | `employee-data` (QA S10) · e2e people-sensitive |
| QA S11 · a self PATCH cannot touch role, status or restricted fields | `employee-data` (QA S11) · `employees` (QA S11) |
| QA S12 · the seed holds only `.demo` emails and `TEST` or zero-pattern identifiers | `employee-data` (QA S12) |
| UI states · masked, restricted, empty, loading and error on every people page; tables become cards under 768px | `people.test.tsx` · e2e people-visual (no sideways scrolling at 390px) |
| Security gate | [`backend/docs/SECURITY_GATE.md`](backend/docs/SECURITY_GATE.md) · [`backend/docs/DATA_INVENTORY.md`](backend/docs/DATA_INVENTORY.md) |
