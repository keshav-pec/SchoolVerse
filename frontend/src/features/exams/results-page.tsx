import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Calculator, Check, CheckCircle2, CircleAlert, Download, FileText, HandHeart, ListChecks, Printer, RotateCcw, Send, TriangleAlert, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { plural, EXAM_ATTENTION_LABELS, EXAM_CARD_STATUS_LABELS, EXAM_DECISION_STATUS_LABELS, EXAM_OUTCOME_LABELS, EXAM_RUN_STATUS_LABELS, EXAM_TYPE_LABELS, type ExamDTO, type ExamGraceDTO, type ExamReportCardBuildDTO, type ExamResultRunDTO, type ExamResultStep, type ExamResultsReadinessDTO, type ExamResultsSectionDTO, type Permission } from '@shared';
import { BackLink } from '@/components/sv/back-link';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ChecklistHeading } from '@/components/sv/done-fold';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { usePrintArea } from '@/components/sv/print-area';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useListParams } from '@/hooks/use-list-params';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { ContextBar } from '../students/students-layout';
import { EX, examApi, useExam, useExamMutation, useExams, useGrace, useReportCards, useResultsReadiness, useRulesVersion, useSectionResults } from './api';
import { DeadEnd, ExamStatusBadge } from './bits';
import { CARD_TONES, COPY, DECISION_TONES, OUTCOME_TONES } from './help-copy';
import { examDates, nextStep } from './overview-page';
import { ReportCardDialog, ReportCardView, staffCardPdf, useFileDownload } from './report-card-view';
import { GraceDialog, graceCapText, RejectDialog, ReleaseDialog, SupplementaryDialog } from './results-dialogs';
import { StudentResultPanel, subjectText } from './results-student';

/**
 * Module 10 Part 6 — Results of one exam (`/exams/:examId/results?section=&tab=&show=&student=&subject=&kind=`): the steps Marks → Check →
 * Approve → Release with one main button that always does the next step, what needs attention, the result table with "How was this worked
 * out?", grace marks and report cards. `/exams/results` lists the exams that have marks.
 */

type Can = (p: Permission) => boolean;

// ───────────────────────────────────────────────────────────── the next step

export interface ResultsAction {
  kind: 'FIX' | 'CALCULATE' | 'APPROVE' | 'REPORT_CARDS' | 'RELEASE' | 'WAIT' | 'DONE';
  /** The sections this step is about. */
  sections: ExamResultsSectionDTO[];
  text: string;
}

/** The earliest step this person can do now. Sections move on their own: 8-A can be released while 8-B still has marks missing. */
export function resultsAction(sections: ExamResultsSectionDTO[], can: Can): ResultsAction {
  const at = (step: ExamResultStep) => sections.filter((s) => s.step === step);
  const names = (list: ExamResultsSectionDTO[]) => list.map((s) => s.label).join(', ');
  const office = can('exam:plan') || can('exam:result:release');
  const calculate = at('CALCULATE');
  if (office && calculate.length) return { kind: 'CALCULATE', sections: calculate, text: `All marks are approved in ${names(calculate)}. Work out the results.` };
  const approve = at('APPROVE').filter((s) => s.run?.canApprove);
  if (approve.length) return { kind: 'APPROVE', sections: approve, text: `Check the results of ${names(approve)} below, then approve them.` };
  const cards = at('REPORT_CARDS');
  if (office && cards.length) return { kind: 'REPORT_CARDS', sections: cards, text: `The results of ${names(cards)} are approved. Make the report cards.` };
  const release = at('RELEASE');
  if (can('exam:result:release') && release.length) return { kind: 'RELEASE', sections: release, text: `Report cards are ready in ${names(release)}. Look at a few, then release them to parents.` };
  const marks = at('MARKS');
  if (marks.length) return { kind: 'FIX', sections: marks, text: `Marks are not ready in ${names(marks)}. The list below says what is missing and who can fix it.` };
  if (at('APPROVE').length) return { kind: 'WAIT', sections: at('APPROVE'), text: at('APPROVE')[0]!.run?.whyNotApprove ?? 'Waiting for an exam approver.' };
  if (calculate.length || cards.length) return { kind: 'WAIT', sections: [...calculate, ...cards], text: 'The exam office does the next step.' };
  if (release.length) return { kind: 'WAIT', sections: release, text: 'The report cards are ready. The School Admin releases them.' };
  return { kind: 'DONE', sections: [], text: 'Every report card is released or on hold.' };
}

const STEPS: { key: string; label: string; steps: ExamResultStep[] }[] = [
  { key: 'marks', label: 'Marks', steps: ['MARKS'] },
  { key: 'check', label: 'Check', steps: ['CALCULATE'] },
  { key: 'approve', label: 'Approve', steps: ['APPROVE'] },
  { key: 'release', label: 'Release', steps: ['REPORT_CARDS', 'RELEASE'] },
];

function StepBar({ r }: { r: ExamResultsReadinessDTO }) {
  const n = r.sections.length;
  const sum = (f: (s: ExamResultsSectionDTO) => number) => r.sections.reduce((a, s) => a + f(s), 0);
  const counts = [
    `${sum((s) => s.sheets.approved)} of ${plural(sum((s) => s.sheets.expected), 'sheet')} approved`,
    `${r.sections.filter((s) => s.run && !s.run.outOfDate).length} of ${plural(n, 'section')} worked out`,
    `${r.sections.filter((s) => s.run?.status === 'APPROVED' && !s.run.outOfDate).length} of ${plural(n, 'section')} approved`,
    `${r.counts.released} of ${plural(r.counts.students, 'student')} released${r.counts.held ? ` · ${r.counts.held} on hold` : ''}`,
  ];
  const current = r.step === 'DONE' ? STEPS.length : STEPS.findIndex((s) => s.steps.includes(r.step));
  return (
    <ol aria-label="Result steps" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {STEPS.map((s, i) => (
        <li key={s.key} aria-current={i === current ? 'step' : undefined} className={cn('flex items-start gap-2 rounded-xl border px-3 py-2', i === current ? 'border-brand bg-brand-soft' : 'border-line bg-white')}>
          <span className={cn('grid size-6 shrink-0 place-items-center rounded-full text-[12px] font-bold', i < current ? 'bg-success text-white' : i === current ? 'bg-brand text-white' : 'bg-canvas')}>{i < current ? <Check className="size-3.5" aria-label="done" /> : i + 1}</span>
          <span className="min-w-0 text-sm">
            <b className="block font-semibold">{s.label}</b>
            <span className="text-[13px] text-muted">{counts[i]}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

// ───────────────────────────────────────────────────────────── needs attention

function Attention({ r, can, cardRef, kind, onKind }: { r: ExamResultsReadinessDTO; can: Can; cardRef: React.RefObject<HTMLDivElement | null>; kind: string; onKind: (k: string) => void }) {
  if (r.rows.length === 0) return null;
  const kinds = [...new Set(r.rows.map((x) => x.kind))];
  const rows = r.rows.filter((x) => !kind || x.kind === kind);
  const blocking = r.rows.filter((x) => x.blocking).length;
  // The planner is for people who plan exams; anyone else is told who fixes it instead of getting a closed door.
  const usable = (to: string) => can('exam:plan') || !/^\/exams\/[0-9a-f-]+\?step=/.test(to);
  return (
    <div ref={cardRef}>
      <Card aria-label="Needs attention">
        <ChecklistHeading title="Needs attention" help={<p>{COPY.attentionHelp}</p>} helpLabel="About needs attention" left={blocking} toCheck={r.rows.length - blocking} />
        {kinds.length > 1 && (
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Show problems">
            {['', ...kinds].map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => onKind(k)} className={cn('rounded-pill border px-2.5 py-1 text-[13px] font-semibold', kind === k ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white')}>
                {k ? `${EXAM_ATTENTION_LABELS[k as (typeof kinds)[number]]} (${r.rows.filter((x) => x.kind === k).length})` : 'All'}
              </button>
            ))}
          </div>
        )}
        <ul className="mt-2 space-y-2">
          {rows.map((x, i) => (
            <li key={`${x.kind}-${x.sheetId ?? x.studentId ?? x.sectionOfferingId}-${i}`} className="flex flex-col gap-1.5 rounded-xl bg-canvas px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span className="flex items-start gap-2">
                {x.blocking ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Stops the release" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Check" />}
                <span>
                  {x.message} <span className="text-muted">Who can fix it: {x.who}.</span>
                </span>
              </span>
              {x.fix && usable(x.fix.to) && (
                <Button asChild size="sm" variant="outline">
                  <Link to={x.fix.to} aria-label={`${x.fix.label}: ${x.message}`}>
                    {x.fix.label}
                  </Link>
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── result table

const SHOWS = [
  { key: '', label: 'Everyone' },
  { key: 'not-met', label: 'Not met' },
  { key: 'incomplete', label: 'Incomplete' },
  { key: 'changed', label: 'Changed since last time' },
  { key: 'held', label: 'On hold' },
] as const;

function ResultTable({ run, held, show, onShow, onOpen }: { run: ExamResultRunDTO; held: Set<string>; show: string; onShow: (k: string) => void; onOpen: (studentId: string, subjectId?: string) => void }) {
  const match = (k: string) => run.results.filter((r) => (k === 'not-met' ? r.outcome === 'NOT_MET' : k === 'incomplete' ? r.outcome === 'INCOMPLETE' : k === 'changed' ? r.changed : k === 'held' ? held.has(r.studentId) : true));
  const rows = match(show);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show students">
        {SHOWS.map((s) => {
          const n = match(s.key).length;
          if (n === 0 && s.key !== '' && s.key !== show) return null;
          return (
            <button key={s.key} type="button" aria-pressed={show === s.key} onClick={() => onShow(s.key)} className={cn('rounded-pill border px-2.5 py-1 text-[13px] font-semibold', show === s.key ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white')}>
              {s.label} ({n})
            </button>
          );
        })}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">Nobody here.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-sm" aria-label={`Results of ${run.sectionLabel}`}>
            <thead>
              <tr className="border-b border-line bg-canvas text-left text-[13px] text-muted">
                <th scope="col" className="sticky left-0 z-10 bg-canvas px-3 py-2 font-semibold">
                  Student
                </th>
                {run.subjects.map((s) => (
                  <th key={s.subjectId} scope="col" className="px-3 py-2 font-semibold whitespace-nowrap">
                    {s.name}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2 font-semibold">
                  Total
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Grade
                </th>
                <th scope="col" className="min-w-48 px-3 py-2 font-semibold">
                  Result
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.studentId} aria-label={r.fullName} className="border-b border-line/60 align-top last:border-0">
                  <th scope="row" className="sticky left-0 z-10 bg-white px-3 py-2 text-left font-semibold">
                    <button type="button" className="text-left hover:text-brand hover:underline" onClick={() => onOpen(r.studentId)}>
                      {r.fullName}
                    </button>
                    <span className="block text-[12px] font-normal text-muted">{r.rollNumber ? `Roll ${r.rollNumber}` : 'No roll number'}</span>
                  </th>
                  {run.subjects.map((head) => {
                    const s = r.subjects.find((x) => x.subjectId === head.subjectId);
                    if (!s || s.state === 'NOT_APPLICABLE')
                      return (
                        <td key={head.subjectId} className="px-3 py-2 text-muted" title="Not taking this subject">
                          NA
                        </td>
                      );
                    return (
                      <td key={head.subjectId} className="px-3 py-2 whitespace-nowrap">
                        <button type="button" className="text-left tabular-nums hover:text-brand hover:underline" aria-label={`${head.name} of ${r.fullName}: ${subjectText(s)}. How was this worked out?`} onClick={() => onOpen(r.studentId, head.subjectId)}>
                          {subjectText(s)}
                        </button>
                        {s.outcome === 'NOT_MET' && <span className="block text-[12px] font-semibold text-danger">Not met</span>}
                        {s.grace && <span className="block text-[12px] text-muted">includes {s.grace} grace</span>}
                        {s.attempt && <span className="block text-[12px] text-muted">Supplementary taken</span>}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                    {r.total ? `${r.total} / ${r.outOf}` : '—'}
                    {r.percent && <span className="block text-[12px] text-muted">{r.percent}%</span>}
                  </td>
                  <td className="px-3 py-2 font-semibold">{r.grade ?? '—'}</td>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={OUTCOME_TONES[r.outcome]}>{EXAM_OUTCOME_LABELS[r.outcome]}</Badge>
                      {held.has(r.studentId) && <Badge tone="sun">On hold</Badge>}
                      {r.changed && <Badge tone="lavender">Changed</Badge>}
                    </span>
                    {r.outcome !== 'PASS' && r.reasons.length > 0 && <span className="mt-1 block text-[13px] text-muted">{r.reasons.join(' ')}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ResultsTab({ exam, section, held, params, setParam }: { exam: ExamDTO; section: ExamResultsSectionDTO; held: Set<string>; params: URLSearchParams; setParam: (u: Record<string, string | null>) => void }) {
  const q = useSectionResults(exam.examId, section.sectionOfferingId);
  if (q.isLoading) return <Skeleton className="h-56 rounded-card" role="status" aria-label="Loading results" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const run = q.data;
  if (!run)
    return (
      <Card>
        <p className="text-sm text-muted">
          The results of {section.label} are not worked out yet. {section.step === 'MARKS' ? 'First the marks must be approved: see Needs attention above.' : 'Press Calculate Results above.'}
        </p>
      </Card>
    );
  return (
    <Card aria-label={`Results of ${run.sectionLabel}`} className="space-y-3">
      <div>
        <HelpHeading
          title={
            <>
              {run.sectionLabel} results <Badge tone={run.outOfDate ? 'warning' : run.status === 'APPROVED' ? 'success' : 'sun'}>{run.outOfDate ? 'Out of date' : EXAM_RUN_STATUS_LABELS[run.status]}</Badge>
            </>
          }
          help={<p>{COPY.tableHelp}</p>}
          helpLabel="About the result table"
        />
        <p className="mt-0.5 text-[13px] text-muted">
          {plural(run.counts.students, 'student')}: {run.counts.pass} pass · {run.counts.notMet} not met · {run.counts.incomplete} incomplete. Worked out {formatDateTime(run.calculatedAt)}
          {run.calculatedBy ? ` by ${run.calculatedBy}` : ''}
          {run.approvedAt ? `, approved ${formatDateTime(run.approvedAt)}${run.approvedBy ? ` by ${run.approvedBy}` : ''}` : ''}.
        </p>
      </div>
      {run.outOfDate && (
        <Alert tone="warning" title="These results are out of date">
          A mark, grace marks or the student list changed after they were worked out. {section.step === 'MARKS' ? 'Fix the marks first, then calculate again.' : 'Press Calculate Results to work them out again.'}
        </Alert>
      )}
      <ResultTable run={run} held={held} show={params.get('show') ?? ''} onShow={(k) => setParam({ show: k })} onOpen={(student, subject) => setParam({ student, subject: subject ?? null })} />
      <StudentResultPanel exam={exam} run={run} result={run.results.find((r) => r.studentId === params.get('student')) ?? null} held={held.has(params.get('student') ?? '')} subjectId={params.get('subject')} onSubject={(subject) => setParam({ subject })} onClose={() => setParam({ student: null, subject: null })} />
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── report cards

function CardsTab({ exam, section, held, failed, onRetry, retrying }: { exam: ExamDTO; section: ExamResultsSectionDTO; held: Set<string>; failed: ExamReportCardBuildDTO['failed']; onRetry: (ids: string[]) => void; retrying: boolean }) {
  const q = useReportCards(exam.examId, section.sectionOfferingId);
  const [open, setOpen] = useState<string | null>(null);
  const { download, busy } = useFileDownload();
  const cards = q.data ?? [];
  const { print, area } = usePrintArea(() => cards.map((c) => <ReportCardView key={c.reportCardId} content={c.content} className="sv-page-break border-0" />));
  if (q.isLoading) return <Skeleton className="h-56 rounded-card" role="status" aria-label="Loading report cards" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <Card aria-label={`Report cards of ${section.label}`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <HelpHeading title={`${section.label} report cards`} help={<p>{COPY.cardsHelp}</p>} helpLabel="About report cards" />
        {cards.length > 0 && (
          <Button size="sm" variant="outline" onClick={print}>
            <Printer aria-hidden="true" /> Print Section
          </Button>
        )}
      </div>
      {failed.length > 0 && (
        <Alert tone="danger" title={`${plural(failed.length, 'report card')} could not be made`}>
          <ul>
            {failed.map((f) => (
              <li key={f.studentId}>
                <b>{f.fullName}</b>: {f.message}
              </li>
            ))}
          </ul>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => onRetry(failed.map((f) => f.studentId))} loading={retrying} loadingText="Trying…">
            <RotateCcw aria-hidden="true" /> Try Again
          </Button>
        </Alert>
      )}
      {cards.length === 0 ? (
        <p className="text-sm text-muted">No report cards yet. They are made from the approved results: {section.step === 'REPORT_CARDS' ? 'press Make Report Cards above.' : 'finish the steps above first.'}</p>
      ) : (
        <ul className="divide-y divide-line">
          {cards.map((c) => (
            <li key={c.reportCardId} aria-label={c.fullName} className="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="min-w-0 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <b className="font-semibold">{c.fullName}</b> <Badge tone={CARD_TONES[c.status]}>{EXAM_CARD_STATUS_LABELS[c.status]}</Badge>
                  {held.has(c.studentId) && <Badge tone="sun">On hold</Badge>}
                </span>
                <span className="text-muted">
                  Version {c.versionNumber} · made {formatDateTime(c.builtAt)}
                  {c.status === 'READY' && c.versionNumber > 1 ? ' · parents still see the older version until you release this one' : ''}
                </span>
              </span>
              <span className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setOpen(c.reportCardId)} aria-label={`View the report card of ${c.fullName}`}>
                  <FileText aria-hidden="true" /> View
                </Button>
                <Button size="sm" variant="outline" loading={busy === staffCardPdf(c)[0]} loadingText="Preparing…" onClick={() => void download(...staffCardPdf(c))} aria-label={`Download the PDF of ${c.fullName}`}>
                  <Download aria-hidden="true" /> PDF
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <ReportCardDialog reportCardId={open} onClose={() => setOpen(null)} />
      {area}
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── grace marks

const briefText = (b: ExamGraceDTO['before']) => (b ? `${b.total ?? '—'}${b.grade ? ` (${b.grade})` : ''} ${EXAM_OUTCOME_LABELS[b.outcome]}` : '—');

function GraceTab({ exam, section }: { exam: ExamDTO; section: ExamResultsSectionDTO }) {
  const { can } = useAuth();
  const q = useGrace(exam.examId);
  const rules = useRulesVersion(exam.rulesId);
  const run = useSectionResults(exam.examId, section.sectionOfferingId);
  const [give, setGive] = useState(false);
  const [reject, setReject] = useState<ExamGraceDTO | null>(null);
  const approve = useExamMutation((id: string) => examApi.approveGrace(id), { success: 'Grace marks approved. Calculate the results again to use them.' });
  const refuse = useExamMutation(({ id, note }: { id: string; note: string }) => examApi.rejectGrace(id, note), { quiet: true, success: 'Grace marks rejected.' });
  if (q.isLoading || rules.isLoading) return <Skeleton className="h-40 rounded-card" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const allowed = rules.data?.grace.allowed ?? false;
  const list = (q.data ?? []).filter((g) => g.sectionLabel === section.label);
  return (
    <Card aria-label="Grace marks" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <HelpHeading title={`Grace marks in ${section.label}`} help={<p>{COPY.graceHelpTab}</p>} helpLabel="About grace marks" />
        {can('exam:correct') && allowed && (
          <Button size="sm" onClick={() => setGive(true)} disabled={!run.data}>
            <HandHeart aria-hidden="true" /> Give Grace Marks
          </Button>
        )}
      </div>
      {!allowed ? (
        <p className="text-sm text-muted">{COPY.graceNotAllowed}</p>
      ) : (
        <p className="text-[13px] text-muted">
          {graceCapText(rules.data?.grace.capPerSubject ?? null)}
          {!run.data && !run.isLoading ? ' Work out the results first, so you can see who needs them.' : ''}
        </p>
      )}
      {list.length === 0 ? (
        allowed && <p className="text-sm text-muted">No grace marks here yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {list.map((g) => (
            <li key={g.graceId} aria-label={`${g.fullName}, ${g.subjectName}`} className="flex flex-col gap-2 py-2.5 text-sm sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="flex flex-wrap items-center gap-2">
                  <b className="font-semibold">{g.fullName}</b> {g.subjectName} · +{g.amount} <Badge tone={DECISION_TONES[g.status]}>{EXAM_DECISION_STATUS_LABELS[g.status]}</Badge>
                </p>
                <p>
                  {briefText(g.before)} → <b>{briefText(g.after)}</b>
                </p>
                <p className="text-[13px] text-muted">
                  “{g.reason}” · {g.proposedBy ?? 'the office'}, {formatDateTime(g.proposedAt)}
                  {g.decidedAt ? ` · decided by ${g.decidedBy ?? 'the approver'}${g.note ? `: “${g.note}”` : ''}` : ''}
                </p>
                {g.status === 'PENDING' && !g.canDecide && g.whyNotDecide && <p className="text-[13px] text-muted">{g.whyNotDecide}</p>}
              </div>
              {g.canDecide && (
                <span className="flex shrink-0 gap-2">
                  <Button size="sm" onClick={() => approve.mutate(g.graceId)} loading={approve.isPending && approve.variables === g.graceId} loadingText="Approving…">
                    Approve
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setReject(g)}>
                    Reject
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {give && run.data && <GraceDialog examId={exam.examId} run={run.data} cap={rules.data?.grace.capPerSubject ?? null} onClose={() => setGive(false)} />}
      {reject && <RejectDialog open onClose={() => setReject(null)} title={`Reject grace marks for ${reject.fullName}?`} description="Nothing changes in the result." onReject={(note) => refuse.mutateAsync({ id: reject.graceId, note })} />}
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── page

const SECTION_WORDS: Record<ExamResultStep, string> = { MARKS: 'Marks not ready', CALCULATE: 'Ready to calculate', APPROVE: 'Waiting for approval', REPORT_CARDS: 'Approved', RELEASE: 'Ready to release', DONE: 'Released' };

function ResultsBody({ exam, r }: { exam: ExamDTO; r: ExamResultsReadinessDTO }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const { params, setParam } = useListParams();
  const attention = useRef<HTMLDivElement | null>(null);
  const [approving, setApproving] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [supplementary, setSupplementary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Record<string, ExamReportCardBuildDTO['failed']>>({});
  const action = resultsAction(r.sections, can);
  // Opens on the section the next step is about, so the table below the button is the one that matters.
  const section = r.sections.find((s) => s.sectionOfferingId === params.get('section')) ?? action.sections[0] ?? r.sections[0];
  const tab = ['results', 'cards', 'grace'].includes(params.get('tab') ?? '') ? params.get('tab')! : 'results';
  const held = new Set(r.rows.filter((x) => x.kind === 'RELEASE_ON_HOLD' && x.studentId).map((x) => x.studentId!));

  const work = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      toast.success(await fn());
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: EX });
    }
  };
  const calculate = () =>
    work(async () => {
      await examApi.calculate(exam.examId, action.sections.map((s) => s.sectionOfferingId));
      return `Results worked out for ${action.sections.map((s) => s.label).join(', ')}. Someone else approves them next.`;
    });
  const build = (sections: ExamResultsSectionDTO[], studentIds?: string[]) =>
    work(async () => {
      let made = 0;
      let bad = 0;
      for (const s of sections) {
        const done = await examApi.buildCards(s.run!.runId, studentIds);
        made += done.built + done.unchanged;
        bad += done.failed.length;
        setFailed((f) => ({ ...f, [s.sectionOfferingId]: done.failed }));
      }
      setParam({ tab: 'cards' });
      return bad ? `${plural(made, 'report card')} made, ${bad} could not be made. See the list.` : `${plural(made, 'report card')} made.`;
    });

  if (r.sections.length === 0 || !section)
    return (
      <Card>
        <p className="text-sm text-muted">Nobody is on this exam’s student lists yet, so there are no results to work out.</p>
      </Card>
    );
  return (
    <div className="space-y-4">
      <Card aria-label="Next step" className="space-y-3">
        <StepBar r={r} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className={cn('flex items-start gap-2 text-sm font-semibold', action.kind === 'DONE' && 'text-success')} data-testid="results-next">
            {action.kind === 'DONE' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <ListChecks className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />}
            {action.text}
          </p>
          {action.kind === 'FIX' && (
            <Button onClick={() => attention.current?.scrollIntoView?.({ behavior: 'smooth' })}>
              <Wrench aria-hidden="true" /> Fix Problems
            </Button>
          )}
          {action.kind === 'CALCULATE' && (
            <Button onClick={() => void calculate()} loading={busy} loadingText="Calculating…">
              <Calculator aria-hidden="true" /> Calculate Results
            </Button>
          )}
          {action.kind === 'APPROVE' && (
            <Button onClick={() => setApproving(true)}>
              <CheckCircle2 aria-hidden="true" /> Approve Results
            </Button>
          )}
          {action.kind === 'REPORT_CARDS' && (
            <Button onClick={() => void build(action.sections)} loading={busy} loadingText="Making…" disabled={!r.layoutApproved}>
              <FileText aria-hidden="true" /> Make Report Cards
            </Button>
          )}
          {action.kind === 'RELEASE' && (
            <Button onClick={() => setReleasing(true)}>
              <Send aria-hidden="true" /> Release Report Cards
            </Button>
          )}
          {action.kind === 'DONE' && exam.status === 'RELEASED' && can('exam:plan') && (
            <Button variant="outline" onClick={() => setSupplementary(true)}>
              Create Supplementary Exam
            </Button>
          )}
        </div>
        {!r.layoutApproved && (
          <Alert tone="warning" title="No approved report card layout">
            Report cards need one.{' '}
            <Link to={can('exam:plan') ? `/exams/${exam.examId}?step=details` : '/exams/rules?tab=layout'} className="font-semibold text-brand hover:underline">
              Choose A Layout
            </Link>
          </Alert>
        )}
      </Card>

      <Attention r={r} can={can} cardRef={attention} kind={params.get('kind') ?? ''} onKind={(kind) => setParam({ kind })} />

      {r.sections.length > 1 && (
        <div role="tablist" aria-label="Sections" className="flex gap-2 overflow-x-auto pb-1">
          {r.sections.map((s) => {
            const on = s.sectionOfferingId === section.sectionOfferingId;
            return (
              <button key={s.sectionOfferingId} type="button" role="tab" aria-selected={on} onClick={() => setParam({ section: s.sectionOfferingId, student: null, subject: null, show: null })} className={cn('shrink-0 rounded-xl border px-3 py-1.5 text-left text-sm', on ? 'border-brand bg-brand-soft' : 'border-line bg-white')}>
                <b className={cn('block font-semibold', on && 'text-brand')}>{s.label}</b>
                <span className="text-[12px] text-muted">{SECTION_WORDS[s.step]}</span>
              </button>
            );
          })}
        </div>
      )}

      <Tabs value={tab} onValueChange={(v) => setParam({ tab: v === 'results' ? null : v })}>
        <TabsList aria-label="What to see">
          <TabsTrigger value="results">Results</TabsTrigger>
          <TabsTrigger value="cards">Report Cards</TabsTrigger>
          <TabsTrigger value="grace">Grace Marks</TabsTrigger>
        </TabsList>
        <TabsContent value="results">
          <ResultsTab exam={exam} section={section} held={held} params={params} setParam={setParam} />
        </TabsContent>
        <TabsContent value="cards">
          <CardsTab exam={exam} section={section} held={held} failed={failed[section.sectionOfferingId] ?? []} onRetry={(ids) => void build([section], ids)} retrying={busy} />
        </TabsContent>
        <TabsContent value="grace">
          <GraceTab exam={exam} section={section} />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={approving}
        onOpenChange={setApproving}
        title="Approve these results?"
        description="After this, report cards can be made. A later change to a mark needs a correction."
        confirmLabel="Approve Results"
        loadingLabel="Approving…"
        onConfirm={async () => {
          try {
            for (const s of action.sections) await examApi.approveRun(s.run!.runId);
            toast.success(`Results approved for ${action.sections.map((s) => s.label).join(', ')}.`);
          } finally {
            void qc.invalidateQueries({ queryKey: EX });
          }
        }}
      >
        <ul className="space-y-0.5 text-sm">
          {action.sections.map((s) => (
            <li key={s.sectionOfferingId}>
              <b>{s.label}</b>: {plural(s.students, 'student')}
            </li>
          ))}
        </ul>
      </ConfirmDialog>
      {releasing && <ReleaseDialog readiness={r} onClose={() => setReleasing(false)} />}
      {supplementary && <SupplementaryDialog exam={exam} readiness={r} onClose={() => setSupplementary(false)} />}
    </div>
  );
}

export function ExamResultsPage() {
  const { examId } = useParams();
  const { can } = useAuth();
  const exam = useExam(examId);
  const own = !!exam.data && !exam.data.supplementaryOf;
  const r = useResultsReadiness(examId, own);
  if (exam.isLoading) return <Skeleton className="h-64 rounded-card" />;
  if (exam.isError || !exam.data) return <ErrorState error={exam.error} onRetry={() => void exam.refetch()} />;
  const e = exam.data;
  const notOpen = r.error instanceof ApiError && r.error.code === 'EXAM_MARKS_NOT_OPEN';
  return (
    <div className="space-y-4">
      <div>
        <BackLink to="/exams/results">Results</BackLink>
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {e.name} <ExamStatusBadge status={e.status} />
            </span>
          }
          description={`${EXAM_TYPE_LABELS[e.type]} · ${Object.values(e.classNames).join(', ')} · ${examDates(e)}`}
          actions={
            can('exam:plan') && (
              <Button asChild variant="outline" size="sm">
                <Link to={`/exams/${e.examId}`}>Open Planner</Link>
              </Button>
            )
          }
        />
      </div>
      <TabIntro title="How this works">
        <p>{COPY.resultsIntro}</p>
      </TabIntro>
      {e.supplementaryOf ? (
        <DeadEnd title={`This exam counts in ${e.supplementaryOf.name}`} to={`/exams/${e.supplementaryOf.examId}/results`} action={`Open Results Of ${e.supplementaryOf.name}`}>
          {COPY.supplementaryResults}
        </DeadEnd>
      ) : r.isLoading ? (
        <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading results" />
      ) : notOpen ? (
        e.status === 'CANCELLED' || !can('exam:plan') ? (
          <Alert tone="info">{messageFor(r.error)}</Alert>
        ) : (
          <DeadEnd title="Marks entry has not started" to={`/exams/${e.examId}?step=marks`} action="Go To Marks">
            Results come from approved marks. Open marks entry first.
          </DeadEnd>
        )
      ) : r.isError || !r.data ? (
        <ErrorState error={r.error} onRetry={() => void r.refetch()} />
      ) : (
        <ResultsBody exam={e} r={r.data} />
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── the list of exams

function ResultsList() {
  const ctx = useStudentContext();
  const q = useExams(ctx.locationId, ctx.sessionId);
  if (ctx.loading || q.isLoading) return <Skeleton className="h-48 rounded-card" />;
  if (!ctx.locationId || !ctx.sessionId) return <Alert tone="warning">Choose a school year and campus above.</Alert>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const exams = (q.data ?? []).filter((e) => e.marks && e.status !== 'CANCELLED').sort((a, b) => b.startDate.localeCompare(a.startDate));
  if (exams.length === 0)
    return (
      <Card>
        <EmptyState
          illustration={<Calculator className="size-12 text-muted" aria-hidden="true" />}
          title="No results yet"
          description="An exam shows here once marks entry is open."
          action={
            <Button asChild>
              <Link to="/exams">Go To Exams Overview</Link>
            </Button>
          }
        />
      </Card>
    );
  return (
    <Card aria-label="Exams with marks">
      <ul className="divide-y divide-line">
        {exams.map((e) => (
          <li key={e.examId} aria-label={e.name} className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <b className="font-semibold">{e.name}</b> <ExamStatusBadge status={e.status} />
              </span>
              <span className="text-muted">
                {Object.values(e.classNames).join(', ')} · {examDates(e)} · {nextStep(e).text}
              </span>
            </span>
            <Button asChild size="sm" variant="outline">
              <Link to={`/exams/${e.examId}/results`} aria-label={`Open results of ${e.name}`}>
                Open Results <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function ExamResultsListPage() {
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <ContextBar />
        <PageHeader title="Results" />
        <TabIntro title="How this works">
          <p>{COPY.resultsListIntro}</p>
        </TabIntro>
        <ResultsList />
      </div>
    </StudentContextProvider>
  );
}
