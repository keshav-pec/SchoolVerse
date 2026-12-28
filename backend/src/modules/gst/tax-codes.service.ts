import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { TAX_EXAMPLE_NOTE, type AddGstRateData, type AddGstRateDTO, type CreateTaxCodeData, type GstRateDTO, type TaxCategory, type TaxCodeDTO, type UpdateTaxCodeData } from '@shared';
import { AppError } from '../../core/errors';
import { onDuplicate } from '../../db/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { auditFinance, financeCtx, type FinanceCtx } from '../finance/core/context';
import { TaxCode, type TaxCodeDoc } from '../finance/core/models';
import { todayFor } from '../staff/status';
import { isEducationExemption, rateOn } from './determine';
import { GstRateVersion, type GstRateVersionDoc } from './models';
import { taxCodeUses } from './sources';

/** Tax codes are settings the school chooses with its accountant. The seeded ones are EXAMPLES, and every one says so. */
export const SEED_TAX_CODES: { code: string; name: string; category: TaxCategory; rateBps: number; hsnSac?: string; reason?: string; educationExemption?: boolean }[] = [
  { code: 'EXEMPT_EDU', name: 'Exempt – educational service', category: 'EXEMPT', rateBps: 0, hsnSac: '9992', reason: 'Education by a recognised school, Notification 12/2017, entry 66', educationExemption: true },
  { code: 'NIL_RATED', name: 'Nil rated', category: 'NIL_RATED', rateBps: 0 },
  { code: 'OUT_OF_SCOPE', name: 'Out of scope', category: 'OUT_OF_SCOPE', rateBps: 0 },
  { code: 'GST_5', name: 'GST 5%', category: 'TAXABLE', rateBps: 500 },
  { code: 'GST_18', name: 'GST 18%', category: 'TAXABLE', rateBps: 1800 },
];

export async function seedTaxCodes(f: FinanceCtx, db?: ClientSession) {
  for (const { code, ...rest } of SEED_TAX_CODES) {
    await TaxCode.updateOne(
      { tenantId: f.tenantId, legalEntityId: f.legalEntityId, code },
      { $setOnInsert: { _id: randomUUID(), schoolId: f.schoolId, ...rest, note: TAX_EXAMPLE_NOTE, status: 'ACTIVE', createdBy: f.userId } },
      { upsert: true, session: db },
    );
  }
}

const ratesOf = (code: TaxCodeDoc, versions: GstRateVersionDoc[]): GstRateDTO[] => [
  { rateBps: code.rateBps, effectiveFrom: null },
  ...versions.filter((v) => v.taxCodeId === code._id).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).map((v) => ({ rateBps: v.rateBps, effectiveFrom: v.effectiveFrom })),
];

async function toDTOs(ctx: ServiceContext, f: FinanceCtx, rows: TaxCodeDoc[]): Promise<TaxCodeDTO[]> {
  const [uses, versions, today] = await Promise.all([taxCodeUses(f), GstRateVersion.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, taxCodeId: { $in: rows.map((r) => r._id) } }).sort({ effectiveFrom: -1 }).lean<GstRateVersionDoc[]>(), todayFor(ctx)]);
  const used = new Set(uses.map((u) => u.taxCodeId));
  return rows.map((c) => ({
    taxCodeId: c._id, code: c.code, name: c.name, category: c.category, rateBps: rateOn({ rates: new Map([[c._id, versions.filter((v) => v.taxCodeId === c._id)]]) }, c, today), rates: ratesOf(c, versions), hsnSac: c.hsnSac,
    unit: c.unit ?? null, reason: c.reason ?? null, educationExemption: isEducationExemption(c), note: c.note, status: c.status, inUse: used.has(c._id),
  }));
}

async function load(f: FinanceCtx, id: string): Promise<TaxCodeDoc> {
  const code = await TaxCode.findOne({ _id: id, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<TaxCodeDoc>();
  if (!code) throw AppError.notFound('Tax code not found.');
  return code;
}

export async function listTaxCodes(ctx: ServiceContext): Promise<TaxCodeDTO[]> {
  const f = await financeCtx(ctx);
  return toDTOs(ctx, f, await TaxCode.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId }).sort({ category: 1, rateBps: 1, code: 1 }).lean<TaxCodeDoc[]>());
}

/** A service code starts with 99. Only goods are counted in pieces or sets, and only an exempt code can be the education exemption. */
function checkDetails(code: { category: TaxCategory; hsnSac?: string | null | undefined; unit?: string | null | undefined; educationExemption?: boolean | null | undefined }) {
  if (code.unit && code.hsnSac?.startsWith('99')) throw AppError.validation({ unit: 'A unit is only for goods. A service (a code that starts with 99) has none.' });
  if (code.educationExemption && code.category !== 'EXEMPT') throw AppError.validation({ educationExemption: 'Only an exempt tax code can use the education exemption.' });
}

export async function createTaxCode(ctx: ServiceContext, data: CreateTaxCodeData): Promise<TaxCodeDTO> {
  const f = await financeCtx(ctx);
  checkDetails(data);
  const id = randomUUID();
  await withTransaction(async (db) => {
    await TaxCode.create(
      [{ _id: id, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, code: data.code, name: data.name, category: data.category, rateBps: data.rateBps, hsnSac: data.hsnSac ?? null, unit: data.unit ?? null, reason: data.reason ?? null, educationExemption: data.educationExemption ?? null, note: data.note ?? TAX_EXAMPLE_NOTE, createdBy: ctx.userId }],
      { session: db },
    ).catch(onDuplicate('code', () => new AppError('FINANCE_CODE_TAKEN', 'This tax code is already in use.', { fields: { code: 'This tax code is already in use.' } })));
    await auditFinance(f, db, { action: 'tax_code.created', entityType: 'tax_code', entityId: id, after: { code: data.code, category: data.category, rateBps: data.rateBps, hsnSac: data.hsnSac ?? null } });
  });
  return (await toDTOs(ctx, f, [await load(f, id)]))[0]!;
}

/** The kind and the starting rate never change (old bills point at them): a new rate is added from a date. A code no longer wanted is ended. */
export async function updateTaxCode(ctx: ServiceContext, id: string, data: UpdateTaxCodeData): Promise<TaxCodeDTO> {
  const f = await financeCtx(ctx);
  const before = await load(f, id);
  const patch = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  checkDetails({ ...before, ...patch });
  await withTransaction(async (db) => {
    await TaxCode.updateOne({ _id: id, tenantId: f.tenantId }, { $set: { ...patch, updatedBy: ctx.userId } }, { session: db });
    await auditFinance(f, db, { action: 'tax_code.updated', entityType: 'tax_code', entityId: id, before: Object.fromEntries(Object.keys(patch).map((k) => [k, (before as unknown as Record<string, unknown>)[k] ?? null])), after: patch });
  });
  return (await toDTOs(ctx, f, [await load(f, id)]))[0]!;
}

const percent = (bps: number) => `${bps / 100}%`;

/**
 * A new rate from a date. Bills already issued keep the rate they were made with, and a bill dated before that day still uses the old one.
 * `preview` only says what would change. A rate that has not started yet can be corrected by sending the same date again.
 */
export async function addRate(ctx: ServiceContext, id: string, data: AddGstRateData): Promise<AddGstRateDTO> {
  const f = await financeCtx(ctx);
  const code = await load(f, id);
  if (code.category !== 'TAXABLE') throw AppError.validation({ rateBps: 'Only a taxable tax code has a rate. Make a new tax code instead.' });
  const t = { tenantId: f.tenantId, legalEntityId: f.legalEntityId, taxCodeId: id };
  const versions = await GstRateVersion.find(t).sort({ effectiveFrom: -1 }).lean<GstRateVersionDoc[]>();
  const same = versions.find((v) => v.effectiveFrom === data.effectiveFrom);
  if (same && data.effectiveFrom <= (await todayFor(ctx))) throw new AppError('CONFLICT', 'This tax code already has a new rate from this date, and it has started.', { fields: { effectiveFrom: 'A rate already started on this date.' } });
  const old = rateOn({ rates: new Map([[id, versions.filter((v) => v !== same)]]) }, code, data.effectiveFrom);
  if (old === data.rateBps) throw AppError.validation({ rateBps: `The rate is already ${percent(old)} on that date.` });

  if (!data.preview) {
    await withTransaction(async (db) => {
      if (same) await GstRateVersion.updateOne({ _id: same._id, tenantId: f.tenantId }, { $set: { rateBps: data.rateBps } }, { session: db });
      else await GstRateVersion.create([{ ...t, schoolId: f.schoolId, rateBps: data.rateBps, effectiveFrom: data.effectiveFrom, createdBy: ctx.userId }], { session: db }).catch(onDuplicate('effectiveFrom', () => new AppError('CONFLICT', 'This tax code already has a new rate from this date.')));
      await auditFinance(f, db, { action: 'tax_code.rate_added', entityType: 'tax_code', entityId: id, before: { rateBps: same?.rateBps ?? old }, after: { rateBps: data.rateBps, effectiveFrom: data.effectiveFrom } });
    });
  }
  const next = [...versions.filter((v) => v !== same), { taxCodeId: id, rateBps: data.rateBps, effectiveFrom: data.effectiveFrom } as GstRateVersionDoc];
  return {
    taxCodeId: id, rates: ratesOf(code, next), affected: (await taxCodeUses(f)).filter((u) => u.taxCodeId === id).map((u) => ({ id: u.id, label: u.label })),
    message: `${code.name} ${data.preview ? 'will change' : 'changes'} from ${percent(old)} to ${percent(data.rateBps)} on ${data.effectiveFrom}. Bills already issued stay as they are.`,
  };
}
