import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Eye, Send } from 'lucide-react';
import { toast } from 'sonner';
import { plural } from '@shared';
import type { ExamCorrectionImpactDTO, ExamDTO, ExamResultPartDTO, ExamResultRunDTO, ExamResultsReadinessDTO } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ComboboxField, TextareaField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { FormProblem, messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { newKey } from '../attendance/api';
import { addDays, EX, examApi, sectionResultsQuery, todayIso, useExamMutation, useReleasePreview, type CorrectionBody, type ReleaseScope } from './api';
import { TickChips } from './bits';
import { COPY } from './help-copy';

/** Module 10 Part 6 — the dialogs behind the Results screen: ask for a correction, give grace marks, hold, release, supplementary exam. */

/** "What will change", line by line, as the server worked it out. */
export function ImpactLines({ impact, title = 'What will change', className }: { impact: Pick<ExamCorrectionImpactDTO, 'lines'>; title?: string; className?: string }) {
  return (
    <section aria-label={title} className={cn('rounded-xl border border-brand/20 bg-brand-soft/60 px-4 py-3 text-sm', className)}>
      <p className="mb-1 flex items-center gap-2 font-semibold">
        <Eye className="size-4 text-brand" aria-hidden="true" /> {title}
      </p>
      <ul className="space-y-0.5">
        {impact.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </section>
  );
}

/** Approve or refuse something another person asked for: refusing always needs a reason they can read. */
export function RejectDialog({ open, onClose, title, description, label = 'Reason', onReject }: { open: boolean; onClose: () => void; title: string; description: string; label?: string; onReject: (note: string) => Promise<unknown> }) {
  const [note, setNote] = useState('');
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={description}
      confirmLabel="Reject"
      loadingLabel="Rejecting…"
      tone="danger"
      onConfirm={async () => {
        if (!note.trim()) throw new FormProblem('Say why, so the person who asked understands.');
        await onReject(note.trim());
      }}
    >
      <TextareaField label={label} required rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
    </ConfirmDialog>
  );
}

// ───────────────────────────────────────────────────────────── correction

export interface CorrectionTarget {
  sheetId: string;
  studentId: string;
  fullName: string;
  subjectName: string;
  parts: ExamResultPartDTO[];
}

/**
 * Request Correction: the new mark and why. "See What Changes" works out the effect first; only then can it be sent. From a parent's
 * question, `queryId` ties the two together and the message goes to the parent once someone else approves.
 */
export function CorrectionDialog({ target, queryId, onClose, onSent }: { target: CorrectionTarget; queryId?: string; onClose: () => void; onSent?: () => void }) {
  const qc = useQueryClient();
  const parts = target.parts.filter((p) => p.status !== 'NA');
  const [partKey, setPartKey] = useState(parts.length === 1 ? parts[0]!.partKey : '');
  const [value, setValue] = useState('');
  const [cellReason, setCellReason] = useState('');
  const [reason, setReason] = useState('');
  const [answer, setAnswer] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [impact, setImpact] = useState<ExamCorrectionImpactDTO | null>(null);
  const [busy, setBusy] = useState(false);
  // The effect shows at the end of the form: bring it into view, so it is read before Send For Approval.
  const effect = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (impact) effect.current?.scrollIntoView?.({ block: 'nearest' });
  }, [impact]);
  const part = parts.find((p) => p.partKey === partKey);
  const exempt = value.trim().toUpperCase() === 'EX';
  const body: CorrectionBody = { sheetId: target.sheetId, studentId: target.studentId, partKey, value: value.trim(), ...(exempt ? { cellReason: cellReason.trim() || null } : {}) };
  /** A new value needs its effect worked out again. */
  const change = (apply: () => void) => {
    apply();
    setImpact(null);
    setProblem(null);
    setErrors({});
  };

  const run = async (work: () => Promise<void>, needReason: boolean) => {
    const e: Record<string, string> = {};
    if (!partKey) e.partKey = 'Choose the mark to change.';
    if (!value.trim()) e.value = 'Type the right mark, or AB, EX or LT.';
    if (exempt && !cellReason.trim()) e.cellReason = 'Say why the student is exempt.';
    if (needReason && !reason.trim()) e.reason = 'Say why the mark is wrong.';
    setErrors(e);
    setProblem(null);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      await work();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors);
      else if (err instanceof ApiError && err.code === 'EXAM_CELL_INVALID') setErrors({ value: err.message });
      else setProblem(messageFor(err));
    } finally {
      setBusy(false);
    }
  };
  const preview = () => run(async () => setImpact(await examApi.previewCorrection(body)), false);
  const send = () =>
    run(async () => {
      if (queryId) await examApi.correctFromQuery(queryId, { ...body, reason: reason.trim() }, answer.trim() || undefined);
      else await examApi.requestCorrection({ ...body, reason: reason.trim() });
      void qc.invalidateQueries({ queryKey: EX });
      toast.success('Correction sent. Someone else must approve it before the mark changes.');
      onSent?.();
      onClose();
    }, true);

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={`Correct a mark of ${target.fullName}`}
      description={COPY.correctionHelp}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {impact ? (
            <Button onClick={() => void send()} loading={busy} loadingText="Sending…">
              <Send aria-hidden="true" /> Send For Approval
            </Button>
          ) : (
            <Button onClick={() => void preview()} loading={busy} loadingText="Checking…">
              <Eye aria-hidden="true" /> See What Changes
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <ComboboxField
          label={`Which mark in ${target.subjectName}`}
          required
          value={partKey}
          onChange={(v) => change(() => setPartKey(v))}
          options={parts.map((p) => ({ value: p.partKey, label: p.name, hint: `now ${p.text || 'blank'}${p.outOf ? ` of ${p.outOf}` : ''}` }))}
          placeholder="Choose…"
          searchPlaceholder="Search…"
          error={errors.partKey}
        />
        <TextField
          label="Right mark"
          required
          value={value}
          maxLength={100}
          onChange={(e) => change(() => setValue(e.target.value))}
          hint={part ? `Now ${part.text || 'blank'}${part.outOf ? ` out of ${part.outOf}` : ''}. You can also type AB (absent), EX (exempt) or LT (later).` : 'You can also type AB (absent), EX (exempt) or LT (later).'}
          error={errors.value}
        />
        {exempt && <TextField label="Why exempt" required maxLength={300} value={cellReason} onChange={(e) => change(() => setCellReason(e.target.value))} hint="For example “Medical certificate”." error={errors.cellReason} />}
        <TextareaField label="Why is it wrong?" required rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} hint="For example “Page 3 was not added”. The approver reads this." error={errors.reason} />
        {queryId && <TextareaField label="Message to the parent" rows={2} maxLength={1000} value={answer} onChange={(e) => setAnswer(e.target.value)} hint="Optional. Sent once the correction is approved." />}
        <div ref={effect}>{impact && <ImpactLines impact={impact} />}</div>
        {problem && <Alert tone="danger">{problem}</Alert>}
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── grace marks

export const graceCapText = (cap: number | null) => (cap === null ? 'Your Exam Rules set no limit.' : `At most ${cap} ${cap === 1 ? 'mark' : 'marks'} for each subject.`);

/** Give Grace Marks: one subject, some students, an amount and a reason. Each one waits for someone else. */
export function GraceDialog({ examId, run, cap, preset, onClose }: { examId: string; run: ExamResultRunDTO; cap: number | null; preset?: { studentId?: string; subjectId?: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const [subjectId, setSubjectId] = useState(preset?.subjectId ?? (run.subjects.length === 1 ? run.subjects[0]!.subjectId : ''));
  const [students, setStudents] = useState<string[]>(preset?.studentId ? [preset.studentId] : []);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // Grace helps a student who is below the line, so they come first.
  const options = run.results
    .map((r) => ({ r, s: r.subjects.find((x) => x.subjectId === subjectId) }))
    .filter(({ s }) => s && s.state === 'RESULT')
    .sort((a, b) => Number(b.s!.outcome === 'NOT_MET') - Number(a.s!.outcome === 'NOT_MET'))
    .map(({ r, s }) => ({ value: r.studentId, label: r.fullName, hint: `${s!.total}/${s!.outOf}` }));

  const send = async () => {
    const e: Record<string, string> = {};
    if (!subjectId) e.subjectId = 'Choose a subject.';
    if (students.length === 0) e.students = 'Tick at least one student.';
    const n = Number(amount);
    if (!amount.trim() || !(n > 0)) e.amount = 'Type how many marks, for example 2.';
    if (!reason.trim()) e.reason = 'Say why.';
    setErrors(e);
    setFailed([]);
    if (Object.keys(e).length) return;
    setBusy(true);
    const problems: string[] = [];
    const left: string[] = [];
    for (const studentId of students) {
      try {
        await examApi.proposeGrace(examId, { studentId, subjectId, amount: n, reason: reason.trim() });
      } catch (err) {
        left.push(studentId);
        const why = err instanceof ApiError && Object.keys(err.fieldErrors).length ? Object.values(err.fieldErrors).join(' ') : messageFor(err);
        problems.push(`${run.results.find((r) => r.studentId === studentId)?.fullName ?? 'A student'}: ${why}`);
      }
    }
    setBusy(false);
    void qc.invalidateQueries({ queryKey: EX });
    const sent = students.length - left.length;
    if (sent) toast.success(`Grace marks for ${plural(sent, 'student')} sent for approval.`);
    if (left.length === 0) return onClose();
    setStudents(left);
    setFailed(problems);
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={`Give grace marks in ${run.sectionLabel}`}
      description={`${COPY.graceHelpTab} ${graceCapText(cap)}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void send()} loading={busy} loadingText="Sending…">
            <Send aria-hidden="true" /> Send For Approval
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ComboboxField label="Subject" required value={subjectId} onChange={(v) => (setSubjectId(v), setStudents([]))} options={run.subjects.map((s) => ({ value: s.subjectId, label: s.name }))} placeholder="Choose…" searchPlaceholder="Search subjects…" error={errors.subjectId} />
        {subjectId &&
          (options.length === 0 ? (
            <p className="text-sm text-muted">Nobody here has marks in this subject.</p>
          ) : (
            <TickChips label="Students" required options={options} value={students} onChange={setStudents} error={errors.students} hint="Students below the pass mark come first." />
          ))}
        <TextField label="Grace marks" required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} hint={graceCapText(cap)} error={errors.amount} containerClassName="max-w-60" />
        <TextareaField label="Reason" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} hint="For example “One question was printed wrong”." error={errors.reason} />
        {failed.length > 0 && (
          <Alert tone="danger" title="Not sent">
            {failed.map((f) => (
              <p key={f}>{f}</p>
            ))}
          </Alert>
        )}
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── hold

export function HoldDialog({ examId, student, onClose }: { examId: string; student: { studentId: string; fullName: string }; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const hold = useExamMutation(() => examApi.hold(examId, student.studentId, reason.trim()), { quiet: true, success: `${student.fullName} is on hold.` });
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Hold the result of ${student.fullName}?`}
      description={COPY.holdHelp}
      confirmLabel="Hold Result"
      loadingLabel="Holding…"
      onConfirm={async () => {
        if (!reason.trim()) throw new FormProblem('Say why the result is on hold.');
        await hold.mutateAsync(undefined);
      }}
    >
      <TextareaField label="Private reason" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The answer sheet is being checked again." />
    </ConfirmDialog>
  );
}

// ───────────────────────────────────────────────────────────── release

/** Release Report Cards: whole sections or some students → the counts, who is held and what blocks → Release Now. */
export function ReleaseDialog({ readiness, onClose }: { readiness: ExamResultsReadinessDTO; onClose: () => void }) {
  const qc = useQueryClient();
  const ready = readiness.sections.filter((s) => s.step === 'RELEASE');
  const [mode, setMode] = useState<'sections' | 'students'>('sections');
  const [sections, setSections] = useState<string[]>((ready.length ? ready : readiness.sections.filter((s) => s.step === 'DONE')).map((s) => s.sectionOfferingId));
  const [oneSection, setOneSection] = useState(ready[0]?.sectionOfferingId ?? readiness.sections[0]?.sectionOfferingId ?? '');
  const [students, setStudents] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const roster = useReleasePreview(readiness.examId, mode === 'students' && oneSection ? { sectionIds: [oneSection] } : {});
  const scope: ReleaseScope = mode === 'sections' ? { sectionIds: sections } : { studentIds: students };
  const chosen = (scope.sectionIds?.length ?? 0) + (scope.studentIds?.length ?? 0);
  const preview = useReleasePreview(readiness.examId, scope);
  // One key for one choice: pressing twice, or again after a lost connection, is still one release.
  const scopeText = JSON.stringify(scope);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const key = useMemo(() => newKey(), [scopeText]);
  const p = chosen > 0 ? preview.data : undefined;
  const blocked = p?.students.filter((s) => s.state === 'BLOCKED') ?? [];
  const held = p?.students.filter((s) => s.state === 'HELD') ?? [];

  const release = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const done = await examApi.release(readiness.examId, scope, key);
      void qc.invalidateQueries({ queryKey: EX });
      toast.success(done.message);
      onClose();
    } catch (e) {
      setProblem(messageFor(e));
      void preview.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={`Release report cards: ${readiness.examName}`}
      description={COPY.releaseHelp}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void release()} disabled={!p?.canRelease || preview.isFetching} loading={busy} loadingText="Releasing…">
            <Send aria-hidden="true" /> Release Now
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div role="radiogroup" aria-label="Who to release" className="grid gap-2 sm:grid-cols-2">
          {(
            [
              ['sections', 'Whole sections', 'Everyone who is ready.'],
              ['students', 'Only some students', 'Pick them by name.'],
            ] as const
          ).map(([k, label, hint]) => (
            <label key={k} className={cn('flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2 text-sm', mode === k ? 'border-brand bg-brand-soft' : 'border-line')}>
              <input type="radio" name="release-mode" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={mode === k} onChange={() => setMode(k)} />
              <span>
                <b className="block font-semibold">{label}</b>
                <span className="text-[13px] text-muted">{hint}</span>
              </span>
            </label>
          ))}
        </div>
        {mode === 'sections' ? (
          <TickChips label="Sections" required options={readiness.sections.map((s) => ({ value: s.sectionOfferingId, label: s.label }))} value={sections} onChange={setSections} />
        ) : (
          <>
            <ComboboxField label="Section" required value={oneSection} onChange={(v) => (setOneSection(v), setStudents([]))} options={readiness.sections.map((s) => ({ value: s.sectionOfferingId, label: s.label }))} placeholder="Choose…" searchPlaceholder="Search sections…" />
            {roster.isLoading ? (
              <Skeleton className="h-16" />
            ) : (
              <TickChips label="Students" required options={(roster.data?.students ?? []).map((s) => ({ value: s.studentId, label: s.fullName, disabled: s.state === 'HELD' || s.state === 'RELEASED', hint: s.state === 'HELD' ? 'on hold' : s.state === 'RELEASED' ? 'already released' : s.state === 'UPDATE' ? 'update' : undefined }))} value={students} onChange={setStudents} />
            )}
          </>
        )}
        <div aria-live="polite" className="space-y-2">
          {chosen === 0 ? (
            <p className="text-sm text-muted">Tick who should get their report card.</p>
          ) : preview.isError ? (
            <Alert tone="danger">{messageFor(preview.error)}</Alert>
          ) : !p ? (
            <Skeleton className="h-12" />
          ) : (
            <>
              <p className="rounded-xl bg-canvas px-3 py-2 text-sm font-bold" data-testid="release-summary">
                {p.message}
              </p>
              {blocked.length > 0 && (
                <Alert tone="warning" title="Fix these first, put them on hold, or leave them out">
                  <ul className="space-y-0.5">
                    {blocked.slice(0, 8).map((s) => (
                      <li key={s.studentId}>
                        <b>
                          {s.fullName} ({s.sectionLabel})
                        </b>
                        : {s.reasons[0]}
                      </li>
                    ))}
                    {blocked.length > 8 && <li>and {blocked.length - 8} more</li>}
                  </ul>
                </Alert>
              )}
              {held.length > 0 && <p className="text-[13px] text-muted">On hold and left out: {held.map((s) => s.fullName).join(', ')}.</p>}
              {blocked.length === 0 && !p.canRelease && <p className="text-[13px] text-muted">There is nothing new to release for this choice.</p>}
            </>
          )}
          {problem && <Alert tone="danger">{problem}</Alert>}
        </div>
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── supplementary exam

/** Create Supplementary Exam: the students who did not meet the mark come ticked, with the subjects they missed. */
export function SupplementaryDialog({ exam, readiness, onClose }: { exam: ExamDTO; readiness: ExamResultsReadinessDTO; onClose: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const runs = useQueries({ queries: readiness.sections.map((s) => sectionResultsQuery(exam.examId, s.sectionOfferingId)) });
  const first = exam.endDate >= todayIso() ? addDays(exam.endDate, 7) : addDays(todayIso(), 7);
  const [d, setD] = useState({ name: `${exam.name} (Supplementary)`.slice(0, 80), startDate: first, endDate: first, marksDueDate: addDays(first, 7) });
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [everyone, setEveryone] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loading = runs.some((r) => r.isLoading);
  const rows = runs
    .flatMap((r) => (r.data ? r.data.results.map((s) => ({ ...s, sectionLabel: r.data!.sectionLabel })) : []))
    .map((s) => ({ ...s, missed: s.subjects.filter((x) => x.outcome === 'NOT_MET' || x.outcome === 'INCOMPLETE').map((x) => x.subjectId), taking: s.subjects.filter((x) => x.state !== 'NOT_APPLICABLE') }));
  const subjectsOf = (r: (typeof rows)[number]) => picked[r.studentId] ?? r.missed;
  const shown = everyone ? rows : rows.filter((r) => r.missed.length > 0 || subjectsOf(r).length > 0);
  const students = rows.map((r) => ({ studentId: r.studentId, subjectIds: subjectsOf(r) })).filter((s) => s.subjectIds.length > 0);
  const set = (k: keyof typeof d, v: string) => setD((x) => ({ ...x, [k]: v }));

  const create = async () => {
    const e: Record<string, string> = {};
    if (!d.name.trim()) e.name = 'Give the exam a name.';
    if (!d.startDate) e.startDate = 'Choose the first day.';
    if (!d.endDate || d.endDate < d.startDate) e.endDate = 'Choose a last day on or after the first day.';
    if (!d.marksDueDate || d.marksDueDate < d.endDate) e.marksDueDate = 'Marks are due on or after the last day.';
    if (students.length === 0) e.students = 'Tick at least one subject for one student.';
    setErrors(e);
    setProblem(null);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const made = await examApi.createSupplementary(exam.examId, { ...d, name: d.name.trim(), students });
      void qc.invalidateQueries({ queryKey: EX });
      toast.success(`${made.name} created for ${plural(students.length, 'student')}. Next: confirm the list and set the dates.`);
      navigate(`/exams/${made.examId}?step=students`);
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors);
      else setProblem(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Create a supplementary exam"
      description={COPY.supplementaryHelpDialog}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void create()} disabled={loading} loading={busy} loadingText="Creating…">
            Create Supplementary Exam
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <TextField label="Exam name" required maxLength={80} value={d.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label="First day" required type="date" min={addDays(exam.endDate, 1)} value={d.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
          <TextField label="Last day" required type="date" min={d.startDate} value={d.endDate} onChange={(e) => set('endDate', e.target.value)} error={errors.endDate} />
          <TextField label="Marks due by" required type="date" min={d.endDate} value={d.marksDueDate} onChange={(e) => set('marksDueDate', e.target.value)} error={errors.marksDueDate} />
        </div>
        <section aria-label="Students and subjects" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">
              Students and subjects
              <span aria-hidden="true" className="ml-0.5 text-danger">
                *
              </span>
            </h3>
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} /> Show every student
            </label>
          </div>
          {loading ? (
            <Skeleton className="h-24" />
          ) : shown.length === 0 ? (
            <p className="text-sm text-muted">Everyone passed. Tick “Show every student” to choose someone anyway.</p>
          ) : (
            <ul className="space-y-2">
              {shown.map((r) => (
                <li key={r.studentId} className="rounded-xl bg-canvas px-3 py-2">
                  <TickChips label={`${r.fullName} · ${r.sectionLabel}`} options={r.taking.map((s) => ({ value: s.subjectId, label: s.subjectName, hint: s.total !== null ? `${s.total}/${s.outOf}` : undefined }))} value={subjectsOf(r)} onChange={(v) => setPicked((x) => ({ ...x, [r.studentId]: v }))} />
                </li>
              ))}
            </ul>
          )}
          {errors.students && <p className="text-[13px] font-medium text-danger">{errors.students}</p>}
        </section>
        <p className="text-[13px] text-muted">
          {exam.name} ended on {formatDateOnly(exam.endDate)}, so the new exam starts after that.
        </p>
        {problem && <Alert tone="danger">{problem}</Alert>}
      </div>
    </Modal>
  );
}
