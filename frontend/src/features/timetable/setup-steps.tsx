import { Link, useSearchParams } from 'react-router';
import { ArrowRight, Check } from 'lucide-react';
import type { TimetablePlanDTO, TimetableReadinessDTO } from '@shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { useReadiness } from './api';
import { scheduleUrl, setupUrl } from './schedule/working';

type StepId = 'days' | 'periods' | 'needs';
interface Step {
  id: StepId;
  title: string;
  hint: string;
  done: boolean;
  tab: 'week' | 'needs';
  action: string;
}

const has = (r: TimetableReadinessDTO, ...codes: string[]) => r.areas.some((a) => a.items.some((i) => codes.includes(i.code)));

/** What a draft needs before its week can be filled, in the order to do it. Worked out from the same check the Overview uses. */
export function stepsOf(plan: TimetablePlanDTO, r: TimetableReadinessDTO): Step[] {
  return [
    { id: 'days', title: 'School days', hint: 'Which days the school runs', done: plan.operatingDays.length > 0, tab: 'week', action: 'Choose School Days' },
    { id: 'periods', title: 'Daily periods', hint: 'The bell: periods and breaks', done: !has(r, 'NO_DAILY_PERIODS', 'NO_PERIODS_FOR_SECTIONS'), tab: 'week', action: 'Set Daily Periods' },
    { id: 'needs', title: 'Subject Needs', hint: 'Periods a week, for each class', done: r.counts.subjects > 0, tab: 'needs', action: 'Set Subject Needs' },
  ];
}

/** The way from a blank setup to a timetable: three steps with ticks, and one button that is always the next thing to do. */
export function SetupSteps({ plan, versionId }: { plan: TimetablePlanDTO; versionId: string }) {
  const readiness = useReadiness(plan.planId);
  const [params] = useSearchParams();
  if (!readiness.data) return null;
  const steps = stepsOf(plan, readiness.data);
  const next = steps.find((s) => !s.done);
  const here = params.get('tab') ?? 'week';
  return (
    <Card className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between" aria-label="Setup steps">
      <ol className="grid flex-1 gap-3 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.id} className="flex items-start gap-2.5" data-done={s.done}>
            <span className={cn('grid size-6 shrink-0 place-items-center rounded-full text-[13px] font-bold', s.done ? 'bg-success text-white' : s === next ? 'bg-brand text-white' : 'bg-ink/8 text-muted')}>{s.done ? <Check className="size-4" aria-label="Done" /> : i + 1}</span>
            <span className="min-w-0 text-sm">
              <span className="block font-bold text-ink">{s.title}</span>
              <span className="block text-[13px] text-muted">{s.hint}</span>
            </span>
          </li>
        ))}
      </ol>
      {next ? (
        next.tab !== here && (
          <Button asChild className="shrink-0">
            <Link to={setupUrl(versionId, next.tab)}>
              {next.action} <ArrowRight />
            </Link>
          </Button>
        )
      ) : (
        <Button asChild className="shrink-0">
          <Link to={scheduleUrl(versionId)}>
            Go To Schedule <ArrowRight />
          </Link>
        </Button>
      )}
    </Card>
  );
}
