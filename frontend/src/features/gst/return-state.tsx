import { CircleCheck, Clock, Download, FileCheck2, FilePen, Hourglass, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { GST_RETURN_STATUS_LABELS, GST_RETURN_TYPE_LABELS, type GstReturnDTO, type GstReturnStatus, type GstReturnTiming, type GstReturnType } from '@shared';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatDateOnly, formatMonth } from '@/lib/format';
import { FIN, useFinanceMutation } from '../finance/api';

/** What every GST return screen shares: which step comes next, for whom, and the words for it. */

export const RETURN_STEPS = [
  { id: 'records', label: 'Records Ready' },
  { id: 'fix', label: 'Fix Problems' },
  { id: 'numbers', label: 'Check Numbers' },
  { id: 'approve', label: 'Approve and File' },
  { id: 'proof', label: 'Save Proof' },
] as const;
export type ReturnStep = (typeof RETURN_STEPS)[number]['id'];

export type ReturnNext = 'PREPARE' | 'PREPARE_AGAIN' | 'APPROVE' | 'DOWNLOAD' | 'SAVE_PROOF' | 'CHECK_PROOF' | 'PAY';
type State = Pick<GstReturnDTO, 'type' | 'status' | 'changed' | 'payment' | 'paid' | 'prepared' | 'problems' | 'you'>;

/** The one thing a return waits for. Null: it is filed, and its tax is paid. */
export function nextOf(r: Omit<State, 'problems' | 'you'>): ReturnNext | null {
  if (r.status === 'FILED') return r.type === 'GSTR3B' && !r.paid ? 'PAY' : null;
  if (r.status === 'PROOF_CHECK') return 'CHECK_PROOF';
  if (r.changed && !r.payment) return 'PREPARE_AGAIN'; // once the tax is paid, the approved numbers are the ones to file
  if (r.status === 'NOT_STARTED' || (r.status === 'DRAFT' && !r.prepared?.current)) return 'PREPARE';
  if (r.status === 'DRAFT') return 'APPROVE';
  return r.status === 'APPROVED' ? 'DOWNLOAD' : 'SAVE_PROOF';
}

/** The step to open, the word on the button, and whether this person is the one to do it. */
export function actionOf(r: State, canPrepare: boolean): { next: ReturnNext | null; step: ReturnStep; label: string; mine: boolean } {
  const next = nextOf(r);
  switch (next) {
    case null: return { next, step: 'proof', label: 'Open', mine: false };
    case 'PREPARE': return r.problems.length > 0 ? { next, step: 'fix', label: 'Fix Problems', mine: canPrepare } : { next, step: r.status === 'NOT_STARTED' ? 'records' : 'numbers', label: 'Prepare Return', mine: canPrepare };
    case 'PREPARE_AGAIN': return { next, step: 'approve', label: 'See What Changed', mine: canPrepare };
    case 'APPROVE': return { next, step: 'approve', label: 'Check And Approve', mine: r.you.mayApprove };
    case 'DOWNLOAD': return { next, step: 'approve', label: 'Download File', mine: canPrepare };
    case 'SAVE_PROOF': return { next, step: 'proof', label: 'Save Proof', mine: canPrepare };
    case 'CHECK_PROOF': return { next, step: 'proof', label: 'Check Proof', mine: r.you.mayCheckProof };
    case 'PAY': return { next, step: 'proof', label: 'Record Tax Payment', mine: canPrepare };
  }
}

export const returnName = (type: GstReturnType, month: string) => `${GST_RETURN_TYPE_LABELS[type]} for ${formatMonth(month)}`;

const LOOK: Record<GstReturnStatus, { tone: 'neutral' | 'brand' | 'sun' | 'success'; Icon: LucideIcon }> = {
  NOT_STARTED: { tone: 'neutral', Icon: Clock }, DRAFT: { tone: 'neutral', Icon: FilePen }, APPROVED: { tone: 'brand', Icon: FileCheck2 }, DOWNLOADED: { tone: 'sun', Icon: Download }, PROOF_CHECK: { tone: 'sun', Icon: Hourglass }, FILED: { tone: 'success', Icon: CircleCheck },
};
/** The status in one word. The green tick is only ever on Filed. */
export function ReturnPill({ status, changed = false }: { status: GstReturnStatus; changed?: boolean }) {
  const { tone, Icon } = changed ? { tone: 'warning' as const, Icon: TriangleAlert } : LOOK[status];
  return (
    <Badge tone={tone} data-status={status}>
      <Icon aria-hidden /> {changed ? 'Numbers Changed' : GST_RETURN_STATUS_LABELS[status]}
    </Badge>
  );
}

/** "Due 11 Dec 2026", with a word when it is near or past. Nothing once the return is filed. */
export function DueDate({ dueDate, timing }: { dueDate: string; timing: GstReturnTiming }) {
  if (timing === 'DONE') return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-sm text-muted">
      {timing === 'LATE' ? 'Was due' : 'Due'} {formatDateOnly(dueDate)}
      {timing !== 'NOT_DUE' && <Badge tone={timing === 'LATE' ? 'danger' : 'sun'}>{timing === 'LATE' ? 'Late' : 'Due soon'}</Badge>}
    </span>
  );
}

/** A change to a return. When somebody else was faster (409), the page reads the return again, so it shows what is true now. */
export function useReturnMutation<V, R>(fn: (vars: V) => Promise<R>, success: string) {
  const qc = useQueryClient();
  return useFinanceMutation(
    async (vars: V) => {
      try {
        return await fn(vars);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: FIN });
        throw e;
      }
    },
    { success, quiet: true },
  );
}

/** The server's own sentence: for a return it names the record, the month or the person, which the general wording can't. */
export function ReturnError({ error }: { error: unknown }) {
  if (!error) return null;
  return <Alert tone="danger">{error instanceof ApiError && error.status === 409 ? error.message : messageFor(error)}</Alert>;
}
