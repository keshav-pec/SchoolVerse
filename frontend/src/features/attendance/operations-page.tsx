import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { BellRing, CalendarCheck2, ClipboardList, ListChecks } from 'lucide-react';
import {
  ATTENDANCE_ATTENTION_GROUPS,
  ATTENDANCE_ATTENTION_LABELS,
  ATTENDANCE_STATUS_LABELS,
  EXPECTED_STATE_LABELS,
  EXPECTED_STATES,
  type AttendanceAttentionRowDTO,
  type AttendanceBulkResultDTO,
  type AttendanceStatus,
  type ExpectedRegisterDTO,
  type ExpectedState,
  type RegisterTargetDTO,
} from '@shared';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { ComboboxField, TextareaField, TextField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useEmployees } from '../people/api';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { acceptDispute, applyLeaveSuggestion, clockTime, createDelegation, declineDispute, keepLeaveMark, markNotHeld, sendReminders, todayIso, useAttendanceMutation, useAttention, useExpected } from './api';
import { STATUS_OPTIONS } from './bits';
import { CorrectionReview } from './corrections';
import { ACTION_LABELS, OPS_COPY } from './help-copy';
import { useOpenRegister } from './today-page';

/** `/attendance/operations`: what is missing, wrong or waiting, and every register of the day. Place and filters live in the URL. */
export function AttendanceOperationsPage() {
  return (
    <StudentContextProvider>
      <OperationsScreen />
    </StudentContextProvider>
  );
}

const ageText = (days: number) => (days <= 0 ? 'Today' : days === 1 ? '1 day ago' : `${days} days ago`);

function OperationsScreen() {
  const ctx = useStudentContext();
  const { params, setParam } = useListParams();
  const tab = params.get('tab') === 'registers' ? 'registers' : 'attention';
  const date = params.get('date') || todayIso();
  const scope = { locationId: ctx.locationId, academicSessionId: ctx.sessionId, date };
  const q = useAttention(scope);
  const pulse = q.data?.pulse;

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Attendance" title="Operations" description={formatDateOnly(date)} />
      <TabIntro title="What needs you">
        <p>{OPS_COPY.intro}</p>
      </TabIntro>
      <ContextBar
        extra={
          <Input aria-label="Day" type="date" className="h-8 w-40" value={date} max={todayIso()} onChange={(e) => e.target.value && setParam({ date: e.target.value === todayIso() ? null : e.target.value, row: null })} />
        }
      />

      {pulse && (
        <dl className="grid grid-cols-3 gap-2 sm:grid-cols-7" aria-label="Today in numbers">
          {[
            ['Expected', pulse.expected],
            ['Submitted', pulse.submitted],
            ['Not due yet', pulse.pending],
            ['Not submitted', pulse.missing],
            ['Corrections', pulse.corrections],
            ['Leave', pulse.leave],
            ['Messages', pulse.alerts],
          ].map(([label, n]) => (
            <div key={label} className="rounded-xl border border-line bg-white px-3 py-2">
              <dt className="text-[12px] text-muted">{label}</dt>
              <dd className={cn('text-xl font-extrabold tabular-nums', label === 'Not submitted' && Number(n) > 0 && 'text-danger')}>{n}</dd>
            </div>
          ))}
        </dl>
      )}

      <div role="tablist" aria-label="Operations views" className="flex w-fit rounded-control border border-line bg-white p-0.5">
        {(
          [
            ['attention', 'Needs Attention', ListChecks],
            ['registers', 'All Registers', ClipboardList],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setParam({ tab: key === 'attention' ? null : key, row: null, group: null, state: null })}
            className={cn('inline-flex min-h-10 items-center gap-1.5 rounded-lg px-4 text-sm font-semibold', tab === key ? 'bg-brand text-white' : 'text-muted hover:text-ink')}
          >
            <Icon className="size-4" aria-hidden="true" /> {label}
          </button>
        ))}
      </div>

      {tab === 'attention' ? (
        q.isLoading || ctx.loading ? (
          <Skeleton className="h-60 rounded-card" />
        ) : q.isError || !q.data ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <AttentionList data={q.data.groups.flatMap((g) => g.rows)} />
        )
      ) : (
        <AllRegisters scope={scope} />
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── filters shared by both tabs

function FilterBar({ classes, teachers, status }: { classes: string[]; teachers: string[]; status: { param: string; label: string; options: { value: string; label: string }[] } }) {
  const { params, setParam } = useListParams();
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
      <Combobox aria-label={status.label} className="h-9 w-48" value={params.get(status.param) ?? ''} onChange={(v) => setParam({ [status.param]: v, row: null })} options={status.options} searchPlaceholder="Search…" />
      <Combobox aria-label="Class" className="h-9 w-40" value={params.get('cls') ?? ''} onChange={(v) => setParam({ cls: v, row: null })} options={[{ value: '', label: 'All classes' }, ...classes.map((c) => ({ value: c, label: c }))]} searchPlaceholder="Search classes…" />
      <Combobox aria-label="Teacher" className="h-9 w-48" value={params.get('teacher') ?? ''} onChange={(v) => setParam({ teacher: v, row: null })} options={[{ value: '', label: 'All teachers' }, ...teachers.map((t) => ({ value: t, label: t }))]} searchPlaceholder="Search teachers…" />
    </div>
  );
}

const uniq = (list: (string | null | undefined)[]) => [...new Set(list.filter((x): x is string => !!x))].sort();

function BulkResult({ result, onClose }: { result: AttendanceBulkResultDTO; onClose: () => void }) {
  const skipped = result.items.filter((i) => !i.ok);
  return (
    <Alert tone={result.skipped ? 'warning' : 'success'} title={result.message}>
      {skipped.length > 0 && (
        <ul className="list-disc pl-4" aria-label="Skipped">
          {skipped.map((i) => (
            <li key={i.key}>{i.reason}</li>
          ))}
        </ul>
      )}
      <button type="button" className="mt-1 text-[13px] font-semibold text-brand hover:underline" onClick={onClose}>
        Close
      </button>
    </Alert>
  );
}

// ───────────────────────────────────────────────────────────── Needs Attention

function AttentionList({ data }: { data: AttendanceAttentionRowDTO[] }) {
  const { can } = useAuth();
  const { params, setParam } = useListParams();
  const group = params.get('group') ?? '';
  const cls = params.get('cls') ?? '';
  const teacher = params.get('teacher') ?? '';
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<AttendanceBulkResultDTO | null>(null);
  const remind = useAttendanceMutation((targets: RegisterTargetDTO[]) => sendReminders(targets), { success: (r) => r.message });

  const rows = data.filter((r) => (!group || r.group === group) && (!cls || r.classLabel === cls) && (!teacher || (r.who ?? '').includes(teacher)));
  const remindable = rows.filter((r) => r.actions.includes('SEND_REMINDER') && r.target);
  const selected = remindable.filter((r) => picked.has(r.id));
  const open = data.find((r) => r.id === params.get('row')) ?? null;
  const toggle = (id: string) => setPicked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));

  const sendSelected = () =>
    remind.mutate(
      selected.map((r) => r.target!),
      {
        onSuccess: (r) => {
          setResult(r);
          setPicked(new Set());
        },
      },
    );

  return (
    <div className="space-y-3">
      <FilterBar
        classes={uniq(data.map((r) => r.classLabel))}
        teachers={uniq(data.flatMap((r) => (r.who ?? '').split(', ')))}
        status={{ param: 'group', label: 'Problem', options: [{ value: '', label: 'All problems' }, ...ATTENDANCE_ATTENTION_GROUPS.map((g) => ({ value: g, label: ATTENDANCE_ATTENTION_LABELS[g].title }))] }}
      />
      {can('attendance:mark_any') && remindable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white px-3 py-2">
          <Button size="sm" variant="outline" onClick={() => setPicked(new Set(remindable.map((r) => r.id)))}>
            Select All Not Submitted
          </Button>
          {selected.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
              Clear
            </Button>
          )}
          <Button size="sm" className="ml-auto" disabled={selected.length === 0} loading={remind.isPending} loadingText="Sending…" onClick={sendSelected}>
            <BellRing aria-hidden="true" /> Send Reminders{selected.length ? ` (${selected.length})` : ''}
          </Button>
          {selected.length === 0 && <p className="w-full text-right text-[13px] text-muted">Tick the classes to remind their teachers.</p>}
        </div>
      )}
      {result && <BulkResult result={result} onClose={() => setResult(null)} />}

      {rows.length === 0 ? (
        <EmptyState illustration={<CalendarCheck2 className="size-12 text-brand" aria-hidden="true" />} title={data.length === 0 ? 'All clear' : 'Nothing matches these filters'} description={data.length === 0 ? OPS_COPY.allClear : 'Try another problem, class or teacher.'} />
      ) : (
        ATTENDANCE_ATTENTION_GROUPS.map((g) => {
          const list = rows.filter((r) => r.group === g);
          if (list.length === 0) return null;
          return (
            <section key={g} aria-label={ATTENDANCE_ATTENTION_LABELS[g].title}>
              <HelpHeading title={`${ATTENDANCE_ATTENTION_LABELS[g].title} (${list.length})`} help={ATTENDANCE_ATTENTION_LABELS[g].help} helpLabel={`About ${ATTENDANCE_ATTENTION_LABELS[g].title.toLowerCase()}`} className="mb-2 text-base font-bold" />
              <Card className="p-0 sm:p-0">
                <ul className="divide-y divide-line">
                  {list.map((r) => (
                    <li key={r.id} className={cn('flex items-start gap-3 px-3 py-2.5 sm:px-4 cursor-pointer transition-colors hover:bg-canvas', open?.id === r.id && 'bg-brand-soft/40')}>
                      {can('attendance:mark_any') && r.actions.includes('SEND_REMINDER') && r.target ? (
                        <input type="checkbox" className="mt-1 size-4 accent-[var(--color-brand)]" aria-label={`Select ${r.cause}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
                      ) : (
                        <span className="w-4 shrink-0" aria-hidden="true" />
                      )}
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setParam({ row: r.id }, true)} aria-label={`Open: ${r.cause}`}>
                        <p className="font-semibold text-ink">{r.cause}</p>
                        <p className="text-[13px] text-muted">
                          {[r.classLabel, formatDateOnly(r.date), r.who, ageText(r.ageDays)].filter(Boolean).join(' · ')}
                        </p>
                        <p className="text-[13px] text-ink/80">{r.impact}</p>
                      </button>
                      <Badge tone={r.severity === 'ACTION' ? 'sun' : 'neutral'} className="hidden sm:inline-flex">
                        {r.severity === 'ACTION' ? 'Needs you' : 'For a look'}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          );
        })
      )}

      <Drawer open={!!open} onOpenChange={(o) => !o && setParam({ row: null }, true)}>
        {open && (
          <DrawerContent title={open.cause} description={[open.classLabel, formatDateOnly(open.date)].filter(Boolean).join(' · ')}>
            <DrawerBody>
              <RowPanel row={open} onDone={() => setParam({ row: null }, true)} />
            </DrawerBody>
          </DrawerContent>
        )}
      </Drawer>
    </div>
  );
}

/** The side panel: what is wrong, why it matters, and the one-click fix. */
function RowPanel({ row, onDone }: { row: AttendanceAttentionRowDTO; onDone: () => void }) {
  const { can } = useAuth();
  const { open: openRegister, opening } = useOpenRegister();
  const [form, setForm] = useState<'delegate' | 'not-held' | null>(null);
  const [lastResult, setLastResult] = useState<AttendanceBulkResultDTO | null>(null);
  const remind = useAttendanceMutation((t: RegisterTargetDTO) => sendReminders([t]), { success: (r) => r.message });
  const apply = useAttendanceMutation(() => applyLeaveSuggestion(row.leaveRequestId!, row.date), { success: 'Changed to Excused. The old mark is kept in the history.' });
  const keep = useAttendanceMutation(() => keepLeaveMark(row.leaveRequestId!, row.date), { success: 'The mark stays as it is.' });

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl bg-canvas p-3 text-sm">
        {row.studentName && (
          <>
            <dt className="text-muted">Student</dt>
            <dd className="font-semibold">{row.studentName}</dd>
          </>
        )}
        {row.who && (
          <>
            <dt className="text-muted">Who</dt>
            <dd>{row.who}</dd>
          </>
        )}
        <dt className="text-muted">When</dt>
        <dd>
          {formatDateOnly(row.date)} · {ageText(row.ageDays)}
        </dd>
        <dt className="text-muted">Why it matters</dt>
        <dd>{row.impact}</dd>
      </dl>
      <p className="text-[13px] text-muted">{ATTENDANCE_ATTENTION_LABELS[row.group].help}</p>

      {row.correctionId && <CorrectionReview correctionId={row.correctionId} onDone={onDone} />}
      {row.disputeId && <DisputeReview row={row} onDone={onDone} />}

      {lastResult && <BulkResult result={lastResult} onClose={() => setLastResult(null)} />}

      <div className="flex flex-wrap gap-2">
        {row.actions.map((a, i) => {
          const variant = i === 0 ? 'default' : 'outline';
          if (a === 'SEND_REMINDER' && row.target && can('attendance:mark_any'))
            return (
              <Button key={a} variant={variant} loading={remind.isPending} loadingText="Sending…" onClick={() => remind.mutate(row.target!, { onSuccess: setLastResult })}>
                <BellRing aria-hidden="true" /> {ACTION_LABELS[a]}
              </Button>
            );
          if (a === 'OPEN_REGISTER' && (row.registerId || row.target))
            return (
              <Button key={a} variant={variant} loading={opening === row.id} loadingText="Opening…" onClick={() => void openRegister(row.id, row.target ?? { kind: 'DAILY', date: row.date }, row.registerId)}>
                {ACTION_LABELS[a]}
              </Button>
            );
          if ((a === 'LET_SOMEONE_ELSE_MARK' || a === 'MARK_NOT_HELD') && row.target && can('attendance:mark_any'))
            return (
              <Button key={a} variant={variant} onClick={() => setForm(a === 'LET_SOMEONE_ELSE_MARK' ? 'delegate' : 'not-held')}>
                {ACTION_LABELS[a]}
              </Button>
            );
          if (a === 'REVIEW_LEAVE' && row.leaveRequestId)
            return (
              <Button key={a} variant={variant} asChild>
                <Link to={`/attendance/leave?request=${row.leaveRequestId}`}>{ACTION_LABELS[a]}</Link>
              </Button>
            );
          if (a === 'APPLY_SUGGESTION' && row.leaveRequestId && can('attendance:correction:approve'))
            return (
              <span key={a} className="contents">
                <Button variant={variant} loading={apply.isPending} loadingText="Changing…" onClick={() => apply.mutate(undefined, { onSuccess: onDone })}>
                  {ACTION_LABELS[a]}
                </Button>
                <Button variant="outline" loading={keep.isPending} loadingText="Saving…" onClick={() => keep.mutate(undefined, { onSuccess: onDone })}>
                  Keep Mark
                </Button>
              </span>
            );
          return null;
        })}
      </div>

      {form === 'delegate' && row.target && <DelegateForm target={row.target} onDone={onDone} onCancel={() => setForm(null)} />}
      {form === 'not-held' && row.target && <NotHeldForm target={row.target} onDone={onDone} onCancel={() => setForm(null)} />}
    </div>
  );
}

function DelegateForm({ target, onDone, onCancel }: { target: RegisterTargetDTO; onDone: () => void; onCancel: () => void }) {
  const ctx = useStudentContext();
  const staff = useEmployees({ category: 'FACULTY', locationId: ctx.locationId, pageSize: 100 });
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<Record<string, string>>({});
  const save = useAttendanceMutation(() => createDelegation(target, to, reason.trim()), { success: 'Done. That teacher can now mark this class for this day.' });
  return (
    <Card className="space-y-3 p-4 sm:p-4" aria-label="Let someone else mark">
      <p className="text-[13px] text-muted">{OPS_COPY.delegateHelp}</p>
      <ComboboxField
        label="Teacher"
        required
        value={to}
        onChange={setTo}
        options={(staff.data?.items ?? []).filter((e) => e.status === 'ACTIVE').map((e) => ({ value: e.employeeId, label: e.displayName, hint: e.employeeCode }))}
        placeholder={staff.isLoading ? 'Loading…' : 'Choose…'}
        searchPlaceholder="Search teachers…"
        error={error.to}
      />
      <TextField label="Reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} hint="For example “Class teacher on leave”." error={error.reason} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          loading={save.isPending}
          loadingText="Saving…"
          onClick={() => {
            const e: Record<string, string> = {};
            if (!to) e.to = 'Choose a teacher.';
            if (!reason.trim()) e.reason = 'Give a short reason.';
            setError(e);
            if (!Object.keys(e).length) save.mutate(undefined, { onSuccess: onDone });
          }}
        >
          Let Them Mark
        </Button>
      </div>
    </Card>
  );
}

function NotHeldForm({ target, onDone, onCancel }: { target: RegisterTargetDTO; onDone: () => void; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useAttendanceMutation(() => markNotHeld(target, reason.trim()), { success: 'Marked as not held. Nobody in it is counted absent.' });
  return (
    <Card className="space-y-3 p-4 sm:p-4" aria-label="Mark as not held">
      <p className="text-[13px] text-muted">{OPS_COPY.notHeldHelp}</p>
      <TextField label="Reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} hint="For example “Class went on the science trip”." error={error ?? undefined} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button loading={save.isPending} loadingText="Saving…" onClick={() => (reason.trim() ? save.mutate(undefined, { onSuccess: onDone }) : setError('Give a short reason.'))}>
          Mark As Not Held
        </Button>
      </div>
    </Card>
  );
}

/** A parent's "Report An Error": accept with the right mark (it becomes a correction for someone else to approve), or decline. */
function DisputeReview({ row, onDone }: { row: AttendanceAttentionRowDTO; onDone: () => void }) {
  const { can } = useAuth();
  const [toStatus, setToStatus] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const accept = useAttendanceMutation(() => acceptDispute(row.disputeId!, { toStatus: toStatus as AttendanceStatus, ...(message.trim() ? { note: message.trim() } : {}) }), { success: 'Accepted. A correction is waiting for approval.' });
  const decline = useAttendanceMutation(() => declineDispute(row.disputeId!, message.trim()), { success: 'Declined. The parent will see your message.' });
  if (!can('attendance:correction:approve')) return null;
  return (
    <div className="space-y-3 border-t border-line pt-3" aria-label="Parent’s request">
      <ComboboxField label="Right mark" hint="Only needed to accept." value={toStatus} onChange={setToStatus} options={STATUS_OPTIONS} placeholder="Choose…" searchPlaceholder="Search marks…" error={errors.toStatus} />
      <TextareaField label="Message to the parent" hint="Needed to decline." rows={2} maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)} error={errors.message} />
      <div className="flex justify-end gap-2">
        <Button variant="outline" loading={decline.isPending} loadingText="Saving…" onClick={() => (message.trim() ? decline.mutate(undefined, { onSuccess: onDone }) : setErrors({ message: 'Write a short message.' }))}>
          Decline
        </Button>
        <Button loading={accept.isPending} loadingText="Saving…" onClick={() => (toStatus ? accept.mutate(undefined, { onSuccess: onDone }) : setErrors({ toStatus: 'Choose the right mark.' }))}>
          Accept
        </Button>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── All Registers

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
      <p className="text-sm text-muted">{OPS_COPY.registersIntro}</p>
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
