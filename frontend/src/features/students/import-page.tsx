import { useState } from 'react';
import { useParams } from 'react-router';
import { IMPORT_FIELD_LABELS, IMPORT_FIELDS, IMPORT_REQUIRED_FIELDS, type ImportDTO, type ImportField, type ImportIssueLevel, type ImportRowDTO } from '@shared';
import { Download, EyeOff, FileDown, Link2, RefreshCw, Rocket, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { TabIntro } from '@/components/sv/help';
import { ColumnMappingStep, ImportRowsCard, ImportsBackLink, IssueGroupsCard, useImportRowFilter } from '@/components/sv/csv-import';
import { ErrorState } from '@/components/sv/error-state';
import { PageHeader } from '@/components/sv/page-header';
import { api, ApiError } from '@/lib/api';
import { useStudentMutation } from './api';
import { IMPORT_STATUS_TEXT } from './imports-page';
import { FixRowDialog, ImportDialog, ValueFixers } from './import-tools';
import { importIssuesCsvUrl, importReportCsvUrl, useImport, useImportChoices, useImportIssues, useImportRows } from './lifecycle-api';
import { StudentNotFound } from './not-found';

const LEVEL_TONE: Record<ImportIssueLevel, 'danger' | 'warning' | 'brand'> = { ERROR: 'danger', WARNING: 'warning', INFO: 'brand' };
const LEVEL_TEXT: Record<ImportIssueLevel, string> = { ERROR: 'Must fix', WARNING: 'Check', INFO: 'Good to know' };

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

/** Step 2: the summary, the problems grouped by kind (with the fix), the rows that need attention, and Import Ready Rows. */
function ReviewStep({ imp, onRemap }: { imp: ImportDTO; onRemap: () => void }) {
  const issues = useImportIssues(imp.importId, true);
  const filter = useImportRowFilter();
  const [search, setSearch] = useState('');
  // The file's own cells are always reachable: problem rows by default, or every row, and a search looks in every cell.
  const rows = useImportRows(imp.importId, { status: filter.allRows ? 'ALL' : 'NEEDS_ATTENTION', page: filter.page, ...(search.trim() ? { search: search.trim() } : {}) }, true);
  const choices = useImportChoices(imp.importId, true);
  const [confirming, setConfirming] = useState(false);
  const [leavingOut, setLeavingOut] = useState(false);
  const [editing, setEditing] = useState<ImportRowDTO | null>(null);
  const recheck = useStudentMutation((_: void) => api.post<ImportDTO>(`/students/imports/${imp.importId}/validate`), { success: 'Checked again.' });
  // Leave out, bring back and “different student” all end with a fresh check, so the numbers and the problems stay true.
  const resolve = useStudentMutation(async (vars: { path: string; body: object; done: string }) => {
    await api.post(`/students/imports/${imp.importId}/${vars.path}`, vars.body);
    await api.post<ImportDTO>(`/students/imports/${imp.importId}/validate`);
    return vars.done;
  }, { success: (done) => done });
  const summary = issues.data?.summary ?? imp.summary;
  const rowButtons = (r: ImportRowDTO) => {
    if (r.status === 'IMPORTED' || r.status === 'SKIPPED') return undefined;
    const ids = { rowIds: [r.rowId] };
    return (
      <>
        <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
          Fix Row
        </Button>
        {r.issues.some((i) => i.ignorable) && (
          <Button size="sm" variant="outline" onClick={() => resolve.mutate({ path: 'rows/acknowledge', body: ids, done: `Row ${r.rowNumber} will be imported as a different student.` })}>
            Different Student
          </Button>
        )}
        {r.status === 'EXCLUDED' ? (
          <Button size="sm" variant="ghost" onClick={() => resolve.mutate({ path: 'rows/restore', body: ids, done: `Row ${r.rowNumber} is back and checked again.` })}>
            <Undo2 /> Bring Back
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => resolve.mutate({ path: 'rows/exclude', body: ids, done: `Row ${r.rowNumber} is left out. You can bring it back.` })}>
            <EyeOff /> Leave Out
          </Button>
        )}
      </>
    );
  };

  return (
    <div className="space-y-4">
      <TabIntro title="Check your file, then import">
        <p>Every row of your file is below. Fix a row, leave it out, or change one repeated value for all rows at once. Nothing is added to the school until you press Import Ready Rows.</p>
      </TabIntro>
      <Card className="flex flex-wrap items-center gap-4" aria-label="Import summary">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold" data-testid="import-summary">
            {summary.message}
          </p>
          {summary.imported > 0 && <p className="text-sm text-success">{summary.imported.toLocaleString('en-IN')} already imported.</p>}
        </div>
        <Button variant="outline" size="sm" onClick={() => recheck.mutate()} loading={recheck.isPending} loadingText="Checking…">
          <RefreshCw /> Check Again
        </Button>
        {imp.status !== 'COMMITTED' && (
          <Button variant="ghost" size="sm" onClick={onRemap}>
            <Link2 /> Change Column Matching
          </Button>
        )}
        {summary.needsAttention > 0 && (
          <Button variant="outline" size="sm" onClick={() => setLeavingOut(true)}>
            <EyeOff /> Leave Out All Problem Rows
          </Button>
        )}
        <Button asChild variant="ghost" size="sm">
          <a href={importReportCsvUrl(imp.importId)} download>
            <FileDown /> Download Report
          </a>
        </Button>
        <Button onClick={() => setConfirming(true)} disabled={summary.ready === 0} title={summary.ready === 0 ? 'No row is ready yet' : undefined}>
          <Rocket /> Import Ready Rows
        </Button>
      </Card>

      <IssueGroupsCard
        query={issues}
        action={
          <Button asChild variant="outline" size="sm">
            <a href={importIssuesCsvUrl(imp.importId)} download>
              <Download /> Download Error Report
            </a>
          </Button>
        }
        groups={(issues.data?.groups ?? []).map((g) => ({
          code: g.code,
          title: g.title,
          count: g.count,
          badge: <Badge tone={LEVEL_TONE[g.level]}>{LEVEL_TEXT[g.level]}</Badge>,
          fix: `${g.suggestedFix} Rows ${g.rowNumbers.slice(0, 12).join(', ')}${g.rowNumbers.length > 12 ? '…' : ''}`,
          extra: <ValueFixers importId={imp.importId} group={g} choices={choices.data} />,
        }))}
      />

      <ImportRowsCard
        filter={filter}
        query={rows}
        toolbar={
          <Input
            aria-label="Search rows"
            placeholder="Search any column…"
            className="h-8 w-48"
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
              name: r.values.studentName ?? '',
              detail: `${[r.values.className, r.values.sectionName].filter(Boolean).join('-')}${r.values.admissionNumber ? ` · ${r.values.admissionNumber}` : ''}`,
              link: r.studentId ? { to: `/students/${r.studentId}`, label: 'Open student' } : null,
              actions: rowButtons(r),
              source: r.source,
              issues: r.issues.map((i) => ({ title: i.message, fix: i.suggestedFix, strong: i.level === 'ERROR' })),
            })),
          }
        }
      />

      {confirming && <ImportDialog importId={imp.importId} onClose={() => setConfirming(false)} />}
      {editing && <FixRowDialog imp={imp} row={editing} choices={choices.data} onClose={() => setEditing(null)} />}
      {leavingOut && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setLeavingOut(false)}
          icon={<EyeOff className="size-5" />}
          title={`Leave out ${summary.needsAttention.toLocaleString('en-IN')} rows?`}
          description="Every row that still has a problem is left out of the import. Nothing is deleted. You can bring any row back later."
          confirmLabel="Leave Out Rows"
          loadingLabel="Leaving out…"
          onConfirm={async () => {
            await resolve.mutateAsync({ path: 'rows/exclude', body: { allWithErrors: true }, done: 'Problem rows are left out. You can bring them back.' });
          }}
        />
      )}
    </div>
  );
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
      <PageHeader eyebrow="Import" title={imp.fileName} description={`${imp.mode === 'EXISTING_STUDENTS' ? 'Existing students' : 'New admissions'} · ${IMPORT_STATUS_TEXT[imp.status]}`} />
      {mapping ? <MappingStep imp={imp} onDone={() => setRemap(false)} /> : <ReviewStep imp={imp} onRemap={() => setRemap(true)} />}
    </>
  );
}
