import { useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/sv/error-state';
import { cn } from '@/lib/utils';
import { addDays, todayIso, useEffective } from './api';
import { DaySection, type Perspective } from './effective-view';
import { startsAfter, WeekGrid } from './week-grid';

const weekdayIndex = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
/** The Monday of the week to show: on a Sunday the week just ended is over, so the coming week is shown. */
const weekToShow = (date: string) => addDays(date, weekdayIndex(date) === 0 ? 1 : 1 - weekdayIndex(date));

/** Today as a list and the whole week as one table. The same on a teacher's My Timetable and on a parent's Timetable. Read-only. */
export function TodayAndWeek({ target, perspective }: { target: { employeeId?: string; studentId?: string } | null; perspective: Perspective }) {
  const today = todayIso();
  const monday = weekToShow(today);
  const [tab, setTab] = useState<'today' | 'week'>('today');
  const day = useEffective(tab === 'today' ? target : null, { from: today, to: today });
  // Monday to Sunday: the table leaves out the days this campus is closed.
  const week = useEffective(tab === 'week' ? target : null, { from: monday, to: addDays(monday, 6) });
  const next = useEffective(tab === 'week' && startsAfter(week.data) ? target : null, { from: addDays(monday, 7), to: addDays(monday, 13) });
  const q = tab === 'today' ? day : week;
  const first = day.data?.days[0];
  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Today or week" className="flex w-fit rounded-control border border-line bg-white p-0.5">
        {(['today', 'week'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('min-h-11 rounded-lg px-5 py-1.5 text-sm font-semibold', tab === t ? 'bg-brand text-white' : 'text-muted hover:text-ink')}>
            {t === 'today' ? 'Today' : weekdayIndex(today) === 0 ? 'Next Week' : 'This Week'}
          </button>
        ))}
      </div>
      {q.isLoading && <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading the timetable" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {tab === 'today' && first && <DaySection day={first} perspective={perspective} showFree={perspective === 'teacher'} />}
      {tab === 'week' && week.data && <WeekGrid schedule={week.data} next={next.data} perspective={perspective} today={today} />}
    </div>
  );
}
