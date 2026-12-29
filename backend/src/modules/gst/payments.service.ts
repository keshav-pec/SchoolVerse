import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { GST_RETURN_STATUSES, isApproved, type GstHead, type GstPaymentDTO, type Gstr3bFigures } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { todayFor } from '../staff/status';
import { rolesMap } from '../finance/core/chart.service';
import { auditFinance, financeCtx, type FinanceCtx } from '../finance/core/context';
import { BankAccount, JournalLine, type BankAccountDoc } from '../finance/core/models';
import { formatMoney } from '../finance/core/money';
import { postJournal } from '../finance/core/posting';
import { GstPayment, type GstPaymentDoc } from '../finance/accounting/models';
import { registerMatchSource } from '../finance/banking/sources';
import { normRef } from '../finance/collections/collection.service';
import { monthName } from './file-2b';
import { GstReturn, GstReturnVersion, type GstReturnDoc, type GstReturnPayment, type GstReturnVersionDoc } from './models';
import { HEAD_NAME, HEADS, totalOf } from './tax';

/** What the school paid to the government, or set off with claimed credit: a record of what was done on the GST portal and at the bank. Nothing is filed from here. */

const HEAD_ROLE: Record<GstHead, { output: string; input: string }> = { CGST: { output: 'OUTPUT_CGST', input: 'INPUT_CGST' }, SGST: { output: 'OUTPUT_SGST', input: 'INPUT_SGST' }, IGST: { output: 'OUTPUT_IGST', input: 'INPUT_IGST' } };

const entity = (f: FinanceCtx) => ({ tenantId: f.tenantId, legalEntityId: f.legalEntityId });
const dto = (p: GstPaymentDoc): GstPaymentDTO => ({ paymentId: p._id, month: p.month, kind: p.kind, head: p.head, creditHead: p.creditHead ?? null, amountPaise: p.amountPaise, challanRef: p.challanRef, bankAccountId: p.bankAccountId, paidOn: p.paidOn, journalId: p.journalId });

async function balanceOf(f: FinanceCtx, accountId: string) {
  const rows = await JournalLine.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, accountId }).select('debitPaise creditPaise').lean<{ debitPaise: number; creditPaise: number }[]>();
  return { debit: rows.reduce((s, r) => s + r.debitPaise, 0), credit: rows.reduce((s, r) => s + r.creditPaise, 0) };
}

export async function createGstPayment(ctx: ServiceContext, data: { month: string; kind: 'PAY_LIABILITY' | 'USE_ITC'; head: GstHead; creditHead?: GstHead | undefined; amountPaise: number; bankAccountId?: string | undefined; challanRef?: string | null | undefined; paidOn?: string | null | undefined }): Promise<GstPaymentDTO> {
  const f = await financeCtx(ctx);
  const date = data.paidOn ?? (await todayFor(ctx));
  if (!(await GstPayment.exists({ ...entity(f), month: data.month, returnId: null }))) {
    const used = await GstReturn.exists({ ...entity(f), month: data.month, type: 'GSTR3B', status: { $in: GST_RETURN_STATUSES.filter(isApproved) } });
    if (used) throw new AppError('GST_RETURN_STATE', `GSTR-3B for ${monthName(data.month)} is approved. Record the payment on that return, so it is not paid twice.`);
  }
  /** IGST credit may pay CGST or SGST too. Without a choice, a tax is paid with its own credit. */
  const from = data.creditHead ?? data.head;
  const row = await withTransaction(async (db) => {
    const roles = await rolesMap(f, db);
    const output = roles.get(HEAD_ROLE[data.head].output);
    const input = roles.get(HEAD_ROLE[from].input);
    if (!output || !input) throw new AppError('FINANCE_NOT_READY', 'The chart of accounts is missing the GST accounts. Use the standard chart in Finance Settings.');
    const out = await balanceOf(f, output._id);
    if (data.amountPaise > out.credit - out.debit) throw new AppError('ALLOCATION_INVALID', `Only ${formatMoney(Math.max(0, out.credit - out.debit))} of ${data.head} output tax is still to be paid.`);
    let credit: string;
    if (data.kind === 'USE_ITC') {
      const inp = await balanceOf(f, input._id);
      if (data.amountPaise > inp.debit - inp.credit) throw new AppError('ALLOCATION_INVALID', `Only ${formatMoney(Math.max(0, inp.debit - inp.credit))} of ${from} input tax credit is available.`);
      credit = input._id;
    } else {
      const bank = await BankAccount.findOne({ _id: data.bankAccountId, tenantId: f.tenantId, legalEntityId: f.legalEntityId, status: 'ACTIVE' }).session(db).lean<BankAccountDoc>();
      if (!bank) throw AppError.notFound('Bank account not found.');
      credit = bank.glAccountId;
    }
    const id = randomUUID();
    const { journal } = await postJournal(f, db, { eventType: data.kind === 'USE_ITC' ? 'gst.itc_used' : 'gst.paid', sourceKey: `gst_payment:${id}`, accountingDate: date, memo: `${data.head} for ${data.month}: ${data.kind === 'USE_ITC' ? `${from === data.head ? '' : `${from} `}input tax credit used` : 'paid'}${data.challanRef ? ` (${data.challanRef})` : ''}`, sourceType: 'gst_payment', sourceId: id, lines: [{ accountId: output._id, debitPaise: data.amountPaise }, { accountId: credit, creditPaise: data.amountPaise }] });
    const [p] = await GstPayment.create([{ _id: id, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, month: data.month, kind: data.kind, head: data.head, creditHead: data.kind === 'USE_ITC' ? from : null, amountPaise: data.amountPaise, challanRef: data.challanRef ?? null, bankAccountId: data.bankAccountId ?? null, paidOn: date, journalId: journal._id, createdBy: ctx.userId }], { session: db });
    await auditFinance(f, db, { action: 'gst_payment.recorded', entityType: 'gst_payment', entityId: id, after: { month: data.month, kind: data.kind, head: data.head, amountPaise: data.amountPaise } });
    return p!.toObject() as GstPaymentDoc;
  });
  return dto(row);
}

export async function listGstPayments(ctx: ServiceContext, month?: string): Promise<GstPaymentDTO[]> {
  const f = await financeCtx(ctx);
  return (await GstPayment.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, ...(month ? { month } : {}) }).sort({ paidOn: -1, createdAt: -1 }).limit(200).lean<GstPaymentDoc[]>()).map(dto);
}

// ───────────────────────────────────────────────────────────── the tax of an approved GSTR-3B

/** The month's tax was typed in by hand: all of it that is still open or, with `any`, some of it. By hand no GST number is named, so the month's returns are taken together. */
export async function manualTaxPaid(f: FinanceCtx, month: string, any = false): Promise<boolean> {
  const rows = await GstPayment.find({ ...entity(f), month, returnId: null }).select('kind amountPaise').lean<Pick<GstPaymentDoc, 'kind' | 'amountPaise'>[]>();
  if (rows.length === 0 || any) return rows.length > 0;
  const open = await GstReturn.find({ ...entity(f), month, type: 'GSTR3B', payment: null, versionId: { $ne: null } }).lean<GstReturnDoc[]>();
  const versions = await GstReturnVersion.find({ tenantId: f.tenantId, _id: { $in: open.map((r) => r.versionId!) } }).lean<GstReturnVersionDoc[]>();
  const owed = open.reduce((s, r) => s + totalOf(r.filing?.portal ?? (versions.find((v) => v._id === r.versionId)!.figures as Gstr3bFigures).toPay), 0);
  return rows.filter((r) => r.kind === 'PAY_LIABILITY').reduce((s, r) => s + r.amountPaise, 0) >= owed;
}

/**
 * One balanced entry for a month: the tax owed is emptied with credit and with money from the bank, and interest and late fees are a cost.
 * A claim that was taken back after it was used is paid in money too, which puts that credit account right again.
 */
export async function payReturn(f: FinanceCtx, db: ClientSession, input: { row: GstReturnDoc; figures: Gstr3bFigures; paidOn: string; bank: string | null; challanNumber: string | null; interestPaise: number; lateFeePaise: number }): Promise<GstReturnPayment> {
  const { row, figures, paidOn, interestPaise, lateFeePaise } = input;
  const roles = await rolesMap(f, db);
  const account = (role: string) => {
    const a = roles.get(role);
    if (!a) throw new AppError('FINANCE_NOT_READY', 'The chart of accounts is missing the GST accounts. Use the standard chart in Finance Settings.');
    return a._id;
  };
  const cash = row.filing?.portal ?? figures.toPay;
  const cashPaise = totalOf(cash);
  const costs = interestPaise + lateFeePaise;
  const bank = input.bank ? await BankAccount.findOne({ _id: input.bank, ...entity(f), status: 'ACTIVE' }).session(db).lean<BankAccountDoc>() : null;
  if (input.bank && !bank) throw AppError.notFound('Bank account not found.');
  const side = (accountId: string, debit: number) => (debit >= 0 ? { accountId, debitPaise: debit } : { accountId, creditPaise: -debit });
  const lines = HEADS.flatMap((h) => {
    const head = HEAD_NAME[h];
    const byCredit = figures.used.filter((u) => u.tax === head).reduce((s, u) => s + u.paise, 0);
    const spent = figures.used.filter((u) => u.credit === head).reduce((s, u) => s + u.paise, 0);
    return [side(account(HEAD_ROLE[head].output), byCredit + cash[h] - figures.takenBackOwed[h]), side(account(HEAD_ROLE[head].input), figures.takenBackOwed[h] - spent)];
  });
  if (costs > 0) lines.push({ accountId: account('GENERAL_EXPENSE'), debitPaise: costs });
  if (bank) lines.push({ accountId: bank.glAccountId, creditPaise: cashPaise + costs });
  const { journal } = await postJournal(f, db, { eventType: 'gst.paid', sourceKey: `gst_return_payment:${row._id}`, accountingDate: paidOn, memo: `GST for ${monthName(row.month)}, ${row.gstin}${input.challanNumber ? ` (${input.challanNumber})` : ''}`, sourceType: 'gst_return', sourceId: row._id, lines });
  const base = { tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, month: row.month, returnId: row._id, challanRef: input.challanNumber, paidOn, journalId: journal._id, createdBy: f.userId };
  const fromBank = { ...base, bankAccountId: bank?._id ?? null, creditHead: null };
  await GstPayment.insertMany([
    ...HEADS.filter((h) => cash[h] > 0).map((h) => ({ ...fromBank, kind: 'PAY_LIABILITY' as const, head: HEAD_NAME[h], amountPaise: cash[h] })),
    ...figures.used.map((u) => ({ ...base, bankAccountId: null, kind: 'USE_ITC' as const, head: u.tax, creditHead: u.credit, amountPaise: u.paise })),
    ...(interestPaise > 0 ? [{ ...fromBank, kind: 'INTEREST' as const, head: null, amountPaise: interestPaise }] : []),
    ...(lateFeePaise > 0 ? [{ ...fromBank, kind: 'LATE_FEE' as const, head: null, amountPaise: lateFeePaise }] : []),
  ], { session: db });
  return { paidOn, cashPaise, creditUsedPaise: figures.used.reduce((s, u) => s + u.paise, 0), interestPaise, lateFeePaise, challanNumber: input.challanNumber, bankAccountId: bank?._id ?? null, journalId: journal._id, recordedBy: f.userId };
}

/** The bank shows one line for a challan, so the rows that share an entry are matched together. */
registerMatchSource({
  type: 'gst_payment',
  async list(f, bankAccountId, db) {
    const rows = await GstPayment.find({ ...entity(f), bankAccountId, journalId: { $ne: null } }).session(db ?? null).lean<GstPaymentDoc[]>();
    return [...new Set(rows.map((r) => r.journalId!))].map((id) => {
      const mine = rows.filter((r) => r.journalId === id);
      const { paidOn, challanRef, month } = mine[0]!;
      return { type: 'gst_payment', id, side: 'OUT' as const, amountPaise: mine.reduce((s, r) => s + r.amountPaise, 0), date: paidOn, reference: challanRef, referenceNorm: normRef(challanRef), payer: null, label: `GST for ${monthName(month)}`, verified: true };
    });
  },
});
