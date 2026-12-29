import { randomUUID } from 'node:crypto';
import type { GstHead, GstPaymentDTO } from '@shared';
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

/** What the school paid to the government, or set off with claimed credit: a record of what was done on the GST portal and at the bank. Nothing is filed from here. */

const HEAD_ROLE: Record<GstHead, { output: string; input: string }> = { CGST: { output: 'OUTPUT_CGST', input: 'INPUT_CGST' }, SGST: { output: 'OUTPUT_SGST', input: 'INPUT_SGST' }, IGST: { output: 'OUTPUT_IGST', input: 'INPUT_IGST' } };

const dto = (p: GstPaymentDoc): GstPaymentDTO => ({ paymentId: p._id, month: p.month, kind: p.kind, head: p.head, amountPaise: p.amountPaise, challanRef: p.challanRef, bankAccountId: p.bankAccountId, paidOn: p.paidOn, journalId: p.journalId });

async function balanceOf(f: FinanceCtx, accountId: string) {
  const rows = await JournalLine.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, accountId }).select('debitPaise creditPaise').lean<{ debitPaise: number; creditPaise: number }[]>();
  return { debit: rows.reduce((s, r) => s + r.debitPaise, 0), credit: rows.reduce((s, r) => s + r.creditPaise, 0) };
}

export async function createGstPayment(ctx: ServiceContext, data: { month: string; kind: GstPaymentDTO['kind']; head: GstHead; amountPaise: number; bankAccountId?: string | undefined; challanRef?: string | null | undefined; paidOn?: string | null | undefined }): Promise<GstPaymentDTO> {
  const f = await financeCtx(ctx);
  const date = data.paidOn ?? (await todayFor(ctx));
  const row = await withTransaction(async (db) => {
    const roles = await rolesMap(f, db);
    const output = roles.get(HEAD_ROLE[data.head].output);
    const input = roles.get(HEAD_ROLE[data.head].input);
    if (!output || !input) throw new AppError('FINANCE_NOT_READY', 'The chart of accounts is missing the GST accounts. Use the standard chart in Finance Settings.');
    const out = await balanceOf(f, output._id);
    if (data.amountPaise > out.credit - out.debit) throw new AppError('ALLOCATION_INVALID', `Only ${formatMoney(Math.max(0, out.credit - out.debit))} of ${data.head} output tax is still to be paid.`);
    let credit: string;
    if (data.kind === 'USE_ITC') {
      const inp = await balanceOf(f, input._id);
      if (data.amountPaise > inp.debit - inp.credit) throw new AppError('ALLOCATION_INVALID', `Only ${formatMoney(Math.max(0, inp.debit - inp.credit))} of ${data.head} input tax credit is available.`);
      credit = input._id;
    } else {
      const bank = await BankAccount.findOne({ _id: data.bankAccountId, tenantId: f.tenantId, legalEntityId: f.legalEntityId, status: 'ACTIVE' }).session(db).lean<BankAccountDoc>();
      if (!bank) throw AppError.notFound('Bank account not found.');
      credit = bank.glAccountId;
    }
    const id = randomUUID();
    const { journal } = await postJournal(f, db, { eventType: data.kind === 'USE_ITC' ? 'gst.itc_used' : 'gst.paid', sourceKey: `gst_payment:${id}`, accountingDate: date, memo: `${data.head} for ${data.month}: ${data.kind === 'USE_ITC' ? 'input tax credit used' : 'paid'}${data.challanRef ? ` (${data.challanRef})` : ''}`, sourceType: 'gst_payment', sourceId: id, lines: [{ accountId: output._id, debitPaise: data.amountPaise }, { accountId: credit, creditPaise: data.amountPaise }] });
    const [p] = await GstPayment.create([{ _id: id, tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId, month: data.month, kind: data.kind, head: data.head, amountPaise: data.amountPaise, challanRef: data.challanRef ?? null, bankAccountId: data.bankAccountId ?? null, paidOn: date, journalId: journal._id, createdBy: ctx.userId }], { session: db });
    await auditFinance(f, db, { action: 'gst_payment.recorded', entityType: 'gst_payment', entityId: id, after: { month: data.month, kind: data.kind, head: data.head, amountPaise: data.amountPaise } });
    return p!.toObject() as GstPaymentDoc;
  });
  return dto(row);
}

export async function listGstPayments(ctx: ServiceContext, month?: string): Promise<GstPaymentDTO[]> {
  const f = await financeCtx(ctx);
  return (await GstPayment.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, ...(month ? { month } : {}) }).sort({ paidOn: -1, createdAt: -1 }).limit(200).lean<GstPaymentDoc[]>()).map(dto);
}
