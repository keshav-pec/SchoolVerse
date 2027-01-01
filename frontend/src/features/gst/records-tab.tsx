import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { GST_RETURN_TYPE_LABELS, MATCH_RESULT_LABELS, plural, type GstPurchaseRecordDTO, type GstRecordReturn, type GstRecordType } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { FilterPills } from '@/components/sv/chips';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { Pager } from '@/components/sv/pager';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly, formatMonth } from '@/lib/format';
import { bpsToPercentText, formatMoney } from '@/lib/money';
import { AdjustmentDrawer } from '../finance/adjustment-drawer';
import { BillDrawer, JournalModal } from '../finance/bill-drawer';
import { downloadFile } from '../finance/ops-api';
import { RECORDS_PAGE_SIZE, recordsCsvPath, useGstRecords, type GstRecordFilters } from './api';
import { recordNumber } from './claim-decision';
import { CLAIM_LABELS, RECORDS_INTRO, TAX_CATEGORY_LABELS } from './help-copy';
import { GstPaymentsCard } from './payments-card';
import { GstPlaceBar, type GstPlace } from './place';
import { WhyPurchase } from './why-gst';

const TYPES: { value: GstRecordType; label: string }[] = [
  { value: 'sales', label: 'Sales' },
  { value: 'purchases', label: 'Purchases' },
  { value: 'hsn', label: 'HSN Summary' },
];
const EMPTY: Record<GstRecordType, string> = { sales: 'No bills', purchases: 'No purchases with GST', hsn: 'Nothing sold' };
const options = (all: string, labels: Record<string, string>) => [{ value: '', label: all }, ...Object.entries(labels).map(([value, label]) => ({ value, label }))];
const rate = (bps: number) => `${bpsToPercentText(bps)}%`;

/**
 * Records: every bill and purchase of the month with its GST, and the totals by HSN code. Read-only. A row opens the bill or purchase
 * itself, and a mistake is corrected there.
 */
export function RecordsTab({ place }: { place: GstPlace }) {
  const { can } = useAuth();
  const { params, setParam } = useListParams();
  const pay = can('finance:tax:manage');
  const pills = [...TYPES, ...(pay ? [{ value: 'payments', label: 'GST Payments' }] : [])];
  const type = pills.find((t) => t.value === params.get('type'))?.value ?? 'sales';
  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{RECORDS_INTRO}</TabIntro>
      <GstPlaceBar place={place} />
      <FilterPills label="Records" options={pills} value={type} onChange={(v) => setParam({ type: v === 'sales' ? null : v, kind: null, q: null, open: null })} />
      {type === 'payments' ? <GstPaymentsCard month={place.month} /> : <RecordsList key={type} type={type as GstRecordType} place={place} />}
    </div>
  );
}

const Head = ({ labels }: { labels: string[] }) => (
  <thead className="bg-canvas text-left text-[13px] text-muted">
    <tr>
      {labels.map((l) => (
        <th key={l} scope="col" className={`px-3 py-2 font-semibold ${['Value', 'GST', 'Quantity', 'Claimed'].includes(l) ? 'text-right' : ''}`}>
          {l}
        </th>
      ))}
    </tr>
  </thead>
);
const Cell = ({ children, right }: { children: ReactNode; right?: boolean }) => <td className={right ? 'px-3 py-2 text-right' : 'px-3 py-2'}>{children}</td>;
const RowLink = ({ children, onClick, label }: { children: ReactNode; onClick: () => void; label: string }) => (
  <button type="button" className="text-left font-semibold text-brand hover:underline" aria-label={label} onClick={onClick}>
    {children}
  </button>
);

function RecordsList({ type, place }: { type: GstRecordType; place: GstPlace }) {
  const { can } = useAuth();
  const { params, setParam, page, search, setSearch } = useListParams();
  const [downloading, setDownloading] = useState(false);
  const kind = params.get('kind') ?? '';
  const filters: GstRecordFilters = { ...place.scope, q: params.get('q') ?? undefined, ...(kind ? (type === 'purchases' ? { itcStatus: kind } : { kind }) : {}) };
  const list = useGstRecords(type, filters, page);
  const open = (id: string | null) => setParam({ open: id }, true);
  const opened = params.get('open');
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / RECORDS_PAGE_SIZE)) : 1;
  const filtered = Boolean(kind || filters.q);
  const download = async () => {
    setDownloading(true);
    try {
      await downloadFile(recordsCsvPath(type, filters), `gst-${type}-${place.month}.csv`);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Card aria-label={TYPES.find((t) => t.value === type)!.label} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={type === 'sales' ? 'Search bill number or fee…' : type === 'purchases' ? 'Search vendor or bill number…' : 'Search code…'} aria-label="Search records" className="h-10 w-full sm:w-72" />
        <Combobox aria-label={type === 'purchases' ? 'Claim' : 'Kind of GST'} className="h-10 w-48" value={kind} onChange={(v) => setParam({ kind: v })} options={type === 'purchases' ? options('All claims', CLAIM_LABELS) : options('All kinds', TAX_CATEGORY_LABELS)} searchPlaceholder="Search…" />
        {can('finance:report:export') && (
          <Button size="sm" variant="outline" className="sm:ml-auto" loading={downloading} loadingText="Preparing…" onClick={() => void download()}>
            <Download /> Download CSV
          </Button>
        )}
      </div>
      {list.isLoading && <Skeleton className="h-40" role="status" aria-label="Loading" />}
      {list.isError && !data && <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />}
      {data && data.total === 0 && <p className="rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted">{filtered ? 'Nothing matches your search.' : `${EMPTY[type]} in ${formatMonth(place.month)}.`}</p>}
      {data && data.total > 0 && (
        <>
          <p className="text-sm" data-testid="records-total">
            {plural(data.total, type === 'hsn' ? 'code' : 'line')} · Value <b>{formatMoney(data.totals.taxableValuePaise)}</b> · GST <b>{formatMoney(data.totals.taxPaise)}</b>
            {data.totals.taxPaise !== 0 && (
              <span className="text-muted">
                {' '}
                (CGST {formatMoney(data.totals.cgstPaise)}, SGST {formatMoney(data.totals.sgstPaise)}, IGST {formatMoney(data.totals.igstPaise)})
              </span>
            )}
          </p>
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[720px] text-sm" aria-label="Records">
              {type === 'sales' && <SalesRows rows={data.items as never} onOpen={open} />}
              {type === 'purchases' && <PurchaseRows rows={data.items as never} onOpen={open} />}
              {type === 'hsn' && <HsnRows rows={data.items as never} link={place.link} />}
            </table>
          </div>
          {pages > 1 && <Pager page={page} pages={pages} onPage={(n) => setParam({ page: n > 1 ? String(n) : null }, true)} />}
        </>
      )}
      {type === 'sales' && opened && <SaleBill documentId={opened} onClose={() => open(null)} />}
      {type === 'purchases' && <PurchaseRecord record={(data?.items as GstPurchaseRecordDTO[] | undefined)?.find((r) => r.lineId === opened)} place={place} onClose={() => open(null)} />}
    </Card>
  );
}

type Rows<T extends GstRecordType> = NonNullable<ReturnType<typeof useGstRecords<T>>['data']>['items'];

/** "GSTR-1 for November 2026, filed". A record is in a return from its approval on. */
const returnText = (returns: GstRecordReturn[]) => returns.map((r) => `${GST_RETURN_TYPE_LABELS[r.type]} for ${formatMonth(r.month)}${r.status === 'FILED' ? ', filed' : ''}`);

function SalesRows({ rows, onOpen }: { rows: Rows<'sales'>; onOpen: (id: string) => void }) {
  return (
    <>
      <Head labels={['Date', 'Bill', 'What', 'Kind', 'HSN / SAC', 'Value', 'GST', 'Return']} />
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.lineId}>
            <Cell>{formatDateOnly(r.date)}</Cell>
            <Cell>
              <RowLink label={`Open ${r.number}`} onClick={() => onOpen(r.sourceId)}>
                {r.number}
              </RowLink>
              {r.document !== 'Bill' && <span className="block text-[13px] text-muted">{r.document}</span>}
            </Cell>
            <Cell>{r.description}</Cell>
            <Cell>{r.kind === 'TAXABLE' ? `${rate(r.rateBps)} GST` : TAX_CATEGORY_LABELS[r.kind]}</Cell>
            <Cell>{r.hsnSac ?? '—'}</Cell>
            <Cell right>{formatMoney(r.taxableValuePaise)}</Cell>
            <Cell right>{formatMoney(r.taxPaise)}</Cell>
            <Cell>
              <span className="text-[13px] text-muted">{returnText(r.returns).map((t) => <span key={t} className="block">{t}</span>)}{r.returns.length === 0 && 'Not yet'}</span>
            </Cell>
          </tr>
        ))}
      </tbody>
    </>
  );
}

function PurchaseRows({ rows, onOpen }: { rows: Rows<'purchases'>; onOpen: (id: string) => void }) {
  return (
    <>
      <Head labels={['Date', 'Purchase', 'Vendor', 'Their bill number', 'Value', 'GST', 'Claim', 'Claimed']} />
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.lineId}>
            <Cell>{formatDateOnly(r.date)}</Cell>
            <Cell>
              <RowLink label={`Open ${r.number}`} onClick={() => onOpen(r.lineId)}>
                {recordNumber(r.number)}
              </RowLink>
              {r.description && <span className="block text-[13px] text-muted">{r.description}</span>}
            </Cell>
            <Cell>{r.vendorName ?? 'No vendor'}</Cell>
            <Cell>{r.billNumber ?? '—'}</Cell>
            <Cell right>{formatMoney(r.taxableValuePaise)}</Cell>
            <Cell right>{formatMoney(r.taxPaise)}</Cell>
            <Cell>
              <Badge tone={r.itcStatus === 'NEEDS_REVIEW' ? 'warning' : 'neutral'}>{CLAIM_LABELS[r.itcStatus]}</Badge>
            </Cell>
            <Cell right>{formatMoney(r.claimPaise)}</Cell>
          </tr>
        ))}
      </tbody>
    </>
  );
}

function HsnRows({ rows, link }: { rows: Rows<'hsn'>; link: GstPlace['link'] }) {
  return (
    <>
      <Head labels={['HSN / SAC', 'Kind', 'Unit', 'Quantity', 'Value', 'GST']} />
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={[r.hsnSac, r.unit, r.kind, r.rateBps].join('|')}>
            <Cell>
              {r.hsnSac ? (
                <Link className="font-semibold text-brand hover:underline" aria-label={`See the sales with code ${r.hsnSac}`} to={link({ tab: 'records', type: 'sales', q: r.hsnSac })}>
                  {r.hsnSac}
                </Link>
              ) : (
                'No code'
              )}
            </Cell>
            <Cell>{r.kind === 'TAXABLE' ? `${rate(r.rateBps)} GST` : TAX_CATEGORY_LABELS[r.kind]}</Cell>
            <Cell>{r.unit ?? '—'}</Cell>
            <Cell right>{r.quantity.toLocaleString('en-IN')}</Cell>
            <Cell right>{formatMoney(r.taxableValuePaise)}</Cell>
            <Cell right>{formatMoney(r.taxPaise)}</Cell>
          </tr>
        ))}
      </tbody>
    </>
  );
}

/** The bill behind a sale: its lines with Why?, its entry in the books, and the way to correct it. */
function SaleBill({ documentId, onClose }: { documentId: string; onClose: () => void }) {
  const { can } = useAuth();
  const [journalId, setJournalId] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState<string | null>(null);
  if (correcting) return <AdjustmentDrawer documentId={correcting} onClose={() => setCorrecting(null)} />;
  return (
    <>
      <BillDrawer documentId={documentId} onClose={onClose} onOpenJournal={setJournalId} onCorrect={can('finance:adjustment:create') ? setCorrecting : undefined} />
      <JournalModal journalId={journalId} onClose={() => setJournalId(null)} />
    </>
  );
}

/** One purchase: why it has this GST, what the government file says, and its entry in the books. */
function PurchaseRecord({ record: r, place, onClose }: { record: GstPurchaseRecordDTO | undefined; place: GstPlace; onClose: () => void }) {
  const [journalId, setJournalId] = useState<string | null>(null);
  if (!r) return null;
  return (
    <>
      <Drawer open onOpenChange={(o) => !o && onClose()}>
        <DrawerContent title={recordNumber(r.number)} description={[r.vendorName, r.description, formatDateOnly(r.date)].filter(Boolean).join(' · ')}>
          <DrawerBody className="space-y-4">
            <WhyPurchase lines={[{ ...r, vendorBillNumber: r.billNumber }]} />
            <p className="text-sm">
              Government file: <b>{MATCH_RESULT_LABELS[r.result]}</b>
              {r.claimPaise > 0 && (r.creditMonth ? `. The credit is used in ${formatMonth(r.creditMonth)}.` : '. The credit is not used yet.')}
            </p>
            {r.returns.length > 0 && <p className="text-sm">In {returnText(r.returns).join('; ')}.</p>}
            {!r.journalId && <Alert tone="info">It is not in the books yet. It waits for approval, or for the decision about claiming its GST.</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline">
                <Link to={place.link({ tab: 'purchases', month: r.billMonth, open: r.billKey })}>Compare With The Government File</Link>
              </Button>
              {r.journalId && (
                <Button variant="ghost" onClick={() => setJournalId(r.journalId)}>
                  See The Entry In The Books
                </Button>
              )}
            </div>
          </DrawerBody>
        </DrawerContent>
      </Drawer>
      <JournalModal journalId={journalId} onClose={() => setJournalId(null)} />
    </>
  );
}
