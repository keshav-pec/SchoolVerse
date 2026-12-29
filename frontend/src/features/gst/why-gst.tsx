import { useState, type ReactNode } from 'react';
import { stateTaxLabel, type FeeDocumentLineDTO, type FeeHeadDTO, type GstAmounts, type TaxCategory, type TaxCodeDTO, type TaxLineDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/sv/error-state';
import { formatDateOnly, todayLocal } from '@/lib/format';
import { bpsToPercentText, formatMoney } from '@/lib/money';
import { useTaxCodes } from '../finance/api';
import { useStudentContext } from '../students/context';
import { useGstPreview } from './api';
import { TAX_CATEGORY_LABELS } from './help-copy';

/**
 * "Why?" next to a tax amount. It opens a side panel that says, in one or two short sentences, why there is or isn't GST, then the facts
 * behind it. The legal reference is one more press away, because only the accountant needs it.
 */
export function WhyGst({ about, children }: { about: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="font-semibold text-brand underline-offset-4 hover:underline" aria-label={`Why this GST on ${about}?`} onClick={() => setOpen(true)}>
        Why?
      </button>
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent title="Why this GST?" description={about} className="max-w-[440px]">
          <DrawerBody className="space-y-4">{children}</DrawerBody>
        </DrawerContent>
      </Drawer>
    </>
  );
}

type Fact = [label: string, value: string | null | undefined | false];

function Answer({ sentence, extra, facts, legal }: { sentence: string; extra?: ReactNode; facts: Fact[]; legal?: string | null }) {
  const [more, setMore] = useState(false);
  const shown = facts.filter((f): f is [string, string] => Boolean(f[1]));
  return (
    <>
      <p className="text-base font-semibold" data-testid="why-sentence">
        {sentence}
      </p>
      {extra}
      {shown.length > 0 && (
        <dl className="divide-y divide-line rounded-xl border border-line text-sm">
          {shown.map(([label, value]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 px-3 py-2">
              <dt className="text-muted">{label}</dt>
              <dd className="font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {legal && (
        <div>
          <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={more} onClick={() => setMore((v) => !v)}>
            {more ? 'Hide Details' : 'More Details'}
          </Button>
          {more && <p className="mt-1 text-sm text-muted">{legal}</p>}
        </div>
      )}
    </>
  );
}

/** "₹1,000 + ₹25 CGST + ₹25 SGST" */
function sumInWords(a: Pick<GstAmounts, 'taxableValuePaise' | 'cgstPaise' | 'sgstPaise' | 'igstPaise'>, gstin: string | null | undefined) {
  const parts = [formatMoney(a.taxableValuePaise)];
  if (a.igstPaise) parts.push(`${formatMoney(a.igstPaise)} IGST`);
  if (a.cgstPaise) parts.push(`${formatMoney(a.cgstPaise)} CGST`);
  if (a.sgstPaise) parts.push(`${formatMoney(a.sgstPaise)} ${stateTaxLabel(gstin?.slice(0, 2))}`);
  return parts.join(' + ');
}

function saleSentence(kind: TaxCategory, rateBps: number, education: boolean, sum: string) {
  if (kind === 'TAXABLE') return `${bpsToPercentText(rateBps)}% GST. ${sum}.`;
  if (kind === 'NIL_RATED') return 'GST applies, but the rate is 0%.';
  if (kind === 'OUT_OF_SCOPE') return 'No GST. It does not apply to this.';
  return education ? 'No GST. This is education by a recognised school.' : 'No GST. This is exempt.';
}

/** The day the rate in force on `date` started. Null for the rate the code was made with. */
const rateSince = (code: TaxCodeDTO | undefined, date: string) => [...(code?.rates ?? [])].reverse().find((r) => !r.effectiveFrom || r.effectiveFrom <= date)?.effectiveFrom ?? null;

/** One line of a bill, from what was saved with it. The bill's own numbers never change, whatever happens to the tax code later. */
export function WhyBillLine({ line, date }: { line: FeeDocumentLineDTO; date: string }) {
  const codes = useTaxCodes();
  const code = codes.data?.find((c) => c.taxCodeId === line.taxCodeId);
  const g = line.gst;
  if (!g) return <p className="text-sm">This was billed before SchoolVerse saved GST details, so only the amounts are known.</p>;
  if (codes.isLoading) return <Skeleton className="h-32" role="status" aria-label="Loading" />;
  const since = g.kind === 'TAXABLE' && rateSince(code, date);
  return (
    <Answer
      sentence={!line.taxCodeId && g.reason ? g.reason : saleSentence(g.kind, g.rateBps, code?.educationExemption ?? false, sumInWords(line, g.gstin))}
      facts={[
        ['Tax code', code?.name],
        ['HSN / SAC code', g.hsnSac],
        ['Unit', g.unit],
        ['Rate used from', since && formatDateOnly(since)],
        ['School’s GST number', g.gstin],
      ]}
      legal={line.taxCodeId ? g.reason : null}
    />
  );
}

const EXAMPLE_PAISE = 100_000;

/** A fee type: what a ₹1,000 charge would have today, at the campus in the bar. */
export function WhyFeeType({ head }: { head: Pick<FeeHeadDTO, 'taxCodeId'> }) {
  const ctx = useStudentContext();
  const codes = useTaxCodes();
  const today = todayLocal();
  const q = useGstPreview(ctx.locationId ? { source: 'SALE', date: today, locationId: ctx.locationId, taxCodeId: head.taxCodeId, amountPaise: EXAMPLE_PAISE } : null);
  if (!ctx.locationId) return <p className="text-sm">Choose a campus in the bar at the top first.</p>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!q.data || codes.isLoading) return <Skeleton className="h-32" role="status" aria-label="Loading" />;
  const a = q.data;
  const code = codes.data?.find((c) => c.taxCodeId === head.taxCodeId);
  const since = a.kind === 'TAXABLE' && rateSince(code, today);
  const known = a.kind && a.amounts;
  return (
    <Answer
      sentence={known ? saleSentence(a.kind!, a.rateBps ?? 0, code?.educationExemption ?? false, sumInWords(a.amounts!, a.gstin)) : a.reason}
      extra={
        <>
          {known && a.kind === 'TAXABLE' && <p className="text-sm text-muted">This is an example for a charge of {formatMoney(EXAMPLE_PAISE)}.</p>}
          {known && a.status !== 'READY' && <Alert tone="warning">{a.reason}</Alert>}
        </>
      }
      facts={[
        ['Tax code', code?.name],
        ['Kind', a.kind && TAX_CATEGORY_LABELS[a.kind]],
        ['HSN / SAC code', a.hsnSac],
        ['Unit', a.unit],
        ['Rate used from', since && formatDateOnly(since)],
        ['School’s GST number', a.gstin],
      ]}
      legal={code?.reason}
    />
  );
}

type PurchaseFacts = Omit<TaxLineDTO, 'sourceType' | 'sourceId' | 'sourceNumber' | 'date'>;

function purchaseOutcome(l: PurchaseFacts) {
  if (l.givenUpPaise > 0) return `The school claimed this GST, then gave up ${formatMoney(l.givenUpPaise)} of it. That part was added to the cost.`;
  if (l.itcStatus === 'ELIGIBLE') return 'The school claims this GST back. It is set off against the GST the school owes.';
  if (l.itcStatus === 'PARTIAL') return `The school claims ${formatMoney(l.claimPaise)} of this GST back. The rest is added to the cost.`;
  if (l.itcStatus === 'NEEDS_REVIEW') return 'Someone must still decide whether the school claims this GST back.';
  return l.gstin ? 'The school does not claim this GST back, so it is added to the cost.' : 'The school has no GST number for this campus, so the GST is added to the cost.';
}

/** An expense or a vendor bill: the GST the vendor charged, and what the school does with it. */
export function WhyPurchase({ lines }: { lines: PurchaseFacts[] }) {
  return lines.map((l) => (
    <Answer
      key={l.lineId}
      sentence={`${bpsToPercentText(l.rateBps)}% GST. ${sumInWords(l, l.gstin ?? l.vendorGstin)}.`}
      extra={<p className="text-sm">{purchaseOutcome(l)}</p>}
      facts={[
        ['Vendor', l.vendorName],
        ['Vendor’s GST number', l.vendorGstin],
        ['Vendor’s bill number', l.vendorBillNumber],
        ['School’s GST number', l.gstin],
        ['Reason given', l.gstin && l.decisionReason],
      ]}
    />
  ));
}
