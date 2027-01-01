import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { GSTIN_EXAMPLE, gstinCheckOk, type GstFiling, type GstProfileDTO, type GstRegistrationDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { Can } from '@/components/sv/can';
import { ChipPicker } from '@/components/sv/chips';
import { HelpHeading } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { SaveButton } from '@/components/sv/save-button';
import { FinanceStatusPill } from '@/components/finance/status-pill';
import { ApiError } from '@/lib/api';
import { formatDateOnly, formatMonth, todayLocal } from '@/lib/format';
import { useActiveLocations } from '../academic/api';
import { useFinanceMutation, useLegalEntity } from '../finance/api';
import { ErrorBanner } from '../finance/error-banner';
import { GST_STATE_OPTIONS } from '../finance/states';
import { gstApi } from './api';
import { TIP_CAMPUSES, TIP_GSTIN } from './help-copy';
import { addMonths } from './place';

const stateName = (gstin: string) => GST_STATE_OPTIONS.find((s) => s.value === gstin.slice(0, 2))?.label;

/** What is wrong with a typed GSTIN, in one sentence. The last character is worked out from the others, so one wrong letter shows. */
export function gstinProblem(gstin: string): string | null {
  if (!gstin) return null;
  if (!/^[0-9A-Z]{15}$/.test(gstin)) return `A GSTIN has 15 letters and numbers. This one has ${gstin.length}.`;
  if (!stateName(gstin)) return `This GSTIN starts with ${gstin.slice(0, 2)}, which is not a state code.`;
  return gstinCheckOk(gstin) ? null : 'One letter or number in this GSTIN is wrong. Check it with the GST certificate.';
}

/** The first day of this financial year: right for most schools that already have a number. */
function yearStart(startMonth = 4) {
  const [y, m] = todayLocal().split('-').map(Number) as [number, number];
  return `${m >= startMonth ? y : y - 1}-${String(startMonth).padStart(2, '0')}-01`;
}

/** Months a school can start its returns with: from the number's first month to this one. */
function returnMonthsSince(startDate: string): string[] {
  const out: string[] = [];
  for (let m = todayLocal().slice(0, 7); m >= startDate.slice(0, 7) && out.length < 60; m = addMonths(m, -1)) out.push(m);
  return out;
}

const FILING: { value: GstFiling; label: string }[] = [
  { value: 'MONTHLY', label: 'Every month' },
  { value: 'QUARTERLY', label: 'Every 3 months' },
];

/** Add or change one GST number. The first one covers the whole school, so campuses are asked only from the second. */
export function GstNumberForm({ profile, number, onClose }: { profile: GstProfileDTO; number: GstRegistrationDTO | null; onClose: () => void }) {
  const campuses = useActiveLocations();
  const entity = useLegalEntity();
  const others = profile.registrations.filter((r) => r.registrationId !== number?.registrationId && (!r.endDate || r.endDate >= todayLocal()));
  const askCampuses = others.length > 0 || (number?.locationIds.length ?? 0) > 0;
  const needCampuses = others.some((r) => r.locationIds.length === 0);
  const [gstin, setGstin] = useState(number?.gstin ?? '');
  const [typedStart, setStart] = useState<string | null>(number?.startDate ?? null);
  const startDate = typedStart ?? yearStart(entity.data?.fyStartMonth);
  const [locationIds, setLocationIds] = useState(number?.locationIds ?? []);
  const [filing, setFiling] = useState<GstFiling>(number?.filing ?? 'MONTHLY');
  const [returnsFrom, setReturnsFrom] = useState(number?.returnsFrom ?? '');
  const save = useFinanceMutation(
    () => {
      const body = { startDate, locationIds, filing };
      if (!number) return gstApi.addNumber({ gstin, ...body });
      return gstApi.updateNumber(number.registrationId, { ...body, ...(number.inUse ? {} : { gstin }), ...(returnsFrom === (number.returnsFrom ?? '') ? {} : { returnsFrom: returnsFrom || null }) });
    },
    { success: number ? 'GST number saved.' : 'GST number added.', quiet: true },
  );
  const problem = gstinProblem(gstin);
  const fields = save.error instanceof ApiError ? save.error.fieldErrors : {};
  const locked = number?.inUse ?? false;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={number ? 'Edit GST number' : 'Add a GST number'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <SaveButton
            needs={[!gstin && 'GSTIN', !startDate && 'Used from', needCampuses && locationIds.length === 0 && 'Campuses']}
            problem={problem}
            loading={save.isPending}
            loadingText="Saving…"
            onClick={() => save.mutate(undefined, { onSuccess: onClose })}
          >
            {number ? 'Save Changes' : 'Add GST Number'}
          </SaveButton>
        </>
      }
    >
      <div className="space-y-4">
        <TextField
          label="GSTIN"
          required
          labelAside={<InfoTip label="About the GSTIN">{TIP_GSTIN}</InfoTip>}
          value={gstin}
          onChange={(e) => setGstin(e.target.value.toUpperCase().replace(/\s/g, ''))}
          disabled={locked}
          maxLength={15}
          hint={locked ? 'This number is already on bills, so it can’t be changed. End it and add the right one.' : gstin.length === 15 && !problem ? `State: ${stateName(gstin)}. The number looks right.` : `15 letters and numbers, like ${GSTIN_EXAMPLE}.`}
          error={gstin.length === 15 && problem ? problem : fields.gstin}
        />
        <TextField label="Used from" required type="date" value={startDate} onChange={(e) => setStart(e.target.value)} hint="The date on the GST certificate, or the start of this year if the number is older." error={fields.startDate} />
        {askCampuses && (
          <ChipPicker
            legend="Which campuses use this number?"
            required={needCampuses}
            hint={
              <span className="flex items-center gap-1">
                {needCampuses ? 'The other campuses stay on the first number.' : 'Leave all unticked for every campus that has no number of its own.'} <InfoTip label="About campuses and GST">{TIP_CAMPUSES}</InfoTip>
              </span>
            }
            options={(campuses.data ?? []).map((c) => ({ value: c.locationId, label: c.displayName }))}
            value={locationIds}
            onChange={setLocationIds}
            error={fields.locationIds}
          />
        )}
        <ComboboxField label="How often are returns filed?" required value={filing} onChange={(v) => setFiling(v as GstFiling)} options={FILING} searchPlaceholder="Search…" hint={filing === 'QUARTERLY' ? 'SchoolVerse can prepare monthly returns only, so no returns are shown for this number.' : 'Ask your accountant if you are not sure.'} />
        {number && filing === 'MONTHLY' && (
          <ComboboxField
            label="First month of returns here"
            value={returnsFrom}
            onChange={setReturnsFrom}
            options={[{ value: '', label: 'From the start' }, ...returnMonthsSince(startDate).map((m) => ({ value: m, label: formatMonth(m) }))]}
            searchPlaceholder="Search months…"
            hint="Optional. If earlier months were filed without SchoolVerse, pick the first month to file from here."
            error={fields.returnsFrom}
          />
        )}
        {save.error && !['gstin', 'startDate', 'locationIds', 'returnsFrom'].some((k) => fields[k]) && <ErrorBanner error={save.error} />}
      </div>
    </Modal>
  );
}

function EndNumber({ number, onClose }: { number: GstRegistrationDTO; onClose: () => void }) {
  const [date, setDate] = useState(todayLocal());
  const end = useFinanceMutation(() => gstApi.endNumber(number.registrationId, date), { success: 'GST number ended.', quiet: true });
  const fields = end.error instanceof ApiError ? end.error.fieldErrors : {};
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="End this GST number?"
      description={`${number.gstin} stays on old bills. Bills after the last day no longer use it.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <SaveButton variant="destructive" needs={[!date && 'Last day']} loading={end.isPending} loadingText="Ending…" onClick={() => end.mutate(undefined, { onSuccess: onClose })}>
            End GST Number
          </SaveButton>
        </>
      }
    >
      <TextField label="Last day" required type="date" value={date} min={number.startDate} onChange={(e) => setDate(e.target.value)} hint="The last day the number is used." error={fields.endDate} />
      {end.error && !fields.endDate && <ErrorBanner error={end.error} className="mt-3" />}
    </Modal>
  );
}

const statusOf = (r: GstRegistrationDTO) => (r.active ? ({ status: 'ACTIVE' } as const) : r.startDate > todayLocal() ? ({ status: 'PENDING', label: 'Not started' } as const) : ({ status: 'ENDED' } as const));

/** Settings card 1: the school's GST numbers. */
export function GstNumbersCard({ profile }: { profile: GstProfileDTO }) {
  const campuses = useActiveLocations();
  const [editing, setEditing] = useState<GstRegistrationDTO | 'new' | null>(null);
  const [ending, setEnding] = useState<GstRegistrationDTO | null>(null);
  const names = (ids: string[]) => ids.map((id) => campuses.data?.find((c) => c.locationId === id)?.displayName ?? 'A closed campus').join(', ');
  const several = profile.registrations.length > 1;
  return (
    <Card aria-label="GST numbers">
      <CardHeader>
        <HelpHeading title="GST numbers" help={TIP_GSTIN} />
        <Can permission="finance:tax:manage">
          <Button variant="outline" size="sm" onClick={() => setEditing('new')}>
            <Plus /> Add GST Number
          </Button>
        </Can>
      </CardHeader>
      {profile.registrations.length === 0 && <p className="text-sm text-muted">The school has no GST number. That is fine if it is not registered for GST.</p>}
      <ul className="divide-y divide-line" aria-label="GST numbers">
        {profile.registrations.map((r) => (
          <li key={r.registrationId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
            <div className="min-w-full flex-1 sm:min-w-0">
              <p className="font-semibold tabular-nums">{r.gstin}</p>
              <p className="text-[13px] text-muted">
                {r.stateName ?? r.stateCode} · {r.locationIds.length ? names(r.locationIds) : several ? 'All other campuses' : 'All campuses'} · from {formatDateOnly(r.startDate)}
                {r.endDate && ` to ${formatDateOnly(r.endDate)}`}
              </p>
            </div>
            <FinanceStatusPill {...statusOf(r)} />
            {(!r.endDate || r.endDate >= todayLocal()) && (
              <Can permission="finance:tax:manage">
                <Button size="sm" variant="outline" onClick={() => setEditing(r)} aria-label={`Edit ${r.gstin}`}>
                  <Pencil /> Edit
                </Button>
                {!r.endDate && (
                  <Button size="sm" variant="outline" onClick={() => setEnding(r)} aria-label={`End ${r.gstin}`}>
                    End
                  </Button>
                )}
              </Can>
            )}
          </li>
        ))}
      </ul>
      {profile.notes.map((n) => (
        <Alert key={n} tone="info" className="mt-2">
          {n}
        </Alert>
      ))}
      {editing && <GstNumberForm profile={profile} number={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {ending && <EndNumber number={ending} onClose={() => setEnding(null)} />}
    </Card>
  );
}
