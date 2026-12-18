import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { Ban, Check, RefreshCw, Save } from 'lucide-react';
import { plural, EXAM_PLANNING_STATUSES, EXAM_TYPES, EXAM_TYPE_LABELS, type ExamDTO, type ExamReadinessDTO, type ExamType } from '@shared';
import { BackLink } from '@/components/sv/back-link';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { FormProblem, messageFor } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { examApi, useExam, useExamMutation, useExamReadiness, useExamRules, useLayouts } from './api';
import { ExamStatusBadge, ReadinessCard } from './bits';
import { DateSheetStep } from './datesheet-step';
import { HallTicketsStep } from './halltickets-step';
import { COPY, PLANNER_STEPS, type PlannerStep } from './help-copy';
import { combineOptions, layoutOptions } from './new-exam-dialog';
import { MarksStep } from './marks-step';
import { examDates } from './overview-page';
import { RoomsStep } from './rooms-step';
import { StudentsStep } from './students-step';

/** Whether each step looks finished, from the exam and its readiness list. */
function doneSteps(exam: ExamDTO, readiness: ExamReadinessDTO | undefined): Record<PlannerStep, boolean> {
  const ok = (key: string) => readiness?.items.find((i) => i.key === key)?.ok;
  return {
    details: exam.paperCount > 0,
    students: exam.sectionLists.length > 0 && exam.sectionLists.every((s) => s.state === 'CONFIRMED'),
    'date-sheet': exam.dateSheet.publishedVersion !== null && !exam.dateSheet.changedSincePublish,
    rooms: ok('SEATING') === true && ok('DUTIES') === true,
    'hall-tickets': exam.hallTicketsReleasedAt !== null,
    marks: exam.marks !== null && exam.marks.sheets > 0 && exam.marks.approved === exam.marks.sheets,
  };
}

function StepBar({ step, done, onStep }: { step: PlannerStep; done: Record<PlannerStep, boolean>; onStep: (s: PlannerStep) => void }) {
  return (
    <nav aria-label="Planner steps" className="overflow-x-auto">
      <ol className="flex min-w-max gap-1.5">
        {PLANNER_STEPS.map((s, i) => {
          const current = s.key === step;
          return (
            <li key={s.key}>
              <button
                type="button"
                aria-current={current ? 'step' : undefined}
                onClick={() => onStep(s.key)}
                className={cn('flex items-center gap-2 rounded-pill border px-3 py-1.5 text-sm font-semibold transition', current ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink hover:border-brand/40')}
              >
                <span className={cn('grid size-5 place-items-center rounded-full text-[11px]', current ? 'bg-white/25' : done[s.key] ? 'bg-success text-white' : 'bg-canvas')}>{done[s.key] && !current ? <Check className="size-3" aria-label="done" /> : i + 1}</span>
                {s.label}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ───────────────────────────────────────────────────────────── Details

function DetailsStep({ exam, readiness }: { exam: ExamDTO; readiness: ExamReadinessDTO | undefined }) {
  const { can } = useAuth();
  const editable = can('exam:plan') && EXAM_PLANNING_STATUSES.includes(exam.status);
  // The server cancels anything not yet released (marks already typed are kept, nothing is deleted).
  const cancellable = can('exam:plan') && !['RELEASED', 'CLOSED', 'CANCELLED'].includes(exam.status);
  const rules = useExamRules(exam.locationId, exam.academicSessionId);
  const layouts = useLayouts(exam.locationId, exam.academicSessionId);
  const initial = { name: exam.name, type: exam.type, startDate: exam.startDate, endDate: exam.endDate, marksDueDate: exam.marksDueDate, combineKey: exam.combineKey ?? '', layoutId: exam.layoutId ?? '', instructions: exam.instructions };
  const [d, setD] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);
  const save = useExamMutation(() => examApi.updateExam(exam.examId, { revision: exam.revision, name: d.name.trim(), type: d.type, startDate: d.startDate, endDate: d.endDate, marksDueDate: d.marksDueDate, combineKey: d.combineKey || null, layoutId: d.layoutId || null, instructions: d.instructions.trim() }), { quiet: true, success: 'Exam details saved.' });
  const papers = useExamMutation(() => examApi.generatePapers(exam.examId), { success: (r) => (r.added || r.removed ? `Papers made again: ${r.added} added, ${r.removed} no longer in the exam.` : 'The papers already match the Exam Rules.') });
  const cancel = useExamMutation(() => examApi.cancelExam(exam.examId, reason.trim()), { quiet: true, success: 'Exam cancelled. Nothing was deleted.' });
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((x) => ({ ...x, [k]: v }));
  const active = rules.data?.active;
  const pinned = rules.data?.versions.find((v) => v.rulesId === exam.rulesId);

  return (
    <div className="space-y-4">
      <Card aria-label="Exam details">
        {error && (
          <Alert tone="danger" className="mb-3">
            {error}
          </Alert>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Exam name" required value={d.name} maxLength={80} disabled={!editable} onChange={(e) => set('name', e.target.value)} error={errors.name} />
          <ComboboxField label="Kind of exam" required value={d.type} disabled={!editable} onChange={(v) => set('type', v as ExamType)} options={EXAM_TYPES.map((t) => ({ value: t, label: EXAM_TYPE_LABELS[t] }))} searchPlaceholder="Search kinds…" />
          <TextField label="First day" required type="date" value={d.startDate} disabled={!editable} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
          <TextField label="Last day" required type="date" value={d.endDate} min={d.startDate} disabled={!editable} onChange={(e) => set('endDate', e.target.value)} error={errors.endDate} />
          <TextField label="Marks due by" required type="date" value={d.marksDueDate} min={d.endDate} disabled={!editable} onChange={(e) => set('marksDueDate', e.target.value)} error={errors.marksDueDate} />
          {active && <ComboboxField label="Counts in" value={d.combineKey} disabled={!editable} onChange={(v) => set('combineKey', v)} options={combineOptions(active, exam.classOfferingIds)} searchPlaceholder="Search…" hint="Optional." />}
          <ComboboxField label="Report card layout" value={d.layoutId} disabled={!editable} onChange={(v) => set('layoutId', v)} options={layoutOptions(layouts.data ?? [])} searchPlaceholder="Search layouts…" hint="Optional now. Needed before results." />
        </div>
        <TextareaField label="Instructions for students" containerClassName="mt-3" rows={2} maxLength={1000} value={d.instructions} disabled={!editable} onChange={(e) => set('instructions', e.target.value)} hint="Optional. Printed on the hall tickets." />
        <p className="mt-3 text-[13px] text-muted">
          Classes: {Object.values(exam.classNames).join(', ')} · {plural(exam.paperCount, 'paper')} · Exam Rules version {pinned?.versionNumber ?? exam.rulesVersion}
          {active && active.rulesId !== exam.rulesId ? ` (version ${active.versionNumber} is now in use; this exam keeps the one it started with)` : ''}.
        </p>
        {editable && (
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => papers.mutate(undefined)} loading={papers.isPending} loadingText="Making…">
              <RefreshCw aria-hidden="true" /> Make Papers Again
            </Button>
            <Button
              onClick={() => {
                setError(null);
                setErrors({});
                save.mutate(undefined, { onError: (e) => (e instanceof ApiError && Object.keys(e.fieldErrors).length ? setErrors(e.fieldErrors) : setError(messageFor(e))) });
              }}
              loading={save.isPending}
              loadingText="Saving…"
              disabled={!dirty || !d.name.trim()}
            >
              <Save aria-hidden="true" /> Save Details
            </Button>
          </div>
        )}
        {!editable && exam.status !== 'CANCELLED' && can('exam:plan') && <p className="mt-3 text-[13px] text-muted">Details can no longer change: marks entry has started.</p>}
        {exam.status === 'CANCELLED' && (
          <Alert tone="warning" title="Cancelled" className="mt-3">
            {exam.cancelReason}
          </Alert>
        )}
      </Card>
      <ReadinessCard data={readiness} title="This exam" help={<p>What is still missing for this exam. Each Fix button opens the right step.</p>} />
      {cancellable && (
        <Card aria-label="Cancel this exam" className="border-danger/20">
          <p className="text-sm">
            <b>Cancel this exam.</b> <span className="text-muted">Nothing is deleted; the exam stays in the list as Cancelled.</span>
          </p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => setCancelOpen(true)}>
            <Ban aria-hidden="true" /> Cancel Exam
          </Button>
        </Card>
      )}
      <ConfirmDialog open={cancelOpen} onOpenChange={setCancelOpen} title={`Cancel ${exam.name}?`} description="Say why. The date sheet and hall tickets stop showing." confirmLabel="Cancel Exam" loadingLabel="Cancelling…" tone="danger" onConfirm={async () => {
          if (!reason.trim()) throw new FormProblem('Say why the exam is cancelled.');
          await cancel.mutateAsync(undefined);
        }}>
        <TextareaField label="Reason" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </ConfirmDialog>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── page

export function ExamPlannerPage() {
  const { examId } = useParams();
  const [params, setParams] = useSearchParams();
  const exam = useExam(examId);
  const readiness = useExamReadiness(examId);
  const raw = params.get('step');
  const step: PlannerStep = PLANNER_STEPS.some((s) => s.key === raw) ? (raw as PlannerStep) : 'details';
  const setStep = (s: PlannerStep) => setParams((p) => (p.set('step', s), p));

  if (exam.isLoading) return <Skeleton className="h-64 rounded-card" />;
  if (exam.isError || !exam.data) return <ErrorState error={exam.error} onRetry={() => void exam.refetch()} />;
  const e = exam.data;
  return (
    <div className="space-y-4">
      <div>
        <BackLink to="/exams">Exams</BackLink>
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {e.name} <ExamStatusBadge status={e.status} />
            </span>
          }
          description={`${EXAM_TYPE_LABELS[e.type]} · ${Object.values(e.classNames).join(', ')} · ${examDates(e)}`}
          actions={
            e.marks && (
              <Button asChild variant="outline" size="sm">
                <Link to={`/exams/${e.examId}/results`}>Open Results</Link>
              </Button>
            )
          }
        />
      </div>
      <TabIntro title="Exam planner">
        <p>{COPY.plannerIntro}</p>
      </TabIntro>
      <StepBar step={step} done={doneSteps(e, readiness.data)} onStep={setStep} />
      {step === 'details' && <DetailsStep key={e.revision} exam={e} readiness={readiness.data} />}
      {step === 'students' && <StudentsStep exam={e} />}
      {step === 'date-sheet' && <DateSheetStep exam={e} />}
      {step === 'rooms' && <RoomsStep exam={e} onStep={setStep} />}
      {step === 'hall-tickets' && <HallTicketsStep exam={e} onStep={setStep} />}
      {step === 'marks' && <MarksStep exam={e} onStep={setStep} />}
    </div>
  );
}
