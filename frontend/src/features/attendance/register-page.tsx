import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Check, ChevronDown, Clock, Lock, NotebookPen, PencilLine, RefreshCw, Search, UserCheck, UserX, WifiOff } from 'lucide-react';
import {
  ATTENDANCE_REASON_LABELS,
  ATTENDANCE_REASONS,
  ATTENDANCE_STATUS_LABELS,
  ATTENDANCE_STATUSES,
  type AttendanceReason,
  type AttendanceStatus,
  type RegisterDTO,
  type RegisterMarkDTO,
  type RosterChangeDTO,
  type RosterStudentDTO,
} from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ComboboxField, TextareaField, TextField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AT, classLine, clockTime, newKey, saveRegisterDraft, submitRegister, useRegister } from './api';
import { RegisterCorrections, RequestCorrectionDialog } from './corrections';
import { BADGE_LABELS, COPY } from './help-copy';

type Mark = { status: AttendanceStatus; reason: AttendanceReason | null; note: string | null };
type Marks = Record<string, Mark>;

const PRESENT: Mark = { status: 'PRESENT', reason: null, note: null };

const STATUS_TONE: Record<AttendanceStatus, 'success' | 'danger' | 'warning' | 'lavender' | 'brand'> = { PRESENT: 'success', ABSENT: 'danger', LATE: 'warning', HALF_DAY: 'lavender', EXCUSED: 'brand' };

const marksFrom = (exceptions: RegisterMarkDTO[]): Marks => Object.fromEntries(exceptions.map((m) => [m.studentId, { status: m.status, reason: m.reason, note: m.note }]));

/** Only the exceptions are sent: everyone else on the roster is Present. */
const exceptionsOf = (marks: Marks, roster: RosterStudentDTO[]): RegisterMarkDTO[] =>
  roster.flatMap((r) => {
    const m = marks[r.studentId];
    return m && (m.status !== 'PRESENT' || m.note) ? [{ studentId: r.studentId, status: m.status, reason: m.status === 'PRESENT' ? null : m.reason, note: m.note }] : [];
  });

function countsOf(marks: Marks, roster: RosterStudentDTO[]) {
  const c: Record<AttendanceStatus, number> = { PRESENT: 0, ABSENT: 0, LATE: 0, HALF_DAY: 0, EXCUSED: 0 };
  for (const r of roster) c[marks[r.studentId]?.status ?? 'PRESENT'] += 1;
  return c;
}

const countLine = (c: Record<AttendanceStatus, number>) =>
  ATTENDANCE_STATUSES.filter((s) => s === 'PRESENT' || c[s] > 0)
    .map((s) => `${ATTENDANCE_STATUS_LABELS[s]} ${c[s]}`)
    .join(' · ');

const names = (list: { fullName: string }[]) => list.map((s) => s.fullName).join(', ');

// ───────────────────────────────────────────────────────────── pieces

function SummaryRail({ counts, total }: { counts: Record<AttendanceStatus, number>; total: number }) {
  return (
    <section aria-label="Summary" className="rounded-card border border-line bg-white p-3 shadow-card lg:sticky lg:top-4">
      <p className="mb-2 text-sm font-bold text-ink">{total} students</p>
      <dl className="grid grid-cols-5 gap-1.5 lg:grid-cols-1">
        {ATTENDANCE_STATUSES.map((s) => (
          <div key={s} className="flex flex-col items-center rounded-lg bg-canvas px-1.5 py-1.5 lg:flex-row lg:justify-between lg:px-3">
            <dt className="text-[12px] text-muted lg:text-sm">{ATTENDANCE_STATUS_LABELS[s]}</dt>
            <dd className="text-lg font-extrabold text-ink" data-testid={`count-${s}`}>
              {counts[s]}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function StatusButton({ status, active, onClick, name }: { status: 'PRESENT' | 'ABSENT' | 'LATE'; active: boolean; onClick: () => void; name: string }) {
  const Icon = status === 'PRESENT' ? UserCheck : status === 'ABSENT' ? UserX : Clock;
  const on = { PRESENT: 'border-success bg-success text-white', ABSENT: 'border-danger bg-danger text-white', LATE: 'border-warning bg-warning text-white' }[status];
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={`${ATTENDANCE_STATUS_LABELS[status]}: ${name}`}
      onClick={onClick}
      className={cn('inline-flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-control border px-1.5 text-sm font-semibold transition sm:min-w-[88px] sm:px-3', active ? on : 'border-control bg-white text-ink hover:bg-canvas')}
    >
      <Icon className="hidden size-4 sm:block" aria-hidden="true" />
      {ATTENDANCE_STATUS_LABELS[status]}
    </button>
  );
}

function RosterRow({ student, mark, editable, onChange, onDetails, onCorrect }: { student: RosterStudentDTO; mark: Mark; editable: boolean; onChange: (m: Mark) => void; onDetails: () => void; onCorrect?: () => void }) {
  const other = mark.status === 'HALF_DAY' || mark.status === 'EXCUSED';
  const set = (status: AttendanceStatus) => onChange({ status, reason: status === 'PRESENT' ? null : mark.reason, note: mark.note });
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4" aria-label={student.fullName}>
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 w-8 shrink-0 text-right text-sm font-semibold text-muted tabular-nums">{student.rollNumber ?? '–'}</span>
        <div className="min-w-0">
          <p className="font-semibold text-ink">{student.fullName}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {student.badges.map((b) => (
              <Badge key={b} tone={b === 'ON_LEAVE' ? 'lavender' : 'sun'} title={BADGE_LABELS[b].help}>
                {BADGE_LABELS[b].label}
              </Badge>
            ))}
            {!editable && <Badge tone={STATUS_TONE[mark.status]}>{ATTENDANCE_STATUS_LABELS[mark.status]}</Badge>}
            {mark.reason && <span className="text-[13px] text-muted">{ATTENDANCE_REASON_LABELS[mark.reason]}</span>}
            {mark.note && <span className="text-[13px] text-muted italic">“{mark.note}”</span>}
          </div>
        </div>
      </div>
      {editable && (
        <div className="grid w-full grid-cols-[1fr_1fr_1fr_auto] items-center gap-1.5 sm:flex sm:w-auto" role="group" aria-label={`Mark ${student.fullName}`}>
          <StatusButton status="PRESENT" name={student.fullName} active={mark.status === 'PRESENT'} onClick={() => set('PRESENT')} />
          <StatusButton status="ABSENT" name={student.fullName} active={mark.status === 'ABSENT'} onClick={() => set('ABSENT')} />
          <StatusButton status="LATE" name={student.fullName} active={mark.status === 'LATE'} onClick={() => set('LATE')} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`More for ${student.fullName}`}
                className={cn('inline-flex h-11 shrink-0 items-center gap-1 rounded-control border px-2 text-sm font-semibold sm:px-2.5', other ? 'border-brand bg-brand-soft text-brand' : 'border-control bg-white text-ink hover:bg-canvas')}
              >
                {other ? ATTENDANCE_STATUS_LABELS[mark.status] : 'More'}
                <ChevronDown className="size-4" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => set('HALF_DAY')}>Half-day</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => set('EXCUSED')}>Excused</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onDetails}>
                <NotebookPen aria-hidden="true" /> Add Reason or Note
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      {!editable && onCorrect && (
        <Button size="sm" variant="ghost" className="self-start sm:self-center" onClick={onCorrect} aria-label={`Request correction for ${student.fullName}`}>
          <PencilLine aria-hidden="true" /> Request Correction
        </Button>
      )}
    </li>
  );
}

/** Reason and note for one student. Medical reasons and notes are only shown to people allowed to see them. */
function DetailsDialog({ student, mark, onClose, onSave }: { student: RosterStudentDTO | null; mark: Mark; onClose: () => void; onSave: (m: Mark) => void }) {
  const [reason, setReason] = useState<string>(mark.reason ?? '');
  const [note, setNote] = useState(mark.note ?? '');
  useEffect(() => {
    setReason(mark.reason ?? '');
    setNote(mark.note ?? '');
  }, [student?.studentId, mark.reason, mark.note]);
  return (
    <Modal
      open={!!student}
      onOpenChange={(o) => !o && onClose()}
      title={`Reason for ${student?.fullName ?? ''}`}
      description={`Marked ${ATTENDANCE_STATUS_LABELS[mark.status]}. Both are optional.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onSave({ status: mark.status, reason: mark.status === 'PRESENT' ? null : ((reason || null) as AttendanceReason | null), note: note.trim() || null });
              onClose();
            }}
          >
            Save Reason
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {mark.status !== 'PRESENT' && (
          <ComboboxField
            label="Reason"
            hint="Optional."
            value={reason}
            onChange={setReason}
            options={[{ value: '', label: 'No reason' }, ...ATTENDANCE_REASONS.map((r) => ({ value: r, label: ATTENDANCE_REASON_LABELS[r] }))]}
            searchPlaceholder="Search reasons…"
          />
        )}
        <TextField label="Note" hint="Optional. Short, for example “Fever, mother called”." maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── page

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; at: string } | { kind: 'error'; message: string };
type SubmitProblem = { network: boolean; message: string } | null;

/** One screen per register: opening another register starts fresh. */
export function AttendanceRegisterPage() {
  const { registerId } = useParams();
  return <RegisterScreen key={registerId} registerId={registerId!} />;
}

function RegisterScreen({ registerId }: { registerId: string }) {
  const { can, session } = useAuth();
  const q = useRegister(registerId);
  /** `undefined` = closed; `null` = open with a student to pick. */
  const [correcting, setCorrecting] = useState<string | null | undefined>(undefined);
  const qc = useQueryClient();
  const refetch = q.refetch;

  const [reg, setReg] = useState<RegisterDTO | null>(null);
  const [marks, setMarks] = useState<Marks>({});
  const [search, setSearch] = useState('');
  const [details, setDetails] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<SubmitProblem>(null);
  const [rosterChange, setRosterChange] = useState<RosterChangeDTO | null>(null);
  const [already, setAlready] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [needsReason, setNeedsReason] = useState(false);

  /** One key for this screen: a retry after a lost answer sends the same one, so the server never makes a second register. */
  const key = useRef(newKey());
  const revision = useRef(0);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<unknown> | null>(null);

  const load = useCallback((dto: RegisterDTO) => {
    setReg(dto);
    setMarks(marksFrom(dto.exceptions));
    revision.current = dto.revision;
    dirty.current = false;
    setSave(dto.draftSavedAt && dto.status === 'DRAFT' ? { kind: 'saved', at: dto.draftSavedAt } : { kind: 'idle' });
  }, []);

  // The server copy is taken in once. After that every reload is explicit (submit, Refresh Roster …), so a background
  // refetch never wipes what the teacher is marking.
  useEffect(() => {
    if (q.data && !reg) load(q.data);
  }, [q.data, reg, load]);

  const reload = useCallback(async () => {
    const fresh = await refetch();
    if (fresh.data) load(fresh.data);
    return fresh.data;
  }, [refetch, load]);

  const editable = !!reg && reg.status === 'DRAFT' && reg.canEdit && !already;
  const roster = useMemo(() => reg?.roster ?? [], [reg]);

  /** A problem from the server that means the screen is out of date. Returns true when it was handled. */
  const handleStale = useCallback(
    (err: unknown): boolean => {
      if (!(err instanceof ApiError)) return false;
      const details = err.details as Record<string, unknown> | undefined;
      if (err.code === 'ROSTER_CHANGED') {
        setRosterChange({ added: (details?.added as RosterChangeDTO['added']) ?? [], removed: (details?.removed as RosterChangeDTO['removed']) ?? [], rosterHash: String(details?.rosterHash ?? '') });
        return true;
      }
      if (err.code === 'ALREADY_SUBMITTED') {
        setAlready(err.message);
        if (details?.register) load(details.register as RegisterDTO);
        else void reload();
        return true;
      }
      if (err.code === 'REVISION_CONFLICT' && details?.register) {
        load(details.register as RegisterDTO);
        toast.info(messageFor(err));
        return true;
      }
      if (err.code === 'REGISTER_LOCKED' || err.code === 'CUT_OFF_PASSED') {
        toast.error(messageFor(err));
        void reload();
        return true;
      }
      return false;
    },
    [load, reload],
  );

  // ── autosave: the exceptions only, a moment after the last tap
  const saveDraft = useCallback(async () => {
    if (!reg || !dirty.current) return;
    dirty.current = false;
    setSave({ kind: 'saving' });
    const run = saveRegisterDraft(reg.registerId, revision.current, exceptionsOf(marks, roster))
      .then((dto) => {
        // Keep the roster the teacher is looking at: a new name is only taken in through Refresh Roster.
        revision.current = dto.revision;
        setReg((r) => (r ? { ...r, revision: dto.revision, draftSavedAt: dto.draftSavedAt } : r));
        setSave({ kind: 'saved', at: dto.draftSavedAt ?? new Date().toISOString() });
      })
      .catch((err: unknown) => {
        if (handleStale(err)) setSave({ kind: 'idle' });
        else {
          dirty.current = true;
          setSave({ kind: 'error', message: err instanceof ApiError && err.code === 'NETWORK_ERROR' ? 'Not saved yet: no connection. Your marks are still on this screen.' : messageFor(err) });
        }
      });
    inflight.current = run;
    await run;
    if (inflight.current === run) inflight.current = null;
  }, [reg, marks, roster, handleStale]);

  useEffect(() => {
    if (!dirty.current || !editable) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveDraft(), 800);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [marks, editable, saveDraft]);

  const change = (studentId: string, m: Mark) => {
    dirty.current = true;
    setMarks((all) => ({ ...all, [studentId]: m }));
  };

  const counts = useMemo(() => countsOf(marks, roster), [marks, roster]);

  // ── submit
  const submit = async () => {
    if (!reg) return;
    if (timer.current) clearTimeout(timer.current);
    if (inflight.current) await inflight.current;
    setSubmitting(true);
    setProblem(null);
    setReasonError(null);
    try {
      const result = await submitRegister(reg.registerId, { expectedRevision: revision.current, rosterHash: reg.rosterHash, marks: exceptionsOf(marks, roster), ...(reason.trim() ? { reason: reason.trim() } : {}) }, key.current);
      dirty.current = false;
      if (timer.current) clearTimeout(timer.current);
      setConfirming(false);
      load(result.register);
      qc.setQueryData([...AT, 'register', reg.registerId], result.register);
      void qc.invalidateQueries({ queryKey: [...AT, 'today'] });
      toast.success(`Attendance submitted for ${result.register.classLabel}.`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.fieldErrors.reason) {
        setNeedsReason(true);
        setReasonError(err.fieldErrors.reason);
      } else if (handleStale(err)) {
        setConfirming(false);
      } else {
        setProblem({ network: err instanceof ApiError && err.code === 'NETWORK_ERROR', message: messageFor(err) });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const refreshRoster = async () => {
    const keep = marks;
    const fresh = await reload();
    if (!fresh) return;
    // Keep what the teacher already marked for students who are still in the class.
    const onRoster = new Set(fresh.roster.map((r) => r.studentId));
    const kept = Object.fromEntries(Object.entries(keep).filter(([id]) => onRoster.has(id)));
    setMarks({ ...marksFrom(fresh.exceptions), ...kept });
    dirty.current = Object.keys(kept).length > 0;
    setRosterChange(null);
  };

  if (q.isLoading || (!reg && !q.isError)) return <Skeleton className="h-96 rounded-card" />;
  if (q.isError || !reg) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;

  const visible = roster.filter((r) => {
    const s = search.trim().toLowerCase();
    return !s || r.fullName.toLowerCase().includes(s) || (r.rollNumber ?? '').toLowerCase() === s;
  });
  const shownCounts = reg.status === 'DRAFT' ? counts : { PRESENT: reg.counts.PRESENT, ABSENT: reg.counts.ABSENT, LATE: reg.counts.LATE, HALF_DAY: reg.counts.HALF_DAY, EXCUSED: reg.counts.EXCUSED };
  const teachers = reg.scheduledTeachers.map((t) => t.fullName).join(', ');
  const detailsStudent = roster.find((r) => r.studentId === details) ?? null;
  const canCorrect = reg.status !== 'DRAFT' && !already && can('attendance:correction:request');

  return (
    <div className="space-y-4 pb-24 lg:pb-4">
      <Link to={session?.user.role === 'FACULTY' ? '/attendance/today' : `/attendance/log?date=${reg.date}`} className="inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">
        <ArrowLeft className="size-4" aria-hidden="true" /> {session?.user.role === 'FACULTY' ? 'Back To Today' : 'Back To Attendance Log'}
      </Link>

      <header className="space-y-1">
        <p className="text-[11px] font-bold tracking-[0.14em] text-brand uppercase">Attendance register</p>
        <h1 className="text-[22px] leading-tight font-extrabold text-ink">{classLine(reg)}</h1>
        <p className="flex flex-wrap gap-x-3 text-sm text-muted">
          <span>{formatDateOnly(reg.date)}</span>
          {reg.start && reg.end && (
            <span>
              {reg.start}–{reg.end}
            </span>
          )}
          {teachers && <span>Teacher: {teachers}</span>}
        </p>
      </header>

      {/* What the server says about this register. */}
      {reg.status !== 'DRAFT' && (
        <Alert tone={already ? 'warning' : 'success'} title={already ?? `Submitted ${clockTime(reg.submittedAt)} · ${reg.counts.total} of ${reg.counts.total} marked`}>
          <p>
            {already ? `Submitted ${clockTime(reg.submittedAt)} · ${reg.counts.total} of ${reg.counts.total} marked. ` : ''}
            {reg.submittedBy && `Marked by ${reg.submittedBy.fullName}`}
            {reg.markedFor && ` for ${reg.markedFor.fullName}`}
            {reg.submittedBy && '. '}
            {countLine(shownCounts)}.
          </p>
          {reg.status === 'LOCKED' ? (
            <p className="mt-1 inline-flex items-center gap-1.5">
              <Lock className="size-4" aria-hidden="true" /> Locked. A mark now changes only through a correction.
            </p>
          ) : (
            <p className="mt-1">A submitted mark changes only through a correction. It locks on {formatDateOnly(reg.locksOn)}.</p>
          )}
          {canCorrect && (
            <Button size="sm" variant="outline" className="mt-2" onClick={() => setCorrecting(null)}>
              <PencilLine aria-hidden="true" /> Request Correction
            </Button>
          )}
          {!canCorrect && <p className="mt-1 text-[13px] text-muted">Ask your School Admin if a mark is wrong.</p>}
        </Alert>
      )}
      {reg.status !== 'DRAFT' && can('attendance:correction:request') && <RegisterCorrections registerId={reg.registerId} />}
      {reg.status === 'DRAFT' && !reg.canEdit && reg.readOnlyReason && <Alert tone="warning" title="You can look, but not mark">{reg.readOnlyReason}</Alert>}

      {rosterChange && (
        <Alert tone="warning" title="The class list changed while you were marking">
          {rosterChange.added.length > 0 && <p>Joined: {names(rosterChange.added)}.</p>}
          {rosterChange.removed.length > 0 && <p>Left: {names(rosterChange.removed)}.</p>}
          {rosterChange.added.length === 0 && rosterChange.removed.length === 0 && <p>Load the latest class list, check it, then submit again.</p>}
          <Button size="sm" className="mt-2" onClick={() => void refreshRoster()} loading={q.isFetching} loadingText="Refreshing…">
            <RefreshCw aria-hidden="true" /> Refresh Roster
          </Button>
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_240px]">
        <div className="space-y-3 lg:order-1">
          {editable && (
            <p className="rounded-xl border border-brand/15 bg-brand-soft/60 px-3.5 py-2 text-sm text-ink" data-testid="register-note">
              {COPY.registerNote(roster.length)}
            </p>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <Input aria-label="Search students" placeholder="Search by name or roll number…" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Card className="p-0 sm:p-0">
            {visible.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted">{roster.length === 0 ? 'No students are in this class on this day.' : 'No student matches your search.'}</p>
            ) : (
              <ul className="divide-y divide-line" aria-label="Students">
                {visible.map((s) => (
                  <RosterRow
                    key={s.studentId}
                    student={s}
                    mark={marks[s.studentId] ?? PRESENT}
                    editable={editable}
                    onChange={(m) => change(s.studentId, m)}
                    onDetails={() => setDetails(s.studentId)}
                    onCorrect={canCorrect ? () => setCorrecting(s.studentId) : undefined}
                  />
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="order-first lg:order-2">
          <SummaryRail counts={shownCounts} total={reg.status === 'DRAFT' ? roster.length : reg.counts.total} />
        </div>
      </div>

      {editable && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-white/95 px-4 py-3 backdrop-blur md:left-[248px] lg:sticky lg:rounded-card lg:border">
          <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-3">
            <p className="min-w-0 text-[13px] text-muted" aria-live="polite" data-testid="save-state">
              {save.kind === 'saving' ? 'Saving…' : save.kind === 'saved' ? `Saved ${clockTime(save.at)}` : save.kind === 'error' ? <span className="text-danger">{save.message}</span> : COPY.draftNotOfficial}
            </p>
            <Button size="lg" onClick={() => setConfirming(true)} disabled={roster.length === 0}>
              <Check aria-hidden="true" /> Submit Attendance
            </Button>
          </div>
        </div>
      )}

      {canCorrect && <RequestCorrectionDialog register={reg} studentId={correcting ?? null} open={correcting !== undefined} onClose={() => setCorrecting(undefined)} onDone={(c) => c.status === 'APPROVED' && void reload()} />}

      <DetailsDialog student={detailsStudent} mark={(details && marks[details]) || PRESENT} onClose={() => setDetails(null)} onSave={(m) => details && change(details, m)} />

      <Modal
        open={confirming}
        onOpenChange={(o) => !submitting && setConfirming(o)}
        title={`Submit attendance for ${reg.classLabel}?`}
        description={formatDateOnly(reg.date)}
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={submitting}>
              Keep Marking
            </Button>
            <Button onClick={() => void submit()} loading={submitting} loadingText="Submitting…">
              {problem?.network ? 'Retry Submit' : 'Submit Attendance'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Counts to submit">
            {ATTENDANCE_STATUSES.map((s) => (
              <div key={s} className="rounded-lg bg-canvas px-3 py-2">
                <dt className="text-[13px] text-muted">{ATTENDANCE_STATUS_LABELS[s]}</dt>
                <dd className="text-xl font-extrabold">{counts[s]}</dd>
              </div>
            ))}
          </dl>
          <p className="text-sm text-muted">
            {roster.length} students. Everyone you did not change is Present.
          </p>
          {needsReason && <TextareaField label="Why is this day marked late?" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} error={reasonError ?? undefined} />}
          {problem && (
            <Alert tone="danger" title={problem.network ? 'Not sent yet' : 'Not submitted'}>
              {problem.network ? (
                <span className="inline-flex items-start gap-1.5">
                  <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> We couldn’t reach SchoolVerse. Your marks are safe on this screen. Press Retry Submit.
                </span>
              ) : (
                problem.message
              )}
            </Alert>
          )}
        </div>
      </Modal>
    </div>
  );
}
