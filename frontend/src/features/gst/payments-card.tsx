import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { SaveButton } from '@/components/sv/save-button';
import { Money, MoneyField } from '@/components/finance/money';
import { useAuth } from '@/lib/auth';
import { formatDateOnly, todayLocal } from '@/lib/format';
import { useBankAccounts, useFinanceMutation } from '../finance/api';
import { ErrorBanner } from '../finance/error-banner';
import { spendApi, useGstPayments } from '../finance/ops-api';

/** Tax paid to the government, and GST set off with credit, for one month. For the people who manage tax. */
export function GstPaymentsCard({ month }: { month: string }) {
  const { can } = useAuth();
  const list = useGstPayments(month, can('finance:tax:manage'));
  const banks = useBankAccounts();
  const [f, setF] = useState({ kind: 'PAY_LIABILITY', head: 'CGST', bankAccountId: '', challanRef: '', paidOn: todayLocal() });
  const [amount, setAmount] = useState<number | null>(null);
  const save = useFinanceMutation((body: Record<string, unknown>) => spendApi.createGstPayment(body), { success: 'GST payment recorded.', quiet: true });
  const [adding, setAdding] = useState(false);
  const pay = f.kind === 'PAY_LIABILITY';
  return (
    <Card aria-label="GST payments">
      <CardHeader>
        <HelpHeading title="GST payments" help={<p>The tax of a return is recorded on the return itself, under <b>Returns</b>, and shows here too. Use this card only for a payment that has no return here.</p>} />
        {!adding && (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus /> Record GST Payment
          </Button>
        )}
      </CardHeader>
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />}
      {list.data && list.data.length === 0 && !adding && <p className="text-sm text-muted">No GST payments for this month.</p>}
      {(list.data ?? []).length > 0 && (
        <ul className="mb-3 divide-y divide-line text-sm">
          {list.data!.map((p) => (
            <li key={p.paymentId} className="flex flex-wrap gap-x-3 py-1.5">
              <b>{p.head ?? (p.kind === 'INTEREST' ? 'Interest' : 'Late fee')}</b>
              <span className="flex-1 text-muted">
                {p.kind === 'USE_ITC' ? `Set off with ${p.creditHead && p.creditHead !== p.head ? `${p.creditHead} ` : ''}ITC` : 'Paid'} · {formatDateOnly(p.paidOn)}
                {p.challanRef ? ` · challan ${p.challanRef}` : ''}
              </span>
              <Money paise={p.amountPaise} strong />
            </li>
          ))}
        </ul>
      )}
      {adding && (
      <>
      <div className="grid gap-3 sm:grid-cols-3">
        <ComboboxField
          label="What"
          required
          value={f.kind}
          onChange={(v) => setF({ ...f, kind: v })}
          searchPlaceholder="Search…"
          options={[
            { value: 'PAY_LIABILITY', label: 'Tax paid to the government' },
            { value: 'USE_ITC', label: 'Set off with claimed ITC' },
          ]}
        />
        <ComboboxField label="Tax" required value={f.head} onChange={(v) => setF({ ...f, head: v })} searchPlaceholder="Search…" options={['CGST', 'SGST', 'IGST'].map((h) => ({ value: h, label: h }))} />
        <MoneyField label="Amount" required value={amount} onChange={setAmount} />
        {pay && <ComboboxField label="Paid from" required value={f.bankAccountId} onChange={(v) => setF({ ...f, bankAccountId: v })} placeholder="Choose…" searchPlaceholder="Search accounts…" options={(banks.data ?? []).filter((b) => b.status === 'ACTIVE').map((b) => ({ value: b.bankAccountId, label: b.label, hint: b.accountNumberMasked }))} />}
        {pay && <TextField label="Challan number" value={f.challanRef} onChange={(e) => setF({ ...f, challanRef: e.target.value })} maxLength={60} />}
        <TextField label="Date" required type="date" value={f.paidOn} max={todayLocal()} onChange={(e) => setF({ ...f, paidOn: e.target.value })} />
      </div>
      {save.error && <ErrorBanner error={save.error} className="mt-2" />}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <SaveButton
          size="sm"
          noteClassName="sm:mr-0"
          needs={[!amount && 'Amount', pay && !f.bankAccountId && 'Paid from', !f.paidOn && 'Date']}
          loading={save.isPending}
          loadingText="Saving…"
          onClick={() => save.mutate({ month, kind: f.kind, head: f.head, amountPaise: amount, paidOn: f.paidOn, ...(pay ? { bankAccountId: f.bankAccountId, ...(f.challanRef.trim() ? { challanRef: f.challanRef.trim() } : {}) } : {}) }, { onSuccess: () => { setAmount(null); setF((old) => ({ ...old, challanRef: '' })); setAdding(false); } })}
        >
          Record Payment
        </SaveButton>
        <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
          Cancel
        </Button>
      </div>
      </>
      )}
    </Card>
  );
}
