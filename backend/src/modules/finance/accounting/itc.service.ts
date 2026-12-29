import type { ClientSession } from 'mongoose';
import type { GstHeads } from '@shared';
import { AppError } from '../../../core/errors';
import { claimLeft, HEADS, lessHeads, NO_GST, totalOf } from '../../gst/tax';
import { todayFor } from '../../staff/status';
import { rolesMap } from '../core/chart.service';
import { auditFinance, type FinanceCtx } from '../core/context';
import { postJournal, reverseJournal, type PostLine } from '../core/posting';
import { Expense, ExpenseCategory, TaxLine, VendorBill, type ExpenseCategoryDoc, type ExpenseDoc, type TaxLineDoc, type VendorBillDoc } from './models';

/** Claimed purchase GST in the books: into the Input GST accounts, and out of them again when a claim is given up. */

const INPUT_ROLE = { cgstPaise: 'INPUT_CGST', sgstPaise: 'INPUT_SGST', igstPaise: 'INPUT_IGST' } as const;

/** One side per head that has an amount: a debit when the GST is claimed, a credit when it is given up. */
export function inputSides(heads: GstHeads, roles: Map<string, { _id: string }>, side: 'debitPaise' | 'creditPaise'): PostLine[] {
  return HEADS.filter((h) => heads[h] > 0).map((h) => {
    const account = roles.get(INPUT_ROLE[h]);
    if (!account) throw new AppError('FINANCE_NOT_READY', 'The chart of accounts is missing the Input GST accounts. Use the standard chart in Finance Settings.');
    return { accountId: account._id, [side]: heads[h] };
  });
}

/** Where the cost of a tax line's purchase is, and whether the purchase is in the books yet. */
async function costOf(f: FinanceCtx, db: ClientSession, line: TaxLineDoc): Promise<{ posted: boolean; accountId: string }> {
  let categoryId: string, posted: boolean;
  if (line.sourceType === 'expense') {
    const e = (await Expense.findOne({ _id: line.sourceId, tenantId: f.tenantId }).session(db).lean<ExpenseDoc>())!;
    [categoryId, posted] = [e.categoryId, e.journalId !== null];
  } else {
    const b = (await VendorBill.findOne({ _id: line.sourceId, tenantId: f.tenantId }).session(db).lean<VendorBillDoc>())!;
    [categoryId, posted] = [b.lines[Number(line.sourceNumber.split('#')[1]) - 1]!.categoryId, b.journalId !== null];
  }
  const category = (await ExpenseCategory.findOne({ _id: categoryId, tenantId: f.tenantId }).session(db).lean<ExpenseCategoryDoc>())!;
  return { posted, accountId: category.accountId };
}

/** Takes the write lock first, so the same button pressed twice at once waits, then finds nothing left to give up. */
export async function lockTaxLines(f: FinanceCtx, db: ClientSession, lineIds: string[]): Promise<TaxLineDoc[]> {
  const filter = { tenantId: f.tenantId, legalEntityId: f.legalEntityId, _id: { $in: lineIds }, voided: false };
  await TaxLine.updateMany(filter, { $set: { updatedAt: new Date() } }, { session: db });
  return TaxLine.find(filter).session(db).lean<TaxLineDoc[]>();
}

/**
 * Moves claimed GST from Input GST to the cost, dated today. A purchase that is not in the books yet has nothing to move, so its decision
 * is changed instead. `cut` says how much of each line; without it, everything that is still claimed.
 */
export async function giveUpClaims(f: FinanceCtx, db: ClientSession, lines: { line: TaxLineDoc; cut?: GstHeads }[], reason: string): Promise<{ lines: number; taxPaise: number }> {
  const today = await todayFor(f, db);
  const roles = await rolesMap(f, db);
  const done = { lines: 0, taxPaise: 0 };
  for (const { line, cut } of lines) {
    const heads = cut ?? claimLeft(line);
    const total = totalOf(heads);
    if (total === 0) continue;
    const cost = await costOf(f, db, line);
    if (cost.posted) {
      const at = { locationId: line.locationId };
      const { journal } = await postJournal(f, db, {
        eventType: 'gst.itc_given_up', sourceKey: `itc_given_up:${line._id}:${line.giveUps?.length ?? 0}`, accountingDate: today, memo: `${line.sourceNumber}: GST claim given up. ${reason}`, sourceType: 'tax_line', sourceId: line._id,
        lines: [{ accountId: cost.accountId, debitPaise: total, ...at }, ...inputSides(heads, roles, 'creditPaise').map((l) => ({ ...l, ...at }))],
      });
      await TaxLine.updateOne({ _id: line._id, tenantId: f.tenantId }, { $push: { giveUps: { on: today, reason, by: f.userId, journalId: journal._id, ...heads } } }, { session: db });
    } else {
      const left = totalOf(lessHeads(claimLeft(line), heads));
      await TaxLine.updateOne({ _id: line._id, tenantId: f.tenantId }, { $set: { itcStatus: left > 0 ? 'PARTIAL' : 'NOT_ELIGIBLE', claimPaise: left > 0 ? left : null, decidedBy: f.userId, decisionReason: reason } }, { session: db });
    }
    await auditFinance(f, db, { action: 'itc.given_up', entityType: 'tax_line', entityId: line._id, after: { sourceNumber: line.sourceNumber, ...heads, reason } });
    done.lines += 1;
    done.taxPaise += total;
  }
  return done;
}

/** Shares a bill's cut over its lines, first line first. */
export function spreadCut(lines: TaxLineDoc[], cut: GstHeads): { line: TaxLineDoc; cut: GstHeads }[] {
  const rest = { ...cut };
  return lines.map((line) => {
    const have = claimLeft(line);
    const mine = { ...NO_GST };
    for (const h of HEADS) {
      mine[h] = Math.min(have[h], rest[h]);
      rest[h] -= mine[h];
    }
    return { line, cut: mine };
  });
}

/** An expense or bill that is reversed takes its given-up claims with it, or the Input GST accounts would keep the second half. */
export async function undoGiveUps(f: FinanceCtx, db: ClientSession, sourceType: TaxLineDoc['sourceType'], sourceId: string, reason: string) {
  const lines = await TaxLine.find({ tenantId: f.tenantId, sourceType, sourceId, voided: false }).session(db).lean<TaxLineDoc[]>();
  for (const g of lines.flatMap((l) => l.giveUps ?? [])) await reverseJournal(f, db, g.journalId, reason);
}
