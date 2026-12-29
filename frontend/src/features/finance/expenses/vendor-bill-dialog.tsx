import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ComboboxField, TextField } from '@/components/ui/field';
import { MoneyField } from '@/components/finance/money';
import { Modal } from '@/components/sv/modal';
import { SaveButton } from '@/components/sv/save-button';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { todayLocal } from '@/lib/format';
import { bpsToPercentText, formatMoney, percentTextToBps } from '@/lib/money';
import { useStudentContext } from '../../students/context';
import { useFinanceMutation } from '../api';
import { ErrorBanner } from '../error-banner';
import { spendApi, useExpenseCategories, useVendors } from '../ops-api';

/** A bill the vendor reported to the government that is not in our books: what the form already knows about it. */
export interface MissingBill {
  vendorGstin: string;
  vendorName: string | null;
  number: string;
  date: string;
  taxableValuePaise: number;
  taxPaise: number;
  /** Why it can't be added from here right now, such as the wrong campus in the bar. */
  problem?: string | null;
}

const USUAL_RATES = [25, 300, 500, 1200, 1800, 2800, 4000];
/** The government file has amounts, not a rate. Rounding can move the answer a little, so a usual rate that is near wins. */
function rateOf(b: MissingBill): number {
  const bps = b.taxableValuePaise > 0 ? Math.round((b.taxPaise * 10_000) / b.taxableValuePaise) : 0;
  return USUAL_RATES.find((r) => Math.abs(r - bps) <= 5) ?? bps;
}

/** The vendor of a missing bill is not in our list: one press adds it, with the GST number and state from the government file. */
function AddVendor({ missing, onAdded }: { missing: MissingBill; onAdded: (vendorId: string) => void }) {
  const { can } = useAuth();
  const [name, setName] = useState(missing.vendorName ?? '');
  const add = useFinanceMutation(() => spendApi.createVendor({ name: name.trim(), gstin: missing.vendorGstin, stateCode: missing.vendorGstin.slice(0, 2) }), { quiet: true, success: 'Vendor added.' });
  return (
    <section aria-label="New vendor" className="space-y-2 rounded-xl border border-line p-3">
      <p className="text-sm">
        No vendor has the GST number <b>{missing.vendorGstin}</b> yet. {can('finance:vendor:manage') ? 'Add it first.' : 'Ask someone who looks after vendors to add it.'}
      </p>
      {can('finance:vendor:manage') && (
        <div className="flex flex-wrap items-end gap-3">
          <TextField label="New vendor’s name" required value={name} onChange={(e) => setName(e.target.value)} containerClassName="w-72" maxLength={100} />
          <SaveButton size="sm" className="mb-1" noteClassName="sm:mr-0" needs={[!name.trim() && 'New vendor’s name']} loading={add.isPending} loadingText="Adding…" onClick={() => add.mutate(undefined, { onSuccess: (v) => onAdded(v.vendorId) })}>
            Add Vendor
          </SaveButton>
        </div>
      )}
      {add.error && <ErrorBanner error={add.error} />}
    </section>
  );
}

/** A vendor's bill that is paid later. From the GST page it opens filled in with what the vendor reported (`missing`). */
export function VendorBillDialog({ missing, onClose }: { missing?: MissingBill; onClose: () => void }) {
  const ctx = useStudentContext();
  const vendors = useVendors();
  const categories = useExpenseCategories();
  const [pickedVendor, setVendorId] = useState('');
  const known = missing && vendors.data?.find((v) => v.status === 'ACTIVE' && v.gstin === missing.vendorGstin);
  const vendorId = pickedVendor || known?.vendorId || '';
  const [number, setNumber] = useState(missing?.number ?? '');
  const [date, setDate] = useState(missing?.date ?? todayLocal());
  const [due, setDue] = useState(todayLocal());
  const [lines, setLines] = useState([{ description: '', categoryId: '', amount: missing?.taxableValuePaise ?? null, rate: missing ? bpsToPercentText(rateOf(missing)) : '0' }]);
  const save = useFinanceMutation((body: Record<string, unknown>) => spendApi.createBill(body), { quiet: true, success: (b) => (b.needsApproval ? `Bill ${b.number} saved. It waits for approval.` : `Bill ${b.number} saved.`) });
  const badRate = (rate: string) => {
    const bps = rate.trim() === '' ? 0 : percentTextToBps(rate);
    return bps === null || bps < 0 || bps > 10_000;
  };
  const dueError = due && date && due < date ? 'This is before the bill date.' : undefined;
  const taxPaise = lines.reduce((s, l) => s + Math.round(((l.amount ?? 0) * (percentTextToBps(l.rate) ?? 0)) / 10000), 0);
  const total = lines.reduce((s, l) => s + (l.amount ?? 0), taxPaise);
  const closed = missing && save.error instanceof ApiError && save.error.code === 'PERIOD_CLOSED';
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={missing ? 'Add the missing bill' : 'New vendor bill'}
      description={missing ? 'Filled in from the government file. Compare it with the paper bill before you save.' : 'A bill the school must pay later.'}
      className="max-w-3xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <SaveButton
            needs={[!vendorId && 'Vendor', !number.trim() && 'Their bill number', !date && 'Bill date', !due && 'Pay by', !ctx.locationId && 'A campus', lines.some((l) => !l.description.trim() || !l.categoryId || !l.amount) && 'What, category and amount on every line']}
            problem={missing?.problem || (dueError ? 'The “Pay by” date is before the bill date.' : lines.some((l) => badRate(l.rate)) && 'Enter GST % as a number, such as 18.')}
            loading={save.isPending}
            loadingText="Saving…"
            onClick={() => save.mutate({ vendorId, vendorBillNumber: number.trim(), date, dueDate: due, locationId: ctx.locationId, lines: lines.map((l) => ({ description: l.description.trim(), categoryId: l.categoryId, taxableValuePaise: l.amount, gstRateBps: percentTextToBps(l.rate) ?? 0 })) }, { onSuccess: onClose })}
          >
            Save Bill of {formatMoney(total)}
          </SaveButton>
        </>
      }
    >
      <div className="space-y-3">
        {missing?.problem && <Alert tone="warning">{missing.problem}</Alert>}
        {missing && vendors.data && !vendorId && <AddVendor missing={missing} onAdded={setVendorId} />}
        <div className="grid gap-3 sm:grid-cols-4">
          <ComboboxField label="Vendor" required value={vendorId} onChange={setVendorId} placeholder="Choose…" searchPlaceholder="Search vendors…" options={(vendors.data ?? []).filter((v) => v.status === 'ACTIVE').map((v) => ({ value: v.vendorId, label: v.name }))} />
          <TextField label="Their bill number" required value={number} onChange={(e) => setNumber(e.target.value)} maxLength={40} />
          <TextField label="Bill date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          <TextField label="Pay by" type="date" required value={due} onChange={(e) => setDue(e.target.value)} error={dueError} />
        </div>
        {lines.map((l, i) => (
          <div key={i} className="grid gap-2 rounded-xl border border-line p-2 items-start sm:grid-cols-[1fr_190px_130px_90px_36px]">
            <TextField label="What" required value={l.description} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} maxLength={120} />
            <ComboboxField label="Category" required value={l.categoryId} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, categoryId: v } : x)))} placeholder="Choose…" searchPlaceholder="Search…" options={(categories.data ?? []).filter((c) => c.status === 'ACTIVE').map((c) => ({ value: c.categoryId, label: c.name }))} />
            <MoneyField label="Amount" required value={l.amount} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, amount: v } : x)))} />
            <TextField label="GST %" value={l.rate} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, rate: e.target.value } : x)))} inputMode="decimal" error={badRate(l.rate) ? 'A number' : undefined} />
            {lines.length > 1 && (
              <Button size="icon-sm" variant="ghost" className="sm:mt-7" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>
                <X />
              </Button>
            )}
          </div>
        ))}
        <Button size="sm" variant="ghost" onClick={() => setLines([...lines, { description: '', categoryId: '', amount: null, rate: '0' }])}>
          <Plus /> Add Line
        </Button>
        {missing && Math.abs(taxPaise - missing.taxPaise) > 100 && (
          <Alert tone="warning">
            The vendor reported {formatMoney(missing.taxPaise)} GST. This bill has {formatMoney(taxPaise)}. If the paper bill has more than one GST rate, add a line for each.
          </Alert>
        )}
        {save.error && <ErrorBanner error={save.error} />}
        {closed && <p className="text-sm">The books of that month are closed. Change the bill date to a day in an open month of the same year. It is still found in the government file, by its number.</p>}
      </div>
    </Modal>
  );
}
