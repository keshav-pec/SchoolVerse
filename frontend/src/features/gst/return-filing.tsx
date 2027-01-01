import { useState } from 'react';
import { CircleCheck, Download, ExternalLink, FileText, Send } from 'lucide-react';
import { toast } from 'sonner';
import { GST_RETURN_TYPE_LABELS, isApproved, plural, type GstReturnDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ComboboxField, TextareaField, TextField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { CsvFileField } from '@/components/sv/csv-import';
import { SaveButton } from '@/components/sv/save-button';
import { StatTile } from '@/components/sv/stat-tile';
import { ImpactPreview } from '@/components/finance/impact-preview';
import { MoneyField } from '@/components/finance/money';
import { ReasonDialog } from '@/components/finance/reason-dialog';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly, formatDateTime, formatMonth, todayLocal } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { openPdf, useBankAccounts } from '../finance/api';
import { downloadFile } from '../finance/ops-api';
import { gstApi } from './api';
import { PORTAL_STEPS, TIP_ARN, TIP_CHALLAN } from './help-copy';
import { addMonths } from './place';
import { splitText } from './return-numbers';
import { nextOf, ReturnError, returnName, useReturnMutation, type ReturnStep } from './return-state';

/** Steps 4 and 5 of a GST return: send, approve, download, save the proof, check it, and record the tax payment. */

const PORTAL = 'https://www.gst.gov.in/';
type StepProps = { r: GstReturnDTO; onStep: (step: ReturnStep) => void };
const fieldsOf = (error: unknown) => (error instanceof ApiError ? error.fieldErrors : {});
/** What is paid from the bank: the portal's amounts when they were not ours. */
export const cashOf = (r: GstReturnDTO) => r.filing?.portal ?? r.gstr3b!.toPay;

/** Runs a download, and says what went wrong when it fails. */
function useDownload() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    try {
      await work();
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError && e.status === 409 ? e.message : messageFor(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

/** The three or four numbers somebody approves. */
function ShortSummary({ r }: { r: GstReturnDTO }) {
  const n = r.gstr3b;
  const used = n?.used.reduce((t, u) => t + u.paise, 0) ?? 0;
  return (
    <div className="grid gap-3 sm:grid-cols-3" aria-label="Short summary">
      {n ? (
        <>
          <StatTile label="GST on sales" value={formatMoney(n.sales.taxable.taxPaise)} hint={`On sales of ${formatMoney(n.sales.taxable.taxableValuePaise)}`} />
          <StatTile label="Paid with credit" value={formatMoney(used)} hint="GST the school already paid on purchases" />
          <StatTile label="To pay from the bank" value={formatMoney(n.toPay.totalPaise)} hint={splitText(n.toPay) || 'Nothing to pay'} />
        </>
      ) : (
        <>
          <StatTile label="Sales with GST" value={formatMoney(r.gstr1!.taxable.taxableValuePaise)} />
          <StatTile label="GST on sales" value={formatMoney(r.gstr1!.taxable.taxPaise)} hint={splitText(r.gstr1!.taxable) || undefined} />
          <StatTile label="Exempt sales" value={formatMoney(r.gstr1!.exemptPaise)} hint="Such as school tuition" />
        </>
      )}
    </div>
  );
}

function Accepted({ r }: { r: GstReturnDTO }) {
  if (r.accepted.length === 0) return null;
  return (
    <section aria-label="Accepted with a reason">
      <h3 className="text-sm font-bold">Accepted with a reason</h3>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
        {r.accepted.map((a) => (
          <li key={a.title}>
            {a.title}. <span className="text-muted">{a.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Something stands in the way: the list of problems, or an earlier return. */
function Blocked({ r, onStep }: StepProps) {
  const must = r.problems.filter((p) => p.level === 'MUST_FIX').length;
  if (must > 0)
    return (
      <Alert tone="warning" title={`Fix ${plural(must, 'thing')} first`}>
        The return would be wrong without it.{' '}
        <button type="button" className="font-semibold text-brand hover:underline" onClick={() => onStep('fix')}>
          See What To Fix
        </button>
      </Alert>
    );
  return r.waitsFor ? <Alert tone="info">{r.waitsFor}</Alert> : null;
}

/** The person who prepares GST says "these numbers are ready". Things to check need one reason for all of them. */
function SendCard({ r, onStep }: StepProps) {
  const [reason, setReason] = useState('');
  const checks = r.problems.filter((p) => p.level === 'CHECK');
  const send = useReturnMutation(() => gstApi.prepareReturn({ type: r.type, month: r.month, registrationId: r.registrationId, ...(checks.length ? { reason: reason.trim() } : {}) }), 'Sent for approval.');
  const blocked = r.problems.some((p) => p.level === 'MUST_FIX');
  const again = r.status !== 'NOT_STARTED';
  return (
    <Card aria-label="Send for approval" className="space-y-4">
      <CardTitle>{again ? 'Send the new numbers for approval' : 'Send for approval'}</CardTitle>
      <ShortSummary r={r} />
      <Blocked r={r} onStep={onStep} />
      {!blocked && r.waitsFor && <p className="text-sm text-muted">You can send this one now. It can be approved after that.</p>}
      {!blocked && checks.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Still open:</p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm">
            {checks.map((c) => (
              <li key={c.id}>{c.title}</li>
            ))}
          </ul>
          <TextareaField label="Why is it fine to go on?" required value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} hint="Example: The vendor will correct the bill next month." error={fieldsOf(send.error).reason} />
        </div>
      )}
      {!fieldsOf(send.error).reason && <ReturnError error={send.error} />}
      {!blocked && (
        <div className="flex flex-wrap items-center gap-2">
          <SaveButton noteClassName="sm:mr-0" needs={[checks.length > 0 && !reason.trim() && 'Why is it fine to go on?']} loading={send.isPending} loadingText="Sending…" onClick={() => send.mutate(undefined)}>
            <Send /> {again ? 'Send Again For Approval' : 'Send For Approval'}
          </SaveButton>
          <p className="text-sm text-muted">Someone else then approves it.</p>
        </div>
      )}
    </Card>
  );
}

function ApproveCard({ r, onStep }: StepProps) {
  const approve = useReturnMutation(() => gstApi.approveReturn(r.returnId!, r.fingerprint), `${returnName(r.type, r.month)} approved.`);
  const blocked = r.waitsFor !== null || r.problems.some((p) => p.level === 'MUST_FIX');
  return (
    <Card aria-label="Approve" className="space-y-4">
      <CardTitle>{r.you.mayApprove ? 'Are these numbers right?' : 'Waiting for approval'}</CardTitle>
      <ShortSummary r={r} />
      <Accepted r={r} />
      <p className="text-sm text-muted">
        Prepared by {r.prepared?.byName ?? 'someone'} on {formatDateTime(r.prepared?.at)}.{!r.you.mayApprove && ' Someone else has to approve it.'}
      </p>
      <Blocked r={r} onStep={onStep} />
      <ReturnError error={approve.error} />
      {r.you.mayApprove && (
        <div className="flex flex-col gap-2 sm:flex-row">
          {!blocked && (
            <Button loading={approve.isPending} loadingText="Approving…" onClick={() => approve.mutate(undefined)}>
              <CircleCheck /> Approve
            </Button>
          )}
          <Button variant="outline" onClick={() => onStep('numbers')}>
            See All Numbers
          </Button>
        </div>
      )}
    </Card>
  );
}

function FileCard({ r, onStep }: StepProps) {
  const prepares = useAuth().can('finance:gst:prepare');
  const { busy, run } = useDownload();
  const download = useReturnMutation((format: 'json' | 'csv') => downloadFile(`/finance/gst/returns/${r.returnId}/download`, `${r.type.toLowerCase()}-${r.gstin}-${r.month}.${format}`, { format }), 'File downloaded. It is not filed yet.');
  const take = (format: 'json' | 'csv') => {
    onStep('approve'); // stay here: once it is downloaded, the page would open on the next step, away from what to do on the portal
    void run(format, () => download.mutateAsync(format));
  };
  const reported = r.status === 'PROOF_CHECK' || r.status === 'FILED';
  return (
    <Card aria-label="File on the GST portal" className="space-y-4">
      <div>
        <CardTitle>{reported ? 'Filed on the GST portal' : 'File it on the GST portal'}</CardTitle>
        <p className="mt-0.5 text-sm text-muted">
          Approved by {r.approved?.byName ?? 'someone'} on {formatDateTime(r.approved?.at)}.
        </p>
      </div>
      {r.status === 'DOWNLOADED' && <Alert tone="warning">File downloaded. Not filed yet.</Alert>}
      {!prepares && !reported && <p className="text-sm text-muted">The person who prepares GST downloads the file and files it on the portal.</p>}
      {prepares && (
        <>
          {!reported && PORTAL_STEPS[r.type]}
          <div className="flex flex-wrap gap-2">
            <Button variant={r.status === 'APPROVED' ? 'default' : 'outline'} loading={busy === (r.type === 'GSTR1' ? 'json' : 'csv')} loadingText="Downloading…" onClick={() => take(r.type === 'GSTR1' ? 'json' : 'csv')}>
              <Download /> {r.type === 'GSTR1' ? 'Download File' : 'Download Number Sheet'}
            </Button>
            {r.type === 'GSTR1' && (
              <Button variant="outline" loading={busy === 'csv'} loadingText="Downloading…" onClick={() => take('csv')}>
                <Download /> Download CSV
              </Button>
            )}
            {!reported && (
              <Button asChild variant="outline">
                <a href={PORTAL} target="_blank" rel="noreferrer">
                  <ExternalLink /> Open GST Portal
                </a>
              </Button>
            )}
          </div>
          {!reported && (
            <Button variant={r.status === 'DOWNLOADED' ? 'default' : 'ghost'} className={r.status === 'DOWNLOADED' ? undefined : '-ml-2'} onClick={() => onStep('proof')}>
              I Filed It. Save Proof
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

/** Step 4. */
export function ApproveStep({ r, onStep }: StepProps) {
  const prepares = useAuth().can('finance:gst:prepare');
  const next = nextOf(r);
  if (next === 'PREPARE' || next === 'PREPARE_AGAIN') return prepares ? <SendCard r={r} onStep={onStep} /> : <Alert tone="info">Waiting for the person who prepares GST to send it for approval.</Alert>;
  return next === 'APPROVE' ? <ApproveCard r={r} onStep={onStep} /> : <FileCard r={r} onStep={onStep} />;
}

// ───────────────────────────────────────────────────────────── the proof

/** What is wrong with a typed acknowledgement number, in one sentence. */
export function arnProblem(arn: string, gstin: string): string | null {
  if (!arn) return null;
  if (arn.length !== 15) return `An acknowledgement number has 15 letters and numbers. This one has ${arn.length}.`;
  if (!/^[A-Z]{2}\d{10}[0-9A-Z]{3}$/.test(arn)) return 'An acknowledgement number starts with 2 letters and 10 digits, like AA031126000123A.';
  return arn.slice(2, 4) === gstin.slice(0, 2) ? null : `This number is for state ${arn.slice(2, 4)}, but the GST number is for state ${gstin.slice(0, 2)}.`;
}
const cleanArn = (text: string) => text.toUpperCase().replace(/\s/g, '');

function ProofForm({ r, onSaved, onCancel }: { r: GstReturnDTO; onSaved?: () => void; onCancel?: () => void }) {
  const ours = r.gstr3b ? r.gstr3b.toPay : r.gstr1!.taxable;
  const [arn, setArn] = useState('');
  const [filedOn, setFiledOn] = useState(todayLocal());
  const [file, setFile] = useState<File | null>(null);
  const [differs, setDiffers] = useState(false);
  const [portal, setPortal] = useState<Record<'cgstPaise' | 'sgstPaise' | 'igstPaise', number | null>>({ cgstPaise: ours.cgstPaise, sgstPaise: ours.sgstPaise, igstPaise: ours.igstPaise });
  const [why, setWhy] = useState('');
  const [asApproved, setAsApproved] = useState(false);
  const changed = r.changed !== null && !r.payment;
  const save = useReturnMutation(
    () => gstApi.recordFiling(r.returnId!, file!, { arn, filedOn, ...(differs ? { cgstPaise: String(portal.cgstPaise), sgstPaise: String(portal.sgstPaise), igstPaise: String(portal.igstPaise), portalReason: why.trim() } : {}), ...(asApproved ? { filedAsApproved: 'true' } : {}) }),
    'Proof saved. Someone else checks it now.',
  );
  const fields = fieldsOf(save.error);
  const problem = arnProblem(arn, r.gstin);
  const monthEnd = `${addMonths(r.month, 1)}-01`;
  return (
    <Card aria-label="Save proof" className="space-y-4">
      <div>
        <CardTitle>Save the proof of filing</CardTitle>
        <p className="mt-0.5 text-sm text-muted">Do this after {GST_RETURN_TYPE_LABELS[r.type]} is filed on the GST portal. The portal shows an acknowledgement.</p>
      </div>
      {r.filing?.sentBackReason && (
        <Alert tone="warning" title="The proof was sent back">
          {r.filing.sentBackReason}
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Acknowledgement number (ARN)" required labelAside={<InfoTip label="About the ARN">{TIP_ARN}</InfoTip>} value={arn} onChange={(e) => setArn(cleanArn(e.target.value))} maxLength={20} hint="15 letters and numbers, like AA031126000123A." error={arn.length >= 15 && problem ? problem : fields.arn} />
        <TextField label="Filed on" required type="date" value={filedOn} min={monthEnd} max={todayLocal()} onChange={(e) => setFiledOn(e.target.value)} hint="The date on the acknowledgement." error={fields.filedOn} />
      </div>
      <div>
        <CsvFileField id="gst-proof-file" label="Acknowledgement file" accept="application/pdf,image/png,image/jpeg" hint="A PDF, or a clear photo of it." onFile={setFile} />
        {fields.file && <p role="alert" className="mt-1 text-[13px] font-medium text-danger">{fields.file}</p>}
      </div>
      {changed && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-5 accent-[var(--color-brand)]" checked={asApproved} onChange={(e) => setAsApproved(e.target.checked)} />
          <span>I filed the approved numbers, before this change. The change then goes into the next return.</span>
        </label>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 size-5 accent-[var(--color-brand)]" checked={differs} onChange={(e) => setDiffers(e.target.checked)} />
        <span>The portal shows other tax amounts than SchoolVerse</span>
      </label>
      {differs && (
        <div className="space-y-3 rounded-xl border border-line p-4">
          <p className="text-sm text-muted">Write the amounts from the portal. Ours stay as they were approved, and the difference is kept beside them.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {(['cgstPaise', 'sgstPaise', 'igstPaise'] as const).map((h) => (
              <MoneyField key={h} label={`${h.slice(0, 4).toUpperCase()} on the portal`} required value={portal[h]} onChange={(v) => setPortal((p) => ({ ...p, [h]: v }))} hint={`Ours: ${formatMoney(ours[h])}`} error={fields[h]} />
            ))}
          </div>
          <TextareaField label="Why are they different?" required value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} hint="Example: Reverse charge on the lawyer’s bill was added on the portal." error={fields.portalReason} />
        </div>
      )}
      {Object.keys(fields).length === 0 && <ReturnError error={save.error} />}
      <div className="flex flex-wrap items-center gap-2">
        <SaveButton
          noteClassName="sm:mr-0"
          needs={[!arn && 'Acknowledgement number', !filedOn && 'Filed on', !file && 'Acknowledgement file', differs && Object.values(portal).some((v) => v === null) && 'Amounts on the portal', differs && !why.trim() && 'Why are they different?']}
          problem={problem ?? (filedOn < monthEnd ? `${formatMonth(r.month)} can be filed only after it ends.` : filedOn > todayLocal() ? 'The day it was filed can’t be in the future.' : changed && !asApproved ? 'The numbers changed after they were approved. Approve them again, or tick that you filed the approved ones.' : null)}
          loading={save.isPending}
          loadingText="Saving…"
          onClick={() => save.mutate(undefined, { onSuccess: onSaved })}
        >
          Save Proof
        </SaveButton>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </Card>
  );
}

const PortalDifference = ({ r }: { r: GstReturnDTO }) =>
  r.filing?.portal ? (
    <Alert tone="warning" title={`The portal has ${formatMoney(r.filing.portal.totalPaise)}, we have ${formatMoney(r.filing.portal.totalPaise - r.filing.portal.differencePaise)}`}>
      Reason: {r.filing.portal.reason}
    </Alert>
  ) : null;

function OpenProof({ r }: { r: GstReturnDTO }) {
  const { busy, run } = useDownload();
  return (
    <Button variant="outline" loading={busy !== null} loadingText="Opening…" onClick={() => void run('proof', () => openPdf(`/finance/gst/returns/${r.returnId}/proof`))}>
      <FileText /> Open Proof
    </Button>
  );
}

/** The second person looks at the proof and types the number they read on it. The recorded one is not shown, so it can't just be copied. */
function CheckProof({ r }: { r: GstReturnDTO }) {
  const [arn, setArn] = useState('');
  const [back, setBack] = useState(false);
  const confirm = useReturnMutation(() => gstApi.confirmFiling(r.returnId!, arn), `${returnName(r.type, r.month)} is filed.`);
  const sendBack = useReturnMutation((reason: string) => gstApi.sendBackFiling(r.returnId!, reason), 'Proof sent back.');
  const field = fieldsOf(confirm.error).arn;
  return (
    <Card aria-label="Check the proof" className="space-y-4">
      <div>
        <CardTitle>Check the proof</CardTitle>
        <p className="mt-0.5 text-sm text-muted">
          {r.filing!.recordedByName ?? 'Someone'} says it was filed on {formatDateOnly(r.filing!.filedOn)}. Open the proof and check that it is for {GST_RETURN_TYPE_LABELS[r.type]}, {formatMonth(r.month)}, and for {r.gstin}.
        </p>
      </div>
      <PortalDifference r={r} />
      <OpenProof r={r} />
      <TextField containerClassName="sm:max-w-sm" label="Number on the proof (ARN)" required labelAside={<InfoTip label="About the ARN">{TIP_ARN}</InfoTip>} value={arn} onChange={(e) => setArn(cleanArn(e.target.value))} maxLength={20} hint="Type the number you see on the proof." error={field} />
      {!field && <ReturnError error={confirm.error} />}
      <div className="flex flex-wrap items-center gap-2">
        <SaveButton noteClassName="sm:mr-0" needs={[!arn && 'Number on the proof']} loading={confirm.isPending} loadingText="Confirming…" onClick={() => confirm.mutate(undefined)}>
          <CircleCheck /> Confirm Filing
        </SaveButton>
        <Button variant="outline" onClick={() => setBack(true)}>
          Send Back
        </Button>
      </div>
      {back && <ReasonDialog title="Send the proof back?" description="The return goes back to “File Downloaded”. The right proof can then be saved." label="What is wrong with it?" hint="Example: This is the acknowledgement of October." confirmLabel="Send Back" loadingLabel="Sending…" onConfirm={sendBack.mutateAsync} onClose={() => setBack(false)} />}
    </Card>
  );
}

function WaitingProof({ r }: { r: GstReturnDTO }) {
  const prepares = useAuth().can('finance:gst:prepare');
  const [again, setAgain] = useState(false);
  if (again) return <ProofForm r={r} onSaved={() => setAgain(false)} onCancel={() => setAgain(false)} />;
  return (
    <Card aria-label="Proof" className="space-y-3">
      <CardTitle>Waiting for someone to check the proof</CardTitle>
      <p className="text-sm">
        ARN <b>{r.filing!.arn}</b>, filed on {formatDateOnly(r.filing!.filedOn)}. Saved by {r.filing!.recordedByName ?? 'someone'}. A second person has to open it and confirm.
      </p>
      <PortalDifference r={r} />
      <div className="flex flex-wrap gap-2">
        <OpenProof r={r} />
        {prepares && (
          <Button variant="ghost" onClick={() => setAgain(true)}>
            Save Another Proof
          </Button>
        )}
      </div>
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── the tax

/** The payment is filled in from the return: only the date, the bank and the challan number are asked. */
export function PaymentCard({ r }: { r: GstReturnDTO }) {
  const prepares = useAuth().can('finance:gst:prepare');
  const banks = useBankAccounts();
  const active = (banks.data ?? []).filter((b) => b.status === 'ACTIVE');
  const [bank, setBank] = useState('');
  const bankAccountId = bank || (active.length === 1 ? active[0]!.bankAccountId : '');
  const [paidOn, setPaidOn] = useState(todayLocal());
  const [challan, setChallan] = useState('');
  const [late, setLate] = useState(false);
  const [interest, setInterest] = useState<number | null>(null);
  const [lateFee, setLateFee] = useState<number | null>(null);
  const heads = cashOf(r);
  const credit = r.gstr3b!.used.reduce((t, u) => t + u.paise, 0);
  const total = heads.totalPaise + (late ? (interest ?? 0) + (lateFee ?? 0) : 0);
  const pay = useReturnMutation(() => gstApi.payReturn(r.returnId!, { paidOn, ...(total > 0 ? { bankAccountId, challanNumber: challan.trim() } : {}), interestPaise: late ? (interest ?? 0) : 0, lateFeePaise: late ? (lateFee ?? 0) : 0 }), 'Tax payment recorded.');
  const fields = fieldsOf(pay.error);

  if (r.payment)
    return (
      <Card aria-label="Tax payment" className="space-y-1">
        <CardTitle className="flex items-center gap-2">
          <CircleCheck className="size-5 text-success" aria-hidden="true" /> Tax paid
        </CardTitle>
        <p className="text-sm">
          {formatMoney(r.payment.cashPaise)} from the bank on {formatDateOnly(r.payment.paidOn)}
          {r.payment.challanNumber && `, challan ${r.payment.challanNumber}`}.{r.payment.creditUsedPaise > 0 && ` ${formatMoney(r.payment.creditUsedPaise)} was paid with credit.`}
          {r.payment.interestPaise + r.payment.lateFeePaise > 0 && ` Interest ${formatMoney(r.payment.interestPaise)}, late fee ${formatMoney(r.payment.lateFeePaise)}.`}
        </p>
        {r.payment.recordedByName && <p className="text-[13px] text-muted">Recorded by {r.payment.recordedByName}</p>}
      </Card>
    );
  if (r.paid) return <Alert tone="success">{heads.totalPaise === 0 && credit === 0 ? 'There is no tax to pay for this month.' : 'The tax for this month is already recorded under Records, GST Payments.'}</Alert>;
  if (heads.totalPaise === 0) return <Alert tone="info">Credit covers all the tax ({formatMoney(credit)}). Nothing is paid from the bank. The entry in the books is made when the filing is confirmed.</Alert>;
  if (!prepares) return <Alert tone="info">{formatMoney(heads.totalPaise)} of tax is not recorded as paid yet. The person who prepares GST does that.</Alert>;
  return (
    <Card aria-label="Tax payment" className="space-y-4">
      <div>
        <CardTitle>Record the tax payment</CardTitle>
        <p className="mt-0.5 text-sm text-muted">After the tax is paid on the portal. This makes the entry in the books, and the payment can then be matched with the bank statement.</p>
      </div>
      <ImpactPreview
        title="What is paid"
        lines={[
          { label: `From the bank (${splitText(heads)})`, value: formatMoney(heads.totalPaise) },
          ...(credit > 0 ? [{ label: 'With credit from purchases', value: formatMoney(credit) }] : []),
          ...(total > heads.totalPaise ? [{ label: 'Interest and late fee', value: formatMoney(total - heads.totalPaise) }] : []),
        ]}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <ComboboxField label="Paid from" required value={bankAccountId} onChange={setBank} placeholder="Choose…" searchPlaceholder="Search accounts…" options={active.map((b) => ({ value: b.bankAccountId, label: b.label, hint: b.accountNumberMasked }))} error={fields.bankAccountId} />
        <TextField label="Paid on" required type="date" value={paidOn} max={todayLocal()} onChange={(e) => setPaidOn(e.target.value)} error={fields.paidOn} />
        <TextField label="Challan number" required labelAside={<InfoTip label="About the challan number">{TIP_CHALLAN}</InfoTip>} value={challan} onChange={(e) => setChallan(e.target.value)} maxLength={60} error={fields.challanNumber} />
      </div>
      {late ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <MoneyField label="Interest" value={interest} onChange={setInterest} hint="Optional." />
          <MoneyField label="Late fee" value={lateFee} onChange={setLateFee} hint="Optional." />
        </div>
      ) : (
        <Button size="sm" variant="ghost" className="-ml-2" onClick={() => setLate(true)}>
          Paid late? Add Interest Or Late Fee
        </Button>
      )}
      {Object.keys(fields).length === 0 && <ReturnError error={pay.error} />}
      <div className="flex flex-wrap items-center gap-2">
        <SaveButton noteClassName="sm:mr-0" needs={[!bankAccountId && 'Paid from', !paidOn && 'Paid on', !challan.trim() && 'Challan number']} loading={pay.isPending} loadingText="Saving…" onClick={() => pay.mutate(undefined)}>
          Record Payment Of {formatMoney(total)}
        </SaveButton>
      </div>
    </Card>
  );
}

/** Step 5. */
export function ProofStep({ r, onStep }: StepProps) {
  const prepares = useAuth().can('finance:gst:prepare');
  if (!isApproved(r.status))
    return (
      <Alert tone="info">
        This return is not approved yet, so there is nothing to save here.{' '}
        <button type="button" className="font-semibold text-brand hover:underline" onClick={() => onStep('approve')}>
          Go To Approve And File
        </button>
      </Alert>
    );
  const waiting = r.status === 'PROOF_CHECK';
  return (
    <div className="space-y-4">
      {waiting ? r.you.mayCheckProof ? <CheckProof r={r} /> : <WaitingProof r={r} /> : prepares ? <ProofForm r={r} /> : <Alert tone="info">Waiting for the person who prepares GST to file it on the portal and save the proof here.</Alert>}
      {r.type === 'GSTR3B' && r.versionNo !== null && <PaymentCard key={r.status} r={r} />}
    </div>
  );
}

/** A filed return: read-only, with who did what, and the pack for the accountant's files. */
export function FiledCard({ r }: { r: GstReturnDTO }) {
  const { can } = useAuth();
  const { busy, run } = useDownload();
  const f = r.filing!;
  const facts: [string, string][] = [
    ['ARN', f.arn], ['Filed on', formatDateOnly(f.filedOn)], ['Prepared by', r.prepared?.byName ?? '—'], ['Approved by', r.approved?.byName ?? '—'], ['Proof checked by', f.confirmedByName ?? '—'], ['Checked on', formatDateTime(f.confirmedAt)],
  ];
  return (
    <Card aria-label="Filing" className="space-y-4">
      <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[13px] text-muted">{label}</dt>
            <dd className="text-sm font-semibold break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <PortalDifference r={r} />
      <Accepted r={r} />
      <div className="flex flex-wrap items-center gap-2">
        {can('finance:report:export') && (
          <Button variant="outline" loading={busy !== null} loadingText="Preparing…" onClick={() => void run('pack', () => downloadFile(`/finance/gst/returns/${r.returnId}/pack`, `proof-${r.type.toLowerCase()}-${r.gstin}-${r.month}.zip`))}>
            <Download /> Download Proof Pack
          </Button>
        )}
        <OpenProof r={r} />
      </div>
      <p className="text-sm text-muted">A filed return can’t be changed. If a bill of this month is corrected later, the change goes into the next return by itself.</p>
    </Card>
  );
}
