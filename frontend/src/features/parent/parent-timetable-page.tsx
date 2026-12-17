import { useState } from 'react';
import { Navigate } from 'react-router';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/sv/error-state';
import { PageHeader } from '@/components/sv/page-header';
import { cn } from '@/lib/utils';
import { useEffective } from '../timetable/ops/api';
import { DaySection, startsAfter, WeekView } from '../timetable/ops/effective-view';
import { addDays, todayIso } from '../timetable/ops/views-page';
import { ChildSwitcher, useChildSelection } from './parent-layout';

const mondayOf = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
/** The Monday of the week to show: on a Sunday the week just ended is over, so the coming week is shown. */
const weekToShow = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() === 0 ? addDays(date, 1) : mondayOf(date));

/** `/parent/timetable`: the child's day and week, with changes marked and a short note ("Maths today is taken by Mr. Rao"). Read-only. */
export function ParentTimetablePage() {
  const { query, children: kids, selectedId, select } = useChildSelection();
  const today = todayIso();
  const monday = weekToShow(today);
  const [tab, setTab] = useState<'today' | 'week'>('today');
  const q = useEffective(selectedId ? { studentId: selectedId } : null, tab === 'today' ? { from: today, to: today } : { from: monday, to: addDays(monday, 5) });
  // The timetable starts later this week: the days before it are shown from next week.
  const next = useEffective(tab === 'week' && startsAfter(q.data) && selectedId ? { studentId: selectedId } : null, { from: addDays(monday, 7), to: addDays(monday, 12) });
  if (query.isLoading) return <Skeleton className="h-40 rounded-card" role="status" aria-label="Loading" />;
  if (query.isSuccess && kids.length === 0) return <Navigate to="/parent" replace />;
  const kid = kids.find((c) => c.studentId === selectedId);
  return (
    <div className="space-y-4">
      <PageHeader title="Timetable" />
      <ChildSwitcher kids={kids} selectedId={selectedId} onSelect={select} />
      {kid && <p className="text-sm font-semibold text-muted">{kid.displayName || kid.fullName} · {kid.classSection?.label ?? 'No class yet'}</p>}
      <div role="tablist" aria-label="Today or week" className="flex w-fit rounded-control border border-line bg-white p-0.5">
        {(['today', 'week'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('min-h-11 rounded-lg px-5 py-1.5 text-sm font-semibold', tab === t ? 'bg-brand text-white' : 'text-muted hover:text-ink')}>
            {t === 'today' ? 'Today' : 'This Week'}
          </button>
        ))}
      </div>
      {q.isLoading && <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading the timetable" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && tab === 'today' && q.data.days[0] && <DaySection day={q.data.days[0]} perspective="student" heading="full" />}
      {q.data && tab === 'week' && <WeekView schedule={q.data} next={next.data} perspective="student" />}
    </div>
  );
}
