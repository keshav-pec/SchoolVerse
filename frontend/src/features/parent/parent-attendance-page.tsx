import { useEffect, useState } from 'react';
import { Navigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Flag } from 'lucide-react';
import { toast } from 'sonner';
import { ATTENDANCE_REASON_LABELS, DAY_STATUSES, LEAVE_PART_LABELS, LEAVE_PARTS, type AttendanceReason, type CalendarDayDTO, type DayStatus, type LeavePart, type ParentDayDTO } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextareaField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/sv/page-header';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { addDays, AT, clockTime, createDispute, createLeave, todayIso, useAttendanceMutation, useLeaveDays, useParentAttendance, useParentDisputes, useParentLeave, weekdayOf, withdrawLeave } from '../attendance/api';
import { CATEGORY_OPTIONS, DayChip, MonthCalendar, StatsBlock } from '../attendance/bits';
import { DAY_STATE, LEAVE_STATE, PARENT_COPY } from '../attendance/help-copy';
import { rangeText } from '../attendance/leave-page';
import { ChildSwitcher, useChildSelection } from './parent-layout';

/** `/parent/attendance`: today, the month, the numbers, leave requests and "Report An Error". One child at a time. */
export function ParentAttendancePage() {
  const { query, children: kids, selectedId, select } = useChildSelection();
  if (query.isLoading) return <Skeleton className="h-40 rounded-card" role="status" aria-label="Loading" />;
  if (query.isSuccess && kids.length === 0) return <Navigate to="/parent" replace />;
  return (
    <div className="space-y-4">
      <PageHeader title="Attendance" />
      <ChildSwitcher kids={kids} selectedId={selectedId} onSelect={select} />
      {/* Keyed by child, so nothing from one child (a month, a form) is shown for another. */}
      {selectedId && <ChildAttendance key={selectedId} studentId={selectedId} />}
    </div>
  );
}

function TodayCard({ today }: { today: ParentDayDTO }) {
  const recorded = today.state === 'RECORDED' && today.status;
  return (
    <Card className="p-4 sm:p-5" aria-label="Today">
      <p className="text-[11px] font-bold tracking-[0.14em] text-brand uppercase">Today</p>
      {recorded ? (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-lg font-extrabold" data-testid="parent-today">
          <DayChip state={today.status as DayStatus} className="px-3 py-1.5 text-sm" />
          {today.updatedAt && <span className="text-sm font-normal text-muted">updated {clockTime(today.updatedAt)}</span>}
        </p>
      ) : today.state === 'NOT_SUBMITTED' ? (
        <div className="mt-1" data-testid="parent-today">
          <p className="text-lg font-extrabold">{PARENT_COPY.waiting}</p>
          <p className="text-sm text-muted">{PARENT_COPY.waitingHelp}</p>
        </div>
      ) : (
        <p className="mt-1 text-lg font-extrabold" data-testid="parent-today">
          {today.state === 'NO_SCHOOL' ? 'No school today' : 'Not in a class today'}
        </p>
      )}
    </Card>
  );
}

function ChildAttendance({ studentId }: { studentId: string }) {
  const thisMonth = todayIso().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const q = useParentAttendance(studentId, month === thisMonth ? undefined : month);
  const leave = useParentLeave(studentId);
  const disputes = useParentDisputes(studentId);
  const withdraw = useAttendanceMutation((id: string) => withdrawLeave(studentId, id), { success: 'Leave request withdrawn.' });
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [disputeDay, setDisputeDay] = useState<string | null | undefined>(undefined);

  if (q.isLoading && !q.data) return <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading attendance" />;
  if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403)) return <Alert tone="info" title="Attendance is not shown for this child">Ask the school office if you think you should see it.</Alert>;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;

  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold text-muted">
        {s.studentName} · {s.classLabel ?? 'No class yet'}
      </p>
      <TabIntro title="How this works">
        <p>{PARENT_COPY.intro}</p>
      </TabIntro>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <TodayCard today={s.today} />
          <Card className="p-4 sm:p-5" aria-label="This year so far">
            <h2 className="mb-2 text-base font-bold">This year so far</h2>
            <StatsBlock stats={s.stats} naText={PARENT_COPY.na} />
            {s.pendingLeave > 0 && <p className="mt-2 text-[13px] text-muted">{s.pendingLeave === 1 ? '1 leave request is' : `${s.pendingLeave} leave requests are`} waiting for the school.</p>}
          </Card>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setLeaveOpen(true)}>
              <CalendarPlus aria-hidden="true" /> Request Leave
            </Button>
            <Button variant="outline" onClick={() => setDisputeDay(null)}>
              <Flag aria-hidden="true" /> Report An Error
            </Button>
          </div>
        </div>
        <Card className="p-4 sm:p-5">
          <MonthCalendar month={s.month} days={s.calendar} onMonth={setMonth} canGoNext={s.month < thisMonth} onPick={(d: CalendarDayDTO) => DAY_STATUSES.includes(d.state as DayStatus) && setDisputeDay(d.date)} />
          <p className="mt-2 text-[12px] text-muted">Tap a marked day to report an error.</p>
        </Card>
      </div>

      <section aria-label="My leave requests" className="space-y-2">
        <h2 className="text-base font-bold">My leave requests</h2>
        {(leave.data ?? []).length === 0 ? (
          <p className="text-sm text-muted">No leave requests yet.</p>
        ) : (
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-line">
              {leave.data!.map((r) => (
                <li key={r.leaveRequestId} className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold">{rangeText(r)}</p>
                    <p className="text-[13px] text-muted">
                      {ATTENDANCE_REASON_LABELS[r.category]} · {r.requestedDates.length} school day{r.requestedDates.length === 1 ? '' : 's'}
                      {r.status === 'PARTLY_APPROVED' && ` · approved: ${r.approvedDates.map((d) => `${weekdayOf(d)} ${Number(d.slice(8))}`).join(', ')}`}
                    </p>
                    {r.reviewMessage && <p className="text-[13px]">School: “{r.reviewMessage}”</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={LEAVE_STATE[r.status].tone}>{LEAVE_STATE[r.status].label}</Badge>
                    {r.canWithdraw && (
                      <Button size="sm" variant="outline" loading={withdraw.isPending && withdraw.variables === r.leaveRequestId} loadingText="Withdrawing…" onClick={() => withdraw.mutate(r.leaveRequestId)}>
                        Withdraw
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      {(disputes.data ?? []).length > 0 && (
        <section aria-label="Days I asked about" className="space-y-2">
          <h2 className="text-base font-bold">Days I asked about</h2>
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-line">
              {disputes.data!.map((d) => (
                <li key={d.disputeId} className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-semibold">
                      {weekdayOf(d.date)} {formatDateOnly(d.date)}
                      {d.mark && <span className="font-normal text-muted"> · marked {DAY_STATE[d.mark].label}</span>}
                    </p>
                    <p className="text-[13px] text-muted">“{d.message}”</p>
                    {d.response && <p className="text-[13px]">School: “{d.response}”</p>}
                  </div>
                  <Badge tone={d.status === 'OPEN' ? 'sun' : d.status === 'ACCEPTED' ? 'success' : 'neutral'}>{d.status === 'OPEN' ? 'School is checking' : d.status === 'ACCEPTED' ? 'School agreed' : 'Mark kept'}</Badge>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}

      <LeaveDialog studentId={studentId} name={s.studentName} open={leaveOpen} onClose={() => setLeaveOpen(false)} />
      <DisputeDialog studentId={studentId} day={disputeDay} onClose={() => setDisputeDay(undefined)} />
    </div>
  );
}

function LeaveDialog({ studentId, name, open, onClose }: { studentId: string; name: string; open: boolean; onClose: () => void }) {
  const tomorrow = addDays(todayIso(), 1);
  const [from, setFrom] = useState(tomorrow);
  const [to, setTo] = useState(tomorrow);
  const [part, setPart] = useState<LeavePart>('FULL');
  const [category, setCategory] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const days = useLeaveDays(open ? studentId : undefined, from, to);
  const oneDay = from === to;
  useEffect(() => {
    if (!oneDay) setPart('FULL');
  }, [oneDay]);
  useEffect(() => {
    if (!open) return;
    setFrom(tomorrow);
    setTo(tomorrow);
    setPart('FULL');
    setCategory('');
    setNote('');
    setErrors({});
  }, [open, tomorrow]);

  const send = async () => {
    const e: Record<string, string> = {};
    if (!from) e.fromDate = 'Choose the first day.';
    if (!to) e.toDate = 'Choose the last day.';
    else if (to < from) e.toDate = 'The last day is before the first day.';
    if (!category) e.category = 'Choose why.';
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      await createLeave(studentId, { fromDate: from, toDate: to, dayPart: part, category: category as AttendanceReason, ...(note.trim() ? { note: note.trim() } : {}) });
      void qc.invalidateQueries({ queryKey: AT });
      toast.success('Leave requested. The school will let you know.');
      onClose();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors);
      else toast.error(messageFor(err));
    } finally {
      setBusy(false);
    }
  };
  const covered = days.data?.schoolDays.length ?? null;

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title={`Request leave for ${name}`}
      description={PARENT_COPY.leaveHelp}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void send()} loading={busy} loadingText="Sending…" disabled={covered === 0}>
            Send Request
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <TextField label="First day" required type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} error={errors.fromDate} />
          <TextField label="Last day" required type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} error={errors.toDate} />
        </div>
        <p className="rounded-xl bg-canvas px-3 py-2 text-sm" aria-live="polite" data-testid="leave-covers">
          {days.isFetching && covered === null ? 'Counting school days…' : days.isError ? messageFor(days.error) : covered === null ? 'Choose the days.' : covered === 0 ? 'No school days in these dates. Choose other days.' : `Covers ${covered} school day${covered === 1 ? '' : 's'}.`}
          {(days.data?.skipped ?? []).length > 0 && (
            <span className="block text-[13px] text-muted">
              Left out: {days.data!.skipped.map((s) => `${weekdayOf(s.date)} ${Number(s.date.slice(8))} (${s.reason})`).join(', ')}
            </span>
          )}
        </p>
        {oneDay && (
          <ComboboxField label="Full or half day" required value={part} onChange={(v) => setPart(v as LeavePart)} options={LEAVE_PARTS.map((p) => ({ value: p, label: LEAVE_PART_LABELS[p] }))} searchPlaceholder="Search…" error={errors.dayPart} />
        )}
        <ComboboxField label="Why" required value={category} onChange={setCategory} options={CATEGORY_OPTIONS} placeholder="Choose…" searchPlaceholder="Search reasons…" error={errors.category} />
        <TextareaField label="Note for the school" hint="Optional. Short, for example “Family wedding in Jaipur”." rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
      </div>
    </Modal>
  );
}

function DisputeDialog({ studentId, day, onClose }: { studentId: string; day: string | null | undefined; onClose: () => void }) {
  const [date, setDate] = useState(todayIso());
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const send = useAttendanceMutation(() => createDispute(studentId, { date, message: message.trim() }), { success: 'Sent. The school will check this day.', quiet: true });
  useEffect(() => {
    if (day === undefined) return;
    setDate(day ?? todayIso());
    setMessage('');
    setErrors({});
  }, [day]);
  const submit = () => {
    if (!message.trim()) return setErrors({ message: 'Tell the school what looks wrong.' });
    send.mutate(undefined, {
      onSuccess: onClose,
      onError: (err) => setErrors(err instanceof ApiError && Object.keys(err.fieldErrors).length ? err.fieldErrors : { message: messageFor(err) }),
    });
  };
  return (
    <Modal
      open={day !== undefined}
      onOpenChange={(o) => !o && onClose()}
      title="Report an error"
      description={PARENT_COPY.disputeHelp}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={send.isPending} loadingText="Sending…">
            Send To School
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <TextField label="Day" required type="date" min={addDays(todayIso(), -30)} max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} error={errors.date} />
        <TextareaField label="What looks wrong?" required rows={3} maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)} hint="For example “She was in school, I dropped her at 8:30”." error={errors.message} />
      </div>
    </Modal>
  );
}
