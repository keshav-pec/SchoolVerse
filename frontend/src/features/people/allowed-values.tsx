import { useState } from 'react';
import { Link } from 'react-router';
import { codeFromName, EMPLOYEE_CATEGORIES, EMPLOYEE_CATEGORY_LABELS, EMPLOYMENT_TYPE_SUGGESTIONS, STAFF_IMPORT_FIELD_LABELS, type StaffImportField } from '@shared';
import { Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { ComboboxOption } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/skeleton';
import { AllowedValueList, AllowedValuesButton, OtherColumns } from '@/components/sv/allowed-values';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import type { IssueValue } from '@/components/sv/import-review';
import { api } from '@/lib/api';
import { FormProblem } from '@/lib/errors';
import { useActiveLocations } from '../academic/api';
import { useAddSuggestedMasters, useDepartments, useDesignations } from './api';

/** The columns of a staff file that are picked from a list. */
type ListField = Extract<StaffImportField, 'employeeCategory' | 'departmentName' | 'designationName' | 'locationName' | 'employmentType'>;

/** The school's own lists, the same ones Add Employee offers: the popup, Fix Row and “change for every row” all read these. */
export function useStaffLists() {
  const departments = useDepartments();
  const designations = useDesignations();
  const locations = useActiveLocations();
  const active = (items: { name: string; code: string; status: string }[] | undefined): ComboboxOption[] => (items ?? []).filter((m) => m.status === 'ACTIVE').map((m) => ({ value: m.name, label: m.name }));
  const lists: Record<ListField, ComboboxOption[]> = {
    employeeCategory: EMPLOYEE_CATEGORIES.map((c) => ({ value: EMPLOYEE_CATEGORY_LABELS[c], label: EMPLOYEE_CATEGORY_LABELS[c] })),
    departmentName: active(departments.data),
    designationName: active(designations.data),
    locationName: (locations.data ?? []).map((l) => ({ value: l.displayName, label: l.displayName, hint: l.locationCode })),
    employmentType: EMPLOYMENT_TYPE_SUGGESTIONS.map((t) => ({ value: t, label: t })),
  };
  const queries = [departments, designations, locations];
  return {
    lists,
    loading: queries.some((q) => q.isLoading),
    error: queries.find((q) => q.isError)?.error ?? null,
    retry: () => queries.forEach((q) => void q.refetch()),
  };
}

const LIST_NOTES: { field: ListField; need: string; note: string }[] = [
  { field: 'employeeCategory', need: 'Required', note: 'Teaching staff take classes. Everyone else is Non-teaching staff.' },
  { field: 'departmentName', need: 'Required', note: 'The team they belong to.' },
  { field: 'designationName', need: 'Required', note: 'Their job title.' },
  { field: 'locationName', need: 'Optional', note: 'Leave it empty to use the location you choose when you upload.' },
  { field: 'employmentType', need: 'Optional', note: 'These are suggestions. You can write your own.' },
];

const OTHER_COLUMNS: { label: string; text: string }[] = [
  { label: 'First name, Last name', text: 'Required. One column with the full name also works.' },
  { label: 'Joining date', text: 'Required. Day first, for example 01/04/2019.' },
  { label: 'Employee code', text: 'Optional. Leave it empty and we make one, such as FAC-015.' },
  { label: 'Phone', text: 'Optional. 10 digits, for example 98765 43210.' },
  { label: 'Email', text: 'Optional. For example name@school.edu.in.' },
];

/** The starter list, for a school that has no departments or designations yet. */
export function AddSuggestedButton({ kind }: { kind: 'departments' | 'designations' }) {
  const add = useAddSuggestedMasters(kind);
  return (
    <Button size="sm" variant="outline" onClick={add.run} loading={add.pending} loadingText="Adding…">
      <Sparkles /> Add Suggested {kind === 'departments' ? 'Departments' : 'Designations'}
    </Button>
  );
}

function AllowedValuesBody() {
  const { lists, loading, error, retry } = useStaffLists();
  if (loading) return <Skeleton className="h-64" role="status" aria-label="Loading the lists" />;
  if (error) return <ErrorState error={error} onRetry={retry} />;
  return (
    <div className="space-y-4">
      {LIST_NOTES.map(({ field, need, note }) => {
        const kind = field === 'departmentName' ? 'departments' : field === 'designationName' ? 'designations' : null;
        return (
          <AllowedValueList
            key={field}
            label={STAFF_IMPORT_FIELD_LABELS[field]}
            need={need}
            note={note}
            values={lists[field].map((o) => ({ value: o.value }))}
            empty={
              kind ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span>You have no {kind} yet.</span>
                  <AddSuggestedButton kind={kind} />
                </div>
              ) : (
                <p>
                  You have no active location yet.{' '}
                  <Link to="/school-setup/locations" className="font-semibold text-brand hover:underline">
                    Go To Locations
                  </Link>
                </p>
              )
            }
          />
        );
      })}
      <p className="text-[13px] text-muted">
        Something missing?{' '}
        <Link to="/people/settings" className="font-semibold text-brand hover:underline">
          Go To Departments & Designations
        </Link>
      </p>
      <OtherColumns items={OTHER_COLUMNS} />
    </div>
  );
}

/** “See Allowed Values”: what can be typed in each pick-one column of the sheet, read live from the school's own lists. */
export function StaffAllowedValuesButton() {
  return (
    <AllowedValuesButton>
      <AllowedValuesBody />
    </AllowedValuesButton>
  );
}

/** A department or designation the file uses and the school does not have yet: add it here, and every row that uses it is right. */
export function AddToListButton({ value, recheck }: { value: IssueValue<StaffImportField>; recheck: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const kind = value.field === 'departmentName' ? 'departments' : value.field === 'designationName' ? 'designations' : null;
  if (!kind || !value.value) return null;
  const noun = kind === 'departments' ? 'department' : 'designation';
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <Plus /> Add As New {noun === 'department' ? 'Department' : 'Designation'}
      </Button>
      {open && (
        <ConfirmDialog
          open
          onOpenChange={setOpen}
          icon={<Plus className="size-5" />}
          title={`Add “${value.value}” as a new ${noun}?`}
          description={`It is added to your school’s list of ${kind}, and ${value.count === 1 ? 'the row that uses it is' : `the ${value.count} rows that use it are`} checked again. If it is only a spelling mistake, cancel and choose the right one instead.`}
          confirmLabel={noun === 'department' ? 'Add Department' : 'Add Designation'}
          loadingLabel="Adding…"
          onConfirm={async () => {
            const code = codeFromName(value.value);
            if (!code) throw new FormProblem(`Add this one on the Departments & Designations page, because it needs a code in English letters.`);
            await api.post(`/${kind}`, { name: value.value, code });
            await recheck();
            toast.success(`“${value.value}” added.`);
          }}
        />
      )}
    </>
  );
}
