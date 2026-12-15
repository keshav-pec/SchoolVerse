import { Link } from 'react-router';
import { ArrowRight, NotebookPen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { todayIso, useExams } from './api';
import { ExamStatusBadge } from './bits';
import { examDates, nextStep, openExam } from './overview-page';

function Body() {
  const ctx = useStudentContext();
  const { can } = useAuth();
  const q = useExams(ctx.locationId, ctx.sessionId);
  const upcoming = (q.data ?? []).filter((e) => e.status !== 'CANCELLED' && e.status !== 'CLOSED' && e.endDate >= todayIso()).sort((a, b) => a.startDate.localeCompare(b.startDate));
  return (
    <Card aria-label="Upcoming exams">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold">
          <NotebookPen className="size-4 text-brand" aria-hidden="true" /> Upcoming exams
        </h2>
        <Button asChild size="sm" variant="ghost">
          <Link to="/exams">
            All Exams <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </div>
      {ctx.loading || q.isLoading ? (
        <Skeleton className="mt-2 h-16" />
      ) : upcoming.length === 0 ? (
        <p className="mt-1 text-sm text-muted">
          No exams planned yet.{' '}
          <Link to="/exams" className="font-semibold text-brand hover:underline">
            Plan An Exam
          </Link>
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {upcoming.slice(0, 3).map((e) => (
            <li key={e.examId} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <b className="font-semibold">{e.name}</b> <ExamStatusBadge status={e.status} />
                </span>
                <span className="text-muted">
                  {examDates(e)} · Next: {nextStep(e).text}
                </span>
              </span>
              <Button asChild size="sm" variant="outline">
                <Link to={openExam(e, can)?.to ?? '/exams'} aria-label={`Open ${e.name}`}>
                  Open
                </Link>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Home: the next exams of the remembered year and campus, each with its next step. For people who plan exams. */
export function UpcomingExamsCard() {
  return (
    <StudentContextProvider>
      <Body />
    </StudentContextProvider>
  );
}
