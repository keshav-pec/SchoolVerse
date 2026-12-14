import { Link } from 'react-router';
import { CheckCircle2, ClipboardCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { classLine, useMyToday } from './api';
import { useOpenRegister } from './today-page';

/**
 * "Next class to mark" on a teacher's home page: one tap to the register. Says so when everything is done, and shows nothing at all
 * on a day with no classes (the Today page explains why).
 */
export function NextClassCard() {
  const q = useMyToday();
  const { open, opening } = useOpenRegister();
  if (q.isLoading) return <Skeleton className="h-24 rounded-card" />;
  const data = q.data;
  if (!data) return null;
  const item = data.current ?? data.overdue[0] ?? null;
  const done = data.items.length > 0 && !item;
  if (!item && !done) return null;
  return (
    <Card aria-label="Next class to mark" className="p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-bold text-ink">
            <ClipboardCheck className="size-5 text-brand" aria-hidden="true" /> Attendance
          </h2>
          {item ? (
            <p className="mt-0.5 text-sm text-muted">
              Next class to mark: <b className="text-ink">{classLine(item)}</b> · {item.studentCount} students
              {item.state === 'OVERDUE' && <span className="text-danger"> · Overdue</span>}
            </p>
          ) : (
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
              <CheckCircle2 className="size-4 text-success" aria-hidden="true" /> All your classes are marked for today.
            </p>
          )}
        </div>
        {item ? (
          <Button
            onClick={() => void open('home', { kind: item.target.kind, date: item.target.date, sectionOfferingId: item.target.sectionOfferingId, timetableEntryId: item.target.timetableEntryId })}
            loading={opening === 'home'}
            loadingText="Opening…"
          >
            {item.state === 'DRAFT' ? 'Continue' : 'Take Attendance'}
          </Button>
        ) : (
          <Button asChild variant="outline">
            <Link to="/attendance/today">Open Today</Link>
          </Button>
        )}
      </div>
    </Card>
  );
}
