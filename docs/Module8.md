# SchoolVerse — Module 8: GST

Source of truth: `../../GrowwPilot_GST_Engine_Platform_Module_PRD_v1.0_UX_Locked.pdf` · Depends on Module 7 (Finance) and Module 1 (School & Locations).
Status: **built**, all six parts (Part 6 on 2026-12-30). Agreed on 2026-12-28: only students are billed, GST gets its own menu item, and the seed data may change. Six parts: **1 Backend · 2 Frontend · 3 Backend · 4 Frontend · 5 Backend · 6 Frontend**.

**Goal:** the school sets up GST **once**. After that, SchoolVerse works out the GST on every fee bill and every purchase by itself, keeps the records, checks them against the government's file, and prepares the monthly returns. People only fix the few things that look wrong, approve the numbers, file on the government website, and save the proof.

**A month, start to finish:** bills and purchases happen as usual → GST records fill themselves → upload the government's purchase file (GSTR-2B) → fix what is flagged → approve the return → file it on the GST portal → save the proof → record the tax payment.

---

## GST in one minute (for anyone reading this plan)

- **GST** is a tax added to many sales. The school collects it from the buyer and passes it to the government.
- **School tuition is usually exempt** (no GST). Things sold separately, such as uniforms, may have GST. The school's accountant decides which is which.
- A **GSTIN** is the school's 15-character GST number. A school that sells only exempt services often doesn't need one.
- **CGST + SGST** is the tax split when buyer and seller are in the same state, half each. **IGST** is used between two states.
- **Input tax credit (ITC)** is GST the school paid on its own purchases and may take off the GST it owes. Purchases used for exempt teaching usually **can't** be claimed.
- **GSTR-1** is the monthly list of sales. **GSTR-3B** is the monthly summary and tax payment. **GSTR-2B** is the government's list of what suppliers say they sold to the school.

---

## What already exists (we build on it, not again)

Module 7 already has a good base. This module **extends** it.

| Already there | What is missing |
|---|---|
| Tax codes with a rate, and one on each fee type | Rates can't change from a date. The HSN/SAC code is not saved on the bill, so editing a code changes old reports |
| The tax sum (`calculateTax`), CGST + SGST / IGST, price with or without tax | Nothing says *why* a fee has no GST |
| One GSTIN for the school | A second GSTIN for a campus in another state |
| GST on expenses and vendor bills, with Claim / Don't Claim | No check against GSTR-2B, no "claim part of it" |
| Monthly GST summaries marked "working copy" and a GST payment record | No real returns: no approval, no file for the portal, no proof of filing |
| A GST tab inside Reports & Books | A proper place to work |

---

## Golden rules

- **Not sure is never "zero tax".** If SchoolVerse doesn't know the right GST, it says so and asks. It never quietly uses 0%.
- **Exempt, nil-rated and out of scope are different things**, even though the tax is ₹0 in all three. Each is stored and reported as itself.
- **A payment is not a sale.** GST is counted once, when the bill is made. Receiving the money never adds GST again.
- **GST on a purchase is not automatically claimable.** A person decides, and the reason is saved.
- **An issued bill never changes.** A new rate or a corrected code only affects new bills. Mistakes are fixed with a credit or debit note.
- **One set of books.** The GST module never keeps its own ledger. Finance writes every journal entry.
- **Prepared is not filed.** Downloading a file doesn't mean the return was filed. A return says **Filed** only after the acknowledgement number and proof are saved and checked.
- **Every number can be opened** to see the bills behind it.
- **Salaries have no GST.** PF, ESI, Professional Tax and salary TDS stay in Payroll. An outside trainer who sends an invoice is a vendor bill, so GST applies there.
- **Nothing here is legal advice.** Rates and exemptions are the school's settings, confirmed by its accountant.

---

## Words

| Shown | Meaning | Stored |
|---|---|---|
| GST Setup | The school's answers: registered or not, what it sells | `gst_profiles` |
| GST Number | A GSTIN with its state, dates and campuses | `gst_registrations` |
| Tax Code | A named tax setting ("Exempt – educational service", "GST 5%") | `tax_codes` (exists) + `gst_rate_versions` |
| GST Record | The tax details saved with one bill line or one purchase | on `fee_document_lines` and `tax_lines` (exist) |
| Government File | An uploaded GSTR-2B | `gst_2b_imports`, `gst_2b_documents` |
| Match | A purchase linked to its line in the government file | `gst_purchase_matches` |
| Return | One GSTIN + one month + GSTR-1 or GSTR-3B | `gst_returns` |
| Return Version | The frozen numbers that were approved | `gst_return_versions`, `gst_return_lines` |

**Return status:** Not Started → Draft → Approved → File Downloaded → Waiting for Proof Check → **Filed**. "Due soon", "Late", "Numbers changed" and "Month done" are worked out, not stored.

---

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Code location | New `backend/src/modules/gst/`; contracts in `shared/gst.ts`; frontend `features/gst/`. The files in `finance/tax/` and `finance/accounting/gst.service.ts` move here | The PRD wants a separate engine that other products can use |
| How modules connect | Finance **asks** GST for the tax (`gstService.determine`). GST **reads** bills and purchases through sources that Finance registers (`registerGstSource`, same idea as `registerMatchSource`). GST asks Finance to post (`postJournal`) | GST knows nothing about students or fee plans, so it stays reusable |
| Database | MongoDB with transactions and unique indexes (the PRD says PostgreSQL) | One database for the app |
| Legal entity | Still **one per school**, as in Module 7. Every GST row stores `legalEntityId`, so more can be added later | A second legal entity is a Finance change, not a GST one |
| More than one GSTIN | Yes. Each GSTIN has a state, start and end dates, and its campuses. A campus has one GSTIN on any date. With only one GSTIN the screens never ask | Schools with campuses in two states need it; others shouldn't notice |
| Which state's tax | School's state = the GSTIN's state (or the legal entity's state). Student bills count as same-state. Purchases compare the vendor's state | Same as today, now per GSTIN |
| Union territories | Stored with SGST, shown as **UTGST** for Chandigarh, Ladakh, Lakshadweep, Andaman & Nicobar, and Dadra & Nagar Haveli and Daman & Diu | The return uses the same column |
| Rate changes | A tax code gets dated rates. The bill's date picks the rate. The rate used is copied to the bill line | Old bills never move |
| Bill numbers | GST allows at most **16 characters**. Today's `BILL/2026-27/000231` has 19. New bills, credit notes and debit notes use `BL/26-27/000231`, `CN/26-27/…`, `DN/26-27/…`. The count continues and old numbers stay | Otherwise a tax invoice is not valid |
| Bill heading | No GSTIN: **Fee Bill**. With a GSTIN: only taxable = **Tax Invoice**, only exempt = **Bill of Supply**, both = **Invoice-cum-Bill of Supply** | One paper per bill, with the right name |
| When ITC goes in the return | Only when the purchase is marked Claim **and** found in the government file. Otherwise it waits and is picked up in the month it appears | Safe by default; nobody has to remember |
| Late changes | Each record is reported **once per return type**. Something added after a month was filed goes into the next return, marked "From an earlier month" | A filed return is never reopened |
| Approvals | The approver must be a different person from the preparer. Uses the approval policies of Module 7 (new policy `GST_RETURN`; a one-admin school can switch it off, and that is audited) | Same rule people already know |
| Permissions | New: `finance:gst:view`, `finance:gst:prepare`, `finance:gst:approve`. Setup keeps `finance:tax:manage`; ITC keeps `finance:tax:review`. Accountant gets view + prepare, Approver gets view + approve, Auditor gets view | Job bundles, no new role. An outside accountant is a Staff login with these bundles |
| Return scope | Preparing or approving a return needs access to **every campus** of that GSTIN | A half-seen return would be wrong |
| Audit | Every setup change, decision, import, approval, download and filing goes to the finance audit log | Same safety net |

---

## Left out on purpose (simple first release)

| PRD item | What we do instead | Later |
|---|---|---|
| Filing directly from SchoolVerse, e-invoicing | A person files on the GST portal and saves the proof | P2 |
| Quarterly filing (QRMP) and special schemes | Monthly only. If the school picks "Quarterly", it is told plainly that returns aren't supported yet, and no wrong due dates are shown | P1 |
| Full Rule 42/43 maths with the year-end adjustment | "Claim part of it", with a suggested share the accountant confirms | P1 |
| Reverse charge (the school pays GST instead of the supplier) | Not worked out. The return review says so, so the accountant adds it on the portal | P1 |
| Invoice Management System actions, GSTR-1A and formal amendments | Late changes go into the next return | P1 |
| Taking back a claim and claiming it again later | One action: **Give Up This Claim** | P1 |
| Sales to anyone other than students (renting out the hall, a company customer) | Not needed: the school bills only students (confirmed) | If that changes, Finance needs a customer invoice first |
| Exports, SEZ, cess, GST on advances | Not used by schools in this release. Advances raise no GST | If needed |
| Comments and tasks for an outside accountant, rule-change impact report | Reasons and audit log; the list of affected fee types when a rate changes | P1 |

---

# Part 1 — Backend: Setup and the GST Brain

**What it gives:** one place that answers "what GST applies here, and why?", used by every bill and purchase.

**Build**

1. **Foundations.** Create the `gst` module and move the existing tax files into it (same routes, so today's screens keep working). Collections, indexes, permissions, bundles, audit actions.
2. **GST Setup.** `GET/PUT /finance/gst/profile`. Three questions: *Is the school registered for GST?* (Yes / No / Not sure), *What does it sell?* (only exempt education / also taxable things / not sure), *Is it a recognised school (pre-school to Class XII)?*, with an optional note and the date it was reviewed. The answers lead to one of three results:
   - **Not needed**: not registered, only exempt education. No returns, no due dates.
   - **Active**: registered. Returns and checks are on.
   - **Needs review**: any "Not sure". It says what is missing.
3. **GST Numbers.** Add, edit and end a GSTIN: number, state, start date, end date, campuses, filing (Monthly). Checks: format, last check character, state digits, no overlap for a campus. The first GSTIN covers every campus. There is no script for old data: `npm run seed` loads the new setup (see "Demo data" below).
4. **Dated rates.** `POST /finance/gst/tax-codes/:id/rates` adds a new rate from a date. It returns which fee types will change. The old rate stays for older dates. A tax code also gets a **unit** (Pieces, Sets …, only for goods) and a **reason** ("Education by a recognised school, Notification 12/2017, entry 66").
5. **`gstService.determine(ctx, input)`.** Input: source, date, campus, tax code, amount, price with or without tax, other side's state and GSTIN. Output: status (`READY`, `NEEDS_REVIEW`, `BLOCKED`), kind of tax, rate, taxable value, CGST, SGST, IGST, HSN/SAC, GSTIN used, and the reason in one plain sentence. It saves nothing. `POST /finance/gst/preview` gives the same answer over HTTP.
6. **Fees use it.** Billing, late fees, debit and credit notes call `determine` instead of doing it themselves. Each new line saves a **snapshot**: kind of tax, HSN/SAC, unit, GSTIN, rate used, reason. A credit note copies the snapshot of the line it reduces. Older lines have no snapshot, so reports fall back to their tax code.
7. **Purchases use it.** The tax line saves the vendor's GSTIN, the vendor's bill number and the school's GSTIN. A quick expense gets a **vendor's bill number** field, which it doesn't have today; claiming GST needs it together with a vendor that has a GSTIN. If the school isn't registered, GST always goes into the cost and nobody is asked about claiming.
8. **Stops that protect the school.**
   - A taxable fee with no GSTIN for that campus and date does not bill: `GST_NUMBER_MISSING`, "Add the GST number, or change the tax code."
   - A school marked "not recognised" can't use the education exemption.
   - Setup never answered does not stop exempt billing; it shows as one thing to finish.
9. **Short bill numbers and headings**, as in Decisions. A second GSTIN gets its own number series.
10. **Seed.** Fee types get HSN/SAC codes. The 12% rate ended on 22 September 2025, so that code leaves the seeded list and Uniform moves to 5% (example value). The demo GSTINs fail the last-character check today, so they are replaced with valid made-up ones. Update the tests that use them. Add the new collections to the seed's clean-up list, so running it again leaves nothing behind.

**Rules to keep**

- Same input, same answer. A missing fact gives `NEEDS_REVIEW`, never 0%.
- Changing a rate never touches an issued bill. A billing run checked before the change must be checked again (`PREVIEW_CHANGED` already does this).

**Tests** (`gst-setup.test.ts`, helper `gstSchool`)

- ₹5,000 exempt tuition + ₹1,000 uniform at 5%: tax is ₹25 + ₹25, total ₹6,050, and the exempt ₹5,000 is kept (GST-CALC-01). Price with tax inside, discount first, odd paisa (GST-CALC-02).
- New rate from a date: the old bill is unchanged, the new bill uses the new rate (GST-RATE-01). Changing an HSN code doesn't change an old record (GST-RATE-02).
- Only-exempt, unregistered school: no returns and no due dates (GST-SET-01). "Not sure" is never shown as fine (GST-SET-02). Wrong state, bad last character, two GSTINs on one campus are refused (GST-SET-03).
- Taxable fee without a GSTIN is stopped with a fix link (GST-SET-04). Another state's campus uses its own GSTIN (GST-SET-05).
- Part-paying a bill adds no GST record (GST-CALC-03). Finalising payroll adds none (GST-PAY-01).
- Unregistered school: purchase of ₹10,000 + ₹1,800 books ₹11,800 as cost (GST-ITC-01). Another tenant gets 404 (GST-SEC-01).

**Part 1 is done when** every bill and purchase gets its GST from `gstService.determine`, the existing finance tests still pass, and the tests above pass.
New file first; full backend suite, typecheck, lint, then Playwright once at the end. Commit lines at the end.

---

# Part 2 — Frontend: GST Setup and Clear Bills

**What it gives:** a setup that takes a few minutes, a calm page for schools that don't need GST, and bills that explain themselves.

**Build**

1. **Navigation.** A new item **GST** in the Finance group (`/finance/gst`). Tabs in the address: **Overview**, **Purchases**, **Returns**, **Records**, **Settings**. A school that doesn't need GST sees only Overview and Settings. In this part, Overview and Settings are ready, and Records holds today's GST summaries and payments; the other tabs appear when they are built. The GST tab leaves Reports & Books, and its old addresses (`/finance/tax`, `?tab=gst`, `?tab=tax`) open the new page.
2. **First-time setup.** The three questions as radio cards with examples ("We sell uniforms at the school counter" → also taxable things). Then only what is still needed: GST number, codes for fee types. Everything already known (legal name, state, campuses) is filled in.
3. **Overview for a school that doesn't need GST.** "GST returns are not needed", why, the date it was reviewed, and one button: **Review My Answers**. No due dates, no warnings.
4. **Settings.** Three cards:
   - **GST numbers**: number, state, campuses, dates. Campuses are asked only when there is a second number.
   - **Tax codes**: name, kind, rate, HSN/SAC. **Change A Rate** asks for the new rate and the start date, and lists the fee types it affects before saving.
   - **Fee types**: grouped **To Check** and **Done**. Tick several and set one tax code in a single save. It suggests the exempt code for tuition, admission and exam fees, and never for goods.

   The GST part of Finance Settings → School & Tax moves here and leaves a link behind.
5. **Why this GST?** A small "Why?" next to the tax on a bill, a fee type and a purchase opens a side panel: "No GST. This is education by a recognised school." or "5% GST. ₹1,000 + ₹25 CGST + ₹25 SGST." It shows the code, start date and GSTIN; the legal reference sits behind More Details.
6. **Bills.** The right heading, GSTIN, HSN/SAC and tax split on the bill drawer. **Print Bill** for the office and for parents, which doesn't exist yet. Parents see plain words: "GST: not charged (education)".
7. **Purchases form.** Vendor's bill number on an expense that has GST. Unregistered schools no longer see the Claim choice; a line says "GST is added to the cost."
8. **Wording** in `features/gst/help-copy.tsx`, with an "i" card for GSTIN, HSN/SAC, exempt vs nil-rated, and ITC. Themed `Combobox`, `SaveButton`, `TabIntro`, `StatTile`, required stars and Title Case buttons, as everywhere else.

**Tests**

- Frontend (`gst.test.tsx`, helper `renderGst`): each of the three results shows the right page (GST-UX-01); no due date for a school that doesn't need GST (GST-UX-02); second GSTIN asks for campuses, the first doesn't (GST-UX-03); bulk tax code save (GST-UX-04); the Why panel for exempt and taxable (GST-UX-05); old addresses land right (GST-UX-06).
- Playwright (`e2e/gst.spec.ts`, runs after the finance spec): answer the questions → set a fee type's code → issue a mixed bill → print shows "Invoice-cum-Bill of Supply".

**Part 2 is done when** both an exempt school and a registered school can finish setup without help, and a parent can read the GST on a bill. New test files while building; full frontend suite and Playwright once at the end. Commit lines at the end.

---

# Part 3 — Backend: Purchases, Credit and Matching

**What it gives:** SchoolVerse compares the school's purchases with the government's file and says which GST can be claimed.

**Build**

1. **Upload the government file.** `POST /finance/gst/2b/import`. We have no real GSTR-2B file to test with, so the main way is a **CSV made from our template** (vendor GSTIN, bill number, date, value, CGST, SGST, IGST), filled by copying from the portal's Excel file. The portal's **JSON** is also accepted, read from publicly described layouts. A layout we don't recognise is refused with "Use the template instead", never half-read. Both end up as the same rows, so a real file later changes one small reader and nothing else. It checks the GSTIN and month inside the file, refuses the same file twice, and replaces an older file for the same month only when the return isn't approved yet. A bad file changes nothing and says which line is wrong.
2. **Match.** Same school GSTIN, same vendor GSTIN and same bill number (ignoring spaces, dashes and leading zeros). Results:

   | Result | Meaning | What to do |
   |---|---|---|
   | **Matched** | Same bill, same tax (up to ₹1 difference) | Nothing |
   | **Amounts differ** | Same bill, different tax | Check the bill, or accept with a reason |
   | **Not in the government file** | We have it, the supplier hasn't reported it | Wait, or ask the supplier |
   | **Not in our books** | The supplier reported it, we don't have it | Add the bill, or mark "Not ours" with a reason |

   A nearly equal number with the same amount is only a **suggestion**. A person must confirm it. Matching runs again after each upload and each new purchase, and looks at earlier months too.
3. **Claim decisions.** The choices become **Claim**, **Claim Part**, **Don't Claim**. Claim Part saves the claimable amount; the rest goes into the cost. The suggested share is *taxable sales ÷ all sales* of that month, shown with its sum. Suggestions come from the vendor's last decision, then the expense category, then "Don't Claim" when the school sells only exempt education. A person always confirms.
4. **Waiting credit.** Marked Claim but not in the government file: the tax stays in the Input GST account and is **not** used in the return. It is used in the month it appears.
5. **Give Up This Claim.** For credit that will never come (needs a reason): Finance moves it from Input GST to the cost, dated in the open month. If it was already used in a filed return, the next return shows it as taken back.
6. **Things to fix.** `GET /finance/gst/attention?registrationId=&month=`, one list worked out live, most serious first. Each row says what is wrong, how much tax it affects, and has one button to fix it.
   - **Must fix:** tax code or HSN/SAC missing on a taxable fee; missing GST number; claim not decided; GST in the books doesn't equal GST on the bills.
   - **Please check:** amounts differ; not in our books; possible matches; claimed purchase with no vendor GSTIN or bill number.
   - **Good to know:** credit still waiting; setup last reviewed over a year ago.

   This replaces the old tax review queue. Finance Overview's To do list, sidebar badge and month close read the same list, so the numbers always agree.
7. **Records.** `GET /finance/gst/records/sales` and `/purchases`: one row per line with its source, kind, value, tax, GSTIN and the return it went into. Filters, search, CSV. HSN summary too.
8. **`gstService` for others:** `determine`, `getSetup`, `getMonthSummary`. Add a GST section to `CODEMAP.md`.
9. **Seed.** The clean seed has last month's government file fully matched (nothing to fix). The test seed keeps one of each result.

**Rules to keep**

- Being in the government file is proof, not permission. A purchase for exempt teaching stays "Don't Claim" even when matched.
- Never match across two GSTINs, two schools or two tenants.
- Uploading a file never creates an expense, a bill or a claim.

**Tests** (`gst-purchases.test.ts`)

- Four results from one file (GST-2B-01); `INV-007` equals `INV/7` and a near match is only suggested (GST-2B-02); same file twice (GST-2B-03); wrong GSTIN, wrong month and broken file change nothing (GST-2B-04).
- Not in our books makes no claim (GST-2B-05). Waiting credit is used in the later month it appears, once (GST-ITC-02). Exempt-use purchase stays unclaimed though matched (GST-ITC-03).
- Claim Part splits the journal correctly and it balances (GST-ITC-04). Give Up This Claim posts once, even if pressed twice (GST-ITC-05).
- Books vs bills difference is a must-fix (GST-REC-01). Another campus or tenant gets 404 (GST-SEC-02).

**Part 3 is done when** a month's purchases can be matched through the API and only real problems are left in the list. New file first; full backend suite, typecheck, lint, then Playwright once at the end. Commit lines at the end.

---

# Part 4 — Frontend: Overview, Purchases and Records

**What it gives:** open GST, see how the month looks, fix what is flagged, done.

**Build**

1. **Month and GSTIN bar.** The month picker, plus a GSTIN picker only when there are two or more. Both stay in the address, so opening an item and coming back never loses the place. The page always says which GSTIN and month it shows.
2. **Overview for a registered school.** One big card with the **next step** ("Fix 4 things for November", "Upload the November government file", "Approve GSTR-1"). Four tiles: **Sales With GST / Exempt**, **GST On Sales**, **Credit To Use**, **To Pay**. Then **Things to fix**, using `ChecklistHeading` ("4 left") and `DoneFold`. When all is clean: "Nothing to fix for November."
3. **Purchases tab.**
   - **Upload Government File** with **Download Template**, a three-line guide on where to find the numbers on the portal, then a result: "42 purchases · 38 matched · 4 to check".
   - Opens on **To Check**; other results sit behind filter pills.
   - Each row: vendor, bill number, our GST, government's GST, difference, and one suggested button.
   - A side panel shows our bill and the government's line next to each other, with the choices from Part 3 and what each one changes in rupees.
   - **Claim, Claim Part or Don't Claim** for several purchases at once, one reason. This is today's ITC review, moved here.
   - **Add The Bill** opens the normal vendor bill form with the vendor, number, date and amounts filled in. An unknown vendor is offered as a new one.
4. **Records tab.** Sales, Purchases, HSN Summary. Read-only, searchable, with CSV. A row opens the bill or purchase, its Why panel, its journal entry and the return it was in. Corrections happen on the bill ("Correct This Bill"), never here.
5. **Finance Overview.** Its To do list shows one GST line that opens this page. Remove the old GST tab code and the routes nobody uses any more.
6. **Small screens.** Overview works on a phone. Matching is made for a computer, and says so on a phone.

**Tests**

- Frontend: only problems are shown first (GST-UX-07); next step changes as things are fixed (GST-UX-08); Add The Bill is prefilled (GST-UX-09); Claim Part shows the share and the sum (GST-UX-10); month and GSTIN stay after opening an item (GST-UX-11); no Claim buttons without permission (GST-UX-12).
- Playwright: upload the file → fix one of each result → "Nothing to fix".

**Part 4 is done when** an accountant can clear a month's list without leaving the GST page except to add a missing bill. New test files while building; full frontend suite and Playwright once at the end. Commit lines at the end.

---

# Part 5 — Backend: Returns, Filing and Payment

**What it gives:** the two monthly returns, prepared from real records, frozen when approved, and marked Filed only with proof.

**Build**

1. **Which returns are due.** Worked out per GSTIN and month from its start and end dates. No GSTIN means none. A registered school with no sales still gets a return, marked "Nothing to report: file a nil return". Due dates: GSTR-1 on the 11th and GSTR-3B on the 20th of the next month, kept as dated settings. **Change Due Date** handles a government extension for one month.
2. **GSTR-1 (sales).** Built from issued bills, late fees, debit and credit notes not yet reported:
   - sales with GST, grouped by rate (credit notes taken off);
   - exempt and nil-rated totals;
   - HSN/SAC summary;
   - document numbers used (first, last, how many).
3. **GSTR-3B (summary).** GST on sales (from GSTR-1), exempt and nil sales, credit to use (matched and claimable), credit taken back, and what is left to pay. Credit is used in the legal order: IGST credit first (on IGST, then CGST or SGST), then CGST credit on CGST and SGST credit on SGST, and what is left of either on IGST. CGST credit never pays SGST, or the other way round.
4. **Three-way check.** Bills = books = return. A difference is a must-fix with the amounts and the records behind it. A manual journal on a GST account is named.
5. **Prepare and approve.** `POST /finance/gst/returns/prepare` saves a draft and can be repeated. Approve is refused while there are must-fix items, or by the person who prepared it. Please-check items can be accepted with a reason. Approving freezes a **version** with every line behind it and a fingerprint of the sources.
   If anything changes before filing, the return shows "Numbers changed since approval", lists the difference, and needs approval again as a new version.
6. **Download.** GSTR-1: a JSON file for the portal, plus CSV. GSTR-3B: a one-page sheet of numbers to compare, because the portal fills most of it from GSTR-1 and GSTR-2B. Downloading sets **File Downloaded**, nothing more. The JSON layout lives in one versioned file, since the government changes it.
7. **Record the filing.** Acknowledgement number (ARN), filing date and the acknowledgement file (PDF or photo, kept in private storage). The ARN's length and state digits are checked. Status becomes **Waiting for Proof Check**. A second person opens the proof and confirms → **Filed**. If the numbers on the portal were different, they are entered with a reason and the difference stays visible; the approved version is not changed.
8. **After filing.** The version and its lines never change (`core/immutable.ts`). A later credit note, cancelled purchase or late bill for that month goes into the next return, marked "From an earlier month".
9. **Pay the tax.** One action, from the approved GSTR-3B: bank account, date, challan number, optional late fee and interest. Finance posts one balanced entry: GST owed cleared, credit used, bank reduced. This uses the existing GST payment record, now also able to use IGST credit for CGST or SGST. Bank Matching matches it like any other payment.
10. **Month done.** Worked out: both returns Filed, tax paid (or nothing to pay) and the three-way check is clean. Finance's month close gets a **warning** (not a stop) when returns are not filed, because the due dates fall after the month ends.
11. **History.** Per GSTIN: month, return, status, versions, who approved, who confirmed, ARN, paid. **Download Proof Pack**: the numbers, the records behind them, fixes accepted with reasons, and the acknowledgement.
12. **Seed.** Clean seed: finished months filed and paid, last month ready for approval. Test seed: one return with changed numbers and one waiting for its proof check.

**Rules to keep**

- One return per GSTIN, type and month. One record in only one filed return of each type. The database enforces both.
- Two people approving at once: one wins, the other sees the result.
- No button and no API call can set Filed without an ARN and a proof file.

**Tests** (`gst-returns.test.ts`)

- GSTR-1 and GSTR-3B totals equal the bills, the purchases and the ledger, to the paisa (GST-RET-01). No-activity month gives a nil return (GST-RET-02). Unregistered school has none (GST-RET-03).
- Must-fix blocks approval (GST-RET-04). The preparer can't approve (GST-RET-05). Two approvals at once (GST-RET-06). A back-dated credit note after approval needs a new version (GST-RET-07).
- Download alone is not Filed (GST-FILE-01). Missing or wrong ARN or proof is refused (GST-FILE-02). Different portal numbers are kept beside ours (GST-FILE-03).
- After filing: nothing can be edited, and a late credit note is in the next return exactly once (GST-FILE-04).
- Credit is used in the right order for five cases (GST-PAY-02). Payment posts once and balances; unpaid tax means the month is not done (GST-PAY-03).
- Two GSTINs never mix (GST-RET-08). A user with one campus can't prepare a two-campus return (GST-SEC-03). Another tenant gets 404 (GST-SEC-04).

**Part 5 is done when** a full month can go from bills to Filed and paid through the API, and every total traces back to its records. **Before the school uses the JSON for real, open it in the government's own Returns Offline Tool.** New file first; full backend suite, typecheck, lint, then Playwright once at the end. Commit lines at the end.

---

# Part 6 — Frontend: Returns and Filing

**What it gives:** five clear steps from "month ended" to "filed and paid".

**Build**

1. **Returns tab.** This month's GSTR-1 and GSTR-3B as two cards: due date, status, and one button for the next step. Earlier months below, one line each (month, status, ARN, paid).
2. **The five steps** (`?month=&step=`), numbered like Monthly Payroll:
   1. **Records Ready**: how many bills and purchases were picked up, and whether the government file is in. "Nothing to type here."
   2. **Fix Problems**: the same list as on Overview, for this month.
   3. **Check Numbers**: one simple page: *Sales*, *Credit from purchases*, *To pay*, *Checks*. Each number opens the bills behind it and shows the change from last month. It also says what SchoolVerse doesn't work out (reverse charge).
   4. **Approve and File**: preparer presses **Send for Approval**, approver sees a short summary and presses **Approve**. Then **Download File**, **Open GST Portal** and a short checklist of what to do there.
   5. **Save Proof**: ARN, date and the acknowledgement file. Another person presses **Confirm Filing**. For GSTR-3B, **Record Tax Payment** follows, already filled in.
3. **Honest words.** "File downloaded. Not filed yet." "Waiting for someone to check the proof." The green tick appears only for **Filed** and **Month Done**.
4. **When numbers change.** A banner: "A credit note was added after approval. Sales went down by ₹1,000." Buttons: **See What Changed**, **Approve Again**.
5. **A filed return** opens read-only: ARN, date, who approved, who confirmed, the numbers, **Download Proof Pack**. No edit button; a note explains that corrections go into the next return.
6. **Reminders.** Finance Overview's To do list shows a return from 5 days before its due date, when it is late, or when a proof is waiting. Nothing when all is fine.
7. **Finish.** Phone layout for approving, help cards, empty states, screenshots, the GST part of `FINANCE_RUNBOOK.md` ("Doing GST each month") and `DEMO_DATA.md`.

**Tests**

- Frontend: each status shows the right words and button (GST-UX-13); Filed never shows after a download (GST-UX-14); changed-numbers banner (GST-UX-15); preparer doesn't see Approve (GST-UX-16); proof form checks (GST-UX-17); nil return (GST-UX-18).
- Playwright, the whole story: mixed bill + purchase → government file → fix → send for approval → approver approves → download → save proof → second person confirms → pay → **Month Done**. And the exempt school: setup → bills → no returns.

**Part 6 is done when** both stories above work in the browser and the module can be shown end to end. Full frontend suite and Playwright once at the end. Commit lines at the end.

---

## Demo data

`npm run seed` is run after **Parts 2, 4 and 6**, so it must work from start to finish at the end of each of those parts and show that part's screens with sensible data:

- **After Part 2:** GST set up and active, codes on every fee type, bills with the right headings, one bill with exempt and taxable lines.
- **After Part 4:** purchases matched with last month's government file, nothing to fix.
- **After Part 6:** finished months filed and paid, last month ready to approve.

Between Part 1 and the seed after Part 2, an existing demo database has no GST setup yet, so a taxable fee can't be billed there. That is expected.

---

## To confirm with the school's accountant

SchoolVerse can't decide these. They are settings or checks, not code.

1. That the school qualifies for the education exemption, and which fees it covers (transport, meals, late fees and coaching especially).
2. The HSN/SAC code and rate for each thing sold. Seeded values are examples.
3. The due dates (11th and 20th) and that the school files monthly.
4. The suggested "Claim Part" share, and any reverse charge purchases.
5. That a late change may go into the next return instead of a formal amendment.
6. The file layouts: open our GSTR-1 file in the government's offline tool, and upload one real GSTR-2B JSON when the school has one. Until then that upload is marked "Not tested with a real file", and the template is the safe way.

---

## Routes and screens

Each part adds its routes and screens here when it is built.

### Part 1 (backend)

All under `/api/v1/finance/gst`. Looking needs `finance:gst:view`, changing needs `finance:tax:manage`.

| Route | What it does |
|---|---|
| `GET /profile` · `PUT /profile` | The three setup answers, the result (Not needed / Active / Needs review), what is missing, notes, and the GST numbers |
| `GET /registrations` · `POST /registrations` | List or add a GST number. No campuses picked = every campus without its own number |
| `PATCH /registrations/:id` | Edit it. The number itself is locked once a bill or purchase uses it |
| `POST /registrations/:id/end` | End it from a date. Refused if a later bill uses it |
| `POST /tax-codes/:id/rates` | A new rate from a date. `preview: true` only lists the fee types it changes |
| `POST /preview` | The GST on one sale or purchase, and why. Saves nothing |

- **Same addresses as before:** `/finance/tax-codes`, `/finance/tax-profile` (it now writes the same GST numbers), `/finance/tax/…` reports and claims.
- **New stops:** `GST_NUMBER_MISSING`, `GST_EXEMPTION_NOT_ALLOWED`, `GST_NUMBER_OVERLAP`, `ITC_DETAILS_MISSING` (a claim needs the vendor's GST number and bill number).
- **Screens:** none new. Bills show the short numbers (`BL/26-27/000001`) and the PDF shows the new headings.

### Part 2 (frontend, with a few small routes)

| Route | Permission | What it does |
|---|---|---|
| `POST /finance/fee-heads/tax-code` | `finance:tax:manage` | One tax code on several fee types in one save. All or nothing; a deposit is refused |
| `GET /finance/fee-documents/:id/paper` | `finance:view` | One bill, credit note or debit note as it prints |
| `GET /parent/fees/bills/:id/paper` | Parent, own children | The same paper for the family |
| `POST /finance/gst/preview` | now `finance:view` | The expense form and the "Why?" panels use it |

| Screen | Who | What it shows |
|---|---|---|
| `/finance/gst?tab=overview` | `finance:gst:view` | The three questions until they are answered; then "GST is set up", "GST returns are not needed", or what is left with a button for each. Fee types that need a tax code show below |
| `/finance/gst?tab=records` | plus a tax or report permission | Needs review, the month's summaries, GST payments. Hidden for a school that never had a GST number. `&month=2026-12` |
| `/finance/gst?tab=settings` | `finance:gst:view`; changes need `finance:tax:manage` | GST numbers, tax codes (**Change A Rate** lists what it affects first), fee types (tick several, one save) |

- **No GST permission:** the page says the accountant looks after GST, so a Fix link never ends at "Not found".
- **Old addresses:** `/finance/tax`, and `?tab=gst` or `?tab=tax` of Reports & Books, open Records. The `month` is kept.
- **Finance Settings → School Details** (was School & Tax) keeps the legal name, state and address, and links to GST Settings.
- **Why?** (`features/gst/why-gst.tsx`) sits on bill lines, fee types, expenses and vendor bills.
- **Print Bill** (`features/finance/bill-paper.tsx`) is on the bill drawer and in Parent → Fees. `usePrintArea` (`components/sv/print-area.tsx`) is shared with report cards.
- **Add Expense:** a bill with GST has the vendor's bill number. A campus with no GST number isn't asked about claiming.
- **Browser test:** `e2e/gst.spec.ts`.

### Part 3 (backend)

All under `/api/v1/finance/gst`. `registrationId` can be left out when the school has one GST number, and `month` when last month is meant.

| Route | Permission | What it does |
|---|---|---|
| `POST /2b/import` | `finance:gst:prepare` | The government file: `file`, `month`, and `replace=true` to replace the month's file. All or nothing |
| `GET /2b/imports` · `GET /2b/template` | `finance:gst:view` | Files uploaded so far · our CSV with the GST number and month filled in |
| `GET /purchases` | `finance:gst:view` | Our bills next to the government's, with the result, one sentence, the claim suggestion, the share with its sum, and whether the credit is ready. Filters: `result`, `toCheck`, `q` |
| `POST /matches` · `DELETE /matches/:id` | `finance:tax:review` | `SAME_BILL`, `NOT_SAME_BILL`, `ACCEPT_DIFFERENCE` (reason), `NOT_OURS` (reason) · take a decision back |
| `POST /finance/tax/itc-review` | `finance:tax:review` | As before, plus **Claim Part**: `PARTIAL` with `claimPaise` (one purchase) or `shareBps` (several) |
| `POST /purchases/give-up` | `finance:tax:review` | Give Up This Claim. A second press posts nothing |
| `GET /attention` | `finance:gst:view` | Things to fix, worst first. No `month` = every month |
| `GET /summary` | `finance:gst:view` | Sales, GST on sales, credit ready, left over and waiting, to pay |
| `GET /records/sales` · `/purchases` · `/hsn` | `finance:gst:view`; `format=csv` needs `finance:report:export` | One row per line, with totals for everything the filters found |

- **Matching is worked out each time, never stored.** Only what a person decides is saved, against the bill and not the uploaded row, so it stays when a file is replaced.
- **The financial year is part of a match.** Vendors start their numbers again each April, so the same number in another year is only suggested.
- **Accepting a difference never claims more than the vendor reported.** The extra goes to the cost at once.
- **Campuses:** a bill is shown to someone who works for all its campuses. Uploading a file, the month summary and bills that are only in the government file need every campus of that GST number. Another campus's purchase, or another school's anything, is a 404.
- **Month close:** claims not decided and GST that differs from the books stop it. Purchases that don't agree with the government file only need a reason.
- **The portal's JSON was never tried with a real file.** The reader accepts only bills (`b2b`) and notes (`cdnr`) in the shape we know. Anything else in the file is refused with "Use the template instead", and the file is labelled as not tested.
- **New stops:** `GST_FILE_INVALID` (every wrong line in `details.problems`), `GST_FILE_ALREADY_IMPORTED`, `GST_FILE_EXISTS`, `GST_CAMPUS_ACCESS`.
- **Left for Part 5, because it needs returns:** a file can't be replaced once the return is approved; records say which return they went into; a claim given up after filing shows as taken back in the next return.
- **Screens:** none new. "Needs review" in Records shows the new list.

### Part 4 (frontend, with a few backend changes)

| Screen | Who | What it shows |
|---|---|---|
| `/finance/gst?tab=overview` | `finance:gst:view` | For a school with a GST number: the next step, four numbers, Things to fix, and other months that have something to fix |
| `/finance/gst?tab=purchases` | `finance:gst:view`; uploading needs `finance:gst:prepare`, deciding needs `finance:tax:review`, Add The Bill needs `finance:expense:record` | The government file, then our purchases next to it. Opens on To check |
| `/finance/gst?tab=records` | `finance:gst:view`; CSV needs `finance:report:export` | Sales, Purchases, HSN Summary, and GST Payments for `finance:tax:manage` |
| `/finance/gst?tab=settings` | as before | "GST is set up" and **Review My Answers** moved here for a school with a GST number |

- **The address holds the place:** `month=2026-11`, `number=<registrationId>` (only with two or more numbers), `open=<bill>`, plus `show` (Purchases) and `type`, `q`, `kind` (Records). `useGstPlace` and `GstPlaceBar` (`features/gst/place.tsx`) read and show it. The month starts on last month. Changing the tab keeps the month and number.
- **Next step** (`nextStep` in `month-overview.tsx`): upload the file (from the 14th of the next month) → fix what is listed → nothing to fix. Someone who can't upload is told who can.
- **Someone at one campus of the GST number** sees their own list, but not the month's totals.
- **Claim decisions** (`claim-decision.tsx`) are one form for one bill or several. Claim Part asks for an amount for one line and for a share for several. The suggestion is picked but never saved by itself.
- **Accept The Difference** shows after the claim is decided, because the claim sets how much goes to the cost.
- **Add The Bill** uses the normal form (`finance/expenses/vendor-bill-dialog.tsx`) with `missing`. It adds an unknown vendor in one press, and points out when the GST isn't what the vendor reported.
- **Correct This Bill** is on the bill that a sale opens. Records never change anything.
- **Which return a record went into** comes with Part 5. Until then a purchase shows the month that uses its credit.
- **Links from Things to fix** open the very bill, at its month. The Finance to-do list has one GST line.
- **Removed:** `GET /finance/tax/lines`, `GET /finance/tax/review-queue` and `GET /finance/tax/reports/:type`, with the old Needs review and summaries. `/gst/attention` and `/gst/records/*` replaced them.
- **Browser test:** `e2e/gst.spec.ts`.

### Part 5 (backend)

All under `/api/v1/finance/gst`. `type` is `GSTR1` or `GSTR3B`. `registrationId` can be left out when the school has one GST number.

| Route | Permission | What it does |
|---|---|---|
| `GET /returns` | `finance:gst:view` | Every month of a GST number: both returns, due dates, ARN, to pay, paid, done |
| `GET /returns/:type?month=` | `finance:gst:view` | One return: numbers, problems, bills = books = return, what it waits for, what changed since approval |
| `GET /returns/:type/lines?month=` | `finance:gst:view` | The records behind it. Filters: `part`, `kind`, `rateBps`, `earlier` |
| `POST /returns/prepare` | `finance:gst:prepare` | Saves the numbers as a draft. `reason` when there is something to check |
| `PUT /returns/due-date` | `finance:gst:prepare` | A later date for one month, with a reason. `null` puts the usual one back |
| `POST /returns/:id/approve` | `finance:gst:approve` | A second person, with the `fingerprint` of the numbers they saw. Freezes a version |
| `POST /returns/:id/download` | `finance:gst:prepare` | `json` (GSTR-1 for the portal) or `csv`. Never means Filed |
| `POST /returns/:id/filing` | `finance:gst:prepare` | `file`, `arn`, `filedOn`; the portal's three amounts with `portalReason` when they differ; `filedAsApproved` when records changed after it was filed |
| `POST /returns/:id/filing/confirm` · `/send-back` | `finance:gst:approve` | A second person types the ARN from the proof → Filed · or sends it back with a reason |
| `POST /returns/:id/payment` | `finance:gst:prepare` | One entry: credit used, money from the bank, interest and late fee |
| `GET /returns/:id/proof` · `/pack` | `finance:gst:view`; the pack also needs `finance:report:export` | The acknowledgement · a ZIP with the summary, numbers, records, accepted items and proof |

- **Which month a record goes into:** its own. If that return is already filed, the first one that isn't, marked "From an earlier month". Until the proof is recorded, a return can still be prepared and approved again.
- **Order:** earlier months first, and GSTR-1 before GSTR-3B. GSTR-3B takes its sales from GSTR-1, so the two always agree.
- **First month:** the GST number's start, or the first financial year in SchoolVerse if that is later. `returnsFrom` on the GST number (`PATCH /registrations/:id`) names another month, for a school that starts here mid-year. It can't change once a return is approved.
- **All campuses:** every return route needs all campuses of the GST number (403 `GST_CAMPUS_ACCESS`). The bills = books check is for the whole school, so someone who can't open all of it doesn't get those numbers.
- **More credit notes than bills:** nothing to pay, and the rest lowers the next month.
- **A claim given up after it was used** is taken back in the next open GSTR-3B. With too little credit left, it is paid in money.
- **Paying** works from the approval on. After it, the numbers can't be prepared again; a change goes into the next return. When credit covers it all, the entry is made as the proof is confirmed.
- **Payments by hand** (`POST /finance/tax/payments`) still work, now also with `creditHead` (IGST credit for CGST or SGST). A month is paid in one of the two ways, never both.
- **Month close** has one more warning, "GST returns not filed yet". It asks for a reason and stops nothing.
- **A government file** can't be replaced once that month's GSTR-3B is approved.
- **New stops:** `GST_RETURN_NOT_DUE`, `GST_RETURN_ORDER`, `GST_RETURN_BLOCKED`, `GST_RETURN_CHANGED`, `GST_RETURN_LOCKED`, `GST_RETURN_STATE`.
- **The GSTR-1 file was never tried on the real portal.** Open it in the government's Returns Offline Tool before the first real use.

### Part 6 (frontend, with a few backend changes)

| Screen | Who | What it shows |
|---|---|---|
| `/finance/gst?tab=returns` | `finance:gst:view` | The month's GSTR-1 and GSTR-3B, each with its status, due date and one button. Below, the other months, one line each |
| `…&return=GSTR1` or `GSTR3B`, `&step=records`, `fix`, `numbers`, `approve` or `proof` | view; sending, downloading, saving the proof and paying need `finance:gst:prepare`; approving and checking the proof need `finance:gst:approve` | One return in five steps. Without `step`, it opens on the step it is at. A filed one opens read-only |

- **The address holds the place** as in Part 4, plus `return` and `step`. `open=<row>` opens the records behind a number. Changing the month or the GST number closes the return.
- **Who can do what** comes from the server: every return has `you` (`mayApprove`, `mayCheckProof`), so the person who prepared it never sees Approve. `paid` says that nothing is left to pay.
- **What to do next** is worked out in one place, `features/gst/return-state.tsx` (`nextOf`, `actionOf`). The cards, the steps and the Overview all use it.
- **Honest words:** after a download the return says "File downloaded. Not filed yet." and stays on that step, with what to do on the portal. The green tick is only for Filed and Month Done.
- **Month Done** needs both returns filed, the tax recorded, and the same GST in the books as on the bills.
- **Checking a proof:** the second person types the ARN from the proof. The recorded number is not on their screen.
- **Numbers changed after approval:** a banner with See What Changed and Send Again For Approval, or "I Already Filed It". Once the tax is paid, the approved numbers stay the ones to download and file, and the change goes into the next return.
- **Overview:** when nothing is left to fix, the next step is the return. Someone who only approves is sent to their return first. A finished month says it is done, also when something accepted with a reason is still listed.
- **Reminders** (`returnReminders` in `returns.service.ts`) are lines in the Finance to-do list: from 5 days before the due date, when late, when a proof waits for this person, and when a filed return's tax isn't recorded. Otherwise there are none.
- **First month of returns here** (`returnsFrom`) is on the Edit form of a GST number that files monthly.
- **Records** say which return each one went into. The month close warning opens the Returns tab at that month.
- **`StepBar`** (`components/sv/step-bar.tsx`) is the numbered step row. Monthly Payroll uses it too.
- **Browser tests:** `e2e/gst.spec.ts` has the whole story with two people (the approver on a phone), and a new school that sells only education and never sees a return.
