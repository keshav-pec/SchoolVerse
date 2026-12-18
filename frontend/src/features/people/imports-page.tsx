import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { IMPORT_MAX_BYTES, type StaffImportDTO, type StaffImportMode } from '@shared';
import { useQuery } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { ComboboxField } from '@/components/ui/field';
import { CsvFileField, EarlierImportsCard, IMPORT_STATUS_TEXT, ImportModeCards } from '@/components/sv/csv-import';
import { TabIntro } from '@/components/sv/help';
import { csvUrl } from '@/components/sv/import-review';
import { PageHeader } from '@/components/sv/page-header';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { useActiveLocations } from '../academic/api';
import { AddSuggestedButton, StaffAllowedValuesButton, useStaffLists } from './allowed-values';
import { P, usePeopleMutation } from './api';
import { STAFF_IMPORTS_INTRO } from './help-copy';

const MODES: { value: StaffImportMode; title: string; text: string }[] = [
  { value: 'EXISTING_STAFF', title: 'Current Staff', text: 'People who already work here. They are added as Active.' },
  { value: 'NEW_JOINERS', title: 'New Joiners', text: 'People who are just joining. They are added as Onboarding, and you activate each one when ready.' },
];

/** `/people/imports`: get the sample file and the allowed values, upload a CSV, and open earlier imports. */
export function StaffImportsPage() {
  const navigate = useNavigate();
  const list = useQuery({ queryKey: [...P, 'imports'], queryFn: () => api.get<StaffImportDTO[]>('/employees/imports') });
  const locations = useActiveLocations();
  const { lists, loading, error: listsError } = useStaffLists();
  const [mode, setMode] = useState<StaffImportMode>('EXISTING_STAFF');
  const [chosen, setChosen] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const create = usePeopleMutation((form: FormData) => api.upload<StaffImportDTO>('/employees/imports', form), { quiet: true });

  const places = locations.data ?? [];
  const locationId = chosen ?? (places.find((l) => l.isPrimary) ?? places[0])?.locationId ?? '';
  const missing = loading || listsError ? [] : [...(lists.departmentName.length === 0 ? (['departments'] as const) : []), ...(lists.designationName.length === 0 ? (['designations'] as const) : [])];

  const submit = async () => {
    setError(null);
    if (!locationId) return setError('Choose a location. If the list is empty, add and activate a location in School Setup first.');
    if (!file) return setError('Choose the CSV file to upload.');
    if (file.size > IMPORT_MAX_BYTES) return setError('This file is too large. The maximum size is 2 MB (about 2,000 people).');
    const form = new FormData();
    form.append('mode', mode);
    form.append('locationId', locationId);
    form.append('file', file);
    try {
      const created = await create.mutateAsync(form);
      navigate(`/people/imports/${created.importId}`);
    } catch (err) {
      setError(messageFor(err));
    }
  };

  return (
    <>
      <PageHeader title="Imports" />
      <TabIntro title="How this works" className="mb-4">
        {STAFF_IMPORTS_INTRO}
      </TabIntro>

      {missing.length > 0 && (
        <Alert tone="warning" title={`You have no ${missing.join(' or ')} yet`} className="mb-4">
          <p>Every person needs a department and a designation. Add the common ones now, or add your own on the Departments & Designations page.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {missing.map((kind) => (
              <AddSuggestedButton key={kind} kind={kind} />
            ))}
            <Button asChild size="sm" variant="ghost">
              <Link to="/people/settings">Go To Departments & Designations</Link>
            </Button>
          </div>
        </Alert>
      )}

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>Upload a file</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm">
              <a href={csvUrl('/employees/imports/template.csv')} download>
                <Download /> Download Sample File
              </a>
            </Button>
            <StaffAllowedValuesButton />
          </div>
        </CardHeader>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <ImportModeCards legend="Who is in the file?" modes={MODES} value={mode} onChange={setMode} />
          <ComboboxField
            label="Location"
            required
            containerClassName="sm:max-w-sm"
            value={locationId}
            onChange={setChosen}
            options={places.map((l) => ({ value: l.locationId, label: l.displayName, hint: l.locationCode }))}
            placeholder="Choose…"
            searchPlaceholder="Search locations…"
            hint="Where people work when the Location column is empty or missing."
          />
          <CsvFileField id="staff-import-file" onFile={setFile} hint="In Excel, choose File, then Save As, and pick “CSV (Comma delimited)”. Up to 2,000 rows." />
          {error && <Alert tone="danger">{error}</Alert>}
          <Button type="submit" loading={create.isPending} loadingText="Uploading…">
            <Upload /> Upload And Match Columns
          </Button>
        </form>
      </Card>

      <EarlierImportsCard
        query={list}
        items={(list.data ?? []).map((i) => ({ importId: i.importId, fileName: i.fileName, createdAt: i.createdAt, message: i.summary.message, statusText: IMPORT_STATUS_TEXT[i.status], committed: i.status === 'COMMITTED', href: `/people/imports/${i.importId}` }))}
      />
    </>
  );
}
