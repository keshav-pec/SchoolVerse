import { useEffect, useState, type ReactNode } from 'react';
import { IMPORT_COMMIT_BATCH, type ImportCommitResultDTO, type ImportIssueLevel, type ImportSummaryDTO, type PaginatedDTO } from '@shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, EyeOff, FileDown, Link2, Pencil, RefreshCw, Rocket, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ImportRowsCard, ImportStatusCard, IssueGroupsCard, useImportRowFilter, type ImportRowStatus } from '@/components/sv/csv-import';
import { TabIntro } from '@/components/sv/help';
import { api } from '@/lib/api';
import { FormProblem, messageFor } from '@/lib/errors';

/**
 * Step 2 of importing people (students, staff): the summary, the problems grouped by kind, the rows, and “Import Ready Rows”.
 * Both APIs have the same routes under their own path (`/issues`, `/rows`, `/bulk-fix`, `/validate`, `/preview`, `/commit` …), so one
 * screen serves both. Each feature passes its fields, lists and wording.
 */

const LEVEL_TONE: Record<ImportIssueLevel, 'danger' | 'warning' | 'brand'> = { ERROR: 'danger', WARNING: 'warning', INFO: 'brand' };
const LEVEL_TEXT: Record<ImportIssueLevel, string> = { ERROR: 'Must fix', WARNING: 'Check', INFO: 'Good to know' };

const n = (value: number) => value.toLocaleString('en-IN');
const s = (count: number) => (count === 1 ? '' : 's');

/** Plain links: the browser sends the session cookie, and the server answers with a CSV attachment. */
export const csvUrl = (path: string) => `${import.meta.env.VITE_API_URL ?? '/api/v1'}${path}`;

type Values<F extends string> = Partial<Record<F, string>>;

export interface ReviewRow<F extends string> {
  rowId: string;
  rowNumber: number;
  status: ImportRowStatus;
  values: Values<F>;
  source: Record<string, string>;
  issues: { level: ImportIssueLevel; field: F | null; message: string; suggestedFix: string; ignorable?: boolean }[];
}

export interface IssueValue<F extends string> {
  field: F;
  value: string;
  count: number;
  /** The allowed value it probably means. It is picked already, so one press is enough. */
  suggestion?: string | null;
}

interface ReviewGroup<F extends string> {
  code: string;
  level: ImportIssueLevel;
  title: string;
  suggestedFix: string;
  count: number;
  rowNumbers: number[];
  values: IssueValue<F>[];
}

interface ReviewPreview {
  total: number;
  eligible: number;
  excluded: number;
  needsAttention: number;
  correctedRows: number;
}

/** What one feature tells the shared screen about itself. */
export interface ImportKind<F extends string, R extends ReviewRow<F>, P extends ReviewPreview> {
  /** Everything under this query key is refreshed after a change. */
  queryKey: readonly unknown[];
  /** [“student”, “students”] */
  noun: readonly [string, string];
  /** Accepting a possible duplicate: the button, and “a different student”. */
  different: { button: string; text: string };
  intro: ReactNode;
  fields: readonly F[];
  labels: Record<F, string>;
  hints: Values<F>;
  /** `values` are the row's own, when a field is only needed sometimes. */
  required: (field: F, values: Values<F>) => boolean;
  /** The list a field is picked from, or null for free text. `values` are the row's own, when one row is being fixed. */
  optionsFor: (field: F, values?: Values<F>) => ComboboxOption[] | null;
  describe: (row: R) => { name: string; detail: ReactNode; link: { to: string; label: string } | null };
  importNote: ReactNode;
  previewLines: (preview: P) => { label: string; value: ReactNode }[];
  /** Another way to settle a wrong value, such as adding it to the list. */
  valueAction?: (value: IssueValue<F>, recheck: () => Promise<unknown>) => ReactNode;
}

/** Runs a change, then checks the file again, so the numbers and the problems on the screen stay true. */
function useImportChange(path: string, queryKey: readonly unknown[]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (change: (() => Promise<unknown>) | null) => {
      await change?.();
      await api.post(`${path}/validate`);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey });
      void qc.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}

/** Fix one row without uploading the file again. Fields with a problem come first; only the values that changed are sent. */
function FixRowDialog<F extends string, R extends ReviewRow<F>, P extends ReviewPreview>({ kind, path, row, change, onClose }: { kind: ImportKind<F, R, P>; path: string; row: R; change: (fn: () => Promise<unknown>) => Promise<unknown>; onClose: () => void }) {
  const [values, setValues] = useState<Values<F>>(row.values);
  const set = (field: F) => (v: string) => setValues((x) => ({ ...x, [field]: v }));
  const problemOf = (field: F) => row.issues.find((i) => i.level === 'ERROR' && i.field === field)?.message;
  const fields = [...kind.fields].sort((a, b) => Number(Boolean(problemOf(b))) - Number(Boolean(problemOf(a))));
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
        const changed = Object.fromEntries(kind.fields.filter((f) => (values[f] ?? '') !== (row.values[f] ?? '')).map((f) => [f, (values[f] ?? '').trim()]));
        if (Object.keys(changed).length === 0) throw new FormProblem('Change at least one value, or close this window.');
        await change(() => api.patch(`${path}/rows/${row.rowId}`, { values: changed }));
        toast.success(`Row ${row.rowNumber} saved and checked again.`);
      }}
    >
      <div className="grid max-h-[50vh] gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
        {fields.map((f) => {
          const options = kind.optionsFor(f, values);
          const current = values[f] ?? '';
          // The problem is shown until the value is changed; the next check says whether the new one is right.
          const error = current === (row.values[f] ?? '') ? problemOf(f) : undefined;
          const required = kind.required(f, values);
          const shared = { label: kind.labels[f], required, hint: kind.hints[f], error };
          if (!options) return <TextField key={f} {...shared} value={current} onChange={(e) => set(f)(e.target.value)} />;
          const all = [...(required ? [] : [{ value: '', label: 'Not given' }]), ...options, ...(current && !options.some((o) => o.value === current) ? [{ value: current, label: current, hint: 'Not found' }] : [])];
          return <ComboboxField key={f} {...shared} value={current} onChange={set(f)} options={all} placeholder="Choose…" searchPlaceholder="Search…" />;
        })}
      </div>
    </ConfirmDialog>
  );
}

const VALUES_SHOWN = 5;

/** “‘Class Eight’ · 120 rows → [Class 8] Change All”: one choice for every row that has the same wrong value. Long lists show 5 first. */
function ValueFixers<F extends string, R extends ReviewRow<F>, P extends ReviewPreview>({ kind, path, values, change }: { kind: ImportKind<F, R, P>; path: string; values: IssueValue<F>[]; change: (fn: (() => Promise<unknown>) | null) => Promise<unknown> }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState<{ field: F; from: string; to: string; count: number } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const fixable = values.filter((v) => kind.optionsFor(v.field) !== null);
  if (fixable.length === 0) return null;
  const shownValues = showAll ? fixable : fixable.slice(0, VALUES_SHOWN);
  return (
    <div className="mt-2.5 overflow-hidden rounded-lg border border-line">
      <ul className="divide-y divide-line" aria-label="Change a value for every row">
        {shownValues.map((v) => {
          const key = `${v.field}|${v.value}`;
          const shown = v.value ? `“${v.value}”` : 'blank';
          const to = picked[key] ?? v.suggestion ?? '';
          return (
            <li key={key} className="flex flex-wrap items-center gap-2 bg-canvas/60 px-3 py-2 text-[13px]">
              <span className="min-w-40 flex-1">
                <span className="font-semibold">
                  {kind.labels[v.field]} {shown}
                </span>
                <span className="text-muted">
                  {' '}
                  · {v.count.toLocaleString('en-IN')} row{s(v.count)}
                </span>
              </span>
              <span className="hidden text-muted sm:inline">Change to</span>
              <Combobox aria-label={`New ${kind.labels[v.field].toLowerCase()} for ${shown}`} className="h-8 w-44 bg-white" value={to} onChange={(next) => setPicked((p) => ({ ...p, [key]: next }))} options={kind.optionsFor(v.field) ?? []} placeholder="Choose…" searchPlaceholder="Search…" />
              <Button size="sm" variant="outline" className="bg-white" disabled={!to} title={to ? undefined : 'Choose the new value first'} onClick={() => setAsking({ field: v.field, from: v.value, to, count: v.count })}>
                Change All
              </Button>
              {kind.valueAction?.(v, () => change(null))}
            </li>
          );
        })}
      </ul>
      {fixable.length > VALUES_SHOWN && (
        <button type="button" className="w-full border-t border-line bg-white px-3 py-2 text-left text-[13px] font-semibold text-brand hover:underline" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show ${fixable.length - VALUES_SHOWN} more value${s(fixable.length - VALUES_SHOWN)}`}
        </button>
      )}
      {asking && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          icon={<Pencil className="size-5" />}
          title={`Change ${asking.count} row${s(asking.count)}?`}
          description={`${kind.labels[asking.field]} ${asking.from ? `“${asking.from}”` : '(blank)'} becomes “${asking.to}” in ${asking.count} row${s(asking.count)}. Each row is checked again, so some may still need fixing.`}
          confirmLabel="Change Rows"
          loadingLabel="Changing…"
          onConfirm={async () => {
            const { count, ...vars } = asking;
            await change(() => api.post(`${path}/bulk-fix`, vars));
            toast.success(`${count} row${s(count)} changed and checked again.`);
          }}
        />
      )}
    </div>
  );
}

/**
 * The last look before anything is added: how many people and where they go. They are added in groups (IMPORT_COMMIT_BATCH per
 * request) until none are ready, with the count on the button. Each request sends the number it expects, so rows changed by
 * someone else stop the import.
 */
function ImportDialog<F extends string, R extends ReviewRow<F>, P extends ReviewPreview>({ kind, path, onClose }: { kind: ImportKind<F, R, P>; path: string; onClose: () => void }) {
  const qc = useQueryClient();
  // Always fresh: the numbers must match what is imported.
  const preview = useQuery({ queryKey: [...kind.queryKey, 'import', path, 'preview'], queryFn: () => api.get<P>(`${path}/preview`), gcTime: 0 });
  const [done, setDone] = useState<number | null>(null);
  const p = preview.data;
  const running = done !== null;
  const [one, many] = kind.noun;
  const title = (word: string) => word[0]!.toUpperCase() + word.slice(1);

  // Closing the tab mid-way stops the next group from being sent: ask first.
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  const run = async () => {
    if (!p) throw new FormProblem('Wait for the numbers to load.');
    if (p.eligible === 0) throw new FormProblem('No row is ready to import.');
    const total = { imported: 0, skipped: 0, failed: 0 };
    const handled = () => total.imported + total.skipped + total.failed;
    let expectedCount = p.eligible;
    setDone(0);
    try {
      while (expectedCount > 0) {
        const r = await api.post<ImportCommitResultDTO>(`${path}/commit`, { expectedCount });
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
      void qc.invalidateQueries({ queryKey: kind.queryKey });
      void qc.invalidateQueries({ queryKey: ['audit'] });
    }
    const message = `${n(total.imported)} imported${total.skipped ? `, ${n(total.skipped)} already there` : ''}${total.failed ? `, ${n(total.failed)} could not be imported` : ''}.`;
    if (total.failed) toast.warning(message);
    else toast.success(message);
  };

  const lines = p && [
    ...kind.previewLines(p).slice(0, 1),
    { label: 'Rows in the file', value: n(p.total) },
    { label: 'Will be imported', value: n(p.eligible) },
    { label: 'Left out', value: n(p.excluded) },
    { label: 'Still need fixing (stay here)', value: n(p.needsAttention) },
    { label: 'Fixed in this screen', value: n(p.correctedRows) },
    ...kind.previewLines(p).slice(1),
  ];

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      icon={<Rocket className="size-5" />}
      title={p ? `Import ${n(p.eligible)} ${p.eligible === 1 ? one : many}?` : `Import ${many}?`}
      description={kind.importNote}
      confirmLabel={p ? `Import ${n(p.eligible)} ${title(p.eligible === 1 ? one : many)}` : `Import ${title(many)}`}
      loadingLabel={p && done !== null ? `Importing… ${n(done)} of ${n(p.eligible)}` : 'Importing…'}
      onConfirm={run}
    >
      {running && (
        <p className="mb-3 text-sm font-semibold text-ink">
          {title(many)} are added {IMPORT_COMMIT_BATCH} at a time. Keep this page open until it finishes.
        </p>
      )}
      {!lines ? (
        <p className="text-sm text-muted">{preview.isError ? 'The numbers could not be loaded. Close this window and try again.' : 'Counting the rows…'}</p>
      ) : (
        <dl className="space-y-1 text-sm" data-testid="import-preview">
          {lines.map((l) => (
            <div key={l.label} className="flex gap-3">
              <dt className="w-44 shrink-0 text-muted">{l.label}</dt>
              <dd className="min-w-0 font-semibold">{l.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </ConfirmDialog>
  );
}

export function ImportReview<F extends string, R extends ReviewRow<F>, P extends ReviewPreview>({
  kind,
  path,
  imp,
  onRemap,
  afterImport,
}: {
  kind: ImportKind<F, R, P>;
  /** This import's API path, e.g. `/students/imports/:id`. */
  path: string;
  imp: { status: 'UPLOADED' | 'MAPPED' | 'VALIDATED' | 'COMMITTED'; summary: ImportSummaryDTO };
  onRemap: () => void;
  /** Shown once people have been imported: where to go next. */
  afterImport?: (summary: ImportSummaryDTO) => ReactNode;
}) {
  const key = [...kind.queryKey, 'import', path];
  const filter = useImportRowFilter();
  const [search, setSearch] = useState('');
  // The file's own cells are always reachable: problem rows by default, or every row, and a search looks in every cell.
  const params = new URLSearchParams({ status: filter.allRows ? 'ALL' : 'NEEDS_ATTENTION', page: String(filter.page), ...(search.trim() ? { search: search.trim() } : {}), pageSize: '25' }).toString();
  const issues = useQuery({ queryKey: [...key, 'issues'], queryFn: () => api.get<{ summary: ImportSummaryDTO; groups: ReviewGroup<F>[] }>(`${path}/issues`) });
  const rows = useQuery({ queryKey: [...key, 'rows', params], queryFn: () => api.get<PaginatedDTO<R>>(`${path}/rows?${params}`), placeholderData: keepPreviousData });
  const [confirming, setConfirming] = useState(false);
  const [leavingOut, setLeavingOut] = useState(false);
  const [editing, setEditing] = useState<R | null>(null);
  const { mutateAsync: change, isPending } = useImportChange(path, kind.queryKey);
  const recheck = useImportChange(path, kind.queryKey);
  const summary = issues.data?.summary ?? imp.summary;

  /** A one-press change on a row: errors are a toast, because there is no dialog to show them in. */
  const resolve = (action: 'acknowledge' | 'restore' | 'exclude', row: R, done: string) =>
    void change(() => api.post(`${path}/rows/${action}`, { rowIds: [row.rowId] })).then(
      () => toast.success(done),
      (err) => toast.error(messageFor(err)),
    );

  const rowButtons = (r: R) => {
    if (r.status === 'IMPORTED' || r.status === 'SKIPPED') return undefined;
    return (
      <>
        <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
          Fix Row
        </Button>
        {r.issues.some((i) => i.ignorable) && (
          <Button size="sm" variant="outline" disabled={isPending} onClick={() => resolve('acknowledge', r, `Row ${r.rowNumber} will be imported as ${kind.different.text}.`)}>
            {kind.different.button}
          </Button>
        )}
        {r.status === 'EXCLUDED' ? (
          <Button size="sm" variant="ghost" disabled={isPending} onClick={() => resolve('restore', r, `Row ${r.rowNumber} is back and checked again.`)}>
            <Undo2 /> Bring Back
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled={isPending} onClick={() => resolve('exclude', r, `Row ${r.rowNumber} is left out. You can bring it back.`)}>
            <EyeOff /> Leave Out
          </Button>
        )}
      </>
    );
  };

  return (
    <div className="space-y-4">
      <TabIntro title="Check your file, then import">{kind.intro}</TabIntro>
      {summary.imported > 0 && afterImport?.(summary)}
      <ImportStatusCard
        counts={summary}
        message={summary.message}
        action={
          <Button onClick={() => setConfirming(true)} disabled={summary.ready === 0} title={summary.ready === 0 ? 'No row is ready yet' : undefined}>
            <Rocket /> Import Ready Rows
          </Button>
        }
        tools={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => recheck.mutate(null, { onSuccess: () => toast.success('Checked again.'), onError: (err) => toast.error(messageFor(err)) })}
              loading={recheck.isPending}
              loadingText="Checking…"
            >
              <RefreshCw /> Check Again
            </Button>
            {imp.status !== 'COMMITTED' && (
              <Button variant="ghost" size="sm" onClick={onRemap}>
                <Link2 /> Change Column Matching
              </Button>
            )}
            <Button asChild variant="ghost" size="sm">
              <a href={csvUrl(`${path}/report.csv`)} download>
                <FileDown /> Download Report
              </a>
            </Button>
          </>
        }
      />

      <IssueGroupsCard
        query={issues}
        action={
          <>
            {summary.needsAttention > 0 && (
              <Button variant="outline" size="sm" onClick={() => setLeavingOut(true)}>
                <EyeOff /> Leave Out All Problem Rows
              </Button>
            )}
            <Button asChild variant="ghost" size="sm">
              <a href={csvUrl(`${path}/issues.csv`)} download>
                <Download /> Download Error Report
              </a>
            </Button>
          </>
        }
        groups={(issues.data?.groups ?? []).map((g) => ({
          code: g.code,
          title: g.title,
          count: g.count,
          badge: <Badge tone={LEVEL_TONE[g.level]}>{LEVEL_TEXT[g.level]}</Badge>,
          fix: g.suggestedFix,
          rows: g.rowNumbers,
          minor: g.level === 'INFO',
          extra: <ValueFixers kind={kind} path={path} values={g.values} change={change} />,
        }))}
      />

      <ImportRowsCard
        filter={filter}
        query={rows}
        toolbar={
          <Input
            aria-label="Search rows"
            placeholder="Search any column…"
            className="h-8 w-full sm:w-56"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              filter.setPage(1);
            }}
          />
        }
        data={
          rows.data && {
            ...rows.data,
            items: rows.data.items.map((r) => ({
              rowId: r.rowId,
              rowNumber: r.rowNumber,
              status: r.status,
              ...kind.describe(r),
              actions: rowButtons(r),
              source: r.source,
              issues: r.issues.map((i) => ({ title: i.message, fix: i.suggestedFix, strong: i.level === 'ERROR' })),
            })),
          }
        }
      />

      {confirming && <ImportDialog kind={kind} path={path} onClose={() => setConfirming(false)} />}
      {editing && <FixRowDialog kind={kind} path={path} row={editing} change={change} onClose={() => setEditing(null)} />}
      {leavingOut && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setLeavingOut(false)}
          icon={<EyeOff className="size-5" />}
          title={`Leave out ${n(summary.needsAttention)} row${s(summary.needsAttention)}?`}
          description="Every row that still has a problem is left out of the import. Nothing is deleted. You can bring any row back later."
          confirmLabel="Leave Out Rows"
          loadingLabel="Leaving out…"
          onConfirm={async () => {
            await change(() => api.post(`${path}/rows/exclude`, { allWithErrors: true }));
            toast.success('Problem rows are left out. You can bring them back.');
          }}
        />
      )}
    </div>
  );
}
