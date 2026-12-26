import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { BellRing, BookOpenCheck, Download, FilePlus2, IndianRupee, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import type { StudentAccountDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter } from '@/components/ui/drawer';
import { TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Can } from '@/components/sv/can';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { ExplainDrawer } from '@/components/finance/explain-drawer';
import { Money } from '@/components/finance/money';
import { FinanceStatusPill } from '@/components/finance/status-pill';
import { BackLink } from '@/components/sv/back-link';
import { StatTile } from '@/components/sv/stat-tile';
import { messageFor } from '@/lib/errors';
import { formatDateOnly, formatMonth } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { SaveButton } from '@/components/sv/save-button';
import { AdjustmentDrawer } from './adjustment-drawer';
import { ClaimDrawer, RemindersDrawer } from './collect/drawers';
import { RefundDrawer } from './collect/refunds-tab';
import { BillDrawer, JournalModal } from './bill-drawer';
import { financeApi, openPdf, useFeePlans, useFinanceMutation, useLedger, useStudentAccount, useStudentBills, useUpcoming } from './api';
import { FREQUENCY_LABELS, LEDGER_KIND_LABELS, TIP_ADVANCE, TIP_EXPECTED_LATER, TIP_OUTSTANDING } from './help-copy';

function Amount({ label, paise, note, tip, tone }: { label: string; paise: number; note: string; tip?: ReactNode; tone?: 'danger' | 'success' }) {
  return <StatTile label={label} value={formatMoney(paise)} hint={note} help={tip} tone={paise > 0 ? tone : undefined} />;
}

/** Money actions for one student. Each button shows only for people allowed to use it; the server checks again. */
function MoneyActions({ studentId, studentName }: { studentId: string; studentName: string }) {
  const [claim, setClaim] = useState(false);
  const [refund, setRefund] = useState(false);
  const [remind, setRemind] = useState(false);
  return (
    <div className="flex flex-wrap gap-2">
      <Can permission="finance:collection:record">
        <Button asChild size="sm">
          <Link to={`/finance/collect?tab=take&student=${studentId}`}>
            <IndianRupee /> Collect
          </Link>
        </Button>
        <Button size="sm" variant="outline" onClick={() => setClaim(true)}>
          Report A Payment
        </Button>
      </Can>
      <Can permission="finance:refund:request">
        <Button size="sm" variant="outline" onClick={() => setRefund(true)}>
          Refund
        </Button>
      </Can>
      <Can permission="finance:billing:create">
        <Button size="sm" variant="outline" onClick={() => setRemind(true)}>
          <BellRing /> Send Reminder
        </Button>
      </Can>
      <ClaimDrawer student={{ studentId, studentName }} open={claim} onClose={() => setClaim(false)} />
      <RefundDrawer studentId={studentId} open={refund} onClose={() => setRefund(false)} />
      <RemindersDrawer open={remind} onClose={() => setRemind(false)} highlightStudentId={studentId} />
    </div>
  );
}

/** Choose the optional fees (like Transport) for this student. Needs a reason, which is written in the record. */
function FeeOptionsDrawer({ account, open, onOpenChange }: { account: StudentAccountDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const a = account.assignment;
  const plans = useFeePlans(a?.sessionId);
  // The student may have joined on an older version. The fees and prices shown are those of the version in use now.
  const optional = plans.data?.find((p) => p.versions.some((v) => v.versionId === a?.planVersionId))?.publishedVersion?.items.filter((i) => i.isOptional) ?? [];
  /** Fee type → the chosen tier (`null` when the fee has no tiers, or the tier is still to pick). */
  const before: Record<string, string | null> = Object.fromEntries((a?.optionalFees ?? []).map((x) => [x.feeHeadId, x.tierKey]));
  const [chosen, setChosen] = useState<Record<string, string | null> | null>(null);
  const [reason, setReason] = useState('');
  const save = useFinanceMutation((body: Record<string, unknown>) => financeApi.updateAssignment(account.studentId, body), { success: 'Fee options saved.' });
  const current = chosen ?? before;
  const ticked = optional.filter((i) => i.feeHeadId in current);
  const text = (m: Record<string, string | null>) => JSON.stringify(Object.entries(m).sort(([x], [y]) => x.localeCompare(y)));
  const noTier = ticked.filter((i) => i.tiers.length > 0 && !i.tiers.some((t) => t.key === current[i.feeHeadId]));
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title="Fee options" description="Extra fees this student pays, such as Transport.">
        <DrawerBody className="space-y-4">
          {!a && <Alert tone="warning" title="No fee plan yet">This student has no fee plan, so there are no options. Assign a plan first from the Fee Plans tab.</Alert>}
          {a && optional.length === 0 && <p className="text-sm text-muted">The plan “{a.planName}” has no optional fees.</p>}
          {optional.map((i) => (
            <div key={i.itemId} className="space-y-2 rounded-xl border border-line px-3 py-2.5">
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="size-5 accent-[var(--color-brand)]"
                  checked={i.feeHeadId in current}
                  onChange={(e) => {
                    const { [i.feeHeadId]: _gone, ...rest } = current;
                    setChosen(e.target.checked ? { ...rest, [i.feeHeadId]: before[i.feeHeadId] ?? null } : rest);
                  }}
                />
                <span className="min-w-0 flex-1">
                  {i.feeHeadName}
                  <span className="block text-[13px] text-muted">{FREQUENCY_LABELS[i.frequency]}</span>
                </span>
                {i.tiers.length === 0 && <Money paise={i.amountPaise} strong />}
              </label>
              {i.tiers.length > 0 && i.feeHeadId in current && (
                <Combobox aria-label={`Tier for ${i.feeHeadName}`} value={current[i.feeHeadId] ?? ''} onChange={(key) => setChosen({ ...current, [i.feeHeadId]: key })} placeholder="Choose a tier…" searchPlaceholder="Search tiers…" options={i.tiers.map((t) => ({ value: t.key, label: t.name, hint: formatMoney(t.amountPaise) }))} />
              )}
            </div>
          ))}
          {a && optional.length > 0 && <TextareaField label="Why are you changing this?" required value={reason} onChange={(e) => setReason(e.target.value)} hint="Example: Parent asked for the school bus." maxLength={300} />}
        </DrawerBody>
        <DrawerFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {a && optional.length > 0 && (
            <SaveButton
              needs={[...noTier.map((i) => `Tier for ${i.feeHeadName}`), !reason.trim() && 'Why are you changing this?']}
              problem={text(current) === text(before) && 'Nothing has changed yet. Tick or untick a fee first.'}
              loading={save.isPending}
              loadingText="Saving…"
              onClick={() => save.mutate({ optionalItemIds: ticked.map((i) => i.itemId), tierChoices: ticked.filter((i) => i.tiers.length > 0).map((i) => ({ itemId: i.itemId, tierKey: current[i.feeHeadId] })), reason: reason.trim() }, { onSuccess: () => onOpenChange(false) })}
            >
              Save Options
            </SaveButton>
          )}
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

/** `/finance/fees/students/:studentId` — one student's money: six amounts, timeline, bills, expected later. */
export function StudentAccountPage() {
  const { studentId } = useParams();
  const account = useStudentAccount(studentId);
  const ledger = useLedger(studentId);
  const bills = useStudentBills(studentId);
  const upcoming = useUpcoming(studentId);
  const [explain, setExplain] = useState(false);
  const [billId, setBillId] = useState<string | null>(null);
  const [journalId, setJournalId] = useState<string | null>(null);
  const [adjustId, setAdjustId] = useState<string | null>(null);
  const [options, setOptions] = useState(false);
  const [statementBusy, setStatementBusy] = useState(false);

  if (account.isLoading) return <Skeleton className="h-72 rounded-card" role="status" aria-label="Loading" />;
  if (account.isError || !account.data) return <ErrorState error={account.error} onRetry={() => void account.refetch()} retrying={account.isFetching} />;
  const a = account.data;

  const statement = async () => {
    setStatementBusy(true);
    try {
      await openPdf(`/finance/students/${a.studentId}/statement/pdf`);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setStatementBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <BackLink to="/finance/fees?tab=accounts">Student Fees</BackLink>
      <PageHeader
        title={a.studentName}
        description={`${a.admissionNumber ?? 'No admission number'} · ${a.className ?? 'No class'}${a.assignment ? ` · Plan: ${a.assignment.planName}` : ' · No fee plan yet'}`}
        actions={
          <>
            <Button onClick={() => setExplain(true)}>
              <BookOpenCheck /> Explain This Balance
            </Button>
            <Button variant="outline" onClick={() => void statement()} loading={statementBusy} loadingText="Opening…">
              <Download /> Download Statement
            </Button>
            <Can permission="finance:fee_plan:manage">
              <Button variant="outline" onClick={() => setOptions(true)}>
                <SlidersHorizontal /> Fee Options
              </Button>
            </Can>
          </>
        }
      />

      {!a.assignment && (
        <Alert tone="warning" title="This student has no fee plan">
          Bills cannot be made until a plan is assigned.{' '}
          <Link to="/finance/fees?tab=plans" className="font-semibold text-brand underline-offset-4 hover:underline">
            Open Fee Plans
          </Link>
        </Alert>
      )}

      <MoneyActions studentId={a.studentId} studentName={a.studentName} />

      <section aria-label="Amounts on this account" className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Amount label="Outstanding" paise={a.outstandingPaise} note="still to pay" tip={TIP_OUTSTANDING} tone="danger" />
        <Amount label="Billed" paise={a.billedPaise} note="all bills so far" />
        <Amount label="Concession" paise={a.concessionPaise} note="discounts already taken off" />
        <Amount label="Tax" paise={a.taxPaise} note="GST inside the bills" />
        <Amount label="Paid" paise={a.paidPaise} note="money received" tone="success" />
        <Amount label="Overdue" paise={a.overduePaise} note="past the due date" tone="danger" />
      </section>
      <section aria-label="Held and expected amounts" className="grid gap-3 sm:grid-cols-2">
        <Amount label="Advance held" paise={a.advancePaise} note="money held, not income" tip={TIP_ADVANCE} />
        <Amount label="Expected later" paise={a.expectedLaterPaise} note="future bills, not counted as owed" tip={TIP_EXPECTED_LATER} />
      </section>

      <Card>
        <CardHeader>
          <HelpHeading title="Bills" help={<p>Every bill for this student. Open one to see its lines, tax and PDF. To correct a bill, press Correct.</p>} />
        </CardHeader>
        {bills.isLoading ? (
          <Skeleton className="h-24" />
        ) : bills.isError ? (
          <ErrorState error={bills.error} onRetry={() => void bills.refetch()} retrying={bills.isFetching} />
        ) : (bills.data?.items.length ?? 0) === 0 ? (
          <EmptyState title="No bills yet" description="Bills appear here after the monthly bill run is issued." />
        ) : (
          <ul className="divide-y divide-line" aria-label="Bills">
            {bills.data!.items.map((b) => (
              <li key={b.documentId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                <button type="button" className="font-semibold text-brand hover:underline" onClick={() => setBillId(b.documentId)}>
                  {b.number}
                </button>
                <span className="text-muted">Due {formatDateOnly(b.dueDate)}</span>
                <FinanceStatusPill status={b.status} />
                {b.overdue && <FinanceStatusPill status="OVERDUE" />}
                <span className="ml-auto flex items-center gap-3">
                  <span>
                    <Money paise={b.totalPaise} /> <span className="text-muted">· left</span> <Money paise={b.balancePaise} strong />
                  </span>
                  <Can permission="finance:adjustment:create">
                    {b.kind !== 'CREDIT_NOTE' && b.status !== 'CANCELLED' && (
                      <Button size="sm" variant="outline" onClick={() => setAdjustId(b.documentId)} aria-label={`Correct ${b.number}`}>
                        <FilePlus2 /> Correct
                      </Button>
                    )}
                  </Can>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader>
          <HelpHeading title="Timeline" help={<p>Bills, discounts, payments and corrections in the order they happened. Open any line to see where it came from.</p>} />
        </CardHeader>
        {ledger.isLoading ? (
          <Skeleton className="h-24" />
        ) : ledger.isError ? (
          <ErrorState error={ledger.error} onRetry={() => void ledger.refetch()} retrying={ledger.isFetching} />
        ) : (ledger.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted">Nothing has happened on this account yet.</p>
        ) : (
          <ol className="space-y-2" aria-label="Timeline">
            {[...ledger.data!].reverse().map((e) => (
              <li key={e.entryId} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-canvas px-3 py-2 text-sm">
                <span className="w-24 shrink-0 text-muted">{formatDateOnly(e.date)}</span>
                <b>{LEDGER_KIND_LABELS[e.kind] ?? e.kind}</b>
                <span className="min-w-0 flex-1 text-muted">{e.description}</span>
                <Money paise={e.amountPaise} strong />
                {e.documentId && (
                  <Button size="sm" variant="ghost" className="h-8 px-2" onClick={() => setBillId(e.documentId)} aria-label={`Open ${e.documentNumber ?? 'the bill'}`}>
                    {e.documentNumber ?? 'Bill'}
                  </Button>
                )}
              </li>
            ))}
          </ol>
        )}
      </Card>

      <Card>
        <CardHeader>
          <HelpHeading title="Expected later" help={TIP_EXPECTED_LATER} />
        </CardHeader>
        {upcoming.isLoading ? (
          <Skeleton className="h-16" />
        ) : upcoming.isError ? (
          <ErrorState error={upcoming.error} onRetry={() => void upcoming.refetch()} retrying={upcoming.isFetching} />
        ) : (upcoming.data?.items.length ?? 0) === 0 ? (
          <p className="text-sm text-muted">No future bills are planned for this student.</p>
        ) : (
          <ul className="divide-y divide-line text-sm" aria-label="Expected later">
            {upcoming.data!.items.map((u) => (
              <li key={u.periodKey} className="flex flex-wrap items-center gap-x-3 py-2">
                <b>{formatMonth(u.periodKey)}</b>
                <span className="text-muted">due {formatDateOnly(u.dueDate)}</span>
                <span className="min-w-0 flex-1 text-muted">{u.lines.map((l) => l.description).join(', ')}</span>
                <Money paise={u.totalPaise} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ExplainDrawer studentId={a.studentId} open={explain} onOpenChange={setExplain} outstandingPaise={a.outstandingPaise} onOpenBill={setBillId} onOpenJournal={setJournalId} />
      <BillDrawer documentId={billId} onClose={() => setBillId(null)} onOpenJournal={setJournalId} />
      <JournalModal journalId={journalId} onClose={() => setJournalId(null)} />
      <AdjustmentDrawer documentId={adjustId} onClose={() => setAdjustId(null)} />
      <FeeOptionsDrawer key={`${a.studentId}-${options}`} account={a} open={options} onOpenChange={setOptions} />
    </div>
  );
}
