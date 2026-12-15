import { useState } from 'react';
import { Link } from 'react-router';
import { MessageCircleQuestion, PencilLine, Send } from 'lucide-react';
import { EXAM_QUERY_CATEGORY_LABELS, EXAM_QUERY_STATUS_LABELS, type ExamQueryDTO } from '@shared';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { ComboboxField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useListParams } from '@/hooks/use-list-params';
import { formatDateTime } from '@/lib/format';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { ContextBar } from '../students/students-layout';
import { examApi, useExamMutation, useExamQueries, useReportCard, useSectionResults, type QueryListStatus } from './api';
import { COPY, QUERY_DECISION_WORDS, QUERY_TONES } from './help-copy';
import { ReportCardView } from './report-card-view';
import { CorrectionDialog, type CorrectionTarget } from './results-dialogs';

/** `/exams/queries?status=&open=`: questions from parents about released report cards, with the card beside the question. */

const TABS: { key: QueryListStatus; label: string; empty: string }[] = [
  { key: 'ACTIVE', label: 'Waiting', empty: 'No question is waiting.' },
  { key: 'DECIDED', label: 'Answered', empty: 'No answered questions.' },
  { key: 'CLOSED', label: 'Closed', empty: 'No closed questions.' },
];

/** No Change with an answer for the parent, or Raise Correction for the subject in question. */
function Decide({ q, onDone }: { q: ExamQueryDTO; onDone: () => void }) {
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState<string>();
  const [subjectId, setSubjectId] = useState(q.subjectId ?? '');
  const [target, setTarget] = useState<CorrectionTarget | null>(null);
  const run = useSectionResults(q.examId, q.sectionOfferingId);
  const send = useExamMutation(() => examApi.answerQuery(q.queryId, answer.trim()), { success: 'Answer sent to the parent.' });
  const subjects = (run.data?.results.find((r) => r.studentId === q.studentId)?.subjects ?? []).filter((s) => s.sheetId && s.state !== 'NOT_APPLICABLE');
  const subject = subjects.find((s) => s.subjectId === subjectId);
  const reply = () => {
    if (!answer.trim()) return setError('Write what the parent will read.');
    send.mutate(undefined, { onSuccess: onDone });
  };
  return (
    <div className="space-y-4">
      <section aria-label="The result is right" className="space-y-2 rounded-xl border border-line p-3">
        <h3 className="text-base font-bold">The result is right</h3>
        <TextareaField label="Answer to the parent" required rows={2} maxLength={1000} value={answer} onChange={(e) => (setAnswer(e.target.value), setError(undefined))} hint="For example “We checked all pages again. 60 is right.”" error={error} />
        <Button size="sm" onClick={reply} loading={send.isPending} loadingText="Sending…">
          <Send aria-hidden="true" /> No Change
        </Button>
      </section>
      <section aria-label="A mark is wrong" className="space-y-2 rounded-xl border border-line p-3">
        <h3 className="text-base font-bold">A mark is wrong</h3>
        {run.isLoading ? (
          <Skeleton className="h-10" />
        ) : subjects.length === 0 ? (
          <p className="text-sm text-muted">The marks could not be found. Open the exam’s results instead.</p>
        ) : (
          !q.subjectId && <ComboboxField label="Subject" required value={subjectId} onChange={setSubjectId} options={subjects.map((s) => ({ value: s.subjectId, label: s.subjectName }))} placeholder="Choose…" searchPlaceholder="Search subjects…" />
        )}
        <Button size="sm" variant="outline" disabled={!subject} onClick={() => subject && setTarget({ sheetId: subject.sheetId!, studentId: q.studentId, fullName: q.fullName, subjectName: subject.subjectName, parts: subject.parts })}>
          <PencilLine aria-hidden="true" /> Raise Correction
        </Button>
        {!subject && subjects.length > 0 && <p className="text-[13px] text-muted">Choose the subject first.</p>}
      </section>
      {target && <CorrectionDialog target={target} queryId={q.queryId} onClose={() => setTarget(null)} onSent={onDone} />}
    </div>
  );
}

function QueryPanel({ q, onClose }: { q: ExamQueryDTO; onClose: () => void }) {
  const card = useReportCard(q.reportCardId);
  const close = useExamMutation(() => examApi.closeQuery(q.queryId), { success: 'Question closed.' });
  const waiting = q.status === 'UNDER_REVIEW' && !!q.correctionId;
  return (
    <Drawer open onOpenChange={(o) => !o && onClose()}>
      <DrawerContent title={q.fullName} description={`${q.sectionLabel} · ${q.examName} · report card version ${q.versionNumber}`} className="max-w-[1080px]">
        <DrawerBody>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <div className="space-y-4">
              <section aria-label="The question" className="space-y-1.5 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <Badge tone={QUERY_TONES[q.status]}>{q.status === 'OPEN' ? 'New' : EXAM_QUERY_STATUS_LABELS[q.status]}</Badge>
                  <b className="font-semibold">
                    {q.subjectName ?? 'Whole report card'}: {EXAM_QUERY_CATEGORY_LABELS[q.category]}
                  </b>
                </p>
                <p className="rounded-xl bg-canvas px-3 py-2 whitespace-pre-line">{q.message}</p>
                <p className="text-[13px] text-muted">Asked {formatDateTime(q.createdAt)}</p>
              </section>
              {waiting ? (
                <Alert tone="info" title="A correction is waiting for approval">
                  The parent gets an answer once someone decides it.{' '}
                  <Link to="/exams/corrections" className="font-semibold text-brand hover:underline">
                    Go To Corrections
                  </Link>
                </Alert>
              ) : q.status === 'OPEN' || q.status === 'UNDER_REVIEW' ? (
                <Decide q={q} onDone={onClose} />
              ) : (
                <section aria-label="The answer" className="space-y-2 text-sm">
                  <h3 className="text-base font-bold">{q.decision ? QUERY_DECISION_WORDS[q.decision] : 'Answered'}</h3>
                  {q.answer && <p className="rounded-xl bg-canvas px-3 py-2 whitespace-pre-line">{q.answer}</p>}
                  {q.decidedAt && <p className="text-[13px] text-muted">Answered {formatDateTime(q.decidedAt)}</p>}
                  {q.status === 'DECIDED' && (
                    <Button size="sm" variant="outline" onClick={() => close.mutate(undefined, { onSuccess: onClose })} loading={close.isPending} loadingText="Closing…">
                      Close Question
                    </Button>
                  )}
                </section>
              )}
            </div>
            <section aria-label="Report card the parent sees">{card.isLoading ? <Skeleton className="h-96 rounded-card" /> : card.isError || !card.data ? <ErrorState error={card.error} onRetry={() => void card.refetch()} /> : <ReportCardView content={card.data.content} />}</section>
          </div>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function QueryList({ status, openId, onOpen }: { status: QueryListStatus; openId: string | null; onOpen: (id: string | null) => void }) {
  const ctx = useStudentContext();
  const q = useExamQueries(ctx.locationId, ctx.sessionId, status);
  if (ctx.loading || q.isLoading) return <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading questions" />;
  if (!ctx.locationId || !ctx.sessionId) return <Alert tone="warning">Choose a school year and campus above.</Alert>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const list = q.data ?? [];
  const open = list.find((x) => x.queryId === openId);
  if (list.length === 0)
    return (
      <Card>
        <EmptyState illustration={<MessageCircleQuestion className="size-12 text-muted" aria-hidden="true" />} title={TABS.find((t) => t.key === status)!.empty} description="Parents can ask about a report card once it is released." />
      </Card>
    );
  return (
    <Card aria-label="Questions">
      <ul className="divide-y divide-line">
        {list.map((x) => (
          <li key={x.queryId} aria-label={x.fullName} className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <b className="font-semibold">{x.fullName}</b> <span className="text-muted">{x.sectionLabel}</span>
                <Badge tone={QUERY_TONES[x.status]}>{x.status === 'OPEN' ? 'New' : EXAM_QUERY_STATUS_LABELS[x.status]}</Badge>
              </span>
              <span className="block">
                {x.subjectName ?? 'Whole report card'}: {EXAM_QUERY_CATEGORY_LABELS[x.category]}
              </span>
              <span className="block truncate text-[13px] text-muted">
                “{x.message}” · {x.examName}, {formatDateTime(x.createdAt)}
              </span>
            </span>
            <Button size="sm" variant="outline" onClick={() => onOpen(x.queryId)} aria-label={`Open the question about ${x.fullName}`}>
              Open
            </Button>
          </li>
        ))}
      </ul>
      {open && <QueryPanel key={open.queryId} q={open} onClose={() => onOpen(null)} />}
    </Card>
  );
}

export function ExamQueriesPage() {
  const { params, setParam } = useListParams();
  const status = TABS.find((t) => t.key === params.get('status'))?.key ?? 'ACTIVE';
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <ContextBar />
        <PageHeader title="Parent Questions" />
        <TabIntro title="How this works">
          <p>{COPY.queriesIntro}</p>
        </TabIntro>
        <Tabs value={status} onValueChange={(v) => setParam({ status: v === 'ACTIVE' ? null : v, open: null })}>
          <TabsList aria-label="Which questions">
            {TABS.map((t) => (
              <TabsTrigger key={t.key} value={t.key}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={status}>
            <QueryList status={status} openId={params.get('open')} onOpen={(open) => setParam({ open })} />
          </TabsContent>
        </Tabs>
      </div>
    </StudentContextProvider>
  );
}
