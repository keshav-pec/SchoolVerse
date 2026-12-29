import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import {
  GST_RETURN_STATUSES, isApproved, MAX_GST_SERIES, TAX_EXAMPLE_NOTE, type CreateGstRegistrationData, type GstProfileDTO, type GstRegistrationDTO, type SaveGstProfileData, type TaxProfileDTO, type UpdateGstRegistrationData, type UpdateTaxProfileData,
} from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { auditFinance, financeCtx, fyCodeFor, stateCodeFor, stateNameFor, type FinanceCtx } from '../finance/core/context';
import { FinancialYear, LegalEntity, TaxCode } from '../finance/core/models';
import { Location, type LocationDoc } from '../locations/location.model';
import { todayFor } from '../staff/status';
import { registrationFor, runsOn } from './determine';
import { GstProfile, GstRegistration, GstReturn, type GstProfileDoc, type GstRegistrationDoc } from './models';
import { gstinUse, taxCodeUses } from './sources';

/**
 * GST Setup: three questions, and the school's GST numbers. The numbers are the truth: `determine` reads them by campus and date.
 * `finance_legal_entities.gstin` is only a copy of today's number, for screens that show one.
 */

const scopeOf = (f: FinanceCtx) => ({ tenantId: f.tenantId, legalEntityId: f.legalEntityId });
const loadRegistrations = (f: FinanceCtx, db?: ClientSession) => GstRegistration.find(scopeOf(f)).session(db ?? null).sort({ startDate: 1, seriesNo: 1 }).lean<GstRegistrationDoc[]>();
const loadProfile = (f: FinanceCtx, db?: ClientSession) => GstProfile.findOne(scopeOf(f)).session(db ?? null).lean<GstProfileDoc>();
/** Running today, or due to start. */
const notEnded = (r: GstRegistrationDoc, today: string) => !r.endDate || r.endDate > today;

const FILING_NOTE = 'SchoolVerse can prepare monthly returns only. Quarterly returns are not supported yet, so no returns or due dates are shown for this number.';

async function registrationDTOs(f: FinanceCtx, rows: GstRegistrationDoc[], today: string): Promise<GstRegistrationDTO[]> {
  return Promise.all(rows.map(async (r) => ({
    registrationId: r._id, gstin: r.gstin, stateCode: r.stateCode, stateName: stateNameFor(r.stateCode), startDate: r.startDate, endDate: r.endDate, locationIds: r.locationIds, filing: r.filing, returnsFrom: r.returnsFrom ?? null,
    filingNote: r.filing === 'QUARTERLY' ? FILING_NOTE : null, inUse: (await gstinUse(f, r.gstin)).count > 0, active: runsOn(r, today),
  })));
}

// ───────────────────────────────────────────────────────────── the answers, and what they lead to

const list = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

export async function getProfile(ctx: ServiceContext): Promise<GstProfileDTO> {
  const f = await financeCtx(ctx);
  const today = await todayFor(ctx);
  const [profile, registrations, campuses, uses, taxable] = await Promise.all([
    loadProfile(f), loadRegistrations(f), Location.find({ tenantId: f.tenantId, status: 'ACTIVE' }).lean<LocationDoc[]>(), taxCodeUses(f), TaxCode.find({ ...scopeOf(f), category: 'TAXABLE' }).select('_id').lean<{ _id: string }[]>(),
  ]);
  const { registered = null, sells = null, recognised = null } = profile ?? {};
  const running = registrations.filter((r) => runsOn(r, today));
  const missing: GstProfileDTO['missing'] = [];
  const need = (key: string, when: boolean, message: string) => void (when && missing.push({ key, message }));

  need('registered', registered === null, 'Say whether the school is registered for GST.');
  need('registered', registered === 'NOT_SURE', 'Ask the accountant whether the school is registered for GST.');
  need('sells', sells === null, 'Say what the school sells.');
  need('sells', sells === 'NOT_SURE', 'Ask the accountant whether the school sells anything that has GST, such as uniforms.');
  need('recognised', recognised === null, 'Say whether this is a recognised school (pre-school to Class XII).');
  need('recognised', recognised === 'NOT_SURE', 'Find out whether this is a recognised school. Only a recognised school can use the education exemption.');
  need('gst_number', registered === 'YES' && running.length === 0, 'Add the school\'s GST number. No GST number is running today.');
  need('taxable_unregistered', registered === 'NO' && sells === 'ALSO_TAXABLE', 'The school sells things that have GST, but has no GST number. Ask the accountant whether it must register. Until then, those things can\'t be billed.');
  need('not_recognised', recognised === 'NO' && sells === 'EXEMPT_ONLY', 'You said the school sells only exempt education, but the exemption is only for recognised schools. Check with the accountant.');
  const taxed = new Set(taxable.map((c) => c._id));
  const withGst = uses.filter((u) => u.taxCodeId && taxed.has(u.taxCodeId));
  need('taxable_fees', sells === 'EXEMPT_ONLY' && withGst.length > 0, `You said the school sells only exempt education, but these have GST: ${list(withGst.map((u) => u.label))}.`);

  const notes = campuses.flatMap((c) => {
    const reg = registrationFor({ registrations }, c._id, today);
    const state = stateCodeFor(c.address?.state);
    return reg && state && state !== reg.stateCode ? [`${c.displayName} is in ${stateNameFor(state)}, but uses the ${stateNameFor(reg.stateCode)} GST number. Ask the accountant whether it needs its own.`] : [];
  });
  if (running.some((r) => r.filing === 'QUARTERLY')) notes.push(FILING_NOTE);

  const result = missing.length > 0 ? 'NEEDS_REVIEW' : registered === 'YES' ? 'ACTIVE' : 'NOT_NEEDED';
  const answered = registered !== null || sells !== null || recognised !== null;
  return {
    registered, sells, recognised, note: profile?.note ?? null, reviewedOn: profile?.reviewedOn ?? null, result,
    headline: result === 'ACTIVE' ? 'GST is set up.' : result === 'NOT_NEEDED' ? 'GST returns are not needed. The school is not registered, and it sells only exempt education.' : answered ? `GST setup has ${missing.length} thing${missing.length === 1 ? '' : 's'} to finish.` : 'GST setup is not done yet.',
    missing, notes, returnsOn: registered === 'YES' && running.some((r) => r.filing === 'MONTHLY'), registrations: await registrationDTOs(f, registrations, today),
  };
}

async function writeProfile(f: FinanceCtx, db: ClientSession, patch: Partial<Pick<GstProfileDoc, 'registered' | 'sells' | 'recognised' | 'note' | 'reviewedOn' | 'reviewedBy'>>) {
  const before = await loadProfile(f, db);
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  if (keys.every((k) => (before?.[k] ?? null) === (patch[k] ?? null))) return;
  await GstProfile.updateOne(scopeOf(f), { $set: { ...patch, updatedBy: f.userId }, $setOnInsert: { _id: before?._id ?? randomUUID(), schoolId: f.schoolId, createdBy: f.userId } }, { upsert: true, session: db });
  await auditFinance(f, db, { action: 'gst_profile.changed', entityType: 'gst_profile', entityId: f.legalEntityId, before: Object.fromEntries(keys.map((k) => [k, before?.[k] ?? null])), after: patch });
}

export async function saveProfile(ctx: ServiceContext, data: SaveGstProfileData): Promise<GstProfileDTO> {
  const f = await financeCtx(ctx);
  const today = await todayFor(ctx);
  await withTransaction(async (db) => {
    if (data.registered !== 'YES' && (await loadRegistrations(f, db)).some((r) => notEnded(r, today))) throw AppError.validation({ registered: 'The school still has a GST number. End that number first.' });
    await writeProfile(f, db, { registered: data.registered, sells: data.sells, recognised: data.recognised, note: data.note ?? null, reviewedOn: data.reviewedOn ?? today, reviewedBy: ctx.userId });
  });
  return getProfile(ctx);
}

// ───────────────────────────────────────────────────────────── GST numbers

const overlap = (a: Pick<GstRegistrationDoc, 'startDate' | 'endDate'>, b: Pick<GstRegistrationDoc, 'startDate' | 'endDate'>) => a.startDate <= (b.endDate ?? '9999-12-31') && b.startDate <= (a.endDate ?? '9999-12-31');
type Wanted = Pick<GstRegistrationDoc, 'gstin' | 'startDate' | 'endDate' | 'locationIds'>;

/** A campus has one GST number on any date, in its own state. A number with no campuses covers every campus that has none of its own. */
async function checkNumber(f: FinanceCtx, db: ClientSession, wanted: Wanted, others: GstRegistrationDoc[], givenState?: string) {
  const state = wanted.gstin.slice(0, 2);
  const stateName = stateNameFor(state);
  if (!stateName) throw AppError.validation({ gstin: `This GSTIN starts with ${state}, which is not a state code.` });
  if (givenState && givenState !== state) throw AppError.validation({ gstin: `This GSTIN starts with ${state} (${stateName}), but the state you chose is ${stateNameFor(givenState) ?? givenState}.` });
  if (wanted.endDate && wanted.endDate < wanted.startDate) throw AppError.validation({ endDate: 'The last day can\'t be before the first day.' });

  const campuses = new Map((await Location.find({ tenantId: f.tenantId, _id: { $in: wanted.locationIds } }).session(db).lean<LocationDoc[]>()).map((l) => [l._id, l]));
  if (wanted.locationIds.some((id) => !campuses.has(id))) throw AppError.notFound('Location not found.');
  if (wanted.locationIds.length === 0 && f.entity.stateCode && f.entity.stateCode !== state) {
    throw AppError.validation({ gstin: `This GSTIN starts with ${state} (${stateName}), but the school's state is ${stateNameFor(f.entity.stateCode) ?? f.entity.stateCode}. Check the number, or choose the campuses in ${stateName}.` });
  }
  for (const campus of campuses.values()) {
    const at = stateCodeFor(campus.address?.state);
    if (at && at !== state) throw AppError.validation({ locationIds: `${campus.displayName} is in ${stateNameFor(at)}, but this GST number is for ${stateName}.` });
  }

  for (const o of others.filter((r) => overlap(r, wanted))) {
    if (o.gstin === wanted.gstin) throw new AppError('GST_NUMBER_OVERLAP', 'This GST number is already added for these dates.', { fields: { gstin: 'This GST number is already added.' } });
    if (o.locationIds.length === 0 && wanted.locationIds.length === 0) throw new AppError('GST_NUMBER_OVERLAP', `${o.gstin} already covers every campus. Choose the campuses that use the new number.`, { fields: { locationIds: 'Choose the campuses that use this number.' } });
    const both = wanted.locationIds.filter((id) => o.locationIds.includes(id));
    if (both.length > 0) throw new AppError('GST_NUMBER_OVERLAP', `${list(both.map((id) => campuses.get(id)!.displayName))} already has the GST number ${o.gstin} on these dates. End that one first.`, { fields: { locationIds: 'A campus can have one GST number at a time.' } });
  }
}

/** Keeps the copy on the legal entity right. It also makes two people changing GST numbers at the same moment take turns. */
async function syncEntity(f: FinanceCtx, db: ClientSession, today: string) {
  const live = (await loadRegistrations(f, db)).filter((r) => notEnded(r, today));
  const current = live.find((r) => r.stateCode === f.entity.stateCode && runsOn(r, today)) ?? live.find((r) => runsOn(r, today)) ?? live[0];
  await LegalEntity.updateOne({ _id: f.legalEntityId, tenantId: f.tenantId }, { $set: { gstin: current?.gstin ?? null, gstRegistered: Boolean(current), stateCode: f.entity.stateCode ?? current?.stateCode ?? null, updatedBy: f.userId } }, { session: db });
}

/** Like the older tax profile, the log keeps the last four characters only. */
const forAudit = (r: Partial<GstRegistrationDoc>) => ({ gstinLast4: r.gstin?.slice(-4), startDate: r.startDate, endDate: r.endDate ?? null, locationIds: r.locationIds, filing: r.filing, returnsFrom: r.returnsFrom });

async function insertNumber(f: FinanceCtx, db: ClientSession, today: string, data: Omit<CreateGstRegistrationData, 'endDate'> & { endDate?: string | null | undefined }): Promise<string> {
  await syncEntity(f, db, today);
  const all = await loadRegistrations(f, db);
  const row = { gstin: data.gstin, startDate: data.startDate, endDate: data.endDate ?? null, locationIds: [...new Set(data.locationIds)], filing: data.filing };
  await checkNumber(f, db, row, all, data.stateCode);
  const seriesNo = all.find((r) => r.gstin === data.gstin)?.seriesNo ?? Math.max(0, ...all.map((r) => r.seriesNo)) + 1;
  if (seriesNo > MAX_GST_SERIES) throw AppError.validation({ gstin: `SchoolVerse can keep ${MAX_GST_SERIES} GST numbers for a school.` });
  const id = randomUUID();
  await GstRegistration.create([{ _id: id, ...scopeOf(f), schoolId: f.schoolId, ...row, stateCode: data.gstin.slice(0, 2), seriesNo, createdBy: f.userId, updatedBy: f.userId }], { session: db });
  await auditFinance(f, db, { action: 'gst_number.added', entityType: 'gst_registration', entityId: id, after: forAudit(row) });
  await writeProfile(f, db, { registered: 'YES' });
  await syncEntity(f, db, today);
  return id;
}

async function changeNumber(f: FinanceCtx, db: ClientSession, today: string, id: string, patch: UpdateGstRegistrationData & { endDate?: string | undefined }) {
  await syncEntity(f, db, today);
  const all = await loadRegistrations(f, db);
  const before = all.find((r) => r._id === id);
  if (!before) throw AppError.notFound('GST number not found.');
  const { stateCode, ...changes } = patch;
  const next = { ...before, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) } as GstRegistrationDoc;
  next.locationIds = [...new Set(next.locationIds)];
  next.stateCode = next.gstin.slice(0, 2);
  const use = await gstinUse(f, before.gstin);
  if (use.count > 0) {
    if (next.gstin !== before.gstin) throw new AppError('FINANCE_RECORD_LOCKED', 'This GST number is already on bills, so it can\'t be changed. End it and add the right one.');
    if (patch.startDate && use.firstDate && patch.startDate > use.firstDate) throw AppError.validation({ startDate: `This number is already on a bill dated ${use.firstDate}, so it can't start later.` });
    if (patch.endDate && use.lastDate && patch.endDate < use.lastDate) throw AppError.validation({ endDate: `This number is on a bill dated ${use.lastDate}. Choose that day or a later one.` });
  }
  if (['gstin', 'startDate', 'filing', 'returnsFrom'].some((k) => next[k as 'gstin'] !== (before[k as 'gstin'] ?? null)) && (await GstReturn.exists({ ...scopeOf(f), gstin: before.gstin, status: { $in: GST_RETURN_STATUSES.filter(isApproved) } }).session(db))) {
    throw new AppError('GST_RETURN_LOCKED', 'A GST return of this number is already approved, so its first month, start date and filing can\'t change.');
  }
  await checkNumber(f, db, next, all.filter((r) => r._id !== id), stateCode);
  await GstRegistration.updateOne({ _id: id, tenantId: f.tenantId }, { $set: { gstin: next.gstin, stateCode: next.stateCode, startDate: next.startDate, endDate: next.endDate, locationIds: next.locationIds, filing: next.filing, returnsFrom: next.returnsFrom ?? null, updatedBy: f.userId } }, { session: db });
  await auditFinance(f, db, { action: patch.endDate ? 'gst_number.ended' : 'gst_number.changed', entityType: 'gst_registration', entityId: id, before: forAudit(before), after: forAudit(next) });
  await syncEntity(f, db, today);
}

async function oneNumber(ctx: ServiceContext, f: FinanceCtx, id: string): Promise<GstRegistrationDTO> {
  const row = (await loadRegistrations(f)).filter((r) => r._id === id);
  return (await registrationDTOs(f, row, await todayFor(ctx)))[0]!;
}

export async function listRegistrations(ctx: ServiceContext): Promise<GstRegistrationDTO[]> {
  const f = await financeCtx(ctx);
  return registrationDTOs(f, await loadRegistrations(f), await todayFor(ctx));
}

export async function createRegistration(ctx: ServiceContext, data: CreateGstRegistrationData): Promise<GstRegistrationDTO> {
  const f = await financeCtx(ctx);
  const today = await todayFor(ctx);
  return oneNumber(ctx, f, await withTransaction((db) => insertNumber(f, db, today, data)));
}

export async function updateRegistration(ctx: ServiceContext, id: string, data: UpdateGstRegistrationData): Promise<GstRegistrationDTO> {
  const f = await financeCtx(ctx);
  const today = await todayFor(ctx);
  await withTransaction((db) => changeNumber(f, db, today, id, data));
  return oneNumber(ctx, f, id);
}

/** The number stays on file. Bills dated after its last day no longer use it. */
export async function endRegistration(ctx: ServiceContext, id: string, endDate: string): Promise<GstRegistrationDTO> {
  const f = await financeCtx(ctx);
  const today = await todayFor(ctx);
  await withTransaction((db) => changeNumber(f, db, today, id, { endDate }));
  return oneNumber(ctx, f, id);
}

// ───────────────────────────────────────────────────────────── the older "School & Tax" screen (GET/PATCH /finance/tax-profile)

export async function getTaxProfile(ctx: ServiceContext): Promise<TaxProfileDTO> {
  const { entity } = await financeCtx(ctx);
  return { gstRegistered: entity.gstRegistered, gstin: entity.gstin, stateCode: entity.stateCode, stateName: stateNameFor(entity.stateCode), note: TAX_EXAMPLE_NOTE };
}

/** One switch and one number, for the whole school. It writes the same GST numbers as GST Setup, so the two can never disagree. */
export async function updateTaxProfile(ctx: ServiceContext, data: UpdateTaxProfileData): Promise<TaxProfileDTO> {
  const f = await financeCtx(ctx);
  const today = await todayFor(ctx);
  const firstYear = await FinancialYear.findOne(scopeOf(f)).sort({ startDate: 1 }).select('startDate').lean<{ startDate: string }>();
  const startDate = firstYear?.startDate ?? `${fyCodeFor(today, f.entity.fyStartMonth).slice(0, 4)}-${String(f.entity.fyStartMonth).padStart(2, '0')}-01`;
  await withTransaction(async (db) => {
    let g = f; // `f` stays as it was read, because a transaction may run again
    const live = (await loadRegistrations(f, db)).filter((r) => notEnded(r, today));
    const current = live.find((r) => r.gstin === f.entity.gstin) ?? live[0];
    const wantsNumber = data.gstRegistered ?? Boolean(current);
    if (data.stateCode !== undefined && data.stateCode !== f.entity.stateCode) {
      const gstin = data.gstin ?? (wantsNumber ? current?.gstin : null);
      if (gstin && data.stateCode && gstin.slice(0, 2) !== data.stateCode) throw AppError.validation({ gstin: `This GSTIN starts with ${gstin.slice(0, 2)}, but the school's state code is ${data.stateCode}.` });
      await LegalEntity.updateOne({ _id: f.legalEntityId, tenantId: f.tenantId }, { $set: { stateCode: data.stateCode, updatedBy: ctx.userId } }, { session: db });
      await auditFinance(f, db, { action: 'tax_profile.changed', entityType: 'legal_entity', entityId: f.legalEntityId, before: { stateCode: f.entity.stateCode }, after: { stateCode: data.stateCode } });
      g = { ...f, entity: { ...f.entity, stateCode: data.stateCode } };
    }
    if (!wantsNumber) {
      for (const r of live) {
        const { lastDate } = await gstinUse(f, r.gstin);
        await changeNumber(g, db, today, r._id, { endDate: [today, r.startDate, lastDate ?? ''].sort().at(-1)! });
      }
      if (data.gstRegistered === false) await writeProfile(g, db, { registered: 'NO' });
      return;
    }
    if (!current) {
      if (!data.gstin) throw AppError.validation({ gstin: 'Enter the GSTIN of a GST-registered school.' });
      await insertNumber(g, db, today, { gstin: data.gstin, startDate, locationIds: [], filing: 'MONTHLY' });
    } else if (data.gstin && data.gstin !== current.gstin) await changeNumber(g, db, today, current._id, { gstin: data.gstin });
  });
  return getTaxProfile(ctx);
}
