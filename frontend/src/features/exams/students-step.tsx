import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCheck, CheckCircle2, Pencil, RefreshCw } from 'lucide-react';
import { plural, EXAM_PLANNING_STATUSES, type ExamDTO, type ExamStudentListDTO, type ExamStudentRowDTO } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { EX, examApi, useExamMutation, useStudentList } from './api';
import { CHANGE_LABELS, COPY } from './help-copy';

function EditStudent({ exam, row, onClose }: { exam: ExamDTO; row: ExamStudentRowDTO; onClose: () => void }) {
  const { can } = useAuth();
  const private_ = can('exam:sensitive:view');
  const [notTaking, setNotTaking] = useState(row.notTaking);
  const [reason, setReason] = useState(row.notTakingReason ?? '');
  const [minutes, setMinutes] = useState(String(row.extraTimeMinutes));
  const [note, setNote] = useState(row.extraTimeNote ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useExamMutation(() => examApi.updateStudent(exam.examId, row.studentId, { notTaking, notTakingReason: notTaking ? reason.trim() : null, extraTimeMinutes: Number(minutes) || 0, ...(private_ ? { extraTimeNote: note.trim() || null } : {}) }), { quiet: true, success: `${row.fullName} saved.` });
  const submit = () => {
    const next: Record<string, string> = {};
    if (notTaking && !reason.trim()) next.notTakingReason = 'Say why the student is not taking this exam.';
    const m = Number(minutes);
    if (!Number.isInteger(m) || m < 0 || m > 180) next.extraTimeMinutes = 'Enter whole minutes from 0 to 180.';
    setErrors(next);
    if (Object.keys(next).length) return;
    save.mutate(undefined, { onSuccess: onClose, onError: (e) => setErrors(e instanceof ApiError && Object.keys(e.fieldErrors).length ? e.fieldErrors : { form: messageFor(e) }) });
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !save.isPending && onClose()}
      title={row.fullName}
      description="Not taking this exam, or extra time. Saved for this exam only."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending} loadingText="Saving…">
            Save Student
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {errors.form && <Alert tone="danger">{errors.form}</Alert>}
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={notTaking} onChange={(e) => setNotTaking(e.target.checked)} />
          Not taking this exam
        </label>
        {notTaking && <TextareaField label="Why" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} error={errors.notTakingReason} placeholder="Away for a national sports meet" />}
        <TextField label="Extra time (minutes)" type="number" min={0} max={180} value={minutes} onChange={(e) => setMinutes(e.target.value)} error={errors.extraTimeMinutes} hint="Optional. 0 = none. Added to every paper." containerClassName="sm:w-60" />
        {private_ ? (
          <TextareaField label="Private note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} hint={COPY.extraTimeHelp} error={errors.extraTimeNote} />
        ) : (
          <p className="text-[13px] text-muted">A private note for extra time can only be written by someone allowed to see private notes.</p>
        )}
      </div>
    </Modal>
  );
}

function ListTable({ list, editable, onEdit }: { list: ExamStudentListDTO; editable: boolean; onEdit: (row: ExamStudentRowDTO) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm" aria-label={`Students of ${list.label}`}>
        <thead>
          <tr className="text-left text-[13px] text-muted">
            <th className="py-1.5 pr-3 font-semibold">Roll</th>
            <th className="py-1.5 pr-3 font-semibold">Student</th>
            <th className="py-1.5 pr-3 font-semibold">Subjects</th>
            <th className="py-1.5 pr-3 font-semibold">Attendance</th>
            <th className="py-1.5 pr-3 font-semibold">Notes</th>
            <th />
          </tr>
        </thead>
        <tbody className="align-top">
          {list.rows.map((r) => (
            <tr key={r.studentId} className={cn('border-t border-line', r.change && 'bg-sun-soft/40', r.notTaking && 'text-muted')} data-testid={`student-${r.studentId}`}>
              <td className="py-2 pr-3">{r.rollNumber ?? '—'}</td>
              <td className="py-2 pr-3">
                <b className="font-semibold text-ink">{r.fullName}</b>
                {r.admissionNumber && <span className="block text-[12px] text-muted">{r.admissionNumber}</span>}
              </td>
              <td className="py-2 pr-3">
                <span className="flex flex-wrap gap-1">
                  {r.subjects.map((s) => {
                    const name = list.subjects.find((x) => x.subjectId === s.subjectId)?.name ?? 'Subject';
                    return s.taking ? (
                      <Badge key={s.subjectId} tone="neutral">
                        {name}
                      </Badge>
                    ) : (
                      <Badge key={s.subjectId} tone="lavender" title={s.reason ?? undefined} aria-label={`${name}: NA, ${s.reason ?? 'not taking'}`}>
                        {name}: NA
                      </Badge>
                    );
                  })}
                </span>
              </td>
              <td className="py-2 pr-3">
                {r.attendance ? (
                  <span className={cn(r.attendance.review && 'font-semibold text-warning')} title={r.attendance.message ?? undefined}>
                    {r.attendance.review ? `${r.attendance.percent ?? '—'}% — review` : r.attendance.text}
                  </span>
                ) : (
                  <span className="text-muted">—</span>
                )}
              </td>
              <td className="py-2 pr-3">
                <span className="flex flex-col gap-1">
                  {r.change && <Badge tone="sun">{CHANGE_LABELS[r.change]}</Badge>}
                  {r.joinedDuring && !r.change && <span className="text-[12px] text-muted">Joins during the exam</span>}
                  {r.leftDuring && !r.change && <span className="text-[12px] text-muted">Leaves during the exam</span>}
                  {r.notTaking && <span className="text-[12px]">Not taking: {r.notTakingReason}</span>}
                  {r.extraTimeMinutes > 0 && <span className="text-[12px]">+{r.extraTimeMinutes} min{r.extraTimeNote ? ` · ${r.extraTimeNote}` : ''}</span>}
                </span>
              </td>
              <td className="py-2 text-right">
                {editable && (
                  <Button size="sm" variant="ghost" aria-label={`Edit ${r.fullName}`} onClick={() => onEdit(r)}>
                    <Pencil aria-hidden="true" />
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StudentsStep({ exam }: { exam: ExamDTO }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const sections = exam.sectionLists;
  const sectionId = sections.find((s) => s.sectionOfferingId === params.get('section'))?.sectionOfferingId ?? sections.find((s) => s.state !== 'CONFIRMED')?.sectionOfferingId ?? sections[0]?.sectionOfferingId;
  const q = useStudentList(exam.examId, sectionId);
  const editable = can('exam:plan') && EXAM_PLANNING_STATUSES.includes(exam.status);
  const [editing, setEditing] = useState<ExamStudentRowDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const confirm = useExamMutation((l: ExamStudentListDTO) => (l.state === 'LIST_CHANGED' ? examApi.acceptChanges(exam.examId, l.sectionOfferingId, l.rosterHash) : examApi.confirmList(exam.examId, l.sectionOfferingId, l.rosterHash)), { quiet: true, success: (l) => `${l.label}: list confirmed.` });

  const run = (l: ExamStudentListDTO) => {
    setError(null);
    confirm.mutate(l, { onError: (e) => setError(e instanceof ApiError && e.code === 'EXAM_LIST_CHANGED' ? 'The list changed while you were looking. It has been loaded again: check it, then confirm.' : messageFor(e)) });
  };
  /** Confirms every section whose list was never confirmed. Lists that changed after confirming need a look first, so they are skipped. */
  const confirmAll = async () => {
    setError(null);
    setAll(true);
    let n = 0;
    try {
      for (const s of sections.filter((x) => x.state !== 'CONFIRMED')) {
        const l = await api.get<ExamStudentListDTO>(`/exams/${exam.examId}/students?sectionId=${s.sectionOfferingId}`);
        if (l.state !== 'NOT_CONFIRMED') continue;
        await examApi.confirmList(exam.examId, l.sectionOfferingId, l.rosterHash);
        n += 1;
      }
      toast.success(`${plural(n, 'list')} confirmed.`);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setAll(false);
      void qc.invalidateQueries({ queryKey: EX });
    }
  };
  const openCount = sections.filter((s) => s.state !== 'CONFIRMED').length;

  if (sections.length === 0) return <Alert tone="warning">This exam has no sections yet. Check the classes in Academic Setup.</Alert>;
  return (
    <div className="space-y-4">
      <Card aria-label="Sections">
        <HelpHeading title="Student lists" help={<p>{COPY.studentsHelp}</p>} helpLabel="About student lists" className="text-base font-bold" />
        <div className="mt-3 flex flex-wrap items-center gap-2" role="tablist" aria-label="Sections">
          {sections.map((s) => (
            <button
              key={s.sectionOfferingId}
              type="button"
              role="tab"
              aria-selected={s.sectionOfferingId === sectionId}
              onClick={() => setParams((p) => (p.set('section', s.sectionOfferingId), p), { replace: true })}
              className={cn('flex items-center gap-1.5 rounded-pill border px-3 py-1.5 text-sm font-semibold', s.sectionOfferingId === sectionId ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white')}
            >
              {s.state === 'CONFIRMED' && <CheckCircle2 className="size-4 text-success" aria-label="Confirmed" />}
              {s.label}
            </button>
          ))}
          {editable && openCount > 1 && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => void confirmAll()} loading={all} loadingText="Confirming…">
              <CheckCheck aria-hidden="true" /> Confirm All Lists
            </Button>
          )}
        </div>
      </Card>
      {error && <Alert tone="danger">{error}</Alert>}
      {q.isLoading ? (
        <Skeleton className="h-48 rounded-card" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data ? (
        <Card aria-label={`List for ${q.data.label}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="flex flex-wrap items-center gap-2 text-base font-bold">
                {q.data.label}
                {q.data.state === 'CONFIRMED' ? <Badge tone="success">Confirmed {q.data.confirmedAt ? `on ${formatDateOnly(q.data.confirmedAt)}` : ''}</Badge> : q.data.state === 'LIST_CHANGED' ? <Badge tone="sun">List changed</Badge> : <Badge tone="warning">Not confirmed</Badge>}
              </h2>
              <p className="text-[13px] text-muted" data-testid="list-counts">
                {plural(q.data.counts.students, 'student')} · {q.data.counts.notTaking} not taking · {plural(q.data.counts.changed, 'change')} · {q.data.counts.attentionReview} attendance to review
              </p>
            </div>
            {editable && q.data.state !== 'CONFIRMED' && (
              <Button onClick={() => run(q.data!)} loading={confirm.isPending} loadingText="Saving…">
                {q.data.state === 'LIST_CHANGED' ? (
                  <>
                    <RefreshCw aria-hidden="true" /> Accept Change
                  </>
                ) : (
                  <>
                    <CheckCircle2 aria-hidden="true" /> Confirm List
                  </>
                )}
              </Button>
            )}
          </div>
          {q.data.state === 'LIST_CHANGED' && (
            <Alert tone="warning" className="mt-3" title="The list changed after it was confirmed">
              Look at the marked students, then press Accept Change.
            </Alert>
          )}
          {q.data.counts.attentionReview > 0 && <p className="mt-2 text-[13px] text-muted">{COPY.attendanceFlag}</p>}
          <div className="mt-3">
            <ListTable list={q.data} editable={editable} onEdit={setEditing} />
          </div>
        </Card>
      ) : null}
      {editing && <EditStudent exam={exam} row={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
