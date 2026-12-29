import { useState } from 'react';
import { Link } from 'react-router';
import { CircleCheck, Plus, TriangleAlert } from 'lucide-react';
import type { TaxLineDTO } from '@shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { ComboboxField, TextField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { Can } from '@/components/sv/can';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { Money, MoneyField } from '@/components/finance/money';
import { ReportTable } from '@/components/finance/report-table';
import { useAuth } from '@/lib/auth';
import { formatDateOnly, todayLocal } from '@/lib/format';
import { bpsToPercentText, formatMoney } from '@/lib/money';
import { SaveButton } from '@/components/sv/save-button';
import { FilterPills } from '@/components/sv/chips';
import { useBankAccounts, useFinanceMutation } from '../finance/api';
import { ErrorBanner } from '../finance/error-banner';
import { spendApi, useGstPayments, useGstReport, useTaxLines, useTaxReviewQueue } from '../finance/ops-api';
import { MonthPicker, usePayrollMonth } from '../finance/payroll/shared';
import { RECORDS_INTRO, TIP_ITC } from './help-copy';

const REPORTS = [
  { value: 'outward-summary', label: 'Outward Summary' },
  { value: 'exempt-and-nil-summary', label: 'Exempt Fees' },
  { value: 'itc-register', label: 'ITC Register' },
  { value: 'liability-summary', label: 'Liability Summary' },
  { value: 'hsn-summary', label: 'HSN Summary' },
];

/** Why this purchase can't be claimed at all. The same three facts the server asks for. */
const claimGap = (l: TaxLineDTO) => {
  const gaps = [!l.vendorGstin && 'no vendor GSTIN', !l.vendorBillNumber && 'no vendor’s bill number', !l.gstin && 'the school has no GST number for it'].filter(Boolean);
  return gaps.length ? gaps.join(', ') : null;
};

/** Purchase lines waiting for the ITC decision: tick some, choose Claim or Don't Claim, give the reason once. */
function ItcReview() {
  const lines = useTaxLines({ itcStatus: 'NEEDS_REVIEW' });
  const [picked, setPicked] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const decide = useFinanceMutation((decision: 'ELIGIBLE' | 'NOT_ELIGIBLE') => spendApi.reviewItc({ lineIds: picked, decision, reason: reason.trim() }), { success: (r) => `${r.decided} ${r.decided === 1 ? 'line' : 'lines'} decided.` });
  const items = lines.data?.items ?? [];
  const needs = [!picked.length && 'A purchase (tick at least one)', !reason.trim() && 'Reason'];
  const done = () => {
    setPicked([]);
    setReason('');
  };
  if (lines.isLoading) return <Skeleton className="h-16" />;
  if (lines.isError) return <ErrorState error={lines.error} onRetry={() => void lines.refetch()} retrying={lines.isFetching} />;
  if (items.length === 0) return null;
  return (
    <section aria-label="Purchase lines to decide" className="space-y-2 rounded-xl border border-line p-3">
      <p className="flex items-center gap-1 text-sm font-semibold">
        Claim the GST on these purchases? <InfoTip label="About ITC">{TIP_ITC}</InfoTip>
      </p>
      <ul className="divide-y divide-line text-sm">
        {items.map((l) => (
          <li key={l.lineId}>
            <label className="flex flex-wrap items-center gap-x-3 py-1.5">
              <input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={picked.includes(l.lineId)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, l.lineId] : p.filter((x) => x !== l.lineId)))} aria-label={`Choose ${l.sourceNumber}`} />
              <b>{l.sourceNumber}</b>
              <span className="min-w-0 flex-1 text-muted">
                {formatDateOnly(l.date)} · {l.vendorName ?? 'No vendor'} · {formatMoney(l.taxableValuePaise)} at {bpsToPercentText(l.rateBps)}%
                {claimGap(l) && <span className="block text-[13px]">Can’t be claimed: {claimGap(l)}.</span>}
              </span>
              <span>
                GST <Money paise={l.taxPaise} strong />
              </span>
            </label>
          </li>
        ))}
      </ul>
      <TextareaField label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} hint="Example: Used for the school office, not for exempt teaching." maxLength={300} />
      <div className="flex flex-wrap gap-2">
        <SaveButton size="sm" noteClassName="sm:mr-0" needs={needs} loading={decide.isPending && decide.variables === 'ELIGIBLE'} loadingText="Saving…" onClick={() => decide.mutate('ELIGIBLE', { onSuccess: done })}>
          Claim
        </SaveButton>
        <SaveButton size="sm" noteClassName="sm:mr-0" variant="outline" needs={needs} loading={decide.isPending && decide.variables === 'NOT_ELIGIBLE'} loadingText="Saving…" onClick={() => decide.mutate('NOT_ELIGIBLE', { onSuccess: done })}>
          Don’t Claim
        </SaveButton>
      </div>
    </section>
  );
}

function GstPayments({ month }: { month: string }) {
  const { can } = useAuth();
  const list = useGstPayments(month, can('finance:tax:manage'));
  const banks = useBankAccounts();
  const [f, setF] = useState({ kind: 'PAY_LIABILITY', head: 'CGST', bankAccountId: '', challanRef: '', paidOn: todayLocal() });
  const [amount, setAmount] = useState<number | null>(null);
  const save = useFinanceMutation((body: Record<string, unknown>) => spendApi.createGstPayment(body), { success: 'GST payment recorded.', quiet: true });
  const [adding, setAdding] = useState(false);
  const pay = f.kind === 'PAY_LIABILITY';
  return (
    <Card aria-label="GST payments">
      <CardHeader>
        <HelpHeading title="GST payments" help={<p>Record tax paid to the government with the challan number, or GST owed that is set off by claimed ITC.</p>} />
        {!adding && (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus /> Record GST Payment
          </Button>
        )}
      </CardHeader>
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />}
      {list.data && list.data.length === 0 && !adding && <p className="text-sm text-muted">No GST payments for this month.</p>}
      {(list.data ?? []).length > 0 && (
        <ul className="mb-3 divide-y divide-line text-sm">
          {list.data!.map((p) => (
            <li key={p.paymentId} className="flex flex-wrap gap-x-3 py-1.5">
              <b>{p.head}</b>
              <span className="flex-1 text-muted">
                {p.kind === 'USE_ITC' ? 'Set off with ITC' : 'Paid'} · {formatDateOnly(p.paidOn)}
                {p.challanRef ? ` · challan ${p.challanRef}` : ''}
              </span>
              <Money paise={p.amountPaise} strong />
            </li>
          ))}
        </ul>
      )}
      {adding && (
      <>
      <div className="grid gap-3 sm:grid-cols-3">
        <ComboboxField
          label="What"
          required
          value={f.kind}
          onChange={(v) => setF({ ...f, kind: v })}
          searchPlaceholder="Search…"
          options={[
            { value: 'PAY_LIABILITY', label: 'Tax paid to the government' },
            { value: 'USE_ITC', label: 'Set off with claimed ITC' },
          ]}
        />
        <ComboboxField label="Tax" required value={f.head} onChange={(v) => setF({ ...f, head: v })} searchPlaceholder="Search…" options={['CGST', 'SGST', 'IGST'].map((h) => ({ value: h, label: h }))} />
        <MoneyField label="Amount" required value={amount} onChange={setAmount} />
        {pay && <ComboboxField label="Paid from" required value={f.bankAccountId} onChange={(v) => setF({ ...f, bankAccountId: v })} placeholder="Choose…" searchPlaceholder="Search accounts…" options={(banks.data ?? []).filter((b) => b.status === 'ACTIVE').map((b) => ({ value: b.bankAccountId, label: b.label, hint: b.accountNumberMasked }))} />}
        {pay && <TextField label="Challan number" value={f.challanRef} onChange={(e) => setF({ ...f, challanRef: e.target.value })} maxLength={60} />}
        <TextField label="Date" required type="date" value={f.paidOn} max={todayLocal()} onChange={(e) => setF({ ...f, paidOn: e.target.value })} />
      </div>
      {save.error && <ErrorBanner error={save.error} className="mt-2" />}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <SaveButton
          size="sm"
          noteClassName="sm:mr-0"
          needs={[!amount && 'Amount', pay && !f.bankAccountId && 'Paid from', !f.paidOn && 'Date']}
          loading={save.isPending}
          loadingText="Saving…"
          onClick={() => save.mutate({ month, kind: f.kind, head: f.head, amountPaise: amount, paidOn: f.paidOn, ...(pay ? { bankAccountId: f.bankAccountId, ...(f.challanRef.trim() ? { challanRef: f.challanRef.trim() } : {}) } : {}) }, { onSuccess: () => { setAmount(null); setF((old) => ({ ...old, challanRef: '' })); setAdding(false); } })}
        >
          Record Payment
        </SaveButton>
        <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
          Cancel
        </Button>
      </div>
      </>
      )}
    </Card>
  );
}

/** The items that need someone, and the ITC decision. For the people who review tax. */
function NeedsReview() {
  const queue = useTaxReviewQueue();
  const groups = (queue.data?.groups ?? []).filter((g) => g.count > 0);
  return (
    <Card aria-label="Needs review">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {groups.length ? <TriangleAlert className="size-5 text-warning" aria-hidden="true" /> : <CircleCheck className="size-5 text-success" aria-hidden="true" />} Needs review
        </CardTitle>
      </CardHeader>
      {queue.isLoading && <Skeleton className="h-16" />}
      {queue.isError && <ErrorState error={queue.error} onRetry={() => void queue.refetch()} retrying={queue.isFetching} />}
      {queue.data && groups.length === 0 && <p className="text-sm text-success">Nothing needs review.</p>}
      {groups.length > 0 && (
        <>
          <p className="mb-2 text-[15px]" data-testid="tax-headline">
            {groups.map((g) => `${g.count} ${g.title.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`).join(', ')}
          </p>
          <ul className="mb-3 space-y-1 text-sm">
            {groups
              .filter((g) => g.key !== 'ITC_NEEDS_REVIEW')
              .flatMap((g) => g.items)
              .map((i) => (
                <li key={i.id} className="flex flex-wrap gap-x-2">
                  <span>{i.label}</span>
                  {i.fix && (
                    <Link to={i.fix.path} className="font-semibold text-brand hover:underline">
                      {i.fix.label}
                    </Link>
                  )}
                </li>
              ))}
          </ul>
          <ItcReview />
        </>
      )}
    </Card>
  );
}

function Summaries({ month }: { month: string }) {
  const [report, setReport] = useState('outward-summary');
  const r = useGstReport(report, month);
  return (
    <Card aria-label="GST summaries">
      <div className="mb-3">
        <FilterPills label="GST report" options={REPORTS} value={report} onChange={setReport} />
      </div>
      <ReportTable query={r} csvPath={`/finance/tax/reports/${report}?month=${month}`} fileName={`gst-${report}-${month}-working-copy.csv`} csvLabel="Download Working Copy" />
    </Card>
  );
}

/**
 * The Records tab (it was the GST tab of Reports & Books): Needs review first, then the month's summaries and payments. Each part is for the
 * people who may use it. Every download says it is a working copy, not a filed return.
 */
export function RecordsTab() {
  const [month] = usePayrollMonth();
  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{RECORDS_INTRO}</TabIntro>
      <MonthPicker label="GST month" />
      <Can permission="finance:tax:review">
        <NeedsReview />
      </Can>
      <Can permission="finance:report:view">
        <Summaries month={month} />
      </Can>
      <Can permission="finance:tax:manage">
        <GstPayments month={month} />
      </Can>
    </div>
  );
}
