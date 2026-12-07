import { Link } from 'react-router';
import type { FacultyStudentSummaryDTO } from '@shared';
import { Search, SearchX, UsersRound, X } from 'lucide-react';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Pager } from '@/components/sv/pager';
import { PeopleGrid, PeopleGridSkeleton, PersonTile, useViewMode, ViewToggle } from '@/components/sv/people-grid';
import { useListParams } from '@/hooks/use-list-params';
import { cn } from '@/lib/utils';
import { useMyStudents } from './api';
import { MY_STUDENTS_INTRO } from './help-copy';
import { placementText } from './student-bits';

const PAGE_SIZE = 24;

function SubjectChips({ subjects, className }: { subjects: FacultyStudentSummaryDTO['subjects']; className?: string }) {
  if (subjects.length === 0) return null;
  return (
    <span className={cn('flex flex-wrap gap-1.5', className)}>
      {subjects.map((sub) => (
        <span key={sub.subjectOfferingId} className="rounded-pill bg-brand-soft px-2 py-0.5 text-xs font-semibold text-brand">
          {sub.subjectName}
        </span>
      ))}
    </span>
  );
}

/** List view: every field a teacher may see, one row each. */
function MyStudentsList({ items, dimmed }: { items: FacultyStudentSummaryDTO[]; dimmed?: boolean }) {
  return (
    <Card className={cn('p-0', dimmed && 'opacity-60 transition-opacity')}>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[640px] text-sm">
          <caption className="sr-only">My students</caption>
          <thead className="border-b border-line bg-canvas/70">
            <tr>
              {['Student', 'Admission no.', 'Class', 'Subjects you teach'].map((h) => (
                <th key={h} scope="col" className="px-3 py-3 text-left text-xs font-bold tracking-wide text-muted uppercase">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((s) => (
              <tr key={s.studentId} className="hover:bg-canvas/60">
                <td className="px-3 py-3">
                  <Link to={`/students/${s.studentId}`} className="group flex items-center gap-3 rounded-lg">
                    <Avatar name={s.fullName} />
                    <span className="block max-w-[220px] truncate font-semibold text-ink group-hover:text-brand group-hover:underline">{s.displayName}</span>
                  </Link>
                </td>
                <td className="px-3 py-3 font-mono text-[13px] font-semibold tracking-wide">{s.admissionNumber ?? '—'}</td>
                <td className="px-3 py-3 whitespace-nowrap">{placementText(s.classSection, s.rollNumber)}</td>
                <td className="px-3 py-3">
                  <SubjectChips subjects={s.subjects} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Narrow screens: stacked rows */}
      <ul className="divide-y divide-line md:hidden" aria-label="My students">
        {items.map((s) => (
          <li key={s.studentId} className="flex items-start gap-3 p-4">
            <Avatar name={s.fullName} />
            <div className="min-w-0 flex-1">
              <Link to={`/students/${s.studentId}`} className="block truncate font-semibold text-ink hover:text-brand">
                {s.displayName}
              </Link>
              <p className="mt-0.5 text-xs text-muted">
                <span className="font-mono font-semibold">{s.admissionNumber ?? '—'}</span> · {placementText(s.classSection, s.rollNumber)}
              </p>
              <SubjectChips subjects={s.subjects} className="mt-2" />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Grid view: photo cards, face first. */
function MyStudentsCards({ items, dimmed }: { items: FacultyStudentSummaryDTO[]; dimmed?: boolean }) {
  return (
    <PeopleGrid label="My students" dimmed={dimmed}>
      {items.map((s) => (
        <PersonTile
          key={s.studentId}
          name={s.fullName}
          title={s.displayName}
          to={`/students/${s.studentId}`}
          subtitle={<span className="font-mono">{s.admissionNumber ?? '—'}</span>}
          footer={<SubjectChips subjects={s.subjects} className="justify-center" />}
        >
          <p className="truncate font-semibold text-ink">{placementText(s.classSection, s.rollNumber)}</p>
        </PersonTile>
      ))}
    </PeopleGrid>
  );
}

/** `/my-students`: a teacher's own students, as photo cards or a list. Only the fields a teacher may see: no contact, address or birth date. */
export function MyStudentsPage() {
  const { params, setParam, page, search, setSearch, clearAll } = useListParams();
  const [view, setView] = useViewMode('my-students', 'grid');
  const q = params.get('q') ?? undefined;
  const list = useMyStudents({ q, page, pageSize: PAGE_SIZE });
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader eyebrow="Students" title="My Students" description="The students in the sections you teach." />
      <TabIntro title="About this page" className="mb-4">
        {MY_STUDENTS_INTRO}
      </TabIntro>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-xl flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, admission no. or roll" aria-label="Search my students" className="pl-10" />
        </div>
        <ViewToggle view={view} onChange={setView} />
      </div>

      {list.isLoading ? (
        view === 'grid' ? (
          <PeopleGridSkeleton label="Loading students" />
        ) : (
          <div className="space-y-2" role="status" aria-label="Loading students">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-14 rounded-card" />
            ))}
          </div>
        )
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
      ) : total === 0 && !q ? (
        <EmptyState illustration={<UsersRound className="size-14 text-brand" aria-hidden="true" />} title="No students yet" description="You will see students here once you are given a class or section. Ask your School Admin." />
      ) : total === 0 ? (
        <EmptyState
          illustration={<SearchX className="size-14 text-muted" aria-hidden="true" />}
          title="No student matches your search"
          description="Try a different name."
          action={
            <Button variant="outline" onClick={clearAll}>
              <X /> Clear Search
            </Button>
          }
        />
      ) : (
        <>
          {view === 'grid' ? <MyStudentsCards items={list.data!.items} dimmed={list.isFetching} /> : <MyStudentsList items={list.data!.items} dimmed={list.isFetching} />}
          <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted">
            <p aria-live="polite">
              {total} {total === 1 ? 'student' : 'students'}
            </p>
            <Pager page={page} pages={pages} onPage={(p) => setParam({ page: String(p) }, true)} />
          </div>
        </>
      )}
    </>
  );
}
