import { useState } from 'react';
import { Link } from 'react-router';
import type { CoverageRowDTO, GridDTO, SlotOptionDTO } from '@shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { HelpHeading } from '@/components/sv/help';
import { TIPS } from '../help-copy';
import { useLessonActions } from './actions';
import { useRecommendedSlots } from './api';
import { useEditor } from './editor';

/** One subject with periods still to place, the best slot we found for it, and a one-click Place. */
function LeftRow({ row, canEdit }: { row: CoverageRowDTO; canEdit: boolean }) {
  const { versionId } = useEditor();
  const actions = useLessonActions();
  const [more, setMore] = useState(false);
  const target = row.kind === 'GROUP' ? { groupId: row.teachingGroupId ?? undefined } : { sectionId: row.sectionOfferingId ?? undefined, subjectOfferingId: row.subjectOfferingId };
  const rec = useRecommendedSlots(versionId, target, true);
  const place = (o: SlotOptionDTO) =>
    actions.add(`Add ${row.subjectName}`, { weekday: o.weekday, periodId: o.periodId, entryType: 'SUBJECT', subjectOfferingId: row.subjectOfferingId, ...(row.kind === 'GROUP' ? { teachingGroupId: row.teachingGroupId } : { sectionOfferingIds: [row.sectionOfferingId] }) });
  const options = rec.data ? [rec.data.recommended, ...rec.data.alternatives].filter((o): o is SlotOptionDTO => !!o) : [];
  return (
    <li className="space-y-2 rounded-xl border border-line bg-white p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="font-bold">{row.subjectName}</p>
        <span className="shrink-0 text-[13px] text-muted">
          {row.placed} of {row.needed} placed
        </span>
      </div>
      {rec.isLoading && <Skeleton className="h-9 rounded-lg" role="status" aria-label="Finding a slot" />}
      {rec.data?.recommended && (
        <div className="space-y-1">
          <p className="text-[13px]">
            <span className="font-semibold">{rec.data.recommended.label}</span>
            {rec.data.recommended.why[0] && <span className="block text-muted">{rec.data.recommended.why[0]}</span>}
          </p>
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void place(rec.data!.recommended!)} aria-label={`Place ${row.subjectName} on ${rec.data.recommended.label}`}>
                Place
              </Button>
              {options.length > 1 && (
                <Button size="sm" variant="ghost" onClick={() => setMore((m) => !m)} aria-expanded={more}>
                  More Options
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {rec.isError && <p className="text-[13px] text-muted">We could not look for a slot. Click a free box to add it yourself.</p>}
      {rec.data && !rec.data.recommended && (
        <p className="text-[13px] text-muted">
          {rec.data.message ?? 'No free slot right now.'}
          {/Assign Classes|Pick one/.test(rec.data.message ?? '') && (
            <Link to="/people" className="mt-1 block font-semibold text-brand hover:underline">
              Go To Assign Classes
            </Link>
          )}
        </p>
      )}
      {more && (
        <ul className="space-y-1" aria-label={`More options for ${row.subjectName}`}>
          {options.slice(1).map((o) => (
            <li key={`${o.weekday}-${o.periodId}`} className="flex items-center justify-between gap-2 rounded-lg bg-canvas px-2 py-1.5 text-[13px]">
              <span>{o.label}</span>
              <Button size="sm" variant="outline" onClick={() => void place(o)}>
                Place
              </Button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Beside the grid: the subjects that still have periods to place, each with its best slot. It is gone when everything is placed. */
export function SmartRail({ grid, canEdit }: { grid: GridDTO; canEdit: boolean }) {
  const left = (grid.coverage?.rows ?? []).filter((r) => r.left > 0);
  return (
    <Card className="space-y-3 p-3 sm:p-4" aria-label="Smart Rail">
      <HelpHeading title="Left to place" help={TIPS.leftToPlace} helpLabel="About Left To Place" />
      <ul className="space-y-2">
        {left.map((r) => (
          <LeftRow key={r.key} row={r} canEdit={canEdit} />
        ))}
      </ul>
    </Card>
  );
}
