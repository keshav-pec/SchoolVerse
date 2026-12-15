import { useState } from 'react';
import { Link } from 'react-router';
import { FileText, HandHeart, PauseCircle, PencilLine, PlayCircle } from 'lucide-react';
import { EXAM_OUTCOME_LABELS, type ExamDTO, type ExamResultRunDTO, type ExamStudentResultDTO } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { examApi, useExamMutation, useExplainResult, useHolds, useReportCards, useRulesVersion } from './api';
import { COPY, OUTCOME_TONES } from './help-copy';
import { ReportCardDialog } from './report-card-view';
import { CorrectionDialog, GraceDialog, HoldDialog } from './results-dialogs';

/** One subject's answer in a few words: "82 / 100 · B1", "Incomplete", "NA". */
export function subjectText(s: ExamStudentResultDTO['subjects'][number]): string {
  if (s.state === 'NOT_APPLICABLE') return 'NA';
  if (s.state === 'INCOMPLETE') return 'Incomplete';
  if (s.state === 'GRADES') return s.grade ?? s.parts.find((p) => p.status === 'LEVEL')?.text ?? 'Graded';
  return `${s.total} / ${s.outOf}${s.grade ? ` · ${s.grade}` : ''}`;
}

/** "How was this worked out?": each step from the approved marks to the grade, with the sheets and the rules version behind it. */
function Explain({ resultId, subjectId }: { resultId: string; subjectId: string }) {
  const q = useExplainResult(resultId, subjectId);
  if (q.isLoading) return <Skeleton className="h-40" role="status" aria-label="Loading the steps" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const e = q.data;
  return (
    <section aria-label="How was this worked out?" className="space-y-2">
      <h3 className="text-base font-bold">How was this worked out?</h3>
      <ol className="divide-y divide-line rounded-xl border border-line" aria-label="Steps">
        {e.subject.steps.map((s, i) => (
          <li key={i} className="flex gap-3 px-3 py-2 text-sm">
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-canvas text-[11px] font-bold">{i + 1}</span>
            <span className="min-w-0">
              <b className="font-semibold">{s.label}</b>
              <span className="block text-muted">{s.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      {e.subject.reasons.length > 0 && (
        <ul className="space-y-0.5 text-sm font-semibold">
          {e.subject.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      {e.subject.attempt && <p className="text-sm">{e.subject.attempt}</p>}
      <p className="text-[13px] text-muted">
        Exam Rules version {e.rulesVersion}. Marks from{' '}
        {e.sheets.map((s, i) => (
          <span key={s.sheetId}>
            {i > 0 && ', '}
            <Link to={`/exams/mark-sheets/${s.sheetId}`} className="font-semibold text-brand hover:underline">
              {s.title}
            </Link>
            {s.approvedBy ? ` (approved by ${s.approvedBy}${s.approvedAt ? `, ${formatDateTime(s.approvedAt)}` : ''})` : ''}
          </span>
        ))}
        .
      </p>
    </section>
  );
}

/** One student's result: the outcome in words, every subject, how the chosen one was worked out, and what can be done about it. */
export function StudentResultPanel({ exam, run, result, held, subjectId, onSubject, onClose }: { exam: ExamDTO; run: ExamResultRunDTO; result: ExamStudentResultDTO | null; held: boolean; subjectId: string | null; onSubject: (id: string) => void; onClose: () => void }) {
  const { can } = useAuth();
  const [dialog, setDialog] = useState<'correct' | 'grace' | 'hold' | null>(null);
  const [cardId, setCardId] = useState<string | null>(null);
  const rules = useRulesVersion(exam.rulesId, !!result && can('exam:correct'));
  const holds = useHolds(exam.examId, held && can('exam:result:release'));
  const cards = useReportCards(exam.examId, run.sectionOfferingId, !!result);
  const lift = useExamMutation((id: string) => examApi.liftHold(exam.examId, id), { success: 'Hold removed. Release the report card when you are ready.' });
  if (!result) return null;
  const subject = result.subjects.find((s) => s.subjectId === subjectId) ?? null;
  const card = cards.data?.find((c) => c.studentId === result.studentId);
  const hold = holds.data?.find((h) => h.studentId === result.studentId);
  const grace = rules.data?.grace;
  return (
    <>
      <Drawer open onOpenChange={(o) => !o && onClose()}>
        <DrawerContent title={result.fullName} description={`${run.sectionLabel}${result.rollNumber ? ` · Roll ${result.rollNumber}` : ''} · ${exam.name}`}>
          <DrawerBody className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={OUTCOME_TONES[result.outcome]}>{EXAM_OUTCOME_LABELS[result.outcome]}</Badge>
              {result.total && (
                <span className="text-sm">
                  Total <b>{result.total}</b> out of {result.outOf} · <b>{result.percent}%</b>
                  {result.grade ? ` · Grade ${result.grade}` : ''}
                </span>
              )}
            </div>
            {result.outcome !== 'PASS' && <p className="text-sm">{result.outcomeText}</p>}
            {held && (
              <Alert tone="warning" title="On hold">
                {hold?.reason ? `“${hold.reason}” — ${hold.heldBy ?? 'the office'}, ${formatDateTime(hold.heldAt)}. ` : ''}
                The parent sees “Results not yet released”.
              </Alert>
            )}
            <section aria-label="Subjects">
              <h3 className="text-base font-bold">Subjects</h3>
              <ul className="mt-1.5 space-y-1.5">
                {result.subjects.map((s) => (
                  <li key={s.subjectId}>
                    <button
                      type="button"
                      aria-pressed={s.subjectId === subjectId}
                      onClick={() => onSubject(s.subjectId)}
                      className={cn('flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm', s.subjectId === subjectId ? 'border-brand bg-brand-soft' : 'border-line hover:border-brand/40')}
                    >
                      <span>
                        <b className="font-semibold">{s.subjectName}</b>
                        <span className="block text-[13px] text-muted">{s.parts.map((p) => `${p.name} ${p.text || 'not entered'}`).join(' · ')}</span>
                      </span>
                      <span className="text-right">
                        <b className="tabular-nums">{subjectText(s)}</b>
                        {s.grace && <span className="block text-[12px] text-muted">includes {s.grace} grace</span>}
                        {s.outcome === 'NOT_MET' && <span className="block text-[12px] font-semibold text-danger">Not met</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            {subject ? <Explain resultId={result.resultId} subjectId={subject.subjectId} /> : <p className="text-[13px] text-muted">Click a subject to see how it was worked out{can('exam:correct') ? ', correct a mark or give grace marks' : ''}.</p>}
            {subject && subject.state !== 'NOT_APPLICABLE' && can('exam:correct') && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-2">
                  {subject.sheetId && (
                    <Button variant="outline" size="sm" onClick={() => setDialog('correct')}>
                      <PencilLine aria-hidden="true" /> Request Correction
                    </Button>
                  )}
                  {subject.state === 'RESULT' && (
                    <Button variant="outline" size="sm" onClick={() => setDialog('grace')} disabled={!grace?.allowed}>
                      <HandHeart aria-hidden="true" /> Give Grace Marks
                    </Button>
                  )}
                </div>
                {subject.state === 'RESULT' && grace && !grace.allowed && <p className="text-[13px] text-muted">{COPY.graceNotAllowed}</p>}
              </div>
            )}
          </DrawerBody>
          <DrawerFooter>
            {can('exam:result:release') &&
              (held ? (
                <Button variant="outline" onClick={() => lift.mutate(result.studentId)} loading={lift.isPending} loadingText="Removing…">
                  <PlayCircle aria-hidden="true" /> Remove Hold
                </Button>
              ) : (
                <Button variant="outline" onClick={() => setDialog('hold')}>
                  <PauseCircle aria-hidden="true" /> Hold Result
                </Button>
              ))}
            <Button variant="outline" onClick={() => card && setCardId(card.reportCardId)} disabled={!card} title={card ? undefined : 'The report card is not made yet.'}>
              <FileText aria-hidden="true" /> {card ? 'View Report Card' : 'No Report Card Yet'}
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
      {dialog === 'correct' && subject?.sheetId && <CorrectionDialog target={{ sheetId: subject.sheetId, studentId: result.studentId, fullName: result.fullName, subjectName: subject.subjectName, parts: subject.parts }} onClose={() => setDialog(null)} />}
      {dialog === 'grace' && subject && <GraceDialog examId={exam.examId} run={run} cap={grace?.capPerSubject ?? null} preset={{ studentId: result.studentId, subjectId: subject.subjectId }} onClose={() => setDialog(null)} />}
      {dialog === 'hold' && <HoldDialog examId={exam.examId} student={result} onClose={() => setDialog(null)} />}
      <ReportCardDialog reportCardId={cardId} onClose={() => setCardId(null)} />
    </>
  );
}
