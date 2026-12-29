import { useState } from 'react';
import { Link } from 'react-router';
import { CircleCheck, Hourglass } from 'lucide-react';
import type { ExpenseDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { MoneyField } from '@/components/finance/money';
import { formatMoney, percentTextToBps } from '@/lib/money';
import { todayLocal } from '@/lib/format';
import { SaveButton } from '@/components/sv/save-button';
import { messageFor } from '@/lib/errors';
import { useStudentContext } from '../../students/context';
import { useBankAccounts, useCashAccounts, useFinanceMutation } from '../api';
import { ChoiceCards } from '../collect/shared';
import { ErrorBanner } from '../error-banner';
import { useGstPreview } from '../../gst/api';
import { TIP_ITC } from '../../gst/help-copy';
import { EXPENSE_MODE_LABELS } from '../help-copy';
import { spendApi, useExpenseCategories, useVendors } from '../ops-api';

type Itc = 'ELIGIBLE' | 'NOT_ELIGIBLE' | 'NEEDS_REVIEW';

/**
 * Add Expense: one fast panel. Amount → Category → Date → Vendor → Receipt photo. The legal entity, campus, month and account are
 * filled in for you. Tax lines appear only when the purchase has GST, with the ITC choice.
 */
export function ExpensePanel() {
  const ctx = useStudentContext();
  const categories = useExpenseCategories();
  const vendors = useVendors();
  const banks = useBankAccounts();
  const cash = useCashAccounts();
  const [amount, setAmount] = useState<number | null>(null);
  const [categoryId, setCategoryId] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [vendorId, setVendorId] = useState('');
  const [description, setDescription] = useState('');
  const [mode, setMode] = useState<'BANK' | 'CASH'>('BANK');
  const [from, setFrom] = useState('');
  const [gst, setGst] = useState(false);
  const [rate, setRate] = useState('18');
  const [itc, setItc] = useState<Itc>('NEEDS_REVIEW');
  const [billNumber, setBillNumber] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [saved, setSaved] = useState<ExpenseDTO | null>(null);
  const [photoError, setPhotoError] = useState<unknown>(null);
  const save = useFinanceMutation((body: Record<string, unknown>) => spendApi.createExpense(body), { quiet: true });
  const attach = useFinanceMutation(
    (v: { expenseId: string; file: File }) => {
      const form = new FormData();
      form.append('file', v.file);
      return spendApi.attachEvidence(v.expenseId, form);
    },
    { quiet: true },
  );
  /** The expense is saved by now. A photo that fails to upload is said out loud, with a way to send it again. */
  const sendPhoto = async (expense: ExpenseDTO, file: File) => {
    setPhotoError(null);
    try {
      setSaved(await attach.mutateAsync({ expenseId: expense.expenseId, file }));
    } catch (e) {
      setPhotoError(e);
    }
  };

  const category = categories.data?.find((c) => c.categoryId === categoryId);
  const activeBanks = (banks.data ?? []).filter((b) => b.status === 'ACTIVE');
  const activeCash = (cash.data ?? []).filter((c) => c.status === 'ACTIVE');
  const account = from || (mode === 'BANK' ? activeBanks.find((b) => b.purpose === 'OPERATING')?.bankAccountId ?? activeBanks[0]?.bankAccountId : activeCash[0]?.cashAccountId) || '';
  const typedBps = percentTextToBps(rate);
  const rateError = gst && (typedBps === null || typedBps < 0 || typedBps > 10_000) ? 'Enter a number, such as 18.' : undefined;
  const bps = gst && !rateError ? (typedBps ?? 0) : 0;
  const taxPaise = amount ? Math.round((amount * bps) / 10000) : 0;
  // Only a campus with a GST number can claim. Any amount gives the same answer, so typing the amount asks nothing new.
  const answer = useGstPreview(gst && ctx.locationId && date ? { source: 'PURCHASE', date, locationId: ctx.locationId, rateBps: 1800, amountPaise: 100_00 } : null);
  const canClaim = !(answer.data && answer.data.gstin === null);
  const vendor = vendors.data?.find((v) => v.vendorId === vendorId);
  const claiming = gst && canClaim && itc === 'ELIGIBLE';
  const noAccount = mode === 'BANK' ? banks.data && activeBanks.length === 0 : cash.data && activeCash.length === 0;

  const reset = () => {
    setSaved(null);
    setAmount(null);
    setDescription('');
    setVendorId('');
    setGst(false);
    setPhoto(null);
    setPhotoError(null);
    setItc('NEEDS_REVIEW');
    setBillNumber('');
  };
  const submit = () =>
    save.mutate(
      {
        categoryId,
        taxableValuePaise: amount,
        date,
        description: description.trim() || category?.name || 'Expense',
        ...(vendorId ? { vendorId } : {}),
        locationId: ctx.locationId,
        paymentMode: mode,
        ...(mode === 'BANK' ? { bankAccountId: account } : { cashAccountId: account }),
        gstRateBps: bps,
        ...(gst && billNumber.trim() ? { vendorBillNumber: billNumber.trim() } : {}),
        ...(gst && canClaim ? { itcStatus: itc } : {}),
      },
      {
        onSuccess: (e) => {
          setSaved(e);
          if (photo) void sendPhoto(e, photo);
        },
      },
    );

  if (saved)
    return (
      <Card aria-label="Expense saved">
        {saved.needsApproval && !saved.approved ? (
          <Alert tone="warning" title={`${saved.number} · Waiting for approval`}>
            <span className="flex items-start gap-1.5">
              <Hourglass className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> {formatMoney(saved.totalPaise)} is over the limit, so a different person must approve it before it is booked.
            </span>
          </Alert>
        ) : saved.waitingForItc ? (
          <Alert tone="warning" title={`${saved.number} · Waiting for a tax decision`}>
            Someone must decide whether to claim the GST before this is booked.{' '}
            <Link to={`/finance/gst?tab=purchases&month=${saved.date.slice(0, 7)}`} className="font-semibold text-brand underline-offset-4 hover:underline">
              Open GST Purchases
            </Link>
          </Alert>
        ) : (
          <Alert tone="success" title={`${saved.number} is booked`}>
            <span className="flex items-start gap-1.5">
              <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> {formatMoney(saved.totalPaise)} for {saved.categoryName}.
            </span>
          </Alert>
        )}
        {attach.isPending && <p className="mt-2 text-sm text-muted">Uploading the receipt photo…</p>}
        {photoError !== null && photo && (
          <Alert tone="warning" className="mt-2" title="The receipt photo did not upload">
            The expense is saved without it. {messageFor(photoError)}{' '}
            <button type="button" className="font-semibold text-brand underline-offset-4 hover:underline" onClick={() => void sendPhoto(saved, photo)}>
              Send The Photo Again
            </button>
          </Alert>
        )}
        <Button className="mt-3" disabled={attach.isPending} onClick={reset}>
          Add Another
        </Button>
      </Card>
    );

  return (
    <Card aria-label="Add expense">
      <CardHeader>
        <CardTitle>Add an expense</CardTitle>
      </CardHeader>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <MoneyField label="Amount" required value={amount} onChange={setAmount} hint={gst ? 'Before GST.' : undefined} />
          <ComboboxField
            label="Category"
            required
            value={categoryId}
            onChange={setCategoryId}
            placeholder="Choose…"
            searchPlaceholder="Search categories…"
            options={(categories.data ?? []).filter((c) => c.status === 'ACTIVE').map((c) => ({ value: c.categoryId, label: c.name, hint: c.accountName ?? undefined }))}
          />
          <TextField label="Date" type="date" required value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} />
          <ComboboxField label="Vendor" value={vendorId} onChange={setVendorId} placeholder="No vendor" searchPlaceholder="Search vendors…" options={[{ value: '', label: 'No vendor' }, ...(vendors.data ?? []).filter((v) => v.status === 'ACTIVE').map((v) => ({ value: v.vendorId, label: v.name, hint: v.gstin ?? undefined }))]} hint="Optional." />
          <TextField label="What for?" value={description} onChange={(e) => setDescription(e.target.value)} hint="Optional. Example: Electricity bill October." maxLength={150} />
          <div className="space-y-1.5">
            <label htmlFor="expense-photo" className="text-sm font-semibold text-ink">
              Receipt photo
            </label>
            <input id="expense-photo" type="file" accept="image/*,application/pdf" capture="environment" className="block w-full text-sm" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
            <p className="text-[13px] text-muted">Optional. A photo of the bill or receipt.</p>
          </div>
        </div>
        <ChoiceCards<'BANK' | 'CASH'>
          label="How was it paid?"
          value={mode}
          onChange={(m) => {
            setMode(m);
            setFrom('');
          }}
          className="sm:grid-cols-2"
          // "Not paid yet" is a vendor bill: it has a due date and can be paid in parts, so it lives in Vendors & Bills.
          options={(['BANK', 'CASH'] as const).map((m) => ({ value: m, label: EXPENSE_MODE_LABELS[m]! }))}
        />
        <p className="-mt-1 text-[13px] text-muted">
          Will the school pay it later?{' '}
          <Link to="/finance/expenses?tab=vendors" className="font-semibold text-brand hover:underline">
            Add it as a vendor bill
          </Link>{' '}
          instead, so it can be paid when it is due.
        </p>
        {noAccount ? (
          <Alert tone="warning">
            There is no {mode === 'BANK' ? 'bank account' : 'cash box'} yet.{' '}
            <Link to="/finance/settings?tab=bank" className="font-semibold text-brand underline-offset-4 hover:underline">
              Open Bank & Cash
            </Link>
          </Alert>
        ) : (
          <ComboboxField
            label={mode === 'BANK' ? 'Bank account' : 'Cash box'}
            required
            value={account}
            onChange={setFrom}
            searchPlaceholder="Search…"
            options={mode === 'BANK' ? activeBanks.map((b) => ({ value: b.bankAccountId, label: b.label, hint: b.accountNumberMasked })) : activeCash.map((c) => ({ value: c.cashAccountId, label: c.label }))}
            containerClassName="max-w-sm"
          />
        )}
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="size-5 accent-[var(--color-brand)]" checked={gst} onChange={(e) => setGst(e.target.checked)} />
          This bill has GST
        </label>
        {gst && (
          <section aria-label="GST on this purchase" className="space-y-3 rounded-xl border border-line p-3">
            <div className="flex flex-wrap items-end gap-3">
              <TextField label="GST rate %" required value={rate} onChange={(e) => setRate(e.target.value)} containerClassName="w-40" inputMode="decimal" error={rateError} />
              <TextField label="Vendor’s bill number" required={claiming} value={billNumber} onChange={(e) => setBillNumber(e.target.value)} containerClassName="w-56" maxLength={40} />
              <p className="pb-2 text-sm">
                GST {formatMoney(taxPaise)} · total {formatMoney((amount ?? 0) + taxPaise)}
              </p>
            </div>
            {canClaim ? (
              <>
                <p className="flex items-center gap-1 text-sm font-semibold">
                  Claim this GST back? <InfoTip label="About ITC">{TIP_ITC}</InfoTip>
                </p>
                <ChoiceCards<Itc>
                  label="ITC choice"
                  value={itc}
                  onChange={setItc}
                  className="sm:grid-cols-3"
                  options={[
                    { value: 'ELIGIBLE', label: 'Claim', hint: 'Set off against GST owed' },
                    { value: 'NOT_ELIGIBLE', label: 'Don’t Claim', hint: 'Added to the cost' },
                    { value: 'NEEDS_REVIEW', label: 'Decide Later', hint: 'Waits for the accountant' },
                  ]}
                />
              </>
            ) : (
              <p className="text-sm">The school has no GST number for this campus. GST is added to the cost.</p>
            )}
          </section>
        )}
        {!ctx.locationId && <Alert tone="warning">Choose a campus in the bar at the top first.</Alert>}
        {save.error && <ErrorBanner error={save.error} />}
        <div className="flex flex-wrap items-center gap-3">
          <SaveButton
            noteClassName="sm:mr-0"
            needs={[!amount && 'Amount', !categoryId && 'Category', !date && 'Date', !ctx.locationId && 'A campus', !account && (mode === 'BANK' ? 'Bank account' : 'Cash box'), claiming && !vendorId && 'Vendor', claiming && !billNumber.trim() && 'Vendor’s bill number']}
            problem={rateError ? `GST rate: ${rateError}` : claiming && !vendor?.gstin ? `${vendor?.name ?? 'This vendor'} has no GSTIN, so this GST can’t be claimed. Add the GSTIN to the vendor, or choose Don’t Claim.` : date > todayLocal() ? 'The date is in the future.' : null}
            loading={save.isPending}
            loadingText="Saving…"
            onClick={submit}
          >
            Save Expense
          </SaveButton>
        </div>
      </div>
    </Card>
  );
}
