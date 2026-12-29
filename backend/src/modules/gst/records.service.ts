import {
  isApproved, MATCH_RESULT_LABELS, type GstHeads, type GstHsnRecordDTO, type GstMonthQuery, type GstMonthSummaryDTO, type GstPurchaseRecordDTO, type GstRecordReturn, type GstRecordsDTO, type GstRecordsQuery, type GstRecordType, type GstSaleRecordDTO,
} from '@shared';
import { AppError } from '../../core/errors';
import { toCsv } from '../../platform/identity/csv';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { auditFinance, monthKeyOf, monthRange } from '../finance/core/context';
import { toRupeesText } from '../finance/core/money';
import { countLevels, gstItems } from './attention.service';
import { assertWhole, gstNumberView, isUnder, type GstNumberView } from './month';
import { billsOf, fileOf, salesOf } from './purchases.service';
import { GstReportedRecord, GstReturn, type GstReportedRecordDoc, type GstReturnDoc } from './models';
import type { GstOutwardLine } from './sources';
import { monthFigures } from './return-numbers';
import { addHeads, claimLeft, lessHeads, NO_GST, sumHeads, totalOf } from './tax';

/** The month's GST in numbers, and the records behind them, line by line. */

const withTotal = (h: GstHeads) => ({ cgstPaise: h.cgstPaise, sgstPaise: h.sgstPaise, igstPaise: h.igstPaise, totalPaise: totalOf(h) });
/** Credit notes are taken off. */
const signed = (l: GstOutwardLine): GstHeads => (l.sign === 1 ? { cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise } : lessHeads(NO_GST, l));

/**
 * What the school owes for a month, before anything is paid. These are the numbers of its GSTR-3B: the filed ones, or worked out now. Credit
 * left in one month is used in the next, and so is a month where credit notes were more than bills. An estimate until the return is approved.
 */
export async function getMonthSummary(ctx: ServiceContext, query: GstMonthQuery): Promise<GstMonthSummaryDTO> {
  const v = await gstNumberView(ctx, query);
  assertWhole(v);
  const { month } = v;
  const [n, bills, file, items] = await Promise.all([monthFigures(v), billsOf(v), fileOf(v), gstItems(v.f, { scope: v.scope, month, number: v })]);
  return {
    registrationId: v.registration._id, gstin: v.gstin, month, sales: { withGstPaise: n.sales.taxable.taxableValuePaise, exemptPaise: n.sales.exemptPaise + n.sales.nilRatedPaise }, gstOnSales: withTotal(n.sales.taxable),
    credit: { thisMonth: withTotal(lessHeads(n.credit.fresh, n.credit.takenBack)), earlierPaise: totalOf(n.credit.broughtForward), waitingPaise: bills.filter((b) => b.credit.state === 'WAITING' && b.month <= month).reduce((s, b) => s + totalOf(b.credit), 0) },
    toPay: withTotal(n.toPay), file, attention: countLevels(items),
  };
}

// ───────────────────────────────────────────────────────────── records

const has = (q: string | undefined, ...texts: (string | null)[]) => !q || texts.some((t) => t?.toLowerCase().includes(q.toLowerCase()));

/** The approved returns each record is in, by line. */
async function returnsOf(v: GstNumberView, lineIds: string[]): Promise<Map<string, GstRecordReturn[]>> {
  const t = { tenantId: v.f.tenantId };
  const [rows, returns] = await Promise.all([GstReportedRecord.find({ ...t, lineId: { $in: lineIds } }).lean<GstReportedRecordDoc[]>(), GstReturn.find({ ...t, legalEntityId: v.f.legalEntityId, gstin: v.gstin }).lean<GstReturnDoc[]>()]);
  const byId = new Map(returns.filter((r) => isApproved(r.status)).map((r) => [r._id, r]));
  const out = new Map<string, GstRecordReturn[]>();
  for (const row of rows) {
    const r = byId.get(row.returnId);
    if (r) out.set(row.lineId, [...(out.get(row.lineId) ?? []), { type: r.type, month: r.month, status: r.status }].sort((a, b) => a.month.localeCompare(b.month) || a.type.localeCompare(b.type)));
  }
  return out;
}
const campuses = (v: GstNumberView) => (v.scope.all ? null : v.scope.locationIds);

async function sales(v: GstNumberView, query: GstRecordsQuery): Promise<GstSaleRecordDTO[]> {
  const { start, end } = monthRange(v.month);
  const rows = await salesOf(v, { from: start, to: end }, campuses(v));
  const returns = await returnsOf(v, rows.map((l) => l.lineId));
  return rows
    .filter((l) => (!query.kind || l.kind === query.kind) && has(query.q, l.number, l.description, l.hsnSac))
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number) || a.lineId.localeCompare(b.lineId))
    .map((l) => ({ lineId: l.lineId, sourceType: l.sourceType, sourceId: l.sourceId, number: l.number, document: l.document, date: l.date, description: l.description, kind: l.kind!, rateBps: l.rateBps, hsnSac: l.hsnSac, taxableValuePaise: l.sign * l.taxableValuePaise, ...signed(l), taxPaise: l.sign * l.taxPaise, gstin: l.gstin, returns: returns.get(l.lineId) ?? [] }));
}

async function purchases(v: GstNumberView, query: GstRecordsQuery): Promise<GstPurchaseRecordDTO[]> {
  const under = isUnder(v);
  const bills = await billsOf(v);
  const returns = await returnsOf(v, bills.flatMap((b) => b.ours?.lines.map((l) => l.lineId) ?? []));
  /** Once it is in an approved GSTR-3B, that month is the one it was used in. */
  const usedIn = (lineId: string) => returns.get(lineId)?.[0]?.month;
  return bills
    .flatMap((b) => (b.ours?.lines ?? []).filter((l) => under(l) && monthKeyOf(l.date) === v.month).map((l) => ({
      lineId: l.lineId, sourceType: l.sourceType, sourceId: l.sourceId, number: l.sourceNumber, date: l.date, description: l.description, vendorName: l.vendorName, vendorGstin: l.vendorGstin, billNumber: l.vendorBillNumber, rateBps: l.rateBps, taxableValuePaise: l.taxableValuePaise,
      cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise, taxPaise: l.taxPaise, itcStatus: l.itcStatus, claimPaise: totalOf(claimLeft(l)), givenUpPaise: totalOf(sumHeads(l.giveUps)), decisionReason: l.decisionReason, journalId: l.journalId, billKey: b.key, billMonth: b.month, result: b.result, creditMonth: usedIn(l.lineId) ?? b.credit.month, gstin: l.gstin, returns: returns.get(l.lineId) ?? [],
    })))
    .filter((l) => (!query.itcStatus || l.itcStatus === query.itcStatus) && has(query.q, l.number, l.description, l.vendorName, l.vendorGstin, l.billNumber))
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
}

/** One row per HSN or SAC code, unit and rate, as the return wants it. A credit note takes its quantity off too. */
async function hsn(v: GstNumberView, query: GstRecordsQuery): Promise<GstHsnRecordDTO[]> {
  const { start, end } = monthRange(v.month);
  const rows = new Map<string, GstHsnRecordDTO>();
  for (const l of (await salesOf(v, { from: start, to: end }, campuses(v))).filter((x) => x.kind !== 'OUT_OF_SCOPE' && (!query.kind || x.kind === query.kind) && has(query.q, x.hsnSac))) {
    const key = [l.hsnSac, l.unit, l.kind, l.rateBps].join('|');
    const row = rows.get(key) ?? { hsnSac: l.hsnSac, unit: l.unit, kind: l.kind!, rateBps: l.rateBps, quantity: 0, taxableValuePaise: 0, ...NO_GST, taxPaise: 0 };
    rows.set(key, { ...row, quantity: row.quantity + l.sign * l.quantity, taxableValuePaise: row.taxableValuePaise + l.sign * l.taxableValuePaise, ...addHeads(row, signed(l)), taxPaise: row.taxPaise + l.sign * l.taxPaise });
  }
  return [...rows.values()].sort((a, b) => (a.hsnSac ?? '~').localeCompare(b.hsnSac ?? '~') || a.rateBps - b.rateBps);
}

type AnyRecord = GstSaleRecordDTO | GstPurchaseRecordDTO | GstHsnRecordDTO;
async function load(ctx: ServiceContext, type: GstRecordType, query: GstRecordsQuery): Promise<{ v: GstNumberView; rows: AnyRecord[] }> {
  const v = await gstNumberView(ctx, query);
  return { v, rows: type === 'sales' ? await sales(v, query) : type === 'purchases' ? await purchases(v, query) : await hsn(v, query) };
}

export async function listRecords(ctx: ServiceContext, type: GstRecordType, query: GstRecordsQuery): Promise<GstRecordsDTO<AnyRecord>> {
  const { v, rows } = await load(ctx, type, query);
  const sum = (key: 'taxableValuePaise' | 'taxPaise' | keyof GstHeads) => rows.reduce((s, r) => s + r[key], 0);
  return {
    month: v.month, gstin: v.gstin, total: rows.length, page: query.page, pageSize: query.pageSize,
    totals: { taxableValuePaise: sum('taxableValuePaise'), cgstPaise: sum('cgstPaise'), sgstPaise: sum('sgstPaise'), igstPaise: sum('igstPaise'), taxPaise: sum('taxPaise') },
    items: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
  };
}

const KIND = { TAXABLE: 'GST', EXEMPT: 'Exempt', NIL_RATED: '0% GST', OUT_OF_SCOPE: 'No GST' } as const;
const CLAIM = { ELIGIBLE: 'Claim', PARTIAL: 'Claim part', NOT_ELIGIBLE: 'Don\'t claim', NEEDS_REVIEW: 'Not decided' } as const;
const money = (r: AnyRecord) => [r.taxableValuePaise, r.cgstPaise, r.sgstPaise, r.igstPaise, r.taxPaise].map(toRupeesText);
const MONEY = ['Taxable value', 'CGST', 'SGST', 'IGST', 'Total GST'];

export async function recordsCsv(ctx: ServiceContext, type: GstRecordType, query: GstRecordsQuery): Promise<{ name: string; csv: string }> {
  if (!can(ctx, 'finance:report:export')) throw new AppError('FORBIDDEN', undefined, { required: ['finance:report:export'] });
  const { v, rows } = await load(ctx, type, query);
  const csv =
    type === 'sales' ? toCsv(['Date', 'Document', 'Number', 'Description', 'Kind', 'Rate %', 'HSN or SAC', ...MONEY, 'School GSTIN'], (rows as GstSaleRecordDTO[]).map((r) => [r.date, r.document, r.number, r.description, KIND[r.kind], r.rateBps / 100, r.hsnSac, ...money(r), r.gstin]))
    : type === 'purchases' ? toCsv(['Date', 'Number', 'Vendor', 'Vendor GSTIN', 'Vendor bill number', 'Rate %', ...MONEY, 'Decision', 'Claimed', 'Government file', 'Used in month', 'School GSTIN'], (rows as GstPurchaseRecordDTO[]).map((r) => [r.date, r.number, r.vendorName, r.vendorGstin, r.billNumber, r.rateBps / 100, ...money(r), CLAIM[r.itcStatus], toRupeesText(r.claimPaise), MATCH_RESULT_LABELS[r.result], r.creditMonth, r.gstin]))
    : toCsv(['HSN or SAC', 'Unit', 'Kind', 'Rate %', 'Quantity', ...MONEY], (rows as GstHsnRecordDTO[]).map((r) => [r.hsnSac, r.unit, KIND[r.kind], r.rateBps / 100, r.quantity, ...money(r)]));
  await auditFinance(v.f, undefined, { action: 'report.exported', entityType: 'gst_records', entityId: type, after: { month: v.month, gstin: v.gstin, rows: rows.length } });
  return { name: `gst-${type}-${v.month}.csv`, csv };
}
