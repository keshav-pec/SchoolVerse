import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Download, FileText, MessageCircleQuestion, NotebookPen, Printer, Ticket } from 'lucide-react';
import { toast } from 'sonner';
import { EXAM_QUERY_CATEGORIES, EXAM_QUERY_CATEGORY_LABELS, EXAM_QUERY_STATUS_LABELS, EXAM_TYPE_LABELS, type ExamQueryCategory, type ParentExamDTO, type ParentReportCardDTO } from '@shared';
import { BackLink } from '@/components/sv/back-link';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { PageHeader } from '@/components/sv/page-header';
import { usePrintArea } from '@/components/sv/print-area';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { EX, examApi, parentCardPdfPath, shortDay, useParentExamQueries, useParentExams, useParentReportCard } from '../exams/api';
import { HallTicketView } from '../exams/hall-ticket-view';
import { PARENT_EXAM_COPY, QUERY_DECISION_WORDS, QUERY_TONES } from '../exams/help-copy';
import { examDates } from '../exams/overview-page';
import { cardFileName, ReportCardView, useFileDownload } from '../exams/report-card-view';
import { ChildSwitcher, useChildSelection } from './parent-layout';

/**
 * `/parent/exams?child=&card=`: date sheet, hall ticket and report card of one child at a time. A hold looks exactly like "not out yet", and
 * no code or reason is ever shown.
 */
export function ParentExamsPage() {
  const { query, children: kids, selectedId, select } = useChildSelection();
  const [params] = useSearchParams();
  const cardId = params.get('card');
  if (query.isLoading) return <Skeleton className="h-40 rounded-card" role="status" aria-label="Loading" />;
  if (query.isSuccess && kids.length === 0) return <Navigate to="/parent" replace />;
  if (selectedId && cardId) return <CardPage key={`${selectedId}-${cardId}`} studentId={selectedId} cardId={cardId} />;
  return (
    <div className="space-y-4">
      <PageHeader title="Exams" />
      <ChildSwitcher kids={kids} selectedId={selectedId} onSelect={select} />
      {/* Keyed by child, so nothing from one child is shown for another. */}
      {selectedId && <ChildExams key={selectedId} studentId={selectedId} />}
    </div>
  );
}

const hidden = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 403);

function ExamCard({ exam, studentId }: { exam: ParentExamDTO; studentId: string }) {
  const [, setParams] = useSearchParams();
  const [ticketOpen, setTicketOpen] = useState(false);
  const ticket = exam.hallTicket;
  const { print, area } = usePrintArea(() => ticket && <HallTicketView ticket={ticket} {...ticket} />);
  const open = (card: string) => setParams({ child: studentId, card });
  const current = exam.results.cards.find((c) => c.current);
  const older = exam.results.cards.filter((c) => !c.current);
  return (
    <Card aria-label={exam.name} className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-bold">{exam.name}</h2>
          <p className="text-[13px] text-muted">
            {EXAM_TYPE_LABELS[exam.type]} · {examDates(exam)}
          </p>
        </div>
        {ticket && (
          <Button size="sm" variant="outline" onClick={() => setTicketOpen(true)}>
            <Ticket aria-hidden="true" /> Hall Ticket
          </Button>
        )}
      </div>

      <section aria-label="Results" className="rounded-xl bg-canvas px-3 py-2.5 text-sm">
        {exam.supplementaryOf ? (
          <p>The result of this second attempt shows on the report card of {exam.supplementaryOf}.</p>
        ) : current ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p>
              <b className="block font-semibold">Report card is out</b>
              <span className="text-muted">{current.updatedText ?? `Released ${formatDateTime(current.releasedAt)}`}</span>
            </p>
            <Button size="sm" onClick={() => open(current.reportCardId)} aria-label={`View the report card of ${exam.name}`}>
              <FileText aria-hidden="true" /> View Report Card
            </Button>
          </div>
        ) : (
          <p>
            <b className="block font-semibold">{PARENT_EXAM_COPY.notReleased}</b>
            <span className="text-muted">{PARENT_EXAM_COPY.notReleasedHelp}</span>
          </p>
        )}
        {older.length > 0 && (
          <ul className="mt-2 space-y-1 border-t border-line pt-2" aria-label="Older report cards">
            {older.map((c) => (
              <li key={c.reportCardId} className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
                <span>Released {formatDateTime(c.releasedAt)}. Replaced by a newer version.</span>
                <button type="button" className="font-semibold text-brand hover:underline" onClick={() => open(c.reportCardId)}>
                  View Old Version
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {exam.dateSheet && (
        <details open={!current}>
          <summary className="cursor-pointer text-sm font-semibold">
            <CalendarDays className="mr-1.5 inline size-4 text-brand" aria-hidden="true" />
            Exam dates {exam.dateSheet.changedText && <Badge tone="sun">{exam.dateSheet.changedText}</Badge>}
          </summary>
          {exam.dateSheet.papers.length === 0 ? (
            <p className="mt-2 text-sm text-muted">No written papers in this exam.</p>
          ) : (
            <ul className="mt-2 divide-y divide-line text-sm" aria-label={`Exam dates of ${exam.name}`}>
              {exam.dateSheet.papers.map((p, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-x-3 py-1.5">
                  <span>
                    <b className="font-semibold">{p.subjectName}</b> <span className="text-muted">{p.partName}</span>
                  </span>
                  <span className="tabular-nums">
                    {shortDay(p.date)}, {p.startTime}–{p.endTime}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </details>
      )}

      {ticket && (
        <Modal
          open={ticketOpen}
          onOpenChange={setTicketOpen}
          title="Hall ticket"
          className="max-w-2xl"
          footer={
            <Button variant="outline" onClick={print}>
              <Printer aria-hidden="true" /> Print
            </Button>
          }
        >
          <HallTicketView ticket={ticket} {...ticket} />
        </Modal>
      )}
      {area}
    </Card>
  );
}

function ChildExams({ studentId }: { studentId: string }) {
  const q = useParentExams(studentId);
  if (q.isLoading) return <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading exams" />;
  if (hidden(q.error)) return <Alert tone="info" title="Exams are not shown for this child">Ask the school office if you think you should see them.</Alert>;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold text-muted">
        {q.data.studentName} · {q.data.classLabel ?? 'No class yet'}
      </p>
      <TabIntro title="How this works">
        <p>{PARENT_EXAM_COPY.intro}</p>
      </TabIntro>
      {q.data.exams.length === 0 ? (
        <Card>
          <EmptyState illustration={<NotebookPen className="size-12 text-muted" aria-hidden="true" />} title="No exams yet" description="Exam dates show here when the school publishes them." />
        </Card>
      ) : (
        q.data.exams.map((e) => <ExamCard key={e.examId} exam={e} studentId={studentId} />)
      )}
      <MyQuestions studentId={studentId} />
    </div>
  );
}

function MyQuestions({ studentId }: { studentId: string }) {
  const q = useParentExamQueries(studentId);
  const list = q.data ?? [];
  if (list.length === 0) return null;
  return (
    <section aria-label="My questions" className="space-y-2">
      <h2 className="text-base font-bold">My questions</h2>
      <Card className="p-0 sm:p-0">
        <ul className="divide-y divide-line">
          {list.map((x) => (
            <li key={x.queryId} className="flex flex-col items-start gap-1 px-4 py-3 text-sm sm:flex-row sm:justify-between">
              <div className="min-w-0">
                <p className="font-semibold">
                  {x.examName}: {x.subjectName ?? 'whole report card'}
                </p>
                <p className="text-[13px] text-muted">
                  {EXAM_QUERY_CATEGORY_LABELS[x.category]} · “{x.message}”
                </p>
                {x.decision && <p className="mt-0.5 font-semibold">{QUERY_DECISION_WORDS[x.decision]}</p>}
                {x.answer && <p className="text-[13px]">School: “{x.answer}”</p>}
              </div>
              <Badge tone={QUERY_TONES[x.status]}>{EXAM_QUERY_STATUS_LABELS[x.status]}</Badge>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

// ───────────────────────────────────────────────────────────── one report card

function CardPage({ studentId, cardId }: { studentId: string; cardId: string }) {
  const q = useParentReportCard(studentId, cardId);
  const { download, busy } = useFileDownload();
  const [asking, setAsking] = useState(false);
  const c = q.data;
  return (
    <div className="space-y-4">
      <div>
        <BackLink to={`/parent/exams?child=${studentId}`}>Exams</BackLink>
        <PageHeader
          title={c ? `${c.examName} Report Card` : 'Report Card'}
          description={c ? (c.replaced ? `Released ${formatDateTime(c.releasedAt)}` : (c.updatedText ?? `Released ${formatDateTime(c.releasedAt)}`)) : undefined}
          actions={
            c && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" loading={busy !== null} loadingText="Preparing…" onClick={() => void download(parentCardPdfPath(studentId, cardId), cardFileName(c.content.student.fullName, c.versionNumber))}>
                  <Download aria-hidden="true" /> Download Report Card
                </Button>
                {!c.replaced && (
                  <Button variant="outline" onClick={() => setAsking(true)}>
                    <MessageCircleQuestion aria-hidden="true" /> Ask About This Result
                  </Button>
                )}
              </div>
            )
          }
        />
      </div>
      {q.isLoading ? (
        <Skeleton className="h-96 rounded-card" role="status" aria-label="Loading the report card" />
      ) : hidden(q.error) ? (
        <Alert tone="info" title={PARENT_EXAM_COPY.notReleased}>
          {PARENT_EXAM_COPY.notReleasedHelp}
        </Alert>
      ) : q.isError || !c ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {c.replaced && (
            <Alert tone="warning" title="Replaced by a newer version">
              This is an old report card. Go to Exams to see the latest one.
            </Alert>
          )}
          <ReportCardView content={c.content} className="mx-auto max-w-3xl" />
          {asking && <AskDialog studentId={studentId} card={c} onClose={() => setAsking(false)} />}
        </>
      )}
    </div>
  );
}

function AskDialog({ studentId, card, onClose }: { studentId: string; card: ParentReportCardDTO; onClose: () => void }) {
  const qc = useQueryClient();
  const [subjectId, setSubjectId] = useState('');
  const [category, setCategory] = useState('');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const e: Record<string, string> = {};
    if (!category) e.category = 'Choose what looks wrong.';
    if (!message.trim()) e.message = 'Tell the school what looks wrong.';
    setErrors(e);
    setProblem(null);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      await examApi.askAboutResult(studentId, { reportCardId: card.reportCardId, subjectId: subjectId || null, category: category as ExamQueryCategory, message: message.trim() });
      void qc.invalidateQueries({ queryKey: EX });
      toast.success('Sent. The answer will show on the Exams page.');
      onClose();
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
      title="Ask about this result"
      description={PARENT_EXAM_COPY.askHelp}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void send()} loading={busy} loadingText="Sending…">
            Send To School
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ComboboxField label="Subject" value={subjectId} onChange={setSubjectId} options={[{ value: '', label: 'The whole report card' }, ...card.subjects.map((s) => ({ value: s.subjectId, label: s.name }))]} searchPlaceholder="Search subjects…" error={errors.subjectId} />
        <ComboboxField label="What looks wrong?" required value={category} onChange={setCategory} options={EXAM_QUERY_CATEGORIES.map((k) => ({ value: k, label: EXAM_QUERY_CATEGORY_LABELS[k] }))} placeholder="Choose…" searchPlaceholder="Search…" error={errors.category} />
        <TextareaField label="Your message" required rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} error={errors.message} />
        {problem && <Alert tone="danger">{problem}</Alert>}
      </div>
    </Modal>
  );
}
