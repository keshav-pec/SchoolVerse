import { useState } from 'react';
import { Link } from 'react-router';
import { Search } from 'lucide-react';
import { toast } from 'sonner';
import { plural, type OptionalFeeRowDTO, type OptionalFeesResultDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { ComboboxField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { SaveButton } from '@/components/sv/save-button';
import { formatMoney } from '@/lib/money';
import { useStudentContext } from '../../students/context';
import { financeApi, useFinanceMutation, useOptionalFees } from '../api';
import { ErrorBanner } from '../error-banner';
import { FREQUENCY_LABELS, OPTIONAL_FEES_INTRO } from '../help-copy';

const SHOW = 50;
/** The server takes at most this many students in one request. */
const BATCH = 500;

interface Choice {
  chosen: boolean;
  tierKey: string | null;
}

/** Optional Fees (FEE-04): tick the students who pay a fee such as Transport, a whole class at a time, and save once. */
export function OptionalFeesTab() {
  const ctx = useStudentContext();
  const [feeId, setFeeId] = useState<string | undefined>(undefined);
  const q = useOptionalFees({ sessionId: ctx.sessionId, locationId: ctx.locationId, feeHeadId: feeId });
  const [classId, setClassId] = useState('');
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(SHOW);
  /** Only what differs from the saved list, by student. */
  const [changes, setChanges] = useState<Record<string, Choice>>({});
  const [tierName, setTierName] = useState('');
  const [nextFee, setNextFee] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<OptionalFeesResultDTO['skipped']>([]);
  const [error, setError] = useState<unknown>(null);

  const save = useFinanceMutation(
    async (vars: { feeHeadId: string; changes: { studentId: string; chosen: boolean; tierKey?: string }[] }): Promise<OptionalFeesResultDTO> => {
      const total: OptionalFeesResultDTO = { done: 0, skipped: [] };
      for (let i = 0; i < vars.changes.length; i += BATCH) {
        const part = await financeApi.updateOptionalFees({ sessionId: ctx.sessionId!, locationId: ctx.locationId!, feeHeadId: vars.feeHeadId, changes: vars.changes.slice(i, i + BATCH) });
        total.done += part.done;
        total.skipped.push(...part.skipped);
      }
      return total;
    },
    { quiet: true },
  );

  const data = q.data;
  const intro = <TabIntro title="How this works" need="optional">{OPTIONAL_FEES_INTRO}</TabIntro>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!data)
    return (
      <div className="space-y-4">
        {intro}
        {(ctx.loading || q.isLoading) && <Skeleton className="h-64" role="status" aria-label="Loading" />}
      </div>
    );
  if (!data.feeHeadId)
    return (
      <div className="space-y-4">
        {intro}
        <Card>
          <EmptyState
            title="No optional fees yet"
            description="Open a fee plan, add a fee line such as Transport and tick Optional. Publish the plan and put students on it. The students then show here."
            action={
              <Button asChild>
                <Link to="/finance/fees?tab=plans">Go To Fee Plans</Link>
              </Button>
            }
          />
        </Card>
      </div>
    );

  const feeHeadId = data.feeHeadId;
  const fee = data.fees.find((x) => x.feeHeadId === feeHeadId)!;
  const planOf = new Map(data.plans.map((p) => [p.itemId, p]));
  const tiersOf = (r: OptionalFeeRowDTO) => planOf.get(r.itemId)?.tiers ?? [];
  const tierNames = [...new Set(data.plans.flatMap((p) => p.tiers.map((t) => t.name)))];
  const now = (r: OptionalFeeRowDTO): Choice => changes[r.studentId] ?? { chosen: r.chosen, tierKey: r.tierKey };

  const classes = [...new Map(data.rows.map((r) => [r.classOfferingId, r.className]))].map(([value, label]) => ({ value, label }));
  const find = text.trim().toLowerCase();
  const rows = data.rows.filter((r) => (!classId || r.classOfferingId === classId) && (!find || r.studentName.toLowerCase().includes(find) || (r.admissionNumber ?? '').toLowerCase().includes(find)));

  const put = (list: OptionalFeeRowDTO[], next: (r: OptionalFeeRowDTO) => Choice) =>
    setChanges((all) => {
      const out = { ...all };
      for (const r of list) {
        const c = next(r);
        // Back to what is saved: not a change any more.
        if (c.chosen === r.chosen && (!c.chosen || c.tierKey === r.tierKey)) delete out[r.studentId];
        else out[r.studentId] = c;
      }
      return out;
    });
  /** A newly ticked student gets the tier picked above the list; one who already has a tier keeps it. */
  const tick = (r: OptionalFeeRowDTO): Choice => ({ chosen: true, tierKey: now(r).tierKey ?? tiersOf(r).find((t) => t.name === tierName)?.key ?? null });

  const changed = data.rows.filter((r) => changes[r.studentId]);
  const noTier = changed.filter((r) => now(r).chosen && tiersOf(r).length > 0 && !now(r).tierKey).length;
  const chosenHere = rows.filter((r) => now(r).chosen).length;

  const submit = async () => {
    setError(null);
    setSkipped([]);
    try {
      const res = await save.mutateAsync({ feeHeadId, changes: changed.map((r) => ({ studentId: r.studentId, chosen: now(r).chosen, ...(now(r).chosen && now(r).tierKey ? { tierKey: now(r).tierKey! } : {}) })) });
      setChanges({});
      setSkipped(res.skipped);
      if (res.done > 0) toast.success(`Saved for ${plural(res.done, 'student')}. It counts from the next bill.`);
    } catch (e) {
      setError(e);
    }
  };
  const openFee = (id: string) => {
    setFeeId(id);
    setChanges({});
    setTierName('');
    setSkipped([]);
    setError(null);
  };

  return (
    <div className="space-y-4">
      {intro}
      <Card>
        <div className="grid gap-3 sm:grid-cols-2">
          <ComboboxField label="Fee" required value={feeHeadId} onChange={(id) => id !== feeHeadId && (changed.length > 0 ? setNextFee(id) : openFee(id))} searchPlaceholder="Search fees…" options={data.fees.map((x) => ({ value: x.feeHeadId, label: x.name, hint: `${x.chosen} of ${plural(x.eligible, 'student')}` }))} />
          {tierNames.length > 0 && <ComboboxField label="Tier for students you tick" value={tierName} onChange={setTierName} placeholder="Choose a tier…" searchPlaceholder="Search tiers…" hint="You can still change it for one student below." options={tierNames.map((n) => ({ value: n, label: n }))} />}
        </div>
        <ul className="mt-2 text-[13px] text-muted" aria-label="Price of this fee">
          {data.plans.map((p) => (
            <li key={p.itemId}>
              {p.planName}: {p.tiers.length > 0 ? p.tiers.map((t) => `${t.name} ${formatMoney(t.amountPaise)}`).join(' · ') : formatMoney(p.amountPaise)} ({FREQUENCY_LABELS[p.frequency]?.toLowerCase()})
            </li>
          ))}
        </ul>
      </Card>

      <Card>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[14rem] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <Input aria-label="Search students" className="pl-9" placeholder="Search by name or admission number…" value={text} onChange={(e) => { setText(e.target.value); setLimit(SHOW); }} />
          </div>
          <Combobox aria-label="Class" className="h-11 w-48" value={classId} onChange={(v) => { setClassId(v); setLimit(SHOW); }} searchPlaceholder="Search classes…" options={[{ value: '', label: 'All classes' }, ...classes]} />
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm" aria-live="polite">
            <b>{chosenHere}</b> of {plural(rows.length, 'student')} {chosenHere === 1 ? 'pays' : 'pay'} {fee.name}
          </p>
          <Button size="sm" variant="outline" disabled={rows.length === 0} onClick={() => put(rows, tick)}>
            Select All {rows.length > 0 && `(${rows.length})`}
          </Button>
          <Button size="sm" variant="ghost" disabled={rows.length === 0} onClick={() => put(rows, () => ({ chosen: false, tierKey: null }))}>
            Clear
          </Button>
        </div>
        {rows.length === 0 ? (
          <p className="py-4 text-sm text-muted">No student matches. Change the search or the class.</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line" aria-label="Students who can pay this fee">
            {rows.slice(0, limit).map((r) => {
              const c = now(r);
              const tiers = tiersOf(r);
              return (
                <li key={r.studentId} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm">
                  <label className="flex min-w-0 flex-1 items-center gap-3">
                    <input type="checkbox" className="size-5 shrink-0 accent-[var(--color-brand)]" checked={c.chosen} onChange={(e) => put([r], e.target.checked ? tick : () => ({ chosen: false, tierKey: null }))} />
                    <span>
                      <b>{r.studentName}</b> <span className="text-muted">{[r.className, r.admissionNumber].filter(Boolean).join(' · ')}</span>
                    </span>
                  </label>
                  {c.chosen && tiers.length > 0 && (
                    <Combobox aria-label={`Tier for ${r.studentName}`} className="h-9 w-52" invalid={!c.tierKey} value={c.tierKey ?? ''} onChange={(tierKey) => put([r], () => ({ chosen: true, tierKey }))} placeholder="Choose a tier…" searchPlaceholder="Search tiers…" options={tiers.map((t) => ({ value: t.key, label: t.name, hint: formatMoney(t.amountPaise) }))} />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {rows.length > limit && (
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => setLimit(limit + SHOW)}>
            Show More ({rows.length - limit} left)
          </Button>
        )}
        {data.notListed > 0 && (
          <p className="mt-3 text-[13px] text-muted">
            {plural(data.notListed, 'student')} {data.notListed === 1 ? 'is' : 'are'} not listed: their fee plan does not have {fee.name}, or they have no plan yet.{' '}
            <Link to="/finance/fees?tab=plans" className="font-semibold text-brand underline-offset-4 hover:underline">
              Go To Fee Plans
            </Link>
          </p>
        )}
      </Card>

      {skipped.length > 0 && (
        <Alert tone="warning" title={`${plural(skipped.length, 'student')} could not be saved`}>
          {skipped.slice(0, 10).map((s) => (
            <span key={s.studentId} className="block">
              {s.studentName}: {s.message}
            </span>
          ))}
          {skipped.length > 10 && <span className="block">And {skipped.length - 10} more.</span>}
        </Alert>
      )}
      <ErrorBanner error={error} />
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-3 rounded-xl border border-line bg-white px-4 py-3 shadow-card">
        <span className="mr-auto text-sm text-muted">{changed.length > 0 ? `${plural(changed.length, 'change')} not saved yet` : 'No changes yet'}</span>
        {changed.length > 0 && (
          <Button variant="outline" onClick={() => setChanges({})}>
            Undo Changes
          </Button>
        )}
        <SaveButton problem={changed.length === 0 ? 'Tick or untick a student first.' : noTier > 0 && `Pick a tier for ${plural(noTier, 'ticked student')}.`} loading={save.isPending} loadingText="Saving…" onClick={() => void submit()}>
          Save Changes
        </SaveButton>
      </div>
      <ConfirmDialog
        open={nextFee !== null}
        onOpenChange={(o) => !o && setNextFee(null)}
        title="Leave without saving?"
        description={`Your ${plural(changed.length, 'change')} to ${fee.name} will be lost.`}
        confirmLabel="Don’t Save"
        loadingLabel="Opening…"
        onConfirm={() => {
          openFee(nextFee!);
          setNextFee(null);
        }}
      />
    </div>
  );
}
