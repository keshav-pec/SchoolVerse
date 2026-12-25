import { useState } from 'react';
import { Link } from 'react-router';
import { Lock, LockOpen } from 'lucide-react';
import type { CloseReadinessDTO, OpeningPreviewDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { TextField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { Can } from '@/components/sv/can';
import { CsvFileField } from '@/components/sv/csv-import';
import { DoneFold } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { FinanceStatusPill } from '@/components/finance/status-pill';
import { formatDateTime, formatMonth, todayLocal } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { SaveButton } from '@/components/sv/save-button';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { useFinanceMutation } from '../api';
import { useApprovalFlow } from '../approval-flow';
import { useFinanceYear } from '../context';
import { ErrorBanner } from '../error-banner';
import { CLOSE_INTRO, TIP_CLOSE_PERIOD } from '../help-copy';
import { bookApi, useCloseReadiness } from '../ops-api';

const LEVEL: Record<string, { label: string; tone: 'danger' | 'warning' | 'neutral' }> = {
  BLOCKER: { label: 'Must fix', tone: 'danger' },
  WARNING: { label: 'Can accept', tone: 'warning' },
  INFO: { label: 'Good to know', tone: 'neutral' },
};

/** Opening balances: one CSV, a balance check before anything is saved, and the same file twice adds nothing. */
function OpeningBalances() {
  const [file, setFile] = useState<File | null>(null);
  const [asOf, setAsOf] = useState(todayLocal());
  const [preview, setPreview] = useState<OpeningPreviewDTO | null>(null);
  const form = () => {
    const f = new FormData();
    f.append('file', file!);
    f.append('asOf', asOf);
    return f;
  };
  const check = useFinanceMutation(() => bookApi.previewOpening(form()), { quiet: true });
  const commit = useFinanceMutation(() => bookApi.commitOpening(form()), { success: 'Opening balances are in the books.', quiet: true });
  return (
    <Card aria-label="Opening balances">
      <CardHeader>
        <HelpHeading title="Opening balances (import)" help={<p>Balances carried over from the old books on the day you start using SchoolVerse. One CSV with the columns kind, reference, debit, credit. Kinds: ACCOUNT, STUDENT, VENDOR, ADVANCE.</p>} />
      </CardHeader>
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <CsvFileField id="opening-file" hint="Example row: ACCOUNT, 1100, 250000, 0" onFile={(f) => { setFile(f); setPreview(null); }} />
          <TextField label="Balances as on" type="date" required value={asOf} onChange={(e) => { setAsOf(e.target.value); setPreview(null); }} />
        </div>
        <SaveButton variant="outline" needs={[!file && 'The CSV file', !asOf && 'Balances as on']} loading={check.isPending} loadingText="Checking…" onClick={() => check.mutate(undefined, { onSuccess: setPreview })}>
          Check File
        </SaveButton>
        {check.error && <ErrorBanner error={check.error} />}
        {preview && (
          <div className="space-y-2">
            <Alert tone={preview.balanced && preview.problems.length === 0 ? 'success' : 'warning'} title={preview.balanced ? 'The accounts balance' : 'The accounts do not balance'}>
              {preview.rows} rows · debits {formatMoney(preview.accountDebitPaise)} · credits {formatMoney(preview.accountCreditPaise)} · students owe {formatMoney(preview.studentPaise)} · owed to vendors {formatMoney(preview.vendorPaise)}
              {preview.committed && ' · This file was already imported.'}
            </Alert>
            {preview.problems.length > 0 && (
              <ul className="list-disc pl-5 text-sm text-danger" aria-label="Row problems">
                {preview.problems.map((p) => (
                  <li key={p.row}>
                    Row {p.row}: {p.message}
                  </li>
                ))}
              </ul>
            )}
            {preview.balanced && preview.problems.length === 0 && !preview.committed && (
              <Can permission="finance:accounting:post">
                <Button loading={commit.isPending} loadingText="Importing…" onClick={() => commit.mutate(undefined, { onSuccess: setPreview })}>
                  Import Opening Balances
                </Button>
              </Can>
            )}
            {commit.error && <ErrorBanner error={commit.error} />}
          </div>
        )}
      </div>
    </Card>
  );
}

function CheckRow({ c }: { c: CloseReadinessDTO['checks'][number] }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <Badge tone={c.count === 0 ? 'success' : LEVEL[c.level]!.tone}>{c.count === 0 ? 'Done' : LEVEL[c.level]!.label}</Badge>
      <b>{c.title}</b>
      <span className="min-w-0 flex-1 text-muted">{c.sentence}</span>
      {c.count > 0 && c.fix && (
        <Button asChild size="sm" variant="outline">
          <Link to={c.fix.path}>Fix</Link>
        </Button>
      )}
    </li>
  );
}

/** Close tab (FUX-13): pick a month; the readiness card lists each item with its level and a Fix button. Closing needs a second person. */
export function CloseTab() {
  const { year } = useFinanceYear();
  const periods = year?.periods ?? [];
  const thisMonth = todayLocal().slice(0, 7);
  const [periodId, setPeriodId] = useState('');
  // The month that needs closing: the oldest finished month still open, else this month. Worked out on every render because the
  // year loads after the first one.
  const suggested = periods.find((p) => p.code < thisMonth && p.state === 'OPEN') ?? periods.find((p) => p.code === thisMonth) ?? periods[periods.length - 1];
  const id = periodId || suggested?.periodId;
  const [reopening, setReopening] = useState(false);
  const [locking, setLocking] = useState(false);
  const [importing, setImporting] = useState(false);
  const r = useCloseReadiness(id);
  const [warnReason, setWarnReason] = useState('');
  const [reopenReason, setReopenReason] = useState('');
  const closeFlow = useApprovalFlow();
  const reopenFlow = useApprovalFlow();
  const close = useFinanceMutation((approvalId: string | undefined) => bookApi.closePeriod(id!, { ...(warnReason.trim() ? { warningReason: warnReason.trim() } : {}), ...(approvalId ? { approvalId } : {}) }), { quiet: true, success: 'The month is closed.' });
  const reopen = useFinanceMutation((approvalId: string | undefined) => bookApi.reopenPeriod(id!, { reason: reopenReason.trim(), ...(approvalId ? { approvalId } : {}) }), { quiet: true, success: 'The month is open again.' });
  const lock = useFinanceMutation(() => bookApi.lockPeriod(id!), { success: 'The month is locked for good.', quiet: true });
  const d = r.data;
  // A month that has not ended yet is not closed from here: new money will still come in.
  const running = !!d && d.periodCode >= thisMonth;
  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{CLOSE_INTRO}</TabIntro>
      <div className="flex flex-wrap items-center gap-2">
        <Combobox aria-label="Month to close" className="h-10 w-56" value={id ?? ''} onChange={(v) => { setPeriodId(v); setReopening(false); setWarnReason(''); setReopenReason(''); closeFlow.reset(); reopenFlow.reset(); }} options={periods.map((p) => ({ value: p.periodId, label: formatMonth(p.code), hint: p.state === 'OPEN' ? undefined : p.state.toLowerCase() }))} searchPlaceholder="Search months…" placeholder="No months yet" />
        <InfoTip label="About closing a month">{TIP_CLOSE_PERIOD}</InfoTip>
      </div>
      {r.isLoading && <Skeleton className="h-40" />}
      {r.isError && <ErrorState error={r.error} onRetry={() => void r.refetch()} retrying={r.isFetching} />}
      {d && (
        <Card aria-label="Close readiness">
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              Close readiness <FinanceStatusPill status={d.state} />
            </CardTitle>
          </CardHeader>
          <p className="mb-3 text-[15px] font-semibold" data-testid="close-headline">
            {d.headline}
          </p>
          {d.state !== 'OPEN' && d.closedByName && (
            <p className="mb-3 text-sm text-muted">
              {d.state === 'LOCKED' ? 'Locked' : 'Closed'} by {d.closedByName}
              {d.closedAt ? ` on ${formatDateTime(d.closedAt)}` : ''}.
            </p>
          )}
          {d.checks.some((c) => c.count > 0) && (
            <ul className="divide-y divide-line" aria-label="Close checks">
              {d.checks.filter((c) => c.count > 0).map((c) => (
                <CheckRow key={c.key} c={c} />
              ))}
            </ul>
          )}
          <DoneFold count={d.checks.filter((c) => c.count === 0).length}>
            <ul className="divide-y divide-line" aria-label="Checks done">
              {d.checks.filter((c) => c.count === 0).map((c) => (
                <CheckRow key={c.key} c={c} />
              ))}
            </ul>
          </DoneFold>
          <Can permission="finance:period:close">
            <div className="mt-4 space-y-3 border-t border-line pt-3">
              {d.state === 'OPEN' && running && (
                <p className="text-sm text-muted">
                  {formatMonth(d.periodCode)} is still running. Close it after the month ends, when its bills, payments and salaries are all in.
                </p>
              )}
              {d.state === 'OPEN' && !running && (
                <>
                  {d.warnings > 0 && <TextareaField label="Why is it fine to close with the items marked “Can accept”?" required value={warnReason} onChange={(e) => setWarnReason(e.target.value)} maxLength={300} />}
                  {closeFlow.banner}
                  {closeFlow.errorBox}
                  <SaveButton problem={!d.canClose ? 'Fix the “Must fix” items above first.' : d.warnings > 0 && !warnReason.trim() ? 'Say why it is fine to close with the “Can accept” items.' : null} loading={close.isPending} loadingText="Closing…" onClick={() => void closeFlow.run((a) => close.mutateAsync(a))}>
                    <Lock /> {closeFlow.label('Close Period')}
                  </SaveButton>
                </>
              )}
              {d.state === 'CLOSED' && !reopening && (
                <Button variant="outline" onClick={() => setReopening(true)}>
                  <LockOpen /> Reopen This Month
                </Button>
              )}
              {d.state === 'CLOSED' && reopening && (
                <>
                  <TextareaField label="Why reopen it?" required value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} hint="Example: A September bank charge was found late." maxLength={300} />
                  {reopenFlow.banner}
                  {reopenFlow.errorBox}
                  <div className="flex flex-wrap gap-2">
                    <SaveButton variant="outline" noteClassName="sm:mr-0" needs={[!reopenReason.trim() && 'Why reopen it?']} loading={reopen.isPending} loadingText="Reopening…" onClick={() => void reopenFlow.run((a) => reopen.mutateAsync(a))}>
                      <LockOpen /> {reopenFlow.label('Reopen (Needs Approval)')}
                    </SaveButton>
                    <Button variant="ghost" onClick={() => setLocking(true)}>
                      Lock For Good
                    </Button>
                    <Button variant="ghost" onClick={() => setReopening(false)}>
                      Cancel
                    </Button>
                  </div>
                </>
              )}
              {d.state === 'LOCKED' && <p className="text-sm text-muted">A locked month can never be opened again.</p>}
            </div>
          </Can>
        </Card>
      )}
      {d && (
        <ConfirmDialog
          open={locking}
          onOpenChange={setLocking}
          tone="danger"
          title={`Lock ${formatMonth(d.periodCode)} for good?`}
          description="Nobody can open a locked month again, not even an admin. Do this only after your accountant has finished with it."
          confirmLabel="Lock For Good"
          loadingLabel="Locking…"
          onConfirm={async () => {
            await lock.mutateAsync(undefined);
          }}
        />
      )}
      <Can permission="finance:accounting:post">
        {importing ? (
          <OpeningBalances />
        ) : (
          <button type="button" className="text-sm font-semibold text-brand hover:underline" onClick={() => setImporting(true)}>
            Moving from another system? Import Opening Balances
          </button>
        )}
      </Can>
    </div>
  );
}
