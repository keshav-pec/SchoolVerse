import { useMemo, useState } from 'react';
import { Eye, Pencil, Plus, Search, SearchX, SlidersHorizontal, ToggleLeft, ToggleRight } from 'lucide-react';
import { BELL_CATEGORIES, BELL_KIND_LABELS, type BellScheduleDTO, type TimetablePlanDTO } from '@shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { api } from '@/lib/api';
import { useBellSchedules, useTimetableMutation } from '../api';
import { CreateDailyPeriodDialog } from './create-daily-period';
import { EditDailySetupDialog, ViewDailySetupDialog } from './schedule-editor';

const categoryFilter = [{ value: '', label: 'All categories' }, ...BELL_CATEGORIES.map((k) => ({ value: k, label: BELL_KIND_LABELS[k] }))];
const statusFilter = [
  { value: '', label: 'All' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'ARCHIVED', label: 'Inactive' },
];

/** "6 h 30 min" for the span from the first period's start to the last period's end. */
export function dayLength(schedule: Pick<BellScheduleDTO, 'periods'>): string {
  if (schedule.periods.length === 0) return '—';
  const minutes = Math.max(...schedule.periods.map((p) => p.endMin)) - Math.min(...schedule.periods.map((p) => p.startMin));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h > 0 ? `${h} h` : '', m > 0 || h === 0 ? `${m} min` : ''].filter(Boolean).join(' ');
}

const dayHours = (s: BellScheduleDTO) => (s.periods.length === 0 ? '—' : `${s.periods[0]!.start} – ${s.periods[s.periods.length - 1]!.end}`);

/**
 * The Daily Setup list: one row per Daily Setup, with View, Edit and Active/Inactive as icons. Nothing is deleted. Making a setup
 * inactive asks first, and so does making it the school default (inside Edit).
 */
export function DailySetupList({ plan, canEdit }: { plan: TimetablePlanDTO; canEdit: boolean }) {
  const bells = useBellSchedules(plan.planId, true);
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [toggling, setToggling] = useState<BellScheduleDTO | null>(null);

  const setStatusOf = useTimetableMutation((v: { id: string; status: 'ACTIVE' | 'ARCHIVED' }) => api.post<BellScheduleDTO>(`/bell-schedules/${v.id}/status`, { status: v.status }), {
    success: (r) => (r.status === 'ACTIVE' ? `${r.name} is active.` : `${r.name} is inactive.`),
    quiet: true,
  });

  const all = useMemo(() => bells.data ?? [], [bells.data]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((s) => (!q || s.name.toLowerCase().includes(q)) && (!category || s.kind === category) && (!status || s.status === status));
  }, [all, search, category, status]);
  const filtered = !!search.trim() || !!category || !!status;
  const viewed = all.find((s) => s.bellScheduleId === viewing);
  const goingInactive = toggling?.status === 'ACTIVE';

  return (
    <section className="space-y-4" aria-label="Daily Setup">
      {bells.isLoading && <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading Daily Setups" />}
      {bells.isError && <ErrorState error={bells.error} onRetry={() => void bells.refetch()} />}

      {bells.data && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-56 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" aria-label="Search Daily Setups" className="pl-10" />
            </div>
            <Button variant="outline" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
              <SlidersHorizontal /> Filters{category || status ? ` (${[category, status].filter(Boolean).length})` : ''}
            </Button>
            {canEdit && (
              <Button onClick={() => setCreating(true)}>
                <Plus /> Create New Daily Setup
              </Button>
            )}
          </div>

          {filtersOpen && (
            <div className="flex flex-wrap items-end gap-3" role="group" aria-label="Filters">
              <div className="min-w-48">
                <p className="mb-1 text-sm font-semibold">Class category</p>
                <Combobox aria-label="Filter by class category" value={category} onChange={setCategory} options={categoryFilter} searchPlaceholder="Search categories…" />
              </div>
              <div className="min-w-40">
                <p className="mb-1 text-sm font-semibold">Status</p>
                <Combobox aria-label="Filter by status" value={status} onChange={setStatus} options={statusFilter} searchPlaceholder="Search status…" />
              </div>
              {(category || status) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setCategory('');
                    setStatus('');
                  }}
                >
                  Clear Filters
                </Button>
              )}
            </div>
          )}

          {all.length === 0 ? (
            <EmptyState
              title="No Daily Setups yet"
              description="A Daily Setup is one school day: when it starts and ends, the period length and the breaks. Press Create New Daily Setup to make the first one."
            />
          ) : rows.length === 0 ? (
            <EmptyState
              illustration={<SearchX className="size-12 text-muted" aria-hidden="true" />}
              title="No Daily Setup matches"
              description="Try another name, or clear the filters."
              action={
                filtered ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setSearch('');
                      setCategory('');
                      setStatus('');
                    }}
                  >
                    Clear Search And Filters
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Card className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead className="bg-canvas text-left text-[13px] text-muted">
                  <tr>
                    <th scope="col" className="p-3 font-semibold">Daily Setup Name</th>
                    <th scope="col" className="p-3 font-semibold">Start Time – End Time</th>
                    <th scope="col" className="p-3 font-semibold">Total Day Duration</th>
                    <th scope="col" className="p-3 font-semibold" title="Periods that can hold a lesson">No. of Periods</th>
                    <th scope="col" className="p-3 font-semibold">Class Category</th>
                    <th scope="col" className="p-3 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((s) => {
                    const inactive = s.status !== 'ACTIVE';
                    return (
                      <tr key={s.bellScheduleId} className={inactive ? 'bg-canvas/60 text-muted' : undefined}>
                        <th scope="row" className="p-3 text-left font-semibold">
                          <span className="flex flex-wrap items-center gap-2">
                            {s.name}
                            {s.isDefault && <Badge tone="brand">School default</Badge>}
                            {inactive && <Badge tone="warning">Inactive</Badge>}
                          </span>
                        </th>
                        <td className="p-3">{dayHours(s)}</td>
                        <td className="p-3">{dayLength(s)}</td>
                        <td className="p-3">{s.lessonPeriods}</td>
                        <td className="p-3">{BELL_KIND_LABELS[s.kind]}</td>
                        <td className="p-3">
                          <div className="flex items-center justify-end">
                            <Button variant="ghost" size="icon-sm" aria-label={`View ${s.name}`} title="View" onClick={() => setViewing(s.bellScheduleId)}>
                              <Eye />
                            </Button>
                            {canEdit && (
                              <>
                                <Button variant="ghost" size="icon-sm" aria-label={`Edit ${s.name}`} title="Edit" onClick={() => setEditing(s.bellScheduleId)}>
                                  <Pencil />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={inactive ? `Make ${s.name} active` : `Make ${s.name} inactive`}
                                  title={inactive ? 'Inactive. Press to make it active.' : 'Active. Press to make it inactive.'}
                                  className={inactive ? 'text-muted' : 'text-success'}
                                  onClick={() => setToggling(s)}
                                >
                                  {inactive ? <ToggleLeft /> : <ToggleRight />}
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          )}
        </>
      )}

      {creating && <CreateDailyPeriodDialog plan={plan} onClose={() => setCreating(false)} onCreated={() => undefined} />}
      {viewed && <ViewDailySetupDialog schedule={viewed} onClose={() => setViewing(null)} />}
      {editing && <EditDailySetupDialog bellScheduleId={editing} plan={plan} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!toggling}
        onOpenChange={(o) => !o && setToggling(null)}
        title={goingInactive ? `Make ${toggling?.name ?? ''} inactive?` : `Make ${toggling?.name ?? ''} active?`}
        description={
          goingInactive
            ? 'An inactive Daily Setup cannot be chosen for classes. Nothing is deleted, and you can make it active again. If classes use it now, choose another one for them first.'
            : 'It can be chosen for classes again.'
        }
        confirmLabel={goingInactive ? 'Make Inactive' : 'Make Active'}
        loadingLabel="Saving…"
        tone={goingInactive ? 'danger' : 'default'}
        onConfirm={async () => {
          if (toggling) await setStatusOf.mutateAsync({ id: toggling.bellScheduleId, status: goingInactive ? 'ARCHIVED' : 'ACTIVE' });
        }}
      />
    </section>
  );
}
