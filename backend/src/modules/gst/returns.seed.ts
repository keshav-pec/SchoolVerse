import { GST_DUE_SOON_DAYS, type GstReturnDTO, type GstReturnType } from '@shared';
import { addDays } from '../../core/dates';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { addMonths } from '../finance/core/context';
import * as returns from './returns.service';

/** Demo GST returns, made the way people make them: `office` prepares, files and pays, `checker` approves and checks the proof. */
export interface ReturnsSeed { office: ServiceContext; checker: ServiceContext; bankAccountId: string }

const PROOF = Buffer.from('%PDF-1.4\n% Synthetic demo acknowledgement. Not from the GST portal.\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const DAY: Record<GstReturnType, string> = { GSTR1: '10', GSTR3B: '19' };
/** A made-up number in the right shape: state 03, the month it was filed in, and a count. */
const arnFor = (type: GstReturnType, month: string) => { const at = addMonths(month, 1); return `AA03${at.slice(5, 7)}${at.slice(2, 4)}${type === 'GSTR1' ? '1' : '3'}${month.replace('-', '').slice(1)}Z`; };

export const prepareDemo = (s: ReturnsSeed, type: GstReturnType, month: string) => returns.prepareReturn(s.office, { type, month });
export async function approveDemo(s: ReturnsSeed, type: GstReturnType, month: string): Promise<GstReturnDTO> {
  const draft = await prepareDemo(s, type, month);
  return returns.approveReturn(s.checker, draft.returnId!, draft.fingerprint);
}
/** Recorded as filed on the portal, and waiting for somebody to check the acknowledgement. */
export async function recordDemo(s: ReturnsSeed, type: GstReturnType, month: string): Promise<GstReturnDTO> {
  const id = (await approveDemo(s, type, month)).returnId!;
  await returns.downloadReturn(s.office, id, type === 'GSTR1' ? 'json' : 'csv');
  return returns.recordFiling(s.office, id, { buffer: PROOF, originalname: `acknowledgement-${type.toLowerCase()}-${month}.pdf` }, { arn: arnFor(type, month), filedOn: `${addMonths(month, 1)}-${DAY[type]}`, filedAsApproved: false });
}
export async function fileDemo(s: ReturnsSeed, type: GstReturnType, month: string): Promise<GstReturnDTO> {
  const r = await recordDemo(s, type, month);
  return returns.confirmFiling(s.checker, r.returnId!, r.filing!.arn);
}

/** Both returns of a month filed, and the tax paid. Returns the payment, for the bank statement. */
export async function finishDemoMonth(s: ReturnsSeed, month: string): Promise<{ paidOn: string; reference: string; paise: number } | null> {
  await fileDemo(s, 'GSTR1', month);
  const r = await fileDemo(s, 'GSTR3B', month);
  const paise = r.gstr3b!.toPay.totalPaise;
  if (paise === 0) return null;
  const payment = { paidOn: `${addMonths(month, 1)}-${DAY.GSTR3B}`, reference: `CPIN${month.replace('-', '')}` };
  await returns.recordPayment(s.office, r.returnId!, { paidOn: payment.paidOn, bankAccountId: s.bankAccountId, challanNumber: payment.reference, interestPaise: 0, lateFeePaise: 0 });
  return { ...payment, paise };
}

/** The month waiting for approval. Seeded near or after its due date, it would open as "Due soon" or "Late", so it gets a later one, and the reason says so. */
export async function readyForApproval(s: ReturnsSeed, month: string, today: string) {
  for (const type of ['GSTR1', 'GSTR3B'] as const) {
    const r = await prepareDemo(s, type, month);
    if (r.timing !== 'NOT_DUE') await returns.setDueDate(s.office, { type, month, dueDate: addDays(today, GST_DUE_SOON_DAYS + 9), reason: 'Demo data: a later date, so this month is not shown as late.' });
  }
}
