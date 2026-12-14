import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CheckCircle2, CircleAlert, TriangleAlert } from 'lucide-react';
import { EXAM_RULES_STATUS_LABELS, EXAM_STATUS_LABELS, type ExamReadinessDTO, type ExamRuleProblemDTO, type ExamRulesStatus, type ExamStatus } from '@shared';
import { HelpHeading } from '@/components/sv/help';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { EXAM_STATUS_TONES } from './help-copy';

/** The readiness list: what is done, what is missing (red) and what to look at (amber), each with a Fix button. */
function ReadinessItem({ i, onFix }: { i: ExamReadinessDTO['items'][number]; onFix?: (to: string) => boolean }) {
  return (
    <li className="flex flex-col gap-1.5 rounded-xl bg-canvas px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
      <span className="flex items-start gap-2 text-sm">
        {i.ok ? (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" />
        ) : i.severity === 'BLOCKER' ? (
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Needed" />
        ) : (
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Check" />
        )}
        <span>{i.message}</span>
      </span>
      {i.fix && !i.ok && (
        <Button asChild size="sm" variant="outline">
          <Link to={i.fix.to} onClick={(e) => onFix?.(i.fix!.to) && e.preventDefault()}>
            {i.fix.label}
          </Link>
        </Button>
      )}
    </li>
  );
}

/** What is still to do comes first; finished items fold away behind one small button. */
export function ReadinessCard({ data, loading, title, help, onFix }: { data: ExamReadinessDTO | undefined; loading?: boolean; title: string; help: ReactNode; onFix?: (to: string) => boolean }) {
  const [showDone, setShowDone] = useState(false);
  if (loading) return <Skeleton className="h-28 rounded-card" />;
  if (!data) return null;
  const blockers = data.items.filter((i) => !i.ok && i.severity === 'BLOCKER').length;
  const todo = data.items.filter((i) => !i.ok);
  const done = data.items.filter((i) => i.ok);
  return (
    <Card aria-label={title}>
      <HelpHeading title={data.ready ? `${title}: all set` : `${title}: ${blockers} step${blockers === 1 ? '' : 's'} left`} help={help} helpLabel={`About ${title.toLowerCase()}`} />
      {todo.length === 0 && <p className="mt-1 text-sm text-muted">Everything needed is in place.</p>}
      {todo.length > 0 && (
        <ul className="mt-2 space-y-2">
          {todo.map((i) => (
            <ReadinessItem key={i.key} i={i} onFix={onFix} />
          ))}
        </ul>
      )}
      {done.length > 0 && (
        <>
          <Button size="sm" variant="ghost" className="mt-2" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            <CheckCircle2 aria-hidden="true" className="text-success" /> {showDone ? 'Hide what is done' : `Show what is done (${done.length})`}
          </Button>
          {showDone && (
            <ul className="mt-1 space-y-2">
              {done.map((i) => (
                <ReadinessItem key={i.key} i={i} />
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

export const ExamStatusBadge = ({ status }: { status: ExamStatus }) => <Badge tone={EXAM_STATUS_TONES[status]}>{EXAM_STATUS_LABELS[status]}</Badge>;

const RULES_TONES: Record<ExamRulesStatus, 'sun' | 'warning' | 'brand' | 'success' | 'neutral'> = { DRAFT: 'sun', PENDING_APPROVAL: 'warning', APPROVED: 'brand', ACTIVE: 'success', RETIRED: 'neutral' };
export const RulesStatusBadge = ({ status, version }: { status: ExamRulesStatus; version?: number }) => (
  <Badge tone={RULES_TONES[status]}>
    {EXAM_RULES_STATUS_LABELS[status]}
    {version ? ` · version ${version}` : ''}
  </Badge>
);

/** Problems in the rules: red ones stop approval, amber ones are worth a look. */
export function ProblemList({ problems, className }: { problems: ExamRuleProblemDTO[]; className?: string }) {
  if (problems.length === 0) return null;
  const errors = problems.filter((p) => p.severity === 'ERROR');
  return (
    <Card aria-label="Problems in these rules" className={cn(errors.length ? 'border-danger/30' : 'border-warning/30', className)}>
      <h2 className="text-sm font-bold">{errors.length ? `Fix ${errors.length === 1 ? 'this problem' : `these ${errors.length} problems`} before sending for approval` : 'Worth a look'}</h2>
      <ul className="mt-2 space-y-1.5" data-testid="rule-problems">
        {[...errors, ...problems.filter((p) => p.severity === 'WARNING')].map((p, i) => (
          <li key={`${p.path}-${p.code}-${i}`} className="flex items-start gap-2 text-sm">
            {p.severity === 'ERROR' ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Error" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Warning" />}
            <span>{p.message}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Tick-box chips for picking several things (classes, sections), with Select All / Clear. */
export function TickChips({ label, options, value, onChange, required, error, hint }: { label: string; options: { value: string; label: string; disabled?: boolean; hint?: string }[]; value: string[]; onChange: (v: string[]) => void; required?: boolean; error?: string; hint?: string }) {
  const usable = options.filter((o) => !o.disabled);
  return (
    <fieldset>
      <legend className="flex w-full items-center justify-between gap-2 text-sm font-semibold text-ink">
        <span>
          {label}
          {required && (
            <span aria-hidden="true" className="ml-0.5 text-danger">
              *
            </span>
          )}
        </span>
        {usable.length > 1 && (
          <span className="flex gap-2 text-[13px] font-semibold">
            <button type="button" className="text-brand hover:underline" onClick={() => onChange(usable.map((o) => o.value))}>
              Select All
            </button>
            <button type="button" className="text-muted hover:underline" onClick={() => onChange([])}>
              Clear
            </button>
          </span>
        )}
      </legend>
      {hint && <p className="mt-0.5 text-[13px] text-muted">{hint}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <label key={o.value} className={cn('flex cursor-pointer items-center gap-2 rounded-pill border px-3 py-1.5 text-sm', on ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white', o.disabled && 'cursor-not-allowed opacity-55')} title={o.hint}>
              <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={on} disabled={o.disabled} onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))} />
              {o.label}
              {o.hint && <span className="text-[12px] text-muted">{o.hint}</span>}
            </label>
          );
        })}
      </div>
      {error && <p className="mt-1 text-[13px] font-medium text-danger">{error}</p>}
    </fieldset>
  );
}

/** A small "needs this first" panel that points to the fix. */
export function DeadEnd({ title, children, to, action }: { title: string; children: ReactNode; to: string; action: string }) {
  return (
    <Card className="border-warning/30 bg-warning-soft/30" aria-label={title}>
      <h2 className="text-base font-bold">{title}</h2>
      <div className="mt-1 text-sm text-muted">{children}</div>
      <Button asChild size="sm" className="mt-3">
        <Link to={to}>{action}</Link>
      </Button>
    </Card>
  );
}
