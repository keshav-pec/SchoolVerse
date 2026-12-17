import { useState } from 'react';
import { Link } from 'react-router';
import { codeFromName, EMPLOYEE_CATEGORIES, EMPLOYEE_CATEGORY_LABELS, EMPLOYMENT_TYPE_SUGGESTIONS, STAFF_IMPORT_FIELD_LABELS, type StaffImportField } from '@shared';
import { Copy, ListChecks, Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { ComboboxOption } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import type { IssueValue } from '@/components/sv/import-review';
import { Modal } from '@/components/sv/modal';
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

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error('Copying did not work. Select the text and copy it yourself.');
  }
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
        const label = STAFF_IMPORT_FIELD_LABELS[field];
        const options = lists[field];
        const kind = field === 'departmentName' ? 'departments' : field === 'designationName' ? 'designations' : null;
        return (
          <section key={field} aria-label={label} className="rounded-xl border border-line p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold">
                  {label} <span className="font-normal text-muted">· {need}</span>
                </h3>
                <p className="text-[13px] text-muted">{note}</p>
              </div>
              {options.length > 0 && (
                <Button size="sm" variant="ghost" aria-label={`Copy the ${label.toLowerCase()} list`} onClick={() => void copy(options.map((o) => o.value).join('\n'), `${label} list copied. Paste it into your sheet.`)}>
                  <Copy /> Copy List
                </Button>
              )}
            </div>
            {options.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {options.map((o) => (
                  <li key={`${o.value}|${o.hint ?? ''}`}>
                    <button type="button" aria-label={`Copy ${o.value}`} onClick={() => void copy(o.value, `“${o.value}” copied.`)} className="rounded-lg border border-line bg-canvas px-2.5 py-1 text-left text-[13px] font-semibold select-text hover:border-brand/50 hover:bg-brand-soft">
                      {o.value}
                    </button>
                  </li>
                ))}
              </ul>
            ) : kind ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
                <span>You have no {kind} yet.</span>
                <AddSuggestedButton kind={kind} />
              </div>
            ) : (
              <p className="mt-2 text-[13px]">
                You have no active location yet.{' '}
                <Link to="/school-setup/locations" className="font-semibold text-brand hover:underline">
                  Go To Locations
                </Link>
              </p>
            )}
          </section>
        );
      })}
      <p className="text-[13px] text-muted">
        Something missing?{' '}
        <Link to="/people/settings" className="font-semibold text-brand hover:underline">
          Go To Departments & Designations
        </Link>
      </p>
      <section aria-label="Other columns">
        <h3 className="text-sm font-bold">How to write the other columns</h3>
        <dl className="mt-1 space-y-1 text-[13px]">
          {OTHER_COLUMNS.map((c) => (
            <div key={c.label} className="grid gap-x-3 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">{c.label}</dt>
              <dd className="text-muted">{c.text}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

/** “See Allowed Values”: what can be typed in each pick-one column of the sheet, read live from the school's own lists. */
export function AllowedValuesButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ListChecks /> See Allowed Values
      </Button>
      <Modal open={open} onOpenChange={setOpen} title="Allowed values" description="What you can write in each column of the sheet. Press a value to copy it. Capital letters do not matter." className="max-w-2xl">
        <AllowedValuesBody />
      </Modal>
    </>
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
