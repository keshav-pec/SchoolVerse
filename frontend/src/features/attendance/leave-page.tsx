import { useEffect, useState } from 'react';
import { CalendarCheck2 } from 'lucide-react';
import { ATTENDANCE_REASON_LABELS, ATTENDANCE_STATUS_LABELS, LEAVE_PART_LABELS, LEAVE_REQUEST_STATES, type LeaveRequestDTO, type LeaveRequestState } from '@shared';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter } from '@/components/ui/drawer';
import { TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { applyLeaveSuggestion, approveLeave, datesBetween, keepLeaveMark, rejectLeave, useAttendanceMutation, useLeaveList, weekdayOf } from './api';
import { LEAVE_COPY, LEAVE_STATE } from './help-copy';

/** `/attendance/leave`: the leave inbox. Simple requests approve in one click; the panel approves some days or rejects. */
export function AttendanceLeavePage() {
  return (
    <StudentContextProvider>
      <LeaveScreen />
    </StudentContextProvider>
  );
}

export const rangeText = (r: { fromDate: string; toDate: string }) => (r.fromDate === r.toDate ? `${weekdayOf(r.fromDate)} ${formatDateOnly(r.fromDate)}` : `${weekdayOf(r.fromDate)} ${formatDateOnly(r.fromDate)} – ${weekdayOf(r.toDate)} ${formatDateOnly(r.toDate)}`);
const daysText = (n: number) => `${n} school day${n === 1 ? '' : 's'}`;
const overlaps = (a: LeaveRequestDTO, b: LeaveRequestDTO) => a.fromDate <= b.toDate && b.fromDate <= a.toDate;

function LeaveScreen() {
  const ctx = useStudentContext();
  const { can } = useAuth();
  const { params, setParam } = useListParams();
  const status = (params.get('status') ?? '') as LeaveRequestState | '';
  const q = useLeaveList({ locationId: ctx.locationId, ...(status ? { status } : {}) });
  const all = q.data ?? [];
  const openReq = all.find((r) => r.leaveRequestId === params.get('request')) ?? null;
  const approveAll = useAttendanceMutation((id: string) => approveLeave(id, {}), { success: 'Leave approved.' });
  const suggestions = all.flatMap((r) => r.days.filter((d) => d.suggestion).map((d) => ({ req: r, date: d.date, mark: d.mark })));
  const pending = all.filter((r) => r.status === 'PENDING');

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Attendance" title="Leave Requests" />
      <TabIntro title="Leave from parents">
        <p>{LEAVE_COPY.intro}</p>
      </TabIntro>
      <ContextBar />

      {suggestions.length > 0 && can('attendance:correction:approve') && (
        <section aria-label="Suggested changes">
          <HelpHeading title={`Suggested changes (${suggestions.length})`} help={LEAVE_COPY.suggestionsHelp} helpLabel="About suggested changes" className="mb-2 text-base font-bold" />
          <Card className="p-0 sm:p-0">
            <ul className="divide-y divide-line">
              {suggestions.map((s) => (
                <SuggestionRow key={`${s.req.leaveRequestId}|${s.date}`} req={s.req} date={s.date} mark={s.mark ? ATTENDANCE_STATUS_LABELS[s.mark] : 'Absent'} />
              ))}
            </ul>
          </Card>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Combobox
          aria-label="Status"
          className="h-9 w-56"
          value={status}
          onChange={(v) => setParam({ status: v, request: null })}
          options={[{ value: '', label: 'All requests' }, ...LEAVE_REQUEST_STATES.map((s) => ({ value: s, label: LEAVE_STATE[s].label }))]}
          searchPlaceholder="Search statuses…"
        />
        {!status && pending.length > 0 && <p className="text-sm text-muted">{pending.length} waiting for you</p>}
      </div>

      {q.isLoading || ctx.loading ? (
        <Skeleton className="h-48 rounded-card" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : all.length === 0 ? (
        <EmptyState illustration={<CalendarCheck2 className="size-12 text-brand" aria-hidden="true" />} title={status ? 'No requests with this status' : 'No leave requests'} description="Parents ask for leave from their app. Requests show up here." />
      ) : (
        <Card className="p-0 sm:p-0">
          <ul className="divide-y divide-line" aria-label="Leave requests">
            {all.map((r) => {
              const simple = r.status === 'PENDING' && r.requestedDates.length > 0;
              return (
                <li key={r.leaveRequestId} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:px-4" aria-label={`${r.studentName}, ${rangeText(r)}`}>
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setParam({ request: r.leaveRequestId }, true)}>
                    <p className="font-semibold">
                      {r.studentName}
                      {r.classLabel && <span className="font-normal text-muted"> · {r.classLabel}</span>}
                    </p>
                    <p className="text-[13px] text-muted">
                      {rangeText(r)} · {daysText(r.requestedDates.length)} · {r.dayPart === 'FULL' ? ATTENDANCE_REASON_LABELS[r.category] : `${LEAVE_PART_LABELS[r.dayPart]}, ${ATTENDANCE_REASON_LABELS[r.category]}`}
                    </p>
                  </button>
                  <div className="flex items-center gap-2">
                    <Badge tone={LEAVE_STATE[r.status].tone}>{LEAVE_STATE[r.status].label}</Badge>
                    {simple && (
                      <Button size="sm" loading={approveAll.isPending && approveAll.variables === r.leaveRequestId} loadingText="Approving…" onClick={() => approveAll.mutate(r.leaveRequestId)}>
                        Approve
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => setParam({ request: r.leaveRequestId }, true)}>
                      {r.status === 'PENDING' ? 'Choose Days' : 'View'}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Drawer open={!!openReq} onOpenChange={(o) => !o && setParam({ request: null }, true)}>
        {openReq && <LeavePanel req={openReq} others={all.filter((o) => o.studentId === openReq.studentId && o.leaveRequestId !== openReq.leaveRequestId)} onDone={() => setParam({ request: null }, true)} />}
      </Drawer>
    </div>
  );
}

function SuggestionRow({ req, date, mark }: { req: LeaveRequestDTO; date: string; mark: string }) {
  const apply = useAttendanceMutation(() => applyLeaveSuggestion(req.leaveRequestId, date), { success: 'Changed to Excused. The old mark is kept in the history.' });
  const keep = useAttendanceMutation(() => keepLeaveMark(req.leaveRequestId, date), { success: 'The mark stays as it is.' });
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:px-4">
      <div className="min-w-0 flex-1">
        <p className="font-semibold">
          {req.studentName} · {weekdayOf(date)} {formatDateOnly(date)}
        </p>
        <p className="text-[13px] text-muted">Marked {mark}, but leave was approved for this day.</p>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" loading={keep.isPending} loadingText="Saving…" onClick={() => keep.mutate(undefined)}>
          Keep Mark
        </Button>
        <Button size="sm" loading={apply.isPending} loadingText="Changing…" onClick={() => apply.mutate(undefined)}>
          Apply
        </Button>
      </div>
    </li>
  );
}

/** Day-by-day tick boxes ("Approve Selected Days"), holidays shown, other requests for the same child, or Reject with a message. */
function LeavePanel({ req, others, onDone }: { req: LeaveRequestDTO; others: LeaveRequestDTO[]; onDone: () => void }) {
  const [ticked, setTicked] = useState<Set<string>>(new Set(req.requestedDates));
  const [rejecting, setRejecting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setTicked(new Set(req.requestedDates)), [req.leaveRequestId, req.requestedDates]);
  const approve = useAttendanceMutation(() => approveLeave(req.leaveRequestId, { ...(ticked.size < req.requestedDates.length ? { dates: [...ticked].sort() } : {}), ...(message.trim() ? { message: message.trim() } : {}) }), {
    success: (r) => (r.status === 'PARTLY_APPROVED' ? `Approved ${r.approvedDates.length} of ${r.requestedDates.length} days.` : 'Leave approved.'),
  });
  const reject = useAttendanceMutation(() => rejectLeave(req.leaveRequestId, message.trim()), { success: 'Leave not approved. The parent will see your message.' });
  const schoolDays = new Set(req.requestedDates);
  const dayInfo = new Map(req.days.map((d) => [d.date, d]));
  const pending = req.status === 'PENDING';
  const clashes = others.filter((o) => o.status !== 'WITHDRAWN' && o.status !== 'REJECTED' && overlaps(o, req));

  return (
    <DrawerContent title={`${req.studentName}: leave`} description={[req.classLabel, rangeText(req)].filter(Boolean).join(' · ')}>
      <DrawerBody className="space-y-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-canvas p-3 text-sm">
          <dt className="text-muted">Why</dt>
          <dd>
            {ATTENDANCE_REASON_LABELS[req.category]}
            {req.dayPart !== 'FULL' && ` · ${LEAVE_PART_LABELS[req.dayPart]}`}
          </dd>
          <dt className="text-muted">Note</dt>
          <dd>{req.note ?? '—'}</dd>
          <dt className="text-muted">Asked by</dt>
          <dd>
            {req.requestedBy} · {formatDateOnly(req.requestedAt.slice(0, 10))}
          </dd>
          <dt className="text-muted">Covers</dt>
          <dd data-testid="leave-covers">{daysText(req.requestedDates.length)}</dd>
          <dt className="text-muted">Status</dt>
          <dd>
            <Badge tone={LEAVE_STATE[req.status].tone}>{LEAVE_STATE[req.status].label}</Badge>
            {req.reviewMessage && <span className="ml-2 text-[13px] text-muted">“{req.reviewMessage}”</span>}
          </dd>
        </dl>

        {clashes.length > 0 && (
          <Alert tone="warning" title="Other leave for the same days">
            {clashes.map((c) => (
              <p key={c.leaveRequestId}>
                {rangeText(c)}: {LEAVE_STATE[c.status].label}
              </p>
            ))}
          </Alert>
        )}

        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-sm font-bold">Days{pending && <span className="ml-1 font-normal text-muted">— {LEAVE_COPY.partHelp}</span>}</legend>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {datesBetween(req.fromDate, req.toDate).map((date) => {
              const school = schoolDays.has(date);
              const info = dayInfo.get(date);
              const label = `${weekdayOf(date)} ${formatDateOnly(date)}`;
              return (
                <li key={date} className="flex items-center gap-3 px-3 py-2 text-sm">
                  {school && pending ? (
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--color-brand)]"
                      aria-label={label}
                      checked={ticked.has(date)}
                      onChange={() => setTicked((s) => (s.has(date) ? new Set([...s].filter((d) => d !== date)) : new Set([...s, date])))}
                    />
                  ) : (
                    <span className="w-4" aria-hidden="true" />
                  )}
                  <span className="flex-1 font-medium">{label}</span>
                  {!school && <Badge tone="neutral">No school</Badge>}
                  {school && !pending && info && <Badge tone={info.approved ? 'success' : 'danger'}>{info.approved ? 'Approved' : 'Not approved'}</Badge>}
                  {info?.mark && <span className="text-[13px] text-muted">Marked {ATTENDANCE_STATUS_LABELS[info.mark]}</span>}
                </li>
              );
            })}
          </ul>
        </fieldset>

        {pending && (
          <TextareaField
            label={rejecting ? 'Message to the parent' : 'Message to the parent (optional)'}
            required={rejecting}
            rows={2}
            maxLength={300}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            error={error ?? undefined}
          />
        )}
      </DrawerBody>
      {pending && (
        <DrawerFooter>
          <Button
            variant="outline"
            loading={reject.isPending}
            loadingText="Saving…"
            onClick={() => {
              if (!rejecting) return setRejecting(true);
              if (!message.trim()) return setError('Write a short message for the parent.');
              reject.mutate(undefined, { onSuccess: onDone });
            }}
          >
            Reject
          </Button>
          <Button disabled={ticked.size === 0} loading={approve.isPending} loadingText="Approving…" onClick={() => approve.mutate(undefined, { onSuccess: onDone })}>
            {ticked.size === req.requestedDates.length ? 'Approve All Days' : `Approve Selected Days (${ticked.size})`}
          </Button>
        </DrawerFooter>
      )}
      {pending && ticked.size === 0 && <p className="px-6 pb-3 text-right text-[13px] text-muted">Tick at least one day, or press Reject.</p>}
    </DrawerContent>
  );
}
