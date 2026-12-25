import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { TextareaField } from '@/components/ui/field';
import { Modal } from '@/components/sv/modal';
import { SaveButton } from '@/components/sv/save-button';
import { ErrorBanner } from '@/features/finance/error-banner';

/**
 * "Why?", then one button: reject, cancel, skip or undo. Mount it only while it is open (`{row && <ReasonDialog … />}`), so a reason
 * typed for one item is never left behind for the next. An error stays inside the dialog.
 */
export function ReasonDialog({
  title,
  description,
  label = 'Why?',
  hint,
  confirmLabel,
  loadingLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  maxLength = 300,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  label?: string;
  hint?: ReactNode;
  confirmLabel: string;
  loadingLabel: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  maxLength?: number;
  /** Throw to keep the dialog open and show the error. */
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {cancelLabel}
          </Button>
          <SaveButton variant={tone === 'danger' ? 'destructive' : 'default'} needs={[!reason.trim() && label]} loading={busy} loadingText={loadingLabel} onClick={() => void confirm()}>
            {confirmLabel}
          </SaveButton>
        </>
      }
    >
      <div className="space-y-3">
        {children}
        <TextareaField label={label} required value={reason} onChange={(e) => setReason(e.target.value)} hint={hint} maxLength={maxLength} />
        <ErrorBanner error={error} />
      </div>
    </Modal>
  );
}
