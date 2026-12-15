import type { ExamHallTicketDTO } from '@shared';
import { cn } from '@/lib/utils';
import { shortDay } from './api';

/** One hall ticket as it prints. The office's section print and the parent's screen use the same one. */
export function HallTicketView({ ticket: t, examName, schoolName, instructions, signatureLabel, className }: { ticket: ExamHallTicketDTO; examName: string; schoolName: string; instructions: string; signatureLabel: string; className?: string }) {
  return (
    <article className={cn('rounded-xl border border-line bg-white p-4 text-[13px]', className)} aria-label={`Hall ticket: ${t.fullName}`}>
      <header className="border-b border-line pb-2 text-center">
        <p className="text-base font-extrabold">{schoolName}</p>
        <p className="font-semibold">Hall ticket · {examName}</p>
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
      {instructions && <p className="mt-2 whitespace-pre-line text-muted">{instructions}</p>}
      <p className="mt-6 text-right">
        <span className="inline-block min-w-32 border-t border-ink/40 pt-1 text-center">{signatureLabel}</span>
      </p>
    </article>
  );
}
