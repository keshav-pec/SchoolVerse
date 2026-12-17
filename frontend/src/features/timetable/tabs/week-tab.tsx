import { useState } from 'react';
import { WEEKDAYS, WEEKDAY_LABELS, type TimetablePlanDTO, type Weekday } from '@shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useTimetableMutation } from '../api';
import { DAILY_PERIODS_INTRO, WEEK_INTRO } from '../help-copy';
import { DailySetupList } from './daily-setup-list';

function SchoolDays({ plan, canEdit }: { plan: TimetablePlanDTO; canEdit: boolean }) {
  const [days, setDays] = useState<Weekday[]>(plan.operatingDays);
  const save = useTimetableMutation(() => api.patch<TimetablePlanDTO>(`/timetable-plans/${plan.planId}`, { version: plan.version, operatingDays: WEEKDAYS.filter((d) => days.includes(d)) }), { success: 'School days saved.' });
  const dirty = WEEKDAYS.filter((d) => days.includes(d)).join() !== plan.operatingDays.join();
  return (
    <Card className="space-y-3 p-4 sm:p-5">
      <h2 className="text-base font-bold">School days</h2>
      <div className="flex flex-wrap gap-2" role="group" aria-label="School days">
        {WEEKDAYS.map((d) => {
          const on = days.includes(d);
          return (
            <button
              key={d}
              type="button"
              aria-pressed={on}
              disabled={!canEdit}
              onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d])}
              className={cn('min-h-11 min-w-16 rounded-control border px-3 text-sm font-semibold transition-colors focus-visible:ring-4 focus-visible:ring-brand/25 focus-visible:outline-none disabled:opacity-60', on ? 'border-brand bg-brand text-white' : 'border-control bg-white text-ink hover:border-ink/50')}
            >
              {WEEKDAY_LABELS[d].slice(0, 3)}
            </button>
          );
        })}
      </div>
      {days.length === 0 && <p className={cn('text-sm', dirty ? 'text-danger' : 'text-muted')}>Choose at least one school day.</p>}
      {canEdit && (
        <Button disabled={!dirty || days.length === 0} loading={save.isPending} loadingText="Saving…" onClick={() => save.mutate(undefined)}>
          Save School Days
        </Button>
      )}
    </Card>
  );
}

/** Tab 1: which days the school runs, then the Daily Setup list (the bell). View and Edit open pop-ups, and so does Create New Daily Setup. */
export function WeekTab({ plan, canEdit }: { plan: TimetablePlanDTO; canEdit: boolean }) {
  return (
    <div className="space-y-4">
      <TabIntro title="School Day Setup" need="required">
        {WEEK_INTRO}
      </TabIntro>
      <SchoolDays key={plan.version} plan={plan} canEdit={canEdit} />
      <HelpHeading title="Daily Setup" help={DAILY_PERIODS_INTRO} />
      <DailySetupList plan={plan} canEdit={canEdit} />
    </div>
  );
}
