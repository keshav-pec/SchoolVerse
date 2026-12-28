import { gstWords, stateTaxLabel, type BillPaperDTO } from '@shared';
import { AppError } from '../../../core/errors';
import type { ServiceContext } from '../../../platform/rbac/tenant-context';
import { ClassOffering } from '../../academic/offering.model';
import { isEducationExemption } from '../../gst/determine';
import { assertParentCanAccess, assertParentRole } from '../../students/parent-access';
import { financeCtx, type FinanceCtx } from '../core/context';
import { TaxCode, type TaxCodeDoc } from '../core/models';
import { studentLabels } from '../core/people';
import { loadDocument, paperOf } from './account.service';
import { sumLines } from './documents';
import { FeeDocument, FeeDocumentLine, type FeeDocumentDoc, type FeeDocumentLineDoc } from './models';

/** One bill as it prints. The office and the family get the same paper, so both read the same GST. */

type GstLine = Pick<FeeDocumentLineDoc, 'gstKind' | 'rateBps' | 'taxCodeId' | 'isDeposit'>;

/** Each line's GST in plain words. Null for a line made before GST was saved, or a charge no tax code covers: nothing is guessed. */
export async function gstWordsFor(f: FinanceCtx, lines: GstLine[]): Promise<(line: GstLine) => string | null> {
  const ids = [...new Set(lines.filter((l) => l.gstKind === 'EXEMPT').map((l) => l.taxCodeId).filter((x): x is string => !!x))];
  const codes = ids.length ? await TaxCode.find({ tenantId: f.tenantId, _id: { $in: ids } }).select('category educationExemption').lean<Pick<TaxCodeDoc, '_id' | 'category' | 'educationExemption'>[]>() : [];
  const education = new Set(codes.filter(isEducationExemption).map((c) => c._id));
  return (l) => (l.gstKind ? gstWords({ kind: l.gstKind, rateBps: l.rateBps, education: education.has(l.taxCodeId ?? ''), isDeposit: l.isDeposit }) : null);
}

async function toPaper(f: FinanceCtx, d: FeeDocumentDoc): Promise<BillPaperDTO> {
  const [labels, lines, offering, original] = await Promise.all([
    studentLabels(f, [d.studentId]),
    FeeDocumentLine.find({ tenantId: f.tenantId, documentId: d._id }).sort({ lineNo: 1 }).lean<FeeDocumentLineDoc[]>(),
    d.classOfferingId ? ClassOffering.findOne({ _id: d.classOfferingId, tenantId: f.tenantId }).select('displayName').lean<{ displayName: string }>() : null,
    d.parentDocumentId && (d.kind === 'CREDIT_NOTE' || d.kind === 'DEBIT_NOTE') ? FeeDocument.findOne({ _id: d.parentDocumentId, tenantId: f.tenantId }).select('number issueDate').lean<{ number: string; issueDate: string }>() : null,
  ]);
  const words = await gstWordsFor(f, lines);
  const { heading, gstin } = paperOf(f, d);
  const { taxableValuePaise, cgstPaise, sgstPaise, igstPaise } = sumLines(lines);
  return {
    schoolName: f.entity.name, schoolAddress: f.entity.address, gstin, heading, number: d.number, against: original ? { number: original.number, date: original.issueDate } : null,
    issueDate: d.issueDate, dueDate: d.kind === 'CREDIT_NOTE' ? null : d.dueDate, studentName: labels.get(d.studentId)?.name ?? 'Student', admissionNumber: labels.get(d.studentId)?.admissionNumber ?? null, className: offering?.displayName ?? null,
    stateTax: stateTaxLabel(gstin?.slice(0, 2)),
    lines: lines.map((l) => ({
      description: l.description, hsnSac: l.hsnSac ?? null, unit: l.unit ?? null, basePaise: l.basePaise, discountPaise: l.discountPaise, taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise,
      taxPaise: l.taxPaise, totalPaise: l.totalPaise, gst: words(l),
    })),
    totals: { taxableValuePaise, cgstPaise, sgstPaise, igstPaise, totalPaise: d.totalPaise }, paidPaise: d.paidPaise, balancePaise: d.balancePaise,
  };
}

export async function getBillPaper(ctx: ServiceContext, id: string): Promise<BillPaperDTO> {
  const f = await financeCtx(ctx);
  return toPaper(f, await loadDocument(ctx, f, id));
}

/** Only a bill of the parent's own child, and only when the school lets them see fees. Any other id is a 404. */
export async function getBillPaperForParent(ctx: ServiceContext, id: string): Promise<BillPaperDTO> {
  assertParentRole(ctx);
  const f = await financeCtx(ctx);
  const doc = await FeeDocument.findOne({ _id: id, tenantId: f.tenantId }).lean<FeeDocumentDoc>();
  if (!doc) throw AppError.notFound('Bill not found.');
  await assertParentCanAccess(ctx, doc.studentId, 'FEES');
  return toPaper(f, doc);
}
