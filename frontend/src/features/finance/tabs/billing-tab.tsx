import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { CircleCheck, FileCheck2, RefreshCw, SearchCheck } from 'lucide-react';
import { plural } from '@shared';
import type { BillingCommitDTO, BillingReason, BillingRowDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Can } from '@/components/sv/can';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { ExceptionHeader } from '@/components/finance/exception-header';
import { ImpactPreview } from '@/components/finance/impact-preview';
import { Money } from '@/components/finance/money';
import { FinanceStatusPill } from '@/components/finance/status-pill';
import { formatMoney, formatMoneyShort } from '@/lib/money';
import { formatMonth, todayLocal } from '@/lib/format';
import { SaveButton } from '@/components/sv/save-button';
import { ChipPicker } from '@/components/sv/chips';
import { ReasonDialog } from '@/components/finance/reason-dialog';
import { useClassOfferings } from '../../academic/api';
import { useStudentContext } from '../../students/context';
import { financeApi, useBillingRuns, useFinanceMutation, useRun, useRunRows } from '../api';
import { useFinanceYear } from '../context';
import { ErrorBanner } from '../error-banner';
import { CorrectionsCard } from './adjustments-tab';
import { BILLING_INTRO, REASON_GROUP_TITLE, REASON_TEXT } from '../help-copy';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `key-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Where the person goes to fix a row. Skip is always possible. */
function fixLink(reason: BillingReason | null): { label: string; to: string } | null {
  if (reason === 'NO_PLAN' || reason === 'PLAN_CONFLICT') return { label: 'Choose Plan', to: '/finance/fees?tab=plans' };
  if (reason === 'TAX_CODE_MISSING') return { label: 'Add Tax Code', to: '/finance/fees?tab=plans' };
  if (reason === 'GST_NUMBER_MISSING') return { label: 'Add GST Number', to: '/finance/settings?tab=school' };
  if (reason === 'GST_EXEMPTION_NOT_ALLOWED') return { label: 'Fix Fee Types', to: '/finance/fees?tab=plans' };
  if (reason === 'AWARD_EXPIRED') return { label: 'Open Concessions', to: '/finance/fees?tab=concessions' };
  if (reason === 'TIER_MISSING') return { label: 'Pick Tier', to: '/finance/fees?tab=optional' };
  if (reason === 'PERIOD_CLOSED') return { label: 'Open Periods', to: '/finance/settings?tab=accounts' };
  return null;
}

/** Billing (FUX-04): check the month, look only at what needs a look, issue. A second run for the same month makes no new bills. */
export function BillingTab() {
  const ctx = useStudentContext();
  const { year } = useFinanceYear();
  const offerings = useClassOfferings(ctx.sessionId, ctx.locationId);
  const runs = useBillingRuns(ctx.sessionId);
  const pastRuns = (runs.data?.items ?? []).filter((x) => x.locationId === ctx.locationId && x.state !== 'CANCELLED');
  const classesLabel = (ids: string[]) => {
    if (ids.length === 0) return 'Every class';
    const names = ids.map((id) => offerings.data?.find((o) => o.classId === id)?.displayName).filter(Boolean) as string[];
    if (names.length === 0) return plural(ids.length, 'class', 'classes');
    return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
  };

  const periods = useMemo(() => (year?.periods ?? []).map((p) => ({ value: p.code, label: formatMonth(p.code), hint: p.state === 'OPEN' ? undefined : 'closed' })), [year]);
  const thisMonth = todayLocal().slice(0, 7);
  const [period, setPeriod] = useState('');
  const periodKey = period || (periods.find((p) => p.value === thisMonth)?.value ?? periods[0]?.value ?? thisMonth);
  const [classIds, setClassIds] = useState<string[]>([]);
  const [issueDate, setIssueDate] = useState(todayLocal());
  const [dueDate, setDueDate] = useState('');
  const [custom, setCustom] = useState(false);

  const [runId, setRunId] = useState<string | undefined>();
  const [attempt, setAttempt] = useState<string>(newKey);
  const [issuing, setIssuing] = useState(false);
  const [result, setResult] = useState<BillingCommitDTO | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [skipRow, setSkipRow] = useState<BillingRowDTO | null>(null);

  const run = useRun(runId);
  const rows = useRunRows(runId, { status: 'NEEDS_ATTENTION' }, !!runId);
  const ready = useRunRows(runId, { status: 'READY' }, !!runId && (run.data?.counts.ready ?? 0) > 0);

  const create = useFinanceMutation((body: Record<string, unknown>) => financeApi.createRun(body), { quiet: true });
  const check = useFinanceMutation((id: string) => financeApi.checkRun(id), { quiet: true });
  const commit = useFinanceMutation((v: { id: string; ready: number; total: number; key: string }) => financeApi.commitRun(v.id, { confirmedReadyCount: v.ready, confirmedTotalPaise: v.total }, v.key), { quiet: true });

  const skip = useFinanceMutation((v: { runId: string; rowId: string; reason: string }) => financeApi.skipRow(v.runId, v.rowId, v.reason), { success: 'Left out of this run.', quiet: true });

  /** The result on the screen belongs to what was picked when Check was pressed. A different pick needs a new check. */
  const changed =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setRunId(undefined);
      setResult(null);
      setError(null);
    };

  const runCheck = async () => {
    setError(null);
    setResult(null);
    setRunId(undefined);
    try {
      const made = await create.mutateAsync({
        sessionId: ctx.sessionId,
        locationId: ctx.locationId,
        ...(classIds.length ? { classIds } : {}),
        periodKey,
        issueDate,
        ...(custom && dueDate ? { dueDate } : {}),
      });
      setRunId(made.runId);
      setAttempt(newKey());
      await check.mutateAsync(made.runId);
    } catch (e) {
      setError(e);
    }
  };
  const checkAgain = async () => {
    if (!runId) return;
    setError(null);
    try {
      await check.mutateAsync(runId);
    } catch (e) {
      setError(e);
    }
  };

  const r = run.data;
  const groups = useMemo(() => {
    const m = new Map<string, BillingRowDTO[]>();
    for (const row of rows.data?.items ?? []) m.set(row.reasonCode ?? 'OTHER', [...(m.get(row.reasonCode ?? 'OTHER') ?? []), row]);
    return [...m.entries()];
  }, [rows.data]);
  const checked = r && r.state !== 'DRAFT';
  const dueTooEarly = custom && dueDate !== '' && dueDate < issueDate && 'The due date is before the bill date. Choose a later day.';

  return (
    <div className="space-y-4">
      <TabIntro title="How this works" need="required">
        {BILLING_INTRO}
      </TabIntro>

      <Card aria-label="Bill run">
        <CardHeader>
          <HelpHeading title="Bill run" help={<p>Pick the month and the classes. <b>Check</b> looks at every student without making any bill. You issue the bills only after you have seen the result.</p>} />
        </CardHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <ComboboxField label="Month" required value={periodKey} onChange={changed(setPeriod)} options={periods.length ? periods : [{ value: periodKey, label: formatMonth(periodKey) }]} searchPlaceholder="Search months…" hint={year ? `Financial year ${year.code}.` : 'Add a financial year in Settings first.'} />
          <TextField label="Bill date" required type="date" value={issueDate} onChange={(e) => changed(setIssueDate)(e.target.value)} />
        </div>
        <div className="mt-3">
          <ChipPicker
            legend="Which classes?"
            hint={`${ctx.location?.displayName ?? 'This campus'}. Leave all unticked for every class.`}
            options={(offerings.data ?? []).map((o) => ({ value: o.classId, label: o.displayName }))}
            value={classIds}
            onChange={changed(setClassIds)}
            emptyText="This campus has no classes this year yet. Add them in Academic Setup."
          />
        </div>
        <div className="mt-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={custom} onChange={(e) => changed(setCustom)(e.target.checked)} /> Different due date? (optional)
          </label>
          {custom && <TextField containerClassName="mt-2 max-w-xs" label="Due date for every bill" type="date" value={dueDate} onChange={(e) => changed(setDueDate)(e.target.value)} hint="Leave empty to use the due day in each fee plan." error={dueTooEarly || undefined} />}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Can permission="finance:billing:create">
            <SaveButton
              needs={[!ctx.locationId && 'A campus', !ctx.sessionId && 'A school year', !year && 'A financial year (add it in Finance Settings)', !issueDate && 'Bill date']}
              problem={dueTooEarly}
              onClick={() => void runCheck()}
              loading={create.isPending || (check.isPending && !checked)}
              loadingText="Checking…"
            >
              <SearchCheck /> Check
            </SaveButton>
          </Can>
        </div>
        <ErrorBanner error={error} className="mt-3" />
      </Card>

      {runId && run.isLoading && <Skeleton className="h-24" role="status" aria-label="Loading" />}
      {runId && run.isError && <ErrorState error={run.error} onRetry={() => void run.refetch()} retrying={run.isFetching} />}

      {r && checked && (
        <Card aria-label="Check result">
          <CardHeader>
            <h2 className="text-base font-bold">
              {formatMonth(r.periodKey)} <FinanceStatusPill status={r.state} />
            </h2>
            {r.state !== 'ISSUED' && r.state !== 'CANCELLED' && (
              <Button variant="outline" size="sm" onClick={() => void checkAgain()} loading={check.isPending} loadingText="Checking…">
                <RefreshCw /> Check Again
              </Button>
            )}
          </CardHeader>
          <ExceptionHeader
            ready={r.state === 'ISSUED' ? r.counts.issued : r.counts.ready}
            attention={r.counts.needsAttention}
            totalPaise={r.state === 'ISSUED' ? undefined : r.totalPaise}
            readyWord={r.state === 'ISSUED' ? 'issued' : 'ready'}
            action={
              r.state !== 'ISSUED' && r.state !== 'CANCELLED' && r.counts.ready > 0 ? (
                <Can permission="finance:billing:approve" fallback={<p className="text-[13px] text-muted">Only an approver can issue the bills.</p>}>
                  <Button onClick={() => setIssuing(true)}>
                    <FileCheck2 /> {`Issue ${r.counts.ready.toLocaleString('en-IN')} Bills`}
                  </Button>
                </Can>
              ) : undefined
            }
          />
          {r.counts.ready === 0 && r.state !== 'ISSUED' && !result && (
            <p className="mt-3 text-sm text-muted">
              {r.counts.needsAttention > 0 ? 'No bill can be issued yet. Fix the students below, then press Check Again.' : r.counts.skipped > 0 ? 'Everyone here already has this month’s bill, or has nothing to pay.' : 'There are no students in these classes.'}
            </p>
          )}
          {result && (
            <Alert tone={result.failed ? 'warning' : 'success'} className="mt-3" title={`Issued ${plural(result.issued, 'bill')} for ${formatMoney(result.totalPaise)}`}>
              <span className="flex items-start gap-1.5">
                <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                {result.advanceUsedPaise > 0 ? `${formatMoney(result.advanceUsedPaise)} that families paid ahead was used for these bills. ` : ''}
                {result.alreadyIssued > 0 ? `${result.alreadyIssued} were already issued before. ` : ''}
                {result.failed > 0 ? `${result.failed} could not be made. Press Check Again to see why. ` : 'Running this again is safe. Nobody is billed twice.'}
              </span>
            </Alert>
          )}

          {r.counts.needsAttention > 0 && (
            <section aria-label="Needs a look" className="mt-4 space-y-3">
              <h3 className="text-base font-bold">Needs a look</h3>
              {rows.isLoading && <Skeleton className="h-16" />}
              {rows.isError && <ErrorState error={rows.error} onRetry={() => void rows.refetch()} retrying={rows.isFetching} />}
              {groups.map(([reason, items]) => {
                const fix = fixLink(reason as BillingReason);
                return (
                  <div key={reason} className="rounded-xl border border-warning/30">
                    <p className="flex items-center justify-between gap-2 rounded-t-xl bg-warning-soft px-3 py-2 text-sm font-bold">
                      <span>{REASON_GROUP_TITLE[reason] ?? 'Other'}</span>
                      <span>{items.length}</span>
                    </p>
                    <ul className="divide-y divide-line">
                      {items.map((row) => (
                        <li key={row.rowId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold">
                              {row.studentName} <span className="font-normal text-muted">· {row.className ?? 'No class'}</span>
                            </p>
                            <p className="text-[13px] text-muted">{row.reasonText ?? REASON_TEXT[reason] ?? ''}</p>
                          </div>
                          {fix && (
                            <Button asChild size="sm" variant="secondary">
                              <Link to={fix.to}>{fix.label}</Link>
                            </Button>
                          )}
                          <Can permission="finance:billing:create">
                            <Button size="sm" variant="outline" onClick={() => setSkipRow(row)} aria-label={`Skip ${row.studentName}`}>
                              Skip
                            </Button>
                          </Can>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
              {rows.data && rows.data.total > rows.data.items.length && (
                <p className="text-[13px] text-muted">
                  Showing the first {rows.data.items.length} of {rows.data.total.toLocaleString('en-IN')}. Fix these, then press Check Again to see the rest.
                </p>
              )}
            </section>
          )}

          {r.counts.ready > 0 && (
            <details className="mt-4 rounded-xl border border-line px-3 py-2 text-sm">
              <summary className="cursor-pointer font-semibold">
                {r.counts.ready.toLocaleString('en-IN')} ready · show a few
              </summary>
              <ul className="mt-2 divide-y divide-line">
                {(ready.data?.items ?? []).slice(0, 5).map((row) => (
                  <li key={row.rowId} className="flex items-center justify-between gap-2 py-1.5">
                    <span>
                      {row.studentName} <span className="text-muted">· {row.className ?? 'No class'}</span>
                    </span>
                    <Money paise={row.totalPaise} />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Card>
      )}

      <Card aria-label="Past runs">
        <CardHeader>
          <HelpHeading title="Past runs" help={<p>Every bill run for this school year. A month that is already issued will not make bills twice.</p>} />
        </CardHeader>
        {runs.isLoading && <Skeleton className="h-16" />}
        {runs.isError && <ErrorState error={runs.error} onRetry={() => void runs.refetch()} retrying={runs.isFetching} />}
        {runs.data && pastRuns.length === 0 && <p className="text-sm text-muted">No bill runs yet at this campus.</p>}
        <ul className="divide-y divide-line text-sm">
          {pastRuns.map((x) => (
            <li key={x.runId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <b>{formatMonth(x.periodKey)}</b>
              <FinanceStatusPill status={x.state} />
              <span className="text-muted">
                {classesLabel(x.classIds)} ·{' '}
                {x.state === 'ISSUED'
                  ? plural(x.counts.issued, 'bill')
                  : `${x.counts.ready} ready${x.counts.needsAttention ? ` · ${x.counts.needsAttention} need a look` : ''}`}
              </span>
              <span className="ml-auto text-muted">{formatMoneyShort(x.state === 'ISSUED' ? (x.issuedTotalPaise ?? 0) : x.totalPaise)}</span>
              {x.state !== 'ISSUED' && x.state !== 'CANCELLED' && (
                <Button size="sm" variant="ghost" onClick={() => { setRunId(x.runId); setResult(null); setError(null); setAttempt(newKey()); }} aria-label={`Open the ${formatMonth(x.periodKey)} run`}>
                  Open
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <CorrectionsCard />

      {r && (
        <ConfirmDialog
          open={issuing}
          onOpenChange={setIssuing}
          title={`Issue ${r.counts.ready.toLocaleString('en-IN')} bills?`}
          description="Issued bills cannot be edited. A mistake is fixed with a credit note."
          confirmLabel="Issue Bills"
          loadingLabel="Issuing…"
          onConfirm={async () => {
            const done = await commit.mutateAsync({ id: r.runId, ready: r.counts.ready, total: r.totalPaise, key: attempt });
            setResult(done);
          }}
        >
          <ImpactPreview
            lines={[
              { label: 'Bills to make', value: r.counts.ready.toLocaleString('en-IN') },
              { label: 'Total billed', value: formatMoney(r.totalPaise) },
              { label: 'Left out for now', value: `${r.counts.needsAttention + r.counts.skipped} students` },
            ]}
            note="If this is pressed twice, or the page is closed halfway, nobody is billed twice."
          />
        </ConfirmDialog>
      )}
      {skipRow && runId && (
        <ReasonDialog
          tone="default"
          title="Leave this student out?"
          description={`${skipRow.studentName} will not get a bill in this run. They stay on the list, so nobody is forgotten.`}
          hint="Example: Left the school this month."
          confirmLabel="Skip Student"
          loadingLabel="Saving…"
          onConfirm={(reason) => skip.mutateAsync({ runId, rowId: skipRow.rowId, reason })}
          onClose={() => setSkipRow(null)}
        />
      )}
    </div>
  );
}
