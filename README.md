# SchoolVerse 🪐

The friendly School ERP.

| Module | Plan and as-built notes | Status |
|---|---|---|
| 1 · School & School Locations Setup | [Module1.md](docs/Module1.md) · [routes](docs/Modules1-2-routes.md) | ✅ Done |
| 2 · Academic Structure & Session Setup | [Module2.md](docs/Module2.md) · [routes](docs/Modules1-2-routes.md) | ✅ Done |
| 3 · Faculty & Staff Management | [Module3.md](docs/Module3.md) | ✅ Done (MFA left out for now) |
| 4 · Student & Parent Management | [Module4.md](docs/Module4.md) | ✅ Done |
| 5 · Building, Floor & Room Setup | [Module5.md](docs/Module5.md) | ✅ Done |
| 6 · Timetable & Scheduling | [Module6.md](docs/Module6.md) | ✅ Done |
| 7 · Fees, Billing, Collections, Payroll, Tax & Accounting | [Module7.md](docs/Module7.md) · [runbook](docs/FINANCE_RUNBOOK.md) | ✅ Done |
| 8 · GST | [Module8.md](docs/Module8.md) | 📝 Planned |
| 9 · Student Attendance | [Module9.md](docs/Module9.md) | ✅ Done |
| 10 · Exams, Marks & Report Cards | [Module10.md](docs/Module10.md) | ✅ Done |

Each module doc ends with its **routes and screens**. How the code fits together, the rules every module follows and the services other modules must use: [docs/CODEMAP.md](docs/CODEMAP.md). The demo school in detail: [docs/DEMO_DATA.md](docs/DEMO_DATA.md).

## Layout

```
SchoolVerse/
├─ backend/    Express 5 · TypeScript · Mongoose 9 · Zod 4 · JWT cookies · Vitest
└─ frontend/   React 19 · Vite 8 · Tailwind 4 · React Router · TanStack Query · react-hook-form
```

The two projects are independent, each with its own `package.json`, `node_modules` and configs. Nothing is installed in the root.

**Shared contract.** Schemas, roles, permissions, error codes and DTOs live in `backend/src/shared`, and both projects import that one folder as `@shared` (the frontend via a path alias in `vite.config.ts` and `tsconfig.json`). There is no copy to keep in sync.

## Getting started

Requirements: Node 20.19+ (22 recommended) and a MongoDB **replica set** (MongoDB Atlas works as-is).

**Terminal 1: backend**
```bash
cd backend
npm install
# add your connection string to backend/.env → MONGODB_URI=...
npm run seed      # demo tenants + one user per role
npm run dev       # http://localhost:4000/api/v1
```

**Terminal 2: frontend**
```bash
cd frontend
npm install
npm run dev       # http://localhost:5180 (proxies /api to the backend)
```

Demo password for every seeded account: `Welcome@123`.

**Two flavours of demo data.** `npm run seed` loads a **clean** Greenfield: a school that is running smoothly, so the admin sees almost no alerts. The backend tests and the Playwright e2e server load the same data **with deliberate exceptions** (drafts, a pending invitation, a leaver, plan clashes, unmatched bank lines and so on). Both are described in [docs/DEMO_DATA.md](docs/DEMO_DATA.md).

| Email | Role |
|---|---|
| admin@greenfield.demo | School Admin |
| faculty@greenfield.demo | Faculty (read-only) |
| staff@greenfield.demo | Staff (read-only) |
| parent@greenfield.demo | Parent: the parent portal at `/parent`, with two children (Riya and Arjun Kaur) |
| accounts@greenfield.demo | Staff with finance jobs: Accountant, Fee Manager, Collector (cashier) and Payroll Officer. Linked to Gurpreet Kaur. |
| approver@greenfield.demo | Staff with the Approver job. Linked to the Principal's employee record, so the Approver reaches the Mohali payroll. |
| admin@riverside.demo | School Admin of a second, isolated tenant. Its setup is **left mid-wizard** (step 5), so this login shows the wizard resuming. |

**Environment.** All optional in development; production refuses to start without the first two.

| Variable | What it does |
|---|---|
| `FIELD_ENCRYPTION_KEYS` | `v2:<base64 32 bytes>,v1:<…>`, newest first. The first key encrypts government IDs and bank details; every key can decrypt, so rotate by adding a key in front. Development uses a fixed key that protects nothing. |
| `FILE_URL_SECRET` | Signs the 60-second document links and the 15-minute export links (32+ characters). |
| `PRIVATE_UPLOAD_DIR` | Employee documents and exports (default `private-uploads`). Never served statically. |
| `APP_BASE_URL` | Used in activation and reset links (defaults to `WEB_ORIGIN`). |
| `DEV_OUTBOX` | Writes emails to a `dev_outbox` collection and shows them, **unauthenticated**, at `GET /api/v1/dev/outbox?to=`. On outside production. Turn it on for a demo deployment so activation and reset links can be opened without an email provider; never on a deployment with real data. |

> Running MongoDB locally? Start it as a replica set: `mongod --replSet rs0`, then `mongosh --eval "rs.initiate()"`.
> Transactions (primary-location switch, audit writes) don't work on a standalone server.

## Scripts

| Folder | Command | What it does |
|---|---|---|
| backend | `npm run dev` | API with hot reload |
| backend | `npm test` | Test suite incl. the PRD §19 QA scenarios (in-memory MongoDB, no setup needed) |
| backend | `npm run seed` | Reset and reload demo data |
| backend | `npm run data-inventory` | Regenerate `backend/docs/DATA_INVENTORY.md` from the field classification |
| backend | `npm run e2e:server` | Throw-away API on :4100 (in-memory DB + seed) used by the Playwright tests. Never reads `.env`. |
| backend | `npm run build` / `npm start` | Bundle to `dist/` and run it |
| frontend | `npm run dev` | Web app with hot reload |
| frontend | `npm test` | Component tests (Vitest + React Testing Library, no backend needed) |
| frontend | `npm run e2e` | Browser tests (Playwright). Starts its own API and web server. First time: `npx playwright install chromium`. |
| frontend | `npm run build` | Typecheck + production build to `dist/` |
| both | `npm run typecheck` / `npm run lint` | TypeScript / ESLint |

## API

Interactive docs: **http://localhost:4000/api/docs** (Swagger UI), raw spec at `/api/docs.json`.
The spec is generated at startup from the routes and their Zod schemas ([`backend/src/docs/openapi.ts`](backend/src/docs/openapi.ts)), so new routes appear without extra work; rules, frozen fields and the downstream pattern are in [`backend/src/docs/CONTRACTS.md`](backend/src/docs/CONTRACTS.md) (school and locations) and [`backend/src/docs/ACADEMIC_CONTRACTS.md`](backend/src/docs/ACADEMIC_CONTRACTS.md) (academic structure).

All routes are under `/api/v1`, require a session cookie, and are scoped to the caller's tenant.

Each module's routes are listed at the end of its module doc (Modules 1–2: [docs/Modules1-2-routes.md](docs/Modules1-2-routes.md)). Development-only routes:

| Area | Routes |
|---|---|
| Dev only | `POST`/`DELETE /dev/location-references` simulates downstream references (archive blocked, code locked). Not mounted in production. `GET /dev/outbox` shows the emails the app would have sent (only while `DEV_OUTBOX` is on). |

Uploaded logos are served from `/uploads/…` (folder set by `UPLOAD_DIR`, default `backend/uploads`).

## Tests

| Suite | Where | Run |
|---|---|---|
| Backend | `backend/tests/`, one file per area (in-memory MongoDB, no setup needed) | `npm test` |
| Frontend | `frontend/src/features/*/__tests__/` (React Testing Library, mocked `fetch`) | `npm test` |
| E2E | `frontend/e2e/`, one Playwright spec per area. Starts its own API and web server; screenshots go to `e2e/screenshots/`. | `npm run e2e` |

Tests that cover a PRD QA scenario carry its id in the title (`grep -rn "ATT-FAC-01" backend/tests`). More on the test setup: [docs/CODEMAP.md](docs/CODEMAP.md#tests).
