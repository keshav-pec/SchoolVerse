import { useState } from 'react';
import { Copy, X } from 'lucide-react';
import { SUBJECT_OFFERING_TYPE_LABELS } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ComboboxField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Modal } from '@/components/sv/modal';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { useAcademicMutation, useClassOfferings, useSubjectOfferings } from './api';

/**
 * Copies the subjects of another class into this one. Pick the class, take out any subject you don't want, then save.
 * Nothing changes until Save. Extra subjects can be added afterwards in the normal way.
 */
export function CopySubjectsDialog({ classOfferingId, sessionId, locationId, onClose }: { classOfferingId: string; sessionId: string; locationId: string; onClose: () => void }) {
  const classes = useClassOfferings(sessionId, locationId);
  const [fromId, setFromId] = useState('');
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const source = useSubjectOfferings(fromId || undefined);
  const mine = useSubjectOfferings(classOfferingId);

  const have = new Set((mine.data ?? []).map((o) => o.subjectId));
  const fromSource = (source.data ?? []).filter((o) => o.status === 'ACTIVE');
  const alreadyThere = fromSource.filter((o) => have.has(o.subjectId)).length;
  const list = fromSource.filter((o) => !have.has(o.subjectId));
  const chosen = list.filter((o) => !removed.has(o.subjectOfferingId));

  const copy = useAcademicMutation((ids: string[]) => api.post<{ created: unknown[]; skipped: number }>(`/class-offerings/${classOfferingId}/subjects/copy-from/${fromId}`, { subjectOfferingIds: ids }), {
    quiet: true,
    success: (r) => `Copied ${r.created.length} subject${r.created.length === 1 ? '' : 's'}.`,
  });

  const options = (classes.data ?? []).filter((c) => c.classOfferingId !== classOfferingId).map((c) => ({ value: c.classOfferingId, label: c.displayName, hint: `${c.subjectCount} subject${c.subjectCount === 1 ? '' : 's'}` }));

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Copy from another class"
      description="Choose a class, take out any subject you don’t want, then save. You can add more subjects afterwards."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={chosen.length === 0}
            loading={copy.isPending}
            loadingText="Saving…"
            onClick={async () => {
              setError(null);
              try {
                await copy.mutateAsync(chosen.map((o) => o.subjectOfferingId));
                onClose();
              } catch (err) {
                setError(messageFor(err));
              }
            }}
          >
            <Copy /> Save{chosen.length ? ` ${chosen.length} Subject${chosen.length === 1 ? '' : 's'}` : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ComboboxField
          label="Copy from"
          required
          value={fromId}
          onChange={(v) => {
            setFromId(v);
            setRemoved(new Set());
            setError(null);
          }}
          options={options}
          placeholder={options.length === 0 ? 'No other class yet' : 'Choose a class…'}
          searchPlaceholder="Search classes…"
        />
        {source.isLoading && <Skeleton className="h-24" role="status" aria-label="Loading subjects" />}
        {source.isError && <Alert tone="danger">{messageFor(source.error)}</Alert>}
        {fromId && source.isSuccess && (
          <section aria-label="Subjects to copy" className="space-y-2">
            {list.length === 0 ? (
              <p className="text-sm text-muted">{fromSource.length === 0 ? 'This class has no subjects yet. Choose another class.' : 'This class already has all of these subjects.'}</p>
            ) : (
              <ul className="space-y-1.5">
                {list.map((o) => {
                  const out = removed.has(o.subjectOfferingId);
                  return (
                    <li key={o.subjectOfferingId} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                      <span className={out ? 'flex-1 text-muted line-through' : 'flex-1 font-semibold'}>{o.subjectName}</span>
                      <span className="text-[13px] text-muted">{SUBJECT_OFFERING_TYPE_LABELS[o.offeringType]}</span>
                      {out ? (
                        <Button variant="ghost" size="sm" onClick={() => setRemoved((cur) => new Set([...cur].filter((x) => x !== o.subjectOfferingId)))}>
                          Undo
                        </Button>
                      ) : (
                        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${o.subjectName}`} onClick={() => setRemoved((cur) => new Set([...cur, o.subjectOfferingId]))}>
                          <X />
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {alreadyThere > 0 && <p className="text-sm text-muted">{alreadyThere} subject{alreadyThere === 1 ? ' is' : 's are'} already in this class, so they are left out.</p>}
          </section>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
}
