import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, PencilLine } from 'lucide-react';
import { EXAM_DECISION_STATUS_LABELS, type ExamCorrectionDTO } from '@shared';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useListParams } from '@/hooks/use-list-params';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { ContextBar } from '../students/students-layout';
import { examApi, useCorrections, useExamMutation, type CorrectionStatus } from './api';
import { COPY, DECISION_TONES } from './help-copy';
import { ImpactLines, RejectDialog } from './results-dialogs';

/** `/exams/corrections?status=`: changes to approved marks. A second person approves; then the updated report card is released. */

const TABS: { key: CorrectionStatus; label: string; empty: string }[] = [
  { key: 'PENDING', label: 'Waiting', empty: 'No correction is waiting for approval.' },
  { key: 'APPROVED', label: 'Approved', empty: 'No correction was approved yet.' },
  { key: 'REJECTED', label: 'Rejected', empty: 'No correction was rejected.' },
];

function CorrectionCard({ c, onReject }: { c: ExamCorrectionDTO; onReject: (c: ExamCorrectionDTO) => void }) {
  const { can } = useAuth();
  const approve = useExamMutation(() => examApi.approveCorrection(c.correctionId), { success: 'Correction approved. The result and a new report card are ready. Release the update next.' });
  return (
    <Card aria-label={`Correction for ${c.fullName}`} className="space-y-3">
      <div className="text-sm">
        <h2 className="flex flex-wrap items-center gap-2 text-base font-bold">
          {c.fullName} <span className="text-sm font-normal text-muted">{c.sectionLabel}</span> <Badge tone={DECISION_TONES[c.status]}>{EXAM_DECISION_STATUS_LABELS[c.status]}</Badge>
          {c.queryId && <Badge tone="brand">From a parent’s question</Badge>}
        </h2>
        <p className="mt-0.5">
          {c.examName} · {c.subjectName} {c.partName}: <b>{c.from || 'blank'}</b> → <b>{c.to || 'blank'}</b>
        </p>
        <p className="text-[13px] text-muted">
          “{c.reason}” · {c.requestedBy ?? 'the office'}, {formatDateTime(c.requestedAt)}
        </p>
        {c.decidedAt && (
          <p className="text-[13px] text-muted">
            {c.status === 'APPROVED' ? 'Approved' : 'Rejected'} by {c.decidedBy ?? 'the approver'}, {formatDateTime(c.decidedAt)}
            {c.note ? `: “${c.note}”` : ''}
          </p>
        )}
      </div>
      <ImpactLines impact={c.impact} title={c.status === 'APPROVED' ? 'What changed' : undefined} />
      {c.status === 'PENDING' &&
        (c.canDecide ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => approve.mutate(undefined)} loading={approve.isPending} loadingText="Approving…" aria-label={`Approve the correction for ${c.fullName}`}>
              Approve
            </Button>
            <Button size="sm" variant="outline" onClick={() => onReject(c)} disabled={approve.isPending} aria-label={`Reject the correction for ${c.fullName}`}>
              Reject
            </Button>
          </div>
        ) : (
          c.whyNotDecide && <p className="text-[13px] text-muted">{c.whyNotDecide}</p>
        ))}
      {c.status === 'APPROVED' && (
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <Link to={`/exams/${c.examId}/results?section=${c.sectionOfferingId}`} aria-label={`Open Results of ${c.fullName}`}>
              Open Results <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
          {can('exam:result:release') && <span className="text-[13px] text-muted">If the new report card is not out yet, release it there.</span>}
        </div>
      )}
    </Card>
  );
}

function CorrectionsList({ status }: { status: CorrectionStatus }) {
  const ctx = useStudentContext();
  const q = useCorrections(ctx.locationId, ctx.sessionId, status);
  const [rejecting, setRejecting] = useState<ExamCorrectionDTO | null>(null);
  const reject = useExamMutation(({ id, note }: { id: string; note: string }) => examApi.rejectCorrection(id, note), { quiet: true, success: 'Correction rejected. The mark stays as it was.' });
  if (ctx.loading || q.isLoading) return <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading corrections" />;
  if (!ctx.locationId || !ctx.sessionId) return <Alert tone="warning">Choose a school year and campus above.</Alert>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const list = q.data ?? [];
  return (
    <div className="space-y-3">
      {list.length === 0 ? (
        <Card>
          <EmptyState
            illustration={<PencilLine className="size-12 text-muted" aria-hidden="true" />}
            title={TABS.find((t) => t.key === status)!.empty}
            description="To correct a mark, open the exam’s results, click the student’s result and press Request Correction."
            action={
              <Button asChild variant="outline">
                <Link to="/exams/results">Go To Results</Link>
              </Button>
            }
          />
        </Card>
      ) : (
        list.map((c) => <CorrectionCard key={c.correctionId} c={c} onReject={setRejecting} />)
      )}
      {rejecting && (
        <RejectDialog
          open
          onClose={() => setRejecting(null)}
          title={`Reject the correction for ${rejecting.fullName}?`}
          description={rejecting.queryId ? 'The mark stays as it was. The parent who asked will read your reason.' : 'The mark stays as it was.'}
          onReject={(note) => reject.mutateAsync({ id: rejecting.correctionId, note })}
        />
      )}
    </div>
  );
}

export function ExamCorrectionsPage() {
  const { params, setParam } = useListParams();
  const status = TABS.find((t) => t.key === params.get('status'))?.key ?? 'PENDING';
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <ContextBar />
        <PageHeader title="Corrections" />
        <TabIntro title="How this works">
          <p>{COPY.correctionsIntro}</p>
        </TabIntro>
        <Tabs value={status} onValueChange={(v) => setParam({ status: v === 'PENDING' ? null : v })}>
          <TabsList aria-label="Which corrections">
            {TABS.map((t) => (
              <TabsTrigger key={t.key} value={t.key}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={status}>
            <CorrectionsList status={status} />
          </TabsContent>
        </Tabs>
      </div>
    </StudentContextProvider>
  );
}
