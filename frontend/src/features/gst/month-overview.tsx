import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CircleCheck, Clock, ListChecks, Upload } from 'lucide-react';
import { isReported, plural, type GstAttentionDTO, type GstAttentionItemDTO, type GstAttentionKey, type GstFileDTO, type GstReturnDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ChecklistHeading, DoneFold } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { StatTile } from '@/components/sv/stat-tile';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly, formatDateTime, formatMonth, todayLocal } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { useGstAttention, useGstReturn, useGstSummary } from './api';
import { MONTH_INTRO, TIP_THINGS_TO_FIX, TIP_TO_PAY } from './help-copy';
import { addMonths, GstPlaceBar, type GstPlace } from './place';
import { actionOf, nextOf, returnName, type ReturnNext } from './return-state';

/** The government makes GSTR-2B on the 14th of the next month. */
export const fileDay = (month: string) => `${addMonths(month, 1)}-14`;

interface Step {
  tone: 'do' | 'wait' | 'clean';
  title: string;
  text: string;
  action?: { label: string; to: string };
}

const RETURN_TITLE: Record<ReturnNext, (name: string) => string> = {
  PREPARE: (n) => `Prepare ${n}`, PREPARE_AGAIN: (n) => `${n} changed after it was approved`, APPROVE: (n) => `Approve ${n}`, DOWNLOAD: (n) => `File ${n} on the GST portal`, SAVE_PROOF: (n) => `Save the proof of ${n}`, CHECK_PROOF: (n) => `Check the proof of ${n}`, PAY: (n) => `Record the tax payment of ${n}`,
};
/** The month's returns: what this person can do now, or what they wait for. */
function returnStep(returns: GstReturnDTO[], canPrepare: boolean, link: GstPlace['link'], name: string): Step {
  const open = returns.filter((r) => nextOf(r) !== null);
  const mine = open.find((r) => actionOf(r, canPrepare).mine && !((r.status === 'NOT_STARTED' || r.status === 'DRAFT') && r.waitsFor));
  if (mine) {
    const a = actionOf(mine, canPrepare);
    return { tone: 'do', title: RETURN_TITLE[a.next!](returnName(mine.type, mine.month)), text: `${mine.changed ? mine.changed.message : mine.message}${mine.timing === 'LATE' ? ` It was due on ${formatDateOnly(mine.dueDate)}.` : mine.timing === 'DUE_SOON' ? ` It is due on ${formatDateOnly(mine.dueDate)}.` : ''}`, action: { label: a.label, to: link({ tab: 'returns', return: mine.type, step: a.step }) } };
  }
  const first = open[0];
  if (first) return { tone: 'wait', title: `${returnName(first.type, first.month)} is not filed yet`, text: first.waitsFor ?? first.message, action: { label: 'Open Returns', to: link({ tab: 'returns' }) } };
  return { tone: 'clean', title: `${name} is done`, text: 'Both returns are filed, and there is no tax left to pay.' };
}

/**
 * The one thing to do next for a month. The government file comes first, because it shows most of what is left to fix; then the problems,
 * then the two returns. `file` is undefined for someone who can't see the whole GST number, so nothing is said about it. `returns` is empty
 * when the month has none. Someone who only approves is sent to their return, not to problems they can't fix.
 */
export function nextStep({ month, today, attention, file, canUpload, link, returns = [] }: { month: string; today: string; attention: Pick<GstAttentionDTO, 'total' | 'items'>; file: GstFileDTO | null | undefined; canUpload: boolean; link: GstPlace['link']; returns?: GstReturnDTO[] }): Step {
  const name = formatMonth(month);
  const over = month < today.slice(0, 7);
  const first = attention.items[0];
  const step = returns.length ? returnStep(returns, canUpload, link, name) : null;
  // Once the GSTR-3B is with the government, a file for that month changes nothing.
  const missing = over && file === null && !returns.some((r) => r.type === 'GSTR3B' && isReported(r.status));
  if (step?.tone === 'do' && !canUpload) return step;
  // Filed and paid: what was accepted on the way is still in the list, but it is not this month's work any more.
  if (step?.tone === 'clean' && !attention.items.some((i) => i.level === 'MUST_FIX')) return attention.total > 0 ? { ...step, text: `${step.text} You can still check what is listed below. A change goes into the next return.` } : step;
  if (missing && canUpload && today >= fileDay(month)) return { tone: 'do', title: `Upload the ${name} government file`, text: 'It is the government’s list of what vendors sold to the school. SchoolVerse compares it with your purchases.', action: { label: 'Upload Government File', to: link({ tab: 'purchases' }) } };
  if (attention.total > 0 && first) return { tone: 'do', title: `Fix ${plural(attention.total, 'thing')} for ${name}`, text: `Start with this one: ${first.title}.`, action: { label: first.fix.label, to: first.fix.path } };
  if (!over) return { tone: 'wait', title: `Nothing to fix for ${name} so far`, text: 'The month is not over yet. New bills and purchases are added here by themselves.' };
  // GSTR-1 doesn't need the file, so it can go on before the 14th.
  if (step && (!missing || step.action?.to.includes('return=GSTR1'))) return step;
  if (missing && today < fileDay(month)) return { tone: 'wait', title: `Wait for the ${name} government file`, text: `The government makes it on ${formatDateOnly(fileDay(month))}. Download it then, and upload it here.` };
  if (missing) return { tone: 'wait', title: `The ${name} government file is not uploaded yet`, text: 'Ask the person who prepares GST to upload it.' };
  return { tone: 'clean', title: `Nothing to fix for ${name}.`, text: 'The numbers below are ready for your accountant.' };
}

const STEP_ICON = { do: ListChecks, wait: Clock, clean: CircleCheck } as const;

function NextStepCard({ step }: { step: Step }) {
  const Icon = step.action?.label === 'Upload Government File' ? Upload : STEP_ICON[step.tone];
  return (
    <Card aria-label="Next step" className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <Icon className={step.tone === 'clean' ? 'size-7 shrink-0 text-success' : step.tone === 'do' ? 'size-7 shrink-0 text-brand' : 'size-7 shrink-0 text-muted'} aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-56">
        <h2 className="text-lg font-extrabold" data-testid="gst-next-step">
          {step.title}
        </h2>
        <p className="text-[15px] text-muted">{step.text}</p>
      </div>
      {step.action && (
        <Button asChild>
          <Link to={step.action.to}>{step.action.label}</Link>
        </Button>
      )}
    </Card>
  );
}

/** The checks that passed, by what is not in the list. A check that could not be made is left out, never called done. */
function doneChecks(attention: GstAttentionDTO, file: GstFileDTO | null | undefined): string[] {
  const clean = (...keys: GstAttentionKey[]) => !attention.items.some((i) => keys.includes(i.key));
  return [
    file && `The government file is in, uploaded on ${formatDateTime(file.uploadedAt)}${file.uploadedByName ? ` by ${file.uploadedByName}` : ''}.`,
    file && clean('AMOUNTS_DIFFER', 'NOT_IN_BOOKS', 'POSSIBLE_MATCH', 'CLAIM_WITHOUT_DETAILS', 'CREDIT_NOT_ALLOWED') && 'Purchases agree with the government file.',
    clean('CLAIM_NOT_DECIDED') && 'Every purchase has a decision about claiming its GST.',
    clean('TAX_CODE_MISSING', 'HSN_MISSING') && 'Every fee type has its tax code, and everything with GST has its HSN or SAC code.',
    attention.booksChecked && clean('BOOKS_DIFFER') && 'The GST in the books is the same as on the bills.',
  ].filter((x): x is string => !!x);
}

const FIRST = 8;

export function FixRow({ item }: { item: GstAttentionItemDTO }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-sm">
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-[15px] font-semibold">{item.title}</p>
        <p className="text-muted">{item.detail}</p>
      </div>
      {item.taxPaise !== null && item.taxPaise !== 0 && <span className="text-muted">GST {formatMoney(item.taxPaise)}</span>}
      {item.level !== 'INFO' && <Badge tone={item.level === 'MUST_FIX' ? 'warning' : 'sun'}>{item.level === 'MUST_FIX' ? 'Must fix' : 'Please check'}</Badge>}
      <Button asChild size="sm" variant="outline">
        <Link to={item.fix.path} aria-label={`${item.fix.label}: ${item.title}`}>
          {item.fix.label}
        </Link>
      </Button>
    </li>
  );
}

function ThingsToFix({ attention, file, month }: { attention: GstAttentionDTO; file: GstFileDTO | null | undefined; month: string }) {
  const [all, setAll] = useState(false);
  const todo = attention.items.filter((i) => i.level !== 'INFO');
  const info = attention.items.filter((i) => i.level === 'INFO');
  const done = doneChecks(attention, file);
  return (
    <Card aria-label="Things to fix">
      <ChecklistHeading title={`Things to fix for ${formatMonth(month)}`} help={TIP_THINGS_TO_FIX} helpLabel="About things to fix" left={attention.total} />
      {todo.length > 0 && (
        <ul className="mt-1 divide-y divide-line" aria-label="Still to fix">
          {(all ? todo : todo.slice(0, FIRST)).map((i) => (
            <FixRow key={i.id} item={i} />
          ))}
        </ul>
      )}
      {todo.length > FIRST && (
        <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show Fewer' : `Show ${todo.length - FIRST} More`}
        </Button>
      )}
      {info.length > 0 && (
        <section aria-label="Good to know" className="mt-3 border-t border-line pt-3">
          <h3 className="text-sm font-bold">Good to know</h3>
          <ul className="divide-y divide-line">
            {info.map((i) => (
              <FixRow key={i.id} item={i} />
            ))}
          </ul>
        </section>
      )}
      <DoneFold count={done.length}>
        <ul className="space-y-1.5 text-sm" aria-label="Done">
          {done.map((text) => (
            <li key={text} className="flex items-start gap-2">
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" /> {text}
            </li>
          ))}
        </ul>
      </DoneFold>
    </Card>
  );
}

/** The page shows one month. Problems in another one are not lost: they are one press away. */
function OtherMonths({ place }: { place: GstPlace }) {
  const q = useGstAttention({ registrationId: place.scope.registrationId });
  const counts = new Map<string, number>();
  for (const i of q.data?.items ?? []) if (i.level !== 'INFO' && i.month && i.month !== place.month) counts.set(i.month, (counts.get(i.month) ?? 0) + 1);
  if (counts.size === 0) return null;
  return (
    <p className="text-sm text-muted">
      Other months with something to fix:{' '}
      {[...counts].sort().map(([month, n], i): ReactNode => (
        <span key={month}>
          {i > 0 && ', '}
          <button type="button" className="font-semibold text-brand hover:underline" onClick={() => place.setMonth(month)}>
            {formatMonth(month)} ({n})
          </button>
        </span>
      ))}
    </p>
  );
}

/** Overview for a school with a GST number: the next step, the month in four numbers, and the one list of things to fix. */
export function MonthOverview({ place }: { place: GstPlace }) {
  const { can } = useAuth();
  const { month, link } = place;
  const summary = useGstSummary(place.scope);
  const attention = useGstAttention(place.scope);
  // The totals belong to every campus of the number. Someone who works at one of them still gets their own list.
  const partOnly = summary.error instanceof ApiError && summary.error.code === 'GST_CAMPUS_ACCESS';
  const s = summary.data;
  // The current month, and a number that files quarterly, have no returns.
  const hasReturns = !!s && month < todayLocal().slice(0, 7) && place.number.filing === 'MONTHLY';
  const returns = [useGstReturn('GSTR1', place.scope, hasReturns), useGstReturn('GSTR3B', place.scope, hasReturns)];
  const failed = attention.isError ? attention : summary.isError && !partOnly ? summary : null;
  const ready = attention.data && (s || partOnly) && (!hasReturns || returns.every((r) => !r.isPending));
  const credit = s && s.credit.thisMonth.totalPaise + s.credit.earlierPaise;
  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{MONTH_INTRO}</TabIntro>
      <GstPlaceBar place={place} />
      {place.number.filingNote && <Alert tone="info">{place.number.filingNote}</Alert>}
      {failed && <ErrorState error={failed.error} onRetry={() => void failed.refetch()} retrying={failed.isFetching} />}
      {!ready && !failed && <Skeleton className="h-64" role="status" aria-label="Loading" />}
      {ready && !failed && (
        <>
          <NextStepCard step={nextStep({ month, today: todayLocal(), attention: attention.data, file: s?.file, canUpload: can('finance:gst:prepare'), link, returns: returns.flatMap((r) => r.data ?? []) })} />
          {partOnly && <Alert tone="info">{messageFor(summary.error)} Below are the things to fix at your own campuses.</Alert>}
          {s && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="The month in numbers">
              <StatTile label="Sales with GST" value={formatMoney(s.sales.withGstPaise)} hint={`Exempt sales: ${formatMoney(s.sales.exemptPaise)}`} to={link({ tab: 'records', type: 'sales' })} />
              <StatTile label="GST on sales" value={formatMoney(s.gstOnSales.totalPaise)} hint="Collected from families" to={link({ tab: 'records', type: 'sales', kind: 'TAXABLE' })} />
              <StatTile
                label="Credit to use"
                value={formatMoney(credit!)}
                hint={s.credit.waitingPaise > 0 ? `${formatMoney(s.credit.waitingPaise)} more is waiting` : s.credit.earlierPaise > 0 ? `${formatMoney(s.credit.earlierPaise)} is from earlier months` : 'GST claimed back on purchases'}
                to={link({ tab: 'purchases', show: 'all' })}
              />
              <StatTile label="To pay" value={formatMoney(s.toPay.totalPaise)} hint="GST on sales minus credit" help={TIP_TO_PAY} />
            </div>
          )}
          <ThingsToFix attention={attention.data} file={s?.file} month={month} />
          <OtherMonths place={place} />
        </>
      )}
    </div>
  );
}
