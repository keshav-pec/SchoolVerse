import { useState } from 'react';
import { Link } from 'react-router';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { isReported, plural, type GstHeads, type GstReturnDTO, type GstReturnLineDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { Pager } from '@/components/sv/pager';
import { useListParams } from '@/hooks/use-list-params';
import { formatDateOnly, formatMonth } from '@/lib/format';
import { bpsToPercentText, formatMoney } from '@/lib/money';
import { LINES_PAGE_SIZE, useGstReturn, useGstReturnLines, type ReturnLineFilter } from './api';
import { TAX_CATEGORY_LABELS, TIP_NOT_WORKED_OUT, TIP_THREE_WAY } from './help-copy';
import { addMonths, type GstPlace } from './place';

/** One number of the return. With a `filter`, it opens the records behind it. */
interface Row {
  key: string;
  label: string;
  paise: number;
  /** Beside the amount, in grey: "on sales of ₹2,000". */
  note?: string;
  filter?: ReturnLineFilter;
  strong?: boolean;
}
interface Section {
  title: string;
  rows: Row[];
}

const sum = (h: GstHeads) => h.cgstPaise + h.sgstPaise + h.igstPaise;
/** "CGST ₹10, SGST ₹10". Only the ones that are there. */
export const splitText = (h: GstHeads) => (['cgstPaise', 'sgstPaise', 'igstPaise'] as const).filter((k) => h[k] !== 0).map((k) => `${k.slice(0, 4).toUpperCase()} ${formatMoney(h[k])}`).join(', ');

/** The numbers of a return, in the order a person reads them. The same list for last month gives the change. */
export function sectionsOf(r: GstReturnDTO): Section[] {
  const sales = r.gstr3b?.sales ?? r.gstr1!;
  const noGst: Row[] = [
    { key: 'exempt', label: 'Exempt sales', paise: sales.exemptPaise, filter: { part: 'SALE', kind: 'EXEMPT' } },
    ...(sales.nilRatedPaise ? [{ key: 'nil', label: 'Sales at 0% GST', paise: sales.nilRatedPaise, filter: { part: 'SALE', kind: 'NIL_RATED' } }] : []),
    ...(sales.outOfScopePaise ? [{ key: 'out', label: 'Money with no GST at all', paise: sales.outOfScopePaise, filter: { part: 'SALE', kind: 'OUT_OF_SCOPE' } }] : []),
  ];
  const taxed = { part: 'SALE', kind: 'TAXABLE' };
  const gstOnSales: Row = { key: 'gst', label: 'GST on sales', paise: sales.taxable.taxPaise, note: splitText(sales.taxable), filter: taxed, strong: true };
  if (r.gstr1) {
    return [{ title: 'Sales', rows: [...r.gstr1.byRate.map((x): Row => ({ key: `rate-${x.rateBps}`, label: `Sales with ${bpsToPercentText(x.rateBps)}% GST`, paise: x.taxableValuePaise, filter: { ...taxed, rateBps: x.rateBps } })), ...noGst, gstOnSales] }];
  }
  const n = r.gstr3b!;
  const used = n.used.reduce((t, u) => t + u.paise, 0);
  const some = (key: string, label: string, paise: number, extra: Partial<Row> = {}): Row[] => (paise === 0 ? [] : [{ key, label, paise, ...extra }]);
  return [
    { title: 'Sales', rows: [{ key: 'taxable', label: 'Sales with GST', paise: sales.taxable.taxableValuePaise, filter: taxed }, ...noGst, gstOnSales] },
    {
      title: 'Credit from purchases',
      rows: [
        { key: 'fresh', label: 'Credit of this month', paise: sum(n.credit.fresh), note: splitText(n.credit.fresh), filter: { part: 'CREDIT' } },
        ...some('before', 'Left from earlier months', sum(n.credit.broughtForward)),
        ...some('back', 'Credit taken back', 0 - sum(n.credit.takenBack), { filter: { part: 'TAKEN_BACK' } }),
        { key: 'use', label: 'Credit to use', paise: sum(n.credit.toUse), strong: true },
      ],
    },
    {
      title: 'To pay',
      rows: [
        ...some('notes', 'Credit notes left from earlier months', sum(n.salesBroughtForward)),
        { key: 'owed', label: 'GST owed on sales', paise: sum(n.owed) },
        { key: 'used', label: 'Paid with credit', paise: 0 - used, note: n.used.map((u) => `${u.credit} credit ${formatMoney(u.paise)}${u.credit === u.tax ? '' : ` for ${u.tax}`}`).join(', ') },
        ...some('backOwed', 'Owed for credit taken back', sum(n.takenBackOwed)),
        { key: 'pay', label: 'To pay from the bank', paise: n.toPay.totalPaise, note: splitText(n.toPay), strong: true },
        ...some('next', 'Credit left for next month', sum(n.carriedForward.credit)),
      ],
    },
  ];
}

const changeText = (now: number, before: number | undefined, month: string) => {
  if (before === undefined) return null;
  if (now === before) return `Same as ${formatMonth(month)}`;
  return `${formatMoney(Math.abs(now - before))} ${now > before ? 'more' : 'less'} than ${formatMonth(month)}`;
};

function NumberRow({ row, change, onOpen }: { row: Row; change: string | null; onOpen: () => void }) {
  return (
    <li className="py-2.5">
      <div className="flex items-baseline justify-between gap-x-4">
        <p className={row.strong ? 'text-[15px] font-bold' : 'text-[15px]'}>{row.label}</p>
        {row.filter && row.paise !== 0 ? (
          <button type="button" className="text-[15px] font-bold text-brand tabular-nums hover:underline" onClick={onOpen} aria-label={`${row.label}: ${formatMoney(row.paise)}. See the records`}>
            {formatMoney(row.paise)}
          </button>
        ) : (
          <span className={row.strong ? 'text-[15px] font-extrabold tabular-nums' : 'text-[15px] tabular-nums'}>{formatMoney(row.paise)}</span>
        )}
      </div>
      {row.note && <p className="text-[13px] text-muted">{row.note}</p>}
      {change && <p className="text-xs text-muted">{change}</p>}
    </li>
  );
}

/** Bills = books = return, in words. */
function Checks({ r }: { r: GstReturnDTO }) {
  return (
    <Card aria-label="Checks">
      <HelpHeading title="Checks" help={TIP_THREE_WAY} />
      {r.agreement.length === 0 && <p className="mt-1 text-sm text-muted">The books are kept for the whole school, so only someone who works at every campus sees this check.</p>}
      <ul className="mt-1 divide-y divide-line text-sm">
        {r.agreement.map((a) => (
          <li key={a.side} className="flex items-start gap-2 py-2.5">
            {a.agrees ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />}
            <div>
              <p className="text-[15px] font-semibold">
                {a.side === 'SALES' ? 'GST on sales' : 'Credit from purchases'}: {a.agrees ? 'bills and books agree' : 'bills and books are not the same'}
              </p>
              <p className="text-muted">
                Bills {formatMoney(a.billsPaise)} · Books {formatMoney(a.booksPaise)} · This return {formatMoney(a.returnPaise)}
                {a.earlierPaise !== 0 && ` (${formatMoney(a.earlierPaise)} from an earlier month)`}
              </p>
              {a.side === 'CREDIT' && a.agrees && a.returnPaise !== a.billsPaise && <p className="text-muted">Credit is used only after the vendor’s bill is in the government file, so this return can have more or less than the month’s purchases.</p>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The codes and bill numbers the portal also asks for. Few people look at them, so they are folded away. */
function CodesAndNumbers({ r }: { r: GstReturnDTO }) {
  const [open, setOpen] = useState(false);
  const n = r.gstr1!;
  if (n.hsn.length === 0 && n.documents.length === 0) return null;
  return (
    <div>
      <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide Codes And Bill Numbers' : 'Show Codes And Bill Numbers'}
      </Button>
      {open && (
        <div className="mt-2 grid gap-4 lg:grid-cols-2">
          <Card aria-label="HSN and SAC codes">
            <CardTitle>HSN and SAC codes</CardTitle>
            <ul className="mt-1 divide-y divide-line text-sm">
              {n.hsn.map((h) => (
                <li key={[h.hsnSac, h.unit, h.kind, h.rateBps].join('|')} className="flex justify-between gap-3 py-2">
                  <span>
                    <b>{h.hsnSac ?? 'No code'}</b> <span className="text-muted">{h.kind === 'TAXABLE' ? `${bpsToPercentText(h.rateBps)}% GST` : TAX_CATEGORY_LABELS[h.kind]}</span>
                  </span>
                  <span className="tabular-nums">{formatMoney(h.taxableValuePaise)}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card aria-label="Bill numbers used">
            <CardTitle>Bill numbers used</CardTitle>
            <ul className="mt-1 divide-y divide-line text-sm">
              {n.documents.map((d) => (
                <li key={`${d.document}-${d.from}`} className="flex flex-wrap justify-between gap-x-3 py-2">
                  <span>
                    <b>{d.document}</b> <span className="text-muted">· {d.count}</span>
                  </span>
                  <span className="text-muted">{d.from === d.to ? d.from : `${d.from} to ${d.to}`}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </div>
  );
}

const lineId = (l: GstReturnLineDTO) => l.recordKey.split(':')[1]!;

/** The bills or purchases behind one number. Each opens at its own month, where it can be looked at. */
function LinesDrawer({ r, row, place, onClose }: { r: GstReturnDTO; row: Row; place: GstPlace; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const q = useGstReturnLines(r.type, { registrationId: r.registrationId, month: r.month }, row.filter!, page);
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / LINES_PAGE_SIZE)) : 1;
  const to = (l: GstReturnLineDTO) => place.link({ tab: 'records', month: l.date.slice(0, 7), ...(l.part === 'SALE' ? { type: 'sales', open: l.sourceId } : { type: 'purchases', open: lineId(l) }) });
  return (
    <Drawer open onOpenChange={(o) => !o && onClose()}>
      <DrawerContent title={row.label} description={q.data ? `${plural(q.data.total, 'record')} · Value ${formatMoney(q.data.totals.taxableValuePaise)} · GST ${formatMoney(q.data.totals.taxPaise)}` : undefined}>
        <DrawerBody className="space-y-3">
          {q.isLoading && <Skeleton className="h-40" role="status" aria-label="Loading" />}
          {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
          <ul className="divide-y divide-line text-sm" aria-label="Records behind this number">
            {q.data?.items.map((l) => (
              <li key={`${l.part}-${l.recordKey}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2.5">
                <div className="min-w-0">
                  <Link to={to(l)} className="font-semibold text-brand hover:underline">
                    {l.number}
                  </Link>
                  <p className="text-[13px] text-muted">
                    {[formatDateOnly(l.date), l.document !== 'Bill' && l.document, l.description].filter(Boolean).join(' · ')}
                  </p>
                  {l.earlier && <Badge tone="sun">From an earlier month</Badge>}
                </div>
                <div className="ml-auto text-right tabular-nums">
                  <p className="font-semibold">{formatMoney(l.taxableValuePaise)}</p>
                  <p className="text-[13px] text-muted">GST {formatMoney(l.taxPaise)}</p>
                </div>
              </li>
            ))}
          </ul>
          {pages > 1 && <Pager page={page} pages={pages} onPage={setPage} />}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

/** Check Numbers: sales, credit from purchases, what is left to pay, and the checks. `firstMonth` has no month before it to compare with. */
export function ReturnNumbers({ r, place, firstMonth }: { r: GstReturnDTO; place: GstPlace; firstMonth: string }) {
  const { params, setParam } = useListParams();
  const before = addMonths(r.month, -1);
  const last = useGstReturn(r.type, { registrationId: r.registrationId, month: before }, before >= firstMonth).data;
  const old = new Map(last ? sectionsOf(last).flatMap((s) => s.rows.map((x) => [x.key, x.paise] as const)) : []);
  const sections = sectionsOf(r);
  const opened = sections.flatMap((s) => s.rows).find((x) => x.filter && x.key === params.get('open'));
  const n = (r.gstr1 ?? r.gstr3b)!;
  return (
    <div className="space-y-4">
      {r.nil && <Alert tone="info">{isReported(r.status) ? 'Nothing was sold this month, so a nil return was filed.' : 'Nothing to report this month. A nil return still has to be filed, with every number at zero.'}</Alert>}
      <div className={sections.length > 1 ? 'grid items-start gap-4 lg:grid-cols-3' : ''}>
        {sections.map((s) => (
          <Card key={s.title} aria-label={s.title}>
            <CardTitle>{s.title}</CardTitle>
            <ul className="mt-1 divide-y divide-line">
              {s.rows.map((x) => {
                const sign = x.key === 'used' ? -1 : 1; // credit used is written as a minus, but more of it is still "more"
                return <NumberRow key={x.key} row={x} change={changeText(sign * x.paise, last ? sign * (old.get(x.key) ?? 0) : undefined, before)} onOpen={() => setParam({ open: x.key }, true)} />;
              })}
            </ul>
          </Card>
        ))}
      </div>
      {n.earlier.count > 0 && (
        <Alert tone="info">
          {plural(n.earlier.count, 'record')} in this return {n.earlier.count === 1 ? 'is' : 'are'} from an earlier month. {n.earlier.count === 1 ? 'It was' : 'They were'} added after that month’s return was filed.
        </Alert>
      )}
      {r.gstr1 && <CodesAndNumbers r={r} />}
      <Checks r={r} />
      {r.gstr3b && (
        <p className="flex items-center gap-1 text-sm text-muted">
          Reverse charge is not worked out here. <InfoTip label="About reverse charge">{TIP_NOT_WORKED_OUT}</InfoTip>
        </p>
      )}
      {opened && <LinesDrawer key={opened.key} r={r} row={opened} place={place} onClose={() => setParam({ open: null }, true)} />}
    </div>
  );
}
