import type { CreditState, GstFileDocType, GstHeads, MatchAction, MatchResult } from '@shared';
import { daysBetween } from '../../core/dates';
import { fyCodeFor } from '../finance/core/context';
import { aboveHeads, claimLeft, decidedClaim, HEADS, NO_GST, sumHeads, totalOf } from './tax';
import type { GstInwardLine } from './sources';

/**
 * Compares the school's purchases with the government's list, bill by bill. A pure function: nothing is stored, so a new purchase or a new
 * file is compared the moment it is there, in every month at once, and the answer can never be out of date.
 *
 * Two bills are the same when the school's GST number, the vendor's GST number, the bill number and the financial year agree. Anything less
 * is only a suggestion, and a person must confirm it. Being in the file is proof, not permission: it never changes a claim decision.
 */

/** Up to ₹1 apart is rounding. */
const TOLERANCE = 100;
const near = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE;

/**
 * A bill number without spaces, dashes, slashes and leading zeros: `INV-007` and `inv/7` are both `INV7`. Two numbers next to each other
 * stay apart (`1-23` is not `12-3`), so different bills never look the same.
 */
export function billNorm(number: string | null | undefined): string | null {
  const parts = (number ?? '').toUpperCase().match(/[A-Z]+|[0-9]+/g);
  if (!parts) return null;
  const clean = parts.map((p) => (/^[0-9]/.test(p) ? p.replace(/^0+(?=.)/, '') : p));
  return clean.reduce((out, p, i) => out + (i > 0 && /[0-9]$/.test(clean[i - 1]!) && /^[0-9]/.test(p) ? '-' : '') + p, '');
}

/** One letter or digit wrong, missing or extra, or two next to each other swapped. */
function oneSlip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

/** How alike two bill numbers are: 0 is closest, null is not alike. `SE/2026/117` and `117` are; so are `117` and `171`. */
function likeness(a: string | null, b: string | null): { rank: number; why: string } | null {
  if (!a || !b) return { rank: 2, why: 'Same vendor and same amount, but our purchase has no bill number.' };
  if (a === b) return { rank: 0, why: 'Same bill number and same amount, but the year or the vendor\'s GST number is different.' };
  const last = (s: string) => /([0-9]+)[A-Z]*$/.exec(s)?.[1];
  if (a.replace(/-/g, '') === b.replace(/-/g, '') || (last(a) && last(a) === last(b))) return { rank: 0, why: 'Same vendor and same amount, and the bill numbers end the same way.' };
  return oneSlip(a, b) ? { rank: 1, why: 'Same vendor and same amount, and the bill numbers are almost the same.' } : null;
}

const GST_YEAR_START = 4;
const keyOf = (gstin: string, vendorGstin: string, norm: string, date: string) => `${gstin}|${vendorGstin}|${norm}|${fyCodeFor(date, GST_YEAR_START)}`;

export interface FileRow extends GstHeads {
  _id: string;
  gstin: string;
  month: string;
  vendorGstin: string;
  vendorName: string | null;
  type: GstFileDocType;
  number: string;
  date: string;
  taxableValuePaise: number;
  creditAllowed: boolean;
  creditNote: string | null;
}
export interface Decision {
  docKey: string;
  action: MatchAction;
  purchaseRef: string | null;
  ourTaxPaise: number | null;
  theirTaxPaise: number | null;
}

/** Our side: every line with the same vendor bill, even when it was entered as two expenses. Entered twice by mistake, it shows as double. */
export interface OurBill extends GstHeads {
  key: string | null;
  refs: string[];
  gstin: string | null;
  vendorGstin: string | null;
  vendorName: string | null;
  number: string | null;
  date: string;
  month: string;
  taxableValuePaise: number;
  taxPaise: number;
  lines: GstInwardLine[];
}
export interface TheirBill extends GstHeads {
  docKey: string;
  documentId: string;
  gstin: string;
  vendorGstin: string;
  vendorName: string | null;
  type: GstFileDocType;
  number: string;
  date: string;
  month: string;
  taxableValuePaise: number;
  taxPaise: number;
  creditAllowed: boolean;
  creditNote: string | null;
}
export interface ComparedBill<D extends Decision = Decision> {
  key: string;
  gstin: string | null;
  month: string;
  result: MatchResult;
  needsCheck: boolean;
  ours: OurBill | null;
  theirs: TheirBill | null;
  differencePaise: number;
  possible: { ours: OurBill; why: string } | null;
  /** What a person decided about it: the same bill, the accepted difference, or not ours. */
  decision: D | null;
  credit: GstHeads & { state: CreditState; month: string | null };
}

export const refOf = (l: Pick<GstInwardLine, 'sourceType' | 'sourceId'>) => `${l.sourceType}:${l.sourceId}`;
const lineTax = (list: GstHeads[]) => {
  const heads = sumHeads(list);
  return { ...heads, taxPaise: totalOf(heads) };
};

function groupBy<T>(rows: T[], key: (row: T) => string): T[][] {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(key(r), [...(out.get(key(r)) ?? []), r]);
  return [...out.values()];
}

function ourBills(lines: GstInwardLine[]): OurBill[] {
  const keyFor = (l: GstInwardLine) => {
    const norm = billNorm(l.vendorBillNumber);
    return l.gstin && l.vendorGstin && norm ? keyOf(l.gstin, l.vendorGstin, norm, l.date) : null;
  };
  return groupBy(lines, (l) => keyFor(l) ?? refOf(l)).map((group) => {
    const first = group[0]!;
    const date = group.map((l) => l.date).sort().at(-1)!;
    return { key: keyFor(first), refs: [...new Set(group.map(refOf))], gstin: first.gstin, vendorGstin: first.vendorGstin, vendorName: first.vendorName, number: first.vendorBillNumber, date, month: date.slice(0, 7), taxableValuePaise: group.reduce((s, l) => s + l.taxableValuePaise, 0), ...lineTax(group), lines: group };
  });
}

/** The portal may write one bill as a row per rate, so rows with the same number are one bill. A credit note is never a purchase. */
function theirBills(rows: FileRow[]): TheirBill[] {
  const keyFor = (r: FileRow) => `${keyOf(r.gstin, r.vendorGstin, billNorm(r.number) ?? r.number.toUpperCase(), r.date)}${r.type === 'CREDIT_NOTE' ? '|CN' : ''}`;
  return groupBy(rows, keyFor).map((group) => {
    const first = group[0]!;
    return {
      docKey: keyFor(first), documentId: first._id, gstin: first.gstin, vendorGstin: first.vendorGstin, vendorName: group.find((r) => r.vendorName)?.vendorName ?? null, type: first.type, number: first.number, date: first.date, month: group.map((r) => r.month).sort().at(-1)!,
      taxableValuePaise: group.reduce((s, r) => s + r.taxableValuePaise, 0), ...lineTax(group), creditAllowed: group.every((r) => r.creditAllowed), creditNote: group.find((r) => r.creditNote)?.creditNote ?? null,
    };
  });
}

function creditOf(ours: OurBill | null, theirs: TheirBill | null, agreed: boolean, month: string): ComparedBill['credit'] {
  const none = (state: CreditState) => ({ ...NO_GST, state, month: null });
  if (!ours) return none('NOT_CLAIMED');
  const claim = sumHeads(ours.lines.map(claimLeft));
  if (totalOf(claim) === 0) return none(ours.lines.some((l) => l.itcStatus === 'NEEDS_REVIEW') ? 'NOT_DECIDED' : 'NOT_CLAIMED');
  const ready = theirs !== null && agreed && theirs.creditAllowed && ours.lines.every((l) => l.posted || totalOf(decidedClaim(l)) === 0);
  return { ...claim, state: ready ? 'READY' : 'WAITING', month: ready ? month : null };
}

/** The claim is more than the government shows, beyond rounding. */
export const claimAbove = (ours: OurBill, theirs: TheirBill): GstHeads => {
  const over = aboveHeads(sumHeads(ours.lines.map(claimLeft)), theirs);
  return HEADS.some((h) => over[h] > TOLERANCE) ? over : NO_GST;
};

export function compareBills<D extends Decision>(lines: GstInwardLine[], rows: FileRow[], decisions: D[]): ComparedBill<D>[] {
  const ours = ourBills(lines);
  const theirs = theirBills(rows);
  const decided = (docKey: string, action: MatchAction) => decisions.find((d) => d.docKey === docKey && d.action === action) ?? null;
  const pairs = new Map<string, OurBill>();
  const taken = new Set<OurBill>();
  const pair = (t: TheirBill, o: OurBill | undefined) => {
    if (!o || taken.has(o) || pairs.has(t.docKey)) return;
    pairs.set(t.docKey, o);
    taken.add(o);
  };
  const byKey = new Map(ours.filter((o) => o.key).map((o) => [o.key!, o]));
  for (const t of theirs) pair(t, byKey.get(t.docKey));
  for (const t of theirs) {
    const same = decided(t.docKey, 'SAME_BILL');
    if (same) pair(t, ours.find((o) => o.gstin === t.gstin && o.refs.includes(same.purchaseRef!)));
  }

  // Suggestions: each purchase is offered once, to the government bill it looks most like.
  const refused = new Set(decisions.filter((d) => d.action === 'NOT_SAME_BILL').map((d) => `${d.docKey}>${d.purchaseRef}`));
  const candidates = theirs.filter((t) => !pairs.has(t.docKey) && t.type !== 'CREDIT_NOTE' && !decided(t.docKey, 'NOT_OURS')).flatMap((t) =>
    ours.filter((o) => !taken.has(o) && o.gstin === t.gstin && near(o.taxPaise, t.taxPaise) && near(o.taxableValuePaise, t.taxableValuePaise) && !o.refs.some((r) => refused.has(`${t.docKey}>${r}`))).flatMap((o) => {
      const alike = likeness(billNorm(o.number), billNorm(t.number));
      // Without the same vendor GST number, the bill number itself must be the same.
      const allowed = alike && (o.vendorGstin === t.vendorGstin || (billNorm(o.number) !== null && billNorm(o.number) === billNorm(t.number)));
      return allowed ? [{ t, o, why: alike.why, rank: alike.rank, days: Math.abs(daysBetween(o.date, t.date)) }] : [];
    }),
  );
  const possible = new Map<string, { ours: OurBill; why: string }>();
  const offered = new Set<OurBill>();
  for (const c of candidates.sort((a, b) => a.rank - b.rank || a.days - b.days || a.t.docKey.localeCompare(b.t.docKey))) {
    if (possible.has(c.t.docKey) || offered.has(c.o)) continue;
    possible.set(c.t.docKey, { ours: c.o, why: c.why });
    offered.add(c.o);
  }

  const out: ComparedBill<D>[] = theirs.map((t) => {
    const o = pairs.get(t.docKey) ?? null;
    if (!o) {
      const notOurs = decided(t.docKey, 'NOT_OURS');
      return { key: t.docKey, gstin: t.gstin, month: t.month, result: 'NOT_IN_BOOKS', needsCheck: !notOurs, ours: null, theirs: t, differencePaise: -t.taxPaise, possible: possible.get(t.docKey) ?? null, decision: notOurs, credit: creditOf(null, t, false, t.month) };
    }
    const month = o.month > t.month ? o.month : t.month;
    const same = HEADS.every((h) => near(o[h], t[h])) && near(o.taxPaise, t.taxPaise);
    const accepted = same ? null : decided(t.docKey, 'ACCEPT_DIFFERENCE');
    const agreed = same || (accepted !== null && accepted.ourTaxPaise === o.taxPaise && accepted.theirTaxPaise === t.taxPaise && totalOf(claimAbove(o, t)) === 0);
    const credit = creditOf(o, t, agreed, month);
    return { key: t.docKey, gstin: t.gstin, month, result: same ? 'MATCHED' : 'DIFFERENT', needsCheck: !agreed || (credit.state === 'WAITING' && !t.creditAllowed), ours: o, theirs: t, differencePaise: o.taxPaise - t.taxPaise, possible: null, decision: (agreed ? accepted : null) ?? decided(t.docKey, 'SAME_BILL'), credit };
  });
  for (const o of ours.filter((x) => !taken.has(x))) {
    const credit = creditOf(o, null, false, o.month);
    out.push({ key: o.key ?? o.refs[0]!, gstin: o.gstin, month: o.month, result: o.key ? 'NOT_IN_FILE' : 'NO_DETAILS', needsCheck: !o.key && credit.state === 'WAITING', ours: o, theirs: null, differencePaise: o.taxPaise, possible: null, decision: null, credit });
  }
  return out;
}
