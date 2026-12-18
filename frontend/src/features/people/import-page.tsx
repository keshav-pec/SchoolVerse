import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { STAFF_IMPORT_FIELD_LABELS, STAFF_IMPORT_FIELDS, STAFF_IMPORT_REQUIRED_FIELDS, type StaffImportDTO, type StaffImportField, type StaffImportPreviewDTO, type StaffImportRowDTO } from '@shared';
import { useQuery } from '@tanstack/react-query';
import { SearchX } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ColumnMappingStep, IMPORT_STATUS_TEXT, ImportsBackLink } from '@/components/sv/csv-import';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { ImportReview, type ImportKind } from '@/components/sv/import-review';
import { PageHeader } from '@/components/sv/page-header';
import { api, ApiError } from '@/lib/api';
import { AddToListButton, StaffAllowedValuesButton, useStaffLists } from './allowed-values';
import { P, usePeopleMutation } from './api';

/** Fields every person needs. Their columns may be missing from the file, because each can be set for everyone on the review screen. */
const NEEDED: readonly StaffImportField[] = ['firstName', 'employeeCategory', 'joiningDate', 'departmentName', 'designationName'];

const SET_LATER = 'Not in the file? You can set it for everyone in the next step.';
const COLUMN_HINTS: Partial<Record<StaffImportField, string>> = {
  lastName: 'Not needed when one column holds the full name.',
  employeeCategory: SET_LATER,
  departmentName: SET_LATER,
  designationName: SET_LATER,
  employeeCode: 'Not in the file? We make a code for each person.',
  locationName: 'Not in the file? We use the location you chose.',
};

const FIELD_HINTS: Partial<Record<StaffImportField, string>> = {
  lastName: 'Leave it empty if First name has the full name.',
  joiningDate: 'Day first, for example 01/04/2019.',
  employeeCode: 'Leave it empty and we make one.',
  locationName: 'Leave it empty to use the location you chose for this file.',
  officialPhone: 'Example: 98765 43210.',
  personalPhone: 'Example: 98765 43210.',
};

const tally = (items: { name: string; count: number }[]) => items.map((i) => `${i.name}: ${i.count.toLocaleString('en-IN')}`).join(' · ');

/** Step 1: match the columns, then the server checks every row. */
function MappingStep({ imp, onDone }: { imp: StaffImportDTO; onDone: () => void }) {
  const save = usePeopleMutation(
    async (mapping: Partial<Record<StaffImportField, string | null>>) => {
      await api.post<StaffImportDTO>(`/employees/imports/${imp.importId}/map`, { mapping });
      return api.post<StaffImportDTO>(`/employees/imports/${imp.importId}/validate`);
    },
    { quiet: true },
  );
  return (
    <ColumnMappingStep
      fields={STAFF_IMPORT_FIELDS}
      labels={STAFF_IMPORT_FIELD_LABELS}
      required={STAFF_IMPORT_REQUIRED_FIELDS}
      hints={COLUMN_HINTS}
      matched={imp.mapping}
      headers={imp.headers}
      noun="person"
      checking={save.isPending}
      onCheck={async (mapping) => {
        await save.mutateAsync(mapping);
        onDone();
      }}
    />
  );
}

/** Step 2: review and import, on the screen shared with the student import. */
function ReviewStep({ imp, onRemap }: { imp: StaffImportDTO; onRemap: () => void }) {
  const { lists } = useStaffLists();
  const kind: ImportKind<StaffImportField, StaffImportRowDTO, StaffImportPreviewDTO> = {
    queryKey: P,
    noun: ['person', 'people'],
    different: { button: 'Different Person', text: 'a different person' },
    intro: <p>Fix what is marked “Must fix”: change one wrong value for all rows at once, press Fix Row, or leave a row out. Nobody is added until you press Import Ready Rows.</p>,
    fields: STAFF_IMPORT_FIELDS,
    labels: STAFF_IMPORT_FIELD_LABELS,
    hints: FIELD_HINTS,
    // One cell may hold the full name (“Leela Nambiar”); the server splits it.
    required: (f, values) => NEEDED.includes(f) || (f === 'lastName' && !/\S\s+\S/.test(values.firstName ?? '')),
    // Employment type is free text, so it has no fixed list here.
    optionsFor: (f) => (f === 'employeeCategory' || f === 'departmentName' || f === 'designationName' || f === 'locationName' ? lists[f] : null),
    describe: (r) => ({
      name: [r.values.firstName, r.values.lastName].filter(Boolean).join(' '),
      detail: [r.values.employeeCode?.toUpperCase(), r.values.designationName, r.values.departmentName].filter(Boolean).join(' · '),
      link: r.employeeId ? { to: `/people/${r.employeeId}`, label: 'Open profile' } : null,
    }),
    importNote: `Each ready row becomes an employee, added as ${imp.mode === 'EXISTING_STAFF' ? 'Active' : 'Onboarding'}. No login is created and no email is sent. Importing again never adds anyone twice.`,
    previewLines: (p) => [
      { label: 'Going to', value: tally(p.byLocation) || '—' },
      ...(p.codesToMake > 0 ? [{ label: 'Codes we will make', value: p.codesToMake.toLocaleString('en-IN') }] : []),
      ...(p.byCategory.length > 0 ? [{ label: 'By category', value: tally(p.byCategory) }] : []),
    ],
    valueAction: (value, recheck) => <AddToListButton value={value} recheck={recheck} />,
  };
  return (
    <ImportReview
      kind={kind}
      path={`/employees/imports/${imp.importId}`}
      imp={imp}
      onRemap={onRemap}
      afterImport={(summary) => (
        <Alert tone="success" title={`${summary.imported.toLocaleString('en-IN')} ${summary.imported === 1 ? 'person is' : 'people are'} now in Faculty & Staff`}>
          <p>Next, open a person to give them classes or responsibilities and to create their login.</p>
          <Button asChild size="sm" variant="outline" className="mt-2">
            <Link to="/people">Go To Faculty & Staff</Link>
          </Button>
        </Alert>
      )}
    />
  );
}

/** `/people/imports/:importId`: match the columns, then review and import the ready rows. */
export function StaffImportPage() {
  const { importId } = useParams();
  const q = useQuery({ queryKey: [...P, 'import', importId], queryFn: () => api.get<StaffImportDTO>(`/employees/imports/${importId}`), retry: false });
  const [remap, setRemap] = useState(false);

  if (q.isLoading) return <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading import" />;
  if (q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 400)) {
    return (
      <EmptyState
        illustration={<SearchX className="size-14 text-muted" aria-hidden="true" />}
        title="Import not found"
        description="The link may be wrong. All your files are on the Imports page."
        action={
          <Button asChild variant="outline">
            <Link to="/people/imports">Go To Imports</Link>
          </Button>
        }
      />
    );
  }
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const imp = q.data;
  const mapping = remap || imp.status === 'UPLOADED' || imp.status === 'MAPPED';

  return (
    <>
      <ImportsBackLink to="/people/imports" />
      <PageHeader title={imp.fileName} description={`${imp.mode === 'EXISTING_STAFF' ? 'Current staff' : 'New joiners'} · ${IMPORT_STATUS_TEXT[imp.status]}`} actions={<StaffAllowedValuesButton />} />
      {mapping && imp.ignoredHeaders.length > 0 && (
        <Alert tone="info" title="Some private columns were left out" className="mb-4">
          We did not read or save: {imp.ignoredHeaders.join(', ')}. After the import, add birth dates, government IDs and bank details on each person’s IDs & Bank tab, where they are protected. Salaries belong in Payroll.
        </Alert>
      )}
      {mapping ? <MappingStep imp={imp} onDone={() => setRemap(false)} /> : <ReviewStep imp={imp} onRemap={() => setRemap(true)} />}
    </>
  );
}
