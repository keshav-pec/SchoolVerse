import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import type { DocumentHeading, FeeDocumentKind } from '@shared';
import { AppError } from '../../../core/errors';
import { addDays } from '../../../core/dates';
import { auditFinance, emitFinance, fyCodeFor, nextNumber, type FinanceCtx } from '../core/context';
import { postJournal, type PostLine } from '../core/posting';
import type { ChartAccountDoc } from '../core/models';
import { determineWith, registrationFor, type GstBook } from '../../gst';
import { GstRegistration } from '../../gst/models';
import type { BaseDoc } from '../../../db/plugins/base';
import type { FinanceCommon } from '../core/fields';
import { FeeDocument, FeeDocumentLine, StudentLedgerEntry, type FeeDocumentDoc, type FeeDocumentLineDoc, type FeeHeadDoc } from './models';

/**
 * Pricing a fee line and issuing a document. Used by billing runs, late fees and debit notes, so every paper is made the same way:
 * the lines (a snapshot of price, discount and tax), the ledger row and the journal are written together, in one transaction.
 */

/** A priced line before it is saved: the document line without its ids, number and quantity. */
export type BuiltLine = Omit<FeeDocumentLineDoc, keyof BaseDoc | keyof FinanceCommon | 'documentId' | 'studentId' | 'lineNo' | 'qty' | 'originalLineId'> & { originalLineId?: string | null };

type LineGst = Pick<FeeDocumentLineDoc, 'gstKind' | 'hsnSac' | 'unit' | 'gstin' | 'gstReason'>;
/** A charge that no tax code covers, such as an opening balance or a bank's cheque charge. The reason says so; it is never called exempt. */
export const lineWithoutGst = (gstReason: string): LineGst => ({ gstKind: null, hsnSac: null, unit: null, gstin: null, gstReason });

interface PriceInput {
  gst: GstBook;
  head: FeeHeadDoc;
  /** The bill's date and campus pick the GST rate and the school's GST number. */
  date: string;
  locationId: string;
  basePaise: number;
  discountPaise: number;
  description: string;
  periodKey: string | null;
  feeItemId: string | null;
  sourceKey: string;
  explain: string[];
  awardIds: string[];
}
export type PriceProblem = 'TAX_CODE_MISSING' | 'GST_NUMBER_MISSING' | 'GST_EXEMPTION_NOT_ALLOWED';
export type PriceResult = { ok: true; line: BuiltLine } | { ok: false; code: PriceProblem; text: string };

/**
 * Price one line: discount first, then GST on what is left. GST comes from the GST module, and its answer is saved on the line. A line
 * whose GST is not known, or that must not be billed, comes back as a problem. A refundable deposit is not a sale: no GST, no concession.
 */
export function priceLine(input: PriceInput): PriceResult {
  const { gst, head, date, locationId, basePaise, discountPaise } = input;
  const net = basePaise - discountPaise;
  const isDeposit = head.isRefundableDeposit;
  const shared = {
    feeHeadId: head._id, feeItemId: input.feeItemId, description: input.description, periodKey: input.periodKey, basePaise, discountPaise, taxCodeId: head.taxCodeId, priceMode: head.priceMode, incomeAccountId: head.incomeAccountId, isDeposit,
    concessionAwardIds: input.awardIds, sourceKey: input.sourceKey,
  };
  if (isDeposit) {
    return { ok: true, line: { ...shared, rateBps: 0, taxableValuePaise: net, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, taxPaise: 0, totalPaise: net, explanation: input.explain.join(' · '), gstKind: 'OUT_OF_SCOPE', hsnSac: null, unit: null, gstin: registrationFor(gst, locationId, date)?.gstin ?? null, gstReason: 'A refundable deposit is given back, so it is not a sale and has no GST.' } };
  }
  const answer = determineWith(gst, { source: 'SALE', date, locationId, taxCodeId: head.taxCodeId, amountPaise: net, priceMode: head.priceMode });
  if (answer.status === 'BLOCKED') return { ok: false, code: answer.issue === 'GST_EXEMPTION_NOT_ALLOWED' ? 'GST_EXEMPTION_NOT_ALLOWED' : 'GST_NUMBER_MISSING', text: `${head.name}: ${answer.reason}` };
  if (!answer.amounts || !answer.kind) return { ok: false, code: 'TAX_CODE_MISSING', text: `${head.name} has no tax setting.` };
  const { taxableValuePaise, cgstPaise, sgstPaise, igstPaise, taxPaise, totalPaise } = answer.amounts;
  // A fee with no GST needs no tax sentence; the sums that matter (a part period, a discount) are what the parent reads.
  const explanation = [...input.explain, taxPaise > 0 ? answer.amounts.explanation : ''].filter(Boolean).join(' · ');
  return { ok: true, line: { ...shared, rateBps: answer.rateBps ?? 0, taxableValuePaise, cgstPaise, sgstPaise, igstPaise, taxPaise, totalPaise, explanation, gstKind: answer.kind, hsnSac: answer.hsnSac, unit: answer.unit, gstin: answer.gstin, gstReason: answer.reason } };
}

/** For one-off papers (a late fee, a debit note): the problem stops the action and says how to fix it. */
export function priceLineOrStop(input: PriceInput): BuiltLine {
  const priced = priceLine(input);
  if (!priced.ok) throw new AppError(priced.code, priced.code === 'TAX_CODE_MISSING' ? `${input.head.name} has no tax setting. Add a tax code to this fee type first.` : priced.text);
  return priced.line;
}

/** What GST calls this paper. Without a GST number it is a plain fee bill; deposits and charges outside GST don't change the name. */
export function headingOf(kind: FeeDocumentKind, lines: Pick<BuiltLine, 'gstKind' | 'gstin' | 'isDeposit'>[]): DocumentHeading {
  if (kind === 'CREDIT_NOTE') return 'CREDIT_NOTE';
  if (kind === 'DEBIT_NOTE') return 'DEBIT_NOTE';
  const sold = lines.filter((l) => l.gstin && !l.isDeposit);
  const taxable = sold.some((l) => l.gstKind === 'TAXABLE');
  const exempt = sold.some((l) => l.gstKind === 'EXEMPT' || l.gstKind === 'NIL_RATED');
  return taxable && exempt ? 'INVOICE_CUM_BILL_OF_SUPPLY' : taxable ? 'TAX_INVOICE' : exempt ? 'BILL_OF_SUPPLY' : 'FEE_BILL';
}

/** The next number for a bill, credit note or debit note, in the series of the school's GST number on it. */
export async function nextPaperNumber(f: FinanceCtx, db: ClientSession, prefix: 'BILL' | 'CN' | 'DN', date: string, gstin: string | null): Promise<string> {
  const registration = gstin ? await GstRegistration.findOne({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, gstin }).session(db).select('seriesNo').lean<{ seriesNo: number }>() : null;
  return nextNumber(f, db, prefix, fyCodeFor(date, f.entity.fyStartMonth), registration?.seriesNo ?? 1);
}

export const sumLines = (lines: BuiltLine[]) => ({
  basePaise: lines.reduce((s, l) => s + l.basePaise, 0),
  discountPaise: lines.reduce((s, l) => s + l.discountPaise, 0),
  taxableValuePaise: lines.reduce((s, l) => s + l.taxableValuePaise, 0),
  cgstPaise: lines.reduce((s, l) => s + l.cgstPaise, 0),
  sgstPaise: lines.reduce((s, l) => s + l.sgstPaise, 0),
  igstPaise: lines.reduce((s, l) => s + l.igstPaise, 0),
  taxPaise: lines.reduce((s, l) => s + l.taxPaise, 0),
  totalPaise: lines.reduce((s, l) => s + l.totalPaise, 0),
});

/** The credit side of a bill's journal: income per account (or the deposit liability), and output GST. */
export function creditSideOf(lines: BuiltLine[], roles: Map<string, ChartAccountDoc>, sign: 1 | -1 = 1): PostLine[] {
  const byAccount = new Map<string, number>();
  const add = (accountId: string, paise: number) => paise !== 0 && byAccount.set(accountId, (byAccount.get(accountId) ?? 0) + paise);
  for (const l of lines) add(l.incomeAccountId, l.taxableValuePaise);
  const gst = (role: string, paise: number) => {
    if (paise === 0) return;
    const account = roles.get(role);
    if (!account) throw new AppError('FINANCE_NOT_READY', 'The chart of accounts is missing the GST accounts. Use the standard chart in Finance Settings.', { role });
    add(account._id, paise);
  };
  gst('OUTPUT_CGST', lines.reduce((s, l) => s + l.cgstPaise, 0));
  gst('OUTPUT_SGST', lines.reduce((s, l) => s + l.sgstPaise, 0));
  gst('OUTPUT_IGST', lines.reduce((s, l) => s + l.igstPaise, 0));
  return [...byAccount.entries()].map(([accountId, paise]) => (sign === 1 ? { accountId, creditPaise: paise } : { accountId, debitPaise: paise }));
}

export interface IssueSpec {
  kind: Extract<FeeDocumentKind, 'BILL' | 'LATE_FEE' | 'DEBIT_NOTE' | 'OPENING'>;
  student: { studentId: string; enrollmentId: string | null; locationId: string; sessionId: string; classOfferingId: string | null };
  periodKey: string | null;
  issueDate: string;
  dueDate: string;
  graceDays: number;
  lines: BuiltLine[];
  planVersionId: string | null;
  runId: string | null;
  parentDocumentId: string | null;
  /** The journal's one-per-event key. */
  journalKey: string;
  memo: string;
  correlationId: string | null;
}

let seq = 0;
/** A number that only goes up inside this server, used to keep ledger rows of one transaction in order. */
export const nextSeq = () => Date.now() * 1000 + (seq = (seq + 1) % 1000);

/**
 * Makes one bill, late-fee bill or debit note in the caller's transaction: document, immutable lines, ledger row, journal
 * (Dr Student Receivable; Cr Income, output GST or the deposit liability), audit and event. Nothing here is skipped, so nothing can
 * be half written.
 */
export async function issueDocument(f: FinanceCtx, db: ClientSession, spec: IssueSpec, roles: Map<string, ChartAccountDoc>): Promise<FeeDocumentDoc> {
  const receivable = roles.get('STUDENT_RECEIVABLE');
  if (!receivable) throw new AppError('FINANCE_NOT_READY', 'The chart of accounts is missing the student receivable account. Use the standard chart in Finance Settings.');
  const totals = sumLines(spec.lines);
  if (totals.totalPaise <= 0) throw new AppError('ADJUSTMENT_INVALID', 'A bill must be for more than zero.');
  const documentId = randomUUID();
  const gstin = spec.lines.find((l) => l.gstin)?.gstin ?? null;
  const number = spec.kind === 'OPENING' ? await nextNumber(f, db, 'OPN', fyCodeFor(spec.issueDate, f.entity.fyStartMonth)) : await nextPaperNumber(f, db, spec.kind === 'DEBIT_NOTE' ? 'DN' : 'BILL', spec.issueDate, gstin);
  const base = { tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId };

  const { journal } = await postJournal(f, db, {
    eventType: spec.kind === 'BILL' ? 'bill.issued' : spec.kind === 'LATE_FEE' ? 'latefee.issued' : spec.kind === 'OPENING' ? 'opening.balance' : 'debit_note.issued',
    sourceKey: spec.journalKey, accountingDate: spec.issueDate, memo: spec.memo, sourceType: 'fee_document', sourceId: documentId, correlationId: spec.correlationId,
    lines: [{ accountId: receivable._id, debitPaise: totals.totalPaise, locationId: spec.student.locationId, studentId: spec.student.studentId }, ...creditSideOf(spec.lines, roles).map((l) => ({ ...l, locationId: spec.student.locationId, studentId: spec.student.studentId }))],
  });

  const [created] = await FeeDocument.create(
    [
      {
        _id: documentId, ...base, number, studentId: spec.student.studentId, enrollmentId: spec.student.enrollmentId, locationId: spec.student.locationId, sessionId: spec.student.sessionId, classOfferingId: spec.student.classOfferingId,
        kind: spec.kind, periodKey: spec.periodKey, issueDate: spec.issueDate, dueDate: spec.dueDate, graceDays: spec.graceDays, overdueAfter: addDays(spec.dueDate, spec.graceDays), basePaise: totals.basePaise, discountPaise: totals.discountPaise,
        taxableValuePaise: totals.taxableValuePaise, cgstPaise: totals.cgstPaise, sgstPaise: totals.sgstPaise, igstPaise: totals.igstPaise, totalPaise: totals.totalPaise, paidPaise: 0, creditedPaise: 0, balancePaise: totals.totalPaise,
        status: 'ISSUED', planVersionId: spec.planVersionId, runId: spec.runId, parentDocumentId: spec.parentDocumentId, journalId: journal._id, heading: headingOf(spec.kind, spec.lines), gstin, createdBy: f.system ? null : f.userId,
      },
    ],
    { session: db },
  );
  await FeeDocumentLine.create(spec.lines.map((l, i) => ({ ...base, documentId, studentId: spec.student.studentId, lineNo: i + 1, qty: 1, ...l })), { session: db, ordered: true });
  await StudentLedgerEntry.create(
    [{ ...base, studentId: spec.student.studentId, date: spec.issueDate, kind: spec.kind === 'DEBIT_NOTE' ? 'DEBIT_NOTE' : 'BILL', amountPaise: totals.totalPaise, documentId, journalId: journal._id, description: `${spec.kind === 'LATE_FEE' ? 'Late fee' : spec.kind === 'DEBIT_NOTE' ? 'Debit note' : spec.kind === 'OPENING' ? 'Opening balance' : 'Bill'} ${number}`, seq: nextSeq() }],
    { session: db },
  );
  await auditFinance(f, db, { action: 'fee_document.issued', entityType: 'fee_document', entityId: documentId, after: { number, kind: spec.kind, studentId: spec.student.studentId, totalPaise: totals.totalPaise, periodKey: spec.periodKey }, correlationId: spec.correlationId });
  await emitFinance(f, db, 'fee_demand.issued', { documentId, number, studentId: spec.student.studentId, totalPaise: totals.totalPaise, periodKey: spec.periodKey, kind: spec.kind });
  return created!.toObject() as FeeDocumentDoc;
}

/** Overdue is worked out from dates, never stored: due date plus grace days is before today, and something is still owed. */
export const isOverdue = (doc: Pick<FeeDocumentDoc, 'overdueAfter' | 'balancePaise' | 'status'>, today: string): boolean => doc.balancePaise > 0 && doc.status !== 'CANCELLED' && doc.overdueAfter < today;
