import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, CalendarClock, CircleCheck } from 'lucide-react';
import { isReported, plural, type GstReturnDTO, type GstReturnType } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { TextareaField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { BackLink } from '@/components/sv/back-link';
import { Can } from '@/components/sv/can';
import { ChecklistHeading } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { Modal } from '@/components/sv/modal';
import { SaveButton } from '@/components/sv/save-button';
import { StepBar } from '@/components/sv/step-bar';
import { useListParams } from '@/hooks/use-list-params';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { gstApi, useGstPurchases, useGstReturn } from './api';
import { TIP_RETURN_STATUS } from './help-copy';
import { FixRow } from './month-overview';
import type { GstPlace } from './place';
import { ApproveStep, FiledCard, PaymentCard, ProofStep } from './return-filing';
import { ReturnNumbers } from './return-numbers';
import { actionOf, DueDate, RETURN_STEPS, ReturnError, returnName, ReturnPill, useReturnMutation, type ReturnStep } from './return-state';

/** The government sometimes gives more time for one month. */
function ChangeDueDate({ r, onClose }: { r: GstReturnDTO; onClose: () => void }) {
  const [date, setDate] = useState(r.dueDate);
  const [reason, setReason] = useState('');
  const save = useReturnMutation((dueDate: string | null) => gstApi.setDueDate({ type: r.type, month: r.month, registrationId: r.registrationId, dueDate, reason: reason.trim() }), 'Due date changed.');
  const fields = save.error instanceof ApiError ? save.error.fieldErrors : {};
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Change the due date"
      description={`${returnName(r.type, r.month)}. Only when the government gave more time.`}
      footer={
        <>
          {r.dueDateReason && (
            <SaveButton variant="outline" needs={[!reason.trim() && 'Why?']} loading={save.isPending && save.variables === null} loadingText="Saving…" onClick={() => save.mutate(null, { onSuccess: onClose })}>
              Use The Usual Date
            </SaveButton>
          )}
          <SaveButton needs={[!date && 'New due date', !reason.trim() && 'Why?']} loading={save.isPending && save.variables !== null} loadingText="Saving…" onClick={() => save.mutate(date, { onSuccess: onClose })}>
            Change Due Date
          </SaveButton>
        </>
      }
    >
      <div className="space-y-4">
        <TextField label="New due date" required type="date" value={date} onChange={(e) => setDate(e.target.value)} error={fields.dueDate} />
        <TextareaField label="Why?" required value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} hint="Example: The government moved the date to the 25th." error={fields.reason} />
        {Object.keys(fields).length === 0 && <ReturnError error={save.error} />}
      </div>
    </Modal>
  );
}

const FIRST_CHANGES = 8;

/** "A credit note was added after approval. GST on sales went down by ₹50." Then what is different, record by record. */
function ChangedBanner({ r, onStep }: { r: GstReturnDTO; onStep: (s: ReturnStep) => void }) {
  const prepares = useAuth().can('finance:gst:prepare');
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const c = r.changed;
  if (!c) return null;
  const word = { ADDED: 'Added', REMOVED: 'Removed', CHANGED: 'Changed' };
  return (
    <section aria-label="Numbers changed" className="rounded-xl border border-warning/25 bg-warning-soft px-4 py-3">
      <p className="text-[15px] font-bold">{r.payment ? 'Something changed after the tax was paid' : 'The numbers changed after they were approved'}</p>
      <p className="text-sm">
        {c.message} {r.payment ? 'File the approved numbers. The change goes into the next return.' : 'The new numbers have to be approved again before they are filed.'}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide What Changed' : 'See What Changed'}
        </Button>
        {prepares && !r.payment && (
          <>
            <Button size="sm" onClick={() => onStep('approve')}>
              Send Again For Approval
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onStep('proof')}>
              I Already Filed It
            </Button>
          </>
        )}
      </div>
      {open && (
        <ul className="mt-2 divide-y divide-warning/20 text-sm" aria-label="What changed">
          {(all ? c.items : c.items.slice(0, FIRST_CHANGES)).map((i) => (
            <li key={`${i.change}-${i.part}-${i.number}-${i.description}`} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
              <span>
                <b>{word[i.change]}:</b> {i.document} {i.number}, {formatDateOnly(i.date)} <span className="text-muted">{i.description}</span>
              </span>
              <span className="ml-auto tabular-nums">
                {formatMoney(i.valueChangePaise)} · GST {formatMoney(i.taxChangePaise)}
              </span>
            </li>
          ))}
          {all && c.total > c.items.length && <li className="py-2 text-muted">And {c.total - c.items.length} more.</li>}
        </ul>
      )}
      {open && c.items.length > FIRST_CHANGES && (
        <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show Fewer' : `Show ${c.total - FIRST_CHANGES} More`}
        </Button>
      )}
    </section>
  );
}

/** Step 1: what was picked up by itself. */
function RecordsStep({ r, place }: { r: GstReturnDTO; place: GstPlace }) {
  const bought = useGstPurchases({ registrationId: r.registrationId, month: r.month });
  // GSTR-3B takes its sales from GSTR-1, which has the bill numbers.
  const sales = useGstReturn('GSTR1', { registrationId: r.registrationId, month: r.month }).data;
  const documents = sales?.gstr1?.documents ?? [];
  const ours = bought.data?.items.filter((i) => i.ours).length ?? 0;
  const file = bought.data?.file;
  const rows: { title: string; text: string; to: string; ok: boolean }[] = [
    { title: documents.length ? documents.map((d) => plural(d.count, d.document.toLowerCase())).join(', ') : 'No bills this month', text: 'Bills, late fees, credit notes and debit notes add themselves.', to: place.link({ tab: 'records', type: 'sales' }), ok: true },
    ...(r.type === 'GSTR3B' && bought.data
      ? [
          { title: ours ? `${plural(ours, 'purchase')} with GST` : 'No purchases with GST', text: 'Expenses and vendor bills add themselves.', to: place.link({ tab: 'records', type: 'purchases' }), ok: true },
          file
            ? { title: 'The government file is in', text: `Uploaded on ${formatDateOnly(file.uploadedAt)}.`, to: place.link({ tab: 'purchases' }), ok: true }
            : { title: 'The government file is not uploaded', text: 'Credit from purchases can be used only for bills that are in this file. Without it, the school pays more now and uses the credit later.', to: place.link({ tab: 'purchases' }), ok: false },
        ]
      : []),
  ];
  return (
    <Card aria-label="Records ready">
      <CardTitle>What is in this return</CardTitle>
      <p className="text-sm text-muted">Nothing to type here.</p>
      <ul className="mt-1 divide-y divide-line">
        {rows.map((x) => (
          <li key={x.title} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
            {x.ok ? <CircleCheck className="size-5 shrink-0 text-success" aria-hidden="true" /> : <CalendarClock className="size-5 shrink-0 text-warning" aria-hidden="true" />}
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-[15px] font-semibold">{x.title}</p>
              <p className="text-sm text-muted">{x.text}</p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link to={x.to} aria-label={`See: ${x.title}`}>
                See
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Step 2: only what belongs to this return. */
function FixStep({ r }: { r: GstReturnDTO }) {
  const must = r.problems.filter((p) => p.level === 'MUST_FIX').length;
  return (
    <Card aria-label="Fix problems">
      <ChecklistHeading title={`Problems in ${returnName(r.type, r.month)}`} left={must} toCheck={r.problems.length - must} />
      {r.problems.length > 0 ? (
        <>
          <ul className="mt-1 divide-y divide-line" aria-label="Problems">
            {r.problems.map((p) => (
              <FixRow key={p.id} item={p} />
            ))}
          </ul>
          {r.problems.length > must && <p className="mt-2 text-sm text-muted">“Please check” items can stay as they are. You write why when you send the return for approval.</p>}
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">Nothing to fix.</p>
      )}
      {r.waitsFor && (
        <Alert tone="info" className="mt-3">
          {r.waitsFor} Returns go in order.
        </Alert>
      )}
    </Card>
  );
}

/** One return: its status and what it waits for on top, then the five steps. A filed one opens read-only. */
export function ReturnPage({ type, place, firstMonth }: { type: GstReturnType; place: GstPlace; firstMonth: string }) {
  const prepares = useAuth().can('finance:gst:prepare');
  const { params, setParam } = useListParams();
  const [moving, setMoving] = useState(false);
  const q = useGstReturn(type, place.scope);
  const r = q.data;
  const onStep = (step: string) => setParam({ step, open: null });
  if (!r)
    return (
      <div>
        <BackLink to={place.link({ tab: 'returns' })}>Returns</BackLink>
        {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /> : <Skeleton className="h-64" role="status" aria-label="Loading" />}
      </div>
    );
  const filed = r.status === 'FILED';
  const step = RETURN_STEPS.find((s) => s.id === params.get('step'))?.id ?? actionOf(r, prepares).step;
  const at = RETURN_STEPS.findIndex((s) => s.id === step);
  const forward = at < 3 ? RETURN_STEPS[at + 1]! : null;
  return (
    <div>
      <BackLink to={place.link({ tab: 'returns' })}>Returns</BackLink>
      <div className="space-y-4">
        <Card aria-label="Return">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="text-[22px] leading-tight font-extrabold">{returnName(type, r.month)}</h2>
            <span className="flex items-center gap-1">
              <ReturnPill status={r.status} changed={r.changed !== null && !r.payment} />
              <InfoTip label="About the status">{TIP_RETURN_STATUS}</InfoTip>
            </span>
            {r.nil && <Badge>Nil return</Badge>}
            <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <DueDate dueDate={r.dueDate} timing={r.timing} />
              {!isReported(r.status) && (
                <Can permission="finance:gst:prepare">
                  <Button size="sm" variant="ghost" onClick={() => setMoving(true)}>
                    Change Due Date
                  </Button>
                </Can>
              )}
            </span>
          </div>
          {!r.changed && (
            <p className="mt-1 text-[15px] text-muted" data-testid="return-message" aria-live="polite">
              {r.message}
            </p>
          )}
          {r.dueDateReason && r.timing !== 'DONE' && <p className="mt-0.5 text-[13px] text-muted">Due date changed: {r.dueDateReason}</p>}
        </Card>
        {!filed && <ChangedBanner r={r} onStep={onStep} />}
        {filed ? (
          <>
            <FiledCard r={r} />
            {type === 'GSTR3B' && <PaymentCard r={r} />}
            <ReturnNumbers r={r} place={place} firstMonth={firstMonth} />
          </>
        ) : (
          <>
            <StepBar label="Return steps" steps={RETURN_STEPS} step={step} onStep={onStep} />
            {step === 'records' && <RecordsStep r={r} place={place} />}
            {step === 'fix' && <FixStep r={r} />}
            {step === 'numbers' && <ReturnNumbers r={r} place={place} firstMonth={firstMonth} />}
            {step === 'approve' && <ApproveStep r={r} onStep={onStep} />}
            {step === 'proof' && <ProofStep key={r.status} r={r} onStep={onStep} />}
            {forward && (
              <Button variant="outline" onClick={() => onStep(forward.id)}>
                Next: {forward.label} <ArrowRight />
              </Button>
            )}
          </>
        )}
      </div>
      {moving && <ChangeDueDate r={r} onClose={() => setMoving(false)} />}
    </div>
  );
}
