import { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { BELL_KIND_LABELS, type BellAssignmentsDTO, type BellBulkResultDTO, type BellScheduleDTO, type TimetablePlanDTO, type Weekday } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { DayPicker } from '@/components/sv/day-picker';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatWeekdays } from '@/lib/format';
import { useClassOfferings } from '../../academic/api';
import { useStudentContext } from '../../students/context';
import { useBellAssignments, useBellResolution, useBellSchedules, useTimetableMutation } from '../api';
import { PERIODS_INTRO } from '../help-copy';

// ───────────────────────────────────────────────────────────── who uses which: three cards

/** "Only on some days? (optional)": a tick box that opens the day buttons. Used by the class-wise card and the one-section card. */
function SomeDays({ operatingDays, on, onToggle, days, onDays, label }: { operatingDays: Weekday[]; on: boolean; onToggle: (on: boolean) => void; days: Weekday[]; onDays: (days: Weekday[]) => void; label: string }) {
  return (
    <>
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input type="checkbox" className="size-4 accent-brand" checked={on} onChange={(e) => onToggle(e.target.checked)} />
        Only on some days? (optional)
      </label>
      {on && <DayPicker label={label} days={operatingDays} value={days} onChange={onDays} compact />}
    </>
  );
}

/**
 * The class-wise list (left), its apply controls (right, top) and the one-section exception (right, below) are three cards.
 * They share one save call, so a change in any of them refreshes the others.
 */
function WhoUsesWhich({ plan, schedules, assignments, canEdit }: { plan: TimetablePlanDTO; schedules: BellScheduleDTO[]; assignments: BellAssignmentsDTO; canEdit: boolean }) {
  const ctx = useStudentContext();
  const classes = useClassOfferings(ctx.sessionId, ctx.locationId);
  const resolution = useBellResolution(plan.planId);
  const [template, setTemplate] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [someDays, setSomeDays] = useState(false);
  const [days, setDays] = useState<Weekday[]>([]);
  const [sectionTemplate, setSectionTemplate] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [sectionSomeDays, setSectionSomeDays] = useState(false);
  const [sectionDays, setSectionDays] = useState<Weekday[]>([]);
  const nameOf = useMemo(() => new Map(schedules.map((s) => [s.bellScheduleId, s.name])), [schedules]);
  const options = schedules.map((s) => ({ value: s.bellScheduleId, label: s.name, hint: BELL_KIND_LABELS[s.kind] }));
  const list = classes.data ?? [];

  const apply = useTimetableMutation((body: Record<string, unknown>) => api.post<BellBulkResultDTO>(`/timetable-plans/${plan.planId}/bell-assignments/bulk`, body), {
    success: (r) => (r.defaultSet ? 'School default changed.' : `Daily Periods set for ${r.applied} ${r.applied === 1 ? 'item' : 'items'}.`),
  });
  const clear = useTimetableMutation(
    async ({ ids, done }: { ids: string[]; done: string }) => {
      await api.post<{ removed: number }>(`/timetable-plans/${plan.planId}/bell-assignments/clear`, { assignmentIds: ids });
      return done;
    },
    { success: (done) => done },
  );
  const defaultName = nameOf.get(assignments.defaultBellScheduleId ?? '');
  const classRows = (classOfferingId: string) => assignments.items.filter((a) => a.scope === 'CLASS' && a.classOfferingId === classOfferingId);
  /** "Regular", or "Short Day on Sat. Other days: school default (Regular)": what a class follows on every school day. */
  const usesOf = (classOfferingId: string): string => {
    const rows = classRows(classOfferingId);
    const fallback = `School default (${defaultName ?? 'none yet'})`;
    if (rows.length === 0) return fallback;
    const own = rows.map((r) => `${nameOf.get(r.bellScheduleId) ?? 'Unknown'}${r.weekdays.length ? ` on ${formatWeekdays(r.weekdays)}` : ''}`).join(', ');
    const allDays = rows.some((r) => r.weekdays.length === 0) || plan.operatingDays.every((d) => rows.some((r) => r.weekdays.includes(d)));
    return allDays ? own : `${own}. Other days: ${fallback}`;
  };
  const sectionRows = assignments.items.filter((a) => a.scope === 'SECTION');
  const sectionOptions = (resolution.data?.rows ?? []).map((r) => ({ value: r.sectionOfferingId, label: r.label, hint: r.className }));
  const sectionLabel = (id: string | null) => sectionOptions.find((s) => s.value === id)?.label ?? 'A section';

  return (
    <div className="space-y-4">
      {resolution.data && resolution.data.missing.length > 0 && (
        <Alert tone="warning" title={`${resolution.data.missing.length} ${resolution.data.missing.length === 1 ? 'section has' : 'sections have'} no Daily Periods`}>
          {resolution.data.missing.map((m) => m.label).join(', ')}. Make one Daily Setup the school default in School Day Setup, or pick one for these classes here.
        </Alert>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {/* LHS: class-wise */}
        <Card className="space-y-4 p-4 sm:p-5" aria-label="Apply class-wise Daily Periods">
          <HelpHeading title="Apply class-wise Daily Periods" help={<p>Pick the Daily Periods for many classes in one go. Example: Regular for Classes 3 to 12, Junior for Nursery to Class 2. A class without its own choice uses the school default, so you only need this for classes that are different.</p>} />
          {classes.isLoading && <Skeleton className="h-24" role="status" aria-label="Loading classes" />}
          {list.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full text-sm">
                <thead className="bg-canvas text-left text-[13px] text-muted">
                  <tr>
                    {canEdit && (
                      <th scope="col" className="w-10 p-2">
                        <input
                          type="checkbox"
                          aria-label="Select all classes"
                          className="size-4 accent-brand"
                          checked={picked.length === list.length}
                          onChange={(e) => setPicked(e.target.checked ? list.map((c) => c.classOfferingId) : [])}
                        />
                      </th>
                    )}
                    <th scope="col" className="p-2 font-semibold">Class</th>
                    <th scope="col" className="p-2 font-semibold">Uses</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((c) => (
                    <tr key={c.classOfferingId}>
                      {canEdit && (
                        <td className="p-2">
                          <input
                            type="checkbox"
                            aria-label={`Choose ${c.displayName}`}
                            className="size-4 accent-brand"
                            checked={picked.includes(c.classOfferingId)}
                            onChange={(e) => setPicked(e.target.checked ? [...picked, c.classOfferingId] : picked.filter((x) => x !== c.classOfferingId))}
                          />
                        </td>
                      )}
                      <th scope="row" className="p-2 text-left font-semibold">{c.displayName}</th>
                      <td className="p-2 text-muted">
                        {usesOf(c.classOfferingId)}
                        {canEdit && defaultName && classRows(c.classOfferingId).length > 0 && (
                          <Button
                            variant="link"
                            size="sm"
                            className="ml-1 h-auto px-1 py-0"
                            aria-label={`Use the school default for ${c.displayName}`}
                            disabled={clear.isPending}
                            onClick={() => clear.mutate({ ids: classRows(c.classOfferingId).map((r) => r.assignmentId), done: `${c.displayName} uses the school default again.` })}
                          >
                            Use School Default
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {/* RHS: apply to the ticked classes, then the one-section exception */}
        <div className="space-y-4">
          {canEdit && list.length > 0 && (
            <Card className="space-y-3 p-4 sm:p-5" aria-label="Apply to chosen classes">
              <div className="flex flex-wrap items-end gap-3">
                <ComboboxField label="Apply these Daily Periods" required value={template} onChange={setTemplate} options={options} placeholder="Choose Daily Periods" searchPlaceholder="Search Daily Periods…" containerClassName="min-w-56 flex-1" />
                <Button variant="outline" onClick={() => setPicked(list.map((c) => c.classOfferingId))}>
                  Select All
                </Button>
                <Button variant="outline" onClick={() => setPicked([])}>
                  Clear
                </Button>
              </div>
              <SomeDays operatingDays={plan.operatingDays} on={someDays} onToggle={setSomeDays} days={days} onDays={setDays} label="Days for these classes" />
              <Button disabled={!template || picked.length === 0 || (someDays && days.length === 0)} loading={apply.isPending} loadingText="Saving…" onClick={() => apply.mutate({ bellScheduleId: template, scope: 'CLASS', classOfferingIds: picked, ...(someDays ? { weekdays: days } : {}) })}>
                Apply To {picked.length} {picked.length === 1 ? 'Class' : 'Classes'}
              </Button>
            </Card>
          )}

          <Card className="space-y-3 p-4 sm:p-5" aria-label="Different for one section">
            <HelpHeading title="Different for one section" help={<p>Use this only when one section follows other Daily Periods than its class. Example: 8-B has a shorter day, or 8-B uses Junior only on Saturday.</p>} />
            {sectionRows.length > 0 ? (
              <ul className="space-y-1 text-sm" aria-label="Sections with their own Daily Periods">
                {sectionRows.map((r) => (
                  <li key={r.assignmentId} className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-1.5">
                    <span>
                      <span className="font-semibold">{sectionLabel(r.sectionOfferingId)}</span>: {nameOf.get(r.bellScheduleId)}
                      {r.weekdays.length > 0 && ` on ${formatWeekdays(r.weekdays)}`}
                    </span>
                    {canEdit && (
                      <Button variant="ghost" size="icon" aria-label={`Remove ${nameOf.get(r.bellScheduleId) ?? 'Daily Periods'} from ${sectionLabel(r.sectionOfferingId)}`} disabled={clear.isPending} onClick={() => clear.mutate({ ids: [r.assignmentId], done: 'Removed. The section follows its class again.' })}>
                        <Trash2 />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">No section has its own Daily Periods. Every section follows its class.</p>
            )}
            {canEdit && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <ComboboxField label="Section" required value={sectionId} onChange={setSectionId} options={sectionOptions} placeholder="Choose section" searchPlaceholder="Search sections…" />
                  <ComboboxField label="Daily Periods" required value={sectionTemplate} onChange={setSectionTemplate} options={options} placeholder="Choose Daily Periods" searchPlaceholder="Search Daily Periods…" />
                </div>
                <SomeDays operatingDays={plan.operatingDays} on={sectionSomeDays} onToggle={setSectionSomeDays} days={sectionDays} onDays={setSectionDays} label="Days for this section" />
                <Button disabled={!sectionId || !sectionTemplate || (sectionSomeDays && sectionDays.length === 0)} loading={apply.isPending} loadingText="Saving…" onClick={() => apply.mutate({ bellScheduleId: sectionTemplate, scope: 'SECTION', sectionOfferingIds: [sectionId], ...(sectionSomeDays ? { weekdays: sectionDays } : {}) })}>
                  Save For This Section
                </Button>
              </>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── the tab

/** The "School Week" tab: which classes follow which Daily Periods. The periods themselves are made and edited in School Day Setup. */
export function PeriodsTab({ plan, canEdit }: { plan: TimetablePlanDTO; canEdit: boolean }) {
  const bells = useBellSchedules(plan.planId);
  const assignments = useBellAssignments(plan.planId);
  const schedules = bells.data ?? [];

  return (
    <div className="space-y-4">
      <TabIntro title="School Week" need="optional">
        {PERIODS_INTRO}
      </TabIntro>
      {bells.isLoading && <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading Daily Periods" />}
      {bells.isError && <ErrorState error={bells.error} onRetry={() => void bells.refetch()} />}
      {bells.data && schedules.length === 0 && (
        <EmptyState title="No Daily Periods yet" description="Make them in School Day Setup: press Create New Daily Setup, then choose the times." action={<Button asChild><a href="/timetable/setup?tab=week">Go To School Day Setup</a></Button>} />
      )}
      {schedules.length > 0 && assignments.data && <WhoUsesWhich plan={plan} schedules={schedules} assignments={assignments.data} canEdit={canEdit} />}
      {assignments.isError && <Alert tone="danger">{messageFor(assignments.error)}</Alert>}
    </div>
  );
}
