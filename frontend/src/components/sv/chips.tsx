import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface ChipOption {
  value: string;
  label: ReactNode;
}

/** Tick-box chips for picking several things from a short list (classes, campuses, fee types). */
export function ChipPicker({
  legend,
  hint,
  error,
  required,
  options,
  value,
  onChange,
  emptyText = 'Nothing to choose from yet.',
}: {
  legend: string;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  options: ChipOption[];
  value: string[];
  onChange: (value: string[]) => void;
  emptyText?: ReactNode;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">
        {legend}
        {required && (
          <span aria-hidden="true" className="ml-0.5 text-danger">
            *
          </span>
        )}
      </legend>
      {hint && <p className="text-[13px] text-muted">{hint}</p>}
      {options.length === 0 && <p className="text-sm text-muted">{emptyText}</p>}
      <div className="flex flex-wrap gap-2">
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <label
              key={o.value}
              className={cn(
                'flex min-h-10 cursor-pointer items-center gap-2 rounded-pill border px-3 text-sm has-focus-visible:ring-4 has-focus-visible:ring-brand/25',
                on ? 'border-brand bg-brand-soft font-semibold text-brand' : 'border-line bg-white hover:border-brand/40',
              )}
            >
              <input type="checkbox" className="sr-only" checked={on} onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))} />
              {o.label}
            </label>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-[13px] font-medium text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** A row of buttons that filters the list below it. One is always on. */
export function FilterPills({ label, options, value, onChange }: { label: string; options: readonly ChipOption[]; value: string; onChange: (value: string) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn('min-h-9 rounded-lg border px-3 text-sm font-semibold outline-none focus-visible:ring-4 focus-visible:ring-brand/25', value === o.value ? 'border-brand bg-brand text-white' : 'border-line bg-white hover:border-brand/40')}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
