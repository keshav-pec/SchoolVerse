import { registerGstSource } from '../gst/sources';
import { Expense, ExpenseCategory, TaxLine, Vendor, VendorBill, type ExpenseCategoryDoc, type ExpenseDoc, type TaxLineDoc, type VendorBillDoc } from './accounting/models';
import type { FinanceCtx } from './core/context';
import { FeeDocument, FeeDocumentLine, FeeHead, type FeeDocumentDoc, type FeeDocumentLineDoc } from './fees/models';

/**
 * What Finance lets the GST module read: fee bills and their notes (sales), expenses and vendor bills (purchases), and which fee types use
 * a tax code. GST never sees a student. Loading this file registers the sources, as `banking/sources.ts` does for bank matching.
 */

const dates = (from?: string, to?: string) => (from || to ? { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } : null);
const scope = (f: FinanceCtx) => ({ tenantId: f.tenantId, legalEntityId: f.legalEntityId });

const SOLD: FeeDocumentDoc['kind'][] = ['BILL', 'LATE_FEE', 'DEBIT_NOTE', 'CREDIT_NOTE'];
const DOCUMENT_NAME: Partial<Record<FeeDocumentDoc['kind'], string>> = { BILL: 'Bill', LATE_FEE: 'Late fee', DEBIT_NOTE: 'Debit note', CREDIT_NOTE: 'Credit note' };

registerGstSource({
  type: 'fees',
  async outward(f, range) {
    const issued = dates(range.from, range.to);
    const taxed = range.taxedOnly ? { $or: [{ cgstPaise: { $gt: 0 } }, { igstPaise: { $gt: 0 } }] } : {};
    const docs = await FeeDocument.find({ ...scope(f), kind: { $in: SOLD }, ...(issued ? { issueDate: issued } : {}), ...(range.madeAfter ? { createdAt: { $gte: range.madeAfter } } : {}), ...(range.locationIds ? { locationId: { $in: range.locationIds } } : {}), ...taxed }).select('_id kind number issueDate gstin locationId').lean<Pick<FeeDocumentDoc, '_id' | 'kind' | 'number' | 'issueDate' | 'gstin' | 'locationId'>[]>();
    const byId = new Map(docs.map((d) => [d._id, d]));
    const lines = await FeeDocumentLine.find({ tenantId: f.tenantId, documentId: { $in: docs.map((d) => d._id) }, isDeposit: false, ...taxed }).lean<FeeDocumentLineDoc[]>();
    return lines.map((l) => {
      const doc = byId.get(l.documentId)!;
      return {
        lineId: l._id, sourceType: 'fee_document', sourceId: l.documentId, number: doc.number, document: DOCUMENT_NAME[doc.kind] ?? 'Bill', locationId: doc.locationId, date: doc.issueDate, description: l.description, sign: doc.kind === 'CREDIT_NOTE' ? -1 : 1, taxCodeId: l.taxCodeId, kind: l.gstKind ?? null, rateBps: l.rateBps, hsnSac: l.hsnSac ?? null, unit: l.unit ?? null, quantity: l.qty ?? 1,
        taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise, taxPaise: l.cgstPaise + l.sgstPaise + l.igstPaise, gstin: l.gstin ?? doc.gstin ?? null,
      };
    });
  },
  /** Late fees are numbered with the bills, so they are listed as bills. A bill with only a deposit has a number too. */
  async papers(f, range) {
    const issued = dates(range.from, range.to);
    const docs = await FeeDocument.find({ ...scope(f), kind: { $in: SOLD }, ...(issued ? { issueDate: issued } : {}) }).select('kind number gstin locationId').lean<Pick<FeeDocumentDoc, '_id' | 'kind' | 'number' | 'gstin' | 'locationId'>[]>();
    return docs.map((d) => ({ number: d.number, document: d.kind === 'LATE_FEE' ? 'Bill' : DOCUMENT_NAME[d.kind] ?? 'Bill', locationId: d.locationId, gstin: d.gstin ?? null }));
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
    const ids = (type: TaxLineDoc['sourceType']) => [...new Set(rows.filter((r) => r.sourceType === type).map((r) => r.sourceId))];
    const [expenses, bills, vendors, categories] = await Promise.all([
      Expense.find({ tenantId: f.tenantId, _id: { $in: ids('expense') } }).select('categoryId description journalId').lean<Pick<ExpenseDoc, '_id' | 'categoryId' | 'description' | 'journalId'>[]>(),
      VendorBill.find({ tenantId: f.tenantId, _id: { $in: ids('vendor_bill') } }).select('lines.categoryId lines.description journalId').lean<Pick<VendorBillDoc, '_id' | 'lines' | 'journalId'>[]>(),
      Vendor.find(scope(f)).select('name').lean<{ _id: string; name: string }[]>(),
      ExpenseCategory.find(scope(f)).select('defaultItcStatus').lean<Pick<ExpenseCategoryDoc, '_id' | 'defaultItcStatus'>[]>(),
    ]);
    type Bought = { categoryId: string; description: string } | undefined;
    const parents = new Map<string, { journalId: string | null; lineOf: (number: string) => Bought }>([...expenses.map((e) => [e._id, { journalId: e.journalId, lineOf: () => e }] as const), ...bills.map((b) => [b._id, { journalId: b.journalId, lineOf: (n: string) => b.lines[Number(n.split('#')[1]) - 1] }] as const)]);
    const names = new Map(vendors.map((v) => [v._id, v.name]));
    const defaults = new Map(categories.map((c) => [c._id, c.defaultItcStatus]));
    return rows.map((l) => {
      const parent = parents.get(l.sourceId);
      const bought = parent?.lineOf(l.sourceNumber);
      const journalId = parent?.journalId ?? null;
      return {
        lineId: l._id, sourceType: l.sourceType, sourceId: l.sourceId, sourceNumber: l.sourceNumber, description: bought?.description ?? '', locationId: l.locationId, date: l.date, rateBps: l.rateBps, taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise, taxPaise: l.taxPaise,
        itcStatus: l.itcStatus, claimPaise: l.claimPaise ?? null, giveUps: l.giveUps ?? [], decidedByPerson: Boolean(l.decidedBy), decisionReason: l.decisionReason, posted: journalId !== null, journalId,
        vendorId: l.vendorId, vendorName: l.vendorId ? names.get(l.vendorId) ?? null : null, vendorGstin: l.vendorGstin ?? null, vendorBillNumber: l.vendorBillNumber ?? null, gstin: l.gstin ?? null, categoryDefault: defaults.get(bought?.categoryId ?? '') ?? null,
      };
    });
  },
  async gstinUse(f, gstin) {
    const filter = { ...scope(f), gstin, voided: false };
    const at = (order: 1 | -1) => TaxLine.findOne(filter).sort({ date: order }).select('date').lean<{ date: string }>();
    const [count, first, last] = await Promise.all([TaxLine.countDocuments(filter), at(1), at(-1)]);
    return { count, firstDate: first?.date ?? null, lastDate: last?.date ?? null };
  },
});
