import { useMemo } from 'react';
import { ShieldAlert } from 'lucide-react';
import { WEEKDAY_LABELS, type EffectiveDayDTO, type EffectiveItemDTO, type EffectiveScheduleDTO } from '@shared';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/sv/empty-state';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { detailLines, StateBadge, titleOf, type Perspective } from './effective-view';

/**
 * The whole week in one table, drawn like the Schedule: periods down the side, days across the top, breaks as thin bands. Read-only.
 * Used by My Timetable and the parent's Timetable. The Schedule's own grid is for editing a version; this one shows real dates and changes.
 */

interface Slot {
  code: string;
  name: string;
  start: string;
  end: string;
  startMin: number;
  schedulable: boolean;
}
interface Row {
  code: string;
  label: string;
  time: string;
  startMin: number;
  lessonRow: boolean;
  byDate: Map<string, Slot[]>;
}

const timeOf = (s: { start: string; end: string }) => `${s.start}–${s.end}`;

/** A day's periods, plus the period of any lesson that is outside them, so a lesson is never left out of the table. */
function slotsOf(day: EffectiveDayDTO): Slot[] {
  const slots: Slot[] = day.periods.map((p) => ({ code: p.periodCode, name: p.periodName, start: p.start, end: p.end, startMin: p.startMin, schedulable: p.schedulable }));
  for (const i of day.items) if (!slots.some((s) => s.code === i.periodCode)) slots.push({ code: i.periodCode, name: i.periodName, start: i.start, end: i.end, startMin: i.startMin, schedulable: true });
  return slots;
}

/**
 * One row for each period, not for each time: a short Saturday starts Period 4 earlier, and must not add a second set of rows. The row shows
 * the time most days use, and a box says its own time when it is different.
 */
export function weekRows(days: EffectiveDayDTO[]): Row[] {
  const rows = new Map<string, Row>();
  for (const day of days) {
    for (const slot of slotsOf(day)) {
      const row = rows.get(slot.code) ?? { code: slot.code, label: slot.name, time: '', startMin: 0, lessonRow: false, byDate: new Map<string, Slot[]>() };
      row.byDate.set(day.date, [...(row.byDate.get(day.date) ?? []), slot]);
      row.lessonRow ||= slot.schedulable;
      rows.set(slot.code, row);
    }
  }
  for (const row of rows.values()) {
    const used = new Map<string, { slot: Slot; times: number }>();
    for (const slot of [...row.byDate.values()].flat()) used.set(timeOf(slot), { slot, times: (used.get(timeOf(slot))?.times ?? 0) + 1 });
    const usual = [...used.values()].reduce((a, b) => (b.times > a.times ? b : a)).slot;
    Object.assign(row, { label: usual.name, time: timeOf(usual), startMin: usual.startMin });
  }
  return [...rows.values()].sort((a, b) => a.startMin - b.startMin);
}

function Lesson({ item, perspective, rowTime }: { item: EffectiveItemDTO; perspective: Perspective; rowTime: string }) {
  const cancelled = item.state === 'CANCELLED';
  return (
    <li className={cn('rounded-lg border bg-white px-1.5 py-1.5 text-[13px] leading-snug shadow-sm', cancelled ? 'border-danger/30 bg-danger-soft/30' : item.state !== 'NORMAL' ? 'border-brand/40' : 'border-line')} data-state={item.state}>
      <p className={cn('font-bold break-words text-ink', cancelled && 'line-through decoration-danger/60')}>{titleOf(item)}</p>
      {detailLines(item, perspective).map((d) => (
        <p key={d} className="text-[12px] break-words text-muted">
          {d}
        </p>
      ))}
      {timeOf(item) !== rowTime && <p className="text-[12px] text-muted">{timeOf(item)}</p>}
      {(item.state !== 'NORMAL' || item.uncovered) && (
        <div className="mt-1 flex flex-wrap gap-1">
          <StateBadge state={item.state} />
          {item.uncovered && (
            <Badge tone="danger">
              <ShieldAlert aria-hidden="true" /> No teacher
            </Badge>
          )}
        </div>
      )}
      {item.note && (
        <p className={cn('mt-0.5 text-[12px] font-semibold', cancelled ? 'text-danger' : 'text-ink')} data-testid="lesson-note">
          {item.note}
        </p>
      )}
    </li>
  );
}

/** One box: the lessons in it, "Free" for a teacher, or a grey box when that day has no such period. */
function Box({ day, row, perspective }: { day: EffectiveDayDTO; row: Row; perspective: Perspective }) {
  const items = day.items.filter((i) => i.periodCode === row.code);
  const slots = row.byDate.get(day.date) ?? [];
  const open = slots.find((s) => s.schedulable);
  if (items.length > 0)
    return (
      <ul className="space-y-1">
        {items.map((i) => (
          <Lesson key={i.entryId} item={i} perspective={perspective} rowTime={row.time} />
        ))}
      </ul>
    );
  if (!open) return <div className="min-h-10 rounded-lg bg-ink/[0.03] px-2 py-1 text-[12px] text-muted">{slots[0]?.name ?? '—'}</div>;
  return perspective === 'teacher' ? <div className="min-h-10 px-1.5 py-1.5 text-[12px] font-semibold text-success">Free</div> : <div className="min-h-10 px-1.5 py-1.5 text-[12px] text-muted">—</div>;
}

/** The time of a break, and the days on which it is at another time: "10:15–10:30 · Sat 09:50–10:00". */
function breakTimes(row: Row, days: EffectiveDayDTO[]): string {
  const other = days.flatMap((d) => (row.byDate.get(d.date) ?? []).filter((s) => timeOf(s) !== row.time).map((s) => `${WEEKDAY_LABELS[d.weekday].slice(0, 3)} ${timeOf(s)}`));
  return [row.time, ...other].join(' · ');
}

/** True when a school day of this week has no timetable, because the first one starts later in the week (or after it). */
export const startsAfter = (schedule: EffectiveScheduleDTO | undefined) => !!schedule && schedule.days.length > 1 && schedule.days.some((d) => d.isSchoolDay && !d.versionId);

/**
 * `next` is the week after. A timetable that starts on a Thursday has nothing for that week's Monday to Wednesday, so those columns show
 * next week's lessons under their own date, and the line above the table says so. No day looks lost.
 */
export function WeekGrid({ schedule, next, perspective, today }: { schedule: EffectiveScheduleDTO; next?: EffectiveScheduleDTO; perspective: Perspective; today: string }) {
  const { days, first, moved } = useMemo(() => {
    const starts = [...schedule.days, ...(next?.days ?? [])].find((d) => d.versionId)?.date;
    let changed = false;
    const shown = schedule.days
      .filter((d) => d.isSchoolDay || d.items.length > 0)
      .map((d) => {
        if (d.versionId || (starts && d.date > starts)) return d;
        const later = next?.days.find((n) => n.weekday === d.weekday && n.versionId);
        if (later) changed = true;
        return later ?? d;
      });
    return { days: shown, first: starts, moved: changed };
  }, [schedule, next]);
  const rows = useMemo(() => weekRows(days), [days]);

  if (days.length === 0) return <EmptyState title="No school this week" description="There are no school days in this week." />;
  if (rows.length === 0) return <EmptyState title="No timetable yet" description="The school has not published a timetable for this week. It shows here as soon as it does." />;
  return (
    <div className="space-y-2">
      {moved && first && <p className="text-sm text-muted">The timetable starts on {formatDateOnly(first)}. The days before it show next week.</p>}
      <div className="overflow-x-auto rounded-card border border-line bg-white" tabIndex={0} role="region" aria-label="Week">
        <table className="w-full min-w-[46rem] table-fixed border-collapse text-sm" aria-label="Weekly timetable">
          <thead>
            <tr className="bg-canvas text-left">
              <th scope="col" className="sticky left-0 z-10 w-[6.25rem] bg-canvas px-2 py-2 text-[13px] font-semibold text-muted">
                Period
              </th>
              {days.map((d) => (
                <th key={d.date} scope="col" aria-current={d.date === today ? 'date' : undefined} className={cn('border-l border-line px-2 py-2 text-[13px] font-bold', d.date === today && 'bg-brand-soft text-brand')}>
                  {WEEKDAY_LABELS[d.weekday]}
                  <span className="block text-[12px] font-normal text-muted">{d.date === today ? 'Today' : formatDateOnly(d.date)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) =>
              row.lessonRow ? (
                <tr key={row.code} className="border-t border-line align-top">
                  <th scope="row" className="sticky left-0 z-10 bg-white px-2 py-2 text-left text-[13px] font-semibold">
                    {row.label}
                    <span className="block text-[12px] font-normal whitespace-nowrap text-muted">{row.time}</span>
                  </th>
                  {days.map((d) => (
                    <td key={d.date} className={cn('border-l border-line p-1', d.date === today && 'bg-brand-soft/40')}>
                      <Box day={d} row={row} perspective={perspective} />
                    </td>
                  ))}
                </tr>
              ) : (
                <tr key={row.code} className="border-t border-line bg-canvas">
                  <th scope="row" className="sticky left-0 z-10 bg-canvas px-2 py-1.5 text-left text-[12px] font-semibold text-muted">
                    {row.label}
                  </th>
                  <td colSpan={days.length} className="px-2 py-1.5 text-[12px] text-muted">
                    {breakTimes(row, days)}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
