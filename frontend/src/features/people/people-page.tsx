import { useState } from 'react';
import { Link } from 'react-router';
import {
  EMPLOYEE_CATEGORIES,
  EMPLOYEE_CATEGORY_LABELS,
  EMPLOYEE_STATUSES,
  EMPLOYEE_STATUS_LABELS,
  type EmployeeDirectoryDTO,
} from '@shared';
import {
  Download,
  FileUp,
  ListFilter,
  Plus,
  Search,
  SearchX,
  UsersRound,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar } from '@/components/ui/avatar';
import { Can } from '@/components/sv/can';
import { EmployeeStatusIcon, EmployeeStatusPill } from '@/components/sv/employee-status';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { PageHeader } from '@/components/sv/page-header';
import { Pager } from '@/components/sv/pager';
import { PeopleGrid, PeopleGridSkeleton, PersonTile, useViewMode, ViewToggle } from '@/components/sv/people-grid';
import { useListParams } from '@/hooks/use-list-params';
import { cn } from '@/lib/utils';
import { useActiveLocations } from '../academic/api';
import { AddEmployeeDrawer } from './add-employee-drawer';
import { useDepartments, useDesignations, useEmployees, type EmployeeListParams } from './api';
import { ExportDialog } from './export-dialog';

const PAGE_SIZE = 20;

function ListSkeleton() {
  return (
    <div className="divide-y divide-line" role="status" aria-label="Loading staff">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex items-center gap-4 p-4">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="hidden h-6 w-24 md:block" />
          <Skeleton className="h-6 w-20" />
        </div>
      ))}
    </div>
  );
}

function PeopleTable({ items, dimmed }: { items: EmployeeDirectoryDTO[]; dimmed?: boolean }) {
  return (
    <>
      <div
        className={cn('hidden overflow-x-auto md:block', dimmed && 'opacity-60 transition-opacity')}
      >
        <table className="w-full min-w-[820px] text-sm">
          <caption className="sr-only">Faculty and staff</caption>
          <thead className="border-b border-line bg-canvas/70">
            <tr>
              {['Name', 'Code', 'Category', 'Department', 'Designation', 'Location', 'Status'].map(
                (h) => (
                  <th
                    key={h}
                    scope="col"
                    className="px-3 py-3 text-left text-xs font-bold tracking-wide text-muted uppercase"
                  >
                    {h}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((e) => (
              <tr key={e.employeeId} className="hover:bg-canvas/60">
                <td className="px-3 py-3">
                  <Link
                    to={`/people/${e.employeeId}`}
                    className="group flex items-center gap-3 rounded-lg"
                  >
                    <Avatar name={e.fullName} />
                    <span className="min-w-0">
                      <span className="block max-w-[210px] truncate font-semibold text-ink group-hover:text-brand group-hover:underline">
                        {e.displayName}
                      </span>
                      {e.displayName !== e.fullName && (
                        <span className="block max-w-[210px] truncate text-xs text-muted">
                          {e.fullName}
                        </span>
                      )}
                    </span>
                  </Link>
                </td>
                <td className="px-3 py-3 font-mono text-[13px] font-semibold tracking-wider">
                  {e.employeeCode}
                </td>
                <td className="px-3 py-3 whitespace-nowrap">
                  {EMPLOYEE_CATEGORY_LABELS[e.employeeCategory]}
                </td>
                <td className="px-3 py-3">{e.department.name}</td>
                <td className="px-3 py-3">{e.designation.name}</td>
                <td className="px-3 py-3 whitespace-nowrap">
                  {e.primaryLocation ? e.primaryLocation.displayName : '—'}
                </td>
                <td className="px-3 py-3">
                  <EmployeeStatusPill status={e.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Narrow screens: stacked cards */}
      <ul
        className={cn('divide-y divide-line md:hidden', dimmed && 'opacity-60')}
        aria-label="Faculty and staff"
      >
        {items.map((e) => (
          <li key={e.employeeId} className="flex items-start gap-3 p-4">
            <Avatar name={e.fullName} />
            <div className="min-w-0 flex-1">
              <Link
                to={`/people/${e.employeeId}`}
                className="block truncate font-semibold text-ink hover:text-brand"
              >
                {e.displayName}
              </Link>
              <p className="mt-0.5 text-xs text-muted">
                <span className="font-mono font-semibold">{e.employeeCode}</span> ·{' '}
                {e.designation.name} · {e.department.name}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <EmployeeStatusPill status={e.status} />
                {e.primaryLocation && (
                  <span className="text-xs text-muted">{e.primaryLocation.displayName}</span>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Photo cards: the face first, then name, code, role and status. Every column is still in the List view. */
function PeopleCards({ items, dimmed }: { items: EmployeeDirectoryDTO[]; dimmed?: boolean }) {
  return (
    <PeopleGrid label="Faculty and staff" dimmed={dimmed} className="p-4">
      {items.map((e) => (
        <PersonTile
          key={e.employeeId}
          name={e.fullName}
          title={e.displayName}
          to={`/people/${e.employeeId}`}
          subtitle={
            <>
              <span className="font-mono font-semibold">{e.employeeCode}</span> · {e.designation.name}
            </>
          }
          status={<EmployeeStatusIcon status={e.status} />}
        >
          <p className="truncate">{e.department.name}</p>
          {e.primaryLocation && <p className="truncate">{e.primaryLocation.displayName}</p>}
        </PersonTile>
      ))}
    </PeopleGrid>
  );
}

/** `/people`: the directory for School Admins. Filters live in the URL, so a filtered view can be shared or bookmarked. */
export function PeoplePage() {
  const { params, setParam, page, search, setSearch, clearAll: clear } = useListParams();
  const [adding, setAdding] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [view, setView] = useViewMode('people');
  const departments = useDepartments();
  const designations = useDesignations();
  const locations = useActiveLocations();

  const filters: EmployeeListParams = {
    q: params.get('q') ?? undefined,
    category: params.get('category') ?? undefined,
    departmentId: params.get('departmentId') ?? undefined,
    designationId: params.get('designationId') ?? undefined,
    locationId: params.get('locationId') ?? undefined,
    status: params.get('status') ?? undefined,
    page,
    pageSize: PAGE_SIZE,
  };

  const list = useEmployees(filters);
  const hasFilters = Boolean(
    filters.q ||
    filters.category ||
    filters.departmentId ||
    filters.designationId ||
    filters.locationId ||
    filters.status,
  );
  // Category, department and designation sit behind "More Filters"; it stays open while one of them is in use.
  const moreCount = [filters.category, filters.departmentId, filters.designationId].filter(Boolean).length;
  const showMore = moreOpen || moreCount > 0;
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const header = (
    <PageHeader
      title="Faculty & Staff"
      description="Everyone who works at your school: where they are placed, what they teach or look after, and whether they have a login."
      actions={
        <>
          <Can permission="employee:export">
            <Button variant="outline" onClick={() => setExporting(true)}>
              <Download /> Export
            </Button>
          </Can>
          <Can permission="employee:manage">
            <Button asChild variant="outline">
              <Link to="/people/imports">
                <FileUp /> Import Staff
              </Link>
            </Button>
            <Button onClick={() => setAdding(true)}>
              <Plus /> Add Employee
            </Button>
          </Can>
        </>
      }
    />
  );

  return (
    <>
      {header}
      <Card className="p-0">
        <div className="space-y-3 border-b border-line p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto_auto]">
            <div className="relative sm:col-span-2 lg:col-span-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or code"
                aria-label="Search by name or employee code"
                className="pl-10"
              />
            </div>
            <Combobox
              aria-label="Location"
              value={filters.locationId ?? ''}
              onChange={(v) => setParam({ locationId: v })}
              options={[{ value: '', label: 'All locations' }, ...(locations.data ?? []).map((l) => ({ value: l.locationId, label: l.displayName }))]}
              searchPlaceholder="Search locations…"
            />
            <Combobox
              aria-label="Status"
              value={filters.status ?? ''}
              onChange={(v) => setParam({ status: v })}
              options={[{ value: '', label: 'Current staff' }, ...EMPLOYEE_STATUSES.map((s) => ({ value: s, label: EMPLOYEE_STATUS_LABELS[s] }))]}
              searchPlaceholder="Search statuses…"
            />
            <Button
              variant="outline"
              aria-expanded={showMore}
              aria-controls="more-filters"
              onClick={() => setMoreOpen((v) => !v)}
              disabled={moreCount > 0}
              title={moreCount > 0 ? 'Clear these filters to hide them' : undefined}
            >
              <ListFilter /> More Filters{moreCount > 0 ? ` (${moreCount})` : ''}
            </Button>
            <ViewToggle view={view} onChange={setView} />
          </div>
          {showMore && (
            <div id="more-filters" className="grid gap-3 sm:grid-cols-3">
              <Combobox
                aria-label="Category"
                value={filters.category ?? ''}
                onChange={(v) => setParam({ category: v })}
                options={[{ value: '', label: 'All categories' }, ...EMPLOYEE_CATEGORIES.map((c) => ({ value: c, label: EMPLOYEE_CATEGORY_LABELS[c] }))]}
                searchPlaceholder="Search categories…"
              />
              <Combobox
                aria-label="Department"
                value={filters.departmentId ?? ''}
                onChange={(v) => setParam({ departmentId: v })}
                options={[{ value: '', label: 'All departments' }, ...(departments.data ?? []).map((d) => ({ value: d.departmentId, label: d.name }))]}
                searchPlaceholder="Search departments…"
              />
              <Combobox
                aria-label="Designation"
                value={filters.designationId ?? ''}
                onChange={(v) => setParam({ designationId: v })}
                options={[{ value: '', label: 'All designations' }, ...(designations.data ?? []).map((d) => ({ value: d.designationId, label: d.name }))]}
                searchPlaceholder="Search designations…"
              />
            </div>
          )}
        </div>

        {list.isLoading ? (
          view === 'grid' ? <PeopleGridSkeleton label="Loading staff" className="p-4" /> : <ListSkeleton />
        ) : list.isError ? (
          <ErrorState
            error={list.error}
            onRetry={() => void list.refetch()}
            retrying={list.isFetching}
          />
        ) : total === 0 && !hasFilters ? (
          <EmptyState
            illustration={<UsersRound className="size-14 text-brand" aria-hidden="true" />}
            title="No staff yet"
            description="Add your first team member. You can place them at a campus, give them classes or responsibilities, and create their login."
            action={
              <Can permission="employee:manage">
                <div className="flex flex-wrap justify-center gap-2">
                  <Button onClick={() => setAdding(true)}>
                    <Plus /> Add Your First Team Member
                  </Button>
                  <Button asChild variant="outline">
                    <Link to="/people/imports">
                      <FileUp /> Import Staff From A Sheet
                    </Link>
                  </Button>
                </div>
              </Can>
            }
          />
        ) : total === 0 ? (
          <EmptyState
            illustration={<SearchX className="size-14 text-muted" aria-hidden="true" />}
            title="No one matches these filters"
            description="Try a different search, or clear the filters."
            action={
              <Button variant="outline" onClick={clear}>
                <X /> Clear Filters
              </Button>
            }
          />
        ) : (
          <>
            {view === 'grid' ? (
              <PeopleCards items={list.data!.items} dimmed={list.isFetching} />
            ) : (
              <PeopleTable items={list.data!.items} dimmed={list.isFetching} />
            )}
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-muted">
              <p aria-live="polite">
                {total} {total === 1 ? 'person' : 'people'}
              </p>
              <Pager page={filters.page!} pages={pages} onPage={(p) => setParam({ page: String(p) }, true)} />
            </div>
          </>
        )}
      </Card>

      <AddEmployeeDrawer open={adding} onOpenChange={setAdding} />
      {exporting && <ExportDialog open={exporting} onOpenChange={setExporting} filters={filters} />}
    </>
  );
}
