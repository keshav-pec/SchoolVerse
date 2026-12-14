import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Clock, DoorOpen, NotebookPen, Save, Send, UserCheck, UserX } from 'lucide-react';
import { EXAM_INCIDENT_KINDS, EXAM_INCIDENT_LABELS, EXAM_PRESENCE_LABELS, EXAM_PRESENCE_STATUSES, type ExamIncidentKind, type ExamPresenceStatus, type ExamRegisterDTO, type ExamSittingRegistersDTO } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextareaField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { FormProblem, messageFor } from '@/lib/errors';
import { formatDateOnly, formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { newKey } from '../attendance/api';
import { EX, examApi, plural, useExamRegisters } from './api';
import { COPY } from './help-copy';

/**
 * Module 10 Part 4 — the exam-day register (`/exams/sittings/:sittingId/register`): one card per room of the paper, everyone shown,
 * Present by default, big buttons for the few who were not, a booklet count, private incident notes and Submit Register.
 */

type Marks = Record<string, ExamPresenceStatus>;

const ICONS: Record<ExamPresenceStatus, typeof UserCheck> = { PRESENT: UserCheck, ABSENT: UserX, LATE: Clock, LEFT_EARLY: DoorOpen };
const ON: Record<ExamPresenceStatus, string> = { PRESENT: 'border-success bg-success text-white', ABSENT: 'border-danger bg-danger text-white', LATE: 'border-warning bg-warning text-white', LEFT_EARLY: 'border-lavender bg-[#5b4bd1] text-white' };
const TONES: Record<ExamPresenceStatus, 'success' | 'danger' | 'warning' | 'lavender'> = { PRESENT: 'success', ABSENT: 'danger', LATE: 'warning', LEFT_EARLY: 'lavender' };

function IncidentDialog({ sittingId, register, onClose }: { sittingId: string; register: ExamRegisterDTO; onClose: () => void }) {
  const qc = useQueryClient();
  const [studentId, setStudentId] = useState('');
  const [kind, setKind] = useState<ExamIncidentKind | ''>('');
  const [note, setNote] = useState('');
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Add a note"
      description={COPY.incidentHelp}
      confirmLabel="Save Note"
      loadingLabel="Saving…"
      onConfirm={async () => {
        if (!kind) throw new FormProblem('Choose what happened.');
        if (!note.trim()) throw new FormProblem('Write a short note.');
        await examApi.addIncident(sittingId, { roomId: register.roomId, studentId: studentId || null, kind, note: note.trim() });
        void qc.invalidateQueries({ queryKey: EX });
        toast.success('Note saved. It is private.');
      }}
    >
      <div className="space-y-3">
        <ComboboxField label="Student" value={studentId} onChange={setStudentId} options={[{ value: '', label: 'No one in particular' }, ...register.rows.map((r) => ({ value: r.studentId, label: r.fullName, hint: r.sectionLabel }))]} searchPlaceholder="Search students…" hint="Optional." />
        <ComboboxField label="What happened" required value={kind} onChange={(v) => setKind(v as ExamIncidentKind)} placeholder="Choose…" options={EXAM_INCIDENT_KINDS.map((k) => ({ value: k, label: EXAM_INCIDENT_LABELS[k] }))} searchPlaceholder="Search…" />
        <TextareaField label="Note" required rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Came 20 minutes late; given the full time." />
      </div>
    </ConfirmDialog>
  );
}

function RoomRegister({ data, register }: { data: ExamSittingRegistersDTO; register: ExamRegisterDTO }) {
  const qc = useQueryClient();
  const submitted = register.state === 'SUBMITTED';
  const editable = data.canMark && !submitted;
  const [marks, setMarks] = useState<Marks>(() => Object.fromEntries(register.rows.filter((r) => r.status).map((r) => [r.studentId, r.status!])));
  const [booklets, setBooklets] = useState(register.bookletCount === null ? '' : String(register.bookletCount));
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState(false);
  const [saving, setSaving] = useState(false);
  const key = useRef(newKey());
  const statusOf = (id: string): ExamPresenceStatus => marks[id] ?? 'PRESENT';
  const counts = Object.fromEntries(EXAM_PRESENCE_STATUSES.map((s) => [s, register.rows.filter((r) => statusOf(r.studentId) === s).length])) as Record<ExamPresenceStatus, number>;
  const body = () => ({ roomId: register.roomId, version: register.version, entries: register.rows.map((r) => ({ studentId: r.studentId, status: statusOf(r.studentId) })), bookletCount: booklets.trim() === '' ? null : Number(booklets) });
  const bookletProblem = booklets.trim() !== '' && !/^\d{1,4}$/.test(booklets.trim()) ? 'Type a whole number.' : null;

  const saveLater = async () => {
    setSaving(true);
    try {
      await examApi.saveRegister(data.sittingId, body());
      void qc.invalidateQueries({ queryKey: EX });
      toast.success('Saved. Submit it when the paper is over.');
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="p-0" aria-label={`Register: ${register.roomName}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div>
          <h2 className="text-base font-bold">{register.roomName}</h2>
          <p className="text-[13px] text-muted" data-testid="register-counts">
            {plural(register.rows.length, 'student')} · {EXAM_PRESENCE_STATUSES.map((s) => `${EXAM_PRESENCE_LABELS[s]} ${counts[s]}`).join(' · ')}
          </p>
        </div>
        {submitted ? (
          <Badge tone="success">
            Submitted{register.submittedBy ? ` by ${register.submittedBy}` : ''}
            {register.submittedAt ? `, ${formatDateTime(register.submittedAt)}` : ''}
          </Badge>
        ) : (
          <Badge tone="sun">{EXAM_PRESENCE_LABELS.PENDING}</Badge>
        )}
      </div>
      <ul className="divide-y divide-line">
        {register.rows.map((r) => {
          const st = statusOf(r.studentId);
          return (
            <li key={r.studentId} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4" aria-label={r.fullName}>
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 w-10 shrink-0 text-right text-sm font-semibold text-muted tabular-nums">{r.seatNumber ? `#${r.seatNumber}` : (r.rollNumber ?? '–')}</span>
                <div className="min-w-0">
                  <p className="font-semibold">{r.fullName}</p>
                  <p className="text-[13px] text-muted">
                    {r.sectionLabel}
                    {r.rollNumber ? ` · Roll ${r.rollNumber}` : ''}
                    {r.extraTimeMinutes ? ` · ${r.extraTimeMinutes} min extra time` : ''}
                  </p>
                </div>
              </div>
              {editable ? (
                <div className="grid w-full grid-cols-4 gap-1.5 sm:flex sm:w-auto" role="group" aria-label={`Mark ${r.fullName}`}>
                  {EXAM_PRESENCE_STATUSES.map((s) => {
                    const Icon = ICONS[s];
                    return (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={st === s}
                        aria-label={`${EXAM_PRESENCE_LABELS[s]}: ${r.fullName}`}
                        onClick={() => setMarks((m) => ({ ...m, [r.studentId]: s }))}
                        className={cn('inline-flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-control border px-1 text-[13px] font-semibold transition sm:min-w-[92px] sm:px-3', st === s ? ON[s] : 'border-control bg-white text-ink hover:bg-canvas')}
                      >
                        <Icon className="hidden size-4 sm:block" aria-hidden="true" />
                        {EXAM_PRESENCE_LABELS[s]}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <Badge tone={TONES[st]}>{submitted || r.status ? EXAM_PRESENCE_LABELS[st] : EXAM_PRESENCE_LABELS.PENDING}</Badge>
              )}
            </li>
          );
        })}
      </ul>
      <div className="space-y-3 border-t border-line px-4 py-3">
        {register.incidents ? (
          register.incidents.length > 0 && (
            <ul className="space-y-1 text-[13px]" aria-label="Notes">
              {register.incidents.map((i) => (
                <li key={i.incidentId}>
                  <b>{EXAM_INCIDENT_LABELS[i.kind]}</b>
                  {i.fullName ? ` · ${i.fullName}` : ''}: {i.note} <span className="text-muted">({i.createdBy})</span>
                </li>
              ))}
            </ul>
          )
        ) : register.incidentCount > 0 ? (
          <p className="text-[13px] text-muted">{plural(register.incidentCount, 'private note')}. Only people allowed to see private notes can read them.</p>
        ) : null}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          {editable ? (
            <TextField label="Answer booklets collected" containerClassName="sm:w-56" inputMode="numeric" value={booklets} onChange={(e) => setBooklets(e.target.value)} error={bookletProblem ?? undefined} hint="Optional." />
          ) : (
            <p className="text-sm">Answer booklets: {register.bookletCount ?? 'not counted'}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {data.canMark && (
              <Button variant="outline" onClick={() => setNote(true)}>
                <NotebookPen aria-hidden="true" /> Add Note
              </Button>
            )}
            {editable && (
              <>
                <Button variant="outline" onClick={() => void saveLater()} loading={saving} loadingText="Saving…" disabled={!!bookletProblem}>
                  <Save aria-hidden="true" /> Save For Later
                </Button>
                <Button onClick={() => setConfirm(true)} disabled={!!bookletProblem}>
                  <Send aria-hidden="true" /> Submit Register
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
      {note && <IncidentDialog sittingId={data.sittingId} register={register} onClose={() => setNote(false)} />}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Submit the register for ${register.roomName}?`}
        description={`${EXAM_PRESENCE_STATUSES.map((s) => `${EXAM_PRESENCE_LABELS[s]} ${counts[s]}`).join(' · ')}. It cannot be changed after this.`}
        confirmLabel="Submit Register"
        loadingLabel="Submitting…"
        onConfirm={async () => {
          await examApi.submitRegister(data.sittingId, { ...body(), rosterHash: register.rosterHash }, key.current).catch((e: unknown) => {
            key.current = newKey();
            void qc.invalidateQueries({ queryKey: EX });
            throw e;
          });
          void qc.invalidateQueries({ queryKey: EX });
          toast.success(counts.ABSENT ? `Register submitted: ${plural(counts.ABSENT, 'student')} absent.` : 'Register submitted: everyone present.');
        }}
      />
    </Card>
  );
}

export function ExamRegisterPage() {
  const { sittingId } = useParams();
  const q = useExamRegisters(sittingId);
  if (q.isLoading) return <Skeleton className="h-72 rounded-card" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow={d.examName}
        title={`Exam-day register: ${d.paper}`}
        description={`${formatDateOnly(d.date)} · ${d.startTime}–${d.endTime}`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to="/exams/my-marks">
              <ArrowLeft aria-hidden="true" /> My Marks
            </Link>
          </Button>
        }
      />
      <TabIntro title="Exam-day register">
        <p>
          {COPY.registerIntro}{' '}
          <InfoTip label="About exam-day attendance">
            <p>{COPY.registerPrivacy}</p>
          </InfoTip>
        </p>
      </TabIntro>
      {!d.canMark && d.whyNot && <Alert tone="info">{d.whyNot}</Alert>}
      {d.registers.map((r) => (
        <RoomRegister key={`${r.roomId ?? 'none'}:${r.version}:${r.state}`} data={d} register={r} />
      ))}
    </div>
  );
}
