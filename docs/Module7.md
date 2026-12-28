# SchoolVerse — Module 7: Fees, Billing, Collections, Payroll, Tax & Accounting (built)

Source of truth: `../../School_ERP_Module_07_Fees_Billing_Payroll_Financial_Management_PRD_v2.0_Offline_First.pdf` · Depends on Modules 1–4 (not on Modules 5–6).
Status: complete (Parts 1–4). Routes and screens: end of this file. Operations: `docs/FINANCE_RUNBOOK.md`. Security checklist: `backend/docs/SECURITY_GATE.md` (finance-data section).

**Goal:** one place where the school knows every rupee: what each family owes and paid, what each employee earns, what the school spends, what the bank shows and what tax is due. The system does the normal work (assign fees, make bills, match bank lines, work out salaries); people look only at the **exceptions**. There is **no payment gateway**: money moves through the school's own bank, UPI and cash, and SchoolVerse records, checks, matches and explains it.

**The chain:** configure → fee plan → auto-assign → bill (concessions, tax) → collect and verify → allocate → receipt → reconcile bank → outstanding → payroll → salary payment → expenses → journals → close the period → reports.

**Golden rules**
- **Money is whole paise** (integers). Rates are basis points (`1800` = 18%). Never floats.
- **One book.** Everything that moves money writes one **balanced journal**. A posted journal never changes; a mistake is fixed with a reversing journal.
- **"Said" is not "seen".** A parent's UPI claim, a bank file or a cheque in hand is not money. Only **verified** money counts, and the receipt comes after.
- **A balance is worked out, never typed.** There is no "edit outstanding" box anywhere.
- **A family is a view, not a ledger.** Each child keeps their own account.
- **Issued papers never change** (bills, receipts, payslips). A correction is a new linked paper.
- **Salary is private.** An employee sees only their own payslip.
- **Tax is a setting, not a guess.** Seeded tax and payroll values are examples for the school's accountant to replace.

## Architecture decisions

| Decision | Choice | Why |
|---|---|---|
| Code location | `backend/src/modules/finance/` with `core`, `tax`, `fees`, `collections`, `banking`, `payroll`, `accounting` and one routes file per area. Frontend `features/finance/` + `components/finance/`; parent fees in `features/parent/`; My Salary in `features/me/` | Same layout as Modules 4–5 |
| Database | MongoDB (the PRD says PostgreSQL). Safety from transactions, unique indexes, guarded `$inc` updates and `version` | One database for the app |
| Money code | Backend `core/money.ts` (`roundHalfUp`, `percentOf`, `splitEvenly` …); frontend `lib/money.ts` is the only money code (`Money`, `MoneyField` takes rupees, sends paise) | Never a float |
| Legal entity | **One per school**, but every row stores `legalEntityId`. GSTIN, GST registration and state live on the entity (no `tax_profiles` collection) | Simple first release |
| Cost centre | The Location | Zero re-entry |
| Access | Still four roles. Finance work = **job bundles** on Staff users (Collector, Fee Manager, Accountant, Payroll Officer, Approver, Auditor), read from the database each request. Extra permissions come from `platform/rbac/permission-providers.ts`. Finance scope = the employee's current locations (a bundle's `locationIds` only narrows it); a Staff login with no employee record reaches no campus | "Capabilities, not new roles" |
| Posting | `postJournal` / `reverseJournal` are the only journal writers. Each checks balance, open period, postable account and a unique `sourceKey` (an identical retry returns the existing journal). Journals, bill lines, receipts, ledger rows and payslips **throw on update and delete** (`core/immutable.ts`) | One book |
| Accounting basis | Accrual: bills are income when **issued**. Advances and deposits are liabilities until used | PRD §62, simplified |
| Student ledger | `student_ledger_entries`, append-only, written in the same transaction as each event. Positive = the student owes more. Kinds `BILL`, `CREDIT_NOTE`, `DEBIT_NOTE`, `PAYMENT`, `REVERSAL`; advance kinds `ADVANCE_IN` (negative), `ADVANCE_USED` (positive), `REFUND`. `fee_documents.balancePaise/paidPaise` change by guarded updates in the same transaction | A balance is worked out |
| Dates, not jobs | Overdue and phases are worked out from dates. Late fees and billing are buttons with a preview | Same idea as Modules 2–6 |
| Numbers | Gap-free counters inside the transaction (`BILL/2026-27/000231`, `RCT/…`, `JV/…`); a cancelled number is never reused | PRD §33 |
| Approvals | `checkApproval()` **before** the transaction (commits the request and throws 409 `APPROVAL_REQUIRED` with `details.approvalId`), `consumeApproval()` inside it. An APPROVED unused request for the same action, entity, amount and requester is reused. `registerApprovalExecutor` lets an approved request apply itself | Maker-checker without lost work |
| DTOs and classification | Explicit mappers per audience. `FINANCE_DATA_CLASSIFICATION` / `FINANCE_OPS_DATA_CLASSIFICATION` must list every field (a test fails otherwise) | Same safety net |
| Other modules | Read finance only through `financeService` (`getStudentBalance`, `getStudentClearance`, `getFeeSummaryForParent`) | No second fee total |

## Simplifications versus the PRD

| PRD item | What we do | Later |
|---|---|---|
| Periods `OPEN → REVIEW → CLOSED → LOCKED` | `OPEN → CLOSED → LOCKED`; the close-readiness check is the review. Locking is final | Approved reopening of locked periods |
| Multi-step approvals | One approver, a different person by default | Chains |
| Revenue schedules, budgets, petty cash, vendor advances and credit notes, cash flow statement | Not built (cash book and bank book instead) | Finance extension |
| Sponsor payer, RTE, early-pay discount | A sponsor is a SPONSOR concession | Payer model |
| Fee precedence chain | One published plan per student per session; a student override is a plan for that student; two matches = a review row | Programme rules |
| Statutory engine | PF, ESI, Professional Tax; TDS is a per-employee monthly amount from a declaration | TDS projection, LWF, gratuity |
| Employee attendance | Monthly paid-days summary, typed or CSV; missing is an exception | Attendance feed |
| Bank files | One generic CSV; making it pays nobody | Bank layouts |
| GST | Classification, calculation, ITC register, summaries and "working copy" CSVs. No e-invoice, e-way bill, filing or Rule 42/43 maths | Filing connectors |
| Using an advance on older unpaid bills | By hand. Money paid ahead is used by the next new bill by itself | Setting |
| Import, events, MFA | CSV in one request; `outbox_events`; MFA skipped | Excel, broker, MFA |

## Behaviour worth knowing

- **Setup:** legal entity from the school profile (FY starts April), a financial year makes its 12 periods, "Use standard setup" seeds the school chart with system roles (`STUDENT_RECEIVABLE`, `STUDENT_ADVANCE`, `SALARY_PAYABLE` …; accounts 4800 and 5900 came later, so an existing school presses it again). Bank account numbers are encrypted (`last4` only); revealing needs a reason and is audited; changing number or IFSC needs approval. Readiness lists each setup item with a fix link.
- **Tax:** `calculateTax` is a pure function: exclusive or inclusive, intra-state splits CGST + SGST (the odd paisa goes to CGST), inter-state IGST. Student bills are always intra-state. Discounts reduce the taxable value first. A fee head with no tax code can't be billed (`TAX_CODE_MISSING`). Credit notes reverse the tax of the line they reduce.
- **Fee plans:** versions are frozen once published (`PLAN_VERSION_FROZEN`); a price change is a new version and old bills never change. Fee-plan approval has no second-person policy. Optional items match across versions by fee head. TERM fees bill in the month each term starts. Smart assignment returns "eligible · ready · need review" with reasons (`NO_PLAN`, `PLAN_CONFLICT`, `ALREADY_ASSIGNED`, `NOT_ENROLLED`); auto-assign also runs when Module 4 makes an enrollment.
- **Concessions:** recommend finds siblings (shared guardian) and staff children (guardian is an employee). PERCENT values are basis points, FIXED are paise. Stack or highest-wins, caps, evidence picked from the student's own Documents (needs `student:view`; there is no finance upload). After issue, an approved concession becomes a credit note.
- **Billing:** validate → rows READY or NEEDS_ATTENTION with a reason → commit needs `finance:billing:approve`, the `Idempotency-Key` header and `confirmedReadyCount` + `confirmedTotalPaise` (else `PREVIEW_CHANGED`). One transaction per student; line `sourceKey` = student + item + period, so a retry never duplicates. `ALREADY_BILLED` / `NOTHING_DUE` rows are SKIPPED. `BillingRunDTO.totalPaise` is 0 after issue (use the commit result). Late fees: rules, then preview, then commit; `latefee:<billId>:<periodKey>` makes them unique (see Late fee rules below). Proration writes its formula on the line.
- **Adjustments:** credit note, debit note, waiver, late-fee reversal, by approval policy. A credit note can't take a bill below what is paid (the extra becomes advance).
- **Student account:** billed, concession, tax, paid, outstanding, overdue, advance, and *expected later* (never counted as owed). "Explain This Balance" adds up to the outstanding figure and links each part. Aging buckets: current, 1–30, 31–60, 61–90, 90+.
- **Collections:** receive = Dr Bank/Cash, Cr Student Advance; allocate = Dr Advance, Cr Receivable, so unallocated money stays a liability. `collection.unallocatedPaise` is the advance pool (`drawFromPool` serves refunds and sibling transfers). `POST /finance/collections` needs `Idempotency-Key`. Cash posts at once and needs an open shift (`NO_OPEN_SHIFT`); UPI and bank wait for verify (amount mismatch, foreign account and reused reference are caught; a UTR alone is a clue, not proof); a cheque gets an `ACK/…` number until it clears, and a return reverses allocations and restores the bill. Over-allocation and two cashiers on one bill fail with `ALLOCATION_CONFLICT`. Receipt cancel is a separate row; an allocation reversal keeps the original (REVERSED) plus a reversal row. Claims never touch a bill or journal; duplicates are flagged. Family payments split across children of one guardian.
- **Refunds and shifts:** a refund can't exceed refundable credit (`REFUND_EXCEEDS_CREDIT`); approval ≠ money gone (record the disbursement afterwards). Refunds, expenses, vendor bills and payroll use direct "approve" calls where the creator must differ, not ApprovalRequests. Shift variance is recorded and signed off, not journalled.
- **TC dues:** Module 4's TC reads `getStudentClearance`. Marking dues CLEARED by hand needs `duesOverrideReason` unless finance says CLEAR.
- **Banking:** statement import auto-maps columns (remembered per account), refuses a repeated file (hash) and keeps two same-amount payments (fingerprint + occurrence). No exceptions collection: exceptions are computed live. Match targets register with `registerMatchSource`. Only HIGH confidence with a single, already-verified candidate auto-confirms. One-to-many (salary batch) and many-to-one (cash deposit) matches work. A match with a different total, and ignoring a line, needs RECON_OVERRIDE, approved by anyone with `finance:period:close`. Bank charge and interest post from a line.
- **Payroll:** statutory rules are PF, ESI and PT; seeded rules are DRAFT `demo: true` and finalising needs `acknowledgeDemoRules`. Monthly, daily and hourly pay; a missing monthly input is a BLOCKER ("Mark everyone present" is an explicit action); a back-dated revision makes arrears in the next run and never touches an old payslip. Payroll scope = anyone ever assigned to the campus; a monthly run is for the context-bar campus. Calculate is repeatable until finalised; gross, deductions, employer cost and net are separate totals, each line with its formula in words. The preparer can't approve; two finalisers → one wins. Finalise freezes results, posts journals and makes payslips (published separately). The bank file pays nobody; payments are recorded (partial, failed, retry ≤ payable) and verified by a different person, moving payout UNPAID → PARTIALLY_PAID → PAID. Full and final, advances and loans with automatic recovery, self-service `/me/payslips`, and payroll reports.
- **Expenses and GST:** expense input tax defaults to NEEDS_REVIEW and blocks posting and approval until decided (Claim / Don't Claim). Vendor state decides CGST + SGST or IGST. A GST payment needs a `head` and can't exceed what is owed or available; PAY_LIABILITY credits the bank, USE_ITC credits input GST. Reports say "Working copy — not a filed return".
- **Close:** close readiness lists BLOCKER and WARNING checks with fix links; `CLOSE_BLOCKED` names the blocking ones. Close and reopen use `checkApproval`; locking is final. A closed period refuses back-dated journals (`PERIOD_CLOSED`); a reversal of an old journal goes into the open month. Opening balances: one CSV (`kind,reference,debit,credit`), must balance, once per entity. A manual journal's approval is bound to its lines by a hash.
- **Reports and search:** each report states its basis (posted journals vs money received) and ties back to journal lines; CSV formula cells are escaped and exports need `finance:report:export`. Finance search is filtered by permission and field (no salary hits without payroll permission). Needs Attention groups: Fee Setup, Billing, Collections, Banking, Payroll, Payouts, Approvals, Tax, Close.
- **UI:** eight Finance items, listed under "Routes and screens". Shared pieces: `components/finance/` (`Money`, `MoneyField`, `ReportTable`, `ExplainDrawer`, `ApprovalBanner`, `ReasonDialog`, `ExceptionHeader`, `ImpactPreview`, `FinanceStatusPill`), `features/finance/approval-flow.tsx` (`useApprovalFlow`), `features/finance/tab-param.ts` (`useTabParam`: the tab in the address, with old tab names as aliases), `useCampusRuns(month)` in `payroll/shared.tsx` (payroll runs of the campus in the bar; use it instead of `runs.items[0]`). `ErrorBanner` turns error codes into plain words with a link to the fix. Wording in `features/finance/help-copy.tsx`.
- **Seed:** `finance.seed.ts` and `finance-ops.seed.ts`. `accounts@greenfield.demo` = Accountant + Fee Manager + Collector + Payroll Officer; `approver@` is linked to the Principal (ADM-001) for Mohali scope. Deliberate exception students (default seed only) are Class 8 students outside the demo parent's family.
- **E2E:** `finance.spec.ts` runs its blocks in order on one shared database: the whole chain (closes October) → fees and billing → limits → collecting money → reconciliation → visual. They call `financeBar(page)` to pick 2026-27 + Mohali (the academics spec activates a newer session). People specs hire Mohali staff with no salary, so the chain holds anyone with "No salary set". Use `exact: true` for "Approve" (approver@'s account menu says "Anita Kapoor"). `pickOption` needs a regex when an option has a `hint`.
- **Tests:** `finance.test.ts` (foundation, tax, fees, billing), `finance-money.test.ts` (collections, banking), `finance-spending.test.ts` (payroll, expenses, GST), `finance-books.test.ts` (close, reports, invariants, the whole chain). Frontend helper `renderFinance(route, handlers, session?)` with `staffWith([...bundles])`.

## Assumptions still open

1. One school per tenant and **one legal entity per school**.
2. Finance staff are Staff users with bundles; a one-admin school can turn "needs a different person" off per policy, and that choice is audited.
3. Seeded tax codes and payroll rules are **examples**; nothing is hard-coded as law.
4. Student bills are always intra-state; inter-state applies to purchases only.
5. Salary, refund, vendor and GST payments happen **outside** SchoolVerse; it records, proves and reconciles them.
6. Employee attendance for payroll is a monthly summary; student attendance is not used.

---

## Routes and screens

Every finance screen follows one bar: a bold **financial year**, its dates and school year, and the campus. The school year is the one that shares the most days with the financial year (`sessionForYear` in `features/finance/context.tsx`). Picking a year also moves the Students screens. Changing campus or year starts the screen fresh.

| Route | Who | What |
|---|---|---|
| `/finance` | `finance:view` | **Overview:** money tiles (rarely used ones behind Show More Numbers), the **To do** list (every group from the API, each row with a **Fix**; sidebar badge), "Finish the setup" only while something is missing |
| `/finance/fees?tab=` | `finance:view` | **Student Fees**: Students `accounts`, Billing `billing` (with corrections to bills), Fee Plans `plans`, Optional Fees `optional`, Concessions `concessions`, Late Fees `latefees`. `&family=:personId` is the family view |
| `/finance/fees/students/:studentId` | `finance:view` | One student: Billed, Concession, Tax, Paid, Outstanding, Overdue; Advance and *Expected later* kept apart. Bills, timeline, **Explain This Balance**, Download Statement, Fee Options, Collect, Report Claim, Refund, Send Reminder |
| `/finance/collect?tab=` | `finance:view`, each tab its own permission | **Collect Payments**: Take Payment `take`, To Check `verify` (claims, counter payments, cheques), Receipts & Refunds `receipts`, My Shift `shift` |
| `/finance/payroll?tab=` | any payroll permission | **Payroll**: Monthly Payroll `month` with numbered steps (`&step=inputs\|run\|pay\|payslips`: Days Worked → Work Out Salaries → Pay Salaries → Payslips), Salary Setup `setup` (with advances and loans), Reports `reports`. A run is for the campus in the bar |
| `/finance/expenses` | `finance:expense:record` | **Expenses**: Add Expense in one panel, Vendors & Bills, part payments, aging |
| `/finance/banking` | `finance:reconciliation:manage` | **Bank Matching**: import a statement, match by itself, fix the exceptions in the inspector (bank line beside our record), printable reconciliation statement. `/finance/banking/imports/:importId` is one file |
| `/finance/accounting?tab=` | accounting, report, tax or close permission | **Reports & Books**: Reports `reports`, GST `gst` (moves to its own page in Module 8), Month Close `close`, Books `books` (`&view=entries\|ledger\|trial`) |
| `/finance/settings?tab=` | `finance:view` | **Settings**: Setup Checklist `checklist` (**Guide Me** in four steps, **Use The Standard Setup**), School & Tax `school`, Bank & Cash `bank`, Years & Accounts `accounts`, Approvals & Access `approvals` |
| `/me/salary` | any employee login | **My Salary**: own published payslips, advance recovery, tax declaration |
| `/parent/fees` | Parent | Total due per child, each bill with its sums, how to pay, **Report a Payment** ("Awaiting school verification" until checked), Receipts |

**Finance search** in the top bar (`finance:view`) finds a receipt, UTR, cheque, student, bill, vendor or payslip. **Old addresses** still work: `/finance/attention` and `/finance/tax` redirect, and old `?tab=` names open the merged tab.

### Fee plans

- **Publish straight away.** Publish checks the plan as it stands on the screen, shows how many students it covers and the money expected, then asks to confirm. Any later edit throws that check away. Problems open a pop-up with **Save As Draft**, **Fix It Now** and **Open Fee Types**; nothing is saved until the person chooses.
- **Classes** can change until the first publish. A new version that starts today or later begins the day after the running one.
- **Drafts** are deleted (**Delete Draft**: a plan never published goes for good; a draft of a running plan goes alone). **Published plans** can only be archived and brought back (`PLAN_CONFLICT` when another plan now covers the same students).
- **Tiers:** a fee line can have up to 20 named amounts ("Up to 5 km ₹800") and is then always optional. A tier keeps its `key` across versions, so students stay on it. The same fee type on two optional lines is refused (`OPTIONAL_TWICE`).
- **Optional fees** are ticked by **fee type**, so a tick carries over to the next plan version. A tiered fee with no valid tier is never guessed: the billing row says `TIER_MISSING` with **Pick Tier**.

### Billing, late fees and payments

- **Billing:** pick the month and classes, **Check**, look only at "Needs a look", then **Issue N Bills**. A run for some classes ignores other classes' students. A bill made after its plan's due day is due 10 days after its bill date (`LATE_BILL_DUE_DAYS`).
- **Late fee rules:** several can be on. Each has an amount or percent, how often, days of grace, an optional most-it-can-reach, and which campuses and classes (`locationIds`, `classIds`; empty = all). The **most specific** rule wins (classes, then campus, then school); two at the same level for the same bills are refused (`LATE_FEE_RULE_OVERLAP`). A rule is turned off, never deleted. **Check Who Gets One**, then **Charge**: nothing is charged by itself, and never twice.
- **Taking a payment:** open bills list their fee types. **Add All** puts brothers and sisters on one payment; one payment covers one family only.
- **Paying ahead:** ticked coming months become allocations with `asAdvance: true`, one per child, in order. `commitRun` uses that money for the new run's bills only. If the month is closed for entries, the bill stands and the advance stays. `advancePools` (`collections/alloc.ts`) works out each child's part.
- **Concession proof** is picked from the student's own Documents (needs `student:view`).

### Payroll, vendors and month close

- Payroll has no "Send For Approval" step: a calculated run with no blockers waits for a different person to press Approve. Full & Final sits behind "Someone left the school?".
- The quick expense form pays now (bank or cash); "pay later" is a vendor bill. The API still has UNPAID. `?open=true` lists PENDING vendor bills too. New vendor bank details apply by themselves once approved.
- Month Close opens on the oldest finished open month. The current month can't be closed from the screen (the API allows it; tests use that). Reopen and Lock For Good sit behind **Reopen This Month**; opening balances behind "Moving from another system?".

### Form behaviour (use it on every new finance screen)

- **`SaveButton`** (`components/sv/save-button.tsx`) is never grey. Pressing it says what is missing (`needs`) or wrong (`problem`) and sends nothing.
- **`ChipPicker`** (tick several) and **`FilterPills`** (pick one view) from `components/sv/chips.tsx`; **`ReasonDialog`** for every "say why"; `todayLocal()` and `formatMonth()` from `lib/format.ts`.
- Lists show an error with Retry, never an empty list. An error shown in the form isn't repeated in a toast (`quiet: true`).

### API routes added after the first build

| Route | What it does |
|---|---|
| `GET /finance/accounts` · `GET /finance/pulse` | Students of a campus with their amounts; billed this month |
| `GET /finance/verification-queue` (`finance:collection:verify`) | Claims and counter payments, oldest first, with the likely bank line |
| `POST /finance/fee-plans/check` | Checks an unsaved plan. Returns `{ ok, problems, impact: { students, expectedPaise } }` |
| `PATCH /finance/fee-plans/:id` | Also takes `appliesTo` (before the first publish) and brings an archived plan back |
| `DELETE /finance/fee-plan-versions/:id` | Deletes a draft. Returns `{ planDeleted }` |
| `GET /finance/optional-fees?sessionId&locationId&classId?&feeHeadId?` · `POST /finance/optional-fees` | Who pays an optional fee; up to 500 ticks at once, returns `{ done, skipped }` |
| `PATCH /finance/students/:id/assignment` | Also takes `tierChoices: [{ itemId, tierKey }]` |
| `POST /finance/collections` | `allocations[].asAdvance` pays ahead for that child (never with a `documentId`) |
| `GET /finance/billing-runs` · `POST /finance/billing-runs/:id/commit` | Also return `issuedTotalPaise` · `advanceUsedPaise` |
| `GET /finance/fee-documents?withLines=true` | Adds the fee lines to each bill in the list |

The plan-changing routes (check, PATCH, DELETE and optional fees) need `finance:fee_plan:manage`.
