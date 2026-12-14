import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { BellRing, CalendarCheck2 } from 'lucide-react';
import {
  ATTENDANCE_STATUS_LABELS,
  EXPECTED_STATE_LABELS,
  EXPECTED_STATES,
  type AttendanceBulkResultDTO,
  type ExpectedRegisterDTO,
  type ExpectedState,
  type RegisterTargetDTO,
} from '@shared';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { clockTime, sendReminders, todayIso, useAttendanceMutation, useExpected } from './api';
import { OPS_COPY } from './help-copy';
import { BulkResult, FilterBar, uniq } from './office-bits';
import { useOpenRegister } from './today-page';

/** `/attendance/log`: every register of one day (today unless another is picked). Place, day and filters live in the URL. */
export function AttendanceLogPage() {
  return (
    <StudentContextProvider>
      <LogScreen />
    </StudentContextProvider>
  );
}

function LogScreen() {
  const ctx = useStudentContext();
  const { params, setParam } = useListParams();
  const date = params.get('date') || todayIso();

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Attendance" title="Attendance Log" description={formatDateOnly(date)} />
      <TabIntro title="Every class for the day">
        <p>{OPS_COPY.logIntro}</p>
      </TabIntro>
      <ContextBar
        extra={
          <Input aria-label="Day" type="date" className="h-8 w-40" value={date} max={todayIso()} onChange={(e) => e.target.value && setParam({ date: e.target.value === todayIso() ? null : e.target.value })} />
        }
      />
      <AllRegisters scope={{ locationId: ctx.locationId, academicSessionId: ctx.sessionId, date }} />
    </div>
  );
}

const STATE_TONE: Record<ExpectedState, 'success' | 'neutral' | 'danger' | 'brand'> = { SUBMITTED: 'success', PENDING: 'neutral', MISSING: 'danger', EXEMPT: 'brand' };

function AllRegisters({ scope }: { scope: { locationId: string | undefined; academicSessionId: string | undefined; date: string } }) {
  const { can } = useAuth();
  const { params } = useListParams();
  const q = useExpected(scope);
  const { open, opening } = useOpenRegister();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<AttendanceBulkResultDTO | null>(null);
  const remind = useAttendanceMutation((targets: RegisterTargetDTO[]) => sendReminders(targets), { success: (r) => r.message });
  const state = params.get('state') ?? '';
  const cls = params.get('cls') ?? '';
  const teacher = params.get('teacher') ?? '';
  const all = useMemo(() => q.data?.rows ?? [], [q.data]);
  const rows = all.filter((r) => (!state || r.state === state) && (!cls || r.classLabel === cls) && (!teacher || r.teachers.some((t) => t.fullName === teacher)));
  const remindable = (r: ExpectedRegisterDTO) => r.state === 'MISSING' || r.state === 'PENDING';
  const selected = rows.filter((r) => remindable(r) && picked.has(r.key));

  if (q.isLoading) return <Skeleton className="h-60 rounded-card" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data.schoolDay.ok) return <EmptyState illustration={<CalendarCheck2 className="size-12 text-brand" aria-hidden="true" />} title="No attendance on this day" description={q.data.schoolDay.reason ?? 'This is not a school day.'} />;
  if (!q.data.mode)
    return (
      <EmptyState
        title="Attendance is not set up for this day"
        description="No attendance rules are in force on this day at this campus."
        action={
          can('attendance:setup') ? (
            <Button asChild>
              <Link to="/attendance/setup">Go To Attendance Setup</Link>
            </Button>
          ) : undefined
        }
      />
    );

  return (
    <div className="space-y-3">
      <FilterBar
        classes={uniq(all.map((r) => r.classLabel))}
        teachers={uniq(all.flatMap((r) => r.teachers.map((t) => t.fullName)))}
        status={{ param: 'state', label: 'Status', options: [{ value: '', label: 'All statuses' }, ...EXPECTED_STATES.map((s) => ({ value: s, label: EXPECTED_STATE_LABELS[s] }))] }}
      />
      {can('attendance:mark_any') && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setPicked(new Set(rows.filter(remindable).map((r) => r.key)))} disabled={!rows.some(remindable)}>
            Select All Not In
          </Button>
          <Button size="sm" className="ml-auto" disabled={selected.length === 0} loading={remind.isPending} loadingText="Sending…" onClick={() => remind.mutate(selected.map((r) => r.target), { onSuccess: (r) => (setResult(r), setPicked(new Set())) })}>
            <BellRing aria-hidden="true" /> Send Reminders{selected.length ? ` (${selected.length})` : ''}
          </Button>
        </div>
      )}
      {result && <BulkResult result={result} onClose={() => setResult(null)} />}
      <Card className="p-0 sm:p-0">
        {rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted">{all.length === 0 ? 'No classes take attendance on this day.' : 'Nothing matches these filters.'}</p>
        ) : (
          <ul className="divide-y divide-line" aria-label="Registers">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:px-4">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  {can('attendance:mark_any') && remindable(r) ? (
                    <input type="checkbox" className="mt-1 size-4 accent-[var(--color-brand)]" aria-label={`Select ${r.classLabel}`} checked={picked.has(r.key)} onChange={() => setPicked((s) => (s.has(r.key) ? new Set([...s].filter((x) => x !== r.key)) : new Set([...s, r.key])))} />
                  ) : (
                    <span className="w-4 shrink-0" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <p className="font-semibold">{[r.classLabel, r.kind === 'DAILY' ? 'Roll call' : r.subjectName, r.periodName].filter(Boolean).join(' · ')}</p>
                    <p className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
                      <Badge tone={STATE_TONE[r.state]}>{EXPECTED_STATE_LABELS[r.state]}</Badge>
                      <span>{r.teachers.map((t) => t.fullName).join(', ') || 'No teacher'}</span>
                      <span>· Due {r.dueBy}</span>
                      {r.submittedAt && <span>· Submitted {clockTime(r.submittedAt)}</span>}
                      {r.counts && <span>· {(['ABSENT', 'LATE'] as const).map((s) => `${ATTENDANCE_STATUS_LABELS[s]} ${r.counts![s]}`).join(', ')}</span>}
                      {r.remindedAt && <span>· Reminded {clockTime(r.remindedAt)}</span>}
                      {r.exemptReason && <span>· {r.exemptReason}</span>}
                    </p>
                  </div>
                </div>
                {r.state !== 'EXEMPT' && (
                  <Button size="sm" variant="outline" className="w-full sm:w-auto" loading={opening === r.key} loadingText="Opening…" onClick={() => void open(r.key, r.target, r.registerId)}>
                    Open Register
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
