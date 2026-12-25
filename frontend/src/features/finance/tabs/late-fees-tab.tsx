import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Pencil, Plus, Power, SearchCheck, Timer } from 'lucide-react';
import { plural } from '@shared';
import type { LateFeeKind, LateFeePeriod, LateFeePolicyDTO, LateFeePreviewDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter } from '@/components/ui/drawer';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Can } from '@/components/sv/can';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { ImpactPreview } from '@/components/finance/impact-preview';
import { Money, MoneyField } from '@/components/finance/money';
import { formatMoney } from '@/lib/money';
import { todayLocal } from '@/lib/format';
import { SaveButton } from '@/components/sv/save-button';
import { ChipPicker } from '@/components/sv/chips';
import { useClassMaster, useClassOfferings } from '../../academic/api';
import { useStudentContext } from '../../students/context';
import { financeApi, useFeeHeads, useFinanceMutation, useLateFeePolicies } from '../api';
import { ChoiceCards } from '../collect/shared';
import { ErrorBanner } from '../error-banner';
import { LATE_FEES_INTRO, LATE_FEE_PERIOD_LABELS } from '../help-copy';

type Rule = Pick<LateFeePolicyDTO, 'kind' | 'period' | 'value' | 'graceDays' | 'capPaise'>;

const pct = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
const days = (n: number) => plural(n, 'day');

/** "₹100 once, starting 5 days after the due date, at most ₹500." The whole rule in one sentence. */
export function ruleSentence(r: Rule): string {
  const amount = r.kind === 'FIXED' ? formatMoney(r.value) : `${pct(r.value)} of what is unpaid`;
  const how = r.period === 'ONCE' ? 'once' : r.period === 'PER_DAY' ? 'for every day it stays unpaid' : 'for every month it stays unpaid';
  const start = r.graceDays > 0 ? `starting ${days(r.graceDays)} after the due date` : 'starting the day after the due date';
  const cap = r.period !== 'ONCE' && r.capPaise !== null ? `, at most ${formatMoney(r.capPaise)}` : '';
  return `${amount} ${how}, ${start}${cap}.`;
}

/** What a ₹5,000 bill paid 20 days late would get. The same sum the server does, so the example never disagrees with a real charge. */
function example(r: Rule): string {
  const bill = 500_000;
  const late = 20 - r.graceDays;
  if (late <= 0 || r.value <= 0) return `Example: a ${formatMoney(bill)} bill paid 20 days after the due date gets no late fee yet.`;
  const units = r.period === 'ONCE' ? 1 : r.period === 'PER_DAY' ? late : Math.ceil(late / 30);
  const each = r.kind === 'FIXED' ? r.value : Math.round((bill * r.value) / 10_000);
  const total = r.period !== 'ONCE' && r.capPaise !== null ? Math.min(r.capPaise, each * units) : each * units;
  return `Example: a ${formatMoney(bill)} bill paid 20 days after the due date gets ${formatMoney(total)}.`;
}

/** "Whole school", or "Mohali Campus · Class 8, Class 9". */
function useScopeText() {
  const ctx = useStudentContext();
  const classes = useClassMaster();
  return (r: Pick<LateFeePolicyDTO, 'locationIds' | 'classIds'>) => {
    if (r.locationIds.length === 0 && r.classIds.length === 0) return 'Whole school';
    const where = r.locationIds.length === 0 ? 'All campuses' : r.locationIds.map((id) => ctx.locations.find((l) => l.locationId === id)?.displayName ?? 'A campus').join(', ');
    const which = r.classIds.length === 0 ? 'all classes' : r.classIds.map((id) => classes.data?.find((c) => c.classId === id)?.canonicalName ?? 'A class').join(', ');
    return `${where} · ${which}`;
  };
}

/** Late Fees (FEE-07): the rules, and "Charge late fees" with a preview first. Nothing is charged by itself. */
export function LateFeesTab() {
  const rules = useLateFeePolicies();
  const [editing, setEditing] = useState<LateFeePolicyDTO | 'new' | 'common' | null>(null);
  const scope = useScopeText();
  const toggle = useFinanceMutation((r: LateFeePolicyDTO) => financeApi.updateLateFeePolicy(r.policyId, { status: r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' }), {
    success: (r) => (r.status === 'ACTIVE' ? `“${r.name}” is on.` : `“${r.name}” is off. It charges nothing until it is turned on again.`),
  });
  const list = [...(rules.data ?? [])].sort((a, b) => (a.status === b.status ? 0 : a.status === 'ACTIVE' ? -1 : 1));
  const anyOn = list.some((r) => r.status === 'ACTIVE');

  return (
    <div className="space-y-4">
      <TabIntro title="How this works" need="optional">
        {LATE_FEES_INTRO}
      </TabIntro>

      <Card aria-label="Late fee rules">
        <CardHeader>
          <HelpHeading
            title="Late fee rules"
            help={
              <p>
                A rule can cover the whole school, one campus, or some classes. When two rules cover the same bill, the more exact one is used: a rule for
                a class beats a rule for a campus, which beats a rule for the whole school.
              </p>
            }
            helpLabel="About late fee rules"
          />
          {list.length > 0 && (
            <Can permission="finance:fee_plan:manage">
              <Button variant="outline" onClick={() => setEditing('new')}>
                <Plus /> Add Rule
              </Button>
            </Can>
          )}
        </CardHeader>
        {rules.isLoading && <Skeleton className="h-20" role="status" aria-label="Loading" />}
        {rules.isError && <ErrorState error={rules.error} onRetry={() => void rules.refetch()} retrying={rules.isFetching} />}
        {rules.data?.length === 0 && (
          <EmptyState
            illustration={<Timer className="size-12 text-brand" aria-hidden="true" />}
            title="No late fee rule yet"
            description="Most schools charge a small fixed amount once, a few days after the due date. Start with that, or make your own."
            action={
              <Can permission="finance:fee_plan:manage" fallback={<p className="text-sm text-muted">Ask your fee manager to add a rule.</p>}>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button onClick={() => setEditing('common')}>
                    <Plus /> Use ₹100 After 5 Days
                  </Button>
                  <Button variant="outline" onClick={() => setEditing('new')}>
                    Make My Own Rule
                  </Button>
                </div>
              </Can>
            }
          />
        )}
        <ul className="divide-y divide-line" aria-label="Rules">
          {list.map((r) => (
            <li key={r.policyId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  {r.name} <span className="font-normal text-muted">· {scope(r)}</span>
                </p>
                <p className="text-sm text-muted">{ruleSentence(r)}</p>
              </div>
              <Badge tone={r.status === 'ACTIVE' ? 'success' : 'neutral'}>{r.status === 'ACTIVE' ? 'On' : 'Off'}</Badge>
              <Can permission="finance:fee_plan:manage">
                <Button size="sm" variant="outline" onClick={() => setEditing(r)} aria-label={`Edit ${r.name}`}>
                  <Pencil /> Edit
                </Button>
                <Button size="sm" variant="ghost" loading={toggle.isPending && toggle.variables?.policyId === r.policyId} loadingText="Saving…" onClick={() => toggle.mutate(r)} aria-label={`${r.status === 'ACTIVE' ? 'Turn off' : 'Turn on'} ${r.name}`}>
                  <Power /> {r.status === 'ACTIVE' ? 'Turn Off' : 'Turn On'}
                </Button>
              </Can>
            </li>
          ))}
        </ul>
      </Card>

      <ChargeCard anyOn={anyOn} hasRules={list.length > 0} />
      <RuleDrawer target={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

/** "38 bills get a late fee, ₹4,200", with each sum in words. Charging makes one late-fee bill per overdue bill, never two. */
function ChargeCard({ anyOn, hasRules }: { anyOn: boolean; hasRules: boolean }) {
  const ctx = useStudentContext();
  const [asOf, setAsOf] = useState(todayLocal());
  const [preview, setPreview] = useState<LateFeePreviewDTO | null>(null);
  const [done, setDone] = useState<{ created: number; skipped: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState(false);
  const body = { asOf, ...(ctx.locationId ? { locationId: ctx.locationId } : {}) };
  const look = useFinanceMutation(() => financeApi.previewLateFees(body), { quiet: true });
  const charge = useFinanceMutation(() => financeApi.commitLateFees(body), { quiet: true });
  const fresh = (preview?.items ?? []).filter((i) => !i.alreadyCharged);
  const total = fresh.reduce((s, i) => s + i.feePaise, 0);

  return (
    <Card aria-label="Charge late fees">
      <CardHeader>
        <HelpHeading
          title="Charge late fees"
          help={<p>Late fees are never added by themselves. Check first to see who gets one and how much. Nothing changes until you press Charge. Pressing it twice never charges anyone twice.</p>}
          helpLabel="About charging late fees"
        />
      </CardHeader>
      {!anyOn ? (
        <p className="text-sm text-muted">{hasRules ? 'Turn on a rule above first.' : 'Add a rule above first.'}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <TextField label="Count up to" required type="date" containerClassName="w-48" value={asOf} onChange={(e) => { setAsOf(e.target.value); setPreview(null); setDone(null); }} />
            <Can permission="finance:billing:create">
              <SaveButton
                needs={[!asOf && 'Count up to']}
                variant="secondary"
                loading={look.isPending}
                loadingText="Checking…"
                onClick={async () => {
                  setError(null);
                  setDone(null);
                  try {
                    setPreview(await look.mutateAsync(undefined));
                  } catch (e) {
                    setError(e);
                  }
                }}
              >
                <SearchCheck /> Check Who Gets One
              </SaveButton>
            </Can>
          </div>
          <p className="mt-1 text-[13px] text-muted">{ctx.location?.displayName ?? 'This campus'}. Only bills that are still unpaid after their due date.</p>
          <ErrorBanner error={error} className="mt-3" />
          {preview && (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-canvas px-4 py-3">
                <p className="text-[15px]" aria-live="polite">
                  {fresh.length === 0 ? (
                    'No bill gets a new late fee.'
                  ) : (
                    <>
                      <b>{fresh.length}</b> bill{fresh.length === 1 ? '' : 's'} get a late fee, <b>{formatMoney(total)}</b> in all.
                    </>
                  )}
                  {preview.items.length > fresh.length && <span className="text-muted"> {preview.items.length - fresh.length} already have one.</span>}
                </p>
                <Can permission="finance:billing:approve" fallback={<p className="text-[13px] text-muted">Only an approver can charge late fees.</p>}>
                  {fresh.length > 0 && <Button onClick={() => setConfirming(true)}>{`Charge ${fresh.length} Late Fee${fresh.length === 1 ? '' : 's'}`}</Button>}
                </Can>
              </div>
              {preview.items.length > 0 && (
                <ul className="divide-y divide-line rounded-xl border border-line text-sm" aria-label="Bills that get a late fee">
                  {preview.items.slice(0, 30).map((i) => (
                    <li key={i.billId} className="px-3 py-2">
                      <p className="flex items-center justify-between gap-2">
                        <span className="font-semibold">
                          <Link to={`/finance/fees/students/${i.studentId}`} className="text-brand hover:underline">
                            {i.studentName}
                          </Link>{' '}
                          <span className="font-normal text-muted">
                            · {i.billNumber} · {i.daysLate} days late · {i.ruleName}
                          </span>
                        </span>
                        <Money paise={i.feePaise} strong />
                      </p>
                      <p className="text-[13px] text-muted">{i.alreadyCharged ? 'Already charged.' : i.formula}</p>
                    </li>
                  ))}
                </ul>
              )}
              {preview.items.length > 30 && <p className="text-[13px] text-muted">Showing 30 of {preview.items.length}.</p>}
            </div>
          )}
          {done && (
            <Alert tone="success" className="mt-3" title={`${done.created} late fee${done.created === 1 ? '' : 's'} charged`}>
              {done.skipped > 0 ? `${done.skipped} were left out because they were already charged or their month is closed.` : 'Each overdue bill gets each late fee only once.'}
            </Alert>
          )}
        </>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Charge ${fresh.length} late fee${fresh.length === 1 ? '' : 's'}?`}
        description="Each one is a small bill of its own, linked to the overdue bill. To take one back later, open the bill and use a late-fee reversal."
        confirmLabel="Charge Late Fees"
        loadingLabel="Charging…"
        onConfirm={async () => {
          setError(null);
          setDone(await charge.mutateAsync(undefined));
          setPreview(null);
        }}
      >
        <ImpactPreview lines={[{ label: 'Bills that get a late fee', value: String(fresh.length) }, { label: 'Total charged', value: formatMoney(total) }]} />
      </ConfirmDialog>
    </Card>
  );
}

const COMMON: Rule & { name: string } = { name: 'Late fee after 5 days', kind: 'FIXED', period: 'ONCE', value: 10_000, graceDays: 5, capPaise: null };
const BLANK: Rule & { name: string } = { name: '', kind: 'FIXED', period: 'ONCE', value: 0, graceDays: 0, capPaise: null };

/** Add or change one rule. Late fees already charged keep their own sum; only the next charge uses the change. */
function RuleDrawer({ target, onClose }: { target: LateFeePolicyDTO | 'new' | 'common' | null; onClose: () => void }) {
  const open = target !== null;
  const key = target === null ? 'closed' : typeof target === 'string' ? target : target.policyId;
  return (
    <Drawer open={open} onOpenChange={(o) => !o && onClose()}>
      <DrawerContent title={target && typeof target !== 'string' ? 'Change late fee rule' : 'New late fee rule'} description="Say how much, how often, and for which bills.">
        {open && <RuleForm key={key} target={target} onClose={onClose} />}
      </DrawerContent>
    </Drawer>
  );
}

function RuleForm({ target, onClose }: { target: LateFeePolicyDTO | 'new' | 'common'; onClose: () => void }) {
  const ctx = useStudentContext();
  const heads = useFeeHeads();
  const start = typeof target === 'string' ? { ...(target === 'common' ? COMMON : BLANK), feeHeadId: '', locationIds: [] as string[], classIds: [] as string[] } : target;
  const [name, setName] = useState(start.name);
  const [kind, setKind] = useState<LateFeeKind>(start.kind);
  const [fixed, setFixed] = useState<number | null>(start.kind === 'FIXED' && start.value > 0 ? start.value : null);
  const [percent, setPercent] = useState(start.kind === 'PERCENT' ? String(start.value / 100) : '');
  const [period, setPeriod] = useState<LateFeePeriod>(start.period);
  const [grace, setGrace] = useState(String(start.graceDays));
  const [cap, setCap] = useState<number | null>(start.capPaise);
  const [campusIds, setCampusIds] = useState<string[]>(start.locationIds);
  const [classIds, setClassIds] = useState<string[]>(start.classIds);
  const [headId, setHeadId] = useState(start.feeHeadId);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const offerings = useClassOfferings(ctx.sessionId, campusIds[0] ?? ctx.locationId);
  const master = useClassMaster();
  const offered = (offerings.data ?? []).map((o) => ({ value: o.classId, label: o.displayName }));
  // A class the rule already covers stays visible even when this campus does not offer it, so nothing is ticked out of sight.
  const classOptions = [...offered, ...start.classIds.filter((id) => !offered.some((o) => o.value === id)).map((id) => ({ value: id, label: master.data?.find((c) => c.classId === id)?.canonicalName ?? 'A class' }))];

  const choices = useMemo(() => (heads.data ?? []).filter((h) => h.status === 'ACTIVE' && !h.isRefundableDeposit), [heads.data]);
  const fallbackHead = choices.find((h) => h.category === 'LATE_FEE')?.feeHeadId ?? '';
  const feeHeadId = headId || fallbackHead;
  const showHead = more || !fallbackHead;

  const value = kind === 'FIXED' ? (fixed ?? 0) : Math.round(Number(percent || 0) * 100);
  const graceError = /^\d+$/.test(grace.trim()) && Number(grace) <= 90 ? undefined : 'Enter a whole number from 0 to 90.';
  const graceDays = graceError ? 0 : Number(grace);
  const percentError = kind === 'PERCENT' && percent !== '' && (value <= 0 || value > 10_000) ? 'Enter a number from 0.01 to 100.' : undefined;
  const rule: Rule = { kind, period, value, graceDays, capPaise: period === 'ONCE' ? null : cap };

  const save = useFinanceMutation(
    () => {
      const body = { name: name.trim(), feeHeadId, kind, period, value, graceDays, capPaise: rule.capPaise, locationIds: campusIds, classIds };
      return typeof target === 'string' ? financeApi.createLateFeePolicy(body) : financeApi.updateLateFeePolicy(target.policyId, body);
    },
    { quiet: true, success: (r) => `“${r.name}” is saved.` },
  );

  return (
    <>
      <DrawerBody className="space-y-4">
        <TextField label="Rule name" required value={name} onChange={(e) => setName(e.target.value)} maxLength={80} hint="Example: Late fee after the 10th." />
        <div className="space-y-2">
          <p className="text-sm font-semibold">
            How much?<span aria-hidden="true" className="ml-0.5 text-danger">*</span>
          </p>
          <ChoiceCards<LateFeeKind>
            label="How much"
            className="sm:grid-cols-2"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'FIXED', label: 'A fixed amount', hint: 'Example: ₹100' },
              { value: 'PERCENT', label: 'A percent', hint: 'Of what is still unpaid' },
            ]}
          />
          {kind === 'FIXED' ? (
            <MoneyField label="Amount" required value={fixed} onChange={setFixed} />
          ) : (
            <TextField label="Percent" required type="number" min={0.01} max={100} step={0.01} value={percent} onChange={(e) => setPercent(e.target.value)} hint="Example: 2 means 2% of what is unpaid." error={percentError} />
          )}
        </div>
        <ComboboxField
          label="How often?"
          required
          value={period}
          onChange={(v) => setPeriod(v as LateFeePeriod)}
          options={(['ONCE', 'PER_DAY', 'PER_MONTH'] as const).map((p) => ({ value: p, label: LATE_FEE_PERIOD_LABELS[p] }))}
          searchPlaceholder="Search…"
        />
        <TextField label="Days of grace" required type="number" min={0} max={90} value={grace} onChange={(e) => setGrace(e.target.value)} hint="Days after the due date before the late fee starts. 0 means the very next day." error={graceError} />
        {period !== 'ONCE' && <MoneyField label="Most it can reach" value={cap} onChange={setCap} hint="Optional. The late fee on one bill never goes above this." />}

        <ChipPicker legend="Which campuses?" hint="Leave all unticked for every campus." options={ctx.locations.map((l) => ({ value: l.locationId, label: l.displayName }))} value={campusIds} onChange={setCampusIds} />
        <ChipPicker legend="Which classes?" hint="Leave all unticked for every class." options={classOptions} value={classIds} onChange={setClassIds} emptyText="No classes this year yet. Add them in Academic Setup." />

        {fallbackHead && (
          <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={more} onClick={() => setMore((v) => !v)}>
            {more ? 'Hide More Options' : 'More Options'}
          </Button>
        )}
        {showHead && (
          <ComboboxField
            label="Counted as"
            required
            value={feeHeadId}
            onChange={setHeadId}
            placeholder="Choose…"
            searchPlaceholder="Search fee types…"
            options={choices.map((h) => ({ value: h.feeHeadId, label: h.name, hint: h.code }))}
            hint={fallbackHead ? 'The fee type the late fee is counted under in reports.' : 'Add a fee type for late fees first (Fee Plans → Fee Types), then pick it here.'}
          />
        )}

        {value > 0 && (
          <div className="rounded-xl bg-canvas px-4 py-3 text-sm" aria-live="polite">
            <p className="font-semibold">{ruleSentence(rule)}</p>
            <p className="text-muted">{example(rule)}</p>
          </div>
        )}
        <ErrorBanner error={error} />
      </DrawerBody>
      <DrawerFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <SaveButton
          needs={[!name.trim() && 'Rule name', value <= 0 && !percentError && (kind === 'FIXED' ? 'Amount' : 'Percent'), !feeHeadId && 'Counted as']}
          problem={percentError ?? graceError}
          loading={save.isPending}
          loadingText="Saving…"
          onClick={async () => {
            setError(null);
            try {
              await save.mutateAsync(undefined);
              onClose();
            } catch (e) {
              setError(e);
            }
          }}
        >
          Save Rule
        </SaveButton>
      </DrawerFooter>
    </>
  );
}
