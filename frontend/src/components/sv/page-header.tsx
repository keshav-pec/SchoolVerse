import type { ReactNode } from 'react';

/**
 * The title row of every page: title, an optional one-line subtitle, and the page's main buttons.
 * There is no module label above the title: the breadcrumb in the top bar already says where you are.
 * Keep `description` for facts about this page (a date, a file's status, a total). When the page has a `TabIntro`, leave it out:
 * the intro box explains the page, so a subtitle would only say the same thing twice.
 */
export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[22px] leading-tight font-extrabold text-ink 2xl:text-[24px]">{title}</h1>
        {description && <p className="mt-0.5 max-w-2xl text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
