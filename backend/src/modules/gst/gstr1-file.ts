import type { Gstr1Figures } from '@shared';
import type { ReturnLine } from './models';

/**
 * The GSTR-1 file for the GST portal, and the only place that knows its layout. It follows the government's published format for the Returns
 * Offline Tool. When they change the format, change it here and raise the version: approved numbers never change with it.
 *
 * The school sells to parents only, so every sale is in "B2C (Others)", added up by rate. Credit notes are taken off, as the portal asks.
 */
export const GSTR1_LAYOUT_VERSION = 'GST3.2';

const rupees = (paise: number) => Number((paise / 100).toFixed(2));
/** The portal's own short names for units. Anything it does not know is "Others". */
const UNITS: Record<string, string> = { set: 'SET', sets: 'SET', piece: 'PCS', pieces: 'PCS', pcs: 'PCS', nos: 'NOS', number: 'NOS', numbers: 'NOS', pair: 'PRS', pairs: 'PRS', box: 'BOX', boxes: 'BOX', pack: 'PAC', packs: 'PAC', kg: 'KGS', kgs: 'KGS', litre: 'LTR', litres: 'LTR', metre: 'MTR', metres: 'MTR', dozen: 'DOZ', dozens: 'DOZ' };
const isService = (code: string) => code.startsWith('99');
const unitOf = (code: string, unit: string | null) => (isService(code) ? 'NA' : UNITS[unit?.trim().toLowerCase() ?? ''] ?? 'OTH');
const PAPERS: Record<string, { doc_num: number; doc_typ: string }> = { Bill: { doc_num: 1, doc_typ: 'Invoices for outward supply' }, 'Debit note': { doc_num: 4, doc_typ: 'Debit Note' }, 'Credit note': { doc_num: 5, doc_typ: 'Credit Note' } };

function group<T>(rows: T[], key: (r: T) => string): T[][] {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(key(r), [...(out.get(key(r)) ?? []), r]);
  return [...out.values()];
}
const sum = <T>(rows: T[], pick: (r: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
const taxes = (rows: { cgstPaise: number; sgstPaise: number; igstPaise: number }[]) => ({ iamt: rupees(sum(rows, (r) => r.igstPaise)), camt: rupees(sum(rows, (r) => r.cgstPaise)), samt: rupees(sum(rows, (r) => r.sgstPaise)), csamt: 0 });

export function gstr1File(input: { gstin: string; month: string; figures: Gstr1Figures; lines: ReturnLine[] }): Record<string, unknown> {
  const { gstin, month, figures, lines } = input;
  const place = gstin.slice(0, 2);
  const b2cs = group(lines.filter((l) => l.kind === 'TAXABLE'), (l) => `${l.rateBps}|${l.igstPaise !== 0}`).map((g) => ({
    sply_ty: g[0]!.igstPaise !== 0 ? 'INTER' : 'INTRA', rt: g[0]!.rateBps / 100, typ: 'OE', pos: place, txval: rupees(sum(g, (l) => l.taxableValuePaise)), ...taxes(g),
  }));
  const coded = figures.hsn.filter((h) => h.hsnSac);
  const hsn = group(coded, (h) => [h.hsnSac, unitOf(h.hsnSac!, h.unit), h.rateBps].join('|')).map((g, i) => ({
    num: i + 1, hsn_sc: g[0]!.hsnSac, uqc: unitOf(g[0]!.hsnSac!, g[0]!.unit), qty: isService(g[0]!.hsnSac!) ? 0 : sum(g, (h) => h.quantity), rt: g[0]!.rateBps / 100, txval: rupees(sum(g, (h) => h.taxableValuePaise)), ...taxes(g),
  }));
  const papers = group(figures.documents, (d) => d.document).map((g) => ({
    ...(PAPERS[g[0]!.document] ?? PAPERS.Bill!), docs: g.map((d, i) => ({ num: i + 1, from: d.from, to: d.to, totnum: d.count, cancel: 0, net_issue: d.count })),
  }));
  return {
    gstin, fp: `${month.slice(5, 7)}${month.slice(0, 4)}`, version: GSTR1_LAYOUT_VERSION, hash: 'hash',
    ...(b2cs.length ? { b2cs } : {}),
    ...(figures.exemptPaise || figures.nilRatedPaise || figures.outOfScopePaise ? { nil: { inv: [{ sply_ty: 'INTRAB2C', expt_amt: rupees(figures.exemptPaise), nil_amt: rupees(figures.nilRatedPaise), ngsup_amt: rupees(figures.outOfScopePaise) }] } } : {}),
    ...(hsn.length ? { hsn: { hsn_b2c: hsn } } : {}),
    ...(papers.length ? { doc_issue: { doc_det: papers } } : {}),
  };
}
