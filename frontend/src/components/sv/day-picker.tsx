import { WEEKDAYS, WEEKDAY_LABELS, type Weekday } from '@shared';
import { cn } from '@/lib/utils';

/** Buttons for the days of the week: press one to turn it on or off. The answer is always in week order, Monday first. */
export function DayPicker({
  label,
  value,
  onChange,
  days = WEEKDAYS,
  disabled,
  compact,
  invalid,
}: {
  label: string;
  value: readonly Weekday[];
  onChange: (days: Weekday[]) => void;
  /** Which days can be picked. All seven unless told otherwise. */
  days?: readonly Weekday[];
  disabled?: boolean;
  compact?: boolean;
  invalid?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
      {WEEKDAYS.filter((d) => days.includes(d)).map((d) => {
        const on = value.includes(d);
        return (
          <button
            key={d}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(WEEKDAYS.filter((x) => (x === d ? !on : value.includes(x))))}
            className={cn(
              'rounded-control border px-3 text-sm font-semibold transition-colors focus-visible:ring-4 focus-visible:ring-brand/25 focus-visible:outline-none disabled:opacity-60',
              compact ? 'min-h-9' : 'min-h-11 min-w-16',
              on ? 'border-brand bg-brand text-white' : invalid ? 'border-danger bg-white text-ink' : 'border-control bg-white text-ink hover:border-ink/50',
            )}
          >
            {WEEKDAY_LABELS[d].slice(0, 3)}
          </button>
        );
      })}
    </div>
  );
}
