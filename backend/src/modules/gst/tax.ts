import type { GstCreditUse, GstHeads, ItcStatus, PriceMode, TaxCalculationDTO } from '@shared';
import { formatMoney, percentOf, roundHalfUp } from '../finance/core/money';

/**
 * TAX-03. A pure function: the same input always gives the same answer, with no database and no clock.
 *
 *   EXCLUSIVE   the price is before tax:  tax = price × rate, the payer pays price + tax
 *   INCLUSIVE   the price already holds tax: taxable = price ÷ (1 + rate), tax is the rest
 *
 * Inside the school's state the tax splits into CGST and SGST, half each (an odd paisa goes to CGST). Between states it is IGST.
 * A discount must be taken off BEFORE this is called, because a discount lowers the taxable value.
 */
export interface TaxInput {
  amountPaise: number;
  priceMode: PriceMode;
  rateBps: number;
  intraState: boolean;
}

const rateText = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

export function calculateTax(input: TaxInput): TaxCalculationDTO {
  const { amountPaise, priceMode, rateBps, intraState } = input;
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 0) throw new Error('The amount must be a whole number of paise.');
  const taxable = priceMode === 'INCLUSIVE' ? roundHalfUp(amountPaise * 10_000, 10_000 + rateBps) : amountPaise;
  const tax = priceMode === 'INCLUSIVE' ? amountPaise - taxable : percentOf(amountPaise, rateBps);
  const total = priceMode === 'INCLUSIVE' ? amountPaise : amountPaise + tax;
  const sgst = intraState ? Math.floor(tax / 2) : 0;
  const cgst = intraState ? tax - sgst : 0;
  const igst = intraState ? 0 : tax;
  const explanation =
    rateBps === 0 ? `${formatMoney(amountPaise)} (no GST)` : priceMode === 'INCLUSIVE' ? `${formatMoney(amountPaise)} includes ${rateText(rateBps)} GST ${formatMoney(tax)} (${formatMoney(taxable)} + ${formatMoney(tax)})` : `${formatMoney(amountPaise)} + ${rateText(rateBps)} GST ${formatMoney(tax)} = ${formatMoney(total)}`;
  return { amountPaise, priceMode, rateBps, intraState, taxableValuePaise: taxable, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst, taxPaise: tax, totalPaise: total, explanation };
}

// ───────────────────────────────────────────────────────────── claiming GST back, head by head

export const NO_GST: GstHeads = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
export const HEADS = ['cgstPaise', 'sgstPaise', 'igstPaise'] as const;
export const totalOf = (h: GstHeads) => h.cgstPaise + h.sgstPaise + h.igstPaise;
const combine = (a: GstHeads, b: GstHeads, f: (x: number, y: number) => number): GstHeads => ({ cgstPaise: f(a.cgstPaise, b.cgstPaise), sgstPaise: f(a.sgstPaise, b.sgstPaise), igstPaise: f(a.igstPaise, b.igstPaise) });
export const addHeads = (a: GstHeads, b: GstHeads) => combine(a, b, (x, y) => x + y);
export const lessHeads = (a: GstHeads, b: GstHeads) => combine(a, b, (x, y) => x - y);
export const sumHeads = (list: GstHeads[]) => list.reduce(addHeads, NO_GST);
/** What `a` has above `b`, never below zero. */
export const aboveHeads = (a: GstHeads, b: GstHeads) => combine(a, b, (x, y) => Math.max(0, x - y));

export interface ClaimableLine extends GstHeads {
  itcStatus: ItcStatus;
  /** Claim Part only: how much of the line's GST is claimed. */
  claimPaise?: number | null | undefined;
  giveUps?: GstHeads[] | undefined;
}

/** What was decided: all of the line's GST, the chosen part (split like the line: half and half, or all IGST), or nothing. */
export function decidedClaim(line: ClaimableLine): GstHeads {
  if (line.itcStatus === 'ELIGIBLE') return { cgstPaise: line.cgstPaise, sgstPaise: line.sgstPaise, igstPaise: line.igstPaise };
  if (line.itcStatus !== 'PARTIAL') return NO_GST;
  const part = line.claimPaise ?? 0;
  if (line.igstPaise > 0) return { ...NO_GST, igstPaise: part };
  const sgstPaise = Math.floor(part / 2);
  return { cgstPaise: part - sgstPaise, sgstPaise, igstPaise: 0 };
}
/** What is still claimed, after anything given up. */
export const claimLeft = (line: ClaimableLine): GstHeads => lessHeads(decidedClaim(line), sumHeads(line.giveUps ?? []));

/**
 * Credit pays the tax owed in the legal order: IGST credit first (on IGST, then CGST, then SGST), then CGST credit on CGST and SGST credit
 * on SGST, and what is left of either on IGST. CGST credit never pays SGST, or the other way round.
 */
const ORDER = [['igstPaise', 'igstPaise'], ['igstPaise', 'cgstPaise'], ['igstPaise', 'sgstPaise'], ['cgstPaise', 'cgstPaise'], ['sgstPaise', 'sgstPaise'], ['cgstPaise', 'igstPaise'], ['sgstPaise', 'igstPaise']] as const;
export const HEAD_NAME = { cgstPaise: 'CGST', sgstPaise: 'SGST', igstPaise: 'IGST' } as const;

export function setOffSteps(owed: GstHeads, credit: GstHeads): { toPay: GstHeads; left: GstHeads; used: GstCreditUse[] } {
  const toPay = { ...owed };
  const left = { ...credit };
  const used: GstCreditUse[] = [];
  for (const [from, to] of ORDER) {
    const paise = Math.min(toPay[to], left[from]);
    if (paise <= 0) continue;
    toPay[to] -= paise;
    left[from] -= paise;
    used.push({ credit: HEAD_NAME[from], tax: HEAD_NAME[to], paise });
  }
  return { toPay, left, used };
}
export function setOff(owed: GstHeads, credit: GstHeads): { toPay: GstHeads; left: GstHeads } {
  const { toPay, left } = setOffSteps(owed, credit);
  return { toPay, left };
}
