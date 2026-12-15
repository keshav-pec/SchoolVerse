import { Download } from 'lucide-react';
import { EXAM_REPORT_LABELS, EXAM_REPORT_TYPES, type ExamReportType } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { ContextBar } from '../students/students-layout';
import { examReportPath, useExamReport, useExams, type ExamReportFilters } from './api';
import { COPY } from './help-copy';
import { examDates } from './overview-page';
import { useFileDownload } from './report-card-view';

/** `/exams/reports?type=&exam=&section=`: the four exam reports. "Draft" when marks or results are not approved yet. */

const HELP: Record<ExamReportType, string> = {
  'marks-progress': 'Which marks sheets are done, and who still has to enter marks.',
  'marks-register': 'Every mark of one section, part by part.',
  tabulation: 'Every student with the total and grade in each subject.',
  'result-analysis': 'How many passed in each subject, and the spread of grades.',
};
const MAX_ROWS = 300;

function ReportsScreen() {
  const ctx = useStudentContext();
  const { can } = useAuth();
  const { params, setParam } = useListParams();
  const type = (EXAM_REPORT_TYPES as readonly string[]).includes(params.get('type') ?? '') ? (params.get('type') as ExamReportType) : 'marks-progress';
  const exams = useExams(ctx.locationId, ctx.sessionId);
  const { download, busy } = useFileDownload();
  // The latest exam with marks opens first, so the page shows something useful without a choice.
  const list = (exams.data ?? []).filter((e) => e.status !== 'CANCELLED').sort((a, b) => b.startDate.localeCompare(a.startDate));
  const exam = list.find((e) => e.examId === params.get('exam')) ?? (type === 'marks-progress' ? undefined : (list.find((e) => e.marks) ?? list[0]));
  const section = exam?.sectionLists.find((s) => s.sectionOfferingId === params.get('section'))?.sectionOfferingId ?? (type === 'marks-register' ? exam?.sectionLists[0]?.sectionOfferingId : undefined);
  const filters: ExamReportFilters = { locationId: ctx.locationId, academicSessionId: ctx.sessionId, examId: exam?.examId, sectionId: section };
  const missing = type !== 'marks-progress' && (!exam || (type === 'marks-register' && !section));
  const q = useExamReport(type, filters, !exams.isLoading && !missing);
  const r = q.data;
  const csv = examReportPath(type, filters, 'csv');

  return (
    <div className="space-y-4">
      <ContextBar />
      <PageHeader title="Exam Reports" />
      <TabIntro title="How this works">
        <p>{COPY.reportsIntro}</p>
      </TabIntro>
      <Card aria-label="Report filters">
        <div className="grid gap-3 sm:grid-cols-3">
          <ComboboxField label="Report" value={type} onChange={(v) => setParam({ type: v })} options={EXAM_REPORT_TYPES.map((t) => ({ value: t, label: EXAM_REPORT_LABELS[t] }))} searchPlaceholder="Search reports…" hint={HELP[type]} />
          <ComboboxField
            label="Exam"
            value={exam?.examId ?? ''}
            onChange={(v) => setParam({ exam: v, section: null })}
            options={[...(type === 'marks-progress' ? [{ value: '', label: 'All exams' }] : []), ...list.map((e) => ({ value: e.examId, label: e.name, hint: examDates(e) }))]}
            placeholder="No exams yet"
            searchPlaceholder="Search exams…"
          />
          <ComboboxField
            label="Section"
            value={section ?? ''}
            onChange={(v) => setParam({ section: v })}
            options={[...(type === 'marks-register' ? [] : [{ value: '', label: 'All sections' }]), ...(exam?.sectionLists ?? []).map((s) => ({ value: s.sectionOfferingId, label: s.label }))]}
            placeholder={exam ? 'Choose…' : 'Choose an exam first'}
            searchPlaceholder="Search sections…"
          />
        </div>
      </Card>
      {ctx.loading || exams.isLoading ? (
        <Skeleton className="h-48 rounded-card" />
      ) : !ctx.locationId || !ctx.sessionId ? (
        <Alert tone="warning">Choose a school year and campus above.</Alert>
      ) : missing ? (
        <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">No exams here yet. Reports show once an exam has marks sheets.</p>
      ) : q.isLoading ? (
        <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading the report" />
      ) : q.isError || !r ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <Card aria-label={r.title} className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex flex-wrap items-center gap-2 text-base font-bold">
                {r.title} {r.draft && <Badge tone="warning">Draft</Badge>}
              </h2>
              {r.notes.map((n) => (
                <p key={n} className="text-[13px] text-muted">
                  {n}
                </p>
              ))}
            </div>
            {can('exam:report:export') ? (
              !r.empty && (
                <Button variant="outline" size="sm" loading={busy !== null} loadingText="Preparing…" onClick={() => void download(csv, `${type}${r.draft ? '-draft' : ''}.csv`)}>
                  <Download aria-hidden="true" /> Download CSV
                </Button>
              )
            ) : (
              <p className="max-w-60 text-[13px] text-muted">{COPY.noExport}</p>
            )}
          </div>
          {r.empty ? (
            <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">{r.empty}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" aria-label={r.title}>
                <thead>
                  <tr className="border-b border-line text-left text-[13px] text-muted">
                    {r.columns.map((c) => (
                      <th key={c.key} scope="col" className="px-2 py-2 font-semibold whitespace-nowrap">
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.rows.slice(0, MAX_ROWS).map((row, i) => (
                    <tr key={i} className="border-b border-line/60 last:border-0">
                      {r.columns.map((c) => (
                        <td key={c.key} className="px-2 py-1.5 whitespace-nowrap">
                          {row[c.key] || '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {r.rows.length > MAX_ROWS && (
                <p className="mt-2 text-[13px] text-muted">
                  Showing the first {MAX_ROWS} of {r.rows.length} rows. {can('exam:report:export') ? 'Download the CSV for all of them.' : 'Choose a section to see fewer.'}
                </p>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

export function ExamReportsPage() {
  return (
    <StudentContextProvider>
      <ReportsScreen />
    </StudentContextProvider>
  );
}
