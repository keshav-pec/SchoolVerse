import { useState } from 'react';
import { Link } from 'react-router';
import type { GstAnswer, GstProfileDTO, GstSells } from '@shared';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { TextField } from '@/components/ui/field';
import { SaveButton } from '@/components/sv/save-button';
import { ApiError } from '@/lib/api';
import { useFinanceMutation, useLegalEntity } from '../finance/api';
import { ChoiceCards } from '../finance/collect/shared';
import { ErrorBanner } from '../finance/error-banner';
import { gstApi } from './api';

type Choice<T extends string> = { value: T; label: string; hint: string };

const REGISTERED: Choice<GstAnswer>[] = [
  { value: 'YES', label: 'Yes', hint: 'It has a GST number (GSTIN).' },
  { value: 'NO', label: 'No', hint: 'It has no GST number.' },
  { value: 'NOT_SURE', label: 'Not Sure', hint: 'I will ask our accountant.' },
];
const SELLS: Choice<GstSells>[] = [
  { value: 'EXEMPT_ONLY', label: 'Only Education', hint: 'Tuition, admission and exam fees.' },
  { value: 'ALSO_TAXABLE', label: 'Education And Other Things', hint: 'We sell uniforms at the school counter.' },
  { value: 'NOT_SURE', label: 'Not Sure', hint: 'I will ask our accountant.' },
];
const RECOGNISED: Choice<GstAnswer>[] = [
  { value: 'YES', label: 'Yes', hint: 'A CBSE, ICSE or state board school.' },
  { value: 'NO', label: 'No', hint: 'A coaching centre, for example.' },
  { value: 'NOT_SURE', label: 'Not Sure', hint: 'I will find out.' },
];

const labelOf = <T extends string>(choices: Choice<T>[], value: T | null) => choices.find((c) => c.value === value)?.label ?? 'Not answered';

/** The three answers in one short list, for the Overview. */
export function AnswerList({ profile }: { profile: GstProfileDTO }) {
  const rows = [
    ['Registered for GST', labelOf(REGISTERED, profile.registered)],
    ['What the school sells', labelOf(SELLS, profile.sells)],
    ['Recognised school', labelOf(RECOGNISED, profile.recognised)],
  ] as const;
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-3" aria-label="Your answers">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className="text-[13px] text-muted">{label}</dt>
          <dd className="font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Question<T extends string>({ title, choices, value, onChange, error }: { title: string; choices: Choice<T>[]; value: T | null; onChange: (v: T) => void; error?: string }) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">
        {title}
        <span aria-hidden="true" className="ml-0.5 text-danger">
          *
        </span>
      </p>
      <ChoiceCards<T> label={title} value={value} onChange={onChange} options={choices} className="grid-cols-1 sm:grid-cols-3" />
      {error && (
        <p role="alert" className="text-[13px] font-medium text-danger">
          {error}{' '}
          <Link to="/finance/gst?tab=settings" className="font-semibold text-brand hover:underline">
            Open GST Numbers
          </Link>
        </p>
      )}
    </div>
  );
}

/** The whole of GST Setup: three questions with everyday examples. What SchoolVerse already knows is shown, not asked. */
export function QuestionsCard({ profile, onDone, onCancel }: { profile: GstProfileDTO; onDone: () => void; onCancel?: () => void }) {
  const entity = useLegalEntity();
  const [registered, setRegistered] = useState(profile.registered);
  const [sells, setSells] = useState(profile.sells);
  const [recognised, setRecognised] = useState(profile.recognised);
  const [note, setNote] = useState(profile.note ?? '');
  const save = useFinanceMutation(() => gstApi.saveProfile({ registered, sells, recognised, ...(note.trim() ? { note: note.trim() } : {}) }), { success: 'Answers saved.', quiet: true });
  const numberError = save.error instanceof ApiError ? save.error.fieldErrors.registered : undefined;
  const e = entity.data;
  return (
    <Card aria-label="GST questions">
      <CardHeader>
        <CardTitle>Three questions about GST</CardTitle>
      </CardHeader>
      {e && (
        <p className="-mt-1 mb-4 text-sm text-muted">
          For <b className="text-ink">{e.name}</b>
          {e.stateName && `, ${e.stateName}`}.{' '}
          <Link to="/finance/settings?tab=school" className="font-semibold text-brand hover:underline">
            {e.stateName ? 'Change School Details' : 'Add The State'}
          </Link>
        </p>
      )}
      <div className="space-y-5">
        <Question title="Is the school registered for GST?" choices={REGISTERED} value={registered} onChange={setRegistered} error={numberError} />
        <Question title="What does the school sell to families?" choices={SELLS} value={sells} onChange={setSells} />
        <Question title="Is it a recognised school (pre-school to Class XII)?" choices={RECOGNISED} value={recognised} onChange={setRecognised} />
        <TextField label="Note" value={note} onChange={(ev) => setNote(ev.target.value)} hint="Optional. Example: Checked with our accountant." maxLength={500} />
        {save.error && !numberError && <ErrorBanner error={save.error} />}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onCancel && (
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <SaveButton needs={[!registered && 'Registered for GST', !sells && 'What the school sells', !recognised && 'Recognised school']} loading={save.isPending} loadingText="Saving…" onClick={() => save.mutate(undefined, { onSuccess: onDone })}>
            Save Answers
          </SaveButton>
        </div>
      </div>
    </Card>
  );
}
