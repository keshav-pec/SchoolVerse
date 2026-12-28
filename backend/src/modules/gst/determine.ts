import type { ClientSession } from 'mongoose';
import { stateTaxLabel, type GstAmounts, type GstDeterminationDTO, type GstSourceKind, type PriceMode, type TaxCategory } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { financeCtx, type FinanceCtx } from '../finance/core/context';
import { TaxCode, type TaxCodeDoc } from '../finance/core/models';
import { GstProfile, GstRateVersion, GstRegistration, type GstProfileDoc, type GstRateVersionDoc, type GstRegistrationDoc } from './models';
import { calculateTax } from './tax';

/**
 * "What GST applies here, and why?" Every bill line and every purchase gets its GST from here. It saves nothing, and the same input
 * always gives the same answer. A fact that is missing gives NEEDS_REVIEW or BLOCKED, never a quiet 0%.
 *
 * `loadGstBook` reads the school's setup once; `determineWith` is a pure function over it, so a run of 2,000 bills reads the setup once.
 */
export interface GstBook {
  profile: GstProfileDoc | null;
  registrations: GstRegistrationDoc[];
  codes: Map<string, TaxCodeDoc>;
  /** Later rates of each tax code, newest first. */
  rates: Map<string, GstRateVersionDoc[]>;
  /** The legal entity's state, used when a campus has no GST number. */
  homeState: string | null;
}

export async function loadGstBook(f: FinanceCtx, db?: ClientSession): Promise<GstBook> {
  const t = { tenantId: f.tenantId, legalEntityId: f.legalEntityId };
  const [profile, registrations, codes, versions] = await Promise.all([
    GstProfile.findOne(t).session(db ?? null).lean<GstProfileDoc>(),
    GstRegistration.find(t).session(db ?? null).sort({ startDate: 1 }).lean<GstRegistrationDoc[]>(),
    TaxCode.find(t).session(db ?? null).lean<TaxCodeDoc[]>(),
    GstRateVersion.find(t).session(db ?? null).sort({ effectiveFrom: -1 }).lean<GstRateVersionDoc[]>(),
  ]);
  const rates = new Map<string, GstRateVersionDoc[]>();
  for (const v of versions) rates.set(v.taxCodeId, [...(rates.get(v.taxCodeId) ?? []), v]);
  return { profile, registrations, codes: new Map(codes.map((c) => [c._id, c])), rates, homeState: f.entity.stateCode };
}

export const runsOn = (r: Pick<GstRegistrationDoc, 'startDate' | 'endDate'>, date: string) => r.startDate <= date && (!r.endDate || r.endDate >= date);

/** The GST number of a campus on a date: its own number first, else the one that covers every other campus. */
export function registrationFor(book: Pick<GstBook, 'registrations'>, locationId: string, date: string): GstRegistrationDoc | null {
  const running = book.registrations.filter((r) => runsOn(r, date));
  return running.find((r) => r.locationIds.includes(locationId)) ?? running.find((r) => r.locationIds.length === 0) ?? null;
}

/** The rate a tax code has on a date. */
export const rateOn = (book: Pick<GstBook, 'rates'>, code: Pick<TaxCodeDoc, '_id' | 'rateBps'>, date: string) => (book.rates.get(code._id) ?? []).find((v) => v.effectiveFrom <= date)?.rateBps ?? code.rateBps;

export const isEducationExemption = (code: Pick<TaxCodeDoc, 'category' | 'educationExemption'>) => code.category === 'EXEMPT' && code.educationExemption !== false;

export interface GstInput {
  /** SALE: something the school charges for. PURCHASE: a vendor's bill or an expense. */
  source: GstSourceKind;
  date: string;
  locationId: string;
  /** A sale: the tax code of the thing sold. */
  taxCodeId?: string | null | undefined;
  /** A purchase: the rate printed on the vendor's bill. */
  rateBps?: number | undefined;
  /** After any discount. */
  amountPaise: number;
  priceMode?: PriceMode | undefined;
  /** The other side's state and GST number. A sale without them is in the school's own state, as every student bill is. */
  otherStateCode?: string | null | undefined;
  otherGstin?: string | null | undefined;
}

const percent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
const KIND_REASON: Record<Exclude<TaxCategory, 'TAXABLE'>, string> = { EXEMPT: 'No GST. This is exempt.', NIL_RATED: 'GST applies, but the rate is 0%.', OUT_OF_SCOPE: 'GST does not apply to this.' };
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function amountsOf(input: GstInput, rateBps: number, intraState: boolean): GstAmounts {
  const t = calculateTax({ amountPaise: input.amountPaise, priceMode: input.priceMode ?? 'EXCLUSIVE', rateBps, intraState });
  return { priceMode: t.priceMode, taxableValuePaise: t.taxableValuePaise, cgstPaise: t.cgstPaise, sgstPaise: t.sgstPaise, igstPaise: t.igstPaise, taxPaise: t.taxPaise, totalPaise: t.totalPaise, explanation: t.explanation };
}

const splitWords = (rateBps: number, intra: boolean, state: string | null) => (intra ? `${percent(rateBps)} GST, half CGST and half ${stateTaxLabel(state)}` : `${percent(rateBps)} IGST, because the other side is in another state`);

export function determineWith(book: GstBook, input: GstInput): GstDeterminationDTO {
  const registration = registrationFor(book, input.locationId, input.date);
  const gstin = registration?.gstin ?? null;
  const stateCode = registration?.stateCode ?? book.homeState;
  const otherState = input.otherGstin?.slice(0, 2) ?? input.otherStateCode ?? null;
  const base = { issue: null, kind: null, rateBps: null, amounts: null, hsnSac: null, unit: null, gstin, stateCode, canClaim: false } satisfies Partial<GstDeterminationDTO>;

  if (input.source === 'PURCHASE') {
    const rateBps = input.rateBps ?? 0;
    if (rateBps === 0) return { ...base, status: 'READY', rateBps, amounts: amountsOf(input, 0, true), reason: 'The vendor charged no GST on this.' };
    const intra = !otherState || !stateCode || otherState === stateCode;
    const answer = { ...base, kind: 'TAXABLE' as const, rateBps, amounts: amountsOf(input, rateBps, intra) };
    if (!gstin) return { ...answer, status: 'READY', reason: 'The school has no GST number for this campus, so the GST is added to the cost.' };
    if (!otherState) return { ...answer, status: 'NEEDS_REVIEW', issue: 'OTHER_STATE_UNKNOWN', reason: `The vendor's state is not known, so this is counted as the same state: ${splitWords(rateBps, true, stateCode)}.` };
    return { ...answer, status: 'READY', canClaim: Boolean(input.otherGstin), reason: input.otherGstin ? `${splitWords(rateBps, intra, stateCode)}.` : `${splitWords(rateBps, intra, stateCode)}. The vendor has no GST number, so this can't be claimed.` };
  }

  const code = input.taxCodeId ? book.codes.get(input.taxCodeId) : undefined;
  if (!code) return { ...base, status: 'NEEDS_REVIEW', issue: 'TAX_CODE_MISSING', reason: 'This has no tax code yet, so its GST is not known.' };
  const about = { ...base, kind: code.category, hsnSac: code.hsnSac, unit: code.unit ?? null };

  if (code.category !== 'TAXABLE') {
    const answer = { ...about, rateBps: 0, amounts: amountsOf(input, 0, true) };
    const reason = code.reason ? `No GST: ${sentence(code.reason)}` : KIND_REASON[code.category];
    if (!isEducationExemption(code)) return { ...answer, status: 'READY', reason };
    const recognised = book.profile?.recognised ?? null;
    if (recognised === 'NO') return { ...about, status: 'BLOCKED', issue: 'GST_EXEMPTION_NOT_ALLOWED', reason: 'The education exemption is only for recognised schools, and this school is marked as not recognised.' };
    if (recognised !== 'YES') return { ...answer, status: 'NEEDS_REVIEW', issue: 'SCHOOL_NOT_CONFIRMED', reason: `${reason} Confirm in GST Setup that the school is recognised.` };
    return { ...answer, status: 'READY', reason };
  }

  const rateBps = rateOn(book, code, input.date);
  if (!gstin) return { ...about, status: 'BLOCKED', rateBps, issue: 'GST_NUMBER_MISSING', reason: `${code.name} has GST, but the school has no GST number for this campus on ${input.date}. Add the GST number, or change the tax code.` };
  const intra = !otherState || otherState === stateCode;
  const answer = { ...about, rateBps, amounts: amountsOf(input, rateBps, intra) };
  const reason = `${splitWords(rateBps, intra, stateCode)}${code.reason ? `: ${sentence(code.reason)}` : '.'}`;
  if (!code.hsnSac) return { ...answer, status: 'NEEDS_REVIEW', issue: 'HSN_MISSING', reason: `${reason} The tax code has no HSN or SAC code yet.` };
  return { ...answer, status: 'READY', reason };
}

/** The same answer for one question at a time. */
export async function determine(ctx: ServiceContext, input: GstInput): Promise<GstDeterminationDTO> {
  return determineWith(await loadGstBook(await financeCtx(ctx)), input);
}

