import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Download, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { EXAM_CARD_STATUS_LABELS, type ExamReportCardContent, type ExamReportCardDTO } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { Modal } from '@/components/sv/modal';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { messageFor } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { downloadFile } from '../finance/ops-api';
import { useReportCard } from './api';
import { CARD_TONES } from './help-copy';

/**
 * A report card as a readable page, drawn only from its frozen copy. The office preview, the printed page and the parent's screen all use
 * it, so they can never show different things.
 */
export function ReportCardView({ content: c, className }: { content: ExamReportCardContent; className?: string }) {
  const b = c.blocks;
  const withParts = c.subjects.some((s) => s.parts.length > 0);
  const withTotals = c.subjects.some((s) => s.total !== null);
  return (
    <article className={cn('rounded-xl border border-line bg-white p-4 text-sm sm:p-6', className)} aria-label={`Report card: ${c.student.fullName}`}>
      <header className="border-b border-line pb-3 text-center">
        {b.schoolHeader && <p className="text-lg font-extrabold">{c.schoolName}</p>}
        <p className="font-bold">{c.title}</p>
        <p className="text-[13px] text-muted">
          {c.examName} · {c.dates} · {c.sessionName}
        </p>
      </header>
      {b.studentDetails && (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
          {(
            [
              ['Student', c.student.fullName],
              ['Class', c.student.classLabel],
              ['Roll number', c.student.rollNumber ?? '—'],
              ['Admission number', c.student.admissionNumber ?? '—'],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt className="text-[12px] text-muted">{label}</dt>
              <dd className="font-semibold break-words">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {c.subjects.length > 0 && (
        <table className="mt-4 w-full" aria-label="Subjects">
          <thead>
            <tr className="border-b border-line text-left text-[13px] text-muted">
              <th scope="col" className="py-1.5 pr-2 font-semibold">
                Subject
              </th>
              {withTotals && (
                <th scope="col" className="py-1.5 pr-4 text-right font-semibold">
                  Marks
                </th>
              )}
              <th scope="col" className="py-1.5 pr-2 font-semibold">
                Grade
              </th>
              <th scope="col" className="py-1.5 font-semibold">
                Result
              </th>
            </tr>
          </thead>
          <tbody>
            {c.subjects.map((s) => (
              <tr key={s.name} className="border-b border-line/60 align-top last:border-0">
                <th scope="row" className="py-1.5 pr-2 text-left font-semibold">
                  {s.name}
                  {withParts && s.parts.length > 0 && <span className="block text-[12px] font-normal text-muted">{s.parts.map((p) => `${p.name} ${p.marks || '—'}${p.outOf && /^\d/.test(p.marks) ? `/${p.outOf}` : ''}`).join(' · ')}</span>}
                </th>
                {withTotals && (
                  <td className="py-1.5 pr-4 text-right whitespace-nowrap tabular-nums">
                    {s.total !== null ? `${s.total}${s.outOf ? ` / ${s.outOf}` : ''}` : '—'}
                    {s.percent && <span className="block text-[12px] text-muted">{s.percent}%</span>}
                  </td>
                )}
                <td className="py-1.5 pr-2 font-semibold">{s.grade ?? '—'}</td>
                <td className="py-1.5">{s.result}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(c.total || c.outcome) && (
        <p className="mt-3 flex flex-wrap items-baseline justify-between gap-2 rounded-xl bg-canvas px-3 py-2">
          {c.total && (
            <span>
              Total <b>{c.total.total}</b> out of {c.total.outOf} · <b>{c.total.percent}%</b>
              {c.total.grade ? (
                <>
                  {' '}
                  · Grade <b>{c.total.grade}</b>
                </>
              ) : null}
            </span>
          )}
          {c.outcome && (
            <span>
              Result: <b>{c.outcome}</b>
            </span>
          )}
        </p>
      )}
      <dl className="mt-3 space-y-1.5">
        {b.attendance && (
          <div>
            <dt className="inline font-semibold">Attendance: </dt>
            <dd className="inline">{'text' in c.attendance ? `${c.attendance.text}${c.attendance.percent && !c.attendance.text.includes('%') ? ` (${c.attendance.percent})` : ''}` : <span className="text-muted">{c.attendance.note}</span>}</dd>
          </div>
        )}
        {c.coScholastic.length > 0 && (
          <div>
            <dt className="inline font-semibold">Other areas: </dt>
            <dd className="inline">{c.coScholastic.map((a) => `${a.area} ${a.level}`).join(' · ')}</dd>
          </div>
        )}
        {c.remarks && (
          <div>
            <dt className="font-semibold">Class teacher’s remarks</dt>
            <dd className="whitespace-pre-line">{c.remarks}</dd>
          </div>
        )}
      </dl>
      {c.gradeKey.length > 0 && <p className="mt-3 text-[12px] text-muted">Grades: {c.gradeKey.map((g) => `${g.code} ${g.from}–${g.to}`).join(' · ')}</p>}
      {c.signatures.length > 0 && (
        <div className="mt-8 flex flex-wrap justify-between gap-4">
          {c.signatures.map((s, i) => (
            <p key={i} className="min-w-28 border-t border-ink/40 pt-1 text-center text-[13px]">
              {s.name || ' '}
              <span className="block text-muted">{s.label}</span>
            </p>
          ))}
        </div>
      )}
      <footer className="mt-4 border-t border-line pt-2 text-center text-[12px] text-muted">
        {c.footerText && <p>{c.footerText}</p>}
        <p>{c.assessmentNote}</p>
      </footer>
    </article>
  );
}

/**
 * Prints `children` and nothing else. The copy sits outside the page (and any open dialog), so a long page is never cut off.
 * Call `print()` to open the browser's print window.
 */
export function usePrintArea(children: () => ReactNode) {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(false);
  }, [printing]);
  return { print: () => setPrinting(true), area: printing ? createPortal(<div className="sv-print hidden print:block">{children()}</div>, document.body) : null };
}

/** Downloads a PDF (or any file the API makes), with the button busy meanwhile and the reason in words if it fails. */
export function useFileDownload() {
  const [busy, setBusy] = useState<string | null>(null);
  const download = async (path: string, fileName: string) => {
    setBusy(path);
    try {
      await downloadFile(path, fileName);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };
  return { download, busy };
}

const fileNameOf = (name: string, version: number) => `report-card-${name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'student'}-v${version}.pdf`;
export const staffCardPdf = (c: Pick<ExamReportCardDTO, 'reportCardId' | 'fullName' | 'versionNumber'>) => [`/exams/report-cards/${c.reportCardId}/pdf`, fileNameOf(c.fullName, c.versionNumber)] as const;
export { fileNameOf as cardFileName };

/** The office's preview of one card: read it, print it, download the PDF. */
export function ReportCardDialog({ reportCardId, onClose }: { reportCardId: string | null; onClose: () => void }) {
  const q = useReportCard(reportCardId ?? undefined);
  const card = q.data;
  const { print, area } = usePrintArea(() => card && <ReportCardView content={card.content} className="border-0" />);
  const { download, busy } = useFileDownload();
  return (
    <Modal
      open={!!reportCardId}
      onOpenChange={(o) => !o && onClose()}
      title={card ? `Report card of ${card.fullName}` : 'Report card'}
      description={
        card && (
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={CARD_TONES[card.status]}>{EXAM_CARD_STATUS_LABELS[card.status]}</Badge> Version {card.versionNumber} · made {formatDateTime(card.builtAt)}
            {card.releasedAt ? ` · released ${formatDateTime(card.releasedAt)}` : ''}
          </span>
        )
      }
      className="max-w-3xl"
      footer={
        card && (
          <>
            <Button variant="outline" onClick={print}>
              <Printer aria-hidden="true" /> Print
            </Button>
            <Button variant="outline" loading={busy !== null} loadingText="Preparing…" onClick={() => void download(...staffCardPdf(card))}>
              <Download aria-hidden="true" /> Download PDF
            </Button>
          </>
        )
      }
    >
      {q.isLoading ? <Skeleton className="h-96 rounded-card" role="status" aria-label="Loading the report card" /> : q.isError || !card ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <ReportCardView content={card.content} />}
      {area}
    </Modal>
  );
}
