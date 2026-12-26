import { useMemo, useState, type ReactNode } from 'react';
import { Archive, ArchiveRestore, ChevronDown, CircleAlert, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { FEE_FREQUENCIES, plural, PRORATION_METHODS, STUDENT_TYPES, type FeeFrequency, type FeeHeadDTO, type FeePlanDTO, type FeePlanVersionDTO, type FeeStudentType, type PlanCheckDTO, type ProrationMethod } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Can } from '@/components/sv/can';
import { ChipPicker } from '@/components/sv/chips';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { Modal } from '@/components/sv/modal';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter } from '@/components/ui/drawer';
import { ComboboxField, TextField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { FinanceStatusPill } from '@/components/finance/status-pill';
import { ImpactPreview } from '@/components/finance/impact-preview';
import { Money, MoneyField } from '@/components/finance/money';
import { useAuth } from '@/lib/auth';
import { FormProblem } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { formatMoney, formatMoneyShort } from '@/lib/money';
import { useClassOfferings } from '../academic/api';
import { useStudentContext } from '../students/context';
import { financeApi, useFeeHeads, useFeePlans, useFinanceMutation } from './api';
import { ErrorBanner } from './error-banner';
import { FeeHeadsDrawer } from './fee-heads-drawer';
import { FREQUENCY_LABELS, PRORATION_LABELS, STUDENT_TYPE_LABELS, TIP_PRORATION, TIP_TIERS } from './help-copy';

const UNTITLED = 'Untitled fee plan';

interface Row {
  key: string;
  feeHeadId: string;
  amount: number | null;
  frequency: FeeFrequency;
  dueDay: string;
  graceDays: string;
  proration: ProrationMethod;
  optional: boolean;
  /** Empty = one amount for everybody. Filled = each student pays the amount of their own tier. */
  tiers: Tier[];
}

interface Tier {
  id: string;
  /** Kept from version to version, so a student stays on their tier when the price or the name changes. */
  key?: string;
  name: string;
  amount: number | null;
}

let rowCounter = 0;
const newTier = (over: Partial<Tier> = {}): Tier => ({ id: `tier-${++rowCounter}`, name: '', amount: null, ...over });
const newRow = (over: Partial<Row> = {}): Row => ({ key: `row-${++rowCounter}`, feeHeadId: '', amount: null, frequency: 'MONTHLY', dueDay: '10', graceDays: '0', proration: 'FULL_PERIOD', optional: false, tiers: [], ...over });

const rowsOf = (v: FeePlanVersionDTO | null): Row[] =>
  v && v.items.length > 0
    ? v.items.map((i) => newRow({ feeHeadId: i.feeHeadId, amount: i.amountPaise, frequency: i.frequency, dueDay: String(i.dueDay), graceDays: String(i.graceDays), proration: i.prorationMethod, optional: i.isOptional, tiers: i.tiers.map((t) => newTier({ key: t.key, name: t.name, amount: t.amountPaise })) }))
    : [newRow()];

const whole = (text: string, min: number, max: number) => /^\d+$/.test(text.trim()) && Number(text) >= min && Number(text) <= max;
/** Nothing typed yet. An untouched line is ignored instead of being called a mistake. */
const isBlank = (r: Row) => r.feeHeadId === '' && r.amount === null && r.tiers.length === 0;

type RowErrors = Partial<Record<'feeHeadId' | 'amount' | 'tiers' | 'dueDay' | 'graceDays', string>>;
function tierError(tiers: Tier[]): string | null {
  if (tiers.some((t) => !t.name.trim() || t.amount === null || t.amount <= 0)) return 'Give every tier a name and an amount above ₹0.';
  const names = tiers.map((t) => t.name.trim().toLowerCase());
  return new Set(names).size < names.length ? 'Two tiers have the same name.' : null;
}
function rowErrors(r: Row): RowErrors {
  return {
    ...(r.feeHeadId === '' ? { feeHeadId: 'Choose a fee type.' } : {}),
    ...(r.tiers.length > 0 ? (tierError(r.tiers) ? { tiers: tierError(r.tiers)! } : {}) : r.amount === null || r.amount <= 0 ? { amount: 'Enter an amount above ₹0.' } : {}),
    ...(whole(r.dueDay, 1, 28) ? {} : { dueDay: 'Enter a day from 1 to 28.' }),
    ...(whole(r.graceDays, 0, 90) ? {} : { graceDays: 'Enter 0 to 90 days.' }),
  };
}
const isReady = (r: Row) => Object.keys(rowErrors(r)).length === 0;

const itemOf = (r: Row) => ({
  feeHeadId: r.feeHeadId, amountPaise: r.tiers.length > 0 ? Math.min(...r.tiers.map((t) => t.amount ?? 0)) : r.amount, ...(r.tiers.length > 0 ? { tiers: r.tiers.map((t) => ({ ...(t.key ? { key: t.key } : {}), name: t.name.trim(), amountPaise: t.amount })) } : {}), frequency: r.frequency, dueDay: Number(r.dueDay), graceDays: Number(r.graceDays), prorationMethod: r.proration, isOptional: r.optional || r.tiers.length > 0,
});

interface Problem {
  message: string;
  /** The fee type itself needs fixing, not this plan. */
  feeType?: boolean;
}

/**
 * The fee plan builder. **Publish** works straight away: it checks the plan first, and either asks to confirm or lists what is wrong in a
 * pop-up that offers to save a draft. A published plan opens read-only with New Version, because published prices never change.
 * `target` is `'new'`, the id of a plan, or `null` (closed).
 */
export function PlanBuilderDrawer({ target, onClose }: { target: string | null; onClose: () => void }) {
  const ctx = useStudentContext();
  const { can } = useAuth();
  const plans = useFeePlans(ctx.sessionId);
  const plan = target && target !== 'new' ? (plans.data?.find((p) => p.planId === target) ?? null) : null;
  if (!target || (target !== 'new' && !plan)) return null;
  const version = plan?.latestVersion ?? null;
  const editable = can('finance:fee_plan:manage') && plan?.status !== 'ARCHIVED' && (!version || version.state === 'DRAFT' || version.state === 'APPROVED');
  return editable ? <Builder key={version?.versionId ?? 'new'} plan={plan} onClose={onClose} /> : <PlanView plan={plan!} onClose={onClose} />;
}

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <Drawer open onOpenChange={(o) => !o && onClose()}>
      <DrawerContent title={title} description="The price list for a class: what is charged, how often, and when it is due." className="max-w-[760px]">
        {children}
      </DrawerContent>
    </Drawer>
  );
}

function useClassNames() {
  const ctx = useStudentContext();
  const offerings = useClassOfferings(ctx.sessionId, ctx.locationId);
  return (ids: string[]) => (ids.length === 0 ? 'Every class' : ids.map((id) => offerings.data?.find((o) => o.classId === id)?.displayName ?? 'A class').join(', '));
}

// ───────────────────────────────────────────────────────────── read-only: published, archived, or no right to change plans

function PlanView({ plan, onClose }: { plan: FeePlanDTO; onClose: () => void }) {
  const classNames = useClassNames();
  const version = plan.latestVersion;
  const archived = plan.status === 'ARCHIVED';
  const [error, setError] = useState<unknown>(null);
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** An old archived draft that nobody was ever on: it can go for good. */
  const onlyDraft = archived && !plan.publishedVersion && version?.state !== 'PUBLISHED';
  const newVersion = useFinanceMutation((planId: string) => financeApi.createVersion(planId), { success: 'A new draft version is ready. Change the prices, then publish it.', quiet: true });
  const restore = useFinanceMutation(() => financeApi.updatePlan(plan.planId, { status: 'ACTIVE' }), { success: 'The plan is back in use.', quiet: true });
  return (
    <Shell title={plan.name} onClose={onClose}>
      <DrawerBody className="space-y-4">
        {version && (
          <div className="flex flex-wrap items-center gap-2">
            <FinanceStatusPill status={archived ? 'ARCHIVED' : version.state} />
            <span className="text-sm text-muted">
              Version {version.versionNo} · starts {formatDateOnly(version.effectiveFrom)}
            </span>
          </div>
        )}
        {archived ? (
          <Alert tone="info" title="This plan is archived">
            New students do not get it. Students who were already on it keep it.
          </Alert>
        ) : (
          version?.state === 'PUBLISHED' && (
            <Alert tone="info" title="A published plan never changes">
              To change a price, make a new version. Bills that were already made keep the old price.
            </Alert>
          )
        )}
        <p className="text-sm">
          <b>Applies to:</b> {classNames(plan.appliesTo.classIds)} · {STUDENT_TYPE_LABELS[plan.appliesTo.studentType]?.toLowerCase()}
          {plan.autoAssign ? ' · assigned automatically' : ''}
        </p>
        {version && (
          <>
            <ItemsTable version={version} />
            <p className="text-sm text-muted">
              A student pays <Money paise={version.yearlyPaise} strong /> in a full year, not counting optional fees.
            </p>
          </>
        )}
        <ErrorBanner error={error} />
      </DrawerBody>
      <DrawerFooter>
        <Can permission="finance:fee_plan:manage">
          {!archived && (
            <Button variant="ghost" className="sm:mr-auto" onClick={() => setArchiving(true)}>
              <Archive /> Archive Plan
            </Button>
          )}
          {onlyDraft && (
            <Button variant="ghost" className="text-danger sm:mr-auto" onClick={() => setDeleting(true)}>
              <Trash2 /> Delete Draft
            </Button>
          )}
        </Can>
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
        <Can permission="finance:fee_plan:manage">
          {archived ? (
            <Button loading={restore.isPending} loadingText="Bringing back…" onClick={() => restore.mutate(undefined, { onError: setError })}>
              <ArchiveRestore /> Bring Back
            </Button>
          ) : (
            <Button loading={newVersion.isPending} loadingText="Making…" onClick={() => newVersion.mutate(plan.planId, { onError: setError })}>
              <Plus /> New Version
            </Button>
          )}
        </Can>
      </DrawerFooter>
      <ArchiveDialog plan={plan} open={archiving} onOpenChange={setArchiving} onDone={onClose} />
      <DeleteDraftDialog plan={plan} open={deleting} onOpenChange={setDeleting} onDone={onClose} />
    </Shell>
  );
}

function ArchiveDialog({ plan, open, onOpenChange, onDone }: { plan: FeePlanDTO; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const archive = useFinanceMutation(() => financeApi.updatePlan(plan.planId, { status: 'ARCHIVED' }), { success: 'The plan is archived.', quiet: true });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Archive this plan?"
      description="New students will not get this plan any more. Students who are already on it keep it, and their bills go on as before. You can bring it back later."
      confirmLabel="Archive Plan"
      loadingLabel="Archiving…"
      onConfirm={async () => {
        await archive.mutateAsync(undefined);
        onDone();
      }}
    />
  );
}

/** Deletes a draft for good, after asking. When another version is running, that one stays as it is. */
function DeleteDraftDialog({ plan, open, onOpenChange, onDone }: { plan: FeePlanDTO; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const running = plan.publishedVersion;
  const remove = useFinanceMutation((versionId: string) => financeApi.deleteDraft(versionId), { success: 'The draft is deleted.', quiet: true });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      tone="danger"
      title="Delete this draft?"
      description={
        running
          ? `Version ${plan.latestVersion?.versionNo} is deleted for good. Version ${running.versionNo} stays in use, and no bill changes.`
          : `“${plan.name}” is deleted for good. No student is on it, so no bill changes. You cannot bring it back.`
      }
      confirmLabel="Delete Draft"
      loadingLabel="Deleting…"
      onConfirm={async () => {
        await remove.mutateAsync(plan.latestVersion!.versionId);
        onDone();
      }}
    />
  );
}

// ───────────────────────────────────────────────────────────── a new plan or a draft

function Builder({ plan: initial, onClose }: { plan: FeePlanDTO | null; onClose: () => void }) {
  const ctx = useStudentContext();
  const classNames = useClassNames();
  const offerings = useClassOfferings(ctx.sessionId, ctx.locationId);
  const heads = useFeeHeads();
  const [plan, setPlan] = useState<FeePlanDTO | null>(initial);
  const version = plan?.latestVersion ?? null;
  const running = plan?.publishedVersion ?? null;

  const [name, setName] = useState(plan?.name ?? '');
  const [classIds, setClassIds] = useState<string[]>(plan?.appliesTo.classIds ?? []);
  const [studentType, setStudentType] = useState<FeeStudentType>(plan?.appliesTo.studentType ?? 'ALL');
  const [autoAssign, setAutoAssign] = useState(plan?.autoAssign ?? true);
  const [effectiveFrom, setEffectiveFrom] = useState(version?.effectiveFrom ?? ctx.session?.startDate ?? '');
  const [rows, setRows] = useState<Row[]>(() => rowsOf(version));

  /** True after the first Publish: fields that are missing or wrong are marked. */
  const [marked, setMarked] = useState(false);
  const [answer, setAnswer] = useState<PlanCheckDTO | null>(null);
  const [popup, setPopup] = useState<'problems' | 'publish' | 'leave' | 'delete' | null>(null);
  const [fixingTypes, setFixingTypes] = useState(false);
  const [error, setError] = useState<unknown>(null);

  /** An emptied start date means "with the school year". */
  const startsOn = effectiveFrom || ctx.session?.startDate || '';

  // What is on the screen, compared with what was last saved, so closing never throws work away without asking.
  const snapshot = JSON.stringify([name.trim(), classIds, studentType, autoAssign, effectiveFrom, rows.filter((r) => !isBlank(r)).map(({ key: _key, tiers, ...r }) => ({ ...r, tiers: tiers.map((t) => [t.name.trim(), t.amount]) }))]);
  const [saved, setSaved] = useState(snapshot);
  const dirty = snapshot !== saved;
  // An answer is only true for what was checked. Any change afterwards drops it, so an old "all fine" can never publish new prices.
  const [checked, setChecked] = useState(snapshot);
  const fresh = answer && checked === snapshot ? answer : null;

  const save = useFinanceMutation(
    async (vars: { name: string; items: ReturnType<typeof itemOf>[] }): Promise<FeePlanDTO> => {
      const appliesTo = { ...(plan?.appliesTo ?? { locationIds: ctx.locationId ? [ctx.locationId] : [] }), classIds, studentType };
      if (!plan || !version) return financeApi.createPlan({ name: vars.name, sessionId: ctx.sessionId, appliesTo, autoAssign, ...(startsOn ? { effectiveFrom: startsOn } : {}), items: vars.items });
      const moved = !running && JSON.stringify([plan.appliesTo.classIds, plan.appliesTo.studentType]) !== JSON.stringify([classIds, studentType]);
      if (vars.name !== plan.name || autoAssign !== plan.autoAssign || moved) await financeApi.updatePlan(plan.planId, { name: vars.name, autoAssign, ...(moved ? { appliesTo } : {}) });
      return financeApi.updateVersion(version.versionId, { ...(startsOn ? { effectiveFrom: startsOn } : {}), items: vars.items });
    },
    { quiet: true },
  );
  const check = useFinanceMutation((body: Record<string, unknown>) => financeApi.checkPlan(body), { quiet: true });
  const publish = useFinanceMutation((versionId: string) => financeApi.publishVersion(versionId), { success: 'The plan is published. Now put the students on it.', quiet: true });

  const used = rows.filter((r) => !isBlank(r));
  const readyRows = used.filter(isReady);
  const unfinished = used.length - readyRows.length;
  const headName = (id: string) => heads.data?.find((h) => h.feeHeadId === id)?.name ?? 'This fee type';
  const twice = [...new Set(readyRows.filter((r, i) => readyRows.findIndex((x) => x.feeHeadId === r.feeHeadId) !== i).map((r) => headName(r.feeHeadId)))];

  const local: Problem[] = [
    ...(name.trim() ? [] : [{ message: 'Give the plan a name.' }]),
    ...(used.length ? [] : [{ message: 'Add at least one fee line, with a fee type and an amount.' }]),
    ...rows.flatMap((r, i) => (isBlank(r) || isReady(r) ? [] : [{ message: `Fee line ${i + 1}: ${Object.values(rowErrors(r)).join(' ')}` }])),
  ];
  const problems: Problem[] = local.length > 0 ? local : (fresh?.problems ?? []).map((p) => ({ message: p.message, feeType: ['TAX_CODE_MISSING', 'HEAD_NO_ACCOUNT', 'HEAD_INACTIVE'].includes(p.code) }));
  const problemOf = (...codes: string[]) => fresh?.problems.find((p) => codes.includes(p.code))?.message;

  const patchRow = (key: string, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const chooseHead = (r: Row, head: FeeHeadDTO | undefined, feeHeadId: string) =>
    // The fee type already says whether it repeats and whether it is optional, so a new line starts with the right answer.
    patchRow(r.key, { feeHeadId, ...(head && r.feeHeadId === '' ? { optional: head.isOptional, frequency: head.isRecurring ? r.frequency : 'ONE_TIME' } : {}) });

  /** Publish: say everything that is wrong in one pop-up, or show what will change and ask once. */
  const tryPublish = async () => {
    setError(null);
    setMarked(true);
    if (local.length > 0) return setPopup('problems');
    try {
      const result = await check.mutateAsync({ ...(plan ? { planId: plan.planId } : {}), sessionId: ctx.sessionId, appliesTo: { locationIds: plan?.appliesTo.locationIds ?? (ctx.locationId ? [ctx.locationId] : []), classIds, studentType }, ...(startsOn ? { effectiveFrom: startsOn } : {}), items: readyRows.map(itemOf) });
      setAnswer(result);
      setChecked(snapshot);
      setPopup(result.ok ? 'publish' : 'problems');
    } catch (e) {
      setError(e);
    }
  };

  /** Keeps every finished line. The panel closes only when nothing on the screen would be lost. */
  const saveDraft = async () => {
    setError(null);
    if (!plan && !dirty) return setError(new FormProblem('There is nothing to save yet. Give the plan a name first.'));
    try {
      const finalName = name.trim() || UNTITLED;
      const next = await save.mutateAsync({ name: finalName, items: readyRows.map(itemOf) });
      setPlan(next);
      setPopup(null);
      if (unfinished > 0) {
        setName(finalName);
        setMarked(true);
        setError(new FormProblem(`Saved as a draft without ${plural(unfinished, 'unfinished fee line')}. Finish the marked fields and save again.`));
        return;
      }
      toast.success('Saved as a draft. Nothing is billed until you publish it.');
      onClose();
    } catch (e) {
      setPopup(null);
      setError(e);
    }
  };

  const publishNow = async () => {
    const next = await save.mutateAsync({ name: name.trim(), items: readyRows.map(itemOf) });
    setPlan(next);
    setSaved(snapshot);
    await publish.mutateAsync(next.latestVersion!.versionId);
    onClose();
  };

  const requestClose = () => (dirty ? setPopup('leave') : onClose());
  const noTypes = heads.data && !heads.data.some((h) => h.status === 'ACTIVE');

  return (
    <Shell title={plan ? plan.name : 'New fee plan'} onClose={requestClose}>
      <DrawerBody className="space-y-5">
        {version && (
          <div className="flex flex-wrap items-center gap-2">
            <FinanceStatusPill status={version.state} />
            <span className="text-sm text-muted">Version {version.versionNo}</span>
          </div>
        )}
        {running && (
          <Alert tone="info">
            Version {running.versionNo} is in use now, at {formatMoney(running.yearlyPaise)} a year. This draft takes over from its start date.
          </Alert>
        )}
        {noTypes && (
          <Alert tone="warning" title="Add your fee types first">
            A plan is made of fee types, such as Tuition or Transport.{' '}
            <button type="button" className="font-semibold text-brand underline-offset-4 hover:underline" onClick={() => setFixingTypes(true)}>
              Add Fee Types
            </button>
          </Alert>
        )}
        <TextField label="Plan name" required value={name} onChange={(e) => setName(e.target.value)} hint="Example: Class VIII 2026-27." error={marked && !name.trim() ? 'Give the plan a name.' : undefined} maxLength={120} />

        {running ? (
          <p className="text-sm">
            <b>Applies to:</b> {classNames(classIds)}. <span className="text-muted">These stay the same in every version of a plan.</span>
          </p>
        ) : (
          <>
            <ChipPicker
              legend="Which classes?"
              hint={`At ${ctx.location?.displayName ?? 'this campus'}, in ${ctx.session?.code ?? 'this year'}. Leave all unticked to use the plan for every class.`}
              options={(offerings.data ?? []).map((o) => ({ value: o.classId, label: o.displayName }))}
              value={classIds}
              onChange={setClassIds}
              error={problemOf('PLAN_CONFLICT')}
              emptyText="This campus has no classes this year yet. Add them in Academic Setup."
            />
            <ComboboxField label="Which students?" required value={studentType} onChange={(v) => setStudentType(v as FeeStudentType)} options={STUDENT_TYPES.map((t) => ({ value: t, label: STUDENT_TYPE_LABELS[t] ?? t }))} searchPlaceholder="Search…" />
          </>
        )}

        <TextField label="Starts on" type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} hint={running ? 'Bills for this month and later use the new prices.' : 'Leave it as the first day of the school year, unless the plan starts later.'} error={problemOf('DATES_OUTSIDE_SESSION', 'START_NOT_AFTER_CURRENT')} />
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-5 accent-[var(--color-brand)]" checked={autoAssign} onChange={(e) => setAutoAssign(e.target.checked)} />
          <span>
            <b>Assign matching students automatically</b>
            <span className="block text-[13px] text-muted">A new student who joins a matching class gets this plan by themselves.</span>
          </span>
        </label>

        <section aria-label="Fee lines" className="space-y-3">
          <h3 className="text-base font-bold">Fee lines</h3>
          {rows.map((r, i) => {
            const bad = marked && (!isBlank(r) || used.length === 0) ? rowErrors(r) : {};
            const serverError = fresh?.problems.find((p) => p.itemIndex !== undefined && readyRows[p.itemIndex]?.key === r.key)?.message;
            return (
              <FeeLine
                key={r.key}
                row={r}
                number={i + 1}
                heads={heads.data ?? []}
                errors={{ ...bad, ...(serverError ? { feeHeadId: serverError } : {}) }}
                onHead={(id) => chooseHead(r, heads.data?.find((h) => h.feeHeadId === id), id)}
                onChange={(patch) => patchRow(r.key, patch)}
                onRemove={rows.length > 1 ? () => setRows(rows.filter((x) => x.key !== r.key)) : undefined}
              />
            );
          })}
          {rows.length < 30 && (
            <Button variant="outline" size="sm" onClick={() => setRows([...rows, newRow()])}>
              <Plus /> Add Fee Line
            </Button>
          )}
        </section>
        <ErrorBanner error={error} />
      </DrawerBody>

      <DrawerFooter>
        {plan && (
          <Button variant="ghost" className="text-danger sm:mr-auto" onClick={() => setPopup('delete')}>
            <Trash2 /> Delete Draft
          </Button>
        )}
        <Button variant="outline" onClick={requestClose}>
          Close
        </Button>
        <Button variant="secondary" loading={save.isPending && popup === null} loadingText="Saving…" onClick={() => void saveDraft()}>
          Save Draft
        </Button>
        <Button loading={check.isPending} loadingText="Checking…" onClick={() => void tryPublish()}>
          Publish
        </Button>
      </DrawerFooter>

      <Modal
        open={popup === 'problems'}
        onOpenChange={(o) => !o && setPopup(null)}
        title="This plan cannot be published yet"
        description={dirty ? 'Nothing is published or saved. Fix it now, or save a draft and finish later.' : plan ? 'Nothing is published. Your draft is saved. Fix it now, or come back later.' : 'Fill in the plan first.'}
        footer={
          <>
            {dirty && (
              <Button variant="outline" loading={save.isPending} loadingText="Saving…" onClick={() => void saveDraft()}>
                Save As Draft
              </Button>
            )}
            {!dirty && plan && (
              <Button variant="outline" onClick={onClose}>
                Finish Later
              </Button>
            )}
            <Button onClick={() => setPopup(null)}>Fix It Now</Button>
          </>
        }
      >
        <ul aria-label="What to fix" className="space-y-2">
          {problems.map((p) => (
            <li key={p.message} className="flex items-start gap-2 text-sm">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
              <span>{p.message}</span>
            </li>
          ))}
        </ul>
        {problems.some((p) => p.feeType) && (
          <Button size="sm" variant="secondary" className="mt-3" onClick={() => { setPopup(null); setFixingTypes(true); }}>
            Open Fee Types
          </Button>
        )}
        {dirty && <DraftNote unnamed={!name.trim()} unfinished={unfinished} />}
      </Modal>

      <Modal
        open={popup === 'leave'}
        onOpenChange={(o) => !o && setPopup(null)}
        title="Save your changes?"
        description="You have changes that are not saved yet."
        footer={
          <>
            <Button variant="ghost" className="sm:mr-auto" onClick={onClose}>
              Don’t Save
            </Button>
            <Button variant="outline" onClick={() => setPopup(null)}>
              Keep Editing
            </Button>
            <Button loading={save.isPending} loadingText="Saving…" onClick={() => void saveDraft()}>
              Save As Draft
            </Button>
          </>
        }
      >
        <p className="text-sm">A draft is not used for any bill. You can finish it and publish it later.</p>
        <DraftNote unnamed={!name.trim()} unfinished={unfinished} />
      </Modal>

      {fresh?.ok && (
        <ConfirmDialog
          open={popup === 'publish'}
          onOpenChange={(o) => !o && setPopup(null)}
          title="Publish this plan?"
          description="Once it is published, its prices are frozen. You can still make a new version later."
          confirmLabel="Publish Plan"
          loadingLabel="Publishing…"
          onConfirm={publishNow}
        >
          <ImpactPreview
            lines={[
              { label: 'Students this plan fits', value: fresh.impact.students.toLocaleString('en-IN') },
              { label: 'Expected this year', value: formatMoneyShort(fresh.impact.expectedPaise) },
            ]}
            note={running ? 'Students who are on this plan move to the new prices from its start date.' : 'After publishing, assign the students from the panel at the top of Fee Plans. Choose who pays an optional fee on the Optional Fees tab.'}
          />
          {twice.length > 0 && (
            <Alert tone="warning" className="mt-3">
              {twice.join(', ')} is on more than one line, so students pay each of those lines.
            </Alert>
          )}
          {fresh.impact.students === 0 && (
            <Alert tone="warning" className="mt-3">
              No student fits this plan today. You can still publish it for students who join later.
            </Alert>
          )}
        </ConfirmDialog>
      )}
      {plan && <DeleteDraftDialog plan={plan} open={popup === 'delete'} onOpenChange={(o) => !o && setPopup(null)} onDone={onClose} />}
      <FeeHeadsDrawer open={fixingTypes} onOpenChange={setFixingTypes} />
    </Shell>
  );
}

/** What a draft will and will not keep, said before the person saves it. */
function DraftNote({ unnamed, unfinished }: { unnamed: boolean; unfinished: number }) {
  if (!unnamed && unfinished === 0) return null;
  return (
    <p className="mt-3 text-[13px] text-muted">
      {unnamed && `A draft with no name is saved as “${UNTITLED}”. `}
      {unfinished > 0 && `${plural(unfinished, 'unfinished fee line')} cannot be saved until complete, so this panel stays open.`}
    </p>
  );
}

function FeeLine({ row: r, number, heads, errors, onHead, onChange, onRemove }: { row: Row; number: number; heads: FeeHeadDTO[]; errors: RowErrors; onHead: (id: string) => void; onChange: (patch: Partial<Row>) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const more = open || !!errors.graceDays;
  const options = useMemo(() => heads.filter((h) => h.status === 'ACTIVE' || h.feeHeadId === r.feeHeadId).map((h) => ({ value: h.feeHeadId, label: h.name, hint: h.status !== 'ACTIVE' ? 'switched off' : h.isOptional ? 'optional' : h.code })), [heads, r.feeHeadId]);
  return (
    <fieldset className="space-y-3 rounded-xl border border-line p-3" aria-label={`Fee line ${number}`}>
      <div className="grid gap-3 sm:grid-cols-2">
        <ComboboxField label="Fee type" required value={r.feeHeadId} onChange={onHead} placeholder="Choose…" searchPlaceholder="Search fee types…" options={options} error={errors.feeHeadId} />
        {r.tiers.length === 0 && <MoneyField label="Amount" required value={r.amount} onChange={(v) => onChange({ amount: v })} error={errors.amount} />}
        <ComboboxField label="How often" required value={r.frequency} onChange={(v) => onChange({ frequency: v as FeeFrequency })} options={FEE_FREQUENCIES.map((f) => ({ value: f, label: FREQUENCY_LABELS[f] ?? f }))} searchPlaceholder="Search…" />
        <TextField label="Due on day" required type="number" min={1} max={28} value={r.dueDay} onChange={(e) => onChange({ dueDay: e.target.value })} hint="Day of the month, 1 to 28." error={errors.dueDay} />
        {more && (
          <>
            <TextField label="Grace days" required type="number" min={0} max={90} value={r.graceDays} onChange={(e) => onChange({ graceDays: e.target.value })} hint="Days after the due date before it counts as late." error={errors.graceDays} />
            <ComboboxField
              label="If a student joins part-way"
              required
              labelAside={<InfoTip label="About joining part-way">{TIP_PRORATION}</InfoTip>}
              value={r.proration}
              onChange={(v) => onChange({ proration: v as ProrationMethod })}
              options={PRORATION_METHODS.map((m) => ({ value: m, label: PRORATION_LABELS[m] ?? m }))}
              searchPlaceholder="Search…"
            />
          </>
        )}
      </div>
      {r.tiers.length > 0 && <TierLines tiers={r.tiers} number={number} error={errors.tiers} onChange={(tiers) => onChange({ tiers })} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex items-center gap-1.5 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-5 accent-[var(--color-brand)]"
              checked={r.tiers.length > 0}
              // The amount already typed becomes the first tier, and the lowest tier comes back when tiers are switched off.
              onChange={(e) => onChange(e.target.checked ? { tiers: [newTier({ amount: r.amount }), newTier()], optional: true } : { tiers: [], amount: r.tiers[0]?.amount ?? null })}
            />
            Different amounts (tiers)
          </label>
          <InfoTip label="About tiers">{TIP_TIERS}</InfoTip>
        </span>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={r.optional || r.tiers.length > 0} disabled={r.tiers.length > 0} onChange={(e) => onChange({ optional: e.target.checked })} />
          Optional (a student pays it only if chosen)
        </label>
        <span className="ml-auto flex gap-1">
          {!more && (
            <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`More options for fee line ${number}`}>
              <ChevronDown /> More Options
            </Button>
          )}
          {onRemove && (
            <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove fee line ${number}`}>
              <Trash2 /> Remove
            </Button>
          )}
        </span>
      </div>
      {!more && (r.graceDays !== '0' || r.proration !== 'FULL_PERIOD') && (
        <p className="text-[13px] text-muted">
          {plural(Number(r.graceDays), 'grace day')} · joining part-way: {PRORATION_LABELS[r.proration]?.toLowerCase()}
        </p>
      )}
    </fieldset>
  );
}

/** One line per tier: "Up to 5 km · ₹800". */
function TierLines({ tiers, number, error, onChange }: { tiers: Tier[]; number: number; error?: string; onChange: (tiers: Tier[]) => void }) {
  const patch = (id: string, over: Partial<Tier>) => onChange(tiers.map((t) => (t.id === id ? { ...t, ...over } : t)));
  return (
    <div role="group" aria-label={`Tiers of fee line ${number}`} className="space-y-2 rounded-xl bg-canvas p-3">
      {tiers.map((t, i) => (
        <div key={t.id} className="flex items-end gap-2">
          <div className="grid flex-1 gap-2 sm:grid-cols-2">
            <TextField label={`Tier ${i + 1}`} required value={t.name} onChange={(e) => patch(t.id, { name: e.target.value })} placeholder={['Up to 5 km', '5 to 10 km', 'Over 10 km'][i] ?? 'Name'} maxLength={60} />
            <MoneyField label={`Tier ${i + 1} amount`} required value={t.amount} onChange={(v) => patch(t.id, { amount: v })} />
          </div>
          <Button variant="ghost" size="sm" className="mb-1" disabled={tiers.length === 1} onClick={() => onChange(tiers.filter((x) => x.id !== t.id))} aria-label={`Remove tier ${i + 1}`}>
            <Trash2 />
          </Button>
        </div>
      ))}
      {error && (
        <p role="alert" className="text-[13px] font-medium text-danger">
          {error}
        </p>
      )}
      {tiers.length < 20 && (
        <Button variant="outline" size="sm" onClick={() => onChange([...tiers, newTier()])}>
          <Plus /> Add Tier
        </Button>
      )}
    </div>
  );
}

function ItemsTable({ version }: { version: FeePlanVersionDTO }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-sm">
        <thead className="bg-canvas text-left text-[13px] text-muted">
          <tr>
            <th className="px-3 py-2 font-semibold">Fee</th>
            <th className="px-3 py-2 font-semibold">How often</th>
            <th className="px-3 py-2 font-semibold">Due</th>
            <th className="px-3 py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {version.items.map((i) => (
            <tr key={i.itemId}>
              <td className="px-3 py-2">
                {i.feeHeadName} {i.isOptional && <span className="text-[13px] text-muted">(optional)</span>}
                {i.tiers.map((t) => (
                  <span key={t.key} className="block text-[13px] text-muted">
                    {t.name}: {formatMoney(t.amountPaise)}
                  </span>
                ))}
              </td>
              <td className="px-3 py-2">{FREQUENCY_LABELS[i.frequency]}</td>
              <td className="px-3 py-2">Day {i.dueDay}</td>
              <td className="px-3 py-2 text-right">
                {i.tiers.length > 0 && <span className="text-[13px] text-muted">from </span>}
                <Money paise={i.amountPaise} strong />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
