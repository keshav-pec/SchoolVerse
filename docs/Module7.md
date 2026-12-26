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
| "Apply advance automatically at next bill" | Not built (apply by hand) | Setting |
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
- **UI (after the simplification pass, 2026-12-15):** Finance group, eight items: **Overview** (money tiles, the **To do** list that used to be Needs Attention, "Finish the setup" only while something is missing; rarely used numbers behind Show More Numbers), **Student Fees** (Students, Billing with Corrections to bills, Fee Plans, Concessions, **Late Fees**; student account page and family view), **Collect Payments** (Take Payment, To Check = verification + cheques, Receipts & Refunds, My Shift), **Payroll** (Monthly Payroll in numbered steps: Days Worked → Work Out Salaries → Pay Salaries → Payslips; Salary Setup with advances; Reports), **Expenses**, **Bank Matching**, **Reports & Books** (Reports, GST, Month Close, Books = Entries / Account Ledger / Trial Balance) and **Settings** (Setup Checklist, School & Tax, Bank & Cash, Years & Accounts, Approvals & Access). `/me/salary` for employees; Fees, Report Payment and Receipts for parents. Shared pieces in `components/finance/` (`Money`, `ReportTable`, `ExplainDrawer`, `ApprovalBanner` …), `features/finance/approval-flow.tsx` (`useApprovalFlow`) and `features/finance/tab-param.ts` (`useTabParam`: the tab in the address, with old tab names as aliases). Wording in `features/finance/help-copy.tsx`.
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

Moved here from the README. New parts add theirs to this section.

### Parts

| Part | Scope | Status |
|---|---|---|
| 1 | Finance foundation: legal entity, years and periods, chart of accounts, bank accounts, immutable journal engine, approvals and audit, GST classification and calculation, fee heads, versioned plans, auto-assignment, concessions, late fees, proration, idempotent billing runs, bills, adjustments, student ledger with balance explanation, parent fee reads (API) | ✅ Done |
| 2 | Finance workspace: Setup Checklist and guided setup, School & Tax, Chart, Years, Bank & Cash, Approvals, Access, fee plan builder, smart assignment, concessions, exception-first billing, adjustments, student accounts with Explain This Balance, family view, parent fee view | ✅ Done |
| 3 | Collections, banking, payroll, expenses, GST, close and reports (API) | ✅ Done |
| 4 | Collections, banking, payroll, tax, close and reports screens, My Salary, parent payment reports, e2e (the whole chain), finance-data security gate | ✅ Done |

### Finance screens (Part 2)

| Route | Who | What |
|---|---|---|
| `/finance` | `finance:view` | **Finance Overview:** three tiles (Billed this month, Outstanding, Overdue), the Setup Checklist card with a fix link for what is missing, and how late the unpaid bills are. |
| `/finance/fees` | `finance:view` | Tab in the address (`?tab=`): **Accounts** (default), **Billing**, **Fee Plans**, **Concessions**, **Adjustments**. |
| `/finance/fees?tab=accounts&family=:personId` | `finance:view` | The family view: each linked child on their own line, with an added-up total. "Each child has a separate account." |
| `/finance/fees/students/:studentId` | `finance:view` | One student's account: Billed, Concession, Tax, Paid, Outstanding, Overdue, plus Advance and **Expected later** kept apart. Bills, timeline, **Explain This Balance**, Download Statement, Fee Options, and (Part 4) **Collect**, **Report Claim**, **Refund**, **Send Reminder**. |
| `/finance/settings` | `finance:view` | Tab in the address: **Setup Checklist** (default, with **Guide Me** and **Use The Standard Setup**), **School & Tax**, **Chart of Accounts**, **Years & Periods**, **Bank & Cash**, **Approvals**, **Access** (only for `finance:access:manage`). |
| `/parent/fees` | Parent | "Total due ₹8,500: Aarav ₹5,000 · Riya ₹3,500", each child's bills with the maths, and **How to pay**. Only children whose parent link allows fees are shown. |

The **year and campus bar** is the Module 4 bar with one more box, the **financial year** ("FY 2026-27"), remembered on the device. Nobody picks a campus or year again inside a form.

**Reusable pieces** (`frontend/src/components/finance/`, Part 4 reuses them): `Money` and `MoneyField` (rupees in, whole paise out; `lib/money.ts` is the only place money is turned into text and back), `FinanceStatusPill` (one word and colour per state), `ExceptionHeader` ("2,796 ready · 54 need attention"), `ImpactPreview` ("what will change" in rupees), `ExplainDrawer`, `ApprovalBanner`. Wording for these screens is in `frontend/src/features/finance/help-copy.tsx`; `ErrorBanner` turns `PERIOD_CLOSED`, `TAX_CODE_MISSING`, `PLAN_CONFLICT`, `APPROVAL_REQUIRED` and `SELF_APPROVAL_BLOCKED` into plain words with a link to the fix.

**Billing** is exception-first: pick the month and classes, **Check**, look only at "Needs a look" (grouped by reason, each with Choose Plan, Add Tax Code or Skip), then **Issue N Bills**. The confirm shows the money first and sends the checked count and total with an `Idempotency-Key`, so pressing twice or reloading never bills anyone twice. A second Check for the same month reads "0 ready".

**Things that differ from the plan.**
- The Accounts list and the Overview tiles need two small API reads that Part 1 did not have: `GET /finance/accounts` (students of one campus with Billed, Paid, Outstanding, Overdue, found by name, admission number or parent, no Students permission needed) and `GET /finance/pulse` (billed this month).
- Concession proof: when a rule needs a document, the award form picks one from the student's own Documents (so it needs `student:view`). Others are told to ask the office to upload it first. There is no upload endpoint in finance yet.
- The guided first-time flow reuses the real tabs inside a dialog, so what is saved in it is saved for good. Back and Skip are always there.

### Finance screens (Part 4)

| Route | Who | What |
|---|---|---|
| `/finance/attention` | `finance:view` | **Needs Attention**: every group from the API (fee setup, billing, collections, banking, payroll, payouts, approvals, tax, close), each row with a **Fix** that opens the exact screen. Sidebar badge. "Nothing needs attention." when empty. |
| `/finance/collect` | `finance:view` (each tab its own permission) | Tab in the address: **Take Payment** (one screen: find a student or family, open bills oldest first, method, live breakdown, "₹1,500 will be kept as advance", Open Shift right there for cash, **Save Payment** / **Save And Verify**, a result card with Print, Share, Download, Next Payment; double-click safe), **Waiting for Verification** (claims and counter payments, oldest first, the suggested bank line, duplicate warning, Fast Verify, Verify, Mismatch, Reject), **Cheques**, **Receipts** (cancel with approval), **Refunds** (refundable amount and why, approve, Record Payment), **My Shift** (close with counted cash, the shortage in rupees, supervisor sign-off and bank deposit). **Send Reminders** previews who and how much. |
| `/finance/banking` | `finance:reconciliation:manage` | Account picker, the headline ("432 imported · 407 matched · 18 waiting for verification · 4 amount mismatches · 3 possible duplicates"), **Resolve N Exceptions**, **Import Statement**, **Match Automatically**, the **Reconciliation Inspector** (bank line vs SchoolVerse record, confidence and reasons in words, Confirm, Pick Another, Verify And Match, Record Bank Charge, Record Interest, Ignore with approval), timing differences apart, system matches folded with **Undo**, and a printable **Reconciliation statement**. `/finance/banking/imports/:importId` shows one file. |
| `/finance/payroll` | any payroll permission | Tabs: **Payroll Runs** (headline, Gross / Deductions / Employer Cost / Net, change vs last month, Needs action first with a fix per person, Ready folded, **Salary Explanation** drawer, Approve by a different person, **Finalize** with the journal effect in rupees), **Salary Setup** (statutory rules with a red "Demo values" banner, structures, **Assign Suggested Salaries**, pay changes with approval), **Inputs** (month grid, **Mark Everyone Present**, CSV import), **Advances**, **Payments** (**Create Payment Batch**, **Download Bank File** "does not pay anyone", **Record Payment**, a second person **Verifies**; **Full & final**), **Payslips** (**Publish Payslips**), **Reports**. The month and campus follow the address and the bar. |
| `/finance/expenses` | `finance:expense:record` | **Add Expense** in one panel (amount, category, date, vendor, receipt photo; campus and account filled in; GST only when ticked, with Claim / Don't Claim / Decide Later), recent expenses with Approve/Reject; **Vendors & Bills** (vendors with what is owed, bank change needs approval, vendor bills, part payments, aging). |
| `/finance/tax` | `finance:tax:*` or `finance:report:view` | Month picker, **Needs Review** first (ITC decisions in bulk), Outward Summary, Exempt Fees, ITC Register, Liability Summary, HSN, CSV labelled "Working copy — not a filed return", GST payments. |
| `/finance/accounting` | `finance:accounting:view`, `finance:report:view` or `finance:period:close` | **Journals** (open one to see its lines and the source it came from; New Entry with approval), **Ledger**, **Trial Balance** (green "Balanced"), **Close** (readiness: Must fix / Can accept / Good to know with a Fix button; Close Period and Reopen need a second person; opening balances import with a balance check), **Reports** (each with its basis line and a CSV button for `finance:report:export`). |
| `/me/salary` | any employee login | **My Salary**: each published payslip (Gross, Deductions, Net Pay, payment status, View Breakdown, Download Payslip), advance recovery, a simple tax declaration. Only the signed-in person; the API reads them from the session. |
| `/parent/fees` | Parent | Adds **Report a Payment** (child, amount, date, UPI or bank reference, screenshot) that says **"Awaiting school verification"** until the school checks it, then "Payment verified · Receipt available" with the receipt, and a **Receipts** list. |

The **finance search** box in the top bar (people with `finance:view`) finds a receipt, UTR, cheque, student, bill, vendor or payslip. Reusable pieces added: `ReportTable` (basis line, totals, CSV), `useApprovalFlow` (the "Waiting for an approver" banner and the "… Again" button), `ChoiceCards`, `PaymentResultCard`, `PayslipLines`.

**Things that differ from the plan.**
- Two small API reads were added: `GET /finance/verification-queue` (claims and counter payments, oldest first, each with the bank line that looks like it, `finance:collection:verify`) and a `paymentStatus` on the employee's own payslips (`GET /me/payslips`). Close readiness also says who closed the month.
- An approved request is used by the same person asking again for exactly the same change, so closing a dialog never loses an approval (`checkApproval`).
- Payroll has no separate "Send For Approval" step on the server: a calculated run with no blockers simply waits for a different person to press Approve, and the screen says so.
- A monthly payroll run is for the campus in the bar at the top.
- A vendor's new bank details apply by themselves once approved; nothing else is saved by that request.

Runbook for the finance office and on-call: [`docs/FINANCE_RUNBOOK.md`](docs/FINANCE_RUNBOOK.md).

### Simplification pass and late fee rules

The finance screens were simplified without removing any job. Fewer places to look: 10 sidebar items became 8 and about 35 tabs became 22. Every old address still lands in the right place.

| Before | Now |
|---|---|
| `/finance/attention` (Needs Attention) | The **To do** card on `/finance` (the sidebar badge moved to Overview). The old address redirects. |
| `/finance/tax` (Tax & GST) | `/finance/accounting?tab=gst`. The old address redirects. GST payments are behind **Record GST Payment**. |
| Accounting & Reports: Journals, Ledger, Trial Balance, Close, Reports | **Reports & Books**: Reports (first), GST, Month Close, Books (`?view=entries\|ledger\|trial`). `?tab=journals\|ledger\|trial` open Books. |
| Student Fees: Accounts, …, Adjustments | Students, Billing, Fee Plans, Concessions, **Late Fees** (`?tab=latefees`). Corrections to bills (credit and debit notes, **Correct A Bill**) sit on Billing; `?tab=adjustments` opens Billing. The Assign fee plans panel shows on Students only when somebody needs a plan. |
| Collect: Take Payment, Waiting for Verification, Cheques, Receipts, Refunds, My Shift | Take Payment, **To Check** (verification + cheques), **Receipts & Refunds**, My Shift. `?tab=cheques\|pending` → To Check, `?tab=refunds` → Receipts & Refunds, `?tab=shifts` → My Shift. |
| Payroll: Payroll Runs, Salary Setup, Inputs, Advances, Payments, Payslips, Reports | **Monthly Payroll** with numbered steps (`?tab=month&step=inputs\|run\|pay\|payslips`), **Salary Setup** (with Advances and loans), Reports. Old `?tab=` names open the matching step. |
| Settings: Checklist, School & Tax, Chart, Years, Bank & Cash, Approvals, Access | Setup Checklist, School & Tax, Bank & Cash, **Years & Accounts**, **Approvals & Access**. The guided setup has four steps. |
| Banking | Shown as **Bank Matching** (same address). |

The server's Fix links (`attention.service.ts`, `close.service.ts`, `gst.service.ts`, `readiness.service.ts`) point at the new names. Several of them pointed at tab names that never existed (`?tab=pending`, `?tab=shifts`, `?tab=salaries`, `?tab=school-tax`, `?tab=opening` …); those now land right too.

**Late fee rules** (`/finance/fees?tab=latefees`, FEE-07):

- A school can have **several rules switched on**. Each has a name, a fixed amount or a percent of what is unpaid, how often (once, every day, every month), days of grace, an optional most-it-can-reach, and which bills: every campus or one, every class or some (`locationIds`, `classIds`; empty = all; classes are the stable `classId`).
- A bill uses the **most specific** switched-on rule that covers it: chosen classes beat a chosen campus, which beats the whole school. Two switched-on rules at the same level that cover the same bills are refused with `LATE_FEE_RULE_OVERLAP` (on create, on change, and on turning a rule back on).
- A rule is turned off and on, never deleted. Rules made before this pass have no name (shown as "Late fee") and cover the whole school. Kind and fee head can now be changed; late fees already charged keep the sum written on them.
- The screen: the rules in one sentence each ("₹100 once, starting 5 days after the due date."), **Use ₹100 After 5 Days** when there is none, a form with a live example ("a ₹5,000 bill paid 20 days after the due date gets ₹100"), the late-fee fee type picked for you (behind More Options), and **Charge late fees**: Check Who Gets One (each line with its rule and sum), then Charge with a confirm. Nothing is charged by itself, and pressing it twice never charges twice. The old Late Fee Preview drawer on Billing is gone.
- The preview items carry `policyId` and `ruleName`. Seed: one rule, "Late fee for the whole school".

### Demo-ready pass (2026-12-18)

Fixes and tidy-ups before the product demo. No feature was removed; a few rarely used ones moved behind a button.

- **Billing:**
  - A run for some classes no longer marks students of other classes "not enrolled". Only students with no open enrollment at all get `STUDENT_NOT_ENROLLED`.
  - A bill made after its plan's due day is due **10 days after its bill date** (`LATE_BILL_DUE_DAYS`), so it is never overdue on the day it is made.
  - `GET /finance/billing-runs` adds `issuedTotalPaise`. Past runs show "Every class · 35 bills · ₹1.28 lakh" for this campus, without cancelled runs.
  - The bill journal memo names the month ("Fee bill for November 2026").
- **Vendor bills:** `?open=true` includes PENDING bills, so a bill waiting for approval is listed with its Approve button. Pills read "To Pay" and "Waiting for Approval". The Pay dialog skips pending bills.
- **Expenses:** the quick form offers Paid from bank or Paid in cash only. "Pay later" points to a vendor bill. The UNPAID mode still works in the API.
- **Payroll:**
  - `useCampusRuns(month)` (`payroll/shared.tsx`): another campus's run no longer hides this campus's Start Payroll.
  - Same net pay reads "Net pay is the same as October."
  - Statutory rules read as sentences.
  - Full & Final sits behind "Someone left the school? Settle Full & Final".
  - Advances are one card.
- **Month Close:** the month in view defaults to the oldest finished open month. A month that has not ended shows "still running" instead of Close Period. Reopen and Lock sit behind **Reopen This Month**. Opening balances sit behind "Moving from another system?".
- **Smaller tidy-ups:**
  - Approval rules are one line each with **Change**.
  - Bank Matching shows only the counts that are not zero.
  - Reports start at the year's first day, name a one-month period, and list income, spending and surplus under the table.
  - The repeated GST "Working copy" banner is gone ("Download Working Copy").
  - Empty supervisor cards are hidden, and the fee-plan cards are tighter.
- **Clean seed** (`npm run seed`): see `DEMO_DATA.md`. The default (test and e2e) seed keeps its deliberate exceptions.

### Publish-first and consistency pass (2026-12-25)

**Fee plans: publish right away.** A plan no longer has to be saved as a draft before it can be published.

- **Publish** checks the plan as it stands on the screen, shows how many students it covers and the money expected, and publishes after a confirm. Any later edit throws the old check away, so the prices published are always the prices on the screen.
- When something is wrong, the pop-up "This plan cannot be published yet" lists it in words, with **Save As Draft**, **Fix It Now** and **Open Fee Types** (when a fee type needs a tax code). Nothing is saved until the person chooses.
- Closing with unsaved changes asks first.
- **Classes** can be changed until the first version is published.
- **Archive Plan** and **Bring Back**: archived plans sit behind "Show Archived Plans (N)". Bringing one back is refused (`PLAN_CONFLICT`) when another plan now covers the same students, and an archived plan cannot be published.
- A new version of a plan that starts today or later begins the day after it (it used to be refused every time).

| Route | What it does |
|---|---|
| `POST /finance/fee-plans/check` (`finance:fee_plan:manage`) | Checks a plan that may not be saved yet. Saves nothing. Returns `{ ok, problems: [{ code, message, itemIndex? }], impact: { students, expectedPaise } }`. |
| `PATCH /finance/fee-plans/:id` | Now also takes `appliesTo` (only before the first publish) and brings an archived plan back. |

**The same behaviour on every finance screen:**

- **`SaveButton`** (`components/sv/save-button.tsx`): the main button of a form is never grey. Pressing it says "Still needed: Amount, Category." (`needs`) or what is wrong (`problem`), and sends nothing.
- **`ChipPicker`** (tick several) and **`FilterPills`** (pick one view), in `components/sv/chips.tsx`.
- **`ReasonDialog`** (`components/finance/reason-dialog.tsx`): every "say why" pop-up.
- `todayLocal()` and `formatMonth()` in `lib/format.ts` replace the copies in each screen.
- Every list shows an error with a Retry, not an empty list. Errors shown in a form are not repeated in a toast.
- Changing the campus or school year starts the screen fresh, so nothing typed for one campus is saved to another.

**Edge cases now handled:**

- **Expenses:** a receipt photo that fails to upload is said out loud and can be sent again. A GST % that is not a number is refused (it counted as 0).
- **Vendors:** lines can be removed. A payment above what is left, or a due date before the bill date, is stopped on the screen.
- **Payroll:** assigning many salaries carries on past one failure and lists who failed. Days that are not numbers are refused (they were saved as 0). Repayments cannot exceed what is left. Cancel Run asks first.
- **Books and settings:** Lock For Good and switching an account off ask first. "To" before "From" is explained.

### Tiers, optional fees, one year, and paying ahead (2026-12-26)

**Fee plans**

- **Delete Draft** (with a confirm) replaces Archive Plan on drafts. A plan that was never published goes for good. A draft of a running plan goes alone, and the running version stays. Published plans can only be archived.
- **New Version** no longer fails when a fee type was switched off since. The draft is made, and Publish names the line to fix. A generic "Some fields need your attention." now shows the server's own field messages.
- **Tiers:** a fee line can have up to 20 named amounts ("Up to 5 km ₹800"). A line with tiers is always optional. A tier keeps its `key` from version to version, so students stay on their tier when its price or name changes. The bill line reads "Transport Fee, Up to 5 km (Nov 2026)".
- The same fee type on two optional lines is refused (`OPTIONAL_TWICE`).

**Optional fees**

- A tick is matched by **fee type**, not by line, so it carries over to the next version of the plan.
- A student who pays a tiered fee but has no valid tier is not billed a guessed price: the row needs attention with `TIER_MISSING` and the fix **Pick Tier**.

**One year for Finance**

- The bar shows one bold financial year, its dates and its school year. The school year is the one that shares the most days with it (`sessionForYear` in `features/finance/context.tsx`). Picking a year also moves the Students screens. "Not this year" shows on any other year.
- Finance screens read the school year from `useStudentContext()` as before; `StudentContextOverride` puts the derived one there.

**Taking a payment**

- Each open bill lists its fee types on the page. **Add All** puts every brother and sister on the payment. One payment still covers one family only.
- **Pay For Coming Months:** ticked months become allocations with `asAdvance: true`, one per child. Months are paid in order.
- **Money paid ahead is used by the next bill by itself.** `commitRun` applies it to that run's bills only; older unpaid bills are not touched. If the month is closed for entries, the bill stands and the advance stays.
- One payment can hold money for two children. `advancePools` (`collections/alloc.ts`) works out each child's part from the ledger.
- The payer's name is behind a button.

| Route or screen | What it does |
|---|---|
| `/finance/fees?tab=optional` | Optional Fees: pick the fee, tick students (Select All, class filter, search), pick tiers, save once. |
| `GET /finance/optional-fees?sessionId&locationId&classId?&feeHeadId?` (`finance:fee_plan:manage`) | The optional fees of a campus and who pays one of them. |
| `POST /finance/optional-fees` (`finance:fee_plan:manage`) | Up to 500 ticks in one request. Returns `{ done, skipped }`. |
| `DELETE /finance/fee-plan-versions/:id` (`finance:fee_plan:manage`) | Deletes a draft. Returns `{ planDeleted }`. |
| `PATCH /finance/students/:id/assignment` | Now also takes `tierChoices: [{ itemId, tierKey }]`. |
| `POST /finance/collections` | `allocations[].asAdvance` pays ahead for that child (never with a `documentId`). |
| `POST /finance/billing-runs/:id/commit` | Also returns `advanceUsedPaise`. |
| `GET /finance/fee-documents?withLines=true` | Adds the fee lines to each bill in the list. |
