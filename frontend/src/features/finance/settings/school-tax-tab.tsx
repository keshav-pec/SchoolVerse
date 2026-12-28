import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { LEGAL_FORMS, type LegalEntityDTO, type LegalForm } from '@shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { ComboboxField, TextField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Can } from '@/components/sv/can';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { useAuth } from '@/lib/auth';
import { SaveButton } from '@/components/sv/save-button';
import { financeApi, useFinanceMutation, useLegalEntity } from '../api';
import { SCHOOL_INTRO } from '../help-copy';
import { GST_STATE_OPTIONS } from '../states';
import { ErrorBanner } from '../error-banner';

const FORM_LABELS: Record<LegalForm, string> = { TRUST: 'Trust', SOCIETY: 'Society', COMPANY: 'Company', PROPRIETORSHIP: 'Proprietorship', OTHER: 'Other' };

/** School Details: the legal name, state and address on bills. GST numbers and tax codes moved to the GST page, so this links to it. */
export function SchoolTaxTab() {
  const entity = useLegalEntity();
  return (
    <div className="space-y-4">
      <TabIntro title="How this works" need="required">
        {SCHOOL_INTRO}
      </TabIntro>
      {entity.isLoading && <Skeleton className="h-48" role="status" aria-label="Loading" />}
      {entity.isError && <ErrorState error={entity.error} onRetry={() => void entity.refetch()} retrying={entity.isFetching} />}
      {entity.data && <SchoolForm key={`${entity.data.name}-${entity.data.stateCode ?? ''}`} entity={entity.data} />}
      <Can permission="finance:gst:view">
        <Card aria-label="GST" className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            <b>GST number and tax codes</b>
            <span className="block text-muted">These are on the GST page.</span>
          </p>
          <Button asChild variant="outline">
            <Link to="/finance/gst?tab=settings">
              Open GST Settings <ArrowRight />
            </Link>
          </Button>
        </Card>
      </Can>
    </div>
  );
}

function SchoolForm({ entity }: { entity: LegalEntityDTO }) {
  const { can } = useAuth();
  const [name, setName] = useState(entity.name);
  const [legalForm, setLegalForm] = useState<LegalForm>(entity.legalForm);
  const [address, setAddress] = useState(entity.address ?? '');
  const [pan, setPan] = useState('');
  const [stateCode, setStateCode] = useState(entity.stateCode ?? '');
  const [error, setError] = useState<unknown>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const save = useFinanceMutation(
    () => financeApi.updateEntity({ name: name.trim(), legalForm, address: address.trim() || null, stateCode: stateCode || null, ...(pan.trim() ? { pan: pan.trim().toUpperCase() } : {}) }),
    { success: 'School details saved.', quiet: true },
  );
  const canEdit = can('finance:setup:manage');
  return (
    <Card aria-label="School details">
      <CardHeader>
        <HelpHeading title="School details" help={<p>This is the school’s legal name as it will appear on bills. The state decides how GST is split: CGST + SGST inside the state.</p>} />
      </CardHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Legal name" required value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} maxLength={150} />
        <ComboboxField label="Kind of organisation" required value={legalForm} onChange={(v) => setLegalForm(v as LegalForm)} disabled={!canEdit} options={LEGAL_FORMS.map((f) => ({ value: f, label: FORM_LABELS[f] }))} searchPlaceholder="Search…" />
        <ComboboxField label="State" required value={stateCode} onChange={setStateCode} disabled={!canEdit} placeholder="Choose…" searchPlaceholder="Search states…" options={GST_STATE_OPTIONS} hint="Needed so tax can be worked out." />
        <TextField label="PAN" value={pan} onChange={(e) => setPan(e.target.value)} disabled={!canEdit} placeholder={entity.pan ?? 'ABCDE1234F'} hint={entity.pan ? `Saved as ${entity.pan}. Type a new one only to change it.` : 'Optional.'} maxLength={10} error={fields.pan} />
        <TextareaField containerClassName="sm:col-span-2" label="Address" value={address} onChange={(e) => setAddress(e.target.value)} disabled={!canEdit} hint="Optional. Printed on bills." maxLength={300} />
      </div>
      {error !== null && <ErrorBanner error={error} className="mt-3" />}
      <Can permission="finance:setup:manage">
        <div className="mt-4 flex justify-end">
          <SaveButton
            needs={[!name.trim() && 'Legal name', !stateCode && 'State']}
            loading={save.isPending}
            loadingText="Saving…"
            onClick={async () => {
              setError(null);
              setFields({});
              try {
                await save.mutateAsync();
              } catch (e) {
                const f = (e as { fieldErrors?: Record<string, string> }).fieldErrors ?? {};
                setFields(f);
                setError(Object.keys(f).some((k) => k !== 'pan') || Object.keys(f).length === 0 ? e : null);
              }
            }}
          >
            Save Changes
          </SaveButton>
        </div>
      </Can>
    </Card>
  );
}
