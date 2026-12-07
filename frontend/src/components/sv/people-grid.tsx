import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { LayoutGrid, List } from 'lucide-react';
import { ProfilePhoto } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export type ViewMode = 'list' | 'grid';

const storageKey = (key: string) => `sv.view.${key}`;

/**
 * List or Grid for one people list. The choice is remembered on this device per list (`key`), so staff pick it once.
 * It is a display choice only, so it stays out of the URL and never resets the page or filters.
 */
export function useViewMode(key: string, fallback: ViewMode = 'list') {
  const [view, setView] = useState<ViewMode>(() => {
    try {
      const stored = localStorage.getItem(storageKey(key));
      return stored === 'list' || stored === 'grid' ? stored : fallback;
    } catch {
      return fallback;
    }
  });
  const change = (next: ViewMode) => {
    setView(next);
    try {
      localStorage.setItem(storageKey(key), next);
    } catch {
      // Private mode or full storage: the choice still applies until the page is left.
    }
  };
  return [view, change] as const;
}

const OPTIONS = [
  { value: 'list', label: 'List', Icon: List, hint: 'Show as a list with every detail' },
  { value: 'grid', label: 'Grid', Icon: LayoutGrid, hint: 'Show as photo cards' },
] as const;

/** Two-button switch between the detailed list and the photo grid. */
export function ViewToggle({ view, onChange, className }: { view: ViewMode; onChange: (view: ViewMode) => void; className?: string }) {
  return (
    <div role="group" aria-label="Show as" className={cn('inline-flex h-11 shrink-0 items-center gap-1 rounded-control border border-control bg-white p-1', className)}>
      {OPTIONS.map(({ value, label, Icon, hint }) => (
        <button
          key={value}
          type="button"
          aria-pressed={view === value}
          title={hint}
          onClick={() => onChange(value)}
          className={cn(
            'inline-flex h-full items-center gap-1.5 rounded-[6px] px-3 text-[13px] font-semibold transition-colors outline-none focus-visible:ring-4 focus-visible:ring-brand/25',
            view === value ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-canvas hover:text-ink',
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>
  );
}

/** The photo grid: two cards across on a phone, up to five on a wide screen. */
export function PeopleGrid({ label, dimmed, className, children }: { label: string; dimmed?: boolean; className?: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5', dimmed && 'opacity-60 transition-opacity', className)}>
      {children}
    </ul>
  );
}

/** Loading placeholder shaped like the photo grid. */
export function PeopleGridSkeleton({ label, count = 10, className }: { label: string; count?: number; className?: string }) {
  return (
    <div role="status" aria-label={label} className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2.5 rounded-card border border-line bg-white p-2.5">
          <Skeleton className="aspect-square w-full rounded-[12px]" />
          <Skeleton className="mx-auto h-4 w-3/4" />
          <Skeleton className="mx-auto h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

interface PersonTileProps {
  /** Full name: picks the initials and colour, so they match the person's avatar elsewhere. */
  name: string;
  /** What is written under the photo (usually the display name). */
  title: string;
  /** Profile photo address, when the person has one. Until then the big initials show. */
  photoUrl?: string | null;
  /** Opens the person's record. The whole card is clickable, but only the name is the link's text. */
  to?: string;
  /** One short line under the name, e.g. the code and designation. */
  subtitle?: ReactNode;
  /** Extra small lines (department, parent, contact). */
  children?: ReactNode;
  /** Status icon, shown right after the name. */
  status?: ReactNode;
  /** Extra chips at the bottom of the card (e.g. "No section"). */
  footer?: ReactNode;
}

/** One person in the grid: the photo is the biggest thing on the card, the key facts sit underneath. */
export function PersonTile({ name, title, photoUrl, to, subtitle, status, children, footer }: PersonTileProps) {
  return (
    <li
      className={cn(
        'relative flex flex-col rounded-card border border-line bg-white p-2.5 shadow-card transition-colors',
        to && 'hover:border-brand/40 has-[a:focus-visible]:border-brand/60 has-[a:focus-visible]:ring-4 has-[a:focus-visible]:ring-brand/25',
      )}
    >
      <ProfilePhoto name={name} src={photoUrl} />
      <div className="flex min-w-0 flex-1 flex-col px-1 pt-2.5 pb-1 text-center">
        <div className="flex min-w-0 items-center justify-center gap-1.5">
          {to ? (
            <Link
              to={to}
              className="truncate font-bold text-ink outline-none after:absolute after:inset-0 after:rounded-card after:content-[''] hover:text-brand"
            >
              {title}
            </Link>
          ) : (
            <p className="truncate font-bold text-ink">{title}</p>
          )}
          {status}
        </div>
        {subtitle && <div className="mt-0.5 truncate text-xs text-muted">{subtitle}</div>}
        {children && <div className="mt-1.5 space-y-0.5 text-xs text-muted">{children}</div>}
        {footer && <div className="relative mt-auto flex flex-wrap justify-center gap-1.5 pt-2.5">{footer}</div>}
      </div>
    </li>
  );
}
