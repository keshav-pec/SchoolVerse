import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CircleAlert, CircleCheck, FileCheck2, FileSpreadsheet, FileUp, Info } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { Pager } from '@/components/sv/pager';
import { StatTile } from '@/components/sv/stat-tile';
import { BackLink } from '@/components/sv/back-link';
import { messageFor } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * The pieces shared by every CSV import screen (rooms, students): the file picker, the list of earlier uploads, the column matching
 * step, and the paged list of rows. Each screen keeps its own wording, API calls and summary.
 */

interface QueryState {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

/** The “CSV file” picker with its hint underneath. `label` and `accept` are for a screen that also takes another kind of file. */
export function CsvFileField({ id, hint, onFile, label = 'CSV file', accept = '.csv,text/csv' }: { id: string; hint: ReactNode; onFile: (file: File | null) => void; label?: string; accept?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}<span aria-hidden="true" className="ml-0.5 text-danger">*</span>
      </label>
      <input
        id={id}
        type="file"
        accept={accept}
        onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-soft file:px-4 file:py-2.5 file:font-semibold file:text-brand"
      />
      <p className="text-[13px] text-muted">{hint}</p>
    </div>
  );
}

/** Where an uploaded file of people (students, staff) has got to. */
export const IMPORT_STATUS_TEXT = { UPLOADED: 'Columns to match', MAPPED: 'Ready to check', VALIDATED: 'Checked', COMMITTED: 'Imported' } as const;

/** “Who is in the file?”: two or more choices as cards, each with a line that says what it does. */
export function ImportModeCards<M extends string>({ legend, modes, value, onChange }: { legend: string; modes: readonly { value: M; title: string; text: string }[]; value: M; onChange: (mode: M) => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold">{legend}</legend>
      <div className="grid gap-3 sm:grid-cols-2" role="radiogroup">
        {modes.map((m) => (
          <label key={m.value} className={cn('flex cursor-pointer gap-3 rounded-xl border p-3', value === m.value ? 'border-brand bg-brand-soft' : 'border-line hover:border-brand/40')}>
            <input type="radio" name="import-mode" value={m.value} checked={value === m.value} onChange={() => onChange(m.value)} className="mt-1 size-4 accent-[var(--color-brand)]" />
            <span>
              <span className="block text-sm font-bold">{m.title}</span>
              <span className="block text-[13px] text-muted">{m.text}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export interface EarlierImport {
  importId: string;
  fileName: string;
  createdAt: string;
  message: string;
  statusText: string;
  committed: boolean;
  href: string;
}

/** “Earlier imports”: every upload, so people can come back and finish it. */
export function EarlierImportsCard({ query, items }: { query: QueryState; items: EarlierImport[] }) {
  return (
    <Card className="p-0" aria-label="Earlier imports">
      <h2 className="border-b border-line px-4 py-3 text-base font-bold">Earlier imports</h2>
      {query.isLoading ? (
        <Skeleton className="m-4 h-16" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : items.length === 0 ? (
        <EmptyState illustration={<FileSpreadsheet className="size-12 text-muted" aria-hidden="true" />} title="No imports yet" description="Files you upload show here, so you can come back and finish them." />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((i) => (
            <li key={i.importId} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <FileUp className="size-5 text-brand" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{i.fileName}</p>
                <p className="text-[13px] text-muted">
                  {formatDateTime(i.createdAt)} · {i.message}
                </p>
              </div>
              <Badge tone={i.committed ? 'success' : 'warning'}>{i.statusText}</Badge>
              <Button asChild size="sm" variant="outline">
                <Link to={i.href}>Open</Link>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The “← Imports” link above one import. */
export function ImportsBackLink({ to }: { to: string }) {
  return (
    <BackLink to={to}>Imports</BackLink>
  );
}

/** Step 1: the columns we matched by ourselves, and a picker only for the ones we could not match. */
export function ColumnMappingStep<F extends string>({
  fields,
  labels,
  required,
  matched: initial,
  headers,
  noun,
  hints = {},
  onCheck,
  checking,
}: {
  fields: readonly F[];
  labels: Record<F, string>;
  required: readonly F[];
  /** What the server matched on upload. */
  matched: Partial<Record<F, string | null>>;
  headers: string[];
  /** “room”, “student”: used in “Every room needs them.” */
  noun: string;
  /** A line under a column's picker, for example what happens when the file does not have it. */
  hints?: Partial<Record<F, string>>;
  onCheck: (mapping: Partial<Record<F, string | null>>) => Promise<unknown>;
  checking: boolean;
}) {
  const [mapping, setMapping] = useState(initial);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const matched = fields.filter((f) => initial[f]);
  const shown = showAll ? fields : fields.filter((f) => !initial[f]);
  const missing = required.filter((f) => !mapping[f]);
  const options = [{ value: '', label: 'Not in the file' }, ...headers.map((h) => ({ value: h, label: h }))];

  return (
    <Card className="space-y-4" aria-label="Match the columns">
      <CardHeader className="mb-0">
        <CardTitle className="text-lg">1. Match the columns</CardTitle>
      </CardHeader>
      <Alert tone={matched.length > 0 ? 'success' : 'info'}>
        We matched {matched.length} of {fields.length} columns by ourselves{matched.length > 0 ? `: ${matched.map((f) => `${labels[f]} ← “${initial[f]}”`).join(', ')}` : ''}. Only fix the ones below.
      </Alert>
      {shown.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <CircleCheck className="size-4 text-success" aria-hidden="true" /> Every column is matched.
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2" aria-label="Columns to match">
          {shown.map((f) => (
            <li key={f} className="flex items-start gap-3">
              <span className="w-36 shrink-0 pt-2 text-sm font-semibold">
                {labels[f]}
                {required.includes(f) && <span className="text-danger"> *</span>}
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <Combobox aria-label={`File column for ${labels[f]}`} className="h-9 w-full" value={mapping[f] ?? ''} onChange={(v) => setMapping((m) => ({ ...m, [f]: v || null }))} options={options} searchPlaceholder="Search columns…" />
                {hints[f] && !mapping[f] && <p className="text-[13px] text-muted">{hints[f]}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
        {showAll ? 'Show only unmatched columns' : 'Change a matched column'}
      </Button>
      {missing.length > 0 && (
        <Alert tone="warning">
          Match {missing.map((f) => labels[f]).join(' and ')} before checking. Every {noun} needs them.
        </Alert>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button
        disabled={missing.length > 0}
        loading={checking}
        loadingText="Checking every row…"
        onClick={async () => {
          setError(null);
          try {
            await onCheck(mapping);
          } catch (err) {
            setError(messageFor(err));
          }
        }}
      >
        <FileCheck2 /> Check The File
      </Button>
    </Card>
  );
}

export interface ImportCounts {
  total: number;
  ready: number;
  needsAttention: number;
  imported: number;
  excluded?: number;
  skipped?: number;
}

/** The parts of the status bar, in order. Each tile below it carries the same colour. */
const STATUS_PARTS = [
  { key: 'imported', label: 'Imported', bar: 'bg-success' },
  { key: 'ready', label: 'Ready to import', bar: 'bg-mint' },
  { key: 'needsAttention', label: 'Need fixing', bar: 'bg-sun' },
  { key: 'excluded', label: 'Left out', bar: 'bg-control' },
  { key: 'skipped', label: 'Already there', bar: 'bg-line' },
] as const satisfies readonly { key: keyof ImportCounts; label: string; bar: string }[];

function nextStep({ ready, needsAttention, imported }: ImportCounts): string {
  if (needsAttention > 0 && ready > 0) return 'You can import the ready rows now, and fix the rest later.';
  if (needsAttention > 0) return 'Fix the rows below, or leave them out. Then import.';
  if (ready > 0) return 'Every row is ready. Press Import Ready Rows.';
  if (imported > 0) return 'Everything in this file is imported.';
  return 'No row is ready to import.';
}

/**
 * The top of an import's review: one bar for where every row stands, a tile per part, and one row of buttons: the quiet tools
 * (check again, column matching, report) on the left and the main button on the right. Parts with no rows are left out, except Ready and Need fixing.
 * The server's sentence (“12 rows: 0 ready, 6 need attention”) stays in the page for screen readers and tests.
 */
export function ImportStatusCard({ counts, message, action, tools }: { counts: ImportCounts; message: string; action: ReactNode; tools?: ReactNode }) {
  const n = (value: number) => value.toLocaleString('en-IN');
  const parts = STATUS_PARTS.map((p) => ({ ...p, count: counts[p.key] ?? 0 })).filter((p) => p.count > 0 || p.key === 'ready' || p.key === 'needsAttention');
  const total = Math.max(counts.total, 1);
  return (
    <Card className="space-y-4 p-4 sm:p-5" aria-label="Import summary">
      <p className="sr-only" data-testid="import-summary">
        {message}
      </p>
      <div>
        <h2 className="text-base font-bold">
          {n(counts.total)} row{counts.total === 1 ? '' : 's'} in your file
        </h2>
        <p className="text-[13px] text-muted">{nextStep(counts)}</p>
      </div>
      <div aria-hidden="true" className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-canvas">
        {parts
          .filter((p) => p.count > 0)
          .map((p) => (
            <span key={p.key} className={cn('h-full min-w-1.5 transition-all', p.bar)} style={{ width: `${(p.count / total) * 100}%` }} />
          ))}
      </div>
      <div className={cn('grid grid-cols-2 gap-2', parts.length >= 4 ? 'sm:grid-cols-4' : 'sm:grid-cols-3', parts.length >= 5 && 'lg:grid-cols-5')}>
        {parts.map((p) => (
          <StatTile key={p.key} label={p.label} value={n(p.count)} marker={p.bar} tone={p.key === 'needsAttention' && p.count > 0 ? 'warning' : p.key === 'imported' ? 'success' : undefined} highlight={p.key === 'needsAttention' && p.count > 0} className="py-2.5" />
        ))}
      </div>
      <div className="-mx-1 -mb-1 flex flex-wrap items-center gap-1 border-t border-line pt-3">
        {tools}
        <div className="ml-auto pl-2">{action}</div>
      </div>
    </Card>
  );
}

export interface IssueGroup {
  code: string;
  title: string;
  count: number;
  fix: ReactNode;
  badge: ReactNode;
  /** The rows it is in, shown as “In rows 2, 3, 4 and 9 more”. */
  rows?: number[];
  /** Nothing to fix (“Good to know”): kept behind a fold under the real problems. */
  minor?: boolean;
  /** Extra controls under the problem, such as “change this value for every row”. */
  extra?: ReactNode;
}

const ROWS_SHOWN = 12;

function IssueGroupLine({ g }: { g: IssueGroup }) {
  return (
    <li className="px-4 py-3" data-testid="issue-group">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
        {g.badge}
        <span>{g.title}</span>
        <span className="font-normal text-muted">
          · {g.count.toLocaleString('en-IN')} row{g.count === 1 ? '' : 's'}
        </span>
      </p>
      <p className="mt-1 text-[13px] text-muted">Fix: {g.fix}</p>
      {g.rows && g.rows.length > 0 && (
        <p className="mt-0.5 text-xs text-muted">
          In row{g.rows.length === 1 ? '' : 's'} {g.rows.slice(0, ROWS_SHOWN).join(', ')}
          {g.count > ROWS_SHOWN ? ` and ${(g.count - ROWS_SHOWN).toLocaleString('en-IN')} more` : ''}
        </p>
      )}
      {g.extra}
    </li>
  );
}

/** “Problems by kind”: one line per kind of problem, with how to fix it. “Good to know” notes sit behind a fold. */
export function IssueGroupsCard({ groups, query, action }: { groups: IssueGroup[]; query?: QueryState; action?: ReactNode }) {
  const [showNotes, setShowNotes] = useState(false);
  const problems = groups.filter((g) => !g.minor);
  const notes = groups.filter((g) => g.minor);
  return (
    <Card className="p-0" aria-label="Problems by kind">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="w-full text-base font-bold sm:w-auto sm:flex-1">Problems by kind</h2>
        {action}
      </div>
      {query?.isLoading ? (
        <Skeleton className="m-4 h-16" />
      ) : query?.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        <>
          {problems.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-4 text-sm text-muted">
              <CircleCheck className="size-4 text-success" aria-hidden="true" /> No problems found.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {problems.map((g) => (
                <IssueGroupLine key={g.code} g={g} />
              ))}
            </ul>
          )}
          {notes.length > 0 && (
            <div className="border-t border-line">
              <button type="button" className="px-4 py-2.5 text-[13px] font-semibold text-brand hover:underline" aria-expanded={showNotes} onClick={() => setShowNotes((v) => !v)}>
                {showNotes ? 'Hide notes' : `Show notes, nothing to fix (${notes.length})`}
              </button>
              {showNotes && (
                <ul className="divide-y divide-line border-t border-line">
                  {notes.map((g) => (
                    <IssueGroupLine key={g.code} g={g} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

/** “Show all rows” / “Show only problem rows” and the page, for the rows query. */
export function useImportRowFilter() {
  const [allRows, setAllRows] = useState(false);
  const [page, setPage] = useState(1);
  return {
    allRows,
    page,
    setPage,
    toggle: () => {
      setAllRows((v) => !v);
      setPage(1);
    },
    args: { status: allRows ? undefined : ('NEEDS_ATTENTION' as const), page },
  };
}

export type ImportRowStatus = 'READY' | 'IMPORTED' | 'NEEDS_ATTENTION' | 'SKIPPED' | 'EXCLUDED';
const ROW_BADGE = { READY: ['success', 'Ready'], IMPORTED: ['success', 'Imported'], NEEDS_ATTENTION: ['warning', 'Needs fixing'], SKIPPED: ['neutral', 'Skipped'], EXCLUDED: ['neutral', 'Left out'] } as const;

export interface ImportRowLine {
  rowId: string;
  rowNumber: number;
  status: ImportRowStatus;
  name: string;
  detail: ReactNode;
  /** Where the imported record opens, once there is one. */
  link?: { to: string; label: string } | null;
  issues: { title: string; fix: string; strong: boolean }[];
  /** Buttons for this row (fix, leave out…). */
  actions?: ReactNode;
  /** Every cell of the file's row by column heading; shown under “All columns”. */
  source?: Record<string, string>;
}

/** The rows of the file: only the ones that need attention, or all of them, a page at a time. */
export function ImportRowsCard({
  filter,
  query,
  data,
  toolbar,
}: {
  filter: ReturnType<typeof useImportRowFilter>;
  query: QueryState;
  /** Shown beside the title, for example a search box. */
  toolbar?: ReactNode;
  data?: { items: ImportRowLine[]; total: number; pageSize: number };
}) {
  const { allRows, page, setPage, toggle } = filter;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const items = data?.items ?? [];
  return (
    <Card className="p-0" aria-label="Rows">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <h2 className="flex-1 text-base font-bold">{allRows ? 'All rows' : 'Rows that need fixing'}</h2>
        {toolbar}
        <Button variant="ghost" size="sm" onClick={toggle}>
          {allRows ? 'Show only problem rows' : 'Show all rows'}
        </Button>
      </div>
      {query.isLoading ? (
        <Skeleton className="m-4 h-24" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : items.length === 0 ? (
        <p className="flex items-center gap-2 px-4 py-4 text-sm text-muted">{allRows ? 'No rows.' : <><CircleCheck className="size-4 text-success" aria-hidden="true" /> No row needs fixing.</>}</p>
      ) : (
        <>
          <ul className="divide-y divide-line">
            {items.map((r) => {
              const [tone, text] = ROW_BADGE[r.status];
              return (
                <li key={r.rowId} className="px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                    <div className="min-w-48 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-xs text-muted">Row {r.rowNumber}</span>
                        <span className="font-semibold">{r.name || 'No name'}</span>
                        <Badge tone={tone}>{text}</Badge>
                        {r.link && (
                          <Link to={r.link.to} className="text-[13px] font-semibold text-brand hover:underline">
                            {r.link.label}
                          </Link>
                        )}
                      </p>
                      {r.detail && <p className="mt-0.5 text-[13px] text-muted">{r.detail}</p>}
                    </div>
                    {r.actions && <div className="flex flex-wrap items-center gap-1.5">{r.actions}</div>}
                  </div>
                  {r.issues.length > 0 && (
                    <ul className="mt-2 space-y-1 text-[13px]">
                      {r.issues.map((i, ix) => (
                        <li key={ix} className="flex gap-2">
                          {i.strong ? <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden="true" /> : <Info className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden="true" />}
                          <span className="min-w-0">
                            <span className={i.strong ? 'font-semibold text-danger' : 'font-semibold text-ink'}>{i.title}</span> <span className="text-muted">{i.fix}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {r.source && (
                    <details className="mt-2 text-[13px]">
                      <summary className="cursor-pointer font-semibold text-brand">All columns</summary>
                      <dl className="mt-1.5 grid gap-x-4 gap-y-0.5 rounded-lg bg-canvas px-3 py-2 sm:grid-cols-2">
                        {Object.entries(r.source).map(([heading, cell]) => (
                          <div key={heading} className="flex gap-2">
                            <dt className="shrink-0 text-muted">{heading}:</dt>
                            <dd className="min-w-0 break-words">{cell || '—'}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
          {pages > 1 && (
            <div className="flex justify-end border-t border-line px-4 py-2">
              <Pager page={page} pages={pages} onPage={setPage} />
            </div>
          )}
        </>
      )}
    </Card>
  );
}
