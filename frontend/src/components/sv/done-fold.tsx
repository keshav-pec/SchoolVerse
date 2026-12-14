import { useState, type ReactNode } from 'react';
import { HelpHeading } from '@/components/sv/help';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Readiness lists and checklists show what is still to do. The finished items fold away behind this one small button,
 * so the eye goes straight to the work. Renders nothing when nothing is done yet.
 */
export function DoneFold({ count, children, className }: { count: number; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <div className={cn('mt-2', className)}>
      <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide what is done' : `Show what is done (${count})`}
      </Button>
      {open && <div className="mt-1">{children}</div>}
    </div>
  );
}

/** The one status word of a checklist: what is left (must do), what is worth a look, or All set. */
export function LeftBadge({ left, toCheck = 0 }: { left: number; toCheck?: number }) {
  if (left > 0) return <Badge tone="warning">{left} left</Badge>;
  if (toCheck > 0) return <Badge tone="sun">{toCheck} to check</Badge>;
  return <Badge tone="success">All set</Badge>;
}

/**
 * The header row of a checklist card: title (with its "i" help when given) and the status badge on the right.
 * The badge is the only place that says how much is left, so the card never repeats it in a sentence.
 */
export function ChecklistHeading({ title, help, helpLabel, left, toCheck, className }: { title: string; help?: ReactNode; helpLabel?: string; left: number; toCheck?: number; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-2', className)}>
      {help ? <HelpHeading title={title} help={help} helpLabel={helpLabel} className="text-base font-bold" /> : <h2 className="text-base font-bold">{title}</h2>}
      <LeftBadge left={left} toCheck={toCheck} />
    </div>
  );
}
