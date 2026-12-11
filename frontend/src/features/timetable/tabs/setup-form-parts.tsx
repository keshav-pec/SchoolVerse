import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A titled block of a Daily Setup pop-up. Every block has the same heading, the same one-line help and the same spacing. */
export function SetupSection({ title, help, aside, children, className }: { title: string; help?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('space-y-3', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-ink">{title}</h3>
          {help && <p className="mt-0.5 text-sm text-muted">{help}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * The column titles of a row of fields, shown once above the rows (on screens wide enough for columns). `columns` is the same grid
 * class the rows use, so titles and fields line up. A star marks a column the row can't be saved without.
 */
export function ColumnHeads({ columns, heads }: { columns: string; heads: { label: string; required?: boolean }[] }) {
  return (
    <div aria-hidden="true" className={cn('hidden gap-2 px-0.5 text-[13px] font-semibold text-ink sm:grid', columns)}>
      {heads.map((h, i) => (
        <span key={`${h.label}-${i}`}>
          {h.label}
          {h.required && <span className="ml-0.5 text-danger">*</span>}
        </span>
      ))}
    </div>
  );
}

/** One field of such a row. On a phone it carries its own title (the column titles are hidden); on a wider screen the column title above it is used. */
export function RowCell({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn('min-w-0', className)}>
      <span aria-hidden="true" className="mb-1 block text-[13px] font-semibold text-ink sm:hidden">
        {label}
      </span>
      {children}
    </div>
  );
}
