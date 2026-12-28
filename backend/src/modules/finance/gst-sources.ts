import { registerGstSource } from '../gst/sources';
import { TaxLine, type TaxLineDoc } from './accounting/models';
import type { FinanceCtx } from './core/context';
import { FeeDocument, FeeDocumentLine, FeeHead, type FeeDocumentDoc, type FeeDocumentLineDoc } from './fees/models';

/**
 * What Finance lets the GST module read: fee bills and their notes (sales), expenses and vendor bills (purchases), and which fee types use
 * a tax code. GST never sees a student. Loading this file registers the sources, as `banking/sources.ts` does for bank matching.
 */

const dates = (from?: string, to?: string) => (from || to ? { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } : null);
const scope = (f: FinanceCtx) => ({ tenantId: f.tenantId, legalEntityId: f.legalEntityId });

registerGstSource({
  type: 'fees',
  async outward(f, range) {
    const issued = dates(range.from, range.to);
    const docs = await FeeDocument.find({ ...scope(f), kind: { $in: ['BILL', 'LATE_FEE', 'DEBIT_NOTE', 'CREDIT_NOTE'] }, ...(issued ? { issueDate: issued } : {}), ...(range.locationIds ? { locationId: { $in: range.locationIds } } : {}) }).select('_id kind').lean<Pick<FeeDocumentDoc, '_id' | 'kind'>[]>();
    const kind = new Map(docs.map((d) => [d._id, d.kind]));
    const lines = await FeeDocumentLine.find({ tenantId: f.tenantId, documentId: { $in: docs.map((d) => d._id) }, isDeposit: false }).lean<FeeDocumentLineDoc[]>();
    return lines.map((l) => ({
      sign: kind.get(l.documentId) === 'CREDIT_NOTE' ? -1 : 1, taxCodeId: l.taxCodeId, kind: l.gstKind ?? null, rateBps: l.rateBps, hsnSac: l.hsnSac ?? null,
      taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise,
    }));
  },
  async taxCodeUses(f) {
    const heads = await FeeHead.find({ ...scope(f), status: 'ACTIVE', isRefundableDeposit: false }).sort({ name: 1 }).select('name taxCodeId').lean<{ _id: string; name: string; taxCodeId: string | null }[]>();
    return heads.map((h) => ({ id: h._id, label: h.name, taxCodeId: h.taxCodeId }));
  },
  async gstinUse(f, gstin) {
    const filter = { ...scope(f), gstin };
    const at = (order: 1 | -1) => FeeDocument.findOne(filter).sort({ issueDate: order }).select('issueDate').lean<{ issueDate: string }>();
    const [count, first, last] = await Promise.all([FeeDocument.countDocuments(filter), at(1), at(-1)]);
    return { count, firstDate: first?.issueDate ?? null, lastDate: last?.issueDate ?? null };
  },
});

registerGstSource({
  type: 'purchases',
  async inward(f, range) {
    const on = dates(range.from, range.to);
    const rows = await TaxLine.find({ ...scope(f), voided: false, ...(on ? { date: on } : {}), ...(range.locationIds ? { locationId: { $in: range.locationIds } } : {}) }).sort({ date: 1 }).lean<TaxLineDoc[]>();
    return rows.map((l) => ({ lineId: l._id, sourceNumber: l.sourceNumber, date: l.date, taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise, taxPaise: l.taxPaise, itcStatus: l.itcStatus }));
  },
  async gstinUse(f, gstin) {
    const filter = { ...scope(f), gstin, voided: false };
    const at = (order: 1 | -1) => TaxLine.findOne(filter).sort({ date: order }).select('date').lean<{ date: string }>();
    const [count, first, last] = await Promise.all([TaxLine.countDocuments(filter), at(1), at(-1)]);
    return { count, firstDate: first?.date ?? null, lastDate: last?.date ?? null };
  },
});
