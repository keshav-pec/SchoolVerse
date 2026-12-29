import type { Gstr1Figures, Gstr3bFigures, GstHeads, GstReturnType } from '@shared';
import { isReported } from '@shared';
import { todayFor } from '../staff/status';
import { addMonths, monthKeyOf, monthRange, type FinanceCtx } from '../finance/core/context';
import { FinancialYear } from '../finance/core/models';
import { GstReportedRecord, GstReturn, GstReturnLine, GstReturnVersion, type GstRegistrationDoc, type GstReturnDoc, type GstReturnLineDoc, type GstReturnVersionDoc, type ReturnLine } from './models';
import { loadGstBook } from './determine';
import { isUnder, type GstNumberView } from './month';
import { billsOf, salesOf } from './purchases.service';
import { fingerprintOf, gstr1Figures, gstr3bFigures, NOTHING_CARRIED, type Carried } from './returns';
import { issuedPapers, type GstOutwardLine } from './sources';
import { addHeads, claimLeft, HEADS, lessHeads, NO_GST, totalOf } from './tax';

/**
 * Which records belong to which return. A bill goes into the return of its own month. When that return is already filed, it goes into the
 * first one that is not, marked "From an earlier month". So a filed return never changes, and nothing is left out or reported twice.
 *
 * Returns are filed in order, so there is always one first month that is still open. Months before it are read from their frozen versions,
 * and only bills entered after a version was made are looked for in them: an old school never has to be added up from its first bill.
 */
export interface ReturnBook {
  v: GstNumberView;
  /** The rows of this GST number. One that was ended and came back has two. */
  numbers: GstRegistrationDoc[];
  first: string;
  today: string;
  returns: GstReturnDoc[];
  /** The version in use of each return that has one, by version id. */
  versions: Map<string, GstReturnVersionDoc>;
}

export const entityOf = (v: Pick<GstNumberView, 'f'>) => ({ tenantId: v.f.tenantId, legalEntityId: v.f.legalEntityId });
const latest = (a: string, b: string) => (a > b ? a : b);

export async function loadReturnBook(v: Pick<GstNumberView, 'f' | 'book' | 'gstin'>): Promise<ReturnBook> {
  const numbers = v.book.registrations.filter((r) => r.gstin === v.gstin);
  const [year, returns, today] = await Promise.all([
    FinancialYear.findOne(entityOf(v)).sort({ startDate: 1 }).select('startDate').lean<{ startDate: string }>(),
    GstReturn.find({ ...entityOf(v), gstin: v.gstin }).lean<GstReturnDoc[]>(),
    todayFor(v.f),
  ]);
  const versions = await GstReturnVersion.find({ tenantId: v.f.tenantId, _id: { $in: returns.flatMap((r) => r.versionId ?? []) } }).lean<GstReturnVersionDoc[]>();
  // Without a chosen month: from the start date, but never before the books here begin.
  const starts = numbers.map((r) => r.returnsFrom ?? latest(monthKeyOf(r.startDate), monthKeyOf(year?.startDate ?? r.startDate)));
  return { v: v as GstNumberView, numbers, first: starts.sort()[0]!, today, returns, versions: new Map(versions.map((x) => [x._id, x])) };
}

export const returnOf = (b: ReturnBook, type: GstReturnType, month: string) => b.returns.find((r) => r.type === type && r.month === month) ?? null;
export const versionOf = (b: ReturnBook, row: GstReturnDoc | null) => (row?.versionId ? b.versions.get(row.versionId) ?? null : null);
const reported = (b: ReturnBook, type: GstReturnType, month: string) => { const r = returnOf(b, type, month); return r !== null && isReported(r.status); };

/** SchoolVerse makes monthly returns only. A quarterly number has none, but its month totals still work. */
export const filesMonthly = (b: Pick<ReturnBook, 'numbers'>) => b.numbers.some((r) => r.filing === 'MONTHLY');
/** The number was running on at least one day of the month. */
const runsIn = (b: Pick<ReturnBook, 'numbers'>, month: string) => {
  const { start, end } = monthRange(month);
  return b.numbers.some((r) => (r.filing === 'MONTHLY' || !filesMonthly(b)) && r.startDate <= end && (!r.endDate || r.endDate >= start));
};
/** Every finished month that has returns, oldest first. */
export function returnMonths(b: Pick<ReturnBook, 'numbers' | 'first' | 'today'>): string[] {
  const out: string[] = [];
  if (!filesMonthly(b)) return out;
  for (let m = b.first; m < monthKeyOf(b.today); m = addMonths(m, 1)) if (runsIn(b, m)) out.push(m);
  return out;
}
/** The first month whose return is not filed yet: late records go there. */
function openFrom(b: ReturnBook, type: GstReturnType): string {
  let m = b.first;
  while (m <= monthKeyOf(b.today) && (!runsIn(b, m) || reported(b, type, m))) m = addMonths(m, 1);
  return m;
}

export const versionLines = (v: Pick<GstNumberView, 'f'>, versionId: string) => GstReturnLine.find({ tenantId: v.f.tenantId, versionId }).sort({ date: 1, number: 1, recordKey: 1 }).lean<GstReturnLineDoc[]>();

// ───────────────────────────────────────────────────────────── sales

const saleLine = (b: ReturnBook, month: string) => (l: GstOutwardLine): ReturnLine => {
  const signed = (n: number) => (l.sign === 1 ? n : 0 - n);
  return {
    recordKey: `sale:${l.lineId}`, part: 'SALE', sourceType: l.sourceType, sourceId: l.sourceId, lineId: l.lineId, document: l.document, number: l.number, date: l.date, description: l.description, kind: l.kind!, rateBps: l.rateBps,
    // A bill made before its tax code had an HSN code takes the code it has now, or the return could never be finished.
    hsnSac: l.hsnSac ?? b.v.book.codes.get(l.taxCodeId ?? '')?.hsnSac ?? null, unit: l.unit, quantity: signed(l.quantity),
    taxableValuePaise: signed(l.taxableValuePaise), cgstPaise: signed(l.cgstPaise), sgstPaise: signed(l.sgstPaise), igstPaise: signed(l.igstPaise), taxPaise: signed(l.taxPaise), earlier: monthKeyOf(l.date) < month,
  };
};

const DAY = 86_400_000;
/** Bills dated in a filed month that no filed return has, because they were entered later. One that is only approved can still change, so it doesn't count. */
async function lateSales(b: ReturnBook): Promise<GstOutwardLine[]> {
  const filed = b.returns.filter((r) => r.type === 'GSTR1' && isReported(r.status) && r.month >= b.first);
  const found = await Promise.all(filed.map((r) => {
    const { start, end } = monthRange(r.month);
    // A day earlier than the version, so one that was being saved at that very moment is not missed.
    return salesOf(b.v, { from: start, to: end, madeAfter: new Date(versionOf(b, r)!.readAt.getTime() - DAY) });
  }));
  const lines = found.flat();
  if (lines.length === 0) return [];
  const known = new Set((await GstReportedRecord.find({ ...entityOf(b.v), type: 'GSTR1', returnId: { $in: filed.map((r) => r._id) }, recordKey: { $in: lines.map((l) => `sale:${l.lineId}`) } }).select('recordKey').lean<{ recordKey: string }[]>()).map((r) => r.recordKey));
  return lines.filter((l) => !known.has(`sale:${l.lineId}`));
}

export interface ReturnNumbers {
  lines: ReturnLine[];
  gstr1: Gstr1Figures | null;
  gstr3b: Gstr3bFigures | null;
  fingerprint: string;
}

async function salesNumbers(b: ReturnBook, month: string): Promise<ReturnNumbers & { gstr1: Gstr1Figures }> {
  const { start, end } = monthRange(month);
  const [dated, papers, late] = await Promise.all([salesOf(b.v, { from: start, to: end }), issuedPapers(b.v.f, { from: start, to: end }), openFrom(b, 'GSTR1') === month ? lateSales(b) : []]);
  const lines = [...late, ...dated].map(saleLine(b, month));
  const gstr1 = gstr1Figures(lines, [...papers.filter(isUnder(b.v)), ...late.map((l) => ({ number: l.number, document: l.document === 'Late fee' ? 'Bill' : l.document }))]);
  return { lines, gstr1, gstr3b: null, fingerprint: fingerprintOf(lines, gstr1.documents) };
}

/** The sales of a month as GSTR-1 has them: the filed version when there is one. GSTR-3B takes its sales from here, so the two always agree. */
async function salesForSummary(b: ReturnBook, month: string): Promise<{ lines: ReturnLine[]; gstr1: Gstr1Figures }> {
  const version = reported(b, 'GSTR1', month) ? versionOf(b, returnOf(b, 'GSTR1', month)) : null;
  if (!version) return salesNumbers(b, month);
  return { lines: await versionLines(b.v, version._id), gstr1: version.figures as Gstr1Figures };
}

/** GST on the sales of the months between, for what they carry forward. */
async function taxedSales(b: ReturnBook, months: string[]): Promise<Map<string, Gstr1Figures>> {
  const out = new Map<string, Gstr1Figures>();
  const open = months.filter((m) => !reported(b, 'GSTR1', m));
  for (const m of months) if (!open.includes(m)) out.set(m, versionOf(b, returnOf(b, 'GSTR1', m))!.figures as Gstr1Figures);
  if (open.length === 0) return out;
  const firstOpen = openFrom(b, 'GSTR1');
  const [dated, late] = await Promise.all([salesOf(b.v, { from: monthRange(open[0]!).start, to: monthRange(open.at(-1)!).end, taxedOnly: true }), open.includes(firstOpen) ? lateSales(b) : []]);
  for (const m of open) out.set(m, gstr1Figures([...dated.filter((l) => monthKeyOf(l.date) === m), ...(m === firstOpen ? late : [])].map(saleLine(b, m)), []));
  return out;
}

// ───────────────────────────────────────────────────────────── credit from purchases

const above = (h: GstHeads) => HEADS.reduce<GstHeads>((o, k) => ({ ...o, [k]: Math.max(0, h[k]) }), NO_GST);
const reportedOnce = (l: ReturnLine): GstHeads => (l.part === 'TAKEN_BACK' ? lessHeads(NO_GST, l) : l);

/**
 * The credit of every return that is not filed yet, by month. A claim is used once, when the vendor's bill is in the government file. If it
 * was used in a filed return and then given up, or its purchase was reversed, the first open return takes it back.
 */
async function creditByMonth(b: ReturnBook): Promise<Map<string, ReturnLine[]>> {
  const open = openFrom(b, 'GSTR3B');
  const filed = b.returns.filter((r) => r.type === 'GSTR3B' && isReported(r.status)).flatMap((r) => r.versionId ?? []);
  // The whole number's purchases, whoever asks: one that can't be seen must not look like one that was reversed.
  const [bills, before] = await Promise.all([billsOf({ ...b.v, scope: { all: true, locationIds: [] }, whole: true }), GstReturnLine.find({ tenantId: b.v.f.tenantId, versionId: { $in: filed }, part: { $in: ['CREDIT', 'TAKEN_BACK'] } }).lean<GstReturnLineDoc[]>()]);
  const past = new Map<string, { heads: GstHeads; times: number; line: ReturnLine }>();
  for (const l of before) {
    const p = past.get(l.lineId);
    past.set(l.lineId, { heads: addHeads(p?.heads ?? NO_GST, reportedOnce(l)), times: (p?.times ?? 0) + 1, line: l });
  }

  const out = new Map<string, ReturnLine[]>();
  const add = (month: string, line: Omit<ReturnLine, 'recordKey' | 'part' | 'earlier' | 'taxPaise' | keyof GstHeads>, times: number, part: 'CREDIT' | 'TAKEN_BACK', heads: GstHeads, own: string) => {
    if (totalOf(heads) === 0) return;
    out.set(month, [...(out.get(month) ?? []), { ...line, part, recordKey: `credit:${line.lineId}:${times}`, ...heads, taxPaise: totalOf(heads), earlier: own < month }]);
  };
  const seen = new Set<string>();
  for (const bill of bills) {
    for (const l of (bill.ours?.lines ?? []).filter(isUnder(b.v))) {
      seen.add(l.lineId);
      const p = past.get(l.lineId);
      const delta = lessHeads(claimLeft(l), p?.heads ?? NO_GST);
      const line = { sourceType: l.sourceType, sourceId: l.sourceId, lineId: l.lineId, document: 'Purchase', number: l.vendorBillNumber ?? l.sourceNumber, date: l.date, description: [l.vendorName, l.description].filter(Boolean).join(': '), kind: 'TAXABLE' as const, rateBps: l.rateBps, hsnSac: null, unit: null, quantity: 0, taxableValuePaise: p ? 0 : l.taxableValuePaise };
      if (p) add(open, line, p.times, 'TAKEN_BACK', above(lessHeads(NO_GST, delta)), monthKeyOf(p.line.date));
      const month = bill.credit.state === 'READY' ? bill.credit.month! : null;
      if (month && month >= b.first) add(latest(open, month), line, p?.times ?? 0, 'CREDIT', above(delta), month);
    }
  }
  for (const [lineId, p] of past) {
    if (seen.has(lineId)) continue;
    const { sourceType, sourceId, document, number, date, description, kind, rateBps } = p.line;
    add(open, { sourceType, sourceId, lineId, document, number, date, description, kind, rateBps, hsnSac: null, unit: null, quantity: 0, taxableValuePaise: 0 }, p.times, 'TAKEN_BACK', above(p.heads), monthKeyOf(date));
  }
  return out;
}

// ───────────────────────────────────────────────────────────── one return, worked out now

async function summaryNumbers(b: ReturnBook, month: string): Promise<ReturnNumbers & { gstr3b: Gstr3bFigures }> {
  const open = openFrom(b, 'GSTR3B');
  const last = b.returns.filter((r) => r.type === 'GSTR3B' && isReported(r.status) && r.month < month).sort((x, y) => x.month.localeCompare(y.month)).at(-1) ?? null;
  const between: string[] = [];
  for (let m = open; m < month; m = addMonths(m, 1)) between.push(m);
  const [sales, taxed, credits] = await Promise.all([salesForSummary(b, month), taxedSales(b, between), creditByMonth(b)]);
  let carried: Carried = last ? (versionOf(b, last)!.figures as Gstr3bFigures).carriedForward : NOTHING_CARRIED;
  for (const m of between) carried = gstr3bFigures(taxed.get(m)!, credits.get(m) ?? [], carried).carriedForward;
  const mine = credits.get(month) ?? [];
  const lines = [...sales.lines, ...mine];
  return { lines, gstr1: null, gstr3b: gstr3bFigures(sales.gstr1, mine, carried), fingerprint: fingerprintOf(lines, [carried.credit, carried.sales].map((h) => HEADS.map((k) => h[k]))) };
}

/** A return that is not filed, from the records as they are now. */
export const numbersNow = (b: ReturnBook, type: GstReturnType, month: string): Promise<ReturnNumbers> => (type === 'GSTR1' ? salesNumbers(b, month) : summaryNumbers(b, month));

/** GSTR-3B's numbers for any month: the filed ones, or worked out now. The month's totals on the Overview are the same numbers. */
export async function monthFigures(v: GstNumberView): Promise<Gstr3bFigures> {
  const b = await loadReturnBook(v);
  const filed = reported(b, 'GSTR3B', v.month) ? versionOf(b, returnOf(b, 'GSTR3B', v.month)) : null;
  return filed ? (filed.figures as Gstr3bFigures) : (await summaryNumbers(b, v.month)).gstr3b;
}

/** For closing a month: how many of its returns are not filed yet, for all the school's GST numbers. */
export async function returnsNotFiled(f: FinanceCtx, month: string): Promise<number> {
  const book = await loadGstBook(f);
  const books = await Promise.all([...new Set(book.registrations.map((r) => r.gstin))].map((gstin) => loadReturnBook({ f, book, gstin })));
  return books.filter((b) => returnMonths(b).includes(month)).reduce((n, b) => n + 2 - b.returns.filter((r) => r.month === month && r.status === 'FILED').length, 0);
}
