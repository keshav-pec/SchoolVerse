import type { ReactNode } from 'react';
import { Outlet } from 'react-router';
import { CalendarDays, MapPin } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Combobox } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { StudentContextProvider, useStudentContext } from './context';

/**
 * "2026-27 · Mohali Campus": pick the year and campus once. Every Students screen follows it.
 * It always sits first on the page, above the page title, so it is in the same place on every screen that has it.
 */
export function ContextBar({ extra, year }: { extra?: ReactNode; /** Shown in place of the school year picker (Finance goes by financial year). */ year?: ReactNode }) {
  const ctx = useStudentContext();
  if (ctx.loading) return <Skeleton className="mb-3 h-10 rounded-xl" />;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-white px-3 py-1" role="group" aria-label={year ? 'Financial year and campus' : 'School year and campus'}>
      {year ?? (
        <span className="flex items-center gap-2 text-sm font-semibold text-ink">
          <CalendarDays className="size-4 text-brand" aria-hidden="true" />
          <span className="sr-only">School year</span>
          <Combobox
            aria-label="School year"
            className="h-8 w-40"
            value={ctx.sessionId ?? ''}
            onChange={ctx.setSessionId}
            options={ctx.sessions.map((s) => ({ value: s.academicSessionId, label: s.code || s.name, hint: s.isCurrent ? 'Current' : undefined }))}
            searchPlaceholder="Search years…"
            placeholder="Choose year"
          />
        </span>
      )}
      <span className="flex items-center gap-2 text-sm font-semibold text-ink">
        <MapPin className="size-4 text-brand" aria-hidden="true" />
        <span className="sr-only">Campus</span>
        <Combobox
          aria-label="Campus"
          className="h-8 w-52"
          value={ctx.locationId ?? ''}
          onChange={ctx.setLocationId}
          options={ctx.locations.map((l) => ({ value: l.locationId, label: l.displayName, hint: l.locationCode }))}
          searchPlaceholder="Search campuses…"
          placeholder="Choose campus"
        />
      </span>
      {extra}
      <InfoTip label="About the year and campus">
        {year ? (
          <p>Pick the financial year and campus once. The school year follows the financial year, so students, plans and bills always match it.</p>
        ) : (
          <p>Pick the school year and campus once. Lists and forms on these pages use them, so you don’t choose them again.</p>
        )}
      </InfoTip>
    </div>
  );
}

function NothingToShow() {
  const ctx = useStudentContext();
  if (ctx.loading || (ctx.session && ctx.location)) return null;
  return (
    <Alert tone="warning" title={ctx.session ? 'No campus yet' : 'No school year yet'} className="mb-4">
      {ctx.session ? 'Add a campus in School Setup before adding students.' : 'Create a school year in Academic Setup before adding students.'}
    </Alert>
  );
}

/** Wraps the admin Students screens with the shared year and campus. */
export function StudentsLayout() {
  return (
    <StudentContextProvider>
      <ContextBar />
      <NothingToShow />
      <Outlet />
    </StudentContextProvider>
  );
}
