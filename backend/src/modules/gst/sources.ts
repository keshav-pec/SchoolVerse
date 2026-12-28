import type { ItcStatus, TaxCategory } from '@shared';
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
}

/** One taxed or untaxed thing the school sold. `kind` is null on a line made before GST records were saved: use its tax code. */
export interface GstOutwardLine {
  /** -1 on a credit note. */
  sign: 1 | -1;
  taxCodeId: string | null;
  kind: TaxCategory | null;
  rateBps: number;
  hsnSac: string | null;
  taxableValuePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface GstInwardLine {
  lineId: string;
  sourceNumber: string;
  date: string;
  taxableValuePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  itcStatus: ItcStatus;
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
export const taxCodeUses = async (f: FinanceCtx) => (await Promise.all(all().map((s) => s.taxCodeUses?.(f) ?? []))).flat();

export async function gstinUse(f: FinanceCtx, gstin: string): Promise<GstUse> {
  const found = (await Promise.all(all().map((s) => s.gstinUse?.(f, gstin)))).filter((u): u is GstUse => !!u && u.count > 0);
  const dates = (key: 'firstDate' | 'lastDate') => found.map((u) => u[key]).filter((d): d is string => !!d).sort();
  return { count: found.reduce((n, u) => n + u.count, 0), firstDate: dates('firstDate')[0] ?? null, lastDate: dates('lastDate').at(-1) ?? null };
}
