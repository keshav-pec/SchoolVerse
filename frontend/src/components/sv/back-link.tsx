import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ArrowLeft } from 'lucide-react';

const CLASS = 'mb-2 inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-brand';

/**
 * "← Students": the way back to the list a page was opened from. It sits above the page title, and it names the list
 * (not "Back To …"), so every detail page reads the same. Pass `onClick` instead of `to` for a view inside the same page.
 */
export function BackLink({ to, onClick, children }: { to?: string; onClick?: () => void; children: ReactNode }) {
  const inner = (
    <>
      <ArrowLeft className="size-4" aria-hidden="true" /> {children}
    </>
  );
  if (to) {
    return (
      <Link to={to} className={CLASS}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} className={CLASS}>
      {inner}
    </button>
  );
}
