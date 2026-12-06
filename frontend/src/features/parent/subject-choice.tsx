import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { ParentChildDTO, ParentChoiceGroupDTO } from '@shared';
import { BellRing, BookOpen, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useParentChild, useParentMutation, useParentSubjectChoice } from './api';
import { ChildSwitcher, useChildSelection } from './parent-layout';
import { api } from '@/lib/api';

/** On the parent Home: one alert per child who still has a subject to choose. Nothing is shown when every choice is made. */
export function SubjectChoiceAlerts({ kids }: { kids: ParentChildDTO[] }) {
  const pending = kids.filter((k) => k.subjectChoicePending);
  if (pending.length === 0) return null;
  return (
    <ul className="space-y-3" aria-label="Choices waiting for you">
      {pending.map((k) => (
        <li key={k.studentId} role="alert" className="flex flex-wrap items-center gap-3 rounded-card border border-warning/40 bg-sun-soft p-4 shadow-card">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white text-warning">
            <BellRing className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-ink">Choose subjects for {k.displayName || k.fullName}</p>
            <p className="text-[13px] text-muted">The class needs a choice before the year begins, for example Hindi or Punjabi. It takes a minute.</p>
          </div>
          <Button asChild className="min-h-11">
            <Link to={`/parent/subjects?child=${k.studentId}`}>Choose Subjects</Link>
          </Button>
        </li>
      ))}
    </ul>
  );
}

function GroupPicker({ group, picked, onChange, disabled }: { group: ParentChoiceGroupDTO; picked: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
  const single = group.max === 1;
  const toggle = (id: string) => {
    if (single) onChange([id]);
    else if (picked.includes(id)) onChange(picked.filter((x) => x !== id));
    else onChange([...picked, id]);
  };
  return (
    <fieldset className="rounded-card border border-line bg-white p-4 shadow-card">
      <legend className="px-1 text-base font-bold text-ink">{group.name}</legend>
      <p className="mb-2 text-sm text-muted">{group.summary}</p>
      <div className="flex flex-wrap gap-2">
        {group.options.map((o) => {
          const on = picked.includes(o.subjectOfferingId);
          return (
            <label
              key={o.subjectOfferingId}
              className={cn('flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold', on ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white text-ink', disabled && 'cursor-not-allowed opacity-60')}
            >
              <input type={single ? 'radio' : 'checkbox'} name={group.choiceGroupId} checked={on} disabled={disabled} onChange={() => toggle(o.subjectOfferingId)} className="size-4 accent-[var(--color-brand,#4f46e5)]" />
              {o.subjectName}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** `/parent/subjects`: pick the child's subjects where the class has a choice. */
export function ParentSubjectChoicePage() {
  const { query, children, selectedId, select } = useChildSelection();
  const q = useParentSubjectChoice(selectedId);
  const child = useParentChild(selectedId).data;
  const [picks, setPicks] = useState<Record<string, string[]>>({});
  useEffect(() => {
    if (q.data) setPicks(Object.fromEntries(q.data.groups.map((g) => [g.choiceGroupId, g.pickedIds])));
  }, [q.data]);
  const save = useParentMutation((ids: string[]) => api.put(`/parent/children/${selectedId}/subject-choice`, { subjectOfferingIds: ids }), { success: 'Subjects saved' });

  if (query.isLoading || q.isLoading) return <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading" />;
  if (!selectedId) return <EmptyState title="No children are linked to this login" description="Please contact the school." />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const d = q.data;
  const name = child?.displayName || child?.fullName || 'your child';
  const complete = d.groups.every((g) => (picks[g.choiceGroupId]?.length ?? 0) >= g.min && (picks[g.choiceGroupId]?.length ?? 0) <= g.max);

  return (
    <div className="max-w-3xl space-y-4">
      <ChildSwitcher kids={children} selectedId={selectedId} onSelect={select} />
      <div>
        <h1 className="text-[22px] font-extrabold">Choose subjects for {name}</h1>
        <p className="text-sm text-muted">
          {d.className ? `${d.className}. ` : ''}
          {d.startsOn ? `Classes start on ${formatDateOnly(d.startsOn)}. ` : ''}Pick one option in each box, then tap Save Subjects.
        </p>
      </div>
      {d.groups.length === 0 ? (
        <EmptyState illustration={<CheckCircle2 className="size-14 text-muted" aria-hidden="true" />} title="Nothing to choose" description="This class has no subject choices. The school sets the subjects." />
      ) : (
        <>
          {!d.pending && (
            <p className="flex items-center gap-2 rounded-card border border-line bg-white p-3 text-sm font-semibold text-ink">
              <CheckCircle2 className="size-5 text-success" aria-hidden="true" /> All choices are made.{d.canEdit ? ' You can still change them until classes start.' : ' To change them, please ask the school.'}
            </p>
          )}
          {d.groups.map((g) => (
            <GroupPicker key={g.choiceGroupId} group={g} picked={picks[g.choiceGroupId] ?? []} onChange={(ids) => setPicks((p) => ({ ...p, [g.choiceGroupId]: ids }))} disabled={!d.canEdit} />
          ))}
          {d.fixedSubjects.length > 0 && (
            <p className="flex items-start gap-2 text-sm text-muted">
              <BookOpen className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {name} also takes {d.fixedSubjects.join(', ')}.
            </p>
          )}
          {d.canEdit && (
            <Button className="min-h-11" disabled={!complete} loading={save.isPending} loadingText="Saving…" onClick={() => save.mutate(Object.values(picks).flat())}>
              Save Subjects
            </Button>
          )}
        </>
      )}
    </div>
  );
}
