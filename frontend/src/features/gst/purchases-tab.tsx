import { useState } from 'react';
import { MATCH_RESULTS, plural, type GstProfileDTO, type GstPurchaseDTO, type GstPurchaseListDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { FilterPills } from '@/components/sv/chips';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { Pager } from '@/components/sv/pager';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { formatDateOnly, formatMonth } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { VendorBillDialog } from '../finance/expenses/vendor-bill-dialog';
import { useStudentContext } from '../students/context';
import { useGstPurchases } from './api';
import { ClaimDecision } from './claim-decision';
import { GovernmentFileCard } from './government-file';
import { PURCHASES_INTRO, TIP_RESULTS } from './help-copy';
import { GstPlaceBar, numberCovers, type GstPlace } from './place';
import { nextFor, PurchasePanel, resultLabel, resultTone, undecidedLines } from './purchase-panel';

const PAGE_SIZE = 25;
const CHECK = 'check';

const matches = (b: GstPurchaseDTO, q: string) => [b.vendorName, b.vendorGstin, b.ours?.number, b.government?.number, ...(b.ours?.lines.map((l) => l.sourceNumber) ?? [])].some((t) => t?.toLowerCase().includes(q));

/**
 * Purchases: the month's government file, then our purchases compared with it. It opens on what a person must check; the rest is behind the
 * filter buttons. The filter, the search and the open bill are in the address.
 */
export function PurchasesTab({ profile, place }: { profile: GstProfileDTO; place: GstPlace }) {
  const list = useGstPurchases(place.scope);
  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{PURCHASES_INTRO}</TabIntro>
      <GstPlaceBar place={place} />
      {list.isLoading && <Skeleton className="h-64" role="status" aria-label="Loading" />}
      {list.isError && !list.data && <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />}
      {/* The key: ticks and a chosen file belong to one number and month. */}
      {list.data && <MonthPurchases key={`${place.scope.registrationId}:${place.month}`} profile={profile} place={place} list={list.data} />}
    </div>
  );
}

function MonthPurchases({ profile, place, list }: { profile: GstProfileDTO; place: GstPlace; list: GstPurchaseListDTO }) {
  const { can } = useAuth();
  const { locationId } = useStudentContext();
  const { params, setParam, page, search, setSearch } = useListParams();
  const [picked, setPicked] = useState<string[]>([]);
  const [adding, setAdding] = useState<GstPurchaseDTO | null>(null);
  const review = can('finance:tax:review');
  const record = can('finance:expense:record');
  const { counts } = list;
  const hasFile = list.file !== null;
  const month = formatMonth(place.month);

  const asked = params.get('show');
  const show = asked === 'all' || MATCH_RESULTS.some((r) => r === asked) ? asked! : CHECK;
  const q = search.trim().toLowerCase();
  const found = list.items.filter((b) => (show === 'all' || (show === CHECK ? b.needsCheck : b.result === show)) && (!q || matches(b, q)));
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const at = Math.min(page, pages);
  const rows = found.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE);

  const openKey = params.get('open');
  const opened = openKey ? list.items.find((b) => b.key === openKey) : undefined;
  const open = (key: string | null) => setParam({ open: key }, true);

  const canTick = (b: GstPurchaseDTO) => review && undecidedLines(b).length > 0;
  const tickable = rows.filter(canTick);
  // A bill decided from its panel leaves the ticks too.
  const ticked = list.items.filter((b) => picked.includes(b.key) && canTick(b));
  const act = (b: GstPurchaseDTO) => (nextFor(b) === 'Add The Bill' && record ? setAdding(b) : open(b.key));

  const pills = [
    { value: CHECK, label: `To check (${counts.toCheck})` },
    { value: 'all', label: `All (${counts.all})` },
    ...MATCH_RESULTS.filter((r) => counts[r] > 0 || show === r).map((r) => ({ value: r, label: `${resultLabel({ result: r } as GstPurchaseDTO, hasFile)} (${counts[r]})` })),
  ];
  const empty = q ? 'No purchase matches your search.' : show === CHECK ? (hasFile ? `Nothing to check for ${month}.` : 'Nothing to check until the government file is uploaded.') : counts.all === 0 ? `No purchases with GST in ${month} yet. Add them in Expenses.` : 'No purchases here.';

  return (
    <>
      <GovernmentFileCard place={place} file={list.file} />
      {openKey && !opened && (
        <Alert tone="info">
          This bill is not on the {month} list any more. It may be fixed already, or it moved to another month.{' '}
          <button type="button" className="font-semibold text-brand hover:underline" onClick={() => open(null)}>
            OK
          </button>
        </Alert>
      )}
      <Card aria-label="Purchases" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <HelpHeading title={`Purchases of ${month}`} help={TIP_RESULTS} />
          <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search vendor or bill number…" aria-label="Search purchases" className="h-10 w-full sm:w-72" />
        </div>
        <FilterPills label="Show" options={pills} value={show} onChange={(v) => setParam({ show: v === CHECK ? null : v })} />
        <p className="text-[13px] text-muted sm:hidden">Checking purchases is easier on a computer. On a phone, slide the list sideways.</p>
        {rows.length === 0 ? (
          <p className="rounded-xl bg-canvas px-4 py-6 text-center text-sm text-muted" data-testid="purchases-empty">
            {empty}
          </p>
        ) : (
          <div className="relative overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[820px] text-sm" aria-label="Purchases">
              <thead className="bg-canvas text-left text-[13px] text-muted">
                <tr>
                  {tickable.length > 0 && (
                    <th className="w-10 px-3 py-2">
                      <input type="checkbox" aria-label="Choose every purchase to decide" className="size-5 accent-[var(--color-brand)]" checked={tickable.every((b) => picked.includes(b.key))} onChange={(e) => setPicked(e.target.checked ? [...new Set([...picked, ...tickable.map((b) => b.key)])] : picked.filter((k) => !tickable.some((b) => b.key === k)))} />
                    </th>
                  )}
                  <th scope="col" className="px-3 py-2 font-semibold">Vendor</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Bill number</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Our GST</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Government’s GST</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Difference</th>
                  <th scope="col" className="px-3 py-2 font-semibold">Result</th>
                  <th className="px-3 py-2">
                    <span className="sr-only">Next</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((b) => {
                  const number = b.ours?.number ?? b.government?.number ?? 'No number';
                  const name = b.vendorName ?? b.vendorGstin ?? 'No vendor';
                  const step = nextFor(b);
                  const next = review || (step === 'Add The Bill' && record) ? step : 'Open'; // no "Decide" for someone who can't
                  return (
                    <tr key={b.key}>
                      {tickable.length > 0 && (
                        <td className="px-3 py-2">
                          {canTick(b) && <input type="checkbox" aria-label={`Choose bill ${number}`} className="size-5 accent-[var(--color-brand)]" checked={picked.includes(b.key)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, b.key] : p.filter((k) => k !== b.key)))} />}
                        </td>
                      )}
                      <td className="px-3 py-2">
                        <button type="button" className="text-left font-semibold hover:text-brand hover:underline" aria-label={`Open bill ${number} from ${name}`} onClick={() => open(b.key)}>
                          {name}
                        </button>
                        <span className="block text-[13px] text-muted">{formatDateOnly((b.ours ?? b.government)!.date)}</span>
                      </td>
                      <td className="px-3 py-2">{number}</td>
                      <td className="px-3 py-2 text-right">{b.ours ? formatMoney(b.ours.taxPaise) : '—'}</td>
                      <td className="px-3 py-2 text-right">{b.government ? formatMoney(b.government.taxPaise) : '—'}</td>
                      <td className="px-3 py-2 text-right">{b.ours && b.government && b.differencePaise !== 0 ? formatMoney(b.differencePaise) : '—'}</td>
                      <td className="px-3 py-2">
                        <Badge tone={resultTone(b)}>{resultLabel(b, hasFile)}</Badge>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button size="sm" variant={next === 'Open' ? 'ghost' : 'outline'} aria-label={`${next}: bill ${number}`} onClick={() => act(b)}>
                          {next}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
            <span>{plural(found.length, 'purchase')}</span>
            <Pager page={at} pages={pages} onPage={(n) => setParam({ page: n > 1 ? String(n) : null }, true)} />
          </div>
        )}
        {!review && list.items.some((b) => undecidedLines(b).length > 0) && <p className="text-sm text-muted">The accountant decides whether to claim the GST on a purchase.</p>}
        {ticked.length > 0 && (
          <section aria-label="Decide the ticked purchases" className="rounded-xl border border-brand/40 p-3">
            <ClaimDecision key={ticked.length === 1 ? ticked[0]!.key : 'many'} lines={ticked.flatMap(undecidedLines)} purchases={ticked.length} share={list.share} onDone={() => setPicked([])} />
          </section>
        )}
      </Card>
      {opened && !adding && <PurchasePanel key={opened.key} bill={opened} share={list.share} hasFile={hasFile} onClose={() => open(null)} onAdd={setAdding} />}
      {adding && (
        <VendorBillDialog
          missing={{
            vendorGstin: adding.vendorGstin!, vendorName: adding.vendorName, number: adding.government!.number ?? '', date: adding.government!.date, taxableValuePaise: adding.government!.taxableValuePaise, taxPaise: adding.government!.taxPaise,
            problem: locationId && numberCovers(profile.registrations, place.number, locationId) ? null : `The vendor used GST number ${place.number.gstin}. Close this, and choose a campus with that number in the bar at the top.`,
          }}
          onClose={() => setAdding(null)}
        />
      )}
    </>
  );
}
