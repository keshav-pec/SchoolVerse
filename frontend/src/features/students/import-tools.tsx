import { useEffect, useState } from 'react';
import { IMPORT_COMMIT_BATCH, IMPORT_FIELD_LABELS, IMPORT_FIELDS, RELATIONSHIP_TYPES, type ImportChoicesDTO, type ImportCommitResultDTO, type ImportDTO, type ImportField, type ImportIssueGroupDTO, type ImportRowDTO, type StudentImportPreviewDTO } from '@shared';
import { Pencil, Rocket } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { ComboboxField, TextField } from '@/components/ui/field';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { api } from '@/lib/api';
import { FormProblem, messageFor } from '@/lib/errors';
import { S, useStudentMutation } from './api';
import { useImportPreview } from './lifecycle-api';

/** The fields a person can pick from a list while fixing a row or changing a value for many rows. */
const GENDERS = ['Male', 'Female', 'Other'];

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

const FIELD_HINTS: Partial<Record<ImportField, string>> = {
  dateOfBirth: 'Example: 20/05/2014 or 2014-05-20.',
  admissionDate: 'Example: 01/04/2019 or 2019-04-01.',
  guardianPhone: 'Example: +91 98765 43210.',
};

/** Fix one row without uploading the file again. Only the values that were changed are sent, then the file is checked again. */
export function FixRowDialog({ imp, row, choices, onClose }: { imp: ImportDTO; row: ImportRowDTO; choices: ImportChoicesDTO | undefined; onClose: () => void }) {
  const [values, setValues] = useState<Partial<Record<ImportField, string>>>(row.values);
  const save = useStudentMutation(
    async (changed: Partial<Record<ImportField, string>>) => {
      await api.patch(`/students/imports/${imp.importId}/rows/${row.rowId}`, { values: changed });
      return api.post<ImportDTO>(`/students/imports/${imp.importId}/validate`);
    },
    { quiet: true },
  );
  const set = (field: ImportField) => (v: string) => setValues((x) => ({ ...x, [field]: v }));
  const existing = imp.mode === 'EXISTING_STUDENTS';
  const required: Partial<Record<ImportField, boolean>> = { studentName: true, className: true, guardianName: true, admissionNumber: existing, admissionDate: existing };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      icon={<Pencil className="size-5" />}
      title={`Fix row ${row.rowNumber}`}
      description="Change what is wrong, then save. The file is checked again. Your original file is not changed."
      confirmLabel="Save Changes"
      loadingLabel="Saving…"
      onConfirm={async () => {
        const changed = Object.fromEntries(IMPORT_FIELDS.filter((f) => (values[f] ?? '') !== (row.values[f] ?? '')).map((f) => [f, (values[f] ?? '').trim()]));
        if (Object.keys(changed).length === 0) throw new FormProblem('Change at least one value, or close this window.');
        await save.mutateAsync(changed);
        toast.success(`Row ${row.rowNumber} saved and checked again.`);
      }}
    >
      <div className="grid max-h-[50vh] gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
        {IMPORT_FIELDS.map((f) => {
          const options = optionsFor(f, choices, values.className ?? '');
          const current = values[f] ?? '';
          if (options) {
            const all = [...(f === 'className' ? [] : [{ value: '', label: 'Not given' }]), ...options, ...(current && !options.some((o) => o.value === current) ? [{ value: current, label: current, hint: 'Not found' }] : [])];
            return <ComboboxField key={f} label={IMPORT_FIELD_LABELS[f]} required={required[f]} value={current} onChange={set(f)} options={all} placeholder="Choose…" searchPlaceholder="Search…" />;
          }
          return <TextField key={f} label={IMPORT_FIELD_LABELS[f]} required={required[f]} value={current} onChange={(e) => set(f)(e.target.value)} hint={FIELD_HINTS[f]} />;
        })}
      </div>
    </ConfirmDialog>
  );
}

/** “‘Class Eight’ · 120 rows → [Class 8] Change All”: one choice for every row that has the same wrong value. */
export function ValueFixers({ importId, group, choices }: { importId: string; group: ImportIssueGroupDTO; choices: ImportChoicesDTO | undefined }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState<{ field: ImportField; from: string; to: string; count: number } | null>(null);
  const change = useStudentMutation(async (vars: { field: ImportField; from: string; to: string }) => {
    await api.post(`/students/imports/${importId}/bulk-fix`, vars);
    return api.post<ImportDTO>(`/students/imports/${importId}/validate`);
  });
  const fixable = group.values.filter((v) => optionsFor(v.field, choices) !== null);
  if (fixable.length === 0) return null;
  return (
    <ul className="mt-2 space-y-2" aria-label="Change a value for every row">
      {fixable.map((v) => {
        const key = `${v.field}|${v.value}`;
        const shown = v.value ? `“${v.value}”` : 'blank';
        return (
          <li key={key} className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="font-semibold">
              {IMPORT_FIELD_LABELS[v.field]} {shown}
            </span>
            <span className="text-muted">
              · {v.count} row{v.count === 1 ? '' : 's'} · change to
            </span>
            <Combobox aria-label={`New ${IMPORT_FIELD_LABELS[v.field].toLowerCase()} for ${shown}`} className="h-8 w-44" value={picked[key] ?? ''} onChange={(to) => setPicked((p) => ({ ...p, [key]: to }))} options={optionsFor(v.field, choices) ?? []} placeholder="Choose…" searchPlaceholder="Search…" />
            <Button size="sm" variant="outline" disabled={!picked[key]} title={picked[key] ? undefined : 'Choose the new value first'} onClick={() => setAsking({ field: v.field, from: v.value, to: picked[key]!, count: v.count })}>
              Change All
            </Button>
          </li>
        );
      })}
      {asking && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          icon={<Pencil className="size-5" />}
          title={`Change ${asking.count} row${asking.count === 1 ? '' : 's'}?`}
          description={`${IMPORT_FIELD_LABELS[asking.field]} ${asking.from ? `“${asking.from}”` : '(blank)'} becomes “${asking.to}” in ${asking.count} row${asking.count === 1 ? '' : 's'}. Each row is checked again, so some may still need fixing.`}
          confirmLabel="Change Rows"
          loadingLabel="Changing…"
          onConfirm={async () => {
            const { count, ...vars } = asking;
            await change.mutateAsync(vars);
            toast.success(`${count} row${count === 1 ? '' : 's'} changed and checked again.`);
          }}
        />
      )}
    </ul>
  );
}

const n = (value: number) => value.toLocaleString('en-IN');

/**
 * The last look before anything is added: how many students, where they go, and the class split.
 * Students are added in groups (IMPORT_COMMIT_BATCH per request) until none are ready, with the count on the button.
 * Each request sends back the number it expects, so rows changed by someone else stop the import.
 */
export function ImportDialog({ importId, onClose }: { importId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const preview = useImportPreview(importId, true);
  const [done, setDone] = useState<number | null>(null);
  const p: StudentImportPreviewDTO | undefined = preview.data;
  const running = done !== null;

  // Closing the tab mid-way stops the next group from being sent: ask first.
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      icon={<Rocket className="size-5" />}
      title={p ? `Import ${n(p.eligible)} student${p.eligible === 1 ? '' : 's'}?` : 'Import students?'}
      description="Each ready row becomes a student with their parent, class and section. Importing again never adds anyone twice."
      confirmLabel={p ? `Import ${n(p.eligible)} Student${p.eligible === 1 ? '' : 's'}` : 'Import Students'}
      loadingLabel={p && done !== null ? `Importing… ${n(done)} of ${n(p.eligible)}` : 'Importing…'}
      onConfirm={async () => {
        if (!p) throw new FormProblem('Wait for the numbers to load.');
        if (p.eligible === 0) throw new FormProblem('No row is ready to import.');
        const total = { imported: 0, skipped: 0, failed: 0 };
        const handled = () => total.imported + total.skipped + total.failed;
        let expectedCount = p.eligible;
        setDone(0);
        try {
          while (expectedCount > 0) {
            const r = await api.post<ImportCommitResultDTO>(`/students/imports/${importId}/commit`, { expectedCount });
            const before = handled();
            total.imported += r.imported;
            total.skipped += r.skipped;
            total.failed += r.failed;
            setDone(handled());
            if (handled() === before) break; // nothing moved: stop instead of asking forever
            expectedCount = r.remaining;
          }
        } catch (err) {
          if (handled() > 0) throw new FormProblem(`${n(total.imported)} imported before this stopped. ${messageFor(err)}`);
          throw err;
        } finally {
          setDone(null);
          void qc.invalidateQueries({ queryKey: S });
          void qc.invalidateQueries({ queryKey: ['audit'] });
        }
        toast.success(`${n(total.imported)} imported${total.skipped ? `, ${n(total.skipped)} already there` : ''}${total.failed ? `, ${n(total.failed)} could not be imported` : ''}.`);
      }}
    >
      {running && <p className="mb-3 text-sm font-semibold text-ink">Students are added {IMPORT_COMMIT_BATCH} at a time. Keep this page open until it finishes.</p>}
      {preview.isLoading || !p ? (
        <p className="text-sm text-muted">{preview.isError ? 'The numbers could not be loaded. Close this window and try again.' : 'Counting the rows…'}</p>
      ) : (
        <dl className="space-y-1 text-sm" data-testid="import-preview">
          <Line label="Going to">
            {p.destination.locationName} · {p.destination.sessionName}
          </Line>
          <Line label="Rows in the file">{n(p.total)}</Line>
          <Line label="Will be imported">{n(p.eligible)}</Line>
          <Line label="Left out">{n(p.excluded)}</Line>
          <Line label="Still need fixing (stay here)">{n(p.needsAttention)}</Line>
          <Line label="Fixed in this screen">{n(p.correctedRows)}</Line>
          <Line label="Marked “different student”">{n(p.acceptedWarnings)}</Line>
          {p.distribution.length > 0 && <Line label="By class">{p.distribution.map((d) => `${d.className}: ${n(d.count)}`).join(' · ')}</Line>}
        </dl>
      )}
    </ConfirmDialog>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-44 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 font-semibold">{children}</dd>
    </div>
  );
}
