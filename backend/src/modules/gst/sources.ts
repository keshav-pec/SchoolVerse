import type { GstHeads, ItcChoice, ItcStatus, TaxCategory } from '@shared';
import type { FinanceCtx } from '../finance/core/context';

/**
 * How GST reads bills and purchases without knowing what a student or a fee plan is. Finance registers one source per kind of record
 * (`finance/gst-sources.ts`), the same idea as `registerMatchSource` in banking.
 */

export interface GstRange {
  /** Leave both out for every date. */
  from?: string | undefined;
  to?: string | undefined;
  /** Null: every campus. */
  locationIds: string[] | null;
  /** Sales only: just the lines that have GST. They are few, so a check over every month stays quick. */
  taxedOnly?: boolean | undefined;
  /** Sales only: just the bills entered since then, whatever their date. For finding what was added to a month after its return. */
  madeAfter?: Date | undefined;
}

/** One numbered paper: a bill, credit note or debit note. The GST return lists the numbers used. */
export interface GstPaper {
  number: string;
  document: string;
  locationId: string;
  gstin: string | null;
}

/** One taxed or untaxed thing the school sold. `kind` is null on a line made before GST records were saved: use its tax code. */
export interface GstOutwardLine extends GstHeads {
  lineId: string;
  sourceType: string;
  /** The bill or note it is on. */
  sourceId: string;
  number: string;
  /** "Bill", "Credit note"… */
  document: string;
  locationId: string;
  date: string;
  description: string;
  /** -1 on a credit note. */
  sign: 1 | -1;
  taxCodeId: string | null;
  kind: TaxCategory | null;
  rateBps: number;
  hsnSac: string | null;
  unit: string | null;
  quantity: number;
  taxableValuePaise: number;
  taxPaise: number;
  /** The school's own GST number it was sold under. */
  gstin: string | null;
}

/** One line of a purchase. A purchase that was reversed or rejected is not listed. */
export interface GstInwardLine extends GstHeads {
  lineId: string;
  sourceType: string;
  sourceId: string;
  sourceNumber: string;
  description: string;
  locationId: string;
  date: string;
  rateBps: number;
  taxableValuePaise: number;
  taxPaise: number;
  itcStatus: ItcStatus;
  /** Claim Part only. */
  claimPaise: number | null;
  giveUps: GstHeads[];
  /** A person made the decision, not a default. */
  decidedByPerson: boolean;
  decisionReason: string | null;
  /** It is in the books. False while it waits for approval or for the claim decision. */
  posted: boolean;
  journalId: string | null;
  vendorId: string | null;
  vendorName: string | null;
  vendorGstin: string | null;
  vendorBillNumber: string | null;
  /** The school's own GST number it was bought under. */
  gstin: string | null;
  /** What its expense category usually does with GST. */
  categoryDefault: ItcChoice | null;
}

export interface TaxCodeUse {
  id: string;
  label: string;
  taxCodeId: string | null;
}

export interface GstUse {
  count: number;
  firstDate: string | null;
  lastDate: string | null;
}

export interface GstSource {
  type: string;
  outward?(f: FinanceCtx, range: GstRange): Promise<GstOutwardLine[]>;
  inward?(f: FinanceCtx, range: GstRange): Promise<GstInwardLine[]>;
  papers?(f: FinanceCtx, range: Pick<GstRange, 'from' | 'to'>): Promise<GstPaper[]>;
  /** Things that carry a tax code (fee types), active ones only. `taxCodeId` null: it still needs one. */
  taxCodeUses?(f: FinanceCtx): Promise<TaxCodeUse[]>;
  /** How often one of the school's own GST numbers was used, and between which dates. */
  gstinUse?(f: FinanceCtx, gstin: string): Promise<GstUse>;
}

const sources = new Map<string, GstSource>();
export const registerGstSource = (s: GstSource) => void sources.set(s.type, s);
const all = () => [...sources.values()];

export const outwardLines = async (f: FinanceCtx, range: GstRange) => (await Promise.all(all().map((s) => s.outward?.(f, range) ?? []))).flat();
export const inwardLines = async (f: FinanceCtx, range: GstRange) => (await Promise.all(all().map((s) => s.inward?.(f, range) ?? []))).flat();
export const issuedPapers = async (f: FinanceCtx, range: Pick<GstRange, 'from' | 'to'>) => (await Promise.all(all().map((s) => s.papers?.(f, range) ?? []))).flat();
export const taxCodeUses = async (f: FinanceCtx) => (await Promise.all(all().map((s) => s.taxCodeUses?.(f) ?? []))).flat();

export async function gstinUse(f: FinanceCtx, gstin: string): Promise<GstUse> {
  const found = (await Promise.all(all().map((s) => s.gstinUse?.(f, gstin)))).filter((u): u is GstUse => !!u && u.count > 0);
  const dates = (key: 'firstDate' | 'lastDate') => found.map((u) => u[key]).filter((d): d is string => !!d).sort();
  return { count: found.reduce((n, u) => n + u.count, 0), firstDate: dates('firstDate')[0] ?? null, lastDate: dates('lastDate').at(-1) ?? null };
}
