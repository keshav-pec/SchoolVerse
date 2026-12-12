import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import { ATTENDANCE_REASON_LABELS, ATTENDANCE_STATUS_LABELS, type AttendanceReason, type AttendanceStatus, type CorrectionDTO, type RegisterDTO } from '@shared';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ComboboxField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { approveCorrection, AT, clockTime, rejectCorrection, requestCorrection, useAttendanceMutation, useCorrection, useCorrections, withdrawCorrection } from './api';
import { REASON_OPTIONS, STATUS_OPTIONS } from './bits';
import { CORRECTION_COPY, CORRECTION_STATE } from './help-copy';

/** The mark a submitted register has for a student: everyone not in `exceptions` is Present. */
export const markOf = (reg: RegisterDTO, studentId: string): { status: AttendanceStatus; reason: AttendanceReason | null } => {
  const m = reg.exceptions.find((e) => e.studentId === studentId);
  return m ? { status: m.status, reason: m.reason } : { status: 'PRESENT', reason: null };
};

const markText = (status: AttendanceStatus, reason: AttendanceReason | null) => `${ATTENDANCE_STATUS_LABELS[status]}${reason ? ` (${ATTENDANCE_REASON_LABELS[reason]})` : ''}`;

/**
 * **Request Correction** for a submitted or locked register. The student is fixed when opened from their row; otherwise picked here.
 * The teacher who submitted may have a same-day fix applied straight away (when the rules allow); everyone else waits for approval.
 */
export function RequestCorrectionDialog({ register, studentId: fixedStudent, open, onClose, onDone }: { register: RegisterDTO; studentId: string | null; open: boolean; onClose: () => void; onDone: (c: CorrectionDTO) => void }) {
  const [studentId, setStudentId] = useState(fixedStudent ?? '');
  const [toStatus, setToStatus] = useState('');
  const [toReason, setToReason] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  useEffect(() => {
    if (!open) return;
    setStudentId(fixedStudent ?? '');
    setToStatus('');
    setToReason('');
    setNote('');
    setErrors({});
  }, [open, fixedStudent]);

  const student = register.roster.find((r) => r.studentId === studentId);
  const now = studentId ? markOf(register, studentId) : null;

  const send = async () => {
    const e: Record<string, string> = {};
    if (!studentId) e.studentId = 'Choose a student.';
    if (!toStatus) e.toStatus = 'Choose the right mark.';
    if (!note.trim()) e.note = 'Say why in a few words.';
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const c = await requestCorrection({ registerId: register.registerId, studentId, toStatus: toStatus as AttendanceStatus, toReason: toStatus === 'PRESENT' ? null : ((toReason || null) as AttendanceReason | null), note: note.trim() });
      void qc.invalidateQueries({ queryKey: [...AT, 'corrections'] });
      toast.success(c.status === 'APPROVED' ? `Fixed: ${c.studentName} is now ${ATTENDANCE_STATUS_LABELS[c.toStatus]}.` : 'Correction requested. The School Admin will review it.');
      onDone(c);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors);
      else toast.error(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Request a correction"
      description={`${register.classLabel} · ${formatDateOnly(register.date)}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void send()} loading={busy} loadingText="Sending…">
            Send Request
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">{CORRECTION_COPY.requestHelp}</p>
        {fixedStudent ? (
          <p className="text-sm">
            <span className="font-semibold">{student?.fullName}</span>
          </p>
        ) : (
          <ComboboxField
            label="Student"
            required
            value={studentId}
            onChange={setStudentId}
            options={register.roster.map((r) => ({ value: r.studentId, label: r.fullName, hint: `${r.rollNumber ? `Roll ${r.rollNumber} · ` : ''}${ATTENDANCE_STATUS_LABELS[markOf(register, r.studentId).status]}` }))}
            placeholder="Choose…"
            searchPlaceholder="Search students…"
            error={errors.studentId}
          />
        )}
        {now && (
          <p className="text-sm" data-testid="current-mark">
            Marked now: <b>{markText(now.status, now.reason)}</b>
          </p>
        )}
        <ComboboxField label="Right mark" required value={toStatus} onChange={setToStatus} options={STATUS_OPTIONS.filter((o) => o.value !== now?.status || now.reason)} placeholder="Choose…" searchPlaceholder="Search marks…" error={errors.toStatus} />
        {toStatus && toStatus !== 'PRESENT' && <ComboboxField label="Reason" hint="Optional." value={toReason} onChange={setToReason} options={REASON_OPTIONS} searchPlaceholder="Search reasons…" />}
        <TextareaField label="Why" required rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} hint="For example “Came in at 9:20 with a note”." error={errors.note} />
      </div>
    </Modal>
  );
}

/** The correction requests for one register: the teacher sees their own, an approver sees all. */
export function RegisterCorrections({ registerId }: { registerId: string }) {
  const q = useCorrections({ registerId });
  const withdraw = useAttendanceMutation((id: string) => withdrawCorrection(id), { success: 'Request withdrawn.' });
  const list = q.data ?? [];
  if (list.length === 0) return null;
  return (
    <section aria-label="Correction requests" className="rounded-card border border-line bg-white p-4 shadow-card">
      <h2 className="mb-2 text-base font-bold">Correction requests</h2>
      <ul className="divide-y divide-line">
        {list.map((c) => (
          <li key={c.correctionId} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 text-sm">
              <p className="font-semibold">
                {c.studentName}: {ATTENDANCE_STATUS_LABELS[c.fromStatus]} <ArrowRight className="inline size-3.5" aria-label="to" /> {ATTENDANCE_STATUS_LABELS[c.toStatus]}
              </p>
              <p className="text-[13px] text-muted">
                {c.requestedBy.fullName} · {clockTime(c.requestedAt)}
                {c.decisionNote ? ` · “${c.decisionNote}”` : ''}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={CORRECTION_STATE[c.status].tone}>{c.selfApproved ? 'Fixed the same day' : CORRECTION_STATE[c.status].label}</Badge>
              {c.canWithdraw && (
                <Button size="sm" variant="outline" onClick={() => withdraw.mutate(c.correctionId)} loading={withdraw.isPending && withdraw.variables === c.correctionId} loadingText="Withdrawing…">
                  Withdraw
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Old and new side by side, who asked and why, the mark's history, and **Approve** / **Reject**. */
export function CorrectionReview({ correctionId, onDone }: { correctionId: string; onDone?: () => void }) {
  const { can } = useAuth();
  const q = useCorrection(correctionId);
  const [message, setMessage] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approve = useAttendanceMutation(() => approveCorrection(correctionId, message.trim() || undefined), { success: 'Correction approved. The mark is changed and the old one kept in the history.' });
  const reject = useAttendanceMutation(() => rejectCorrection(correctionId, message.trim()), { success: 'Correction not approved. Nothing changed.' });
  if (q.isLoading) return <Skeleton className="h-40 rounded-card" />;
  if (!q.data) return <Alert tone="danger">{messageFor(q.error)}</Alert>;
  const c = q.data;
  return (
    <div className="space-y-4" aria-label="Correction">
      <div className="grid grid-cols-2 gap-2" aria-label="Old and new mark">
        <div className="rounded-xl border border-line bg-canvas p-3">
          <p className="text-[12px] font-semibold text-muted uppercase">Marked now</p>
          <p className="text-lg font-extrabold">{ATTENDANCE_STATUS_LABELS[c.fromStatus]}</p>
        </div>
        <div className="rounded-xl border border-brand/30 bg-brand-soft/50 p-3">
          <p className="text-[12px] font-semibold text-brand uppercase">Change to</p>
          <p className="text-lg font-extrabold">{markText(c.toStatus, c.toReason)}</p>
        </div>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">Student</dt>
        <dd className="font-semibold">{c.studentName}</dd>
        <dt className="text-muted">Class</dt>
        <dd>
          {[c.classLabel, c.subjectName].filter(Boolean).join(' · ')} · {formatDateOnly(c.date)}
        </dd>
        <dt className="text-muted">Asked by</dt>
        <dd>
          {c.requestedBy.fullName} · {formatDateOnly(c.requestedAt.slice(0, 10))} {clockTime(c.requestedAt)}
        </dd>
        <dt className="text-muted">Why</dt>
        <dd>{c.note || '—'}</dd>
        <dt className="text-muted">Status</dt>
        <dd>
          <Badge tone={CORRECTION_STATE[c.status].tone}>{CORRECTION_STATE[c.status].label}</Badge>
          {c.decidedBy && <span className="ml-2 text-[13px] text-muted">by {c.decidedBy.fullName}{c.decisionNote ? `: “${c.decisionNote}”` : ''}</span>}
        </dd>
      </dl>
      {c.history.length > 0 && (
        <section aria-label="Mark history">
          <h3 className="mb-1 text-sm font-bold">History of this mark</h3>
          <ol className="space-y-1 text-[13px]">
            {c.history.map((h) => (
              <li key={h.revision} className="flex flex-wrap gap-x-2">
                <span className="font-semibold">{markText(h.status, h.reason)}</span>
                <span className="text-muted">
                  {h.source === 'SUBMIT' ? 'submitted' : 'corrected'} by {h.changedBy} · {formatDateOnly(h.changedAt.slice(0, 10))} {clockTime(h.changedAt)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {c.status === 'PENDING' && !c.canDecide && can('attendance:correction:approve') && <Alert tone="info">You asked for this change, so someone else must approve it.</Alert>}
      {c.canDecide && (
        <div className="space-y-3 border-t border-line pt-3">
          <TextareaField
            label={rejecting ? 'Message to the teacher' : 'Message (optional)'}
            required={rejecting}
            rows={2}
            maxLength={300}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            error={error ?? undefined}
            hint={rejecting ? 'Say why it is not approved.' : undefined}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              loading={reject.isPending}
              loadingText="Saving…"
              onClick={() => {
                if (!rejecting) return setRejecting(true);
                if (!message.trim()) return setError('Write a short message.');
                setError(null);
                reject.mutate(undefined, { onSuccess: () => onDone?.() });
              }}
            >
              Reject
            </Button>
            <Button loading={approve.isPending} loadingText="Approving…" onClick={() => approve.mutate(undefined, { onSuccess: () => onDone?.() })}>
              Approve
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
