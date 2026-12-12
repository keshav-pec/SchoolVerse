import { useState } from 'react';
import { ATTENDANCE_REASON_LABELS, ATTENDANCE_STATUS_LABELS } from '@shared';
import { HelpHeading } from '@/components/sv/help';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { useStudentAttendance, useStudentTimeline, weekdayOf } from './api';
import { DayChip, StatsBlock } from './bits';
import { STUDENT_PANEL_COPY } from './help-copy';

/**
 * Attendance on the student profile: the percent with "X of Y", the shortage state, the last school days and **Open Statement**.
 * The server decides who may see it (office at the campus, a teacher for their own classes); anyone else gets nothing here.
 */
export function StudentAttendancePanel({ studentId }: { studentId: string }) {
  const { can } = useAuth();
  const q = useStudentAttendance(studentId, can('attendance:view'));
  const [open, setOpen] = useState(false);
  if (!can('attendance:view')) return null;
  if (q.isLoading) return <Skeleton className="h-32 rounded-card" />;
  if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403)) return null;
  if (!q.data) return null;
  const s = q.data;
  return (
    <Card aria-label="Attendance" className="space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <HelpHeading title="Attendance" help={STUDENT_PANEL_COPY.help} helpLabel="About attendance numbers" />
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          Open Statement
        </Button>
      </div>
      <StatsBlock stats={s.stats} naText="No school days counted yet." />
      {s.recent.length > 0 && (
        <section aria-label="Recent days">
          <h3 className="mb-1.5 text-sm font-bold">Recent school days</h3>
          <ul className="flex flex-wrap gap-1.5">
            {s.recent.map((d) => (
              <li key={d.date} className="flex items-center gap-1 rounded-lg border border-line px-2 py-1 text-[12px]">
                <span className="text-muted">
                  {weekdayOf(d.date)} {Number(d.date.slice(8))}
                </span>
                <DayChip state={d.state} className="px-1.5 py-0.5 text-[11px]" />
              </li>
            ))}
          </ul>
        </section>
      )}
      {s.subjects.length > 0 && (
        <section aria-label="By subject">
          <h3 className="mb-1.5 text-sm font-bold">By subject</h3>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {s.subjects.map((sub) => (
              <li key={sub.subjectOfferingId} className="flex justify-between gap-2 rounded-lg bg-canvas px-3 py-1.5">
                <span>{sub.subjectName}</span>
                <span className="font-semibold tabular-nums">{sub.percent === null ? 'N/A' : `${sub.percent}%`} <span className="font-normal text-muted">({sub.attended} of {sub.eligible})</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Drawer open={open} onOpenChange={setOpen}>
        {open && <StatementDrawer studentId={studentId} name={s.studentName} />}
      </Drawer>
    </Card>
  );
}

/** Day by day, newest first, with each mark and its reason. */
function StatementDrawer({ studentId, name }: { studentId: string; name: string }) {
  const q = useStudentTimeline(studentId);
  const days = [...(q.data?.days ?? [])].filter((d) => d.state !== 'FUTURE' && d.state !== 'NOT_ENROLLED').reverse();
  return (
    <DrawerContent title={`Attendance statement: ${name}`} description={q.data ? `${formatDateOnly(q.data.from)} to ${formatDateOnly(q.data.to)}` : undefined}>
      <DrawerBody>
        {q.isLoading ? (
          <Skeleton className="h-60 rounded-card" />
        ) : days.length === 0 ? (
          <p className="text-sm text-muted">No school days yet.</p>
        ) : (
          <ul className="divide-y divide-line" aria-label="Days">
            {days.map((d) => (
              <li key={d.date} className="flex flex-wrap items-start justify-between gap-2 py-2 text-sm">
                <span className="font-medium">
                  {weekdayOf(d.date)} {formatDateOnly(d.date)}
                </span>
                <span className="flex flex-col items-end gap-1">
                  <DayChip state={d.state} />
                  {d.onLeave && <span className="text-[12px] text-muted">On approved leave</span>}
                  {d.marks
                    .filter((m) => m.kind === 'PERIOD' || m.reason || m.note)
                    .map((m) => (
                      <span key={m.registerId} className="text-[12px] text-muted">
                        {[m.kind === 'PERIOD' ? [m.subjectName, m.periodName].filter(Boolean).join(', ') : null, m.kind === 'PERIOD' ? ATTENDANCE_STATUS_LABELS[m.status] : null, m.reason ? ATTENDANCE_REASON_LABELS[m.reason] : null, m.note ? `“${m.note}”` : null].filter(Boolean).join(' · ')}
                      </span>
                    ))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </DrawerBody>
    </DrawerContent>
  );
}
