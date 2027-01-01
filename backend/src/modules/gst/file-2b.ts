import { GSTIN_PATTERN, gstinCheckOk, plural, type GstFileDocType, type GstFileSource, type GstHeads } from '@shared';
import { addDays, parseDayText, parseMonthText } from '../../core/dates';
import { AppError } from '../../core/errors';
import { parseCsv } from '../../platform/identity/csv';
import { monthRange } from '../finance/core/context';
import { formatMoney, toPaise } from '../finance/core/money';
import { totalOf } from './tax';
import { billNorm } from './match';

/**
 * Reads the government's purchase file (GSTR-2B). The main way is our own CSV template. The portal's JSON is read only when every part of
 * it is a shape we know: anything else is refused with "Use the template instead", never half-read. All problems are listed at once, and a
 * file with one problem changes nothing.
 */

export interface FileBill extends GstHeads {
  row: number;
  vendorGstin: string;
  vendorName: string | null;
  type: GstFileDocType;
  number: string;
  date: string;
  taxableValuePaise: number;
  creditAllowed: boolean;
  creditNote: string | null;
}
export interface FileContent {
  source: GstFileSource;
  rows: FileBill[];
}
interface Problem { row: number; message: string }

export const TEMPLATE_HEADER = ['Vendor GSTIN', 'Vendor name', 'Bill number', 'Bill date', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Type', 'Credit allowed'];
const REQUIRED = TEMPLATE_HEADER.slice(0, 8).filter((h) => h !== 'Vendor name');
const MAX_ROWS = 10_000;
const NOT_ALLOWED = 'The government file says this credit can\'t be used.';

const invalid = (message: string, problems: Problem[] = []) => new AppError('GST_FILE_INVALID', message, problems.length ? { problems: problems.slice(0, 50) } : undefined);
const unknownLayout = () => invalid('We don\'t know this file\'s layout, so nothing was saved. Use the template instead.');
/** `2026-11-05` → `5 Nov 2026`, for sentences. */
export const dayName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The GST number and month written in the file must be the ones the person chose. */
function checkFor(found: { gstin: string; month: string | null }, wanted: { gstin: string; month: string }) {
  if (found.gstin !== wanted.gstin) throw invalid(`This file is for GST number ${found.gstin || '(blank)'}, but you chose ${wanted.gstin}. Nothing was saved.`);
  if (!found.month) throw invalid('The month in this file can\'t be read. Write it like 2026-11. Nothing was saved.');
  if (found.month !== wanted.month) throw invalid(`This file is for ${monthName(found.month)}, but you chose ${monthName(wanted.month)}. Nothing was saved.`);
}

/** The same checks for both layouts. Returns what is wrong with the row, or null. */
function rowProblem(b: Omit<FileBill, 'date'> & { date: string | null }, month: string): string | null {
  const name = b.number ? `Bill ${b.number}: ` : '';
  const { start, end } = monthRange(month);
  const tax = totalOf(b);
  if (!GSTIN_PATTERN.test(b.vendorGstin) || !gstinCheckOk(b.vendorGstin)) return `${name}"${b.vendorGstin}" is not a correct GST number.`;
  if (!billNorm(b.number)) return 'The bill number is missing.';
  if (!b.date) return `${name}the date can't be read. Write it like 2026-11-05 or 05/11/2026.`;
  if (b.date > end) return `${name}the date ${b.date} is after ${monthName(month)}.`;
  if (b.date < addDays(start, -730)) return `${name}the date ${b.date} is more than two years old.`;
  if (b.igstPaise > 0 && b.cgstPaise + b.sgstPaise > 0) return `${name}a bill has either IGST, or CGST and SGST, not all three.`;
  if (Math.abs(b.cgstPaise - b.sgstPaise) > 100) return `${name}CGST and SGST should be the same amount.`;
  if (tax > b.taxableValuePaise) return `${name}the GST (${formatMoney(tax)}) is more than the taxable value (${formatMoney(b.taxableValuePaise)}). Check the columns.`;
  return null;
}

/** Two rows of one bill are fine (one per tax rate), but not two rows that are exactly the same. */
function finish(source: GstFileSource, rows: FileBill[], problems: Problem[]): FileContent {
  const seen = new Map<string, number>();
  for (const b of rows) {
    const key = [b.vendorGstin, billNorm(b.number), b.date, b.type, b.taxableValuePaise, b.cgstPaise, b.sgstPaise, b.igstPaise].join('|');
    if (seen.has(key)) problems.push({ row: b.row, message: `Bill ${b.number}: the same row is already on line ${seen.get(key)}.` });
    else seen.set(key, b.row);
  }
  if (problems.length) {
    const first = problems.sort((a, b) => a.row - b.row)[0]!;
    throw invalid(`${plural(problems.length, 'row')} ${problems.length === 1 ? 'has' : 'have'} a problem, so nothing was saved. Line ${first.row}: ${first.message}`, problems);
  }
  if (rows.length === 0) throw invalid('There are no bills in this file. Nothing was saved.');
  if (rows.length > MAX_ROWS) throw invalid(`This file has more than ${MAX_ROWS} rows. Nothing was saved.`);
  return { source, rows };
}

const clean = (text: string | undefined) => (text ?? '').trim().replace(/^'/, '');
const squash = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '');
const TYPES: Record<string, GstFileDocType> = { '': 'INVOICE', invoice: 'INVOICE', bill: 'INVOICE', debitnote: 'DEBIT_NOTE', creditnote: 'CREDIT_NOTE' };

function readTemplate(text: string, wanted: { gstin: string; month: string }): FileContent {
  const table = parseCsv(text);
  if (squash(table[0]?.[0] ?? '') !== 'schoolgstin' || squash(table[1]?.[0] ?? '') !== 'month') throw unknownLayout();
  const header = (table[2] ?? []).map(squash);
  if (REQUIRED.some((h) => !header.includes(squash(h)))) throw unknownLayout();
  checkFor({ gstin: clean(table[0]![1]).toUpperCase(), month: parseMonthText(clean(table[1]![1])) }, wanted);

  const problems: Problem[] = [];
  const rows: FileBill[] = [];
  table.slice(3).forEach((cells, i) => {
    const row = i + 4;
    const cell = (name: string) => clean(cells[header.indexOf(squash(name))]);
    const money = (name: string) => (cell(name) === '' ? (name === 'Taxable value' ? null : 0) : toPaise(cell(name)));
    const amounts = { taxableValuePaise: money('Taxable value'), cgstPaise: money('CGST'), sgstPaise: money('SGST'), igstPaise: money('IGST') };
    const bad = Object.values(amounts).includes(null);
    const type = TYPES[squash(cell('Type'))];
    const allowed = cell('Credit allowed').toLowerCase();
    if (bad) return void problems.push({ row, message: `${cell('Bill number') ? `Bill ${cell('Bill number')}: ` : ''}an amount can't be read. Write it like 1500 or 1500.50.` });
    if (!type) return void problems.push({ row, message: `"${cell('Type')}" is not a type. Write Invoice, Debit note or Credit note.` });
    if (!['', 'yes', 'y', 'no', 'n'].includes(allowed)) return void problems.push({ row, message: 'Credit allowed must be Yes or No.' });
    const creditAllowed = !allowed.startsWith('n');
    const bill = { row, vendorGstin: cell('Vendor GSTIN').toUpperCase(), vendorName: cell('Vendor name') || null, type, number: cell('Bill number').slice(0, 60), date: parseDayText(cell('Bill date')), ...(amounts as Record<keyof typeof amounts, number>), creditAllowed, creditNote: creditAllowed ? null : NOT_ALLOWED };
    const problem = rowProblem(bill, wanted.month);
    if (problem) problems.push({ row, message: problem });
    else rows.push(bill as FileBill);
  });
  return finish('TEMPLATE', rows, problems);
}

// ───────────────────────────────────────────────────────────── the portal's JSON (not tested with a real file)

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Json[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every(isObject)) throw unknownLayout();
  return v;
};
const string = (v: unknown): string => {
  if (typeof v !== 'string') throw unknownLayout();
  return v.trim();
};
/** Rupees written as a JSON number. More than two decimals is not money. */
function rupees(v: unknown): number {
  if (v === undefined) return 0;
  const paise = typeof v === 'number' ? Math.round(v * 100) : NaN;
  if (!Number.isSafeInteger(paise) || paise < 0 || Math.abs((v as number) * 100 - paise) > 0.001) throw unknownLayout();
  return paise;
}
const AMOUNTS = { taxableValuePaise: 'txval', cgstPaise: 'cgst', sgstPaise: 'sgst', igstPaise: 'igst', cessPaise: 'cess' } as const;
const amountsIn = (o: Json) => Object.fromEntries(Object.entries(AMOUNTS).map(([to, from]) => [to, rupees(o[from])])) as Record<keyof typeof AMOUNTS, number>;

function readPortal(text: string, wanted: { gstin: string; month: string }): FileContent {
  let root: unknown;
  try { root = JSON.parse(text); } catch { throw unknownLayout(); }
  const data = isObject(root) ? root.data : null;
  if (!isObject(data) || !isObject(data.docdata)) throw unknownLayout();
  checkFor({ gstin: string(data.gstin).toUpperCase(), month: parseMonthText(string(data.rtnprd)) }, wanted);
  const { b2b, cdnr, ...others } = data.docdata;
  const extra = Object.entries(others).filter(([, v]) => !(v === null || (Array.isArray(v) && v.length === 0) || (isObject(v) && Object.keys(v).length === 0)));
  if (extra.length) throw invalid(`This file has parts we can't read yet (${extra.map(([k]) => k).join(', ')}), so nothing was saved. Use the template instead.`);

  const problems: Problem[] = [];
  const rows: FileBill[] = [];
  const add = (vendor: Json, doc: Json, number: unknown, type: GstFileDocType) => {
    const items = objects(doc.items);
    const own = 'txval' in doc ? amountsIn(doc) : null;
    const summed = items.length ? items.map(amountsIn).reduce((a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k as 'cgstPaise'] + b[k as 'cgstPaise']])) as typeof a) : null;
    const amounts = own ?? summed;
    if (!amounts || !['Y', 'N'].includes(doc.itcavl as string)) throw unknownLayout();
    const { cessPaise, ...rest } = amounts;
    const reverse = doc.rev === 'Y';
    const creditAllowed = doc.itcavl === 'Y' && !reverse;
    const row = rows.length + problems.length + 1;
    const bill = { row, vendorGstin: string(vendor.ctin).toUpperCase(), vendorName: typeof vendor.trdnm === 'string' ? vendor.trdnm.trim() || null : null, type, number: string(number).slice(0, 60), date: parseDayText(string(doc.dt)), ...rest, creditAllowed, creditNote: creditAllowed ? null : reverse ? 'The school pays this GST itself (reverse charge), so it can\'t be used from here.' : NOT_ALLOWED };
    const differs = own && summed && Object.keys(own).some((k) => Math.abs(own[k as 'cgstPaise'] - summed[k as 'cgstPaise']) > 100);
    const problem = cessPaise > 0 ? `Bill ${bill.number} has cess, which is not supported yet. Use the template instead.` : differs ? `Bill ${bill.number}: its parts do not add up to its total.` : rowProblem(bill, wanted.month);
    if (problem) problems.push({ row, message: problem });
    else rows.push(bill as FileBill);
  };
  for (const vendor of objects(b2b)) for (const doc of objects(vendor.inv)) add(vendor, doc, doc.inum, 'INVOICE');
  for (const vendor of objects(cdnr)) {
    for (const doc of objects(vendor.nt)) {
      if (doc.typ !== 'C' && doc.typ !== 'D') throw unknownLayout();
      add(vendor, doc, doc.ntnum, doc.typ === 'C' ? 'CREDIT_NOTE' : 'DEBIT_NOTE');
    }
  }
  return finish('PORTAL_JSON', rows, problems);
}

export function read2bFile(buffer: Buffer, wanted: { gstin: string; month: string }): FileContent {
  if (buffer.subarray(0, 2).toString('latin1') === 'PK' || buffer.subarray(0, 4).toString('hex') === 'd0cf11e0') throw invalid('This is an Excel file. In Excel choose File, Save As, CSV, and upload the CSV.');
  if (buffer.includes(0) || buffer.subarray(0, 4).toString('latin1') === '%PDF') throw unknownLayout();
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  return /^\s*[{[]/.test(text) ? readPortal(text, wanted) : readTemplate(text, wanted);
}
