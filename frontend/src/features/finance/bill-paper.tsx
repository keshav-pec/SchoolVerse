import { useState } from 'react';
import { Printer } from 'lucide-react';
import { toast } from 'sonner';
import { DOCUMENT_HEADING_LABELS, type BillPaperDTO } from '@shared';
import { Button, type ButtonProps } from '@/components/ui/button';
import { usePrintArea } from '@/components/sv/print-area';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { formatMoney } from '@/lib/money';

/** The GST of a bill said once when every line is the same ("GST: not charged (education)"). Null when the lines differ, so each says its own. */
export function sharedGstWords(lines: { gst?: string | null; taxPaise: number }[]): string | null {
  const words = new Set(lines.map((l) => l.gst ?? null));
  const [only] = words;
  return words.size === 1 && only && lines.every((l) => l.taxPaise === 0) ? `GST: ${only}` : null;
}

/** One bill on paper: the same page for the office and for the family. The GST columns appear only when a line has GST. */
export function BillPaper({ paper: p }: { paper: BillPaperDTO }) {
  const taxed = p.totals.cgstPaise + p.totals.sgstPaise + p.totals.igstPaise > 0;
  const igst = p.totals.igstPaise > 0;
  const discounted = p.lines.some((l) => l.discountPaise > 0);
  const coded = p.gstin !== null && p.lines.some((l) => l.hsnSac);
  const once = sharedGstWords(p.lines);
  const num = 'px-2 py-1.5 text-right tabular-nums';
  const money = (paise: number) => (paise ? formatMoney(paise) : '—');
  return (
    <article className="bg-white p-6 text-[13px] text-black" aria-label={`${DOCUMENT_HEADING_LABELS[p.heading]} ${p.number}`}>
      <header className="border-b border-black/40 pb-3 text-center">
        <p className="text-lg font-extrabold">{p.schoolName}</p>
        {p.schoolAddress && <p>{p.schoolAddress}</p>}
        {p.gstin && <p className="font-semibold">GSTIN: {p.gstin}</p>}
        <h1 className="mt-2 text-base font-bold tracking-wide uppercase">{DOCUMENT_HEADING_LABELS[p.heading]}</h1>
      </header>
      <div className="flex justify-between gap-6 py-3">
        <div>
          <p className="font-bold">{p.studentName}</p>
          <p>{[p.className, p.admissionNumber && `Admission no. ${p.admissionNumber}`].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="text-right">
          <p className="font-bold">No. {p.number}</p>
          <p>Date {formatDateOnly(p.issueDate)}</p>
          {p.dueDate && <p>Pay by {formatDateOnly(p.dueDate)}</p>}
          {p.against && (
            <p>
              For bill {p.against.number} of {formatDateOnly(p.against.date)}
            </p>
          )}
        </div>
      </div>
      <table className="w-full border-y border-black/40">
        <thead className="border-b border-black/40 text-left">
          <tr>
            <th className="px-2 py-1.5">What</th>
            {coded && <th className="px-2 py-1.5">HSN/SAC</th>}
            <th className={num}>Price</th>
            {discounted && <th className={num}>Discount</th>}
            {taxed && (
              <>
                <th className={num}>Before GST</th>
                {igst ? (
                  <th className={num}>IGST</th>
                ) : (
                  <>
                    <th className={num}>CGST</th>
                    <th className={num}>{p.stateTax}</th>
                  </>
                )}
              </>
            )}
            <th className={num}>Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-black/15">
          {p.lines.map((l, i) => (
            <tr key={i}>
              <td className="px-2 py-1.5">
                {l.description}
                {!once && l.gst && <span className="block text-[12px]">GST: {l.gst}</span>}
              </td>
              {coded && <td className="px-2 py-1.5">{[l.hsnSac, l.unit].filter(Boolean).join(' · ') || '—'}</td>}
              <td className={num}>{formatMoney(l.basePaise)}</td>
              {discounted && <td className={num}>{l.discountPaise ? formatMoney(-l.discountPaise) : '—'}</td>}
              {taxed && (
                <>
                  <td className={num}>{formatMoney(l.taxableValuePaise)}</td>
                  {igst ? (
                    <td className={num}>{money(l.igstPaise)}</td>
                  ) : (
                    <>
                      <td className={num}>{money(l.cgstPaise)}</td>
                      <td className={num}>{money(l.sgstPaise)}</td>
                    </>
                  )}
                </>
              )}
              <td className={num}>{formatMoney(l.totalPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex justify-between gap-6 pt-3">
        <p>{once}</p>
        <dl className="w-64 space-y-1">
          {(
            [
              taxed && ['Before GST', p.totals.taxableValuePaise],
              taxed && !igst && ['CGST', p.totals.cgstPaise],
              taxed && !igst && [p.stateTax, p.totals.sgstPaise],
              igst && ['IGST', p.totals.igstPaise],
            ] as (false | [string, number])[]
          )
            .filter((r): r is [string, number] => !!r)
            .map(([label, paise]) => (
              <div key={label} className="flex justify-between">
                <dt>{label}</dt>
                <dd className="tabular-nums">{formatMoney(paise)}</dd>
              </div>
            ))}
          <div className="flex justify-between border-t border-black/40 pt-1 text-sm font-bold">
            <dt>Total</dt>
            <dd className="tabular-nums">{formatMoney(p.totals.totalPaise)}</dd>
          </div>
          {p.heading !== 'CREDIT_NOTE' && (
            <>
              <div className="flex justify-between">
                <dt>Paid</dt>
                <dd className="tabular-nums">{formatMoney(p.paidPaise)}</dd>
              </div>
              <div className="flex justify-between font-semibold">
                <dt>Left to pay</dt>
                <dd className="tabular-nums">{formatMoney(p.balancePaise)}</dd>
              </div>
            </>
          )}
        </dl>
      </div>
      <footer className="mt-8 border-t border-black/40 pt-2 text-center text-[12px]">Made by computer with SchoolVerse. No signature is needed.</footer>
    </article>
  );
}

/** Print Bill: gets the paper, then opens the browser's print window (which can also save a PDF). */
export function PrintBillButton({ path, number, ...props }: { path: string; number: string } & Pick<ButtonProps, 'size' | 'variant' | 'className'>) {
  const [paper, setPaper] = useState<BillPaperDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const { print, area } = usePrintArea(() => paper && <BillPaper paper={paper} />);
  const open = async () => {
    setBusy(true);
    try {
      setPaper(await api.get<BillPaperDTO>(path));
      print();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="outline" {...props} loading={busy} loadingText="Opening…" onClick={() => void open()} aria-label={`Print Bill ${number}`}>
        <Printer /> Print Bill
      </Button>
      {area}
    </>
  );
}
