import { useState } from 'react';
import { useParams } from 'react-router';
import { IMPORT_FIELD_LABELS, IMPORT_FIELDS, IMPORT_REQUIRED_FIELDS, RELATIONSHIP_TYPES, type ImportChoicesDTO, type ImportDTO, type ImportField, type ImportRowDTO, type StudentImportPreviewDTO } from '@shared';
import { Skeleton } from '@/components/ui/skeleton';
import { ColumnMappingStep, IMPORT_STATUS_TEXT, ImportsBackLink } from '@/components/sv/csv-import';
import { ErrorState } from '@/components/sv/error-state';
import { ImportReview, type ImportKind } from '@/components/sv/import-review';
import { PageHeader } from '@/components/sv/page-header';
import { api, ApiError } from '@/lib/api';
import { StudentAllowedValuesButton } from './allowed-values';
import { S, useStudentMutation } from './api';
import { useImport, useImportChoices } from './lifecycle-api';
import { StudentNotFound } from './not-found';

/** Step 1: match the columns, then the server checks every row. */
function MappingStep({ imp, onDone }: { imp: ImportDTO; onDone: () => void }) {
  const save = useStudentMutation(async (mapping: Partial<Record<ImportField, string | null>>) => {
    await api.post<ImportDTO>(`/students/imports/${imp.importId}/map`, { mapping });
    return api.post<ImportDTO>(`/students/imports/${imp.importId}/validate`);
  }, { quiet: true });
  return (
    <ColumnMappingStep
      fields={IMPORT_FIELDS}
      labels={IMPORT_FIELD_LABELS}
      required={IMPORT_REQUIRED_FIELDS}
      matched={imp.mapping}
      headers={imp.headers}
      noun="student"
      checking={save.isPending}
      onCheck={async (mapping) => {
        await save.mutateAsync(mapping);
        onDone();
      }}
    />
  );
}

/** The fields a person picks from a list while fixing a row or changing a value for many rows. */
const GENDERS = ['Male', 'Female', 'Other'];
const FIELD_HINTS: Partial<Record<ImportField, string>> = {
  dateOfBirth: 'Example: 20/05/2014 or 2014-05-20.',
  admissionDate: 'Example: 01/04/2019 or 2019-04-01.',
  guardianPhone: 'Example: +91 98765 43210.',
};

function optionsFor(field: ImportField, choices: ImportChoicesDTO | undefined, className = ''): { value: string; label: string; hint?: string }[] | null {
  const classes = choices?.classes ?? [];
  if (field === 'className') return classes.map((c) => ({ value: c.name, label: c.name, hint: c.code }));
  if (field === 'sectionName') {
    const text = className.trim().toLowerCase();
    const own = classes.find((c) => c.name.toLowerCase() === text || c.code.toLowerCase() === text);
    return [...new Set((own ? own.sections : classes.flatMap((c) => c.sections)).sort())].map((code) => ({ value: code, label: code }));
  }
  if (field === 'gender') return GENDERS.map((g) => ({ value: g, label: g }));
  if (field === 'guardianRelationship') return RELATIONSHIP_TYPES.map((r) => ({ value: r, label: r }));
  return null;
}

/** Step 2: review and import. The screen is shared with the staff import (`ImportReview`); this says what a student file holds. */
function ReviewStep({ imp, onRemap }: { imp: ImportDTO; onRemap: () => void }) {
  const choices = useImportChoices(imp.importId, true);
  const required: readonly ImportField[] = ['studentName', 'className', 'guardianName', ...(imp.mode === 'EXISTING_STUDENTS' ? (['admissionNumber', 'admissionDate'] as const) : [])];
  const kind: ImportKind<ImportField, ImportRowDTO, StudentImportPreviewDTO> = {
    queryKey: S,
    noun: ['student', 'students'],
    different: { button: 'Different Student', text: 'a different student' },
    intro: <p>Every row of your file is below. Fix a row, leave it out, or change one repeated value for all rows at once. Nothing is added to the school until you press Import Ready Rows.</p>,
    fields: IMPORT_FIELDS,
    labels: IMPORT_FIELD_LABELS,
    hints: FIELD_HINTS,
    required: (f) => required.includes(f),
    optionsFor: (f, values) => optionsFor(f, choices.data, values?.className),
    describe: (r) => ({
      name: r.values.studentName ?? '',
      detail: `${[r.values.className, r.values.sectionName].filter(Boolean).join('-')}${r.values.admissionNumber ? ` · ${r.values.admissionNumber}` : ''}`,
      link: r.studentId ? { to: `/students/${r.studentId}`, label: 'Open student' } : null,
    }),
    importNote: 'Each ready row becomes a student with their parent, class and section. Importing again never adds anyone twice.',
    previewLines: (p) => [
      { label: 'Going to', value: `${p.destination.locationName} · ${p.destination.sessionName}` },
      { label: 'Marked “different student”', value: p.acceptedWarnings.toLocaleString('en-IN') },
      ...(p.distribution.length > 0 ? [{ label: 'By class', value: p.distribution.map((d) => `${d.className}: ${d.count.toLocaleString('en-IN')}`).join(' · ') }] : []),
    ],
  };
  return <ImportReview kind={kind} path={`/students/imports/${imp.importId}`} imp={imp} onRemap={onRemap} />;
}

/** `/students/imports/:importId`: match the columns, then review and import the ready rows. */
export function ImportPage() {
  const { importId } = useParams();
  const q = useImport(importId);
  const [remap, setRemap] = useState(false);

  if (q.isLoading) return <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading import" />;
  if (q.error instanceof ApiError && q.error.status === 404) return <StudentNotFound backTo="/students/imports" backLabel="Go To Imports" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const imp = q.data;
  const mapping = remap || imp.status === 'UPLOADED' || imp.status === 'MAPPED';

  return (
    <>
      <ImportsBackLink to="/students/imports" />
      <PageHeader title={imp.fileName} description={`${imp.mode === 'EXISTING_STUDENTS' ? 'Existing students' : 'New admissions'} · ${IMPORT_STATUS_TEXT[imp.status]}`} actions={<StudentAllowedValuesButton sessionId={imp.academicSessionId} locationId={imp.locationId} />} />
      {mapping ? <MappingStep imp={imp} onDone={() => setRemap(false)} /> : <ReviewStep imp={imp} onRemap={() => setRemap(true)} />}
    </>
  );
}
