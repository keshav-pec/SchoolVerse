import { CircleX } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface BubbleOption {
  value: string;
  label: string;
  /** Small grey text inside the bubble (e.g. a count). */
  hint?: string;
  disabled?: boolean;
}

/**
 * A pick-one row of round "bubbles". Use it when there are only a handful of choices (classes, sections) so people can see them all
 * and pick with one tap instead of opening a list. The bubbles wrap onto the next line, so nothing scrolls.
 */
export function BubbleSelect({
  label,
  value,
  onChange,
  options,
  className,
}: {
  /** Visible label and accessible name of the group. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly BubbleOption[];
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      <span className="mr-1 text-[13px] font-semibold text-muted" aria-hidden="true">
        {label}
      </span>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={o.disabled}
              onClick={() => !on && onChange(o.value)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-pill border px-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                on ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink hover:border-brand hover:bg-brand-soft/40',
              )}
            >
              {o.label}
              {o.hint && <span className={cn('text-[11px] font-medium', on ? 'text-white/80' : 'text-muted')}>{o.hint}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * A pick-many set of bubbles. Each bubble is a tick-box (role "checkbox"). A chosen bubble fills in and shows a circled cross at its end; tapping it again removes it. Give each one an `ariaLabel`
 * when the visible label is not enough, and a `hint` for the small grey text (e.g. what it uses now).
 */
export function BubbleMultiSelect({
  options,
  value,
  onChange,
  className,
  'aria-label': ariaLabel,
}: {
  options: readonly (BubbleOption & { ariaLabel?: string; highlight?: boolean })[];
  value: readonly string[];
  onChange: (value: string[]) => void;
  className?: string;
  'aria-label'?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className={cn('flex flex-wrap gap-2', className)}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            role="checkbox"
            aria-checked={on}
            aria-label={o.ariaLabel}
            disabled={o.disabled}
            onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}
            className={cn(
              'inline-flex h-9 items-center gap-1.5 rounded-pill border px-3.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              on ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink hover:border-brand hover:bg-brand-soft/40',
            )}
          >
            {o.label}
            {o.hint && <span className={cn('text-[11px] font-medium', on ? 'text-white/80' : o.highlight ? 'text-brand' : 'text-muted')}>{o.hint}</span>}
            {on && <CircleX className="-mr-1 size-4" aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}
