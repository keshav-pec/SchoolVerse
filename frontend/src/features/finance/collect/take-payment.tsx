import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQueries } from '@tanstack/react-query';
import { Banknote, Building2, Check, FileCheck2, Plus, Search, Smartphone, UsersRound, X } from 'lucide-react';
import { toast } from 'sonner';
import type { CollectionResultDTO, StudentAccountRowDTO, UpcomingDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { Can } from '@/components/sv/can';
import { TabIntro } from '@/components/sv/help';
import { Money, MoneyField } from '@/components/finance/money';
import { useDebouncedValue } from '@/hooks/use-debounce';
import { useAuth } from '@/lib/auth';
import { formatDateOnly, formatMonth, todayLocal } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import { SaveButton } from '@/components/sv/save-button';
import { ErrorState } from '@/components/sv/error-state';
import { messageFor } from '@/lib/errors';
import { useStudentContext } from '../../students/context';
import { accountQuery, billsWithLinesQuery, upcomingQuery, useAccounts, useBankAccounts, useCashAccounts, useFamily, useFinanceMutation, useStudentAccount } from '../api';
import { ErrorBanner } from '../error-banner';
import { TAKE_PAYMENT_INTRO, TIP_ADVANCE, TIP_ALLOCATE, TIP_PAY_AHEAD } from '../help-copy';
import { collectApi, useMyShift } from '../ops-api';
import { ChoiceCards, PaymentResultCard } from './shared';

type Method = 'CASH' | 'UPI' | 'NEFT' | 'CHEQUE';
interface Child {
  studentId: string;
  studentName: string;
  className: string | null;
}
interface OpenBill {
  documentId: string;
  number: string;
  studentId: string;
  studentName: string;
  dueDate: string;
  balancePaise: number;
  overdue: boolean;
}
/** What an open bill is made of, shown under it so nobody has to open the bill. */
interface BillParts {
  lines: { lineId: string; description: string; totalPaise: number }[];
  settledPaise: number;
}
/** A coming month paid now, before its bill exists. */
interface AheadMonth {
  studentId: string;
  studentName: string;
  periodKey: string;
  paise: number;
}

const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

/** Walks the ticked bills oldest first and pays each in turn. Whatever is left becomes an advance. The same rule the server uses. */
export function breakdown(bills: OpenBill[], ticked: Set<string>, amountPaise: number) {
  let left = amountPaise;
  const lines: { bill: OpenBill; payPaise: number }[] = [];
  for (const bill of bills) {
    if (!ticked.has(bill.documentId) || left <= 0) continue;
    const pay = Math.min(left, bill.balancePaise);
    lines.push({ bill, payPaise: pay });
    left -= pay;
  }
  return { lines, advancePaise: Math.max(0, left) };
}

/** Money left after the open bills pays the ticked coming months in turn. The rest stays as an advance on nobody's month. */
export function payAhead(months: AheadMonth[], leftPaise: number) {
  let left = leftPaise;
  const lines: { month: AheadMonth; payPaise: number }[] = [];
  for (const month of months) {
    if (left <= 0) break;
    const pay = Math.min(left, month.paise);
    lines.push({ month, payPaise: pay });
    left -= pay;
  }
  return { lines, advancePaise: left };
}

/** The family strip: every child of the same parent, with what each owes. Tap a child to add or remove their bills. */
function FamilyStrip({ guardianPersonId, included, onToggle, onAll }: { guardianPersonId: string; included: Child[]; onToggle: (c: Child) => void; onAll: (all: Child[]) => void }) {
  const family = useFamily(guardianPersonId);
  const kids = family.data?.children ?? [];
  if (kids.length < 2) return null;
  return (
    <section aria-label="Family" className="rounded-xl border border-line bg-canvas px-3 py-2.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm">
          <UsersRound className="size-4 text-brand" aria-hidden="true" /> <b>Pay for brothers and sisters together</b>
          <span className="text-muted">· {formatMoney(family.data?.totals.outstandingPaise ?? 0)} due in all</span>
        </p>
        {included.length < kids.length && (
          <Button size="sm" variant="outline" onClick={() => onAll(kids.map((k) => ({ studentId: k.studentId, studentName: k.studentName, className: k.className })))}>
            Add All ({kids.length})
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {kids.map((k) => {
          const on = included.some((c) => c.studentId === k.studentId);
          return (
            <button
              key={k.studentId}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle({ studentId: k.studentId, studentName: k.studentName, className: k.className })}
              className={cn('inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-left text-sm', on ? 'border-brand bg-brand text-white' : 'border-line bg-white hover:border-brand/40')}
            >
              {on ? <Check className="size-4" aria-hidden="true" /> : <Plus className="size-4 text-brand" aria-hidden="true" />}
              <b>{k.studentName}</b> <span className={on ? 'text-white/80' : 'text-muted'}>· {formatMoney(k.outstandingPaise)} due</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Coming months a family can pay now. Months are paid in order, because the money pays the next bill first: ticking February also
 * ticks January.
 */
function PayAheadMonths({ students, upcoming, counts, onChange }: { students: Child[]; upcoming: (UpcomingDTO | undefined)[]; counts: Record<string, number>; onChange: (studentId: string, count: number) => void }) {
  return (
    <div className="space-y-3">
      {students.map((c, n) => {
        const months = upcoming[n]?.items ?? [];
        return (
          <div key={c.studentId} role="group" aria-label={`Coming months for ${c.studentName}`}>
            {students.length > 1 && <p className="text-sm font-bold">{c.studentName}</p>}
            {!upcoming[n] ? (
              <Skeleton className="h-8" />
            ) : months.length === 0 ? (
              <p className="text-sm text-muted">No more bills are planned this year.</p>
            ) : (
              <ul className="divide-y divide-line">
                {months.map((m, i) => (
                  <li key={m.periodKey}>
                    <label className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                      <input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={i < (counts[c.studentId] ?? 0)} onChange={(e) => onChange(c.studentId, e.target.checked ? i + 1 : i)} aria-label={`Pay ${formatMonth(m.periodKey)} for ${c.studentName}`} />
                      <b>{formatMonth(m.periodKey)}</b>
                      <span className="min-w-0 flex-1 text-[13px] text-muted">{m.lines.map((l) => l.description).join(', ')}</span>
                      <Money paise={m.totalPaise} strong />
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Cash needs an open shift. When there is none, the step to open one sits right here: no page change. */
export function OpenShiftStep() {
  const cash = useCashAccounts();
  const [float, setFloat] = useState<number | null>(0);
  const [cashId, setCashId] = useState('');
  const open = useFinanceMutation((body: { openingFloatPaise: number; cashAccountId?: string }) => collectApi.openShift(body), { success: 'Your shift is open. You can take cash now.' });
  const accounts = (cash.data ?? []).filter((c) => c.status === 'ACTIVE');
  return (
    <section aria-label="Open your shift" className="space-y-3 rounded-xl border border-sun/50 bg-sun-soft px-4 py-3">
      <p className="text-sm">
        <b>Open your shift first.</b> Count the cash already in the drawer (the float) and enter it. At the end of the day you count again.
      </p>
      {accounts.length === 0 && !cash.isLoading ? (
        <Alert tone="warning">
          There is no cash box yet, so cash cannot be taken.{' '}
          <Link to="/finance/settings?tab=bank" className="font-semibold text-brand underline-offset-4 hover:underline">
            Open Bank & Cash
          </Link>
        </Alert>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <MoneyField label="Cash in the drawer now" required value={float} onChange={setFloat} hint="Enter 0 if the drawer is empty." />
          {accounts.length > 1 && (
            <ComboboxField label="Cash box" required value={cashId} onChange={setCashId} placeholder="Choose…" searchPlaceholder="Search cash boxes…" options={accounts.map((a) => ({ value: a.cashAccountId, label: a.label }))} />
          )}
        </div>
      )}
      {accounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <SaveButton
            size="sm"
            noteClassName="sm:mr-0"
            needs={[float === null && 'Cash in the drawer now', accounts.length > 1 && !cashId && 'Cash box']}
            loading={open.isPending}
            loadingText="Opening…"
            onClick={() => open.mutate({ openingFloatPaise: float ?? 0, ...(cashId ? { cashAccountId: cashId } : {}) })}
          >
            Open Shift
          </SaveButton>
        </div>
      )}
    </section>
  );
}

/** The fee types on a bill, always in view: "Tuition Fee (Nov 2026) ₹4,000". */
function BillLines({ parts }: { parts: BillParts | undefined }) {
  if (!parts || parts.lines.length === 0) return null;
  return (
    <ul className="mb-2 ml-8 space-y-0.5 text-[13px] text-muted" aria-label="Fees on this bill">
      {parts.lines.map((l) => (
        <li key={l.lineId} className="flex justify-between gap-3">
          <span>{l.description}</span>
          <Money paise={l.totalPaise} />
        </li>
      ))}
      {parts.settledPaise > 0 && (
        <li className="flex justify-between gap-3 text-success">
          <span>Already paid or taken off</span>
          <span>− {formatMoney(parts.settledPaise)}</span>
        </li>
      )}
    </ul>
  );
}

/**
 * Take Payment (FUX-06): one workspace. Find the student (or the family), see the open bills, pick the method and the amount, watch
 * the live breakdown, press one button. The result card replaces the form. Pressing twice saves once: the same idempotency key is
 * sent until the person starts the next payment.
 */
export function TakePayment() {
  const ctx = useStudentContext();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState('');
  const q = useDebouncedValue(text.trim(), 300);
  const search = useAccounts({ locationId: ctx.locationId, academicSessionId: ctx.sessionId, q: q || undefined });

  const [children, setChildren] = useState<Child[]>([]);
  const [guardianId, setGuardianId] = useState<string | null>(params.get('guardian'));
  const preset = params.get('student');
  const [presetDone, setPresetDone] = useState(false);
  // Opened from a student's account ("Collect"): start with that student. The family strip needs the parent, passed as `guardian`.
  const presetAccount = useStudentAccount(preset ?? undefined);
  if (preset && !presetDone && children.length === 0 && presetAccount.data) {
    setPresetDone(true);
    setChildren([{ studentId: presetAccount.data.studentId, studentName: presetAccount.data.studentName, className: presetAccount.data.className }]);
  }

  // The account does not say who the parent is; the student's line in the list does. It is what shows brothers and sisters.
  const presetNumber = presetDone && !guardianId ? presetAccount.data?.admissionNumber : undefined;
  const presetRow = useAccounts({ locationId: presetNumber ? ctx.locationId : undefined, academicSessionId: ctx.sessionId, q: presetNumber ?? undefined });
  const familyOf = guardianId ?? (presetNumber ? (presetRow.data?.items.find((r) => r.studentId === preset)?.guardianPersonId ?? null) : null);

  const bills = useQueries({ queries: children.map((c) => billsWithLinesQuery(c.studentId)) });
  const accounts = useQueries({ queries: children.map((c) => accountQuery(c.studentId)) });
  const [aheadOpen, setAheadOpen] = useState(false);
  const upcoming = useQueries({ queries: children.map((c) => ({ ...upcomingQuery(c.studentId), enabled: aheadOpen })) });
  /** How many coming months are paid now, by student. */
  const [aheadCounts, setAheadCounts] = useState<Record<string, number>>({});
  const open: OpenBill[] = useMemo(
    () =>
      bills
        .flatMap((b) => b.data?.items ?? [])
        .filter((d) => d.balancePaise > 0 && d.kind !== 'CREDIT_NOTE' && d.status !== 'CANCELLED')
        .map((d) => ({ documentId: d.documentId, number: d.number, studentId: d.studentId, studentName: d.studentName, dueDate: d.dueDate, balancePaise: d.balancePaise, overdue: d.overdue }))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number)),
    [bills],
  );
  const parts = useMemo(() => new Map<string, BillParts>(bills.flatMap((b) => b.data?.items ?? []).map((d) => [d.documentId, { lines: d.lines ?? [], settledPaise: d.totalPaise - d.balancePaise }])), [bills]);
  const billsFailed = bills.some((b) => b.isError);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const ticked = useMemo(() => new Set(open.filter((b) => !unticked.has(b.documentId)).map((b) => b.documentId)), [open, unticked]);
  const dueTicked = open.filter((b) => ticked.has(b.documentId)).reduce((s, b) => s + b.balancePaise, 0);

  const [method, setMethod] = useState<Method>('CASH');
  const [typed, setTyped] = useState<number | null | undefined>(undefined);
  const months: AheadMonth[] = children
    .flatMap((c, n) => (upcoming[n]?.data?.items ?? []).slice(0, aheadCounts[c.studentId] ?? 0).map((m) => ({ studentId: c.studentId, studentName: c.studentName, periodKey: m.periodKey, paise: m.totalPaise })))
    .sort((a, b) => a.periodKey.localeCompare(b.periodKey));
  const aheadTotal = months.reduce((s, m) => s + m.paise, 0);
  const amount = typed === undefined ? dueTicked + aheadTotal : typed;
  const [payer, setPayer] = useState('');
  const [payerOpen, setPayerOpen] = useState(false);
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(todayLocal());
  const [bankId, setBankId] = useState('');
  const [cheque, setCheque] = useState({ number: '', bankName: '', chequeDate: todayLocal() });
  const [result, setResult] = useState<CollectionResultDTO | null>(null);
  const [error, setError] = useState<unknown>(null);
  const key = useRef(newKey());

  const shift = useMyShift(can('finance:cashier:shift'));
  const banks = useBankAccounts();
  const activeBanks = (banks.data ?? []).filter((b) => b.status === 'ACTIVE');
  const bank = bankId || activeBanks.find((b) => b.purpose === 'FEES')?.bankAccountId || activeBanks[0]?.bankAccountId || '';

  const save = useFinanceMutation((vars: { body: Record<string, unknown>; verify: boolean }) => collectApi.create(vars.body, key.current), { quiet: true });
  const verify = useFinanceMutation((vars: { id: string; body: Record<string, unknown> }) => collectApi.verify(vars.id, vars.body), { quiet: true });

  const applyHeld = useFinanceMutation((studentId: string) => collectApi.applyAdvance(studentId), { success: (r) => `${formatMoney(r.appliedPaise)} paid ahead was used.` });

  const plan = breakdown(open, ticked, amount ?? 0);
  const ahead = payAhead(months, plan.advancePaise);
  /** Money a child already has with the school, from an earlier payment. */
  const held = children.flatMap((c, n) => ((accounts[n]?.data?.advancePaise ?? 0) > 0 ? [{ ...c, paise: accounts[n]!.data!.advancePaise, owes: open.some((b) => b.studentId === c.studentId) }] : []));
  const isBank = method === 'UPI' || method === 'NEFT';
  const needsShift = method === 'CASH' && !shift.isLoading && !shift.data;
  const isCheque = method === 'CHEQUE';
  const needs = [
    !amount && 'Amount received',
    isBank && !paidOn && 'Date paid',
    isBank && !reference.trim() && 'Reference (UTR)',
    isCheque && !cheque.number.trim() && 'Cheque number',
    isCheque && !cheque.bankName.trim() && 'Bank',
    isCheque && !cheque.chequeDate && 'Cheque date',
  ];
  const problem = needsShift ? 'Open your shift first. The step is under “How did they pay?”.' : billsFailed ? 'The open bills did not load. Press Try Again above first.' : null;

  const clearAhead = () => {
    setAheadOpen(false);
    setAheadCounts({});
  };
  const reset = () => {
    key.current = newKey();
    setResult(null);
    setError(null);
    setTyped(undefined);
    setReference('');
    setPayer('');
    setPayerOpen(false);
    setUnticked(new Set());
    clearAhead();
    setCheque({ number: '', bankName: '', chequeDate: todayLocal() });
    setChildren([]);
    setGuardianId(null);
    setText('');
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.delete('student');
      n.delete('guardian');
      return n;
    });
  };

  const pick = (row: StudentAccountRowDTO) => {
    setChildren([{ studentId: row.studentId, studentName: row.studentName, className: row.className }]);
    setGuardianId(row.guardianPersonId);
    setTyped(undefined);
    setUnticked(new Set());
    setText('');
  };

  // A second click while the first is still saving does nothing; a retry after a network error reuses the same key, so the server saves once.
  const inFlight = useRef(false);
  const submit = async (andVerify: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    const body: Record<string, unknown> = {
      method,
      amountPaise: amount,
      ...(payer.trim() ? { payerName: payer.trim() } : {}),
      ...(isBank ? { reference: reference.trim(), receivedOn: paidOn, ...(bank ? { bankAccountId: bank } : {}) } : {}),
      ...(method === 'CHEQUE' ? { cheque: { number: cheque.number.trim(), bankName: cheque.bankName.trim(), chequeDate: cheque.chequeDate, ...(payer.trim() ? { payerName: payer.trim() } : {}) } } : {}),
      allocations: [
        ...plan.lines.map((l) => ({ studentId: l.bill.studentId, documentId: l.bill.documentId, amountPaise: l.payPaise })),
        // Paid ahead: one part per child, which the next bill uses by itself.
        ...children.flatMap((c) => {
          const paise = ahead.lines.filter((l) => l.month.studentId === c.studentId).reduce((s, l) => s + l.payPaise, 0);
          return paise > 0 ? [{ studentId: c.studentId, amountPaise: paise, asAdvance: true }] : [];
        }),
      ],
      advanceStudentId: children[0]!.studentId,
    };
    try {
      let res = await save.mutateAsync({ body, verify: andVerify });
      if (andVerify && res.collection.status === 'PENDING_VERIFICATION') {
        try {
          res = await verify.mutateAsync({ id: res.collection.collectionId, body: { amountSeenPaise: res.collection.amountPaise, evidence: { seenOn: todayLocal(), note: 'Checked at the counter' }, ...(bank ? { bankAccountId: bank } : {}) } });
        } catch (e) {
          // The payment IS saved; only the check failed. Say exactly that, so nobody enters it a second time.
          toast.warning(`The payment is saved, but it was not verified: ${messageFor(e)} It is waiting in To Check.`);
        }
      }
      setResult(res);
    } catch (e) {
      setError(e);
    } finally {
      inFlight.current = false;
    }
  };

  if (result) return <PaymentResultCard result={result} onNext={reset} />;

  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{TAKE_PAYMENT_INTRO}</TabIntro>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Who is paying?</CardTitle>
            </CardHeader>
            {children.length === 0 ? (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
                  <Input aria-label="Find a student" className="pl-10" placeholder="Name, admission number, parent name or phone…" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
                </div>
                {q.length >= 2 && (
                  <ul className="mt-2 divide-y divide-line rounded-xl border border-line" aria-label="Students found">
                    {search.isError && <li className="p-3"><ErrorState error={search.error} onRetry={() => void search.refetch()} retrying={search.isFetching} /></li>}
                    {search.isLoading && <li className="p-3"><Skeleton className="h-8" /></li>}
                    {search.data?.items.length === 0 && <li className="p-3 text-sm text-muted">No student matches “{q}”. Try the admission number.</li>}
                    {search.data?.items.slice(0, 8).map((r) => (
                      <li key={r.studentId}>
                        <button type="button" className="flex w-full flex-wrap items-center gap-x-3 px-3 py-2.5 text-left text-sm hover:bg-canvas" onClick={() => pick(r)}>
                          <b>{r.studentName}</b>
                          <span className="text-muted">{[r.admissionNumber, r.className, r.guardianName].filter(Boolean).join(' · ')}</span>
                          <span className="ml-auto">{r.outstandingPaise > 0 ? <>Due <Money paise={r.outstandingPaise} strong /></> : <span className="text-success">Nothing due</span>}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {children.map((c) => (
                    <span key={c.studentId} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-soft px-3 py-1.5 text-sm">
                      <b>{c.studentName}</b> <span className="text-muted">{c.className}</span>
                    </span>
                  ))}
                  <Button size="sm" variant="ghost" onClick={reset}>
                    <X /> Change Student
                  </Button>
                </div>
                {familyOf && (
                  <FamilyStrip
                    guardianPersonId={familyOf}
                    included={children}
                    onAll={(all) => {
                      setTyped(undefined);
                      setChildren([...children, ...all.filter((k) => !children.some((c) => c.studentId === k.studentId))]);
                    }}
                    onToggle={(c) => {
                      setTyped(undefined);
                      setChildren((prev) => (prev.some((p) => p.studentId === c.studentId) ? (prev.length > 1 ? prev.filter((p) => p.studentId !== c.studentId) : prev) : [...prev, c]));
                    }}
                  />
                )}
              </div>
            )}
          </Card>

          {children.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-1.5">
                  Open bills <InfoTip label="About paying bills">{TIP_ALLOCATE}</InfoTip>
                </CardTitle>
              </CardHeader>
              {held.map((h) => (
                <Alert key={h.studentId} tone="info" className="mb-3">
                  {h.studentName} already has <b>{formatMoney(h.paise)}</b> paid ahead.{' '}
                  {h.owes ? (
                    <button type="button" className="font-semibold text-brand underline-offset-4 hover:underline disabled:opacity-60" disabled={applyHeld.isPending} onClick={() => { setTyped(undefined); applyHeld.mutate(h.studentId); }}>
                      Use It For These Bills
                    </button>
                  ) : (
                    'The next bill uses it by itself.'
                  )}
                </Alert>
              ))}
              {bills.some((b) => b.isLoading) ? (
                <Skeleton className="h-20" />
              ) : billsFailed ? (
                <ErrorState error={bills.find((b) => b.isError)?.error} onRetry={() => bills.forEach((b) => b.isError && void b.refetch())} retrying={bills.some((b) => b.isFetching)} />
              ) : open.length === 0 ? (
                <p className="text-sm text-muted">No bills are waiting. You can still pay for coming months below.</p>
              ) : (
                <ul className="divide-y divide-line" aria-label="Open bills">
                  {open.map((b) => (
                    <li key={b.documentId}>
                      <label className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                        <input
                          type="checkbox"
                          className="size-5 accent-[var(--color-brand)]"
                          checked={ticked.has(b.documentId)}
                          onChange={(e) => {
                            setTyped(undefined);
                            setUnticked((prev) => {
                              const n = new Set(prev);
                              if (e.target.checked) n.delete(b.documentId);
                              else n.add(b.documentId);
                              return n;
                            });
                          }}
                          aria-label={`Pay ${b.number}`}
                        />
                        <b>{b.number}</b>
                        {children.length > 1 && <span>{b.studentName}</span>}
                        <span className={b.overdue ? 'font-semibold text-danger' : 'text-muted'}>Due {formatDateOnly(b.dueDate)}{b.overdue ? ' · late' : ''}</span>
                        <Money paise={b.balancePaise} strong className="ml-auto" />
                      </label>
                      <BillLines parts={parts.get(b.documentId)} />
                    </li>
                  ))}
                </ul>
              )}
              <section aria-label="Pay ahead" className="mt-3 border-t border-line pt-3">
                {aheadOpen ? (
                  <>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <h3 className="flex items-center gap-1.5 text-sm font-bold">
                        Coming months <InfoTip label="About paying ahead">{TIP_PAY_AHEAD}</InfoTip>
                      </h3>
                      <Button size="sm" variant="ghost" onClick={() => { setTyped(undefined); clearAhead(); }}>
                        <X /> Don’t Pay Ahead
                      </Button>
                    </div>
                    {upcoming.some((u) => u.isError) ? (
                      <ErrorState error={upcoming.find((u) => u.isError)?.error} onRetry={() => upcoming.forEach((u) => u.isError && void u.refetch())} retrying={upcoming.some((u) => u.isFetching)} />
                    ) : (
                      <PayAheadMonths
                        students={children}
                        upcoming={upcoming.map((u) => u.data)}
                        counts={aheadCounts}
                        onChange={(id, count) => {
                          setTyped(undefined);
                          setAheadCounts({ ...aheadCounts, [id]: count });
                        }}
                      />
                    )}
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setAheadOpen(true)}>
                    <Plus /> Pay For Coming Months
                  </Button>
                )}
              </section>
            </Card>
          )}

          {children.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>How did they pay?</CardTitle>
              </CardHeader>
              <div className="space-y-4">
                <ChoiceCards<Method>
                  label="Payment method"
                  value={method}
                  onChange={(m) => {
                    setMethod(m);
                    setError(null);
                  }}
                  options={[
                    { value: 'CASH', label: 'Cash', hint: 'Receipt at once', Icon: Banknote },
                    { value: 'UPI', label: 'UPI', hint: 'Waits for a check', Icon: Smartphone },
                    { value: 'NEFT', label: 'Bank Transfer', hint: 'Waits for a check', Icon: Building2 },
                    { value: 'CHEQUE', label: 'Cheque', hint: 'Receipt after it clears', Icon: FileCheck2 },
                  ]}
                />
                {needsShift && <OpenShiftStep />}
                <div className="grid gap-3 sm:grid-cols-2">
                  <MoneyField label="Amount received" value={amount} onChange={(v) => setTyped(v)} required hint={aheadTotal > 0 ? `Ticked bills ${formatMoney(dueTicked)} + coming months ${formatMoney(aheadTotal)}` : `Total of the ticked bills: ${formatMoney(dueTicked)}`} />
                  {payerOpen ? (
                    <TextField label="Paid by" value={payer} onChange={(e) => setPayer(e.target.value)} hint="Optional. The parent’s name, for the receipt." maxLength={100} autoFocus />
                  ) : (
                    <Button size="sm" variant="ghost" className="justify-self-start sm:mt-8" onClick={() => setPayerOpen(true)}>
                      <Plus /> Add Payer’s Name (optional)
                    </Button>
                  )}
                </div>
                {isBank && (
                  <>
                    <Alert tone="info">This will wait for verification. The receipt comes after someone sees the money in the bank.</Alert>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <TextField label="Date paid" type="date" required value={paidOn} max={todayLocal()} onChange={(e) => setPaidOn(e.target.value)} />
                      <TextField label="Reference (UTR)" required value={reference} onChange={(e) => setReference(e.target.value)} hint="From the parent’s payment screen." maxLength={60} />
                      <ComboboxField label="Into bank account" required value={bank} onChange={setBankId} searchPlaceholder="Search accounts…" options={activeBanks.map((b) => ({ value: b.bankAccountId, label: b.label, hint: b.accountNumberMasked }))} />
                    </div>
                  </>
                )}
                {method === 'CHEQUE' && (
                  <>
                    <Alert tone="info">A receipt is made only after the cheque clears. Until then the family gets an acknowledgement.</Alert>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <TextField label="Cheque number" required value={cheque.number} onChange={(e) => setCheque({ ...cheque, number: e.target.value })} maxLength={20} />
                      <TextField label="Bank" required value={cheque.bankName} onChange={(e) => setCheque({ ...cheque, bankName: e.target.value })} hint="Example: HDFC Bank" maxLength={80} />
                      <TextField label="Cheque date" type="date" required value={cheque.chequeDate} onChange={(e) => setCheque({ ...cheque, chequeDate: e.target.value })} />
                    </div>
                  </>
                )}
              </div>
            </Card>
          )}
        </div>

        {children.length > 0 && (
          <aside aria-label="Where the money goes" className="h-fit space-y-3 rounded-card border border-line bg-white p-4 shadow-card lg:sticky lg:top-24">
            <h2 className="text-base font-bold">Where the money goes</h2>
            {plan.lines.length === 0 && plan.advancePaise === 0 ? (
              <p className="text-sm text-muted">Enter an amount to see which bills it pays.</p>
            ) : (
              <ul className="space-y-1.5 text-sm" aria-label="Breakdown" aria-live="polite">
                {plan.lines.map((l) => (
                  <li key={l.bill.documentId} className="flex justify-between gap-3">
                    <span>
                      {l.bill.number}
                      {children.length > 1 && <span className="text-muted"> · {l.bill.studentName.split(' ')[0]}</span>}
                      {l.payPaise < l.bill.balancePaise && <span className="text-muted"> (part)</span>}
                    </span>
                    <Money paise={l.payPaise} />
                  </li>
                ))}
                {ahead.lines.map((l) => (
                  <li key={`${l.month.studentId}-${l.month.periodKey}`} className="flex justify-between gap-3">
                    <span>
                      {formatMonth(l.month.periodKey)} <span className="text-muted">· paid ahead{children.length > 1 && ` · ${l.month.studentName.split(' ')[0]}`}{l.payPaise < l.month.paise && ' (part)'}</span>
                    </span>
                    <Money paise={l.payPaise} />
                  </li>
                ))}
              </ul>
            )}
            {ahead.advancePaise > 0 && (
              <p className="flex items-start gap-1 rounded-lg bg-brand-soft px-3 py-2 text-sm" data-testid="advance-note">
                {formatMoney(ahead.advancePaise)} will be kept as advance. <InfoTip label="About advance">{TIP_ADVANCE}</InfoTip>
              </p>
            )}
            <p className="flex justify-between border-t border-line pt-2 text-[15px] font-bold">
              <span>Total</span>
              <span>{formatMoney(amount ?? 0)}</span>
            </p>
            {error !== null && <ErrorBanner error={error} />}
            <SaveButton className="w-full" needs={needs} problem={problem} loading={save.isPending && !verify.isPending} loadingText="Saving…" onClick={() => void submit(false)}>
              Save Payment
            </SaveButton>
            {isBank && (
              <Can permission="finance:collection:verify">
                <SaveButton className="w-full" variant="outline" needs={needs} problem={problem} disabled={save.isPending} loading={verify.isPending} loadingText="Checking…" onClick={() => void submit(true)}>
                  Save And Verify
                </SaveButton>
                <p className="text-xs text-muted">Use Save And Verify only if you can see this money in the bank right now.</p>
              </Can>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
