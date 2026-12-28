import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { EXITED_STUDENT_STATUSES } from '@shared';
import type {
  CheckFeePlanData, CreateFeeHeadData, CreateFeePlanData, FeeHeadDTO, FeePlanDTO, FeePlanItemData, FeePlanItemDTO, FeePlanVersionDTO, FeeStudentType, PlanCheckDTO, PlanValidationDTO, PlanVersionState, SetFeeHeadTaxCodeData, UpdateFeeHeadData,
  UpdateFeePlanData,
} from '@shared';
import { addDays } from '../../../core/dates';
import { AppError } from '../../../core/errors';
import { onDuplicate } from '../../../db/errors';
import { withTransaction } from '../../../db/transaction';
import type { ServiceContext } from '../../../platform/rbac/tenant-context';
import { AcademicSession, AcademicTerm } from '../../academic/session.model';
import { todayFor } from '../../staff/status';
import { ChartAccount, TaxCode, type ChartAccountDoc, type TaxCodeDoc } from '../core/models';
import { auditFinance, emitFinance, financeCtx, type FinanceCtx } from '../core/context';
import { Student, StudentEnrollment, type StudentEnrollmentDoc } from '../../students/student.models';
import { ClassOffering } from '../../academic/offering.model';
import { occurrencesIn } from './schedule';
import { FeeDocumentLine, FeeHead, FeePlan, FeePlanItem, FeePlanVersion, type FeeHeadDoc, type FeePlanDoc, type FeePlanItemDoc, type FeePlanVersionDoc } from './models';

// ───────────────────────────────────────────────────────────── fee heads (FEE-01)

async function toHeadDTOs(f: FinanceCtx, rows: FeeHeadDoc[]): Promise<FeeHeadDTO[]> {
  const [accounts, codes, usedInPlans, usedInBills] = await Promise.all([
    ChartAccount.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, _id: { $in: rows.map((r) => r.incomeAccountId) } }).select('name').lean<{ _id: string; name: string }[]>(),
    TaxCode.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, _id: { $in: rows.map((r) => r.taxCodeId).filter((x): x is string => !!x) } }).select('name').lean<{ _id: string; name: string }[]>(),
    FeePlanItem.distinct('feeHeadId', { tenantId: f.tenantId, legalEntityId: f.legalEntityId }) as Promise<string[]>,
    FeeDocumentLine.distinct('feeHeadId', { tenantId: f.tenantId, legalEntityId: f.legalEntityId }) as Promise<string[]>,
  ]);
  const account = new Map(accounts.map((a) => [a._id, a.name]));
  const code = new Map(codes.map((c) => [c._id, c.name]));
  const used = new Set([...usedInPlans, ...usedInBills]);
  return rows.map((h) => ({
    feeHeadId: h._id, code: h.code, name: h.name, category: h.category, incomeAccountId: h.incomeAccountId, incomeAccountName: account.get(h.incomeAccountId) ?? null, taxCodeId: h.taxCodeId,
    taxCodeName: h.taxCodeId ? code.get(h.taxCodeId) ?? null : null, priceMode: h.priceMode, isRecurring: h.isRecurring, isOptional: h.isOptional, isRefundableDeposit: h.isRefundableDeposit, status: h.status, inUse: used.has(h._id),
  }));
}

export async function listFeeHeads(ctx: ServiceContext): Promise<FeeHeadDTO[]> {
  const f = await financeCtx(ctx);
  return toHeadDTOs(f, await FeeHead.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId }).sort({ name: 1 }).lean<FeeHeadDoc[]>());
}

async function checkAccounts(f: FinanceCtx, incomeAccountId: string, deposit: boolean, db?: ClientSession) {
  const account = await ChartAccount.findOne({ _id: incomeAccountId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).session(db ?? null).lean<ChartAccountDoc>();
  if (!account) throw AppError.notFound('Account not found.');
  if (!account.isPostable || account.status !== 'ACTIVE') throw new AppError('ACCOUNT_NOT_POSTABLE');
  if (deposit && account.type !== 'LIABILITY') throw AppError.validation({ incomeAccountId: 'A refundable deposit is money the school owes back, so it must use a liability account.' });
  if (!deposit && account.type !== 'INCOME') throw AppError.validation({ incomeAccountId: 'Choose an income account for this fee.' });
}

async function checkTaxCode(f: FinanceCtx, taxCodeId: string | null | undefined, db?: ClientSession) {
  if (!taxCodeId) return;
  const code = await TaxCode.findOne({ _id: taxCodeId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).session(db ?? null).lean<TaxCodeDoc>();
  if (!code) throw AppError.notFound('Tax code not found.');
  if (code.status !== 'ACTIVE') throw AppError.validation({ taxCodeId: 'This tax code has ended. Choose another.' });
}

export async function createFeeHead(ctx: ServiceContext, data: CreateFeeHeadData): Promise<FeeHeadDTO> {
  const f = await financeCtx(ctx);
  await checkAccounts(f, data.incomeAccountId, data.isRefundableDeposit);
  await checkTaxCode(f, data.taxCodeId);
  const id = randomUUID();
  await withTransaction(async (db) => {
    await FeeHead.create(
      [{ _id: id, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, ...data, taxCodeId: data.taxCodeId ?? null, createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    ).catch(onDuplicate('code', () => new AppError('FINANCE_CODE_TAKEN', 'This fee code is already in use.', { fields: { code: 'This fee code is already in use.' } })));
    await auditFinance(f, db, { action: 'fee_head.created', entityType: 'fee_head', entityId: id, after: { code: data.code, name: data.name, incomeAccountId: data.incomeAccountId, taxCodeId: data.taxCodeId ?? null } });
  });
  return (await toHeadDTOs(f, [(await FeeHead.findOne({ _id: id, tenantId: f.tenantId }).lean<FeeHeadDoc>())!]))[0]!;
}

export async function updateFeeHead(ctx: ServiceContext, id: string, data: UpdateFeeHeadData): Promise<FeeHeadDTO> {
  const f = await financeCtx(ctx);
  const before = await FeeHead.findOne({ _id: id, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<FeeHeadDoc>();
  if (!before) throw AppError.notFound('Fee head not found.');
  if (data.incomeAccountId) await checkAccounts(f, data.incomeAccountId, before.isRefundableDeposit);
  if (data.taxCodeId !== undefined) await checkTaxCode(f, data.taxCodeId);
  const patch = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  await withTransaction(async (db) => {
    await FeeHead.updateOne({ _id: id, tenantId: f.tenantId }, { $set: { ...patch, updatedBy: ctx.userId } }, { session: db });
    await auditFinance(f, db, { action: 'fee_head.updated', entityType: 'fee_head', entityId: id, before: Object.fromEntries(Object.keys(patch).map((k) => [k, (before as unknown as Record<string, unknown>)[k] ?? null])), after: patch });
  });
  return (await toHeadDTOs(f, [(await FeeHead.findOne({ _id: id, tenantId: f.tenantId }).lean<FeeHeadDoc>())!]))[0]!;
}

/** One tax code for many fee types in one save: all of them, or none. Bills already issued keep the GST they were made with. */
export async function setFeeHeadTaxCode(ctx: ServiceContext, data: SetFeeHeadTaxCodeData): Promise<{ updated: number }> {
  const f = await financeCtx(ctx);
  await checkTaxCode(f, data.taxCodeId);
  const ids = [...new Set(data.feeHeadIds)];
  const updated = await withTransaction(async (db) => {
    const rows = await FeeHead.find({ _id: { $in: ids }, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).session(db).lean<FeeHeadDoc[]>();
    if (rows.length !== ids.length) throw AppError.notFound('Fee head not found.');
    const deposit = rows.find((h) => h.isRefundableDeposit);
    if (deposit) throw AppError.validation({ feeHeadIds: `${deposit.name} is a refundable deposit, so it has no GST and needs no tax code.` });
    const changed = rows.filter((h) => h.taxCodeId !== data.taxCodeId);
    await FeeHead.updateMany({ _id: { $in: changed.map((h) => h._id) }, tenantId: f.tenantId }, { $set: { taxCodeId: data.taxCodeId, updatedBy: ctx.userId } }, { session: db });
    for (const h of changed) await auditFinance(f, db, { action: 'fee_head.updated', entityType: 'fee_head', entityId: h._id, before: { taxCodeId: h.taxCodeId }, after: { taxCodeId: data.taxCodeId } });
    return changed.length;
  });
  return { updated };
}

// ───────────────────────────────────────────────────────────── plans, versions and items (FEE-02, 03)

async function loadItems(f: FinanceCtx, versionIds: string[], db?: ClientSession): Promise<FeePlanItemDoc[]> {
  if (versionIds.length === 0) return [];
  return FeePlanItem.find({ tenantId: f.tenantId, versionId: { $in: versionIds } }).sort({ sortOrder: 1 }).session(db ?? null).lean<FeePlanItemDoc[]>();
}

/** The total of the non-optional items a student pays in one whole session. */
export async function yearlyTotal(f: FinanceCtx, items: Pick<FeePlanItemDoc, 'amountPaise' | 'frequency' | 'isOptional'>[], sessionId: string, locationId: string): Promise<number> {
  const session = await AcademicSession.findOne({ _id: sessionId, tenantId: f.tenantId }).select('startDate endDate').lean<{ startDate: string; endDate: string }>();
  if (!session) return 0;
  const terms = await AcademicTerm.find({ tenantId: f.tenantId, sessionId }).select('startDate endDate locationId').lean<{ startDate: string; endDate: string; locationId: string | null }[]>();
  return items.filter((i) => !i.isOptional).reduce((sum, i) => sum + i.amountPaise * occurrencesIn(i.frequency, session, terms, locationId), 0);
}

async function toVersionDTOs(f: FinanceCtx, versions: FeePlanVersionDoc[], plans: Map<string, FeePlanDoc>): Promise<Map<string, FeePlanVersionDTO>> {
  const items = await loadItems(f, versions.map((v) => v._id));
  const heads = await FeeHead.find({ tenantId: f.tenantId, _id: { $in: [...new Set(items.map((i) => i.feeHeadId))] } }).select('name').lean<{ _id: string; name: string }[]>();
  const head = new Map(heads.map((h) => [h._id, h.name]));
  const out = new Map<string, FeePlanVersionDTO>();
  for (const v of versions) {
    const mine = items.filter((i) => i.versionId === v._id);
    const plan = plans.get(v.planId)!;
    const dtoItems: FeePlanItemDTO[] = mine.map((i) => ({ itemId: i._id, feeHeadId: i.feeHeadId, feeHeadName: head.get(i.feeHeadId) ?? '', amountPaise: i.amountPaise, frequency: i.frequency, dueDay: i.dueDay, graceDays: i.graceDays, prorationMethod: i.prorationMethod, isOptional: i.isOptional, tiers: i.tiers ?? [] }));
    out.set(v._id, {
      versionId: v._id, planId: v.planId, versionNo: v.versionNo, effectiveFrom: v.effectiveFrom, state: v.state, items: dtoItems,
      yearlyPaise: await yearlyTotal(f, mine, plan.sessionId, plan.appliesTo.locationIds[0] ?? ''), approvedBy: v.approvedBy, publishedAt: v.publishedAt ? new Date(v.publishedAt).toISOString() : null,
    });
  }
  return out;
}

async function toPlanDTOs(f: FinanceCtx, plans: FeePlanDoc[]): Promise<FeePlanDTO[]> {
  const versions = await FeePlanVersion.find({ tenantId: f.tenantId, planId: { $in: plans.map((p) => p._id) } }).sort({ versionNo: 1 }).lean<FeePlanVersionDoc[]>();
  const dto = await toVersionDTOs(f, versions, new Map(plans.map((p) => [p._id, p])));
  return plans.map((p) => {
    const mine = versions.filter((v) => v.planId === p._id);
    const latest = mine.at(-1);
    const published = [...mine].reverse().find((v) => v.state === 'PUBLISHED');
    return {
      planId: p._id, name: p.name, sessionId: p.sessionId, appliesTo: p.appliesTo, autoAssign: p.autoAssign, status: p.status,
      latestVersion: latest ? dto.get(latest._id)! : null, publishedVersion: published ? dto.get(published._id)! : null,
      versions: mine.map((v) => ({ versionId: v._id, versionNo: v.versionNo, state: v.state, effectiveFrom: v.effectiveFrom })),
    };
  });
}

export async function listPlans(ctx: ServiceContext, query: { sessionId?: string | undefined; state?: PlanVersionState | undefined }): Promise<FeePlanDTO[]> {
  const f = await financeCtx(ctx);
  let plans = await FeePlan.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, ...(query.sessionId ? { sessionId: query.sessionId } : {}) }).sort({ createdAt: 1 }).lean<FeePlanDoc[]>();
  if (query.state) {
    const withState = new Set((await FeePlanVersion.find({ tenantId: f.tenantId, state: query.state, planId: { $in: plans.map((p) => p._id) } }).select('planId').lean<{ planId: string }[]>()).map((v) => v.planId));
    plans = plans.filter((p) => withState.has(p._id));
  }
  return toPlanDTOs(f, plans);
}

export async function getPlan(ctx: ServiceContext, planId: string): Promise<FeePlanDTO> {
  const f = await financeCtx(ctx);
  const plan = await FeePlan.findOne({ _id: planId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<FeePlanDoc>();
  if (!plan) throw AppError.notFound('Fee plan not found.');
  return (await toPlanDTOs(f, [plan]))[0]!;
}

/** `copy` is for a new version: it takes the old lines as they are, so a fee type switched off since then is a problem to fix in the draft, not a refusal. */
async function writeItems(f: FinanceCtx, db: ClientSession, planId: string, versionId: string, items: FeePlanItemData[], copy = false) {
  const heads = await FeeHead.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, _id: { $in: [...new Set(items.map((i) => i.feeHeadId))] } }).session(db).select('status').lean<{ _id: string; status: string }[]>();
  const known = new Map(heads.map((h) => [h._id, h]));
  items.forEach((item, i) => {
    const head = known.get(item.feeHeadId);
    if (!head) throw AppError.validation({ [`items.${i}.feeHeadId`]: 'This fee type was not found.' });
    if (head.status !== 'ACTIVE' && !copy) throw AppError.validation({ [`items.${i}.feeHeadId`]: 'This fee type is switched off. Choose another one.' });
  });
  await FeePlanItem.create(items.map((item, i) => ({ tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, planId, versionId, sortOrder: i, ...item, tiers: (item.tiers ?? []).map((t) => ({ ...t, key: t.key ?? randomUUID() })) })), { session: db, ordered: true });
}

export async function createPlan(ctx: ServiceContext, data: CreateFeePlanData): Promise<FeePlanDTO> {
  const f = await financeCtx(ctx);
  const session = await AcademicSession.findOne({ _id: data.sessionId, tenantId: f.tenantId }).select('startDate').lean<{ startDate: string }>();
  if (!session) throw AppError.notFound('Academic session not found.');
  const planId = randomUUID();
  const versionId = randomUUID();
  await withTransaction(async (db) => {
    await FeePlan.create([{ _id: planId, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, name: data.name, sessionId: data.sessionId, appliesTo: { ...data.appliesTo, studentId: data.appliesTo.studentId ?? null }, autoAssign: data.autoAssign, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await FeePlanVersion.create([{ _id: versionId, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, planId, versionNo: 1, effectiveFrom: data.effectiveFrom ?? session.startDate, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await writeItems(f, db, planId, versionId, data.items);
    await auditFinance(f, db, { action: 'fee_plan.created', entityType: 'fee_plan', entityId: planId, after: { name: data.name, sessionId: data.sessionId, items: data.items.length } });
  });
  return getPlan(ctx, planId);
}

export async function updatePlan(ctx: ServiceContext, planId: string, data: UpdateFeePlanData): Promise<FeePlanDTO> {
  const f = await financeCtx(ctx);
  const before = await FeePlan.findOne({ _id: planId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<FeePlanDoc>();
  if (!before) throw AppError.notFound('Fee plan not found.');
  if (data.appliesTo && (await FeePlanVersion.exists({ tenantId: f.tenantId, planId, state: { $in: ['PUBLISHED', 'SUPERSEDED'] } }))) throw AppError.validation({ appliesTo: 'This plan was published, so its classes cannot change. Make a new plan for other classes.' });
  if (data.status === 'ACTIVE' && before.status === 'ARCHIVED' && (await FeePlanVersion.exists({ tenantId: f.tenantId, planId, state: 'PUBLISHED' }))) {
    const [clash] = await overlappingPlans(f, { planId, sessionId: before.sessionId, appliesTo: before.appliesTo });
    if (clash) throw new AppError('PLAN_CONFLICT', conflictText(clash.name));
  }
  const patch = Object.fromEntries(Object.entries({ ...data, ...(data.appliesTo ? { appliesTo: { ...data.appliesTo, studentId: data.appliesTo.studentId ?? null } } : {}) }).filter(([, v]) => v !== undefined));
  await withTransaction(async (db) => {
    await FeePlan.updateOne({ _id: planId, tenantId: f.tenantId }, { $set: { ...patch, updatedBy: ctx.userId } }, { session: db });
    await auditFinance(f, db, { action: 'fee_plan.updated', entityType: 'fee_plan', entityId: planId, before: { name: before.name, appliesTo: before.appliesTo, autoAssign: before.autoAssign, status: before.status }, after: patch });
  });
  return getPlan(ctx, planId);
}

async function loadVersion(f: FinanceCtx, versionId: string, db?: ClientSession) {
  const version = await FeePlanVersion.findOne({ _id: versionId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).session(db ?? null).lean<FeePlanVersionDoc>();
  if (!version) throw AppError.notFound('Fee plan version not found.');
  const plan = await FeePlan.findOne({ _id: version.planId, tenantId: f.tenantId }).session(db ?? null).lean<FeePlanDoc>();
  return { version, plan: plan! };
}

const FROZEN: PlanVersionState[] = ['PUBLISHED', 'SUPERSEDED', 'ARCHIVED'];

/** A new DRAFT copy of the latest version. A price change is always a new version with its own start date. */
export async function createVersion(ctx: ServiceContext, planId: string, data: { effectiveFrom?: string | undefined }): Promise<FeePlanDTO> {
  const f = await financeCtx(ctx);
  const plan = await FeePlan.findOne({ _id: planId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<FeePlanDoc>();
  if (!plan) throw AppError.notFound('Fee plan not found.');
  const today = await todayFor(ctx);
  await withTransaction(async (db) => {
    const versions = await FeePlanVersion.find({ tenantId: f.tenantId, planId }).sort({ versionNo: -1 }).session(db).lean<FeePlanVersionDoc[]>();
    if (versions.some((v) => v.state === 'DRAFT' || v.state === 'APPROVED')) throw new AppError('CONFLICT', 'There is already a draft version of this plan. Finish or publish it first.');
    const latest = versions[0]!;
    const published = versions.find((v) => v.state === 'PUBLISHED');
    const effectiveFrom = data.effectiveFrom ?? (today > latest.effectiveFrom ? today : addDays(latest.effectiveFrom, 1));
    if (published && effectiveFrom <= published.effectiveFrom) throw AppError.validation({ effectiveFrom: 'A new version must start after the version that is running now.' });
    const versionId = randomUUID();
    await FeePlanVersion.create([{ _id: versionId, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, planId, versionNo: latest.versionNo + 1, effectiveFrom, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    const items = await loadItems(f, [latest._id], db);
    await writeItems(f, db, planId, versionId, items.map(({ feeHeadId, amountPaise, frequency, dueDay, graceDays, prorationMethod, isOptional, tiers }) => ({ feeHeadId, amountPaise, frequency, dueDay, graceDays, prorationMethod, isOptional, tiers })), true);
    await auditFinance(f, db, { action: 'fee_plan_version.created', entityType: 'fee_plan', entityId: planId, after: { versionNo: latest.versionNo + 1, effectiveFrom } });
  });
  return getPlan(ctx, planId);
}

export async function updateVersion(ctx: ServiceContext, versionId: string, data: { effectiveFrom?: string | undefined; items?: FeePlanItemData[] | undefined }): Promise<FeePlanDTO> {
  const f = await financeCtx(ctx);
  const { version } = await loadVersion(f, versionId);
  if (FROZEN.includes(version.state)) throw new AppError('PLAN_VERSION_FROZEN');
  await withTransaction(async (db) => {
    if (data.effectiveFrom) await FeePlanVersion.updateOne({ _id: versionId, tenantId: f.tenantId, state: { $in: ['DRAFT', 'APPROVED'] } }, { $set: { effectiveFrom: data.effectiveFrom } }, { session: db });
    if (data.items) {
      await FeePlanItem.deleteMany({ tenantId: f.tenantId, versionId }, { session: db });
      await writeItems(f, db, version.planId, versionId, data.items);
    }
    // Any change sends an approved draft back to draft, so what is published is always what was approved.
    await FeePlanVersion.updateOne({ _id: versionId, tenantId: f.tenantId, state: 'APPROVED' }, { $set: { state: 'DRAFT', approvedBy: null, approvedAt: null } }, { session: db });
    await auditFinance(f, db, { action: 'fee_plan_version.updated', entityType: 'fee_plan', entityId: version.planId, after: { versionNo: version.versionNo, items: data.items?.length ?? null, effectiveFrom: data.effectiveFrom ?? null } });
  });
  return getPlan(ctx, version.planId);
}

/**
 * Throws a draft away. A draft was never used for a student or a bill, so nothing else changes. The draft of a new version goes and the
 * running version stays; the only version of a plan takes the plan with it. A published version can never be deleted.
 */
export async function deleteDraft(ctx: ServiceContext, versionId: string): Promise<{ planDeleted: boolean }> {
  const f = await financeCtx(ctx);
  return withTransaction(async (db) => {
    const { version, plan } = await loadVersion(f, versionId, db);
    const gone = await FeePlanVersion.deleteOne({ _id: versionId, tenantId: f.tenantId, state: { $in: ['DRAFT', 'APPROVED'] } }, { session: db });
    if (gone.deletedCount !== 1) throw new AppError('PLAN_VERSION_FROZEN', 'A published fee plan cannot be deleted. Archive it instead.');
    await FeePlanItem.deleteMany({ tenantId: f.tenantId, versionId }, { session: db });
    const planDeleted = !(await FeePlanVersion.exists({ tenantId: f.tenantId, planId: plan._id }).session(db));
    if (planDeleted) await FeePlan.deleteOne({ _id: plan._id, tenantId: f.tenantId }, { session: db });
    await auditFinance(f, db, { action: planDeleted ? 'fee_plan.deleted' : 'fee_plan_version.deleted', entityType: 'fee_plan', entityId: plan._id, before: { name: plan.name, versionNo: version.versionNo } });
    return { planDeleted };
  });
}

/** Two plans cover the same students when they share a campus, a class and a kind of student (empty lists mean "all"). */
export function plansOverlap(a: Pick<FeePlanDoc, 'appliesTo'>, b: Pick<FeePlanDoc, 'appliesTo'>): boolean {
  if (a.appliesTo.studentId || b.appliesTo.studentId) return a.appliesTo.studentId === b.appliesTo.studentId;
  const share = (x: string[], y: string[]) => x.length === 0 || y.length === 0 || x.some((i) => y.includes(i));
  const types = a.appliesTo.studentType === 'ALL' || b.appliesTo.studentType === 'ALL' || a.appliesTo.studentType === b.appliesTo.studentType;
  return share(a.appliesTo.locationIds, b.appliesTo.locationIds) && share(a.appliesTo.classIds, b.appliesTo.classIds) && types;
}

interface PlanDraft {
  /** `null` while the plan is not saved yet. */
  planId: string | null;
  sessionId: string;
  appliesTo: FeePlanDoc['appliesTo'];
  effectiveFrom: string;
  items: Pick<FeePlanItemDoc, 'feeHeadId' | 'amountPaise' | 'frequency' | 'isOptional'>[];
}

const dayText = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Published plans of the same year that cover some of the same students. */
async function overlappingPlans(f: FinanceCtx, plan: Pick<PlanDraft, 'planId' | 'sessionId' | 'appliesTo'>): Promise<FeePlanDoc[]> {
  const others = await FeePlan.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, sessionId: plan.sessionId, status: 'ACTIVE', ...(plan.planId ? { _id: { $ne: plan.planId } } : {}) }).lean<FeePlanDoc[]>();
  const published = new Set((await FeePlanVersion.find({ tenantId: f.tenantId, state: 'PUBLISHED', planId: { $in: others.map((p) => p._id) } }).select('planId').lean<{ planId: string }[]>()).map((v) => v.planId));
  return others.filter((p) => published.has(p._id) && plansOverlap(plan, p));
}

const conflictText = (name: string) => `"${name}" is already published for some of the same students. A student can only have one plan, so choose different classes, or archive the other plan.`;

/** Plain-words problems with a draft, saved or not. A plan with problems cannot be published. */
async function problemsOf(f: FinanceCtx, draft: PlanDraft): Promise<PlanCheckDTO['problems']> {
  const problems: PlanCheckDTO['problems'] = [];
  if (draft.items.length === 0) problems.push({ code: 'NO_ITEMS', message: 'Add at least one fee line.' });
  const heads = await FeeHead.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, _id: { $in: draft.items.map((i) => i.feeHeadId) } }).lean<FeeHeadDoc[]>();
  const head = new Map(heads.map((h) => [h._id, h]));
  const accounts = await ChartAccount.find({ tenantId: f.tenantId, _id: { $in: heads.map((h) => h.incomeAccountId) } }).select('status isPostable').lean<{ _id: string; status: string; isPostable: boolean }[]>();
  const account = new Map(accounts.map((a) => [a._id, a]));
  const told = new Set<string>(); // the same fee type on two lines is one problem to fix, so it is said once
  const say = (code: string, h: FeeHeadDoc, itemIndex: number, message: string) => {
    if (told.has(`${code}:${h._id}`)) return;
    told.add(`${code}:${h._id}`);
    problems.push({ code, itemIndex, message });
  };
  draft.items.forEach((item, i) => {
    const h = head.get(item.feeHeadId);
    if (!h) {
      problems.push({ code: 'HEAD_NOT_FOUND', itemIndex: i, message: 'This fee type was not found. Choose another one.' });
      return;
    }
    if (h.status !== 'ACTIVE') say('HEAD_INACTIVE', h, i, `${h.name} is switched off. Choose another fee type.`);
    const acc = account.get(h.incomeAccountId);
    if (!acc || acc.status !== 'ACTIVE' || !acc.isPostable) say('HEAD_NO_ACCOUNT', h, i, `${h.name} has no income account that can take entries.`);
    if (!h.taxCodeId && !h.isRefundableDeposit) say('TAX_CODE_MISSING', h, i, `${h.name} has no tax setting. Add a tax code to this fee type.`);
    // Students are put on an optional fee by its type, so two optional lines of one type would both be charged.
    if (item.isOptional && draft.items.findIndex((x) => x.isOptional && x.feeHeadId === item.feeHeadId) < i) say('OPTIONAL_TWICE', h, i, `${h.name} is on two optional lines, so a student would pay both. Use one line with tiers instead.`);
  });
  const session = await AcademicSession.findOne({ _id: draft.sessionId, tenantId: f.tenantId }).select('startDate endDate').lean<{ startDate: string; endDate: string }>();
  if (session && (draft.effectiveFrom < session.startDate || draft.effectiveFrom > session.endDate)) problems.push({ code: 'DATES_OUTSIDE_SESSION', message: `The start date must be inside the school year (${dayText(session.startDate)} to ${dayText(session.endDate)}).` });
  // A version that starts on or before the running one would never be used for a bill, so its new prices would be silently ignored.
  const running = draft.planId ? await FeePlanVersion.findOne({ tenantId: f.tenantId, planId: draft.planId, state: 'PUBLISHED' }).select('effectiveFrom').lean<{ effectiveFrom: string }>() : null;
  if (running && draft.effectiveFrom <= running.effectiveFrom) problems.push({ code: 'START_NOT_AFTER_CURRENT', message: `The new version must start after ${dayText(running.effectiveFrom)}, when the running version started.` });
  for (const other of await overlappingPlans(f, draft)) problems.push({ code: 'PLAN_CONFLICT', message: conflictText(other.name) });
  return problems;
}

const draftOf = (version: FeePlanVersionDoc, plan: FeePlanDoc, items: FeePlanItemDoc[]): PlanDraft => ({ planId: plan._id, sessionId: plan.sessionId, appliesTo: plan.appliesTo, effectiveFrom: version.effectiveFrom, items });

export async function validateVersionDoc(f: FinanceCtx, version: FeePlanVersionDoc, plan: FeePlanDoc): Promise<PlanValidationDTO> {
  const items = await loadItems(f, [version._id]);
  const problems = (await problemsOf(f, draftOf(version, plan, items))).map(({ itemIndex, ...p }) => (itemIndex === undefined ? p : { ...p, itemId: items[itemIndex]!._id }));
  return { versionId: version._id, ok: problems.length === 0, problems };
}

export async function validateVersion(ctx: ServiceContext, versionId: string): Promise<PlanValidationDTO & { impact: PlanCheckDTO['impact'] }> {
  const f = await financeCtx(ctx);
  const { version, plan } = await loadVersion(f, versionId);
  const result = await validateVersionDoc(f, version, plan);
  return { ...result, impact: await impactOf(f, draftOf(version, plan, await loadItems(f, [versionId]))) };
}

/** The same checks for a plan that is still on the screen. Nothing is saved, so the person can fix it, save a draft or walk away. */
export async function checkPlan(ctx: ServiceContext, data: CheckFeePlanData): Promise<PlanCheckDTO> {
  const f = await financeCtx(ctx);
  const session = await AcademicSession.findOne({ _id: data.sessionId, tenantId: f.tenantId }).select('startDate').lean<{ startDate: string }>();
  if (!session) throw AppError.notFound('Academic session not found.');
  if (data.planId && !(await FeePlan.exists({ _id: data.planId, tenantId: f.tenantId, legalEntityId: f.legalEntityId }))) throw AppError.notFound('Fee plan not found.');
  const draft: PlanDraft = { planId: data.planId ?? null, sessionId: data.sessionId, appliesTo: { ...data.appliesTo, studentId: data.appliesTo.studentId ?? null }, effectiveFrom: data.effectiveFrom ?? session.startDate, items: data.items };
  const problems = await problemsOf(f, draft);
  return { ok: problems.length === 0, problems, impact: await impactOf(f, draft) };
}

/** NEW means joining the school this session; EXISTING means continuing. */
export const studentTypeOf = (type: StudentEnrollmentDoc['enrollmentType']): Exclude<FeeStudentType, 'ALL'> => (['NEW_ADMISSION', 'TRANSFER_IN', 'READMISSION'].includes(type) ? 'NEW' : 'EXISTING');

/** "This plan will apply to 164 students. Expected this year ₹41.2 lakh." Counts the same students the assignment panel would. */
async function impactOf(f: FinanceCtx, draft: PlanDraft): Promise<PlanCheckDTO['impact']> {
  const { appliesTo } = draft;
  const offerings = await ClassOffering.find({ tenantId: f.tenantId, sessionId: draft.sessionId, ...(appliesTo.locationIds.length ? { locationId: { $in: appliesTo.locationIds } } : {}), ...(appliesTo.classIds.length ? { classId: { $in: appliesTo.classIds } } : {}) }).select('locationId').lean<{ _id: string; locationId: string }[]>();
  const enrollments = await StudentEnrollment.find({ tenantId: f.tenantId, academicSessionId: draft.sessionId, state: 'OPEN', classOfferingId: { $in: offerings.map((o) => o._id) }, ...(appliesTo.studentId ? { studentId: appliesTo.studentId } : {}) }).select('studentId enrollmentType').lean<Pick<StudentEnrollmentDoc, 'studentId' | 'enrollmentType'>[]>();
  const fitting = enrollments.filter((e) => appliesTo.studentType === 'ALL' || studentTypeOf(e.enrollmentType) === appliesTo.studentType);
  const students = await Student.countDocuments({ tenantId: f.tenantId, _id: { $in: fitting.map((e) => e.studentId) }, status: { $nin: EXITED_STUDENT_STATUSES } });
  const yearly = await yearlyTotal(f, draft.items, draft.sessionId, offerings[0]?.locationId ?? '');
  return { students, expectedPaise: students * yearly };
}

export async function approveVersion(ctx: ServiceContext, versionId: string): Promise<FeePlanDTO> {
  const f = await financeCtx(ctx);
  const { version, plan } = await loadVersion(f, versionId);
  if (FROZEN.includes(version.state)) throw new AppError('PLAN_VERSION_FROZEN');
  const check = await validateVersionDoc(f, version, plan);
  if (!check.ok) throw AppError.validation({ version: check.problems[0]!.message }, 'This plan has problems. Fix them before approving.');
  await withTransaction(async (db) => {
    await FeePlanVersion.updateOne({ _id: versionId, tenantId: f.tenantId, state: { $in: ['DRAFT', 'APPROVED'] } }, { $set: { state: 'APPROVED', approvedBy: ctx.userId, approvedAt: new Date() } }, { session: db });
    await auditFinance(f, db, { action: 'fee_plan_version.approved', entityType: 'fee_plan', entityId: plan._id, after: { versionNo: version.versionNo } });
  });
  return getPlan(ctx, plan._id);
}

/** Publishing freezes the version and supersedes the one that was running. Old bills keep pointing at the version they were made from. */
export async function publishVersion(ctx: ServiceContext, versionId: string): Promise<FeePlanDTO> {
  const f = await financeCtx(ctx);
  const { version, plan } = await loadVersion(f, versionId);
  if (FROZEN.includes(version.state)) throw new AppError('PLAN_VERSION_FROZEN');
  if (plan.status === 'ARCHIVED') throw new AppError('CONFLICT', 'This plan is archived. Bring it back first, then publish it.');
  const check = await validateVersionDoc(f, version, plan);
  if (!check.ok) {
    const conflict = check.problems.find((p) => p.code === 'PLAN_CONFLICT');
    if (conflict) throw new AppError('PLAN_CONFLICT', conflict.message);
    throw AppError.validation({ version: check.problems[0]!.message }, 'This plan has problems. Fix them before publishing.');
  }
  await withTransaction(async (db) => {
    const res = await FeePlanVersion.updateOne({ _id: versionId, tenantId: f.tenantId, state: { $in: ['DRAFT', 'APPROVED'] } }, { $set: { state: 'PUBLISHED', publishedBy: ctx.userId, publishedAt: new Date(), approvedBy: version.approvedBy ?? ctx.userId, approvedAt: version.approvedAt ?? new Date() } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('PLAN_VERSION_FROZEN');
    await FeePlanVersion.updateMany({ tenantId: f.tenantId, planId: plan._id, state: 'PUBLISHED', _id: { $ne: versionId } }, { $set: { state: 'SUPERSEDED' } }, { session: db });
    await auditFinance(f, db, { action: 'fee_plan_version.published', entityType: 'fee_plan', entityId: plan._id, after: { versionNo: version.versionNo, effectiveFrom: version.effectiveFrom } });
    await emitFinance(f, db, 'fee_plan.published', { planId: plan._id, versionId, versionNo: version.versionNo });
  });
  return getPlan(ctx, plan._id);
}

export { loadItems, loadVersion };
