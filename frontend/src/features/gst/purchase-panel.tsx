import { useState } from 'react';
import { Link } from 'react-router';
import { MATCH_RESULT_LABELS, type ClaimShareDTO, type GstPurchaseDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { ReasonDialog } from '@/components/finance/reason-dialog';
import { useAuth } from '@/lib/auth';
import { formatDateOnly, formatMonth } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { useFinanceMutation } from '../finance/api';
import { ErrorBanner } from '../finance/error-banner';
import { gstApi, type MatchDecision } from './api';
import { ClaimDecision, recordNumber } from './claim-decision';

export const undecidedLines = (b: GstPurchaseDTO) => b.ours?.lines.filter((l) => l.itcStatus === 'NEEDS_REVIEW') ?? [];
const claimed = (b: GstPurchaseDTO) => b.ours?.lines.reduce((s, l) => s + l.claimPaise, 0) ?? 0;

/** "Not in the government file" would be wrong while there is no file, and "Not in our books" while one of ours may be it. */
export const resultLabel = (b: GstPurchaseDTO, hasFile: boolean) => (b.possible && b.needsCheck ? 'Might be the same bill' : b.result === 'NOT_IN_FILE' && !hasFile ? 'Waiting for the file' : MATCH_RESULT_LABELS[b.result]);
export const resultTone = (b: GstPurchaseDTO) => (b.needsCheck ? 'warning' : b.result === 'MATCHED' ? 'success' : 'neutral');

/** The one button of a row: what to do next with this bill. The same words as in "Things to fix". */
export function nextFor(b: GstPurchaseDTO): string {
  if (undecidedLines(b).length) return 'Decide';
  if (!b.needsCheck) return 'Open';
  if (b.result === 'DIFFERENT') return 'Compare';
  if (b.result === 'NOT_IN_BOOKS') return b.possible ? 'Check The Match' : b.government?.type === 'CREDIT_NOTE' ? 'Check' : 'Add The Bill';
  return b.result === 'NO_DETAILS' ? 'Check The Claim' : 'Give Up The Claim';
}

/** The claim above what the vendor reported, tax by tax. The server allows ₹1 for rounding, and so does this. */
function claimAboveGovernment(b: GstPurchaseDTO): number {
  const { ours, government } = b;
  if (!ours || !government) return 0;
  const over = (['cgstPaise', 'sgstPaise', 'igstPaise'] as const).map((h) => Math.max(0, ours.lines.reduce((s, l) => s + (l.taxPaise ? Math.round((l[h] * l.claimPaise) / l.taxPaise) : 0), 0) - government[h]));
  return over.some((x) => x > 100) ? over.reduce((s, x) => s + x, 0) : 0;
}

/** Our bill and the government's line next to each other. What differs is bold. */
function SideBySide({ bill, hasFile }: { bill: GstPurchaseDTO; hasFile: boolean }) {
  const { ours, government, possible } = bill;
  const money = (n: number | undefined) => (n === undefined ? '—' : formatMoney(n));
  const rows: { label: string; ours: string; theirs: string; compare?: boolean }[] = [
    { label: 'Bill number', ours: ours ? (ours.number ?? 'Missing') : (possible?.billNumber ?? '—'), theirs: government?.number ?? '—' },
    { label: 'Bill date', ours: ours ? formatDateOnly(ours.date) : possible ? formatDateOnly(possible.date) : '—', theirs: government ? formatDateOnly(government.date) : '—' },
    { label: 'Value without GST', ours: money(ours?.taxableValuePaise), theirs: money(government?.taxableValuePaise), compare: true },
    ...(['cgstPaise', 'sgstPaise', 'igstPaise'] as const).filter((h) => ours?.[h] || government?.[h]).map((h) => ({ label: h.slice(0, 4).toUpperCase(), ours: money(ours?.[h]), theirs: money(government?.[h]), compare: true })),
    { label: 'Total GST', ours: money(ours?.taxPaise ?? possible?.taxPaise), theirs: money(government?.taxPaise), compare: true },
  ];
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-sm" aria-label="Our bill and the government file">
        <thead className="bg-canvas text-left text-[13px] text-muted">
          <tr>
            <td className="px-3 py-2" />
            <th scope="col" className="px-3 py-2 text-right font-semibold">
              {possible ? 'Might be ours' : 'Our bill'}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">
              Government file
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => {
            const differs = r.compare && ours && government && r.ours !== r.theirs;
            return (
              <tr key={r.label}>
                <th scope="row" className="px-3 py-2 text-left font-normal text-muted">
                  {r.label}
                </th>
                <td className={differs ? 'px-3 py-2 text-right font-bold' : 'px-3 py-2 text-right'}>{r.ours}</td>
                <td className={differs ? 'px-3 py-2 text-right font-bold text-warning' : 'px-3 py-2 text-right'}>{r.theirs}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!government && <p className="border-t border-line px-3 py-2 text-[13px] text-muted">{hasFile ? 'The vendor has not reported this bill yet.' : 'The government file of this month is not uploaded yet.'}</p>}
    </div>
  );
}

/** What was decided about claiming, and the month that uses it. */
function ClaimFacts({ bill }: { bill: GstPurchaseDTO }) {
  const lines = bill.ours?.lines.filter((l) => l.itcStatus !== 'NEEDS_REVIEW') ?? [];
  if (lines.length === 0) return null;
  const amount = lines.reduce((s, l) => s + l.claimPaise, 0);
  const given = lines.reduce((s, l) => s + l.givenUpPaise, 0);
  const reasons = [...new Set(lines.map((l) => l.decisionReason).filter(Boolean))];
  return (
    <section aria-label="Claim" className="space-y-0.5 rounded-xl bg-canvas px-3 py-2 text-sm">
      <p className="font-semibold">{amount > 0 ? `${formatMoney(amount)} GST is claimed back.` : 'No GST is claimed back on this bill.'}</p>
      {given > 0 && <p>{formatMoney(given)} was given up and added to the cost.</p>}
      {amount > 0 && <p className="text-muted">{bill.credit.state === 'READY' && bill.credit.month ? `Used in ${formatMonth(bill.credit.month)}.` : 'It waits. It is not used in a return yet.'}</p>}
      {reasons.length > 0 && <p className="text-muted">Reason: {reasons.join(' / ')}</p>}
    </section>
  );
}

const ASK = {
  ACCEPT: { title: 'Accept the difference?', confirmLabel: 'Accept The Difference', loadingLabel: 'Saving…', hint: 'Example: The vendor rounded the tax.' },
  NOT_OURS: { title: 'Not the school’s bill?', confirmLabel: 'Not Ours', loadingLabel: 'Saving…', hint: 'Example: The owner bought this for home and gave the school’s GST number.' },
  NOTE: { title: 'Mark this credit note as checked?', confirmLabel: 'Mark As Checked', loadingLabel: 'Saving…', hint: 'Example: The vendor will take it off the next bill.' },
  GIVE_UP: { title: 'Give up this claim?', confirmLabel: 'Give Up This Claim', loadingLabel: 'Saving…', hint: 'Example: The vendor will not report this bill.' },
} as const;

/**
 * One bill: ours and the government's side by side, and the choices that make sense for it now, each saying what it changes in rupees.
 * Nothing here edits a bill. Someone who may not decide sees the facts and who can help.
 */
export function PurchasePanel({ bill, share, hasFile, onClose, onAdd }: { bill: GstPurchaseDTO; share: ClaimShareDTO; hasFile: boolean; onClose: () => void; onAdd: (bill: GstPurchaseDTO) => void }) {
  const { can } = useAuth();
  const review = can('finance:tax:review');
  const [asking, setAsking] = useState<keyof typeof ASK | null>(null);
  const match = useFinanceMutation((body: MatchDecision) => gstApi.decideMatch(body), { quiet: true, success: (r) => (r.movedToCostPaise > 0 ? `Saved. ${formatMoney(r.movedToCostPaise)} was added to the cost.` : 'Saved.') });
  const undo = useFinanceMutation((matchId: string) => gstApi.undoMatch(matchId), { quiet: true, success: 'Taken back. This bill is on the list again.' });
  const giveUp = useFinanceMutation((reason: string) => gstApi.giveUp({ lineIds: bill.ours!.lines.filter((l) => l.claimPaise > 0).map((l) => l.lineId), reason }), { quiet: true, success: (r) => `${formatMoney(r.taxPaise)} was added to the cost.` });

  const { ours, government, possible, decision } = bill;
  const undecided = undecidedLines(bill);
  const creditNote = government?.type === 'CREDIT_NOTE';
  const missing = bill.result === 'NOT_IN_BOOKS' && bill.needsCheck;
  const same = (action: 'SAME_BILL' | 'NOT_SAME_BILL') => match.mutate({ action, documentId: government!.documentId, purchase: { sourceType: possible!.sourceType, sourceId: possible!.sourceId } }, { onSuccess: () => action === 'SAME_BILL' && onClose() });
  const over = claimAboveGovernment(bill);
  const canGiveUp = review && undecided.length === 0 && bill.credit.state === 'WAITING' && claimed(bill) > 0 && ours!.lines.every((l) => l.posted) && bill.result !== 'DIFFERENT';
  const source = ours?.lines[0];

  const confirm = async (reason: string) => {
    if (asking === 'GIVE_UP') await giveUp.mutateAsync(reason);
    else await match.mutateAsync({ action: asking === 'ACCEPT' ? 'ACCEPT_DIFFERENCE' : 'NOT_OURS', documentId: government!.documentId, reason });
    onClose();
  };
  const effect = {
    ACCEPT: over > 0 ? `The school claims only what the vendor reported. ${formatMoney(over)} is added to the cost.` : 'Nothing changes in the books. The claim stays as it is.',
    NOT_OURS: 'Nothing is added to the books, and no GST is claimed on it.',
    NOTE: 'Nothing changes in the books. This only takes it off the list.',
    GIVE_UP: `${formatMoney(claimed(bill))} is added to the cost, and the school no longer claims it.`,
  };

  return (
    <Drawer open onOpenChange={(o) => !o && onClose()}>
      <DrawerContent title={bill.vendorName ?? bill.vendorGstin ?? 'No vendor'} description={[bill.vendorName && bill.vendorGstin, source && recordNumber(source.sourceNumber)].filter(Boolean).join(' · ')} className="max-w-[600px]">
        <DrawerBody className="space-y-4">
          <div className="space-y-1.5">
            <Badge tone={resultTone(bill)}>{resultLabel(bill, hasFile)}</Badge>
            <p className="text-[15px]" data-testid="purchase-message">
              {bill.result === 'NOT_IN_FILE' && !hasFile ? 'It is compared when the government file is uploaded.' : bill.message}
            </p>
          </div>
          <SideBySide bill={bill} hasFile={hasFile} />
          <ClaimFacts bill={bill} />

          {decision && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm">
              <p className="min-w-0 flex-1 basis-56">
                <b>{decision.action === 'SAME_BILL' ? 'Matched by hand' : decision.action === 'ACCEPT_DIFFERENCE' ? 'Difference accepted' : creditNote ? 'Checked' : 'Not ours'}</b>
                {decision.decidedByName && ` by ${decision.decidedByName}`} on {formatDateOnly(decision.decidedAt.slice(0, 10))}.{decision.reason && ` Reason: ${decision.reason}`}
              </p>
              {review && (
                <Button size="sm" variant="outline" loading={undo.isPending} loadingText="Saving…" onClick={() => undo.mutate(decision.matchId)}>
                  Take It Back
                </Button>
              )}
            </div>
          )}
          {undo.error && <ErrorBanner error={undo.error} />}

          {review && undecided.length > 0 && (
            <section aria-label="Decide the claim" className="border-t border-line pt-4">
              <ClaimDecision lines={undecided} purchases={1} share={share} onDone={bill.result === 'DIFFERENT' ? undefined : onClose} />
              {bill.result === 'DIFFERENT' && <p className="mt-2 text-[13px] text-muted">After this, say what to do about the difference.</p>}
            </section>
          )}

          {review && missing && possible && (
            <section aria-label="Is it the same bill?" className="space-y-2">
              <p className="text-sm">{possible.why}</p>
              <div className="flex flex-wrap gap-2">
                <Button loading={match.isPending && match.variables?.action === 'SAME_BILL'} loadingText="Saving…" onClick={() => same('SAME_BILL')}>
                  Same Bill
                </Button>
                <Button variant="outline" loading={match.isPending && match.variables?.action === 'NOT_SAME_BILL'} loadingText="Saving…" onClick={() => same('NOT_SAME_BILL')}>
                  Not The Same
                </Button>
              </div>
              {match.error && !asking && <ErrorBanner error={match.error} />}
            </section>
          )}
          {missing && !possible && (
            <section aria-label="Add or leave out" className="space-y-2">
              {creditNote ? (
                <p className="text-sm">A credit note means the vendor charges less for something you bought. If you claimed the GST on that purchase, open it in Purchases and give up the claim.</p>
              ) : (
                <p className="text-sm">
                  <b>Add The Bill</b> opens the vendor bill form, already filled in. <b>Not Ours</b> leaves it out of the books.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {!creditNote && can('finance:expense:record') && <Button onClick={() => onAdd(bill)}>Add The Bill</Button>}
                {review && (
                  <Button variant="outline" onClick={() => setAsking(creditNote ? 'NOTE' : 'NOT_OURS')}>
                    {creditNote ? 'Mark As Checked' : 'Not Ours'}
                  </Button>
                )}
              </div>
            </section>
          )}
          {bill.result === 'DIFFERENT' && bill.needsCheck && undecided.length === 0 && (
            <section aria-label="Settle the difference" className="space-y-2">
              <p className="text-sm">If our bill is wrong, correct it in Expenses. If the vendor made the mistake, accept the difference. {effect.ACCEPT}</p>
              {review && <Button onClick={() => setAsking('ACCEPT')}>Accept The Difference</Button>}
            </section>
          )}
          {canGiveUp && (
            <Button variant={bill.needsCheck ? 'default' : 'ghost'} className={bill.needsCheck ? undefined : '-ml-2'} onClick={() => setAsking('GIVE_UP')}>
              Give Up This Claim
            </Button>
          )}
          {!review && bill.needsCheck && <Alert tone="info">The accountant decides this. Tell them if something here is wrong.</Alert>}
          {source && can('finance:expense:record') && (
            <p className="text-sm">
              <Link className="font-semibold text-brand hover:underline" to={source.sourceType === 'expense' ? '/finance/expenses' : '/finance/expenses?tab=vendors'}>
                {source.sourceType === 'expense' ? 'Open Expenses' : 'Open Vendor Bills'}
              </Link>
            </p>
          )}
        </DrawerBody>
      </DrawerContent>
      {asking && <ReasonDialog {...ASK[asking]} description={effect[asking]} label="Reason" tone={asking === 'GIVE_UP' ? 'danger' : 'default'} onConfirm={confirm} onClose={() => setAsking(null)} />}
    </Drawer>
  );
}
