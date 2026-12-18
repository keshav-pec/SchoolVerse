import { useState } from 'react';
import { Link } from 'react-router';
import { ClipboardCheck, LockOpen, UserRoundCog } from 'lucide-react';
import { plural, EXAM_SHEET_STATE_LABELS, type ExamDTO, type ExamSheetSummaryDTO } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { FormProblem } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { examApi, useExamMutation, useExamSheets, usePlanningOptions } from './api';
import { DeadEnd } from './bits';
import { COPY, SHEET_STATE_TONES, type PlannerStep } from './help-copy';

/** Planner step "Marks": open marks entry once the plan is ready, then follow each sheet and hand one to another teacher if needed. */

function HandOverDialog({ exam, sheet, onClose }: { exam: ExamDTO; sheet: ExamSheetSummaryDTO; onClose: () => void }) {
  const options = usePlanningOptions(exam.examId);
  const [employeeId, setEmployeeId] = useState('');
  const [reason, setReason] = useState('');
  const assign = useExamMutation(() => examApi.assignSheet(sheet.sheetId, { employeeId, reason: reason.trim() }), { quiet: true, success: (s) => `${s.title} is now with ${s.assignedName ?? 'the new teacher'}.` });
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Hand over ${sheet.title}`}
      description={COPY.handOverHelp}
      confirmLabel="Hand Over"
      loadingLabel="Handing over…"
      onConfirm={async () => {
        if (!employeeId) throw new FormProblem('Choose the teacher who will enter these marks.');
        if (!reason.trim()) throw new FormProblem('Say why the sheet is handed over.');
        await assign.mutateAsync(undefined);
      }}
    >
      <div className="space-y-3">
        <ComboboxField
          label="Give it to"
          required
          value={employeeId}
          onChange={setEmployeeId}
          placeholder="Choose…"
          searchPlaceholder="Search staff…"
          options={(options.data?.staff ?? []).filter((s) => s.employeeId !== sheet.assignedEmployeeId).map((s) => ({ value: s.employeeId, label: s.fullName, hint: s.employeeCode }))}
        />
        <TextareaField label="Reason" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Mrs Sharma is on leave until the 20th." />
      </div>
    </ConfirmDialog>
  );
}

function SheetList({ exam }: { exam: ExamDTO }) {
  const { can } = useAuth();
  const sheets = useExamSheets(exam.examId);
  const [handOver, setHandOver] = useState<ExamSheetSummaryDTO | null>(null);
  if (sheets.isLoading) return <Skeleton className="h-40 rounded-card" />;
  if (sheets.isError) return <ErrorState error={sheets.error} onRetry={() => void sheets.refetch()} />;
  const list = sheets.data ?? [];
  const m = exam.marks;
  return (
    <Card aria-label="Marks sheets">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <HelpHeading title="Marks sheets" help={<p>One sheet for each section and subject, given to its subject teacher. Remarks go to the class teacher.</p>} helpLabel="About marks sheets" className="text-base font-bold" />
        {can('exam:marks:review') && (
          <Button asChild size="sm" variant="outline">
            <Link to={`/exams/review`}>
              <ClipboardCheck aria-hidden="true" /> Go To Marks Review
            </Link>
          </Button>
        )}
      </div>
      {m && (
        <p className="mt-1 text-[13px] text-muted" data-testid="sheet-counts">
          {plural(m.sheets, 'sheet')}: {m.approved} approved · {m.submitted} waiting for review · {m.returned} sent back · {m.inProgress} in progress · {m.notStarted} not started. Marks due {formatDateOnly(exam.marksDueDate)}.
        </p>
      )}
      {m && m.sheets > 0 && m.approved === m.sheets && (
        <p className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-success-soft px-3 py-2 text-sm font-semibold text-success">
          All marks are approved. The results come next.
          <Button asChild size="sm">
            <Link to={`/exams/${exam.examId}/results`}>Go To Results</Link>
          </Button>
        </p>
      )}
      <ul className="mt-2 divide-y divide-line">
        {list.map((s) => (
          <li key={s.sheetId} className="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-center sm:justify-between" aria-label={s.title}>
            <span className="min-w-0 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <b className="font-semibold">{s.title}</b> <Badge tone={SHEET_STATE_TONES[s.state]}>{EXAM_SHEET_STATE_LABELS[s.state]}</Badge>
                {s.overdue && <Badge tone="danger">Late</Badge>}
              </span>
              <span className="text-muted">
                {s.assignedName ?? <span className="font-semibold text-danger">No teacher yet: hand it to someone</span>} · {s.counts.entered} of {s.counts.expected} entered
              </span>
            </span>
            <span className="flex gap-2">
              {s.state !== 'APPROVED' && (
                <Button size="sm" variant="outline" onClick={() => setHandOver(s)} aria-label={`Hand over ${s.title}`}>
                  <UserRoundCog aria-hidden="true" /> Hand Over
                </Button>
              )}
              <Button asChild size="sm" variant="outline">
                <Link to={`/exams/mark-sheets/${s.sheetId}`} aria-label={`Open ${s.title}`}>
                  Open
                </Link>
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {handOver && <HandOverDialog exam={exam} sheet={handOver} onClose={() => setHandOver(null)} />}
    </Card>
  );
}

export function MarksStep({ exam, onStep }: { exam: ExamDTO; onStep: (s: PlannerStep) => void }) {
  const [confirm, setConfirm] = useState(false);
  const open = useExamMutation(() => examApi.openMarks(exam.examId, exam.revision), { quiet: true, success: (e) => `Marks entry is open: ${plural(e.marks?.sheets ?? 0, 'sheet')} made.` });
  if (exam.status === 'CANCELLED') return <p className="text-sm text-muted">This exam was cancelled.</p>;
  if (exam.marks) return <SheetList exam={exam} />;

  const unconfirmed = exam.sectionLists.filter((s) => s.state !== 'CONFIRMED').length;
  if (unconfirmed > 0)
    return (
      <DeadEnd title="Confirm the student lists first" to={`/exams/${exam.examId}?step=students`} action="Go To Students">
        {plural(unconfirmed, 'section')} still {unconfirmed === 1 ? 'needs' : 'need'} a confirmed list. Marks sheets are made from those lists.
      </DeadEnd>
    );
  if (exam.paperCount > 0 && (!exam.dateSheet.publishedVersion || exam.dateSheet.changedSincePublish))
    return (
      <DeadEnd title="Publish the date sheet first" to={`/exams/${exam.examId}?step=date-sheet`} action="Go To Date Sheet">
        {exam.dateSheet.changedSincePublish ? 'The date sheet changed after it was published. Publish it again.' : 'Marks entry opens once the date sheet is published.'}
      </DeadEnd>
    );
  return (
    <Card aria-label="Open marks entry">
      <HelpHeading title="Open marks entry" help={<p>{COPY.marksStepIntro}</p>} helpLabel="About marks entry" className="text-base font-bold" />
      <p className="mt-1 text-sm text-muted">{COPY.marksStepIntro}</p>
      <p className="mt-1 text-[13px] text-muted">
        Check the rooms and duties first: they cannot change afterwards.{' '}
        <button type="button" className="font-semibold text-brand hover:underline" onClick={() => onStep('rooms')}>
          Go To Rooms & Duties
        </button>
      </p>
      <Button className="mt-3" onClick={() => setConfirm(true)}>
        <LockOpen aria-hidden="true" /> Open Marks Entry
      </Button>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={`Open marks entry for ${exam.name}?`} description={COPY.openMarksWarning} confirmLabel="Open Marks Entry" loadingLabel="Opening…" onConfirm={async () => void (await open.mutateAsync(undefined))} />
    </Card>
  );
}
