import { createHash } from 'node:crypto';
import type { Gstr1Figures, Gstr3bFigures, GstHeads, GstReturnChangeDTO, GstReturnPart, GstReturnType, GstTotals } from '@shared';
import { plural } from '@shared';
import { formatMoney } from '../finance/core/money';
import type { ReturnLine } from './models';
import type { GstPaper } from './sources';
import { addHeads, HEADS, lessHeads, NO_GST, setOffSteps, sumHeads, totalOf } from './tax';

/**
 * The numbers of a GST return. Pure functions: the same records always give the same return, with no database and no clock.
 * `returns.service.ts` decides which records belong to a month; here they are only added up, compared and named.
 */

const headsOf = (h: GstHeads): GstHeads => ({ cgstPaise: h.cgstPaise, sgstPaise: h.sgstPaise, igstPaise: h.igstPaise });
export const totalsOf = (lines: GstTotals[]): GstTotals => ({ taxableValuePaise: lines.reduce((s, l) => s + l.taxableValuePaise, 0), ...sumHeads(lines), taxPaise: lines.reduce((s, l) => s + l.taxPaise, 0) });
const valueOf = (lines: ReturnLine[], kind: ReturnLine['kind']) => lines.filter((l) => l.kind === kind).reduce((s, l) => s + l.taxableValuePaise, 0);
const earlierOf = (lines: ReturnLine[]) => {
  const late = lines.filter((l) => l.earlier);
  const { taxableValuePaise, taxPaise } = totalsOf(late);
  return { count: late.length, valuePaise: taxableValuePaise, taxPaise };
};

function groupBy<T>(rows: T[], key: (row: T) => string): T[][] {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(key(r));
    if (list) list.push(r);
    else out.set(key(r), [r]);
  }
  return [...out.values()];
}

/** The first and last number of each series, as the return asks. Numbers have leading zeros, so they sort as text. */
function documentsOf(papers: Pick<GstPaper, 'number' | 'document'>[]): Gstr1Figures['documents'] {
  const unique = [...new Map(papers.map((p) => [p.number, p])).values()];
  return groupBy(unique, (p) => `${p.document}|${p.number.slice(0, p.number.lastIndexOf('/'))}`)
    .map((group) => {
      const numbers = group.map((p) => p.number).sort();
      return { document: group[0]!.document, from: numbers[0]!, to: numbers.at(-1)!, count: numbers.length };
    })
    .sort((a, b) => a.document.localeCompare(b.document) || a.from.localeCompare(b.from));
}

export function gstr1Figures(lines: ReturnLine[], papers: Pick<GstPaper, 'number' | 'document'>[]): Gstr1Figures {
  const taxed = lines.filter((l) => l.kind === 'TAXABLE');
  return {
    byRate: groupBy(taxed, (l) => String(l.rateBps)).map((g) => ({ rateBps: g[0]!.rateBps, ...totalsOf(g) })).sort((a, b) => a.rateBps - b.rateBps),
    taxable: totalsOf(taxed),
    exemptPaise: valueOf(lines, 'EXEMPT'), nilRatedPaise: valueOf(lines, 'NIL_RATED'), outOfScopePaise: valueOf(lines, 'OUT_OF_SCOPE'),
    hsn: groupBy(lines.filter((l) => l.kind !== 'OUT_OF_SCOPE'), (l) => [l.hsnSac, l.unit, l.kind, l.rateBps].join('|'))
      .map((g) => ({ hsnSac: g[0]!.hsnSac, unit: g[0]!.unit, kind: g[0]!.kind, rateBps: g[0]!.rateBps, quantity: g.reduce((s, l) => s + l.quantity, 0), ...totalsOf(g) }))
      .sort((a, b) => (a.hsnSac ?? '~').localeCompare(b.hsnSac ?? '~') || a.rateBps - b.rateBps),
    documents: documentsOf(papers),
    earlier: earlierOf(lines),
  };
}

export type SalesPart = Pick<Gstr1Figures, 'taxable' | 'exemptPaise' | 'nilRatedPaise' | 'outOfScopePaise' | 'earlier'>;
export type Carried = Gstr3bFigures['carriedForward'];
export const NOTHING_CARRIED: Carried = { credit: NO_GST, sales: NO_GST };

const split = (h: GstHeads): { above: GstHeads; below: GstHeads } => {
  const above = { ...NO_GST };
  const below = { ...NO_GST };
  for (const k of HEADS) (h[k] >= 0 ? above : below)[k] = h[k];
  return { above, below };
};

/**
 * What a month owes. A month where credit notes were more than bills owes nothing and takes the rest into the next one. Credit left over
 * is carried the same way. A claim that is taken back first lowers the credit; when there is not enough credit, the rest is paid in money.
 */
export function gstr3bFigures(sales: SalesPart, credits: ReturnLine[], before: Carried): Gstr3bFigures {
  const part = (p: GstReturnPart) => headsOf(sumHeads(credits.filter((l) => l.part === p)));
  const [fresh, takenBack] = [part('CREDIT'), part('TAKEN_BACK')];
  const { above: owed, below: salesLeft } = split(addHeads(headsOf(sales.taxable), before.sales));
  const { above: toUse, below: missing } = split(lessHeads(addHeads(before.credit, fresh), takenBack));
  const takenBackOwed = lessHeads(NO_GST, missing);
  const { toPay, left, used } = setOffSteps(addHeads(owed, takenBackOwed), toUse);
  const late = earlierOf(credits);
  return {
    sales: { taxable: sales.taxable, exemptPaise: sales.exemptPaise, nilRatedPaise: sales.nilRatedPaise, outOfScopePaise: sales.outOfScopePaise },
    salesBroughtForward: before.sales, owed, credit: { broughtForward: before.credit, fresh, takenBack, toUse }, used, takenBackOwed,
    toPay: { ...toPay, totalPaise: totalOf(toPay) }, carriedForward: { credit: left, sales: salesLeft },
    earlier: { count: sales.earlier.count + late.count, valuePaise: sales.earlier.valuePaise, taxPaise: sales.earlier.taxPaise },
  };
}

export const isNil = (type: GstReturnType, lines: ReturnLine[]) => (type === 'GSTR1' ? lines.every((l) => l.kind === 'OUT_OF_SCOPE') : lines.length === 0);

// ───────────────────────────────────────────────────────────── the same numbers, or not

const amountsOf = (l: ReturnLine) => [l.taxableValuePaise, l.cgstPaise, l.sgstPaise, l.igstPaise, l.kind, l.rateBps, l.hsnSac, l.unit, l.quantity];

/** A short name for exactly these numbers. `around` is what the lines don't show: the numbers used, and what was carried from last month. */
export const fingerprintOf = (lines: ReturnLine[], around: unknown) =>
  createHash('sha256').update(JSON.stringify([lines.map((l) => [l.recordKey, l.part, ...amountsOf(l)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), around])).digest('hex');

const signOf = (l: ReturnLine) => (l.part === 'TAKEN_BACK' ? -1 : 1);

export function changesBetween(type: GstReturnType, approved: ReturnLine[], now: ReturnLine[]): GstReturnChangeDTO {
  const before = new Map(approved.map((l) => [l.recordKey, l]));
  const after = new Map(now.map((l) => [l.recordKey, l]));
  const items: GstReturnChangeDTO['items'] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const [a, b] = [before.get(key), after.get(key)];
    if (a && b && JSON.stringify(amountsOf(a)) === JSON.stringify(amountsOf(b))) continue;
    const l = (b ?? a)!;
    const moved = (pick: (x: ReturnLine) => number) => signOf(l) * ((b ? pick(b) : 0) - (a ? pick(a) : 0));
    items.push({ change: a && b ? 'CHANGED' : b ? 'ADDED' : 'REMOVED', part: l.part, document: l.document, number: l.number, date: l.date, description: l.description, valueChangePaise: moved((x) => x.taxableValuePaise), taxChangePaise: moved((x) => x.taxPaise) });
  }
  const sum = (part: 'SALE' | 'CREDIT', pick: 'valueChangePaise' | 'taxChangePaise') => items.filter((i) => (i.part === 'SALE') === (part === 'SALE')).reduce((s, i) => s + i[pick], 0);
  const moved = (what: string, paise: number) => (paise === 0 ? [] : [`${what} went ${paise > 0 ? 'up' : 'down'} by ${formatMoney(Math.abs(paise))}.`]);
  const count = (change: string, word: string) => { const n = items.filter((i) => i.change === change).length; return n ? [`${plural(n, 'record')} ${n === 1 ? 'was' : 'were'} ${word} after approval.`] : []; };
  const said = [...count('ADDED', 'added'), ...count('REMOVED', 'taken out'), ...count('CHANGED', 'changed'), ...moved('Sales', sum('SALE', 'valueChangePaise')), ...moved('GST on sales', sum('SALE', 'taxChangePaise')), ...(type === 'GSTR3B' ? moved('Credit from purchases', sum('CREDIT', 'taxChangePaise')) : [])];
  return {
    message: said.join(' ') || (type === 'GSTR1' ? 'The bill numbers used in the month changed after approval.' : 'What was carried from last month changed after approval.'),
    valueChangePaise: sum('SALE', 'valueChangePaise'), taxChangePaise: items.reduce((s, i) => s + (i.part === 'SALE' ? i.taxChangePaise : -i.taxChangePaise), 0), total: items.length, items: items.slice(0, 50),
  };
}
