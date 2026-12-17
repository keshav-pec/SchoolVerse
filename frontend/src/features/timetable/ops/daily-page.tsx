import { useState } from 'react';
import { Link } from 'react-router';
import { CalendarOff, CircleCheck, ShieldAlert } from 'lucide-react';
import type { DailyScheduleDTO } from '@shared';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { CreatePlanCard, useTimetablePlan } from '../context';
import { DAILY_INTRO } from '../help-copy';
import { useDaily } from './api';
import { CancelTab } from './cancel-tab';
import { ExceptionsTab } from './exceptions-tab';
import { RoomsTab } from './rooms-tab';
import { SubstitutionsTab } from './substitutions-tab';
import { todayIso } from './views-page';

type Tab = 'exceptions' | 'substitutions' | 'rooms' | 'cancel';
const TABS: { id: Tab; label: string }[] = [
  { id: 'exceptions', label: 'Exceptions' },
  { id: 'substitutions', label: 'Substitutions' },
  { id: 'rooms', label: 'Room Changes' },
  { id: 'cancel', label: 'Cancellations & Swaps' },
];

/** How the chosen day looks, in one line under the date: all fine, something to handle, or no lessons at all. */
function DayStatus({ day }: { day: DailyScheduleDTO }) {
  const { can } = useAuth();
  const s = day.summary;
  const closed = !day.isSchoolDay || !day.versionId;
  const urgent = !closed && (s.uncovered > 0 || day.exceptions.some((e) => e.uncovered > 0));
  const Icon = closed ? CalendarOff : urgent ? ShieldAlert : CircleCheck;
  const counts = [
    `${s.lessons} ${s.lessons === 1 ? 'lesson' : 'lessons'}`,
    s.substituted > 0 && `${s.substituted} covered by another teacher`,
    s.roomChanged > 0 && `${s.roomChanged} in another room`,
    s.swapped > 0 && `${s.swapped} swapped`,
    s.cancelled > 0 && `${s.cancelled} cancelled`,
  ].filter(Boolean);
  return (
    <div className={cn('flex items-start gap-3 rounded-xl border px-4 py-3', closed ? 'border-line bg-white' : urgent ? 'border-danger/25 bg-danger-soft/60' : 'border-success/25 bg-success-soft/60')} role="status" aria-live="polite">
      <Icon className={cn('mt-0.5 size-5 shrink-0', closed ? 'text-muted' : urgent ? 'text-danger' : 'text-success')} aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[15px] font-bold text-ink" data-testid="daily-line">
          {day.line}
        </p>
        <p className="text-sm text-muted">{day.message ?? counts.join(' · ')}</p>
        {day.isSchoolDay && !day.versionId && can('timetable:entry:edit') && (
          <Link to="/timetable/versions" className="text-sm font-semibold text-brand hover:underline">
            Go To Versions
          </Link>
        )}
      </div>
    </div>
  );
}

/** `/timetable/daily`: the day-to-day work. Nothing here edits the weekly timetable. */
export function DailyPage() {
  const { inUse: plan, loading } = useTimetablePlan();
  const [date, setDate] = useState(todayIso());
  const [tab, setTab] = useState<Tab>('exceptions');
  const day = useDaily(plan?.planId, date);
  const d = day.data;
  // A day without lessons has nothing to cover, move or cancel, so the tabs would only be dead ends.
  const hasDay = !!d && d.isSchoolDay && !!d.versionId;

  return (
    <>
      <PageHeader title="Daily Operations" />
      <div className="space-y-4">
        <TabIntro title="How this works">{DAILY_INTRO}</TabIntro>
        {loading && <Skeleton className="h-40 rounded-card" role="status" aria-label="Loading" />}
        {!loading && !plan && <CreatePlanCard />}
        {plan && (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <TextField label="Day" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} containerClassName="w-44" />
              {date !== todayIso() && (
                <Button variant="outline" onClick={() => setDate(todayIso())}>
                  Today
                </Button>
              )}
            </div>
            {day.isLoading && <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading the day" />}
            {day.isError && <ErrorState error={day.error} onRetry={() => void day.refetch()} />}
            {d && (
              <div className={cn('space-y-4 transition-opacity', day.isPlaceholderData && 'pointer-events-none opacity-50')}>
                <DayStatus day={d} />
                {hasDay && (
                  <>
                    <div role="tablist" aria-label="Daily Operations" className="flex gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden shadow-[inset_0_-1px_0_var(--color-line)]">
                      {TABS.map((t) => (
                        <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={cn('shrink-0 border-b-2 px-3 py-2 text-sm font-semibold', tab === t.id ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>
                          {t.label}
                        </button>
                      ))}
                    </div>
                    {tab === 'exceptions' && <ExceptionsTab planId={d.planId} locationId={plan.locationId} day={d} date={date} onGo={setTab} />}
                    {tab === 'substitutions' && <SubstitutionsTab planId={d.planId} locationId={plan.locationId} date={date} />}
                    {tab === 'rooms' && <RoomsTab planId={d.planId} locationId={plan.locationId} date={date} />}
                    {tab === 'cancel' && <CancelTab planId={d.planId} locationId={plan.locationId} day={d} date={date} />}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
