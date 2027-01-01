import { Link } from 'react-router';
import { CircleCheck } from 'lucide-react';
import { GST_RETURN_TYPE_LABELS, GST_RETURN_TYPES, isApproved, type GstReturnBriefDTO, type GstReturnMonthDTO, type GstReturnType } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { LeftBadge } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { useListParams } from '@/hooks/use-list-params';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateOnly, formatMonth, todayLocal } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { useGstReturn, useGstReturns } from './api';
import { RETURNS_INTRO } from './help-copy';
import { addMonths, GstPlaceBar, type GstPlace } from './place';
import { ReturnPage } from './return-page';
import { actionOf, DueDate, ReturnPill } from './return-state';

const WHAT: Record<GstReturnType, string> = { GSTR1: 'What the school sold', GSTR3B: 'The summary, and the tax to pay' };

/** One return of the month: its status, when it is due, and one button for the next step. */
function ReturnCard({ type, place }: { type: GstReturnType; place: GstPlace }) {
  const prepares = useAuth().can('finance:gst:prepare');
  const q = useGstReturn(type, place.scope);
  const r = q.data;
  const name = GST_RETURN_TYPE_LABELS[type];
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!r) return <Skeleton className="h-40" role="status" aria-label="Loading" />;
  const a = actionOf(r, prepares);
  const to = place.link({ tab: 'returns', return: type, ...(r.status === 'FILED' ? {} : { step: a.step }) });
  return (
    <Card aria-label={name} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <CardTitle>{name}</CardTitle>
        <ReturnPill status={r.status} changed={r.changed !== null && !r.payment} />
        <span className="ml-auto">
          <DueDate dueDate={r.dueDate} timing={r.timing} />
        </span>
      </div>
      <p className="text-[13px] text-muted">{WHAT[type]}</p>
      <p className="flex-1 text-[15px]">{r.changed && !r.payment ? `${r.changed.message} It has to be approved again.` : r.message}</p>
      {r.waitsFor && a.next === 'APPROVE' && <p className="text-sm text-muted">{r.waitsFor}</p>}
      {r.filing && r.status === 'FILED' && <p className="text-sm text-muted">ARN {r.filing.arn}</p>}
      <div>
        <Button asChild variant={a.mine ? 'default' : 'outline'}>
          <Link to={to} aria-label={`${a.mine ? a.label : 'Open'}: ${name}`}>
            {a.mine ? a.label : 'Open'}
          </Link>
        </Button>
      </div>
    </Card>
  );
}

/** What is still open before the month is done. The books are only named when they are the last thing. */
function leftOf(m: GstReturnMonthDTO): number {
  const open = [m.gstr1.status !== 'FILED', m.gstr3b.status !== 'FILED', !m.paid].filter(Boolean).length;
  return m.done ? 0 : Math.max(open, 1);
}

function MonthReturns({ month, place }: { month: GstReturnMonthDTO; place: GstPlace }) {
  const booksDiffer = !month.done && month.gstr1.status === 'FILED' && month.gstr3b.status === 'FILED' && month.paid;
  return (
    <section aria-label={`Returns for ${formatMonth(month.month)}`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold">Returns for {formatMonth(month.month)}</h2>
        {month.done ? (
          <Badge tone="success" data-testid="month-done">
            <CircleCheck aria-hidden /> Month Done
          </Badge>
        ) : (
          <LeftBadge left={leftOf(month)} />
        )}
      </div>
      {booksDiffer && (
        <Alert tone="warning" title="The GST in the books is not the same as on the bills">
          Both returns are filed and the tax is paid, but the month is not done until this is right.{' '}
          <Link to={place.link({ tab: 'overview' })} className="font-semibold text-brand hover:underline">
            See What Differs
          </Link>
        </Alert>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {GST_RETURN_TYPES.map((t) => (
          <ReturnCard key={t} type={t} place={place} />
        ))}
      </div>
    </section>
  );
}

function Brief({ type, b }: { type: GstReturnType; b: GstReturnBriefDTO }) {
  return (
    <div className="min-w-0 flex-1 basis-52 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{GST_RETURN_TYPE_LABELS[type]}</span> <ReturnPill status={b.status} />
        {b.timing === 'LATE' && <Badge tone="danger">Late</Badge>}
      </p>
      <p className="mt-0.5 text-[13px] text-muted">{b.arn ? `ARN ${b.arn}` : `Due ${formatDateOnly(b.dueDate)}`}</p>
    </div>
  );
}

function OtherMonths({ months, place }: { months: GstReturnMonthDTO[]; place: GstPlace }) {
  if (months.length === 0) return null;
  return (
    <Card aria-label="Other months">
      <CardTitle>Other months</CardTitle>
      <ul className="mt-1 divide-y divide-line">
        {months.map((m) => (
          <li key={m.month} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <div className="w-full sm:w-36">
              <p className="text-[15px] font-semibold">{formatMonth(m.month)}</p>
              <p className="flex items-center gap-1 text-[13px] text-muted">
                {m.done ? (
                  <>
                    <CircleCheck className="size-3.5 text-success" aria-hidden="true" /> Done
                    {m.toPayPaise ? ` · ${formatMoney(m.toPayPaise)} paid` : ''}
                  </>
                ) : m.toPayPaise ? (
                  `${formatMoney(m.toPayPaise)} ${m.paid ? 'paid' : 'not paid'}`
                ) : (
                  'Not done'
                )}
              </p>
            </div>
            <Brief type="GSTR1" b={m.gstr1} />
            <Brief type="GSTR3B" b={m.gstr3b} />
            <Button asChild size="sm" variant="outline">
              <Link to={place.link({ tab: 'returns', month: m.month })} aria-label={`Open ${formatMonth(m.month)}`}>
                Open
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Returns: the chosen month's two returns, then the other months. `?return=GSTR1&step=numbers` opens one of them. */
export function ReturnsTab({ place }: { place: GstPlace }) {
  const { params } = useListParams();
  const { can } = useAuth();
  const q = useGstReturns(place.scope.registrationId);
  const d = q.data;
  const open = GST_RETURN_TYPES.find((t) => t === params.get('return'));
  const month = d?.months.find((m) => m.month === place.month);
  if (open && d && month) return <ReturnPage key={`${open}-${place.month}`} type={open} place={place} firstMonth={d.firstMonth} />;

  const running = place.month >= todayLocal().slice(0, 7);
  const partOnly = q.error instanceof ApiError && q.error.code === 'GST_CAMPUS_ACCESS';
  // Only while nothing is approved yet: after that the first month can't change.
  const manyOpen = d && d.months.filter((m) => m.gstr1.timing === 'LATE').length > 1 && !d.months.some((m) => isApproved(m.gstr1.status) || isApproved(m.gstr3b.status));
  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{RETURNS_INTRO}</TabIntro>
      <GstPlaceBar place={place} />
      {q.isLoading && <Skeleton className="h-64" role="status" aria-label="Loading" />}
      {partOnly && <Alert tone="info">{(q.error as ApiError).message} A return is for the whole GST number.</Alert>}
      {q.isError && !partOnly && !d && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {d?.note && <Alert tone="info">{d.note}</Alert>}
      {manyOpen && (
        <Alert tone="info" title="Were earlier months filed without SchoolVerse?">
          Then say from which month the returns are made here, so the earlier ones are not shown as late.{' '}
          {can('finance:tax:manage') ? (
            <Link to={place.link({ tab: 'settings' })} className="font-semibold text-brand hover:underline">
              Go To GST Settings
            </Link>
          ) : (
            'Your School Admin can do this in GST Settings.'
          )}
        </Alert>
      )}
      {d && !d.note && !month && (
        <Card aria-label="No returns">
          <p className="text-[15px]">
            {running
              ? `${formatMonth(place.month)} is not over yet. Its returns are made from ${formatDateOnly(`${addMonths(place.month, 1)}-01`)}.`
              : place.month < d.firstMonth
                ? `Returns are made here from ${formatMonth(d.firstMonth)}. Earlier ones were filed without SchoolVerse.`
                : `This GST number was not running in ${formatMonth(place.month)}, so there is nothing to file.`}
          </p>
        </Card>
      )}
      {month && <MonthReturns month={month} place={place} />}
      {d && <OtherMonths months={d.months.filter((m) => m !== month)} place={place} />}
    </div>
  );
}
