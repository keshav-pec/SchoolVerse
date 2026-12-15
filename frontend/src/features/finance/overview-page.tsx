import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, Banknote, CircleDashed, FileUp, ReceiptText, Users, Wallet } from 'lucide-react';
import type { ComponentType } from 'react';
import type { Permission } from '@shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ChecklistHeading } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { StatTile } from '@/components/sv/stat-tile';
import { formatMoney } from '@/lib/money';
import { useAuth } from '@/lib/auth';
import { useStudentContext } from '../students/context';
import { useOutstanding, usePulse, useReadiness } from './api';
import { FinanceToDo } from './attention-page';
import { OVERVIEW_INTRO } from './help-copy';
import { useFinanceOverview } from './ops-api';

const monthLabel = (key: string) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const QUICK: { to: string; label: string; Icon: ComponentType<{ className?: string }>; any: Permission[] }[] = [
  { to: '/finance/collect?tab=take', label: 'Take Payment', Icon: Banknote, any: ['finance:collection:record'] },
  { to: '/finance/fees?tab=billing', label: 'Make Bills', Icon: ReceiptText, any: ['finance:billing:create'] },
  { to: '/finance/payroll', label: 'Run Payroll', Icon: Users, any: ['payroll:run:prepare'] },
  { to: '/finance/expenses', label: 'Add Expense', Icon: Wallet, any: ['finance:expense:record'] },
  { to: '/finance/banking', label: 'Match Bank Lines', Icon: FileUp, any: ['finance:reconciliation:manage'] },
];

/** Numbers most people look at less often, folded away. Each one only for people allowed to see it (the API sends `null` otherwise). */
function MoreNumbers() {
  const [open, setOpen] = useState(false);
  const d = useFinanceOverview().data;
  const tiles = d
    ? ([
        ['Salaries to pay', d.payrollPayablePaise === null ? null : formatMoney(d.payrollPayablePaise), 'Finalised but not paid yet'],
        ['Expenses this month', d.monthlyExpensesPaise === null ? null : formatMoney(d.monthlyExpensesPaise), 'Booked so far'],
        ['Cash in hand', d.cashInHandPaise === null ? null : formatMoney(d.cashInHandPaise), 'In open cash counters and cash boxes'],
        ['Bank lines not matched', d.unreconciledBankLines === null ? null : String(d.unreconciledBankLines), 'From bank statements'],
      ] as const).filter(([, v]) => v !== null)
    : [];
  if (tiles.length === 0) return null;
  return (
    <div>
      <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide More Numbers' : 'Show More Numbers'}
      </Button>
      {open && (
        <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="More numbers">
          {tiles.map(([label, value, note]) => (
            <StatTile key={label} label={label} value={value} hint={note} />
          ))}
        </div>
      )}
    </div>
  );
}

/** What is still missing from the one-time setup. Shown only while something is missing. */
function SetupLeft() {
  const readiness = useReadiness();
  const todo = (readiness.data?.items ?? []).filter((i) => i.status === 'NEEDS_ATTENTION');
  if (todo.length === 0) return null;
  return (
    <Card aria-label="Setup checklist">
      <ChecklistHeading title="Finish the setup" help={<p>Finance needs a few things set up once. Each line says what is missing and where to fix it.</p>} helpLabel="About the setup" left={todo.length} />
      <ul className="mt-2 space-y-1.5">
        {todo.slice(0, 4).map((i) => (
          <li key={i.key} className="flex items-start gap-2 text-sm">
            <CircleDashed className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="min-w-0 flex-1">{i.sentence}</span>
            {i.fix && (
              <Link to={i.fix.path} className="shrink-0 font-semibold text-brand hover:underline">
                {i.fix.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
      {todo.length > 4 && (
        <Button asChild size="sm" variant="ghost" className="mt-1 -ml-2">
          <Link to="/finance/settings">
            Open The Setup Checklist <ArrowRight />
          </Link>
        </Button>
      )}
    </Card>
  );
}

/**
 * `/finance`: the money at a glance, the to-do list (what used to be the Needs Attention page), and the jobs people do most.
 * Rarely used numbers are folded away.
 */
export function FinanceOverviewPage() {
  const { can } = useAuth();
  const ctx = useStudentContext();
  const pulse = usePulse(ctx.locationId);
  const aging = useOutstanding({ locationId: ctx.locationId });
  const today = useFinanceOverview();
  const overdue = (aging.data?.buckets ?? []).filter((b) => b.bucket !== 'CURRENT').reduce((s, b) => s + b.totalPaise, 0);
  const quick = QUICK.filter((x) => x.any.some(can));

  return (
    <>
      <PageHeader title="Finance Overview" />
      <div className="space-y-4">
        <TabIntro title="How this works">{OVERVIEW_INTRO}</TabIntro>

        {(pulse.isError || aging.isError) && <ErrorState error={pulse.error ?? aging.error} onRetry={() => { void pulse.refetch(); void aging.refetch(); }} retrying={pulse.isFetching || aging.isFetching} />}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Finance pulse">
          {pulse.isLoading || aging.isLoading ? (
            [0, 1, 2, 3].map((k) => <Skeleton key={k} className="h-24 rounded-card" />)
          ) : (
            <>
              {today.data?.collectionsTodayPaise != null && <StatTile label="Collected today" value={formatMoney(today.data.collectionsTodayPaise)} hint="Money received and checked" />}
              <StatTile label="Still to collect" value={formatMoney(aging.data?.totalPaise ?? 0)} hint="Unpaid, from all bills" to="/finance/fees?tab=accounts" />
              <StatTile label="Overdue" value={formatMoney(overdue)} hint="Past the due date" tone="danger" highlight={overdue > 0} to="/finance/fees?tab=accounts" />
              <StatTile label="Billed this month" value={formatMoney(pulse.data?.billedPaise ?? 0)} hint={`${pulse.data ? monthLabel(pulse.data.month) : ''} · ${pulse.data?.billCount ?? 0} bills`} />
            </>
          )}
        </div>
        <MoreNumbers />

        {quick.length > 0 && (
          <Card aria-label="Quick actions">
            <CardHeader>
              <h2 className="text-base font-bold">Quick actions</h2>
            </CardHeader>
            <div className="flex flex-wrap gap-2">
              {quick.map((x) => (
                <Button key={x.label} asChild variant="outline">
                  <Link to={x.to}>
                    <x.Icon /> {x.label}
                  </Link>
                </Button>
              ))}
            </div>
          </Card>
        )}

        <FinanceToDo />
        <SetupLeft />
      </div>
    </>
  );
}
