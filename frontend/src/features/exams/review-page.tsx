import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCheck, ClipboardCheck } from 'lucide-react';
import { EXAM_SHEET_STATE_LABELS, type ExamApproveSelectedDTO, type ExamReviewItemDTO } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { messageFor } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { EX, examApi, plural, useReviewList, type ReviewStatus } from './api';
import { COPY, REVIEW_FLAG_TONES, SHEET_STATE_TONES } from './help-copy';
import { sheetLink } from './my-marks-page';

/**
 * Module 10 Part 4 — Marks Review (`/exams/review?status=`): submitted sheets grouped by exam and class, what stands out in words, Open to
 * check one, and Approve Selected with a summary of what will be approved and what is skipped and why.
 */

const STATUSES: { key: ReviewStatus; label: string }[] = [
  { key: 'SUBMITTED', label: 'Waiting' },
  { key: 'RETURNED', label: 'Sent Back' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'ALL', label: 'All' },
];

function ReviewItem({ item, picked, onPick }: { item: ExamReviewItemDTO; picked: boolean; onPick: (on: boolean) => void }) {
  const waiting = item.state === 'SUBMITTED';
  return (
    <li className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:justify-between" aria-label={item.title}>
      <div className="flex min-w-0 items-start gap-3">
        {waiting && <input type="checkbox" className="mt-1 size-4 accent-[var(--color-brand)]" aria-label={`Choose ${item.title}`} checked={picked} onChange={(e) => onPick(e.target.checked)} disabled={item.ownWork} />}
        <div className="min-w-0 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <b className="font-semibold">{item.title}</b>
            <Badge tone={SHEET_STATE_TONES[item.state]}>{EXAM_SHEET_STATE_LABELS[item.state]}</Badge>
          </p>
          <p className="text-muted">
            {item.assignedName ?? 'No teacher'} · {plural(item.counts.students, 'student')}
            {item.average ? ` · class average ${item.average}` : ''}
            {item.submittedAt ? ` · submitted ${formatDateTime(item.submittedAt)}` : ''}
          </p>
          {item.flags.length > 0 && (
            <ul className="mt-1 flex flex-wrap gap-1.5" aria-label="What stands out">
              {item.flags.map((f) => (
                <li key={f.code}>
                  <Badge tone={REVIEW_FLAG_TONES[f.severity]}>{f.message}</Badge>
                </li>
              ))}
            </ul>
          )}
          {item.ownWork && <p className="mt-1 text-[13px] font-semibold text-warning">You entered marks on this sheet, so someone else approves it.</p>}
          {item.returnReason && <p className="mt-1 text-[13px] text-muted">Sent back: “{item.returnReason}”</p>}
        </div>
      </div>
      <Button asChild size="sm" variant={waiting ? 'default' : 'outline'}>
        <Link to={sheetLink(item)} aria-label={`Open ${item.title}`}>
          {waiting ? 'Check' : 'Open'}
        </Link>
      </Button>
    </li>
  );
}

function ReviewBody() {
  const ctx = useStudentContext();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const raw = params.get('status') as ReviewStatus | null;
  const status: ReviewStatus = raw && STATUSES.some((s) => s.key === raw) ? raw : 'SUBMITTED';
  const q = useReviewList(ctx.locationId, ctx.sessionId, status);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [summary, setSummary] = useState<ExamApproveSelectedDTO | null>(null);
  const [checking, setChecking] = useState(false);

  if (ctx.loading) return <Skeleton className="h-48 rounded-card" />;
  if (!ctx.locationId || !ctx.sessionId) return <Alert tone="warning">Choose a school year and campus above.</Alert>;

  const items = q.data?.items ?? [];
  const groups = new Map<string, ExamReviewItemDTO[]>();
  for (const i of items) {
    const g = `${i.examName} · ${i.className}`;
    groups.set(g, [...(groups.get(g) ?? []), i]);
  }
  const choose = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const selectable = items.filter((i) => i.state === 'SUBMITTED' && !i.ownWork);
  const chosen = [...picked].filter((id) => selectable.some((i) => i.sheetId === id));

  const check = async () => {
    setChecking(true);
    try {
      setSummary(await examApi.approveSelected(chosen, true));
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="space-y-4">
      <Tabs value={status} onValueChange={(v) => setParams((p) => (p.set('status', v), p), { replace: true })}>
        <TabsList aria-label="Which sheets">
          {STATUSES.map((s) => (
            <TabsTrigger key={s.key} value={s.key}>
              {s.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {status === 'SUBMITTED' && selectable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setPicked(new Set(selectable.map((i) => i.sheetId)))}>
            Select All
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setPicked(new Set())} disabled={chosen.length === 0}>
            Clear
          </Button>
          <Button size="sm" onClick={() => void check()} disabled={chosen.length === 0} loading={checking} loadingText="Checking…">
            <CheckCheck aria-hidden="true" /> Approve Selected{chosen.length ? ` (${chosen.length})` : ''}
          </Button>
        </div>
      )}
      {q.isLoading ? (
        <Skeleton className="h-40 rounded-card" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <Card>
          <EmptyState illustration={<ClipboardCheck className="size-12 text-muted" aria-hidden="true" />} title={status === 'SUBMITTED' ? 'Nothing waiting for review' : 'No sheets here'} description={status === 'SUBMITTED' ? 'When a teacher submits a marks sheet, it shows here.' : undefined} />
        </Card>
      ) : (
        [...groups.entries()].map(([title, list]) => (
          <Card key={title} aria-label={title}>
            <h2 className="text-base font-bold">{title}</h2>
            <ul className="mt-1 divide-y divide-line">
              {list.map((i) => (
                <ReviewItem key={i.sheetId} item={i} picked={picked.has(i.sheetId)} onPick={(on) => choose(i.sheetId, on)} />
              ))}
            </ul>
          </Card>
        ))
      )}
      <ConfirmDialog
        open={!!summary}
        onOpenChange={(o) => !o && setSummary(null)}
        title="Approve the chosen sheets?"
        description={summary?.message ?? ''}
        confirmLabel={`Approve ${plural(summary?.approved.length ?? 0, 'Sheet')}`}
        loadingLabel="Approving…"
        onConfirm={async () => {
          if (!summary || summary.approved.length === 0) return;
          const result = await examApi.approveSelected(summary.approved.map((a) => a.sheetId), false);
          void qc.invalidateQueries({ queryKey: EX });
          setPicked(new Set());
          toast.success(result.message);
        }}
      >
        {summary && summary.skipped.length > 0 && (
          <ul className="space-y-0.5 text-[13px]" aria-label="Skipped">
            {summary.skipped.map((s) => (
              <li key={s.sheetId}>
                <b>{s.title}</b>: {s.reason}
              </li>
            ))}
          </ul>
        )}
      </ConfirmDialog>
    </div>
  );
}

export function MarksReviewPage() {
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <PageHeader eyebrow="Exams" title="Marks Review" />
        <ContextBar />
        <TabIntro title="Marks Review">
          <p>{COPY.reviewIntro}</p>
        </TabIntro>
        <ReviewBody />
      </div>
    </StudentContextProvider>
  );
}
