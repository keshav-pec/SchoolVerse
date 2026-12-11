import { useState } from 'react';
import { Copy, X } from 'lucide-react';
import type { RequirementCopyClassResultDTO, RequirementListDTO, TimetablePlanDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ComboboxField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { Modal } from '@/components/sv/modal';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { useClassOfferings } from '../../academic/api';
import { useStudentContext } from '../../students/context';
import { useRequirements, useTimetableMutation } from '../api';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Copies the Subject Needs of another class into this one. Pick the class, take out any subject you don't want, then save.
 * Nothing changes until Save. Subjects are matched by name (Maths to Maths); sections that have their own values are not copied.
 */
export function CopyClassNeedsDialog({ plan, data, onClose }: { plan: TimetablePlanDTO; data: RequirementListDTO; onClose: () => void }) {
  const ctx = useStudentContext();
  const classes = useClassOfferings(ctx.sessionId, ctx.locationId);
  const [fromId, setFromId] = useState('');
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const source = useRequirements(plan.planId, fromId || undefined);

  const mine = new Map(data.items.map((i) => [i.subjectId, i]));
  const fromSource = (source.data?.items ?? []).filter((i) => i.configured);
  const notHere = fromSource.filter((i) => !mine.has(i.subjectId)).length;
  const alreadySet = fromSource.filter((i) => mine.get(i.subjectId)?.configured).length;
  const list = fromSource.filter((i) => mine.has(i.subjectId) && !mine.get(i.subjectId)!.configured);
  const chosen = list.filter((i) => !removed.has(i.subjectOfferingId));

  const copy = useTimetableMutation(
    (ids: string[]) => api.post<RequirementCopyClassResultDTO>('/subject-schedule-requirements/copy-class', { planId: plan.planId, fromClassOfferingId: fromId, toClassOfferingId: data.classOfferingId, subjectOfferingIds: ids }),
    { quiet: true, success: (r) => r.message },
  );

  const options = (classes.data ?? []).filter((c) => c.classOfferingId !== data.classOfferingId).map((c) => ({ value: c.classOfferingId, label: c.displayName, hint: plural(c.sectionCount, 'section') }));

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Copy from another class"
      description="Choose a class, take out any subject you don’t want, then save. You can change the numbers afterwards."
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
                await copy.mutateAsync(chosen.map((i) => i.subjectOfferingId));
                onClose();
              } catch (err) {
                setError(messageFor(err));
              }
            }}
          >
            <Copy /> Save{chosen.length ? ` ${plural(chosen.length, 'Subject')}` : ''}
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
        {source.isLoading && <Skeleton className="h-24" role="status" aria-label="Loading Subject Needs" />}
        {source.isError && <Alert tone="danger">{messageFor(source.error)}</Alert>}
        {fromId && source.isSuccess && (
          <section aria-label="Subject Needs to copy" className="space-y-2">
            {list.length === 0 ? (
              <p className="text-sm text-muted">
                {fromSource.length === 0 ? 'This class has no Subject Needs yet. Choose another class.' : 'Every subject of this class is either already set here or not in this class.'}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {list.map((i) => {
                  const out = removed.has(i.subjectOfferingId);
                  return (
                    <li key={i.subjectOfferingId} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                      <span className={out ? 'flex-1 text-muted line-through' : 'flex-1 font-semibold'}>{i.subjectName}</span>
                      <span className="text-[13px] text-muted">{plural(i.effective.periodsPerWeek, 'period')} a week</span>
                      {out ? (
                        <Button variant="ghost" size="sm" onClick={() => setRemoved((cur) => new Set([...cur].filter((x) => x !== i.subjectOfferingId)))}>
                          Undo
                        </Button>
                      ) : (
                        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${i.subjectName}`} onClick={() => setRemoved((cur) => new Set([...cur, i.subjectOfferingId]))}>
                          <X />
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {alreadySet > 0 && <p className="text-sm text-muted">{plural(alreadySet, 'subject')} {alreadySet === 1 ? 'is' : 'are'} already set in this class, so {alreadySet === 1 ? 'it is' : 'they are'} left out.</p>}
            {notHere > 0 && <p className="text-sm text-muted">{plural(notHere, 'subject')} {notHere === 1 ? 'is' : 'are'} not in this class, so {notHere === 1 ? 'it is' : 'they are'} left out.</p>}
          </section>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
}
