import { randomUUID } from 'node:crypto';
import type { CreateLateFeePolicyData, LateFeePolicyDTO, LateFeePreviewDTO, UpdateLateFeePolicyData } from '@shared';
import { AppError } from '../../../core/errors';
import { addDays, daysBetween } from '../../../core/dates';
import { withTransaction } from '../../../db/transaction';
import type { ServiceContext } from '../../../platform/rbac/tenant-context';
import { ClassOffering } from '../../academic/offering.model';
import { ClassMaster } from '../../academic/reference.model';
import { masterService } from '../../master/master.service';
import { todayFor } from '../../staff/status';
import { rolesMap } from '../core/chart.service';
import { auditFinance, financeCtx, financeScope, scopeFilter, type FinanceCtx } from '../core/context';
import { TaxCode, type TaxCodeDoc } from '../core/models';
import { formatMoney, percentOf } from '../core/money';
import { studentLabels } from '../core/people';
import { issueDocument, isOverdue, priceLine } from './documents';
import { FeeDocument, FeeDocumentLine, FeeHead, LateFeePolicy, type FeeDocumentDoc, type FeeHeadDoc, type LateFeePolicyDoc } from './models';

/**
 * Late fees (FEE-07). Not a nightly job: the school presses "Check Who Gets One", reads what each overdue bill would get (with the sum
 * in words), and presses Charge. The key `latefee:<billId>:<period>` is unique, so the same late fee can never be made twice.
 * A late fee is waived with a credit note (a late-fee reversal), never by deleting it.
 *
 * A school can have several rules switched on. Each covers every campus or some, and every class or some. A bill uses the most
 * specific rule that covers it (chosen classes count more than a chosen campus), so "Class 10: ₹200" can sit beside "Whole school: ₹100".
 * Two rules at the same level that cover the same bills are refused (`LATE_FEE_RULE_OVERLAP`), so a bill never has two answers.
 */

const locs = (p: LateFeePolicyDoc) => p.locationIds ?? [];
const classes = (p: LateFeePolicyDoc) => p.classIds ?? [];

const dto = (p: LateFeePolicyDoc): LateFeePolicyDTO => ({
  policyId: p._id, name: p.name ?? 'Late fee', feeHeadId: p.feeHeadId, locationIds: locs(p), classIds: classes(p),
  kind: p.kind, period: p.period, value: p.value, graceDays: p.graceDays, capPaise: p.capPaise, status: p.status,
});

/** 0 = whole school, 1 = chosen campuses, 2 = chosen classes, 3 = both. Higher wins. */
const level = (p: Pick<LateFeePolicyDoc, 'locationIds' | 'classIds'>) => ((p.classIds ?? []).length ? 2 : 0) + ((p.locationIds ?? []).length ? 1 : 0);
const share = (a: string[], b: string[]) => a.length === 0 || b.length === 0 || a.some((x) => b.includes(x));
const covers = (p: LateFeePolicyDoc, locationId: string, classId: string | null) => (locs(p).length === 0 || locs(p).includes(locationId)) && (classes(p).length === 0 || (classId !== null && classes(p).includes(classId)));

export async function listLateFeePolicies(ctx: ServiceContext): Promise<LateFeePolicyDTO[]> {
  const f = await financeCtx(ctx);
  return (await LateFeePolicy.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId }).sort({ createdAt: 1 }).lean<LateFeePolicyDoc[]>()).map(dto);
}

type RuleShape = Pick<LateFeePolicyDoc, 'feeHeadId' | 'kind' | 'value' | 'locationIds' | 'classIds'>;

/** The fee head takes the money, the campuses and classes exist, and a percentage is at most 100%. */
async function checkRule(f: FinanceCtx, ctx: ServiceContext, rule: RuleShape) {
  const head = await FeeHead.findOne({ _id: rule.feeHeadId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<FeeHeadDoc>();
  if (!head) throw AppError.notFound('Fee head not found.');
  if (head.isRefundableDeposit) throw AppError.validation({ feeHeadId: 'A late fee cannot go to a refundable deposit head.' });
  if (rule.kind === 'PERCENT' && rule.value > 10_000) throw AppError.validation({ value: 'A percentage cannot be more than 100%.' });
  if ((rule.locationIds ?? []).length && !(await masterService.validateLocations(ctx, rule.locationIds!, 'HISTORICAL_READ')).allValid) throw AppError.validation({ locationIds: 'One of these campuses was not found.' });
  const wanted = [...new Set(rule.classIds ?? [])];
  if (wanted.length && (await ClassMaster.countDocuments({ _id: { $in: wanted } })) !== wanted.length) throw AppError.validation({ classIds: 'One of these classes was not found.' });
}

/** Refuses a switched-on rule that would give some bill a second answer at the same level. */
async function checkNoOverlap(f: FinanceCtx, rule: Pick<LateFeePolicyDoc, 'locationIds' | 'classIds'>, exceptId: string | null) {
  const active = await LateFeePolicy.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, status: 'ACTIVE', ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean<LateFeePolicyDoc[]>();
  const clash = active.find((o) => level(o) === level(rule) && share(locs(o), rule.locationIds ?? []) && share(classes(o), rule.classIds ?? []));
  if (clash) throw new AppError('LATE_FEE_RULE_OVERLAP', `“${clash.name ?? 'Late fee'}” already covers some of the same bills. Change it, or turn it off, first.`, { policyId: clash._id });
}

export async function createLateFeePolicy(ctx: ServiceContext, data: CreateLateFeePolicyData): Promise<LateFeePolicyDTO> {
  const f = await financeCtx(ctx);
  const rule = { ...data, locationIds: [...new Set(data.locationIds ?? [])], classIds: [...new Set(data.classIds ?? [])] };
  await checkRule(f, ctx, rule);
  await checkNoOverlap(f, rule, null);
  const id = randomUUID();
  await withTransaction(async (db) => {
    await LateFeePolicy.create([{ _id: id, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, ...rule, name: rule.name ?? 'Late fee', capPaise: rule.capPaise ?? null, status: 'ACTIVE', createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await auditFinance(f, db, { action: 'late_fee_policy.created', entityType: 'late_fee_policy', entityId: id, after: { name: rule.name, kind: rule.kind, period: rule.period, value: rule.value, graceDays: rule.graceDays, locationIds: rule.locationIds, classIds: rule.classIds } });
  });
  return dto((await LateFeePolicy.findOne({ _id: id, tenantId: f.tenantId }).lean<LateFeePolicyDoc>())!);
}

/** Changes a rule. Late fees already charged keep the sum written on them; only the next charge uses the new rule. */
export async function updateLateFeePolicy(ctx: ServiceContext, id: string, data: UpdateLateFeePolicyData): Promise<LateFeePolicyDTO> {
  const f = await financeCtx(ctx);
  const before = await LateFeePolicy.findOne({ _id: id, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<LateFeePolicyDoc>();
  if (!before) throw AppError.notFound('Late fee policy not found.');
  const patch: Record<string, unknown> = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  if (data.locationIds) patch.locationIds = [...new Set(data.locationIds)];
  if (data.classIds) patch.classIds = [...new Set(data.classIds)];
  const after = { ...before, locationIds: locs(before), classIds: classes(before), ...patch } as LateFeePolicyDoc;
  await checkRule(f, ctx, after);
  if (after.status === 'ACTIVE') await checkNoOverlap(f, after, id);
  await withTransaction(async (db) => {
    await LateFeePolicy.updateOne({ _id: id, tenantId: f.tenantId }, { $set: { ...patch, updatedBy: ctx.userId } }, { session: db });
    await auditFinance(f, db, { action: 'late_fee_policy.updated', entityType: 'late_fee_policy', entityId: id, before: Object.fromEntries(Object.keys(patch).map((k) => [k, (before as unknown as Record<string, unknown>)[k] ?? null])), after: patch });
  });
  return dto((await LateFeePolicy.findOne({ _id: id, tenantId: f.tenantId }).lean<LateFeePolicyDoc>())!);
}

interface Item {
  bill: FeeDocumentDoc;
  policy: LateFeePolicyDoc;
  daysLate: number;
  feePaise: number;
  formula: string;
  periodKey: string;
  alreadyCharged: boolean;
}

/** How much late fee a bill owes today, and the sum written out. Charged earlier by this policy is taken off, so a fee is never counted twice. */
function lateFeeFor(policy: LateFeePolicyDoc, bill: FeeDocumentDoc, asOf: string, chargedBefore: number): Omit<Item, 'bill' | 'policy' | 'alreadyCharged'> | null {
  const due = new Date(`${bill.dueDate}T00:00:00Z`);
  due.setUTCDate(due.getUTCDate() + Math.max(bill.graceDays, policy.graceDays));
  const daysLate = daysBetween(due.toISOString().slice(0, 10), asOf);
  if (daysLate <= 0 || bill.balancePaise <= 0) return null;
  const unit = policy.period === 'ONCE' ? 1 : policy.period === 'PER_DAY' ? daysLate : Math.ceil(daysLate / 30);
  const each = policy.kind === 'FIXED' ? policy.value : percentOf(bill.balancePaise, policy.value);
  let total = each * unit;
  const parts = [policy.kind === 'FIXED' ? formatMoney(each) : `${Number((policy.value / 100).toFixed(2))}% of ${formatMoney(bill.balancePaise)} = ${formatMoney(each)}`];
  if (policy.period !== 'ONCE') parts.push(`× ${unit} ${policy.period === 'PER_DAY' ? 'day' : 'month'}${unit === 1 ? '' : 's'}`);
  if (policy.capPaise !== null && total > policy.capPaise) {
    total = policy.capPaise;
    parts.push(`(limited to ${formatMoney(policy.capPaise)})`);
  }
  const fee = Math.max(0, total - chargedBefore);
  const formula = `${parts.join(' ')} = ${formatMoney(total)}${chargedBefore > 0 ? ` − ${formatMoney(chargedBefore)} already charged = ${formatMoney(fee)}` : ''}`;
  return { daysLate, feePaise: fee, formula, periodKey: policy.period === 'ONCE' ? 'ONCE' : asOf.slice(0, 7) };
}

async function plan(f: FinanceCtx, ctx: ServiceContext, asOf: string, locationId: string | undefined) {
  const policies = (await LateFeePolicy.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, status: 'ACTIVE' }).lean<LateFeePolicyDoc[]>()).sort((a, b) => level(b) - level(a));
  if (!policies.length) throw new AppError('FINANCE_NOT_READY', 'Set up a late fee rule first.');
  const scope = await financeScope(ctx);
  const bills = await FeeDocument.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, kind: 'BILL', status: { $in: ['ISSUED', 'PARTIALLY_SETTLED'] }, balancePaise: { $gt: 0 }, ...scopeFilter(scope), ...(locationId ? { locationId } : {}) }).lean<FeeDocumentDoc[]>();
  const offeringIds = [...new Set(bills.map((b) => b.classOfferingId).filter((x): x is string => !!x))];
  const classOf = new Map((await ClassOffering.find({ tenantId: f.tenantId, _id: { $in: offeringIds } }).select('classId').lean<{ _id: string; classId: string }[]>()).map((o) => [o._id, o.classId]));
  const earlier = await FeeDocument.find({ tenantId: f.tenantId, kind: 'LATE_FEE', parentDocumentId: { $in: bills.map((b) => b._id) } }).select('parentDocumentId periodKey totalPaise status').lean<{ parentDocumentId: string; periodKey: string; totalPaise: number; status: string }[]>();
  const items: Item[] = [];
  for (const bill of bills) {
    // the most specific switched-on rule that covers this bill (the list is sorted most specific first)
    const policy = policies.find((p) => covers(p, bill.locationId, bill.classOfferingId ? (classOf.get(bill.classOfferingId) ?? null) : null));
    if (!policy) continue;
    if (!isOverdue({ ...bill, overdueAfter: addDays(bill.dueDate, Math.max(bill.graceDays, policy.graceDays)) }, asOf)) continue;
    const mine = earlier.filter((e) => e.parentDocumentId === bill._id);
    const charged = mine.reduce((s, e) => s + e.totalPaise, 0);
    const calc = lateFeeFor(policy, bill, asOf, charged);
    if (!calc || calc.feePaise <= 0) continue;
    items.push({ bill, policy, ...calc, alreadyCharged: mine.some((e) => e.periodKey === calc.periodKey) });
  }
  return { items };
}

export async function previewLateFees(ctx: ServiceContext, query: { asOf?: string | null | undefined; locationId?: string | undefined }): Promise<LateFeePreviewDTO> {
  const f = await financeCtx(ctx);
  const asOf = query.asOf ?? (await todayFor(ctx));
  const { items } = await plan(f, ctx, asOf, query.locationId);
  const labels = await studentLabels(f, items.map((i) => i.bill.studentId));
  return {
    asOf, count: items.filter((i) => !i.alreadyCharged).length, totalPaise: items.filter((i) => !i.alreadyCharged).reduce((s, i) => s + i.feePaise, 0),
    items: items.map((i) => ({ billId: i.bill._id, billNumber: i.bill.number, studentId: i.bill.studentId, studentName: labels.get(i.bill.studentId)?.name ?? 'Student', overduePaise: i.bill.balancePaise, daysLate: i.daysLate, feePaise: i.feePaise, formula: i.formula, alreadyCharged: i.alreadyCharged, policyId: i.policy._id, ruleName: i.policy.name ?? 'Late fee' })),
  };
}

/** Makes a late-fee bill for each overdue bill. A bill that already got its fee for the period is skipped, so pressing Apply twice is safe. */
export async function commitLateFees(ctx: ServiceContext, query: { asOf?: string | null | undefined; locationId?: string | undefined }) {
  const f = await financeCtx(ctx);
  const asOf = query.asOf ?? (await todayFor(ctx));
  const { items } = await plan(f, ctx, asOf, query.locationId);
  const roles = await rolesMap(f);
  // each rule's fee head and its tax setting, read once
  const charging = new Map<string, { head: FeeHeadDoc; taxCode: TaxCodeDoc }>();
  for (const feeHeadId of new Set(items.filter((i) => !i.alreadyCharged).map((i) => i.policy.feeHeadId))) {
    const head = (await FeeHead.findOne({ _id: feeHeadId, tenantId: f.tenantId }).lean<FeeHeadDoc>())!;
    const taxCode = head.taxCodeId ? await TaxCode.findOne({ _id: head.taxCodeId, tenantId: f.tenantId }).lean<TaxCodeDoc>() : null;
    if (!taxCode) throw new AppError('TAX_CODE_MISSING', `${head.name} has no tax setting. Add a tax code to this fee head first.`);
    charging.set(feeHeadId, { head, taxCode });
  }
  let created = 0;
  let skipped = 0;
  for (const item of items) {
    if (item.alreadyCharged) {
      skipped += 1;
      continue;
    }
    const key = `latefee:${item.bill._id}:${item.periodKey}`;
    try {
      await withTransaction(async (db) => {
        if (await FeeDocumentLine.exists({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, sourceKey: key }).session(db)) {
          skipped += 1;
          return;
        }
        const { head, taxCode } = charging.get(item.policy.feeHeadId)!;
        const line = priceLine({ head, taxCode, basePaise: item.feePaise, discountPaise: 0, intraState: true, description: `Late fee on ${item.bill.number}`, periodKey: item.periodKey, feeItemId: null, sourceKey: key, explain: [item.formula], awardIds: [] });
        await issueDocument(f, db, { kind: 'LATE_FEE', student: { studentId: item.bill.studentId, enrollmentId: item.bill.enrollmentId, locationId: item.bill.locationId, sessionId: item.bill.sessionId, classOfferingId: item.bill.classOfferingId }, periodKey: item.periodKey, issueDate: asOf, dueDate: asOf, graceDays: 0, lines: [line], planVersionId: item.bill.planVersionId, runId: null, parentDocumentId: item.bill._id, journalKey: key, memo: `Late fee on ${item.bill.number}`, correlationId: ctx.requestId }, roles);
        created += 1;
      });
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'PERIOD_CLOSED') throw err;
      skipped += 1;
    }
  }
  return { created, skipped };
}
