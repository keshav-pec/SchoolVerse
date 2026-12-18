import { Link } from 'react-router';
import { IMPORT_FIELD_LABELS, RELATIONSHIP_TYPES } from '@shared';
import { Skeleton } from '@/components/ui/skeleton';
import { AllowedValueList, AllowedValuesButton, OtherColumns } from '@/components/sv/allowed-values';
import { ErrorState } from '@/components/sv/error-state';
import { useImportChoicesFor } from './lifecycle-api';

const GENDERS = ['Male', 'Female', 'Other'];

const OTHER_COLUMNS: { label: string; text: string }[] = [
  { label: 'Student name', text: 'Required. The full name in one column.' },
  { label: 'Parent name', text: 'Required. Father, mother or guardian.' },
  { label: 'Admission number', text: 'Needed for existing students. For new admissions, leave it empty if your school makes the numbers.' },
  { label: 'Admission date', text: 'Needed for existing students. Day first, for example 01/04/2019.' },
  { label: 'Date of birth', text: 'Optional. Day first, for example 20/05/2014.' },
  { label: 'Roll number', text: 'Optional. Needs a section.' },
  { label: 'Parent phone', text: 'Optional. 10 digits, for example 98765 43210.' },
  { label: 'Parent email', text: 'Optional. For example name@gmail.com.' },
];

function Body({ sessionId, locationId }: { sessionId: string | undefined; locationId: string | undefined }) {
  const choices = useImportChoicesFor(sessionId, locationId);
  if (!sessionId || !locationId) return <p className="text-[13px]">Choose a school year and campus at the top of the page first.</p>;
  if (choices.isLoading) return <Skeleton className="h-64" role="status" aria-label="Loading the lists" />;
  if (choices.isError || !choices.data) return <ErrorState error={choices.error} onRetry={() => void choices.refetch()} retrying={choices.isFetching} />;
  const classes = choices.data.classes;
  const withSections = classes.filter((c) => c.sections.length > 0);
  const sectionCodes = [...new Set(withSections.flatMap((c) => c.sections))].sort();
  return (
    <div className="space-y-4">
      <AllowedValueList
        label={IMPORT_FIELD_LABELS.className}
        need="Required"
        note="The class name or its short code. VIII, Class 8 and 8 all work."
        values={classes.map((c) => ({ value: c.name, hint: c.code }))}
        empty={
          <p>
            This campus has no classes in this year yet.{' '}
            <Link to="/academics" className="font-semibold text-brand hover:underline">
              Go To Academic Setup
            </Link>
          </p>
        }
      />
      <AllowedValueList
        label={IMPORT_FIELD_LABELS.sectionName}
        need="Optional"
        note="Only the letter, such as A. Leave it empty to place the student in a section later."
        values={sectionCodes.map((code) => ({ value: code }))}
        empty={<p>No class has sections yet. Leave this column empty.</p>}
      >
        <dl className="mt-2 space-y-1 text-[13px]">
          {withSections.map((c) => (
            <div key={c.name} className="grid gap-x-3 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">{c.name}</dt>
              <dd className="text-muted">{c.sections.join(', ')}</dd>
            </div>
          ))}
        </dl>
      </AllowedValueList>
      <AllowedValueList label={IMPORT_FIELD_LABELS.gender} need="Optional" note="M, F, Boy and Girl also work." values={GENDERS.map((g) => ({ value: g }))} />
      <AllowedValueList
        label={IMPORT_FIELD_LABELS.guardianRelationship}
        need="Optional"
        note="How the parent is related to the student. Left empty, we use Father or Mother if the parent column’s heading says so, or else Other."
        values={RELATIONSHIP_TYPES.map((r) => ({ value: r }))}
      />
      <OtherColumns items={OTHER_COLUMNS} />
    </div>
  );
}

/** “See Allowed Values” for a student file: the classes and sections of this campus and year (read live), and the fixed lists. */
export function StudentAllowedValuesButton({ sessionId, locationId, where }: { sessionId: string | undefined; locationId: string | undefined; where?: string }) {
  return (
    <AllowedValuesButton description={`What you can write in each column of the sheet${where ? `, for ${where}` : ''}. Press a value to copy it. Capital letters do not matter.`}>
      <Body sessionId={sessionId} locationId={locationId} />
    </AllowedValuesButton>
  );
}
