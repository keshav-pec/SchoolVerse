import { bundlePermissions, permissionsFor, type FinanceBundle } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { todayFor } from '../staff/status';
import { Employee, type EmployeeDoc } from '../staff/employee.model';
import { updateRestricted } from '../staff/restricted.service';
import * as accountingModels from './accounting/models';
import { createExpense, createVendor, createVendorBill, listCategories } from './accounting/expense.service';
import * as bankingModels from './banking/models';
import { autoMatch } from './banking/reconcile.service';
import { importStatement } from './banking/statement.service';
import { TEMPLATE_HEADER } from '../gst/file-2b';
import { importFile } from '../gst/purchases.service';
import { finishDemoMonth, readyForApproval } from '../gst/returns.seed';
import * as collectionModels from './collections/models';
import { createClaim, createCollection, verifyClaim, verifyCollection } from './collections/collection.service';
import { closePeriod } from './accounting/close.service';
import { approveVendorBill } from './accounting/expense.service';
import { confirmMatch, listMatches } from './banking/reconcile.service';
import { addMonths, monthRange } from './core/context';
import { FeeDocument } from './fees/models';
import { buildBatch, recordPayments, verifyPayments } from './payroll/pay.service';
import { approveRun, calculateRun, createRun as createPayrollRun, finalizeRun, getRun as getPayrollRun, publishPayslips } from './payroll/run.service';
import { Compensation } from './payroll/models';
import { decide } from './core/approvals.service';
import { createCashAccount } from './core/bank.service';
import { AccountingPeriod } from './core/models';
import * as payrollModels from './payroll/models';
import { StatutoryRule } from './payroll/models';
import { approveRule, approveStructureVersion, assignCompensation, createStructure, listComponents, putInput } from './payroll/setup.service';

/** Every Part 3 collection, so the demo reset clears them too (immutable ones through the raw collection). */
export const FINANCE_OPS_MODELS = [collectionModels, bankingModels, payrollModels, accountingModels].flatMap((mod) =>
  Object.values(mod).filter((m): m is { collection: { deleteMany: (q: object) => Promise<unknown> } } & object => typeof m === 'function' && 'collection' in m && 'modelName' in m),
);

const staffCtx = (ctx: ServiceContext, userId: string, bundles: FinanceBundle[]): ServiceContext => ({ ...ctx, userId, role: 'STAFF', permissions: [...new Set([...permissionsFor('STAFF'), ...bundlePermissions(bundles)])] });
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/**
 * Module 7, Part 4 demo data at Mohali, so every new screen opens with something real in it:
 * - a cash box; approver@ linked to the Principal (so the Approver reaches the Mohali payroll) and accounts@ also the Payroll Officer;
 * - salaries for the seven Mohali staff (Basic + 40% HRA, approved), this month's days for all but Rohan Gill, and Kavita Rao has no
 *   bank account: the payroll run opens with exactly two people who need action. The PF, ESI and PT rules stay demo values;
 * - money waiting: a payment reported at the office (staff claim) and a UPI payment entered at the counter, both not verified yet;
 * - a State Bank statement with five lines: the two payments, an SMS charge, interest, and an unknown credit nobody can explain;
 * - a vendor, a posted electricity expense and a supplies purchase whose GST waits for a "claim or not" decision;
 * - last month's purchases next to an uploaded government file, with one of each result (see `seedLastMonthPurchases`).
 *
 * `clean` (what `npm run seed` uses) finishes all of that instead: everyone has a salary and this month's days, the PF/ESI/PT rules
 * are approved, both payments are verified and matched to the bank statement, the GST is claimed, and every finished month is closed.
 */
export async function seedFinanceOpsDemo(
  ctx: ServiceContext,
  input: { mohaliId: string; chandigarhId?: string | undefined; bankAccountId: string; userIdsByEmail: Record<string, string>; studentIds: string[]; family?: string[]; billFor: (studentId: string) => Promise<string | null> },
  opts: { clean?: boolean } = {},
) {
  const today = await todayFor(ctx);
  const month = today.slice(0, 7);
  await createCashAccount(ctx, { label: 'Front office cash', locationIds: [input.mohaliId] });

  // ── people: the Principal is the Approver's employee record; the Principal gets made-up bank details like the others
  const byCode = async (code: string) => (await Employee.findOne({ tenantId: ctx.tenantId, employeeCode: code }).lean<EmployeeDoc>())!;
  const principal = await byCode('ADM-001');
  await User.updateOne({ _id: input.userIdsByEmail['approver@greenfield.demo'], tenantId: ctx.tenantId }, { $set: { personId: principal.personId } });
  await updateRestricted(ctx, principal._id, { bank: { accountHolderName: 'Principal Greenfield', accountNumber: '000000005699', ifsc: 'TEST0000001', bankName: 'Demo Bank' } });
  const approver = staffCtx(ctx, input.userIdsByEmail['approver@greenfield.demo']!, ['APPROVER']);
  const accounts = staffCtx(ctx, input.userIdsByEmail['accounts@greenfield.demo']!, ['ACCOUNTANT', 'FEE_MANAGER', 'COLLECTOR', 'PAYROLL_OFFICER']);

  // ── payroll: one approved structure, salaries for Mohali, this month's days for everyone but Rohan Gill (STF-001)
  const components = await listComponents(ctx);
  const basic = components.find((c) => c.code === 'BASIC')!;
  const hra = components.find((c) => c.code === 'HRA')!;
  const structure = await createStructure(ctx, { name: 'Teaching and office staff', effectiveFrom: '2026-04-01', items: [{ componentId: basic.componentId }, { componentId: hra.componentId, rateBps: 4000 }] });
  await approveStructureVersion(approver, structure.latestVersion!.versionId);
  const salaries: [string, number][] = [['ADM-001', 90_000], ['FAC-001', 52_000], ['FAC-002', 42_000], ['FAC-004', 50_000], ['STF-001', 24_000], ['STF-002', 22_000], ['STF-003', 35_000]];
  // Clean: the Chandigarh staff are paid too, so nobody is left without a salary.
  if (opts.clean) salaries.push(['FAC-003', 40_000], ['STF-004', 20_000], ['STF-005', 26_000]);
  for (const [code, rupees] of salaries) {
    const e = await byCode(code);
    await assignCompensation(ctx, { employeeId: e._id, structureVersionId: structure.latestVersion!.versionId, mode: 'MONTHLY', basicPaise: rupees * 100, overrides: [], effectiveFrom: '2026-04-01' });
    if (code !== 'STF-001' || opts.clean) await putInput(ctx, { employeeId: e._id, month, workingDays: null, paidLeaveDays: code === 'FAC-001' ? 1 : 0, lopDays: 0, unitsWorked: null, extras: [] });
  }

  // Clean: the demo values are approved, so payroll can run.
  if (opts.clean) for (const rule of await StatutoryRule.find({ tenantId: ctx.tenantId, state: 'DRAFT' }).lean<{ _id: string }[]>()) await approveRule(approver, rule._id);

  // Clean: a calm, well-run school. The last two months' fees are almost all paid, checked and matched; payroll for those months is
  // paid; the bank statement matches; spending is posted; the finished months are closed. See `seedCleanHistory`.
  if (opts.clean) {
    await seedCleanHistory(ctx, { ...input, today, approver, accountsUserId: input.userIdsByEmail['accounts@greenfield.demo']!, approverUserId: input.userIdsByEmail['approver@greenfield.demo']! });
    return { employees: salaries.length };
  }

  // ── money waiting for a check: a payment reported at the office, and a UPI payment entered at the counter
  const [first, second] = input.studentIds;
  const yesterday = shift(today, -1);
  if (first) await createClaim(accounts, { students: [{ studentId: first, amountPaise: 400_000 }], method: 'UPI', amountPaise: 400_000, paidOn: yesterday, reference: 'UTR 4821 0000 1111' }, 'STAFF');
  if (second) {
    const bill = await input.billFor(second);
    await createCollection(accounts, { method: 'NEFT', amountPaise: 350_000, reference: 'NEFT 5566 7788', receivedOn: yesterday, bankAccountId: input.bankAccountId, payerName: 'Harjit Singh', allocations: [{ studentId: second, ...(bill ? { documentId: bill } : {}), amountPaise: 350_000 }] }, 'seed-neft-1');
  }

  // ── the bank statement the accountant imported this morning
  const csv = [
    'Date,Narration,Chq/Ref No,Withdrawal Amt,Deposit Amt',
    `${dmy(yesterday)},UPI CR FROM PARENT,UTR482100001111,,4000.00`,
    `${dmy(yesterday)},NEFT CR HARJIT SINGH,NEFT55667788,,3500.00`,
    `${dmy(today)},SMS ALERT CHARGES,,11.80,`,
    `${dmy(today)},INTEREST CREDIT,,,125.00`,
    `${dmy(today)},NEFT CR UNKNOWN SENDER,NEFT998877,,2500.00`,
  ].join('\r\n');
  await importStatement(accounts, input.bankAccountId, { buffer: Buffer.from(csv), originalname: 'state-bank-statement.csv' }, {});
  await autoMatch(accounts, { bankAccountId: input.bankAccountId });

  // ── spending: a vendor, an electricity bill paid from the bank, and a supplies purchase whose GST waits for a decision
  const categories = await listCategories(ctx);
  const cat = (code: string) => categories.find((c) => c.code === code)!.categoryId;
  const vendor = await createVendor(ctx, { name: 'Sharma Electricals', gstin: '03ABCDE1234F1ZA', stateCode: '03', contactName: 'Rakesh Sharma', phone: '+91 98140 00000' });
  await createExpense(ctx, { categoryId: cat('UTILITIES'), taxableValuePaise: 320_000, date: shift(today, -3), description: 'Electricity bill', locationId: input.mohaliId, paymentMode: 'BANK', bankAccountId: input.bankAccountId, gstRateBps: 0 });
  await createExpense(ctx, { categoryId: cat('SUPPLIES'), taxableValuePaise: 500_000, date: shift(today, -2), description: 'Lab bulbs and wiring', vendorId: vendor.vendorId, vendorBillNumber: 'SE/2026/117', locationId: input.mohaliId, paymentMode: 'UNPAID', gstRateBps: 1800, itcStatus: 'NEEDS_REVIEW' });
  await createVendorBill(ctx, { vendorId: vendor.vendorId, vendorBillNumber: 'SE/2026/118', date: shift(today, -5), dueDate: shift(today, 25), locationId: input.mohaliId, lines: [{ description: 'Annual electrical maintenance', categoryId: cat('MAINTENANCE'), taxableValuePaise: 3_000_000, gstRateBps: 0 }] });
  await seedLastMonthPurchases(ctx, { ...ctx, userId: input.userIdsByEmail['accounts@greenfield.demo']! }, { ...input, today, vendorId: vendor.vendorId, categoryId: cat('SUPPLIES') }, opts);
  return { employees: salaries.length };
}

/**
 * Last month's purchases and the government file for them, uploaded by the accountant. Clean: two bills, both in the file with the same
 * amounts, so nothing is left to fix. Otherwise one of each result: matched, amounts differ, not in the file, not in our books, and a bill
 * whose number has two digits the other way round, which is only suggested. Returns the bank lines of what was paid.
 */
async function seedLastMonthPurchases(ctx: ServiceContext, office: ServiceContext, input: { mohaliId: string; bankAccountId: string; today: string; vendorId: string; categoryId: string }, opts: { clean?: boolean }): Promise<string[]> {
  const month = addMonths(input.today.slice(0, 7), -1);
  if (month < '2026-04') return []; // the school's GST number starts in April 2026
  const day = (n: number) => `${month}-${String(n).padStart(2, '0')}`;
  const lines: string[] = [];
  const buy = async (vendorId: string, bill: string, date: string, description: string, rupees: number, claim: boolean) => {
    const e = await createExpense(ctx, { categoryId: input.categoryId, taxableValuePaise: rupees * 100, date, description, vendorId, vendorBillNumber: bill, locationId: input.mohaliId, gstRateBps: 1800, itcStatus: claim ? 'ELIGIBLE' : 'NOT_ELIGIBLE', ...(opts.clean ? { paymentMode: 'BANK' as const, bankAccountId: input.bankAccountId } : { paymentMode: 'UNPAID' as const }) });
    const ref = `PUR${bill.replace(/[^0-9]/g, '')}`;
    if (opts.clean) lines.push(statementLine(date, `NEFT DR ${ref}`, ref, e.totalPaise, 'OUT'));
  };
  const books = await createVendor(ctx, { name: 'Punjab Book House', gstin: '03BBBBB0000B1Z3', stateCode: '03', contactName: 'Simran Gill', phone: '+91 98140 11111' });
  const row = (gstin: string, name: string, bill: string, date: string, rupees: number) => [gstin, name, bill, date, rupees, (rupees * 9) / 100, (rupees * 9) / 100, 0, 'Invoice', 'Yes'].join(',');
  const sharma = (bill: string, date: string, rupees: number) => row('03ABCDE1234F1ZA', 'Sharma Electricals', bill, date, rupees);

  await buy(input.vendorId, 'SE/2026/101', day(10), 'Lights for the uniform shop', 4000, true);
  await buy(books.vendorId, 'PBH-0456', day(14), 'Reference books for the library', 6000, false); // for exempt teaching: never claimed, even though it is in the file
  const rows = [sharma('SE/2026/101', day(10), 4000), row('03BBBBB0000B1Z3', 'Punjab Book House', 'PBH/456', day(14), 6000)];
  if (!opts.clean) {
    await buy(input.vendorId, 'SE/2026/102', day(12), 'Fans for the uniform shop', 2500, true);
    await buy(input.vendorId, 'SE/2026/103', day(18), 'Extension boards', 1500, true); // the vendor has not reported it
    await buy(input.vendorId, 'SE/2026/104', day(20), 'Switches', 1200, true);
    rows.push(sharma('SE/2026/102', day(12), 2000), sharma('SE/2026/140', day(20), 1200), row('03BBBBB0000B1Z3', 'Punjab Book House', 'PBH/470', day(22), 900));
  }
  const csv = [['School GSTIN', '03AAAAA0000A1ZC'], ['Month', month], TEMPLATE_HEADER].map((r) => r.join(',')).concat(rows).join('\r\n');
  await importFile(office, { buffer: Buffer.from(csv), originalname: `gstr-2b-${month}.csv` }, { month, replace: false });
  return lines;
}

/** A statement line in the bank's CSV layout: `Date,Narration,Chq/Ref No,Withdrawal Amt,Deposit Amt`. */
const statementLine = (date: string, narration: string, ref: string, paise: number, side: 'IN' | 'OUT') =>
  `${dmy(date)},${narration},${ref},${side === 'OUT' ? (paise / 100).toFixed(2) : ''},${side === 'IN' ? (paise / 100).toFixed(2) : ''}`;

/**
 * Clean demo only. What a school two months into using SchoolVerse looks like:
 * - fees: every bill of the last two finished months is paid by UPI or bank transfer a few days before it was due, checked and on the
 *   statement, except three families who still owe last month (a small "Overdue", and something for the late fee and reminders to show)
 *   and two who paid last month late, this week: one reported at the office yesterday and one bank transfer today;
 * - last month's payroll at both campuses: worked out, approved by approver@, paid on the month's last day and verified;
 * - spending: the electricity bill and the lab supplies (GST claimed) paid from the bank, and a vendor bill approved and not due yet;
 * - last month's two purchases, both in the uploaded government file (see `seedLastMonthPurchases`);
 * - GST returns: every earlier month filed and paid, and last month's two prepared and waiting for approver@;
 * - one bank statement with all of it, every line matched; then every finished month is closed by approver@.
 * This month is not billed and its payroll is not run: the demo does both.
 */
async function seedCleanHistory(
  ctx: ServiceContext,
  input: { mohaliId: string; chandigarhId?: string | undefined; bankAccountId: string; studentIds: string[]; family?: string[]; today: string; approver: ServiceContext; accountsUserId: string; approverUserId: string },
) {
  const { today, bankAccountId } = input;
  const thisMonth = today.slice(0, 7);
  const months = [addMonths(thisMonth, -2), addMonths(thisMonth, -1)].filter((m) => m >= '2026-04');
  const lastMonth = months.at(-1);
  // The office records payments as accounts@; a different person (approver@) approves and verifies. Both act school-wide here.
  const office: ServiceContext = { ...ctx, userId: input.accountsUserId };
  const checker: ServiceContext = { ...ctx, userId: input.approverUserId };
  const lines: string[] = [];
  const seenNote = 'Seen in the State Bank statement.';

  // ── fees: pay the bills, oldest month first
  const bills = await FeeDocument.find({ tenantId: ctx.tenantId, kind: 'BILL', periodKey: { $in: months }, balancePaise: { $gt: 0 } }).sort({ periodKey: 1, number: 1 }).lean<{ _id: string; studentId: string; periodKey: string; balancePaise: number; locationId: string }[]>();
  const family = new Set(input.family ?? []);
  const latePayers = new Set(input.studentIds.slice(0, 2));
  // three Mohali families who have not paid last month yet (never the demo parent's children)
  const lastMonthAtMohali = bills.filter((b) => b.periodKey === lastMonth && b.locationId === input.mohaliId && !family.has(b.studentId) && !latePayers.has(b.studentId));
  const stillOwing = new Set([5, 14, 23].map((i) => lastMonthAtMohali[i % Math.max(lastMonthAtMohali.length, 1)]?.studentId).filter((x): x is string => !!x));
  let n = 0;
  for (const b of bills) {
    if (b.periodKey === lastMonth && (stillOwing.has(b.studentId) || latePayers.has(b.studentId))) continue;
    n += 1;
    const paidOn = `${b.periodKey}-${String(3 + (n % 6)).padStart(2, '0')}`;
    const upi = n % 3 !== 0;
    const ref = `${upi ? 'UTR' : 'NEFT'}${String(7_100_000 + n)}`;
    const res = await createCollection(office, { method: upi ? 'UPI' : 'NEFT', amountPaise: b.balancePaise, reference: ref, receivedOn: paidOn, bankAccountId, allocations: [{ studentId: b.studentId, documentId: b._id, amountPaise: b.balancePaise }] }, `seed-fee-${b._id}`);
    await verifyCollection(ctx, res.collection.collectionId, { amountSeenPaise: b.balancePaise, evidence: { seenOn: paidOn, note: seenNote }, bankAccountId });
    lines.push(statementLine(paidOn, `${upi ? 'UPI' : 'NEFT'} CR ${ref}`, ref, b.balancePaise, 'IN'));
  }

  // ── the two late payers settle last month this week: one reported at the office yesterday, one bank transfer today
  const yesterday = shift(today, -1);
  const [first, second] = input.studentIds;
  const owed = async (studentId: string | undefined) => (studentId ? await FeeDocument.findOne({ tenantId: ctx.tenantId, kind: 'BILL', studentId, periodKey: lastMonth, balancePaise: { $gt: 0 } }).lean<{ _id: string; balancePaise: number }>() : null);
  const firstBill = await owed(first);
  if (first && firstBill) {
    const claim = await createClaim(office, { students: [{ studentId: first, amountPaise: firstBill.balancePaise }], method: 'UPI', amountPaise: firstBill.balancePaise, paidOn: yesterday, reference: 'UTR 4821 0000 1111' }, 'STAFF');
    await verifyClaim(ctx, claim.claimId, { amountSeenPaise: firstBill.balancePaise, evidence: { seenOn: yesterday, note: seenNote }, bankAccountId });
    lines.push(statementLine(yesterday, 'UPI CR FROM PARENT', 'UTR482100001111', firstBill.balancePaise, 'IN'));
  }
  const secondBill = await owed(second);
  if (second && secondBill) {
    const neft = await createCollection(office, { method: 'NEFT', amountPaise: secondBill.balancePaise, reference: 'NEFT 5566 7788', receivedOn: today, bankAccountId, payerName: 'Harjit Singh', allocations: [{ studentId: second, documentId: secondBill._id, amountPaise: secondBill.balancePaise }] }, 'seed-neft-1');
    await verifyCollection(ctx, neft.collection.collectionId, { amountSeenPaise: secondBill.balancePaise, evidence: { seenOn: today, note: seenNote }, bankAccountId });
    lines.push(statementLine(today, 'NEFT CR HARJIT SINGH', 'NEFT55667788', secondBill.balancePaise, 'IN'));
  }

  // ── last month's payroll, campus by campus: worked out, approved, paid on the month's last day, verified. One finished month is enough
  // to show the whole chain (and payslips on My Salary); this month's payroll is left for the demo.
  const employees = await Compensation.distinct('employeeId', { tenantId: ctx.tenantId });
  const campuses = [[input.mohaliId, 'MOH'], ...(input.chandigarhId ? [[input.chandigarhId, 'CHD']] : [])] as [string, string][];
  for (const month of months.slice(-1)) {
    for (const employeeId of employees) await putInput(ctx, { employeeId, month, workingDays: null, paidLeaveDays: 0, lopDays: 0, unitsWorked: null, extras: [] });
    for (const [locationId, code] of campuses) {
      const run = await createPayrollRun(office, { month, type: 'MONTHLY', locationId });
      await calculateRun(office, run.runId);
      await approveRun(checker, run.runId);
      const fresh = await getPayrollRun(office, run.runId);
      await finalizeRun(office, run.runId, { version: fresh.version, acknowledgeDemoRules: true });
      await publishPayslips(office, run.runId);
      const batch = await buildBatch(office, run.runId, { bankAccountId });
      if (batch.items.length === 0) continue;
      const paidOn = monthRange(month).end;
      const ref = `SAL${month.replace('-', '')}${code}`;
      await recordPayments(office, batch.batchId, { items: batch.items.map((i) => ({ employeeId: i.employeeId, status: 'PAID' as const, mode: 'BANK' as const, reference: ref, paidOn })) });
      await verifyPayments(checker, batch.batchId, {});
      lines.push(statementLine(paidOn, `SALARY ${ref}`, ref, batch.items.reduce((s, i) => s + i.amountPaise, 0), 'OUT'));
    }
  }

  // ── spending this month: electricity and lab supplies paid from the bank, and a vendor bill approved but not due yet
  const categories = await listCategories(ctx);
  const cat = (code: string) => categories.find((c) => c.code === code)!.categoryId;
  const vendor = await createVendor(ctx, { name: 'Sharma Electricals', gstin: '03ABCDE1234F1ZA', stateCode: '03', contactName: 'Rakesh Sharma', phone: '+91 98140 00000' });
  const electricity = await createExpense(ctx, { categoryId: cat('UTILITIES'), taxableValuePaise: 320_000, date: shift(today, -3), description: 'Electricity bill', locationId: input.mohaliId, paymentMode: 'BANK', bankAccountId, gstRateBps: 0 });
  const supplies = await createExpense(ctx, { categoryId: cat('SUPPLIES'), taxableValuePaise: 500_000, date: shift(today, -2), description: 'Lab bulbs and wiring', vendorId: vendor.vendorId, vendorBillNumber: 'SE/2026/117', locationId: input.mohaliId, paymentMode: 'BANK', bankAccountId, gstRateBps: 1800, itcStatus: 'ELIGIBLE' });
  lines.push(statementLine(electricity.date, 'PSPCL ELECTRICITY BILL', 'PSPCL', electricity.totalPaise, 'OUT'));
  lines.push(statementLine(supplies.date, 'NEFT DR SHARMA ELECTRICALS', 'SHARMA', supplies.totalPaise, 'OUT'));
  const bill = await createVendorBill(ctx, { vendorId: vendor.vendorId, vendorBillNumber: 'SE/2026/118', date: shift(today, -5), dueDate: shift(today, 25), locationId: input.mohaliId, lines: [{ description: 'Annual electrical maintenance', categoryId: cat('MAINTENANCE'), taxableValuePaise: 3_000_000, gstRateBps: 0 }] });
  if (bill.state === 'PENDING') await approveVendorBill(input.approver, bill.billId);
  lines.push(...(await seedLastMonthPurchases(ctx, office, { ...input, vendorId: vendor.vendorId, categoryId: cat('SUPPLIES') }, { clean: true })));

  // ── GST returns: every month before last month is filed and paid. Last month's two are prepared, and wait for approver@
  const returns = { office, checker, bankAccountId };
  for (let m = '2026-04'; lastMonth && m < lastMonth; m = addMonths(m, 1)) {
    const paid = await finishDemoMonth(returns, m);
    if (paid) lines.push(statementLine(paid.paidOn, `GST PAYMENT ${paid.reference}`, paid.reference, paid.paise, 'OUT'));
  }
  if (lastMonth) await readyForApproval(returns, lastMonth, today);

  // ── one statement with everything, sorted by date; matched by reference, the rest confirmed by the accountant
  const csv = ['Date,Narration,Chq/Ref No,Withdrawal Amt,Deposit Amt', ...lines.sort((a, b) => toIso(a).localeCompare(toIso(b)))].join('\r\n');
  await importStatement(office, bankAccountId, { buffer: Buffer.from(csv), originalname: 'state-bank-statement.csv' }, {});
  await autoMatch(office, { bankAccountId });
  for (const m of await listMatches(office, bankAccountId, 'SUGGESTED')) if (m.targets.length === 1) await confirmMatch(office, m.matchId, {});

  await closeFinishedMonths(ctx, input.approver, today);
}

/** `18/12/2026,…` → `2026-12-18`, to sort statement lines by date. */
const toIso = (line: string) => `${line.slice(6, 10)}-${line.slice(3, 5)}-${line.slice(0, 2)}`;

/** Clean demo only: closes every month that has ended (April to last month), each approved by the Approver. */
async function closeFinishedMonths(ctx: ServiceContext, approver: ServiceContext, today: string) {
  const warningReason = 'The GST returns for the month are filed in the next one.';
  const done = await AccountingPeriod.find({ tenantId: ctx.tenantId, state: 'OPEN', endDate: { $lt: today } }).sort({ startDate: 1 }).lean<{ _id: string }[]>();
  for (const period of done) {
    const approvalId = await closePeriod(ctx, period._id, { warningReason }).then(
      () => null,
      (err: { code?: string; details?: { approvalId?: string } }) => {
        if (err.code !== 'APPROVAL_REQUIRED' || !err.details?.approvalId) throw err;
        return err.details.approvalId;
      },
    );
    if (!approvalId) continue;
    await decide(approver, approvalId, { decision: 'APPROVE' });
    await closePeriod(ctx, period._id, { warningReason, approvalId });
  }
}
