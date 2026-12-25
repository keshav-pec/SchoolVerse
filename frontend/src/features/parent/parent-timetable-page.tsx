import { Navigate } from 'react-router';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/sv/page-header';
import { TodayAndWeek } from '../timetable/ops/today-and-week';
import { ChildSwitcher, useChildSelection } from './parent-layout';

/** `/parent/timetable`: the child's day, and the whole week in one table, with changes marked ("Maths today is taken by Mr. Rao"). Read-only. */
export function ParentTimetablePage() {
  const { query, children: kids, selectedId, select } = useChildSelection();
  if (query.isLoading) return <Skeleton className="h-40 rounded-card" role="status" aria-label="Loading" />;
  if (query.isSuccess && kids.length === 0) return <Navigate to="/parent" replace />;
  const kid = kids.find((c) => c.studentId === selectedId);
  return (
    <div className="space-y-4">
      <PageHeader title="Timetable" />
      <ChildSwitcher kids={kids} selectedId={selectedId} onSelect={select} />
      {kid && <p className="text-sm font-semibold text-muted">{kid.displayName || kid.fullName} · {kid.classSection?.label ?? 'No class yet'}</p>}
      <TodayAndWeek target={selectedId ? { studentId: selectedId } : null} perspective="student" />
    </div>
  );
}
