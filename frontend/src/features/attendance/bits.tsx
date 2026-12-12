import { ChevronLeft, ChevronRight, TriangleAlert } from 'lucide-react';
import { ATTENDANCE_REASON_LABELS, ATTENDANCE_REASONS, ATTENDANCE_STATUS_LABELS, ATTENDANCE_STATUSES, SHORTAGE_LABELS, type AttendanceStatsDTO, type CalendarDayDTO, type CalendarState, type ShortageDTO } from '@shared';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { addDays, weekdayOf } from './api';
import { DAY_STATE, SHORTAGE_TONE } from './help-copy';

/**
 * Small display pieces shared by the office screens, the student panel and the parent tab. Every state is a word as well as a colour.
 */

export const STATUS_OPTIONS = ATTENDANCE_STATUSES.map((s) => ({ value: s, label: ATTENDANCE_STATUS_LABELS[s] }));
export const REASON_OPTIONS = [{ value: '', label: 'No reason' }, ...ATTENDANCE_REASONS.map((r) => ({ value: r, label: ATTENDANCE_REASON_LABELS[r] }))];
export const CATEGORY_OPTIONS = ATTENDANCE_REASONS.map((r) => ({ value: r, label: ATTENDANCE_REASON_LABELS[r] }));

export function DayChip({ state, className }: { state: CalendarState; className?: string }) {
  const s = DAY_STATE[state];
  return (
    <Badge tone={s.tone} className={className}>
      {s.label}
    </Badge>
  );
}

export function ShortagePill({ shortage }: { shortage: ShortageDTO }) {
  return (
    <Badge tone={SHORTAGE_TONE[shortage.state]} title={shortage.message}>
      {SHORTAGE_LABELS[shortage.state]}
    </Badge>
  );
}

/** "90%" with "Present on 18 of 20 school days" under it. No counted days = N/A, never 0% or 100%. */
export function StatsBlock({ stats, naText = 'N/A', showShortage = true }: { stats: AttendanceStatsDTO; naText?: string; showShortage?: boolean }) {
  return (
    <div className="space-y-2" data-testid="attendance-stats">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
        <p className="text-3xl leading-none font-extrabold text-ink tabular-nums" data-testid="attendance-percent">
          {stats.percent === null ? 'N/A' : `${stats.percent}%`}
        </p>
        <p className="text-sm text-muted">{stats.percent === null ? naText : stats.text}</p>
      </div>
      {showShortage && (
        <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
          <ShortagePill shortage={stats.shortage} />
          <span>{stats.shortage.message}</span>
        </p>
      )}
      {stats.warning && (
        <p className="flex items-start gap-1.5 text-[13px] text-warning">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> {stats.warning}
        </p>
      )}
    </div>
  );
}

const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const shiftMonth = (month: string, n: number) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

const CELL: Record<CalendarState, string> = {
  PRESENT: 'bg-success-soft text-success',
  ABSENT: 'bg-danger-soft text-danger',
  LATE: 'bg-warning-soft text-warning',
  HALF_DAY: 'bg-lavender-soft text-[#5b4bd1]',
  EXCUSED: 'bg-brand-soft text-brand',
  PARTIAL: 'bg-lavender-soft text-[#5b4bd1]',
  NOT_SUBMITTED: 'bg-sun-soft text-[#7a5300]',
  NO_SCHOOL: 'bg-ink/5 text-muted',
  NOT_ENROLLED: 'text-muted/60',
  FUTURE: 'text-muted',
};

/**
 * A month grid, Monday first. Each day shows its date and a letter (P, A, L …) and reads out the full word. `onPick` makes days
 * clickable (the parent's "Report An Error").
 */
export function MonthCalendar({ month, days, onMonth, canGoNext = true, onPick }: { month: string; days: CalendarDayDTO[]; onMonth: (m: string) => void; canGoNext?: boolean; onPick?: (day: CalendarDayDTO) => void }) {
  const first = `${month}-01`;
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const byDate = new Map(days.map((d) => [d.date, d]));
  const cells: (string | null)[] = [...Array<null>(lead).fill(null)];
  for (let d = first; d.startsWith(month); d = addDays(d, 1)) cells.push(d);
  const used = new Set(days.map((d) => d.state));
  return (
    <section aria-label="Month calendar" className="space-y-2">
      <div className="flex items-center justify-between">
        <button type="button" onClick={() => onMonth(shiftMonth(month, -1))} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-ink/5 hover:text-ink" aria-label="Previous month">
          <ChevronLeft className="size-5" />
        </button>
        <h3 className="text-base font-bold" aria-live="polite">
          {monthName(month)}
        </h3>
        <button type="button" onClick={() => onMonth(shiftMonth(month, 1))} disabled={!canGoNext} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-ink/5 hover:text-ink disabled:opacity-30" aria-label="Next month">
          <ChevronRight className="size-5" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center" role="grid">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => (
          <span key={w} className="pb-1 text-[11px] font-semibold text-muted uppercase" aria-hidden="true">
            {w}
          </span>
        ))}
        {cells.map((date, i) => {
          if (!date) return <span key={`x${i}`} aria-hidden="true" />;
          const day = byDate.get(date);
          const state = day?.state ?? 'FUTURE';
          const label = `${weekdayOf(date)} ${Number(date.slice(8))}: ${DAY_STATE[state].label}${day?.onLeave ? ', on approved leave' : ''}${day?.reason ? `, ${ATTENDANCE_REASON_LABELS[day.reason]}` : ''}`;
          const body = (
            <>
              <span className="text-[12px] font-semibold">{Number(date.slice(8))}</span>
              <span className="text-[11px] leading-none font-bold">{DAY_STATE[state].code}</span>
              {day?.onLeave && <span className="absolute top-0.5 right-1 text-[9px] font-bold">L</span>}
            </>
          );
          const cls = cn('relative flex h-12 flex-col items-center justify-center gap-0.5 rounded-lg', CELL[state]);
          return onPick && day && !['FUTURE', 'NO_SCHOOL', 'NOT_ENROLLED'].includes(state) ? (
            <button key={date} type="button" className={cn(cls, 'hover:ring-2 hover:ring-brand/40')} aria-label={label} title={label} onClick={() => onPick(day)}>
              {body}
            </button>
          ) : (
            <span key={date} className={cls} aria-label={label} title={label} role="gridcell">
              {body}
            </span>
          );
        })}
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[12px] text-muted" aria-label="What the letters mean">
        {(Object.keys(DAY_STATE) as CalendarState[])
          .filter((s) => used.has(s) && DAY_STATE[s].code)
          .map((s) => (
            <li key={s}>
              <b className="text-ink">{DAY_STATE[s].code}</b> {DAY_STATE[s].label}
            </li>
          ))}
      </ul>
    </section>
  );
}
