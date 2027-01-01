import { cn } from '@/lib/utils';

export interface WorkStep {
  id: string;
  label: string;
}

/** Numbered steps on a page, in the order the work is done (Monthly Payroll, a GST return). Any step can be opened at any time. */
export function StepBar({ label, steps, step, onStep }: { label: string; steps: readonly WorkStep[]; step: string; onStep: (id: string) => void }) {
  return (
    <nav aria-label={label}>
      <ol className="flex flex-wrap items-center gap-2">
        {steps.map((s, i) => {
          const on = s.id === step;
          return (
            <li key={s.id} className="flex items-center gap-2">
              {i > 0 && <span aria-hidden="true" className="hidden h-px w-4 bg-line sm:block" />}
              <button
                type="button"
                aria-current={on ? 'step' : undefined}
                onClick={() => onStep(s.id)}
                className={cn('flex min-h-10 items-center gap-2 rounded-pill border px-3 text-sm font-semibold transition-colors', on ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink hover:border-brand/40')}
              >
                <span className={cn('grid size-5 place-items-center rounded-full text-[11px]', on ? 'bg-white text-brand' : 'bg-ink/8 text-muted')}>{i + 1}</span>
                {s.label}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
