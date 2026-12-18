import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { InfoTip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const TONE = { danger: 'text-danger', success: 'text-success', warning: 'text-warning' } as const;

/**
 * One number on a page ("Rooms 17", "Outstanding ₹7,500"). Every screen uses this tile, so the numbers read the same everywhere:
 * the label on top (with an "i" when it needs explaining), the number under it, and an optional short note below.
 * `tone` colours the number; `highlight` also tints the tile, for the one number that needs action. `to` makes the whole tile a link
 * (a link tile has no "i", because a button can't sit inside a link). `marker` puts a small colour square before the label, to tie the tile
 * to its part of a bar (a background class such as `bg-success`).
 */
export function StatTile({
  label,
  value,
  hint,
  help,
  tone,
  highlight,
  to,
  marker,
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  help?: ReactNode;
  tone?: keyof typeof TONE;
  highlight?: boolean;
  to?: string;
  marker?: string;
  className?: string;
}) {
  const body = (
    <>
      <p className="flex items-center gap-1 text-[13px] font-semibold text-muted">
        {marker && <span aria-hidden="true" className={cn('mr-0.5 size-2.5 shrink-0 rounded-sm', marker)} />}
        {label}
        {help && !to && <InfoTip label={`About ${label.toLowerCase()}`}>{help}</InfoTip>}
      </p>
      <p className={cn('text-xl leading-tight font-extrabold tabular-nums', tone ? TONE[tone] : 'text-ink')}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </>
  );
  const box = cn('block rounded-xl border px-4 py-3', highlight ? 'border-warning/40 bg-warning-soft' : 'border-line bg-white', className);
  if (to) {
    return (
      <Link to={to} className={cn(box, highlight ? 'hover:bg-warning-soft/70' : 'hover:bg-canvas', 'transition-colors')}>
        {body}
      </Link>
    );
  }
  return (
    <div role="group" aria-label={label} className={box}>
      {body}
    </div>
  );
}
