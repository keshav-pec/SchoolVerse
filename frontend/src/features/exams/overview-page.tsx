import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, CalendarPlus, CheckCircle2, Copy, ListChecks } from 'lucide-react';
import { plural, EXAM_TYPE_LABELS, type ExamDTO, type Permission } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { todayIso, useCampusReadiness, useExamRules, useExams, useLayouts } from './api';
import { ExamStatusBadge, ReadinessCard } from './bits';
import { COPY, type PlannerStep } from './help-copy';
import { NewExamDialog } from './new-exam-dialog';

/** What to do next on an exam, in words, and the planner step (or the Results screen) that does it. */
export function nextStep(exam: ExamDTO): { text: string; step: PlannerStep; results?: boolean; done?: boolean } {
  const open = exam.sectionLists.filter((s) => s.state !== 'CONFIRMED').length;
  if (exam.status === 'CANCELLED') return { text: 'This exam was cancelled.', step: 'details', done: true };
  const m = exam.marks;
  if (exam.status === 'RELEASED' || exam.status === 'CLOSED') return { text: 'The report cards are with parents', step: 'marks', results: true, done: true };
  if (exam.status === 'RESULTS') return { text: 'Check, approve and release the results', step: 'marks', results: true };
  if (m) {
    if (m.submitted > 0) return { text: `${plural(m.submitted, 'marks sheet')} waiting for review`, step: 'marks' };
    if (m.approved === m.sheets) return { text: exam.supplementaryOf ? `All marks are approved: work out the results of ${exam.supplementaryOf.name} again` : 'All marks are approved: work out the results', step: 'marks', results: true };
    return { text: `Marks entry is open: ${m.approved} of ${plural(m.sheets, 'sheet')} approved`, step: 'marks' };
  }
  if (exam.paperCount === 0) return { text: 'Make the papers from the Exam Rules', step: 'details' };
  if (open > 0) return { text: `Confirm the student lists (${plural(open, 'section')} left)`, step: 'students' };
  if (!exam.dateSheet.publishedVersion) return { text: 'Publish the date sheet', step: 'date-sheet' };
  if (exam.dateSheet.changedSincePublish) return { text: 'The date sheet changed: publish it again', step: 'date-sheet' };
  if (!exam.hallTicketsReleasedAt) return { text: 'Release the hall tickets', step: 'hall-tickets' };
  return { text: 'Ready for exam day: check rooms and duties', step: 'rooms', done: true };
}

/** Where "Open" goes for this person: the next step's screen, or Results for someone who may not plan exams (an approver). */
export function openExam(exam: ExamDTO, can: (p: Permission) => boolean): { to: string; label: string } | null {
  const next = nextStep(exam);
  if (exam.marks && (next.results || !can('exam:plan'))) return { to: `/exams/${exam.examId}/results`, label: 'Open Results' };
  return can('exam:plan') ? { to: `/exams/${exam.examId}?step=${next.step}`, label: 'Open Planner' } : null;
}

/** The exam that matters now: the next one still to happen, else the latest. */
export function currentExam(exams: ExamDTO[]): ExamDTO | null {
  const live = exams.filter((e) => e.status !== 'CANCELLED' && e.status !== 'CLOSED');
  const upcoming = live.filter((e) => e.endDate >= todayIso()).sort((a, b) => a.startDate.localeCompare(b.startDate));
  return upcoming[0] ?? [...live].sort((a, b) => b.startDate.localeCompare(a.startDate))[0] ?? null;
}

export const examDates = (e: Pick<ExamDTO, 'startDate' | 'endDate'>) => (e.startDate === e.endDate ? formatDateOnly(e.startDate) : `${formatDateOnly(e.startDate)} – ${formatDateOnly(e.endDate)}`);

function CurrentExamCard({ exam }: { exam: ExamDTO }) {
  const { can } = useAuth();
  const next = nextStep(exam);
  const open = openExam(exam, can);
  return (
    <Card aria-label="Current exam" className="border-brand/20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-muted uppercase">Current exam</p>
          <h2 className="mt-0.5 flex flex-wrap items-center gap-2 text-lg font-extrabold">
            {exam.name} <ExamStatusBadge status={exam.status} />
          </h2>
          <p className="text-sm text-muted">
            {EXAM_TYPE_LABELS[exam.type]} · {Object.values(exam.classNames).join(', ')} · {examDates(exam)} · {plural(exam.paperCount, 'paper')}
          </p>
        </div>
        {open && (
          <Button asChild>
            <Link to={open.to}>
              {open.label} <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        )}
      </div>
      <p className={cn('mt-3 flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold', next.done ? 'bg-success-soft text-success' : 'bg-sun-soft text-[#7a5300]')} data-testid="next-step">
        {next.done ? <CheckCircle2 className="size-4" aria-hidden="true" /> : <ListChecks className="size-4" aria-hidden="true" />}
        Next step: {next.text}
      </p>
    </Card>
  );
}

function GuidedStart({ hasRules, canPlan, onNew }: { hasRules: boolean; canPlan: boolean; onNew: () => void }) {
  const steps = [
    { done: hasRules, title: 'Set up the Exam Rules', text: 'Pick a starter, check it with your board and send it for approval.', to: '/exams/rules', action: 'Go To Exam Rules' },
    { done: false, title: 'Choose a report card layout', text: 'Pick one of three layouts and have it approved.', to: '/exams/rules?tab=layout', action: 'Go To Report Card Layout' },
    { done: false, title: 'Plan your first exam', text: 'Name it, pick the classes and dates. The papers are made for you.', to: '', action: 'New Exam' },
  ];
  return (
    <Card aria-label="Getting started">
      <HelpHeading title="Getting started with exams" help={<p>Three steps. You only set up the rules and the layout once a year.</p>} helpLabel="About getting started" />
      <ol className="mt-3 space-y-2">
        {steps.map((s, i) => (
          <li key={s.title} className="flex flex-col gap-2 rounded-xl bg-canvas px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
            <span className="flex items-start gap-3 text-sm">
              <span className={cn('grid size-6 shrink-0 place-items-center rounded-full text-[12px] font-bold', s.done ? 'bg-success text-white' : 'bg-white text-ink ring-1 ring-line')}>{s.done ? '✓' : i + 1}</span>
              <span>
                <b className="block font-semibold">{s.title}</b>
                <span className="text-muted">{s.text}</span>
              </span>
            </span>
            {s.to ? (
              <Button asChild size="sm" variant="outline">
                <Link to={s.to}>{s.action}</Link>
              </Button>
            ) : canPlan && hasRules ? (
              <Button size="sm" onClick={onNew}>
                {s.action}
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function ExamList({ exams }: { exams: ExamDTO[] }) {
  const { can } = useAuth();
  return (
    <Card aria-label="All exams">
      <h2 className="text-base font-bold">All exams this year</h2>
      <ul className="mt-2 divide-y divide-line">
        {exams.map((e) => (
          <li key={e.examId} className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <b className="font-semibold">{e.name}</b> <ExamStatusBadge status={e.status} />
              </span>
              <span className="text-muted">
                {EXAM_TYPE_LABELS[e.type]} · {Object.values(e.classNames).join(', ')} · {examDates(e)}
              </span>
            </span>
            <span className="flex gap-2">
              {e.marks && e.status !== 'CANCELLED' && (
                <Button asChild size="sm" variant="outline">
                  <Link to={`/exams/${e.examId}/results`} aria-label={`Results of ${e.name}`}>
                    Results
                  </Link>
                </Button>
              )}
              {can('exam:plan') && (
                <Button asChild size="sm" variant="outline">
                  <Link to={`/exams/${e.examId}`} aria-label={`Open ${e.name}`}>
                    Open
                  </Link>
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function OverviewBody() {
  const ctx = useStudentContext();
  const { can } = useAuth();
  const canPlan = can('exam:plan');
  const rules = useExamRules(ctx.locationId, ctx.sessionId);
  const readiness = useCampusReadiness(ctx.locationId, ctx.sessionId);
  const exams = useExams(ctx.locationId, ctx.sessionId);
  const layouts = useLayouts(ctx.locationId, ctx.sessionId);
  const [dialog, setDialog] = useState<null | { copy: ExamDTO | null }>(null);

  if (ctx.loading) return <Skeleton className="h-64 rounded-card" />;
  if (!ctx.locationId || !ctx.sessionId)
    return (
      <Alert tone="warning" title={ctx.session ? 'No campus yet' : 'No school year yet'}>
        {ctx.session ? 'Add a campus in School Setup before planning exams.' : 'Create a school year in Academic Setup before planning exams.'}
      </Alert>
    );
  if (exams.isError) return <ErrorState error={exams.error} onRetry={() => void exams.refetch()} />;

  const active = rules.data?.active ?? null;
  const list = exams.data ?? [];
  const current = currentExam(list);
  const last = [...list].filter((e) => e.status !== 'CANCELLED').sort((a, b) => b.startDate.localeCompare(a.startDate))[0] ?? null;

  return (
    <div className="space-y-4">
      {canPlan && (
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => setDialog({ copy: null })} disabled={!active}>
            <CalendarPlus aria-hidden="true" /> New Exam
          </Button>
          {last && (
            <Button variant="outline" onClick={() => setDialog({ copy: last })} disabled={!active}>
              <Copy aria-hidden="true" /> Copy Last Exam
            </Button>
          )}
          {!active && !rules.isLoading && (
            <p className="text-sm text-muted">
              {COPY.noRulesYet}{' '}
              <Link className="font-semibold text-brand hover:underline" to="/exams/rules">
                Go To Exam Rules
              </Link>
            </p>
          )}
        </div>
      )}
      {exams.isLoading ? <Skeleton className="h-32 rounded-card" /> : current ? <CurrentExamCard exam={current} /> : <GuidedStart hasRules={!!active} canPlan={canPlan} onNew={() => setDialog({ copy: null })} />}
      <ReadinessCard data={readiness.data} loading={readiness.isLoading} title="Exam setup" help={<p>What must be in place before exams can run smoothly. Red items stop the next step; amber ones need a look.</p>} />
      {list.length > 0 && <ExamList exams={list} />}
      {dialog && active && (
        <NewExamDialog open onClose={() => setDialog(null)} locationId={ctx.locationId} sessionId={ctx.sessionId} rules={active} layouts={layouts.data ?? []} copyFrom={dialog.copy} />
      )}
    </div>
  );
}

export function ExamsOverviewPage() {
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <ContextBar />
        <PageHeader title="Exams Overview" />
        <TabIntro title="How this works">
          <p>{COPY.overviewIntro}</p>
        </TabIntro>
        <OverviewBody />
      </div>
    </StudentContextProvider>
  );
}
