import { useState } from 'react';
import { Download, Info, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { ATTENDANCE_REPORT_LABELS, ATTENDANCE_REPORT_TYPES, type AttendanceReportType } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useClassOfferings, useSections } from '../academic/api';
import { downloadFile } from '../finance/ops-api';
import { useEmployees } from '../people/api';
import { useStudents } from '../students/api';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { reportPath, todayIso, useAttendanceReport, useAttention, type ReportFilters } from './api';
import { REPORTS_COPY } from './help-copy';

/** Which filters each report uses. The dates are always offered. */
const USES: Record<AttendanceReportType, { cls?: boolean; sec?: boolean; emp?: boolean; student?: boolean; needs?: 'sec' | 'student' }> = {
  today: { cls: true, sec: true, emp: true },
  'student-statement': { cls: true, sec: true, student: true, needs: 'student' },
  'class-register': { cls: true, sec: true, needs: 'sec' },
  'missing-submissions': { emp: true },
  shortage: { cls: true, sec: true },
  leave: {},
  corrections: {},
};

/** `/attendance/reports`: pick a report and the filters; the table says which rules it used and warns when data is missing. */
export function AttendanceReportsPage() {
  return (
    <StudentContextProvider>
      <ReportsScreen />
    </StudentContextProvider>
  );
}

/** Today's registers and what is waiting, as numbers, for the chosen campus. */
function TodayNumbers() {
  const ctx = useStudentContext();
  const pulse = useAttention({ locationId: ctx.locationId, academicSessionId: ctx.sessionId, date: todayIso() }).data?.pulse;
  if (!pulse) return null;
  return (
    <section aria-label="Today in numbers">
      <h2 className="mb-2 text-base font-bold">Today in numbers</h2>
      <dl className="grid grid-cols-3 gap-2 sm:grid-cols-7">
        {[
          ['Expected', pulse.expected],
          ['Submitted', pulse.submitted],
          ['Not due yet', pulse.pending],
          ['Not submitted', pulse.missing],
          ['Corrections', pulse.corrections],
          ['Leave', pulse.leave],
          ['Messages', pulse.alerts],
        ].map(([label, n]) => (
          <div key={label} className="rounded-xl border border-line bg-white px-3 py-2">
            <dt className="text-[12px] text-muted">{label}</dt>
            <dd className={cn('text-xl font-extrabold tabular-nums', label === 'Not submitted' && Number(n) > 0 && 'text-danger')}>{n}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ReportsScreen() {
  const ctx = useStudentContext();
  const { can } = useAuth();
  const { params, setParam } = useListParams();
  const type = (ATTENDANCE_REPORT_TYPES as readonly string[]).includes(params.get('type') ?? '') ? (params.get('type') as AttendanceReportType) : 'shortage';
  const uses = USES[type];
  const p = (k: string) => params.get(k) ?? '';
  const classes = useClassOfferings(ctx.sessionId, ctx.locationId);
  const sections = useSections(p('cls') || undefined);
  const staff = useEmployees({ category: 'FACULTY', locationId: ctx.locationId, pageSize: 100 }, !!uses.emp);
  const students = useStudents({ academicSessionId: ctx.sessionId, locationId: ctx.locationId, sectionId: p('sec') || undefined, pageSize: 100 }, !!uses.student && !!p('sec'));
  const [busy, setBusy] = useState(false);

  const filters: ReportFilters = {
    locationId: ctx.locationId,
    academicSessionId: ctx.sessionId,
    ...(p('from') ? { from: p('from') } : {}),
    ...(p('to') ? { to: p('to') } : {}),
    ...(uses.cls && p('cls') && !p('sec') ? { classOfferingId: p('cls') } : {}),
    ...(uses.sec && p('sec') ? { sectionOfferingId: p('sec') } : {}),
    ...(uses.emp && p('emp') ? { employeeId: p('emp') } : {}),
    ...(uses.student && p('student') ? { studentId: p('student') } : {}),
  };
  const missing = uses.needs === 'sec' ? !p('sec') : uses.needs === 'student' ? !p('student') : false;
  const report = useAttendanceReport(type, filters, !missing);
  const r = report.data;

  const download = async () => {
    setBusy(true);
    try {
      await downloadFile(reportPath(type, filters, 'csv'), `attendance-${type}.csv`);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Attendance" title="Reports" />
      <TabIntro title="Attendance reports">
        <p>{REPORTS_COPY.intro}</p>
      </TabIntro>
      <ContextBar />
      <TodayNumbers />

      <Card className="space-y-3 p-4 sm:p-5" aria-label="Report filters">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <ComboboxField
            label="Report"
            value={type}
            onChange={(v) => setParam({ type: v })}
            options={ATTENDANCE_REPORT_TYPES.map((t) => ({ value: t, label: ATTENDANCE_REPORT_LABELS[t].title }))}
            searchPlaceholder="Search reports…"
            hint={ATTENDANCE_REPORT_LABELS[type].help}
          />
          <TextField label={type === 'today' ? 'Day' : 'From'} type="date" max={todayIso()} value={type === 'today' ? p('to') : p('from')} onChange={(e) => setParam(type === 'today' ? { to: e.target.value } : { from: e.target.value })} hint="Optional." />
          {type !== 'today' && <TextField label="To" type="date" value={p('to')} min={p('from') || undefined} onChange={(e) => setParam({ to: e.target.value })} hint="Optional." />}
          {uses.cls && (
            <ComboboxField
              label="Class"
              required={uses.needs === 'sec' || uses.needs === 'student'}
              value={p('cls')}
              onChange={(v) => setParam({ cls: v, sec: null, student: null })}
              options={[...(uses.needs ? [] : [{ value: '', label: 'All classes' }]), ...(classes.data ?? []).map((c) => ({ value: c.classOfferingId, label: c.displayName, hint: c.displayCode }))]}
              placeholder="Choose…"
              searchPlaceholder="Search classes…"
            />
          )}
          {uses.sec && (
            <ComboboxField
              label="Section"
              required={uses.needs === 'sec' || uses.needs === 'student'}
              value={p('sec')}
              onChange={(v) => setParam({ sec: v, student: null })}
              options={[...(uses.needs ? [] : [{ value: '', label: 'All sections' }]), ...(sections.data ?? []).map((s) => ({ value: s.sectionOfferingId, label: s.displayName, hint: s.sectionCode }))]}
              placeholder={p('cls') ? 'Choose…' : 'Choose a class first'}
              searchPlaceholder="Search sections…"
            />
          )}
          {uses.student && (
            <ComboboxField
              label="Student"
              required
              value={p('student')}
              onChange={(v) => setParam({ student: v })}
              options={(students.data?.items ?? []).map((s) => ({ value: s.studentId, label: s.fullName, hint: s.rollNumber ? `Roll ${s.rollNumber}` : (s.admissionNumber ?? undefined) }))}
              placeholder={p('sec') ? 'Choose…' : 'Choose a section first'}
              searchPlaceholder="Search students…"
            />
          )}
          {uses.emp && (
            <ComboboxField
              label="Teacher"
              value={p('emp')}
              onChange={(v) => setParam({ emp: v })}
              options={[{ value: '', label: 'All teachers' }, ...(staff.data?.items ?? []).map((e) => ({ value: e.employeeId, label: e.displayName, hint: e.employeeCode }))]}
              searchPlaceholder="Search teachers…"
            />
          )}
        </div>
      </Card>

      {missing ? (
        <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">{uses.needs === 'student' ? 'Choose a class, section and student to see the statement.' : 'Choose a class and section to see its register.'}</p>
      ) : report.isLoading || ctx.loading ? (
        <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading the report" />
      ) : report.isError || !r ? (
        <ErrorState error={report.error} onRetry={() => void report.refetch()} />
      ) : (
        <Card className="space-y-3 p-4 sm:p-5" aria-label={r.title}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">{r.title}</h2>
              <p className="text-[13px] text-muted">
                {r.from === r.to ? formatDateOnly(r.from) : `${formatDateOnly(r.from)} to ${formatDateOnly(r.to)}`} · Times in {r.timeZone}
              </p>
              <p className="flex items-center gap-1.5 text-[13px] text-muted" data-testid="report-rules">
                <Info className="size-3.5 shrink-0" aria-hidden="true" /> Attendance rules: {r.rules.join('; ') || 'none published for these dates'}
              </p>
            </div>
            {can('attendance:report:export') ? (
              <Button variant="outline" loading={busy} loadingText="Preparing…" onClick={() => void download()}>
                <Download aria-hidden="true" /> Download CSV
              </Button>
            ) : (
              <p className="max-w-60 text-[13px] text-muted">{REPORTS_COPY.noExport}</p>
            )}
          </div>
          {r.incomplete && (
            <Alert tone="warning" title="Incomplete data">
              {r.incomplete.message}
            </Alert>
          )}
          {r.notes.map((n) => (
            <p key={n} className="flex items-start gap-1.5 text-[13px] text-muted">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /> {n}
            </p>
          ))}
          {r.rows.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">Nothing to show for these dates and filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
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
                  {r.rows.slice(0, 300).map((row, i) => (
                    <tr key={i} className="border-b border-line/60 last:border-0">
                      {r.columns.map((c) => (
                        <td key={c.key} className="px-2 py-2 whitespace-nowrap">
                          {row[c.key] === null || row[c.key] === '' ? '—' : String(row[c.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {r.rows.length > 300 && <p className="pt-2 text-[13px] text-muted">Showing the first 300 of {r.rows.length} rows. Download the CSV for all of them.</p>}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
