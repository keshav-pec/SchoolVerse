import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, ListChecks, MoreHorizontal, Plus, Save, Sparkles, Undo2 } from 'lucide-react';
import type { CheckResultDTO, GridCellDTO, GridPeriodDTO, GridView, TimetablePlanDTO, TimetableVersionDTO, Weekday } from '@shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { BackLink } from '@/components/sv/back-link';
import { PageHeader } from '@/components/sv/page-header';
import { ErrorState } from '@/components/sv/error-state';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useCampusRooms } from '../../spaces/api';
import { TT, useBellResolution, useGroups, usePlanTeachers, useReadiness, useTimetableMutation } from '../api';
import { SetupSteps } from '../setup-steps';
import { ops } from '../ops/api';
import { CreatePlanCard, useTimetablePlan } from '../context';
import { TIPS } from '../help-copy';
import { AddLesson, type AddTarget } from './add-lesson';
import { useLessonActions } from './actions';
import { calls, useAttention, useGrid, useVersion } from './api';
import { SectionActions, SelectionBar, type SectionAction } from './bulk';
import { SwapConfirm } from './dialogs';
import { EditorProvider, SaveIndicator, useEditor } from './editor';
import { ScheduleGrid, slotKey, type SlotColours } from './grid';
import { Inspector } from './inspector';
import { NameDraft } from './name-draft';
import { SmartRail } from './rail';
import { RunResultCard, SmartDraftAgain, useSmartDraft, type RunResult } from './runs';
import { FixList, NewVersionForm, noWeekItems } from './start';
import { attentionUrl, draftsOf, isDraft, scheduleUrl, setupUrl, versionHint } from './working';

const VIEWS: { id: GridView; label: string }[] = [
  { id: 'section', label: 'Section' },
  { id: 'teacher', label: 'Teacher' },
  { id: 'room', label: 'Room' },
  { id: 'group', label: 'Group' },
];

/** `/timetable/schedule?version=…`. No version yet: the form that starts one. Otherwise the week of the version in the address, the draft being worked on, or the published timetable (to look at). */
export function SchedulePage() {
  const { plan, versions: all, version: shown, loading } = useTimetablePlan();
  const location = useLocation();
  const navigate = useNavigate();
  const [, setParams] = useSearchParams();
  const [result, setResult] = useState<RunResult | null>(() => (location.state as { result?: RunResult } | null)?.result ?? null);
  // The result came along from the New Version page. Forget it in the address, so a reload does not show it again.
  useEffect(() => {
    if (location.state) void navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [location, navigate]);
  // A draft from scratch has no days and periods yet, so there is no week to show: say what comes first.
  const readiness = useReadiness(shown && isDraft(shown) ? plan?.planId : undefined);
  const first = readiness.data ? noWeekItems(readiness.data) : [];

  /** Opens another version on the same class, teacher or room. What was selected belongs to the one that is going away. */
  const open = (versionId: string, outcome: RunResult | null = null) => {
    setResult(outcome);
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('version', versionId);
      next.delete('entry');
      next.delete('focus');
      return next;
    });
  };

  if (plan && shown)
    return (
      <EditorProvider key={shown.versionId} versionId={shown.versionId}>
        <VersionHeader version={shown} versions={all} onOpen={(id) => open(id)} />
        {first.length > 0 ? (
          <div className="space-y-4">
            <SetupSteps plan={plan} versionId={shown.versionId} />
            <FixList items={first} fallback={[]} versionId={shown.versionId} />
          </div>
        ) : (
          <Workspace plan={plan} version={shown} result={result} onResult={setResult} />
        )}
      </EditorProvider>
    );
  return (
    <>
      <PageHeader title="Schedule" />
      {loading && <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading" />}
      {!loading && !plan && <CreatePlanCard />}
      {!loading && plan && (
        <NewVersionForm
          plan={plan}
          versions={all}
          onCreated={(made) => open(made.versionId, made.result)}
        />
      )}
    </>
  );
}

/** The title row and, under it, which version is on the screen. Every draft and every published version is one click away. */
function VersionHeader({ version, versions, onOpen }: { version: TimetableVersionDTO; versions: TimetableVersionDTO[]; onOpen: (versionId: string) => void }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const editor = useEditor();
  const [naming, setNaming] = useState(false);
  const draft = isDraft(version);
  const canDraft = can('timetable:draft:create');
  const choices = [...draftsOf(versions), ...versions.filter((v) => v.status === 'PUBLISHED')];
  const revise = useTimetableMutation(() => ops.clone(version.versionId), { success: 'Copy made. Change it, then publish it.' });
  const fact = version.status === 'READY' ? 'Ready for review.' : draft ? 'Not published yet. Every change is saved as you make it.' : `${version.phase === 'UPCOMING' ? 'Starts on' : version.phase === 'ACTIVE' ? 'In use from' : 'Replaced. It was made for'} ${formatDateOnly(version.effectiveFrom!)}. It cannot be changed.`;
  return (
    <>
      <PageHeader
        title="Schedule"
        actions={
          <>
            {draft && canDraft && (
              <Button variant="outline" onClick={() => (editor.status === 'failed' ? toast.error('The last change is not saved yet. Press Try Again first.') : setNaming(true))}>
                <Save /> Save Draft
              </Button>
            )}
            {draft && (can('timetable:review') || can('timetable:publish')) && (
              <Button asChild variant={version.entryCount === 0 ? 'outline' : 'default'}>
                <Link to={`/timetable/versions/${version.versionId}/publish`}>
                  Review And Publish <ArrowRight />
                </Link>
              </Button>
            )}
            {!draft && canDraft && (
              <>
                <span className="flex items-center">
                  <InfoTip label="About changing a published timetable">{TIPS.published}</InfoTip>
                </span>
                <Button variant="outline" loading={revise.isPending} loadingText="Making a copy…" onClick={() => revise.mutate(undefined, { onSuccess: (made) => onOpen(made.versionId) })}>
                  Create Revision
                </Button>
                <Button asChild>
                  <Link to="/timetable/versions/new">
                    <Plus /> Create New Version
                  </Link>
                </Button>
              </>
            )}
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Combobox aria-label="Version" className="h-9 w-72" value={version.versionId} onChange={onOpen} options={choices.map((v) => ({ value: v.versionId, label: v.versionName, hint: versionHint(v) }))} searchPlaceholder="Search versions…" />
        <p className="text-sm text-muted">{fact}</p>
        {draft && canDraft && (
          <Link to="/timetable/versions/new" className="flex items-center gap-1 text-sm font-semibold text-brand hover:underline">
            <Plus className="size-4" aria-hidden="true" /> New Version
          </Link>
        )}
      </div>
      {draft && <NameDraft version={version} open={naming} onClose={() => setNaming(false)} onLeave={() => void navigate('/timetable/versions')} />}
    </>
  );
}

/** `/timetable/versions/new`: start a version from scratch, with Smart Draft, from another version or from last year. */
export function NewVersionPage() {
  const { plan, inUse, versions, loading } = useTimetablePlan();
  const navigate = useNavigate();
  return (
    <>
      <BackLink to="/timetable/versions">Versions</BackLink>
      <PageHeader title="New Version" />
      {loading && <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading" />}
      {!loading && !plan && <CreatePlanCard />}
      {!loading && plan && (
        <NewVersionForm
          plan={inUse ?? plan}
          versions={versions}
          onCreated={({ versionId, result, fresh }) => void navigate(fresh ? setupUrl(versionId, 'week') : scheduleUrl(versionId), { state: result ? { result } : null })}
        />
      )}
    </>
  );
}

function Workspace({ plan, version, result, onResult }: { plan: TimetablePlanDTO; version: TimetableVersionDTO; result: RunResult | null; onResult: (r: RunResult | null) => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const editor = useEditor();
  const actions = useLessonActions();
  const [params, setParams] = useSearchParams();
  const view = (VIEWS.some((v) => v.id === params.get('view')) ? params.get('view') : 'section') as GridView;
  const resolution = useBellResolution(plan.planId);
  const teachers = usePlanTeachers(plan.planId);
  const groups = useGroups(plan.planId);
  const rooms = useCampusRooms(plan.locationId, view === 'room');
  const sections = useMemo(() => resolution.data?.rows ?? [], [resolution.data]);

  const options = useMemo(() => {
    if (view === 'teacher') return (teachers.data ?? []).map((t) => ({ value: t.employeeId, label: t.fullName, hint: t.employeeCode }));
    if (view === 'room') return (rooms.data?.items ?? []).map((r) => ({ value: r.spaceId, label: r.spaceName, hint: undefined as string | undefined }));
    if (view === 'group') return (groups.data ?? []).map((g) => ({ value: g.groupId, label: g.name, hint: g.subjectName ?? undefined }));
    return sections.map((s) => ({ value: s.sectionOfferingId, label: s.label, hint: s.className }));
  }, [view, teachers.data, rooms.data, groups.data, sections]);
  // Open on a section that has something to show: the first one with Subject Needs, not simply the first in the list.
  const first = view === 'section' ? (sections.find((s) => s.periodsNeeded > 0)?.sectionOfferingId ?? options[0]?.value) : options[0]?.value;
  const id = params.get('id') && options.some((o) => o.value === params.get('id')) ? (params.get('id') as string) : first;

  const grid = useGrid(version.versionId, view, id);
  const live = useVersion(version.versionId);
  const attention = useAttention(version.versionId);
  const lastRev = useRef<number | null>(null);
  useEffect(() => {
    const rev = live.data?.rev;
    if (rev === undefined) return;
    if (lastRev.current !== null && lastRev.current !== rev) void qc.invalidateQueries({ queryKey: [...TT] });
    lastRev.current = rev;
  }, [live.data?.rev, qc]);

  const set = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      return next;
    });

  const [selectedId, setSelectedId] = useState<string | null>(params.get('entry'));
  const [multi, setMulti] = useState<Set<string>>(new Set());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [colours, setColours] = useState<SlotColours | null>(null);
  const [adding, setAdding] = useState<AddTarget | null>(null);
  const [swap, setSwap] = useState<{ a: GridCellDTO; b: GridCellDTO; check: CheckResultDTO } | null>(null);
  const [section, setSection] = useState<SectionAction>(null);
  const [again, setAgain] = useState(false);
  const smart = useSmartDraft((run) => onResult({ kind: 'draft', run }));

  // Nothing is picked (a view with no options): never show the week that was on the screen before.
  const g = id ? grid.data : undefined;
  const selected = g?.cells.find((c) => c.entryId === selectedId) ?? null;
  const picked = g ? g.cells.filter((c) => multi.has(c.entryId)) : [];
  const editable = !!g && (g.status === 'DRAFT' || g.status === 'READY') && can('timetable:entry:edit');
  const section0 = sections.find((s) => s.sectionOfferingId === id);
  const classId = view === 'section' ? section0?.classOfferingId : undefined;
  const classes = useMemo(() => [...new Map(sections.map((s) => [s.classOfferingId, s.className])).entries()].map(([value, label]) => ({ value, label })), [sections]);

  const hasLeft = editable && (g?.coverage?.rows ?? []).some((r) => r.left > 0);
  const aside = !!selected || hasLeft;
  const optionsLoading = view === 'teacher' ? teachers.isLoading : view === 'room' ? rooms.isLoading : view === 'group' ? groups.isLoading : resolution.isLoading;

  /** Another section, teacher or room: what was selected belongs to the week that is going away. */
  const pick = (patch: Record<string, string | null>) => {
    setSelectedId(null);
    setMulti(new Set());
    set({ ...patch, entry: null, focus: null });
  };

  const onSelect = (cell: GridCellDTO, { shift }: { shift: boolean }) => {
    if (shift) {
      setMulti((m) => {
        const next = new Set(m);
        if (next.size === 0 && selectedId) next.add(selectedId);
        if (next.has(cell.entryId)) next.delete(cell.entryId);
        else next.add(cell.entryId);
        return next;
      });
      setSelectedId(null);
    } else {
      setMulti(new Set());
      setSelectedId(cell.entryId);
    }
  };

  const onDragStart = (cell: GridCellDTO) => {
    setDraggingId(cell.entryId);
    setColours(null);
    void calls
      .slotMap(version.versionId, cell.entryId)
      .then((map) => setColours(new Map(map.days.flatMap((d) => d.slots.map((s) => [slotKey(d.weekday, s.periodId), { status: s.status, reason: s.reason }] as const)))))
      .catch(() => setColours(null));
  };
  const onDragEnd = () => {
    setDraggingId(null);
    setColours(null);
  };

  const onDrop = async (cell: GridCellDTO, weekday: Weekday, period: GridPeriodDTO, occupant: GridCellDTO | undefined) => {
    onDragEnd();
    try {
      await drop(cell, weekday, period, occupant);
    } catch (err) {
      toast.error(messageFor(err));
    }
  };

  const drop = async (cell: GridCellDTO, weekday: Weekday, period: GridPeriodDTO, occupant: GridCellDTO | undefined) => {
    if (occupant) {
      const check = await calls.check(version.versionId, [
        { op: 'move', entryId: cell.entryId, weekday, periodId: period.periodId },
        { op: 'move', entryId: occupant.entryId, weekday: cell.weekday, periodId: cell.periodId },
      ]);
      if (check.ok) setSwap({ a: cell, b: occupant, check });
      else editor.showClash({ title: 'Swap', message: check.summary, blockers: check.blockers, alternatives: [] });
      return;
    }
    if (colours?.get(slotKey(weekday, period.periodId))?.status === 'BLOCKED') {
      const check = await calls.check(version.versionId, [{ op: 'move', entryId: cell.entryId, weekday, periodId: period.periodId }]);
      editor.showClash({ title: 'Move', message: check.summary, blockers: check.blockers, alternatives: check.alternatives, apply: actions.applyAlternative(cell) });
      return;
    }
    await actions.move(cell, weekday, period.periodId);
  };

  return (
    <div className="space-y-3">
      {result && <RunResultCard result={result} versionId={version.versionId} toCheck={attention.isFetching ? undefined : attention.data?.total} onDismiss={() => onResult(null)} />}
      {editable && (smart.running || (live.data ?? version).entryCount === 0) && (
        <Card className="flex flex-col gap-3 border-brand/30 bg-brand-soft/40 p-4 sm:flex-row sm:items-center sm:justify-between" aria-label="Empty timetable">
          <div className="min-w-0 text-sm" aria-live="polite">
            <p className="text-base font-bold">{smart.running ? 'Smart Draft is filling the timetable…' : 'This timetable is empty'}</p>
            <p className="text-muted">{smart.running ? 'Please wait. A big school can take up to a minute.' : 'Click any box to add a lesson. Or let Smart Draft fill the week for every class.'}</p>
          </div>
          {can('timetable:smart_draft:run') && (
            <Button className="shrink-0" loading={smart.running} loadingText="Filling…" onClick={() => void smart.run('FILL_GAPS')}>
              <Sparkles /> Fill With Smart Draft
            </Button>
          )}
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="View" className="flex rounded-control border border-line bg-white p-0.5">
          {VIEWS.filter((v) => v.id !== 'group' || view === 'group' || (groups.data?.length ?? 0) > 0).map((v) => (
            <button key={v.id} type="button" role="tab" aria-selected={view === v.id} onClick={() => pick({ view: v.id, id: null })} className={cn('rounded-lg px-3 py-1.5 text-sm font-semibold', view === v.id ? 'bg-brand text-white' : 'text-muted hover:text-ink')}>
              {v.label}
            </button>
          ))}
        </div>
        {view === 'section' && classes.length > 0 && (
          <Combobox
            aria-label="Class"
            className="h-9 w-40"
            value={classId ?? ''}
            onChange={(c) => pick({ id: sections.find((s) => s.classOfferingId === c)?.sectionOfferingId ?? null })}
            options={classes}
            searchPlaceholder="Search classes…"
          />
        )}
        <Combobox
          aria-label={view === 'section' ? 'Section' : VIEWS.find((v) => v.id === view)!.label}
          className="h-9 w-48"
          value={id ?? ''}
          onChange={(v) => pick({ id: v })}
          options={view === 'section' ? options.filter((o) => sections.find((s) => s.sectionOfferingId === o.value)?.classOfferingId === classId) : options}
          searchPlaceholder="Search…"
          placeholder={options.length === 0 ? 'Nothing to show' : 'Choose'}
        />
        <span className="ml-auto flex items-center gap-2">
          <SaveIndicator />
          {editor.canUndo && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                // The Smart Draft result may be what is being undone, so its numbers would be wrong.
                onResult(null);
                void editor.undoLast();
              }}
            >
              <Undo2 /> Undo Last Change
            </Button>
          )}
          {editable && (attention.data?.total ?? 0) > 0 && (
            <Button asChild variant="outline" size="sm">
              <Link to={attentionUrl(version.versionId)}>
                <ListChecks /> Needs Attention ({attention.data!.total})
              </Link>
            </Button>
          )}
          {editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon-sm" aria-label="More actions">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {can('timetable:smart_draft:run') && <DropdownMenuItem onSelect={() => setAgain(true)}>Run Smart Draft</DropdownMenuItem>}
                {view === 'section' && (
                  <>
                    <DropdownMenuItem onSelect={() => setSection('fixed-period')}>Add Fixed Period</DropdownMenuItem>
                    {can('timetable:bulk:manage') && (
                      <>
                        <DropdownMenuItem onSelect={() => setSection('copy-section')}>Copy This Section To…</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setSection('copy-day')}>Copy A Day To…</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setSection('clear-section')}>Clear Section</DropdownMenuItem>
                      </>
                    )}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </span>
      </div>

      {grid.isError && <ErrorState error={grid.error} onRetry={() => void grid.refetch()} />}
      {id && !g && !grid.isError && <Skeleton className="h-96 rounded-card" role="status" aria-label="Loading the week" />}
      {!id && !optionsLoading && <p className="rounded-xl border border-line bg-white p-4 text-sm text-muted">{view === 'group' ? 'No Teaching Groups yet. Make one in Timetable Setup.' : view === 'room' ? 'No rooms at this campus yet.' : 'Nothing to show yet.'}</p>}

      {g && (
        <div className={cn('grid gap-4', aside && 'lg:grid-cols-[minmax(0,1fr)_18rem]')}>
          <div className={cn('min-w-0 space-y-3 transition-opacity', grid.isPlaceholderData && 'pointer-events-none opacity-50')}>
            {g.coverage && g.coverage.needed > 0 && (
              <p className="text-sm font-semibold" data-testid="coverage-line">
                {g.coverage.line}
              </p>
            )}
            {view === 'section' && section0 && g.coverage?.needed === 0 && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted" data-testid="no-needs">
                {section0.className} has no Subject Needs yet, so nothing is planned for {section0.label}.
                {can('timetable:setup:manage') && (
                  <Link to={`/timetable/setup?version=${version.versionId}&tab=needs&classOfferingId=${section0.classOfferingId}`} className="font-semibold text-brand hover:underline">
                    Set Subject Needs
                  </Link>
                )}
              </p>
            )}
            {g.workload && (
              <p className="text-sm font-semibold" data-testid="workload-line">
                {g.workload.week} periods this week · longest run {g.workload.longestRun}
              </p>
            )}
            {picked.length > 0 && <SelectionBar cells={picked} grid={g} onClear={() => setMulti(new Set())} />}
            <ScheduleGrid
              grid={g}
              editable={editable && (view === 'section' || view === 'group' || view === 'teacher' || view === 'room')}
              selectedId={selected?.entryId ?? null}
              multi={multi}
              draggingId={draggingId}
              colours={colours}
              onSelect={onSelect}
              onAdd={editable && (view === 'section' || view === 'group') && can('timetable:entry:create') ? (weekday, period) => setAdding({ weekday, period }) : undefined}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDrop={(c, d, p, o) => void onDrop(c, d, p, o)}
            />
          </div>
          {aside && (
            <aside className="space-y-3">
              {selected && <Inspector cell={selected} grid={g} onClose={() => setSelectedId(null)} focus={selected.entryId === params.get('entry') ? (params.get('focus') as 'teacher' | 'room' | 'move' | null) : null} />}
              {hasLeft && <SmartRail grid={g} canEdit={can('timetable:entry:create')} />}
            </aside>
          )}
        </div>
      )}

      {g && <AddLesson target={adding} grid={g} sectionId={view === 'section' ? id : undefined} classOfferingId={classId} sections={sections} onClose={() => setAdding(null)} />}
      {swap && <SwapConfirm open a={swap.a} b={swap.b} check={swap.check} onClose={() => setSwap(null)} />}
      {g && id && view === 'section' && <SectionActions action={section} onClose={() => setSection(null)} grid={g} sectionId={id} classOfferingId={classId} sections={sections} />}
      <SmartDraftAgain open={again} onClose={() => setAgain(false)} lessons={live.data?.entryCount ?? version.entryCount} onRun={(mode) => void smart.run(mode)} />
    </div>
  );
}
