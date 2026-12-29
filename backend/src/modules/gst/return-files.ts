import type { GstHeads, Gstr1Figures, Gstr3bFigures } from '@shared';
import { toCsv } from '../../platform/identity/csv';
import { toRupeesText } from '../finance/core/money';
import { monthName } from './file-2b';
import type { ReturnLine } from './models';
import { NO_GST, totalOf } from './tax';

/** The sheets people read: the numbers of a return in the order the portal asks for them, and the records behind them. */

const KIND = { TAXABLE: 'GST', EXEMPT: 'Exempt', NIL_RATED: '0% GST', OUT_OF_SCOPE: 'No GST' } as const;
const PART = { SALE: 'Sale', CREDIT: 'Credit used', TAKEN_BACK: 'Credit taken back' } as const;
const heads = (h: GstHeads) => [toRupeesText(h.cgstPaise), toRupeesText(h.sgstPaise), toRupeesText(h.igstPaise), toRupeesText(totalOf(h))];
const HEADS = ['CGST', 'SGST', 'IGST', 'Total GST'];
const place = (gstin: string, month: string) => [['GSTIN', gstin], ['Month', monthName(month)], []];

export const gstr1Sheet = (gstin: string, month: string, n: Gstr1Figures): string =>
  toCsv(['GSTR-1'], [
    ...place(gstin, month),
    ['Sales with GST', 'Rate %', 'Taxable value', ...HEADS],
    ...n.byRate.map((r) => ['', r.rateBps / 100, toRupeesText(r.taxableValuePaise), ...heads(r)]),
    ['Total', '', toRupeesText(n.taxable.taxableValuePaise), ...heads(n.taxable)], [],
    ['Exempt sales', toRupeesText(n.exemptPaise)], ['Sales at 0% GST', toRupeesText(n.nilRatedPaise)], ['Money with no GST at all', toRupeesText(n.outOfScopePaise)], [],
    ['HSN or SAC', 'Unit', 'Kind', 'Rate %', 'Quantity', 'Value', ...HEADS],
    ...n.hsn.map((h) => [h.hsnSac ?? 'No code', h.unit, KIND[h.kind], h.rateBps / 100, h.quantity, toRupeesText(h.taxableValuePaise), ...heads(h)]), [],
    ['Numbers used', 'First', 'Last', 'Count'],
    ...n.documents.map((d) => [d.document, d.from, d.to, d.count]),
  ]);

/** One page to type from. The box numbers are the portal's. */
export const gstr3bSheet = (gstin: string, month: string, n: Gstr3bFigures): string => {
  const paidBy = (tax: 'CGST' | 'SGST' | 'IGST') => n.used.filter((u) => u.tax === tax).map((u) => `${u.credit} credit ${toRupeesText(u.paise)}`).join('; ');
  const sale = (box: string, what: string, value: number, tax: GstHeads = NO_GST) => [box, what, toRupeesText(value), ...heads(tax)];
  return toCsv(['GSTR-3B'], [
    ...place(gstin, month),
    ['Box', 'What', 'Value', ...HEADS],
    sale('3.1(a)', 'Sales with GST', n.sales.taxable.taxableValuePaise, n.sales.taxable),
    sale('3.1(c)', 'Exempt sales and sales at 0%', n.sales.exemptPaise + n.sales.nilRatedPaise),
    sale('3.1(e)', 'Money with no GST at all', n.sales.outOfScopePaise),
    ['4(A)(5)', 'Credit from purchases', '', ...heads(n.credit.fresh)],
    ['4(B)(2)', 'Credit taken back', '', ...heads(n.credit.takenBack)],
    ['', 'Credit left from earlier months', '', ...heads(n.credit.broughtForward)],
    ['', 'Credit notes left from earlier months', '', ...heads(n.salesBroughtForward)],
    ['6.1', 'GST owed on sales', '', ...heads(n.owed)],
    ['6.1', 'Owed for credit taken back', '', ...heads(n.takenBackOwed)],
    ['6.1', 'To pay in money', '', ...heads(n.toPay)],
    ['', 'Credit left for next month', '', ...heads(n.carriedForward.credit)], [],
    ['6.1', 'Paid with credit'],
    ...(['IGST', 'CGST', 'SGST'] as const).map((tax) => ['', tax, paidBy(tax) || '0.00']),
  ]);
};

export const linesSheet = (lines: ReturnLine[]): string =>
  toCsv(['Part', 'Date', 'Document', 'Number', 'Description', 'Kind', 'Rate %', 'HSN or SAC', 'Taxable value', ...HEADS, 'From an earlier month'], lines.map((l) => [PART[l.part], l.date, l.document, l.number, l.description, KIND[l.kind], l.rateBps / 100, l.hsnSac, toRupeesText(l.taxableValuePaise), ...heads(l), l.earlier ? 'Yes' : '']));
