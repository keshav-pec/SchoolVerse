import { useState } from 'react';
import { Pencil, Percent, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { TAX_CATEGORIES, TAX_EXAMPLE_NOTE, type AddGstRateDTO, type TaxCategory, type TaxCodeDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { Can } from '@/components/sv/can';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { SaveButton } from '@/components/sv/save-button';
import { FinanceStatusPill } from '@/components/finance/status-pill';
import { ApiError } from '@/lib/api';
import { formatDateOnly, todayLocal } from '@/lib/format';
import { bpsToPercentText, percentTextToBps } from '@/lib/money';
import { financeApi, useFinanceMutation, useTaxCodes } from '../finance/api';
import { ErrorBanner } from '../finance/error-banner';
import { gstApi } from './api';
import { TAX_CATEGORY_LABELS, TIP_HSN, TIP_TAX_CODE, TIP_TAX_KINDS } from './help-copy';

/** "GST 12%" → "GST_12". Suggested, and still free to change. */
const codeFrom = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
const rateProblem = (text: string, bps: number | null) => (text.trim() !== '' && !(bps !== null && bps > 0 && bps <= 10_000) ? 'Enter a number above 0, such as 18.' : undefined);

function TaxCodeForm({ code, onClose }: { code: TaxCodeDTO | null; onClose: () => void }) {
  const [name, setName] = useState(code?.name ?? '');
  const [typedCode, setTypedCode] = useState<string | null>(code?.code ?? null);
  const short = typedCode ?? codeFrom(name);
  const [category, setCategory] = useState<TaxCategory>(code?.category ?? 'TAXABLE');
  const [rate, setRate] = useState('');
  const [hsn, setHsn] = useState(code?.hsnSac ?? '');
  const [unit, setUnit] = useState(code?.unit ?? '');
  const [reason, setReason] = useState(code?.reason ?? '');
  const [education, setEducation] = useState(code?.educationExemption ?? false);
  const taxable = category === 'TAXABLE';
  const goods = hsn.trim() !== '' && !hsn.trim().startsWith('99');
  const bps = taxable ? percentTextToBps(rate) : 0;
  const save = useFinanceMutation(
    () => {
      const details = { name: name.trim(), hsnSac: hsn.trim() || null, unit: (goods && unit.trim()) || null, reason: reason.trim() || null, ...(category === 'EXEMPT' ? { educationExemption: education } : {}) };
      return code ? financeApi.updateTaxCode(code.taxCodeId, details) : financeApi.createTaxCode({ code: short.trim(), category, rateBps: bps ?? 0, ...details });
    },
    { success: code ? 'Tax code saved.' : 'Tax code added.', quiet: true },
  );
  const codeError = !code && short.trim() !== '' && !/^[A-Z0-9_]{2,24}$/.test(short.trim()) ? 'Use 2 to 24 letters, numbers or underscores, with no spaces.' : undefined;
  const hsnError = hsn.trim() !== '' && !/^[0-9]{4,8}$/.test(hsn.trim()) ? 'Use 4 to 8 numbers.' : undefined;
  const rateError = code || !taxable ? undefined : rateProblem(rate, bps);
  const fields = save.error instanceof ApiError ? save.error.fieldErrors : {};
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={code ? `Edit ${code.name}` : 'Add a tax code'}
      description="Confirm the right code with your accountant."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <SaveButton
            needs={[!name.trim() && 'Name', !code && !short.trim() && 'Short code', !code && taxable && !rate.trim() && 'Tax rate (%)']}
            problem={codeError ? `Short code: ${codeError}` : rateError ? `Tax rate: ${rateError}` : hsnError ? `HSN / SAC code: ${hsnError}` : null}
            loading={save.isPending}
            loadingText="Saving…"
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
          >
            {code ? 'Save Changes' : 'Add Tax Code'}
          </SaveButton>
        </>
      }
    >
      <div className="space-y-3">
        <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} hint="Example: GST 12%." maxLength={100} />
        {!code && (
          <>
            <TextField label="Short code" required value={short} onChange={(e) => setTypedCode(e.target.value.toUpperCase())} hint="Filled in from the name. You can change it." maxLength={24} error={codeError ?? fields.code} />
            <ComboboxField label="Kind" required labelAside={<InfoTip label="About the kinds of tax">{TIP_TAX_KINDS}</InfoTip>} value={category} onChange={(v) => setCategory(v as TaxCategory)} options={TAX_CATEGORIES.map((c) => ({ value: c, label: TAX_CATEGORY_LABELS[c] ?? c }))} searchPlaceholder="Search…" />
            {taxable && <TextField label="Tax rate (%)" required value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" hint="Example: 18 for 18%." error={rateError} />}
          </>
        )}
        <TextField label="HSN / SAC code" labelAside={<InfoTip label="About HSN and SAC codes">{TIP_HSN}</InfoTip>} value={hsn} onChange={(e) => setHsn(e.target.value)} hint={taxable ? 'Printed on bills with GST. Example: 6203 for uniforms.' : 'Optional.'} inputMode="numeric" maxLength={8} error={hsnError ?? fields.hsnSac} />
        {goods && <TextField label="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} hint="Optional. How it is counted. Example: Pieces." maxLength={20} error={fields.unit} />}
        <TextField label="Legal reference" value={reason} onChange={(e) => setReason(e.target.value)} hint="Optional. For the accountant, such as the notification number." maxLength={200} />
        {category === 'EXEMPT' && (
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-5 accent-[var(--color-brand)]" checked={education} onChange={(e) => setEducation(e.target.checked)} />
            <span>
              <b>This is the education exemption</b>
              <span className="block text-[13px] text-muted">Only a recognised school may use it.</span>
            </span>
          </label>
        )}
        {save.error && !['code', 'hsnSac', 'unit'].some((k) => fields[k]) && <ErrorBanner error={save.error} />}
      </div>
    </Modal>
  );
}

/** A new rate from a date. First it says what will change, and only then can it be saved. */
function ChangeRate({ code, onClose }: { code: TaxCodeDTO; onClose: () => void }) {
  const [rate, setRate] = useState('');
  const [date, setDate] = useState('');
  const [preview, setPreview] = useState<AddGstRateDTO | null>(null);
  const bps = percentTextToBps(rate);
  const rateError = rateProblem(rate, bps);
  const send = useFinanceMutation((check: boolean) => gstApi.addRate(code.taxCodeId, { rateBps: bps!, effectiveFrom: date, preview: check }), { quiet: true });
  const fields = send.error instanceof ApiError ? send.error.fieldErrors : {};
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Change the rate of ${code.name}`}
      description={`Today it is ${bpsToPercentText(code.rateBps)}%.`}
      footer={
        preview ? (
          <>
            <Button variant="outline" onClick={() => setPreview(null)}>
              Back
            </Button>
            <Button loading={send.isPending} loadingText="Saving…" onClick={() => send.mutate(false, { onSuccess: () => { toast.success('New rate saved.'); onClose(); } })}>
              Save New Rate
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <SaveButton needs={[!rate.trim() && 'New rate (%)', !date && 'Starts on']} problem={rateError && `New rate: ${rateError}`} loading={send.isPending} loadingText="Checking…" onClick={() => send.mutate(true, { onSuccess: setPreview })}>
              See What Changes
            </SaveButton>
          </>
        )
      }
    >
      {preview ? (
        <div className="space-y-3 text-sm" aria-live="polite">
          <p className="text-base font-semibold">
            {bpsToPercentText(bps!)}% from {formatDateOnly(date)}
          </p>
          {preview.affected.length > 0 ? (
            <div>
              <p>These will use the new rate:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 font-semibold" aria-label="What uses this tax code">
                {preview.affected.map((a) => (
                  <li key={a.id}>{a.label}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p>Nothing uses this tax code yet.</p>
          )}
          <p className="text-muted">Bills already issued stay as they are. A bill dated before that day still uses the old rate.</p>
          {send.error && <ErrorBanner error={send.error} />}
        </div>
      ) : (
        <div className="space-y-3">
          <TextField label="New rate (%)" required value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" hint="Example: 12 for 12%." error={rateError ?? fields.rateBps} />
          <TextField label="Starts on" required type="date" value={date} onChange={(e) => setDate(e.target.value)} hint="The first day of the new rate." error={fields.effectiveFrom} />
          {send.error && !fields.rateBps && !fields.effectiveFrom && <ErrorBanner error={send.error} />}
        </div>
      )}
    </Modal>
  );
}

/** "5% · 12% from 1 Apr 2027": today's rate, and any that has not started. */
function rateText(c: TaxCodeDTO) {
  const later = c.rates.filter((r) => r.effectiveFrom && r.effectiveFrom > todayLocal());
  return [`${bpsToPercentText(c.rateBps)}%`, ...later.map((r) => `${bpsToPercentText(r.rateBps)}% from ${formatDateOnly(r.effectiveFrom)}`)].join(' · ');
}

/** Settings card 2: the tax codes. A code in use is never deleted, only ended, and its rate changes from a date. */
export function TaxCodesCard() {
  const codes = useTaxCodes();
  const [editing, setEditing] = useState<TaxCodeDTO | 'new' | null>(null);
  const [rating, setRating] = useState<TaxCodeDTO | null>(null);
  const [ending, setEnding] = useState<TaxCodeDTO | null>(null);
  const end = useFinanceMutation((c: TaxCodeDTO) => financeApi.updateTaxCode(c.taxCodeId, { status: 'ENDED' }), { success: 'Tax code ended.', quiet: true });
  return (
    <Card aria-label="Tax codes">
      <CardHeader>
        <HelpHeading title="Tax codes" help={TIP_TAX_CODE} helpLabel="About tax codes" />
        <Can permission="finance:tax:manage">
          <Button variant="outline" size="sm" onClick={() => setEditing('new')}>
            <Plus /> Add Tax Code
          </Button>
        </Can>
      </CardHeader>
      {codes.isLoading && <Skeleton className="h-24" role="status" aria-label="Loading" />}
      {codes.isError && <ErrorState error={codes.error} onRetry={() => void codes.refetch()} retrying={codes.isFetching} />}
      {codes.data?.length === 0 && <Alert tone="info">No tax codes yet. Add one, or use The Standard Setup in Finance Settings to get the usual ones.</Alert>}
      <ul className="divide-y divide-line" aria-label="Tax codes">
        {codes.data?.map((c) => (
          <li key={c.taxCodeId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
            <div className="min-w-full flex-1 sm:min-w-0">
              <p className="font-semibold">
                {c.name} <span className="font-mono text-[13px] font-normal text-muted">{c.code}</span>
              </p>
              <p className="text-[13px] text-muted">
                {[TAX_CATEGORY_LABELS[c.category], c.category === 'TAXABLE' && rateText(c), c.hsnSac && `HSN/SAC ${c.hsnSac}`, c.unit, c.note !== TAX_EXAMPLE_NOTE && c.note].filter(Boolean).join(' · ')}
              </p>
            </div>
            {c.inUse && <Badge tone="neutral">In use</Badge>}
            {c.status === 'ENDED' && <FinanceStatusPill status="ENDED" />}
            {c.status === 'ACTIVE' && (
              <Can permission="finance:tax:manage">
                {c.category === 'TAXABLE' && (
                  <Button size="sm" variant="outline" onClick={() => setRating(c)} aria-label={`Change the rate of ${c.name}`}>
                    <Percent /> Change A Rate
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}>
                  <Pencil /> Edit
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEnding(c)} aria-label={`End ${c.name}`}>
                  End
                </Button>
              </Can>
            )}
          </li>
        ))}
      </ul>
      {editing && <TaxCodeForm code={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {rating && <ChangeRate code={rating} onClose={() => setRating(null)} />}
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(o) => !o && setEnding(null)}
        title="End this tax code?"
        description="Old bills keep it. You cannot choose it for a fee type after this. A tax code is never deleted."
        confirmLabel="End Tax Code"
        loadingLabel="Ending…"
        tone="danger"
        onConfirm={async () => {
          await end.mutateAsync(ending!);
        }}
      />
    </Card>
  );
}
