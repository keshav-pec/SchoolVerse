import { EMPLOYEE_CATEGORY_LABELS, type EmployeeDirectoryDTO } from '@shared';
import { Mail, Phone, Search, SearchX, UsersRound } from 'lucide-react';
import { Avatar } from '@/components/ui/avatar';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { PageHeader } from '@/components/sv/page-header';
import { Pager } from '@/components/sv/pager';
import { PeopleGrid, PeopleGridSkeleton, PersonTile, useViewMode, ViewToggle } from '@/components/sv/people-grid';
import { useListParams } from '@/hooks/use-list-params';
import { formatPhone } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useEmployees } from './api';

const PAGE_SIZE = 12;

const departmentText = (c: EmployeeDirectoryDTO) => `${c.department.name} · ${EMPLOYEE_CATEGORY_LABELS[c.employeeCategory]}`;
const locationsText = (c: EmployeeDirectoryDTO) => c.locations.map((l) => l.displayName).join(', ');

function EmailLink({ email }: { email: string }) {
  return (
    <a href={`mailto:${email}`} className="text-brand hover:underline">
      {email}
    </a>
  );
}

/** List view: every directory field, one row each. No links: colleagues see work details only, not full records. */
function ColleaguesList({ items, dimmed }: { items: EmployeeDirectoryDTO[]; dimmed?: boolean }) {
  return (
    <Card className={cn('p-0', dimmed && 'opacity-60 transition-opacity')}>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[760px] text-sm">
          <caption className="sr-only">Colleagues</caption>
          <thead className="border-b border-line bg-canvas/70">
            <tr>
              {['Name', 'Department', 'Email', 'Phone', 'Location'].map((h) => (
                <th key={h} scope="col" className="px-3 py-3 text-left text-xs font-bold tracking-wide text-muted uppercase">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((c) => (
              <tr key={c.employeeId}>
                <td className="px-3 py-3">
                  <span className="flex items-center gap-3">
                    <Avatar name={c.fullName} />
                    <span className="min-w-0">
                      <span className="block max-w-[200px] truncate font-semibold text-ink">{c.displayName}</span>
                      <span className="block max-w-[200px] truncate text-xs text-muted">{c.designation.name}</span>
                    </span>
                  </span>
                </td>
                <td className="px-3 py-3">{departmentText(c)}</td>
                <td className="px-3 py-3">{c.officialEmail ? <EmailLink email={c.officialEmail} /> : <span className="text-muted">—</span>}</td>
                <td className="px-3 py-3 whitespace-nowrap">{c.officialPhone ? formatPhone(c.officialPhone) : <span className="text-muted">—</span>}</td>
                <td className="px-3 py-3">{locationsText(c) || <span className="text-muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Narrow screens: stacked rows */}
      <ul className="divide-y divide-line md:hidden" aria-label="Colleagues">
        {items.map((c) => (
          <li key={c.employeeId} className="flex items-start gap-3 p-4">
            <Avatar name={c.fullName} />
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-semibold text-ink">{c.displayName}</p>
              <p className="text-xs text-muted">
                {c.designation.name} · {departmentText(c)}
              </p>
              {c.officialEmail && (
                <p className="mt-1 truncate">
                  <EmailLink email={c.officialEmail} />
                </p>
              )}
              {c.officialPhone && <p>{formatPhone(c.officialPhone)}</p>}
              {c.locations.length > 0 && <p className="mt-1 text-xs text-muted">{locationsText(c)}</p>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Grid view: photo cards, face first, with the quickest ways to reach them. */
function ColleaguesCards({ items, dimmed }: { items: EmployeeDirectoryDTO[]; dimmed?: boolean }) {
  return (
    <PeopleGrid label="Colleagues" dimmed={dimmed}>
      {items.map((c) => (
        <PersonTile key={c.employeeId} name={c.fullName} title={c.displayName} subtitle={c.designation.name}>
          <p className="truncate">{departmentText(c)}</p>
          {c.officialEmail && (
            <p className="flex items-center justify-center gap-1.5">
              <Mail className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">
                <EmailLink email={c.officialEmail} />
              </span>
            </p>
          )}
          {c.officialPhone && (
            <p className="flex items-center justify-center gap-1.5 text-ink">
              <Phone className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
              {formatPhone(c.officialPhone)}
            </p>
          )}
        </PersonTile>
      ))}
    </PeopleGrid>
  );
}

/** `/colleagues`: directory fields only, for people who share a location with you. */
export function ColleaguesPage() {
  // Search and page live in the URL, like the other lists, so Back returns to the same page.
  const { params, setParam, page, search, setSearch } = useListParams();
  const [view, setView] = useViewMode('colleagues', 'grid');
  const q = params.get('q') ?? '';
  const setPage = (next: number) => setParam({ page: String(next) }, true);
  const list = useEmployees({ q: q || undefined, page, pageSize: PAGE_SIZE });
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader
        eyebrow="People"
        title="Colleagues"
        description="People who work at the same location as you. You see their work details only."
      />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-md flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name"
            aria-label="Search colleagues"
            className="pl-10"
          />
        </div>
        <ViewToggle view={view} onChange={setView} />
      </div>

      {list.isLoading ? (
        view === 'grid' ? (
          <PeopleGridSkeleton label="Loading colleagues" />
        ) : (
          <div role="status" aria-label="Loading colleagues" className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-14 rounded-card" />
            ))}
          </div>
        )
      ) : list.isError ? (
        <ErrorState
          error={list.error}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
        />
      ) : total === 0 ? (
        <EmptyState
          illustration={
            q ? (
              <SearchX className="size-12 text-muted" aria-hidden="true" />
            ) : (
              <UsersRound className="size-12 text-muted" aria-hidden="true" />
            )
          }
          title={q ? 'No one matches that name' : 'No colleagues to show yet'}
          description={
            q
              ? undefined
              : 'You will see people here once you are placed at a location that others share.'
          }
        />
      ) : (
        <>
          {view === 'grid' ? (
            <ColleaguesCards items={list.data!.items} dimmed={list.isFetching} />
          ) : (
            <ColleaguesList items={list.data!.items} dimmed={list.isFetching} />
          )}
          <div className="mt-6 flex items-center justify-between text-sm text-muted">
            <p aria-live="polite">
              {total} {total === 1 ? 'colleague' : 'colleagues'}
            </p>
            <Pager page={page} pages={pages} onPage={setPage} />
          </div>
        </>
      )}
    </>
  );
}
