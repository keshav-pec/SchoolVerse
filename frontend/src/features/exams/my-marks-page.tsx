import { Link, useSearchParams } from 'react-router';
import { ArrowRight, ClipboardList, NotebookPen } from 'lucide-react';
import { EXAM_SHEET_STATE_LABELS, type ExamDutySummaryDTO, type ExamSheetSummaryDTO } from '@shared';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { plural, shortDay, useMarksInbox } from './api';
import { COPY, SHEET_STATE_TONES } from './help-copy';

/**
 * Module 10 Part 4 — My Marks (`/exams/my-marks?tab=todo|returned|done`): the teacher's exam duties on top, then their marks sheets as
 * cards with the one button they need next.
 */

const TABS = [
  { key: 'todo', label: 'To Do' },
  { key: 'returned', label: 'Sent Back' },
  { key: 'done', label: 'Done' },
] as const;
type Tab = (typeof TABS)[number]['key'];

const tabOf = (s: ExamSheetSummaryDTO): Tab => (s.nextAction === 'FIX_RETURNED' ? 'returned' : s.nextAction === 'WAITING' || s.nextAction === 'DONE' ? 'done' : 'todo');

/** Where a sheet opens: remarks have their own page. */
export const sheetLink = (s: Pick<ExamSheetSummaryDTO, 'sheetId' | 'kind'>) => (s.kind === 'REMARKS' ? `/exams/remarks/${s.sheetId}` : `/exams/mark-sheets/${s.sheetId}`);

const ACTION_LABELS: Record<ExamSheetSummaryDTO['nextAction'], string> = { ENTER: 'Enter Marks', CONTINUE: 'Continue', FIX_RETURNED: 'Fix Returned Marks', WAITING: 'View', DONE: 'View', NO_TEACHER: 'View' };

export function SheetCard({ s }: { s: ExamSheetSummaryDTO }) {
  const remarks = s.kind === 'REMARKS';
  const action = remarks && (s.nextAction === 'ENTER' || s.nextAction === 'CONTINUE') ? 'Write Remarks' : ACTION_LABELS[s.nextAction];
  const primary = s.nextAction === 'ENTER' || s.nextAction === 'CONTINUE' || s.nextAction === 'FIX_RETURNED';
  return (
    <li aria-label={`${s.examName} ${s.title}`}>
      <Card className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between sm:p-4">
        <div className="min-w-0 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <b className="font-semibold">
              {s.examName} · {s.title}
            </b>
            <Badge tone={SHEET_STATE_TONES[s.state]}>{EXAM_SHEET_STATE_LABELS[s.state]}</Badge>
            {s.overdue && <Badge tone="danger">Late</Badge>}
          </p>
          <p className="text-muted">
            {s.parts} · {remarks ? `${s.counts.entered} of ${s.counts.expected} written` : `${s.counts.entered} of ${s.counts.expected} entered`} · due {shortDay(s.dueDate)}
          </p>
          {s.returnReason && <p className="mt-0.5 font-semibold text-warning">Sent back: “{s.returnReason}”</p>}
        </div>
        <Button asChild size="sm" variant={primary ? 'default' : 'outline'}>
          <Link to={sheetLink(s)} aria-label={`${action}: ${s.examName} ${s.title}`}>
            {action} <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </Card>
    </li>
  );
}

function Duties({ duties }: { duties: ExamDutySummaryDTO[] }) {
  if (duties.length === 0) return null;
  return (
    <Card aria-label="Exam duties" className="border-brand/20">
      <h2 className="flex items-center gap-2 text-base font-bold">
        <ClipboardList className="size-4 text-brand" aria-hidden="true" /> Your exam duties
      </h2>
      <ul className="mt-2 divide-y divide-line">
        {duties.map((d) =>
          d.papers.map((p) => (
            <li key={`${d.date}-${d.roomId}-${p.sittingId}`} className="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <b className="font-semibold">{p.label}</b>
                  {d.today && <Badge tone="brand">Today</Badge>}
                  <Badge tone={p.state === 'SUBMITTED' ? 'success' : 'sun'}>{p.state === 'SUBMITTED' ? 'Register submitted' : 'Register not submitted'}</Badge>
                </span>
                <span className="text-muted">
                  {d.examName} · {shortDay(d.date)}, {d.startTime}–{d.endTime} · {d.roomName}
                </span>
              </span>
              <Button asChild size="sm" variant={d.today && p.state === 'PENDING' ? 'default' : 'outline'}>
                <Link to={`/exams/sittings/${p.sittingId}/register`} aria-label={`Open Exam-Day Register: ${p.label}`}>
                  {p.state === 'SUBMITTED' ? 'View Register' : 'Open Exam-Day Register'}
                </Link>
              </Button>
            </li>
          )),
        )}
      </ul>
    </Card>
  );
}

export function MyMarksPage() {
  const q = useMarksInbox();
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: Tab = TABS.some((t) => t.key === raw) ? (raw as Tab) : 'todo';
  const counts = q.data?.counts;
  const tabCount: Record<Tab, number> = { todo: counts?.toDo ?? 0, returned: counts?.returned ?? 0, done: (counts?.waiting ?? 0) + (counts?.done ?? 0) };
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Exams" title="My Marks" />
      <TabIntro title="My Marks">
        <p>{COPY.myMarksIntro}</p>
      </TabIntro>
      {q.isLoading ? (
        <Skeleton className="h-48 rounded-card" />
      ) : q.isError || !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <Duties duties={q.data.duties} />
          {q.data.sheets.length === 0 ? (
            <Card>
              <EmptyState illustration={<NotebookPen className="size-12 text-muted" aria-hidden="true" />} title="No marks sheets yet" description="When the exam office opens marks entry for an exam, your classes and subjects show here, ready to fill in." />
            </Card>
          ) : (
            <Tabs value={tab} onValueChange={(v) => setParams((p) => (p.set('tab', v), p), { replace: true })}>
              <TabsList aria-label="Marks sheets">
                {TABS.map((t) => (
                  <TabsTrigger key={t.key} value={t.key}>
                    {t.label} <span className="rounded-pill bg-ink/6 px-1.5 text-[12px]">{tabCount[t.key]}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
              {TABS.map((t) => {
                const list = q.data.sheets.filter((s) => tabOf(s) === t.key);
                return (
                  <TabsContent key={t.key} value={t.key}>
                    {list.length === 0 ? (
                      <p className="rounded-card border border-line bg-white px-4 py-6 text-center text-sm text-muted">{t.key === 'todo' ? 'Nothing left to enter. Well done!' : t.key === 'returned' ? 'Nothing was sent back.' : 'Sheets you submit show here.'}</p>
                    ) : (
                      <ul className="space-y-2">
                        {list.map((s) => (
                          <SheetCard key={s.sheetId} s={s} />
                        ))}
                      </ul>
                    )}
                  </TabsContent>
                );
              })}
            </Tabs>
          )}
        </>
      )}
    </div>
  );
}

/** Home, for teachers: how many sheets are waiting and today's exam duties. Hidden when there is nothing to do. */
export function MarksDueCard() {
  const q = useMarksInbox();
  const d = q.data;
  if (!d) return null;
  const open = d.sheets.filter((s) => s.nextAction === 'ENTER' || s.nextAction === 'CONTINUE' || s.nextAction === 'FIX_RETURNED');
  const today = d.duties.filter((x) => x.today && x.papers.some((p) => p.state === 'PENDING'));
  if (open.length === 0 && today.length === 0) return null;
  const due = [...open].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  return (
    <Card aria-label="Marks due">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold">
          <NotebookPen className="size-4 text-brand" aria-hidden="true" /> Marks due
        </h2>
        <Button asChild size="sm">
          <Link to="/exams/my-marks">
            Open My Marks <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </div>
      <p className="mt-1 text-sm text-muted">
        {open.length > 0 ? `${plural(open.length, 'sheet')} to fill in${d.counts.returned ? ` (${d.counts.returned} sent back)` : ''}${due ? `, the first due ${shortDay(due.dueDate)}` : ''}.` : ''}
        {today.length > 0 ? ` ${plural(today.length, 'exam duty', 'exam duties')} today: take the exam-day register.` : ''}
      </p>
    </Card>
  );
}
