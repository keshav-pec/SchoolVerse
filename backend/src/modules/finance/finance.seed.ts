import { randomUUID } from 'node:crypto';
import type { AccountDTO, FeeHeadDTO, FeePlanDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { ClassMaster } from '../academic/reference.model';
import { todayFor } from '../staff/status';
import { ClassOffering } from '../academic/offering.model';
import { AcademicSession } from '../academic/session.model';
import { StudentAdmission, StudentEnrollment, StudentGuardianLink } from '../students/student.models';
import { createBankAccount } from './core/bank.service';
import { listAccounts } from './core/chart.service';
import { addMonths, financeCtx } from './core/context';
import { setAccess, createFinancialYear } from './core/setup.service';
import { useStandardSetup } from './core/standard-setup.service';
import { AccessGrant, AccountingPeriod, ApprovalPolicy, ApprovalRequest, BankAccount, CashAccount, ChartAccount, FinanceAudit, FinanceCounter, FinancialYear, JournalEntry, JournalLine, LegalEntity, TaxCode } from './core/models';
import { Gst2bDocument, Gst2bImport, GstProfile, GstPurchaseMatch, GstRateVersion, GstRegistration, GstReportedRecord, GstReturn, GstReturnLine, GstReturnVersion } from '../gst/models';
import { approveDemo, fileDemo, finishDemoMonth, recordDemo, type ReturnsSeed } from '../gst/returns.seed';
import { createRegistration, saveProfile } from '../gst/setup.service';
import { createTaxCode, listTaxCodes } from '../gst/tax-codes.service';
import './gst-sources';
import { bulkAssign } from './fees/assignment.service';
import { commitRun, createRun, validateRun } from './fees/billing.service';
import { awardMany, createPolicy, recommendConcessions } from './fees/concession.service';
import { createLateFeePolicy } from './fees/latefee.service';
import { updateOptionalFees } from './fees/optional-fees.service';
import { createFeeHead, createPlan, publishVersion } from './fees/plan.service';
import { FINANCE_OPS_MODELS, seedFinanceOpsDemo } from './finance-ops.seed';
import { BillingRun, BillingRunRow, ConcessionAward, ConcessionPolicy, FeeDocument, FeeDocumentLine, FeeHead, FeePlan, FeePlanItem, FeePlanVersion, FinancialAdjustment, LateFeePolicy, StudentFeeAssignment, StudentLedgerEntry } from './fees/models';

/** Every finance collection, so the demo reset can clear a tenant. Immutable ones go through the raw collection (the model refuses deletes). */
const FINANCE_MODELS = [
  LegalEntity, AccessGrant, FinancialYear, AccountingPeriod, ChartAccount, BankAccount, CashAccount, JournalEntry, JournalLine, ApprovalPolicy, ApprovalRequest, FinanceAudit, FinanceCounter, TaxCode,
  FeeHead, FeePlan, FeePlanVersion, FeePlanItem, StudentFeeAssignment, ConcessionPolicy, ConcessionAward, LateFeePolicy, BillingRun, BillingRunRow, FeeDocument, FeeDocumentLine, StudentLedgerEntry, FinancialAdjustment, GstProfile, GstRegistration, GstRateVersion, Gst2bImport, Gst2bDocument, GstPurchaseMatch, GstReturn, GstReturnVersion, GstReturnLine, GstReportedRecord,
];
export async function wipeFinanceTenant(tenantId: string) {
  await Promise.all([...FINANCE_MODELS, ...FINANCE_OPS_MODELS].map((m) => m.collection.deleteMany({ tenantId })));
}

/**
 * Demo finance for Greenfield: the standard setup, the GST setup, FY 2026-27, a State Bank account (••••1234), the fee types and the
 * Class VIII plan (Tuition ₹4,000 a month, Annual ₹8,000 a year, Computer ₹1,500 a quarter, Exam ₹2,000 a term), a sibling concession,
 * a late-fee rule, an Accountant and an Approver. The school is registered for GST, and the uniform is the one fee with GST (5%). Deliberate exceptions for the demo: students in other classes have no plan, one
 * student matches two plans, and one student's plan uses a fee head that has no tax code. Tax values are EXAMPLES.
 *
 * `clean` (what `npm run seed` uses) has no deliberate exceptions: every class at both campuses has a plan, the last two finished months
 * are billed for everyone and almost all of it is paid, checked and matched, payroll for those months is paid, and the finished months
 * are closed. This month is left unbilled and its payroll not run, so the demo can do both live. The default keeps the exceptions for the tests and the e2e.
 */
export async function seedFinanceDemo(ctx: ServiceContext, input: { mohaliId: string; chandigarhId?: string; userIdsByEmail: Record<string, string> }, opts: { clean?: boolean } = {}) {
  await useStandardSetup(ctx);
  // A made-up GST number (its last character is right, so the check accepts it). It covers both campuses.
  await createRegistration(ctx, { gstin: '03AAAAA0000A1ZC', startDate: '2026-04-01', locationIds: [], filing: 'MONTHLY' });
  await saveProfile(ctx, { registered: 'YES', sells: 'ALSO_TAXABLE', recognised: 'YES', note: 'Demo answers. Confirm with your accountant.' });
  await createFinancialYear(ctx, { code: '2026-27' });
  // Clean: one State Bank account serves both campuses, so Chandigarh's fees and salaries go through it too.
  const bankCampuses = opts.clean && input.chandigarhId ? [input.mohaliId, input.chandigarhId] : [input.mohaliId];
  await createBankAccount(ctx, { label: 'Fees account (State Bank)', bankName: 'State Bank of India', holderName: 'Greenfield Public School Trust', accountNumber: '300012341234', ifsc: 'SBIN0001234', purpose: 'FEES', locationIds: bankCampuses });

  const f = await financeCtx(ctx);
  const accounts = Object.fromEntries((await listAccounts(ctx)).map((a: AccountDTO) => [a.code, a.accountId]));
  // Each thing sold has its own code, so its HSN (goods) or SAC (services) code goes on the bill. The values are examples.
  const uniformCode = await createTaxCode(ctx, { code: 'UNIFORM_5', name: 'Uniforms – GST 5%', category: 'TAXABLE', rateBps: 500, hsnSac: '6203', unit: 'Sets', reason: 'Clothes that cost up to ₹2,500 each' });
  const tax = Object.fromEntries((await listTaxCodes(ctx)).map((c) => [c.code, c.taxCodeId]));
  const head = (body: Parameters<typeof createFeeHead>[1]) => createFeeHead(ctx, body);
  const base = { isRecurring: false, isOptional: false, isRefundableDeposit: false, priceMode: 'EXCLUSIVE' as const, category: 'OTHER' as const };
  const heads: Record<string, FeeHeadDTO> = {
    tuition: await head({ ...base, code: 'TUITION', name: 'Tuition Fee', category: 'TUITION', incomeAccountId: accounts['4100']!, taxCodeId: tax.EXEMPT_EDU!, isRecurring: true }),
    annual: await head({ ...base, code: 'ANNUAL', name: 'Annual Charges', category: 'ANNUAL', incomeAccountId: accounts['4300']!, taxCodeId: tax.EXEMPT_EDU! }),
    computer: await head({ ...base, code: 'COMPUTER', name: 'Computer Fee', incomeAccountId: accounts['4600']!, taxCodeId: tax.EXEMPT_EDU!, isRecurring: true }),
    exam: await head({ ...base, code: 'EXAM', name: 'Examination Fee', category: 'EXAM', incomeAccountId: accounts['4500']!, taxCodeId: tax.EXEMPT_EDU!, isRecurring: true }),
    transport: await head({ ...base, code: 'TRANSPORT', name: 'Transport Fee', category: 'TRANSPORT', incomeAccountId: accounts['4400']!, taxCodeId: tax.EXEMPT_EDU!, isRecurring: true, isOptional: true }),
    deposit: await head({ ...base, code: 'DEPOSIT', name: 'Security Deposit', category: 'DEPOSIT', incomeAccountId: accounts['2200']!, taxCodeId: null, isRefundableDeposit: true }),
    uniform: await head({ ...base, code: 'UNIFORM', name: 'Uniform', incomeAccountId: accounts['4600']!, taxCodeId: uniformCode.taxCodeId, isOptional: true }),
    lateFee: await head({ ...base, code: 'LATEFEE', name: 'Late Fee', category: 'LATE_FEE', incomeAccountId: accounts['4700']!, taxCodeId: tax.EXEMPT_EDU! }),
    sports: await head({ ...base, code: 'SPORTS', name: 'Sports Fee', incomeAccountId: accounts['4600']!, taxCodeId: tax.EXEMPT_EDU! }),
  };

  // Clean: something with GST that is billed every month, so the recent bills have exempt and taxable lines together (an example, like every tax value here).
  if (opts.clean) {
    const clubCode = await createTaxCode(ctx, { code: 'COACHING_18', name: 'After-school coaching – GST 18%', category: 'TAXABLE', rateBps: 1800, hsnSac: '999293', reason: 'Extra coaching that is not part of the school curriculum' });
    heads.club = await head({ ...base, code: 'ROBOTICS', name: 'Robotics Club', category: 'ACTIVITY', incomeAccountId: accounts['4600']!, taxCodeId: clubCode.taxCodeId, isRecurring: true, isOptional: true });
  }

  const session = await AcademicSession.findOne({ tenantId: ctx.tenantId, code: '2026-27' }).lean<{ _id: string }>();
  const class8 = await ClassMaster.findOne({ canonicalCode: 'G08' }).lean<{ _id: string }>();
  if (!session || !class8) return { students: 0 };
  const item = (h: FeeHeadDTO, rupees: number, frequency: 'ONE_TIME' | 'MONTHLY' | 'QUARTERLY' | 'TERM' | 'YEARLY', extra: Record<string, unknown> = {}) => ({ feeHeadId: h.feeHeadId, amountPaise: rupees * 100, frequency, dueDay: 10, graceDays: 0, prorationMethod: 'FULL_PERIOD' as const, isOptional: false, ...extra });
  const plan: FeePlanDTO = await createPlan(ctx, {
    name: 'Class VIII 2026-27', sessionId: session._id, appliesTo: { locationIds: [input.mohaliId], classIds: [class8._id], studentType: 'ALL', studentId: null }, autoAssign: true,
    items: [
      item(heads.tuition!, 4000, 'MONTHLY', { prorationMethod: 'CALENDAR_DAYS' }), item(heads.annual!, 8000, 'YEARLY'), item(heads.computer!, 1500, 'QUARTERLY'), item(heads.exam!, 2000, 'TERM'),
      item(heads.deposit!, 5000, 'ONE_TIME'), item(heads.transport!, 1200, 'MONTHLY', { isOptional: true }), item(heads.uniform!, 1500, 'ONE_TIME', { isOptional: true }),
      ...(heads.club ? [item(heads.club, 800, 'MONTHLY', { isOptional: true })] : []),
    ],
  });
  await publishVersion(ctx, plan.latestVersion!.versionId);
  await bulkAssign(ctx, { sessionId: session._id, locationId: input.mohaliId });

  // ── the deliberate exceptions, written straight to the collections the way a half-finished setup would leave them
  const classIds = (await ClassOffering.find({ tenantId: ctx.tenantId, sessionId: session._id, locationId: input.mohaliId, classId: class8._id }).select('_id').lean<{ _id: string }[]>()).map((c) => c._id);
  const open = await StudentEnrollment.find({ tenantId: ctx.tenantId, academicSessionId: session._id, classOfferingId: { $in: classIds }, state: 'OPEN' }).sort({ _id: 1 }).lean<{ studentId: string }[]>();
  // The demo parent's children (Riya and Arjun Kaur) are never one of the deliberate exceptions: the parent portal and the e2e use them.
  const riya = (await StudentAdmission.findOne({ tenantId: ctx.tenantId, admissionNumber: 'GPS/2021/00041' }).lean<{ studentId: string }>())?.studentId;
  const riyaGuardians = (await StudentGuardianLink.find({ tenantId: ctx.tenantId, cancelledAt: null, studentId: riya ?? '' }).lean<{ guardianPersonId: string }[]>()).map((l) => l.guardianPersonId);
  const family = new Set((await StudentGuardianLink.find({ tenantId: ctx.tenantId, cancelledAt: null, guardianPersonId: { $in: riyaGuardians } }).lean<{ studentId: string }[]>()).map((l) => l.studentId));
  const pool = open.filter((o) => !family.has(o.studentId));
  const clashing = opts.clean ? undefined : pool[2];
  const noTax = opts.clean ? undefined : pool[3];
  const noPlan = opts.clean ? undefined : pool[4];
  const ids = { schoolId: f.schoolId, legalEntityId: f.legalEntityId, tenantId: ctx.tenantId };
  const forcePlan = async (name: string, studentId: string, feeHeadId: string) => {
    const planId = randomUUID();
    const versionId = randomUUID();
    await FeePlan.create([{ _id: planId, ...ids, name, sessionId: session._id, appliesTo: { locationIds: [], classIds: [], studentType: 'ALL', studentId }, autoAssign: false }]);
    await FeePlanVersion.create([{ _id: versionId, ...ids, planId, versionNo: 1, effectiveFrom: '2026-04-01', state: 'PUBLISHED', publishedAt: new Date() }]);
    await FeePlanItem.create([{ ...ids, planId, versionId, feeHeadId, amountPaise: 100000, frequency: 'MONTHLY', dueDay: 10, graceDays: 0, prorationMethod: 'FULL_PERIOD', isOptional: false, sortOrder: 0 }]);
    return versionId;
  };
  if (clashing) {
    await StudentFeeAssignment.deleteOne({ tenantId: ctx.tenantId, studentId: clashing.studentId });
    await forcePlan('Scholar plan A', clashing.studentId, heads.tuition!.feeHeadId);
    await forcePlan('Scholar plan B', clashing.studentId, heads.tuition!.feeHeadId);
  }
  if (noPlan) await StudentFeeAssignment.deleteOne({ tenantId: ctx.tenantId, studentId: noPlan.studentId });
  if (noTax) {
    await StudentFeeAssignment.updateOne({ tenantId: ctx.tenantId, studentId: noTax.studentId }, { $set: { planVersionId: await forcePlan('Sports scholar', noTax.studentId, heads.sports!.feeHeadId) } });
    await FeeHead.updateOne({ _id: heads.sports!.feeHeadId, tenantId: ctx.tenantId }, { $set: { taxCodeId: null } });
  }

  if (opts.clean) await plansForEveryClass(ctx, { sessionId: session._id, mohaliId: input.mohaliId, chandigarhId: input.chandigarhId, item, heads });

  // ── concessions and late fees
  const sibling = await createPolicy(ctx, { name: 'Sibling concession', type: 'SIBLING', valueType: 'PERCENT', value: 1000, feeHeadIds: [heads.tuition!.feeHeadId], stackMode: 'HIGHEST_WINS', capPercentBps: 5000, needsEvidence: false, needsApproval: false });
  await createPolicy(ctx, { name: 'Staff child concession', type: 'STAFF_CHILD', valueType: 'PERCENT', value: 5000, feeHeadIds: [heads.tuition!.feeHeadId], stackMode: 'HIGHEST_WINS', needsEvidence: false, needsApproval: true });
  await createLateFeePolicy(ctx, { name: 'Late fee for the whole school', feeHeadId: heads.lateFee!.feeHeadId, locationIds: [], classIds: [], kind: 'FIXED', period: 'ONCE', value: 10000, graceDays: 5 });
  const found = await recommendConcessions(ctx, { sessionId: session._id });
  await awardMany(ctx, found.filter((s) => s.policyId === sibling.policyId).map((s) => ({ studentId: s.studentId, policyId: s.policyId })));

  // ── Riya Kaur (Class VI, Arjun's sister) has a plan of her own, so the family has two children with bills
  const class6 = await ClassMaster.findOne({ canonicalCode: 'G06' }).lean<{ _id: string }>();
  // (In the clean demo she is already on the Nursery to Class VII plan, with the rest of Class VI.)
  if (riya && class6) {
    if (!opts.clean) {
      const own = await createPlan(ctx, { name: 'Riya Kaur 2026-27', sessionId: session._id, appliesTo: { locationIds: [input.mohaliId], classIds: [], studentType: 'ALL', studentId: riya }, autoAssign: true, items: [item(heads.tuition!, 3000, 'MONTHLY')] });
      await publishVersion(ctx, own.latestVersion!.versionId);
      await bulkAssign(ctx, { sessionId: session._id, locationId: input.mohaliId, items: [{ studentId: riya, planVersionId: own.latestVersion!.versionId }] });
    }
    if (!opts.clean) {
      const run6 = await createRun(ctx, { sessionId: session._id, locationId: input.mohaliId, classIds: [class6._id], periodKey: '2026-10', issueDate: '2026-10-05' });
      const checked6 = await validateRun(ctx, run6.runId);
      await commitRun(ctx, run6.runId, { confirmedReadyCount: checked6.run.counts.ready, confirmedTotalPaise: checked6.run.totalPaise }, 'seed-2026-10-class6');
    }
  }

  // Clean: Arjun (the demo parent's son) and two classmates are in the Robotics Club.
  if (heads.club) {
    const members = [...open.filter((o) => family.has(o.studentId)), ...pool.slice(0, 2)];
    const joined = await updateOptionalFees(ctx, { sessionId: session._id, locationId: input.mohaliId, feeHeadId: heads.club.feeHeadId, changes: members.map((o) => ({ studentId: o.studentId, chosen: true })) });
    if (joined.skipped.length) throw new Error(`Seed: ${joined.skipped[0]!.message}`);
  }

  // Clean: the last two finished months are billed for every class at both campuses (this month is left for the demo to bill).
  if (opts.clean) {
    const thisMonth = (await todayFor(ctx)).slice(0, 7);
    for (const periodKey of [addMonths(thisMonth, -2), addMonths(thisMonth, -1)].filter((m) => m >= '2026-04')) {
      for (const locationId of [input.mohaliId, ...(input.chandigarhId ? [input.chandigarhId] : [])]) {
        const run = await createRun(ctx, { sessionId: session._id, locationId, classIds: [], periodKey, issueDate: `${periodKey}-05` });
        const checkedRun = await validateRun(ctx, run.runId);
        if (checkedRun.run.counts.ready > 0) await commitRun(ctx, run.runId, { confirmedReadyCount: checkedRun.run.counts.ready, confirmedTotalPaise: checkedRun.run.totalPaise }, `seed-${periodKey}-${locationId}`);
      }
    }
  }

  // ── Default (tests and e2e): October is billed (so some bills are overdue); November is checked but not issued, so the exceptions show
  if (!opts.clean) {
  await seedReturnsInProgress(ctx, input.userIdsByEmail);
  const october = await createRun(ctx, { sessionId: session._id, locationId: input.mohaliId, classIds: [class8._id], periodKey: '2026-10', issueDate: '2026-10-05' });
  const checked = await validateRun(ctx, october.runId);
  await commitRun(ctx, october.runId, { confirmedReadyCount: checked.run.counts.ready, confirmedTotalPaise: checked.run.totalPaise }, 'seed-2026-10');
  const november = await createRun(ctx, { sessionId: session._id, locationId: input.mohaliId, classIds: [class8._id], periodKey: '2026-11', issueDate: '2026-11-05' });
  await validateRun(ctx, november.runId);
  }

  // ── an Accountant and an Approver (Staff logins with job bundles, not new roles)
  await setAccess(ctx, input.userIdsByEmail['accounts@greenfield.demo']!, { bundles: ['ACCOUNTANT', 'FEE_MANAGER', 'COLLECTOR', 'PAYROLL_OFFICER'] });
  await setAccess(ctx, input.userIdsByEmail['approver@greenfield.demo']!, { bundles: ['APPROVER'] });

  // ── Part 4: payroll, money waiting for a check, a bank statement and expenses (two Class 8 students who are not the demo parent's child)
  const exceptions = new Set([clashing?.studentId, noTax?.studentId, noPlan?.studentId]);
  const others = open.map((o) => o.studentId).filter((id) => !family.has(id) && !exceptions.has(id)).slice(0, 2);
  const bank = (await BankAccount.findOne({ tenantId: ctx.tenantId }).lean<{ _id: string }>())!;
  const billFor = async (studentId: string) => (await FeeDocument.findOne({ tenantId: ctx.tenantId, studentId, kind: 'BILL', balancePaise: { $gt: 0 } }).sort({ dueDate: 1 }).lean<{ _id: string }>())?._id ?? null;
  await seedFinanceOpsDemo(ctx, { mohaliId: input.mohaliId, chandigarhId: input.chandigarhId, bankAccountId: bank._id, userIdsByEmail: input.userIdsByEmail, studentIds: others, family: [...family], billFor }, opts);
  return { students: open.length };
}

/**
 * Default seed: April to August are filed, September's GSTR-3B waits for somebody to check its proof, and October's GSTR-1 is approved just
 * before Class VIII is billed for October, so its numbers have changed since. The months are fixed, like the bills around them.
 */
async function seedReturnsInProgress(ctx: ServiceContext, users: Record<string, string>) {
  if ((await todayFor(ctx)) <= '2026-10-31') return;
  const bank = (await BankAccount.findOne({ tenantId: ctx.tenantId }).lean<{ _id: string }>())!;
  const s: ReturnsSeed = { office: { ...ctx, userId: users['accounts@greenfield.demo']! }, checker: { ...ctx, userId: users['approver@greenfield.demo']! }, bankAccountId: bank._id };
  for (const month of ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08']) await finishDemoMonth(s, month);
  await fileDemo(s, 'GSTR1', '2026-09');
  await recordDemo(s, 'GSTR3B', '2026-09');
  await approveDemo(s, 'GSTR1', '2026-10');
}

/**
 * Clean demo only: a published plan for every other class, so no enrolled student is left without one. Mohali has a junior plan
 * (Nursery to VII) and a senior plan (IX to XII) next to the Class VIII plan; Chandigarh has one plan for all its classes.
 */
async function plansForEveryClass(
  ctx: ServiceContext,
  input: { sessionId: string; mohaliId: string; chandigarhId?: string | undefined; heads: Record<string, FeeHeadDTO>; item: (h: FeeHeadDTO, rupees: number, frequency: 'ONE_TIME' | 'MONTHLY' | 'QUARTERLY' | 'TERM' | 'YEARLY', extra?: Record<string, unknown>) => Record<string, unknown> },
) {
  const { heads, item } = input;
  const classIdsOf = async (codes: string[]) => (await ClassMaster.find({ canonicalCode: { $in: codes } }).select('_id').lean<{ _id: string }[]>()).map((c) => c._id);
  const junior = await classIdsOf(['NURSERY', 'KG', 'G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07']);
  const senior = await classIdsOf(['G09', 'G10', 'G11', 'G12']);
  const plans: { name: string; locationId: string; classIds: string[]; items: Record<string, unknown>[] }[] = [
    { name: 'Nursery to Class VII 2026-27', locationId: input.mohaliId, classIds: junior, items: [item(heads.tuition!, 3000, 'MONTHLY', { prorationMethod: 'CALENDAR_DAYS' }), item(heads.annual!, 6000, 'YEARLY'), item(heads.exam!, 1500, 'TERM')] },
    { name: 'Classes IX to XII 2026-27', locationId: input.mohaliId, classIds: senior, items: [item(heads.tuition!, 4500, 'MONTHLY', { prorationMethod: 'CALENDAR_DAYS' }), item(heads.annual!, 9000, 'YEARLY'), item(heads.computer!, 1500, 'QUARTERLY'), item(heads.exam!, 2500, 'TERM')] },
    ...(input.chandigarhId
      ? [{ name: 'Chandigarh 2026-27', locationId: input.chandigarhId, classIds: [], items: [item(heads.tuition!, 3500, 'MONTHLY', { prorationMethod: 'CALENDAR_DAYS' }), item(heads.annual!, 7000, 'YEARLY'), item(heads.exam!, 1500, 'TERM')] }]
      : []),
  ];
  for (const p of plans) {
    const created = await createPlan(ctx, { name: p.name, sessionId: input.sessionId, appliesTo: { locationIds: [p.locationId], classIds: p.classIds, studentType: 'ALL', studentId: null }, autoAssign: true, items: p.items } as Parameters<typeof createPlan>[1]);
    await publishVersion(ctx, created.latestVersion!.versionId);
  }
  for (const locationId of [input.mohaliId, ...(input.chandigarhId ? [input.chandigarhId] : [])]) await bulkAssign(ctx, { sessionId: input.sessionId, locationId });
}
