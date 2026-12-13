import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Printer, Send } from 'lucide-react';
import type { ExamDTO, ExamHallTicketsDTO } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { examApi, plural, shortDay, useExamMutation, useHallTickets } from './api';
import { COPY, type PlannerStep } from './help-copy';

/** The tickets of one section, as they print: one per page. */
function Tickets({ data, printing }: { data: ExamHallTicketsDTO; printing: boolean }) {
  return (
    <div className={cn('grid gap-4 lg:grid-cols-2', printing && 'sv-print')} aria-label={`Hall tickets for ${data.sectionLabel}`}>
      {data.tickets.map((t) => (
        <article key={t.studentId} className="sv-page-break rounded-xl border border-line bg-white p-4 text-[13px] shadow-card" aria-label={`Hall ticket: ${t.fullName}`}>
          <header className="border-b border-line pb-2 text-center">
            <p className="text-base font-extrabold">{data.schoolName}</p>
            <p className="font-semibold">Hall ticket · {data.examName}</p>
          </header>
          <p className="mt-2">
            <b className="text-sm">{t.fullName}</b> · {t.classLabel} · Roll {t.rollNumber ?? '—'}
            {t.admissionNumber ? ` · Adm. ${t.admissionNumber}` : ''}
          </p>
          {t.extraTimeMinutes > 0 && <p className="text-muted">Extra time: {t.extraTimeMinutes} minutes for each paper.</p>}
          <table className="mt-2 w-full">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-0.5 pr-2 font-semibold">Date</th>
                <th className="py-0.5 pr-2 font-semibold">Time</th>
                <th className="py-0.5 pr-2 font-semibold">Paper</th>
                <th className="py-0.5 font-semibold">Room / seat</th>
              </tr>
            </thead>
            <tbody>
              {t.papers.map((p, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-0.5 pr-2">{shortDay(p.date)}</td>
                  <td className="py-0.5 pr-2">
                    {p.startTime}–{p.endTime}
                  </td>
                  <td className="py-0.5 pr-2">
                    {p.subjectName} · {p.partName}
                  </td>
                  <td className="py-0.5">
                    {p.room ?? '—'}
                    {p.seatNumber !== null ? ` · #${p.seatNumber}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.instructions && <p className="mt-2 whitespace-pre-line text-muted">{data.instructions}</p>}
          <p className="mt-6 text-right">
            <span className="inline-block min-w-32 border-t border-ink/40 pt-1 text-center">{data.signatureLabel}</span>
          </p>
        </article>
      ))}
    </div>
  );
}

export function HallTicketsStep({ exam, onStep }: { exam: ExamDTO; onStep: (s: PlannerStep) => void }) {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const sections = exam.sectionLists;
  const sectionId = sections.find((s) => s.sectionOfferingId === params.get('section'))?.sectionOfferingId ?? sections[0]?.sectionOfferingId;
  const published = exam.dateSheet.publishedVersion !== null;
  const q = useHallTickets(exam.examId, sectionId, published);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const release = useExamMutation(() => examApi.releaseHallTickets(exam.examId), { quiet: true, success: 'Hall tickets released.' });

  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(false);
  }, [printing]);

  if (!published)
    return (
      <Card aria-label="Publish the date sheet first" className="border-warning/30">
        <h2 className="text-base font-bold">Publish the date sheet first</h2>
        <p className="mt-1 text-sm text-muted">Hall tickets are made from the published date sheet, so the dates and rooms on them are final.</p>
        <Button size="sm" className="mt-3" onClick={() => onStep('date-sheet')}>
          Go To Date Sheet
        </Button>
      </Card>
    );

  return (
    <div className="space-y-4">
      <Card aria-label="Hall tickets">
        <HelpHeading title="Hall tickets" help={<p>{COPY.hallTicketsHelp}</p>} helpLabel="About hall tickets" className="text-base font-bold" />
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          {exam.hallTicketsReleasedAt ? <Badge tone="success">Released {formatDateTime(exam.hallTicketsReleasedAt)}</Badge> : <Badge tone="warning">Not released to parents yet</Badge>}
          <span className="text-muted">From date sheet version {exam.dateSheet.publishedVersion}.</span>
          {exam.dateSheet.changedSincePublish && <Badge tone="sun">The date sheet changed: publish it again to update the tickets</Badge>}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2" role="tablist" aria-label="Sections">
          {sections.map((s) => (
            <button
              key={s.sectionOfferingId}
              type="button"
              role="tab"
              aria-selected={s.sectionOfferingId === sectionId}
              onClick={() => setParams((p) => (p.set('section', s.sectionOfferingId), p), { replace: true })}
              className={cn('rounded-pill border px-3 py-1.5 text-sm font-semibold', s.sectionOfferingId === sectionId ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white')}
            >
              {s.label}
            </button>
          ))}
          <span className="ml-auto flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setPrinting(true)} disabled={!q.data || q.data.tickets.length === 0}>
              <Printer aria-hidden="true" /> Print Section
            </Button>
            {can('exam:plan') && !exam.hallTicketsReleasedAt && (
              <Button onClick={() => setReleaseOpen(true)}>
                <Send aria-hidden="true" /> Release Hall Tickets
              </Button>
            )}
          </span>
        </div>
      </Card>
      {q.isLoading ? (
        <Skeleton className="h-64 rounded-card" />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.code === 'DATE_SHEET_NOT_PUBLISHED' ? (
          <Alert tone="warning">Publish the date sheet first.</Alert>
        ) : (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        )
      ) : q.data && q.data.tickets.length === 0 ? (
        <Alert tone="info">No student of {q.data.sectionLabel} sits a paper in this exam.</Alert>
      ) : q.data ? (
        <>
          <p className="text-sm text-muted" data-testid="ticket-count">
            {plural(q.data.tickets.length, 'hall ticket')} for {q.data.sectionLabel}.
          </p>
          <Tickets data={q.data} printing={printing} />
        </>
      ) : null}
      <ConfirmDialog
        open={releaseOpen}
        onOpenChange={setReleaseOpen}
        title="Release the hall tickets?"
        description="Parents can then see their child’s hall ticket. Print copies stay the same."
        confirmLabel="Release Hall Tickets"
        loadingLabel="Releasing…"
        onConfirm={async () => void (await release.mutateAsync(undefined))}
      />
    </div>
  );
}
