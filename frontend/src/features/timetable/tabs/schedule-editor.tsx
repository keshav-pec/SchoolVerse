import { useEffect, useState } from 'react';
import { Copy, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import {
  BELL_CATEGORIES,
  BELL_KIND_LABELS,
  PERIOD_TYPES,
  PERIOD_TYPE_LABELS,
  clockToMinutes,
  minutesToClock,
  type BellPeriodDTO,
  type BellScheduleDTO,
  type PeriodType,
  type TimetablePlanDTO,
} from '@shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { Modal } from '@/components/sv/modal';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useBellSchedules, useTimetableMutation } from '../api';
import { Timeline, TimelineLegend } from '../timeline';
import { ColumnHeads, RowCell, SetupSection } from './setup-form-parts';

const typeOptions = PERIOD_TYPES.map((t) => ({ value: t, label: PERIOD_TYPE_LABELS[t] }));
/** The Class Category dropdown. A set made before Senior existed may still be Saturday, Exam day or Other, so its own value stays listed. */
export const categoryOptions = (current?: string) => [...new Set([...BELL_CATEGORIES, ...(current ? [current] : [])])].map((k) => ({ value: k, label: BELL_KIND_LABELS[k as keyof typeof BELL_KIND_LABELS] ?? k }));
/** One period row: name, from, to, kind, actions. The column titles above the rows use the same grid. */
const PERIOD_COLUMNS = 'sm:grid-cols-[minmax(0,1.4fr)_7.5rem_7.5rem_minmax(0,1fr)_5.5rem]';
/** The read-only list: name, kind, time. */
const VIEW_COLUMNS = 'sm:grid-cols-[minmax(0,1fr)_10rem_9rem]';
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** Does `start`–`end` fit this period's slot without touching the others? Returns the reason in words, or null. */
export function periodProblem(others: Pick<BellPeriodDTO, 'periodName' | 'startMin' | 'endMin' | 'start' | 'end'>[], start: string, end: string): string | null {
  if (!TIME.test(start) || !TIME.test(end)) return 'Enter the times like 08:30.';
  const s = clockToMinutes(start)!;
  const e = clockToMinutes(end)!;
  if (e <= s) return 'A period must end after it starts.';
  const clash = others.find((o) => s < o.endMin && e > o.startMin);
  return clash ? `This overlaps ${clash.periodName} (${clash.start} to ${clash.end}).` : null;
}

// ───────────────────────────────────────────────────────────── one period row

function PeriodRow({ period, others, canEdit, onInsert }: { period: BellPeriodDTO; others: BellPeriodDTO[]; canEdit: boolean; onInsert: () => void }) {
  const [name, setName] = useState(period.periodName);
  const [start, setStart] = useState(period.start);
  const [end, setEnd] = useState(period.end);
  const [type, setType] = useState<PeriodType>(period.periodType);
  useEffect(() => {
    setName(period.periodName);
    setStart(period.start);
    setEnd(period.end);
    setType(period.periodType);
  }, [period]);
  const problem = periodProblem(others, start, end);
  const save = useTimetableMutation((patch: Record<string, unknown>) => api.patch<BellPeriodDTO>(`/bell-schedule-periods/${period.periodId}`, patch), { success: (r) => (r.usedByEntries > 0 ? `Saved. ${r.usedByEntries} lessons use this period.` : 'Saved.') });
  const remove = useTimetableMutation(() => api.delete<void>(`/bell-schedule-periods/${period.periodId}`), { success: 'Period removed.', quiet: true });
  const [confirm, setConfirm] = useState(false);
  const commit = (patch: Record<string, unknown>) => {
    if (problem && ('start' in patch || 'end' in patch)) return;
    save.mutate(patch);
  };
  return (
    <div className={cn('rounded-xl border bg-white p-3', problem ? 'border-danger bg-danger-soft/40' : 'border-line')}>
      <div className={cn('grid grid-cols-2 items-end gap-2', PERIOD_COLUMNS)}>
        <RowCell label="Name" className="col-span-2 sm:col-span-1">
          <Input aria-label="Name" aria-required="true" value={name} disabled={!canEdit} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== period.periodName && commit({ periodName: name.trim() })} />
        </RowCell>
        <RowCell label="From">
          <Input aria-label="From" aria-required="true" type="time" value={start} disabled={!canEdit} onChange={(e) => setStart(e.target.value)} onBlur={() => start !== period.start && commit({ start })} aria-invalid={!!problem || undefined} />
        </RowCell>
        <RowCell label="To">
          <Input aria-label="To" aria-required="true" type="time" value={end} disabled={!canEdit} onChange={(e) => setEnd(e.target.value)} onBlur={() => end !== period.end && commit({ end })} aria-invalid={!!problem || undefined} />
        </RowCell>
        <RowCell label="Kind">
          <Combobox
            aria-label="Kind"
            value={type}
            disabled={!canEdit}
            onChange={(v) => {
              setType(v as PeriodType);
              commit({ periodType: v });
            }}
            options={typeOptions}
            searchPlaceholder="Search kinds…"
          />
        </RowCell>
        {canEdit && (
          <div className="col-span-2 flex items-center justify-end sm:col-span-1">
            <Button variant="ghost" size="icon" aria-label={`Insert a period after ${period.periodName}`} title="Insert a period after this one" onClick={onInsert}>
              <Plus />
            </Button>
            <Button variant="ghost" size="icon" aria-label={`Remove ${period.periodName}`} title="Remove this period" onClick={() => setConfirm(true)}>
              <Trash2 />
            </Button>
          </div>
        )}
      </div>
      {problem && (
        <p className="mt-2 text-sm font-semibold text-danger" role="alert">
          {problem}
        </p>
      )}
      {!problem && !period.schedulable && <p className="mt-1 text-[13px] text-muted">No lessons go here.</p>}
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={`Remove ${period.periodName}?`} description="Lessons placed in this period would have nowhere to go, so we only remove it when nothing uses it." confirmLabel="Remove Period" loadingLabel="Removing…" tone="danger" onConfirm={async () => void (await remove.mutateAsync(undefined))} />
    </div>
  );
}

// ───────────────────────────────────────────────────────────── insert a period

function InsertPeriod({ schedule, before, after, onClose }: { schedule: BellScheduleDTO; before: BellPeriodDTO | null; after: BellPeriodDTO | null; onClose: () => void }) {
  const start0 = before ? before.end : after ? minutesToClock(Math.max(0, after.startMin - 45)) : '08:00';
  const end0 = after ? after.start : minutesToClock(Math.min(1440, (before?.endMin ?? 480) + 45));
  const [name, setName] = useState('');
  const [start, setStart] = useState(start0);
  const [end, setEnd] = useState(end0);
  const [type, setType] = useState<PeriodType>('TEACHING');
  const problem = periodProblem(schedule.periods, start, end);
  const add = useTimetableMutation(() => api.post(`/bell-schedules/${schedule.bellScheduleId}/periods`, { periodName: name.trim() || (type === 'TEACHING' ? 'New Period' : PERIOD_TYPE_LABELS[type]), start, end, periodType: type }), { success: 'Period added.' });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Insert Period"
      description={before ? `After ${before.periodName}.` : 'At the start of the day.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!!problem} loading={add.isPending} loadingText="Adding…" onClick={async () => void (await add.mutateAsync(undefined).then(onClose, () => undefined))}>
            Add Period
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} hint="Optional. Example: Zero Period." />
        <div className="grid grid-cols-2 items-start gap-3">
          <TextField label="From" required type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          <TextField label="To" required type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
        <ComboboxField label="Kind" required value={type} onChange={(v) => setType(v as PeriodType)} options={typeOptions} searchPlaceholder="Search kinds…" />
        {problem && <p className="text-sm font-semibold text-danger" role="alert">{problem}</p>}
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── edit pop-up

/**
 * The Edit pop-up of one Daily Setup: its name and category, the school-default choice (with a confirmation), and its periods.
 * A Daily Setup is never deleted. It is made inactive from the list instead.
 */
export function EditDailySetupDialog({ bellScheduleId, plan, onClose }: { bellScheduleId: string; plan: TimetablePlanDTO; onClose: () => void }) {
  const bells = useBellSchedules(plan.planId, true);
  const schedule = bells.data?.find((s) => s.bellScheduleId === bellScheduleId);
  const [insert, setInsert] = useState<{ before: BellPeriodDTO | null; after: BellPeriodDTO | null } | null>(null);
  const [copy, setCopy] = useState<'copy' | 'rename' | null>(null);
  const [confirmDefault, setConfirmDefault] = useState(false);
  const makeDefault = useTimetableMutation(() => api.post(`/timetable-plans/${plan.planId}/bell-assignments/bulk`, { bellScheduleId, scope: 'DEFAULT' }), { success: `${schedule?.name ?? 'This Daily Setup'} is now the school default.`, quiet: true });
  if (!schedule) return null;
  const periods = schedule.periods;
  const active = schedule.status === 'ACTIVE';
  const previousDefault = bells.data?.find((s) => s.isDefault && s.bellScheduleId !== bellScheduleId);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit ${schedule.name}`}
      description="Change the name, the school default and the periods of this day."
      className="max-w-4xl"
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-5 [&>section:not(:first-child)]:border-t [&>section:not(:first-child)]:border-line [&>section:not(:first-child)]:pt-5">
        <SetupSection
          title="This Daily Setup"
          help={
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral">{BELL_KIND_LABELS[schedule.kind]}</Badge>
              {schedule.isDefault && <Badge tone="brand">School default</Badge>}
              {!active && <Badge tone="warning">Inactive</Badge>}
              <span>{schedule.lessonPeriods} lesson periods a day</span>
            </span>
          }
          aside={
            <div className="flex flex-wrap justify-end gap-2">
              {active && !schedule.isDefault && (
                <Button variant="outline" size="sm" onClick={() => setConfirmDefault(true)}>
                  <Star /> Make School Default
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => setCopy('rename')}>
                <Pencil /> Edit Name
              </Button>
              <Button variant="outline" size="sm" onClick={() => setCopy('copy')}>
                <Copy /> Make A Copy
              </Button>
            </div>
          }
        >
          <Timeline periods={periods.map((p) => ({ key: p.periodId, name: p.periodName, start: p.start, end: p.end, startMin: p.startMin, endMin: p.endMin, periodType: p.periodType }))} />
          <TimelineLegend />
        </SetupSection>

        <SetupSection title="Periods" help="Each change is saved when you leave the box.">
          {periods.length === 0 ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-3 py-3">
              <p className="text-sm text-muted">No periods yet.</p>
              <Button variant="outline" size="sm" onClick={() => setInsert({ before: null, after: null })}>
                <Plus /> Add Period
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <ColumnHeads columns={`${PERIOD_COLUMNS} px-3`} heads={[{ label: 'Name', required: true }, { label: 'From', required: true }, { label: 'To', required: true }, { label: 'Kind', required: true }, { label: '' }]} />
              <ul className="space-y-2" aria-label={`Periods of ${schedule.name}`}>
                {periods.map((p, i) => (
                  <li key={p.periodId}>
                    <PeriodRow period={p} others={periods.filter((o) => o.periodId !== p.periodId)} canEdit onInsert={() => setInsert({ before: p, after: periods[i + 1] ?? null })} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SetupSection>
      </div>
      {insert && <InsertPeriod schedule={schedule} before={insert.before} after={insert.after} onClose={() => setInsert(null)} />}
      {copy && <NameModal schedule={schedule} mode={copy} onClose={() => setCopy(null)} />}
      <ConfirmDialog
        open={confirmDefault}
        onOpenChange={setConfirmDefault}
        title={`Make ${schedule.name} the school default?`}
        description={
          <>
            {previousDefault ? (
              <>
                The current school default is <strong className="text-ink">{previousDefault.name}</strong>. It will be replaced by <strong className="text-ink">{schedule.name}</strong>.{' '}
              </>
            ) : (
              <>There is no school default now. </>
            )}
            Every class and section without its own Daily Setup will follow {schedule.name}.
          </>
        }
        confirmLabel="Make School Default"
        loadingLabel="Saving…"
        onConfirm={async () => void (await makeDefault.mutateAsync(undefined))}
      />
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── view pop-up

/** The View pop-up: the same day, read only. */
export function ViewDailySetupDialog({ schedule, onClose }: { schedule: BellScheduleDTO; onClose: () => void }) {
  const periods = schedule.periods;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={schedule.name}
      description={
        <span className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">{BELL_KIND_LABELS[schedule.kind]}</Badge>
          {schedule.isDefault && <Badge tone="brand">School default</Badge>}
          {schedule.status !== 'ACTIVE' && <Badge tone="warning">Inactive</Badge>}
          <span>{schedule.lessonPeriods} lesson periods a day</span>
        </span>
      }
      className="max-w-3xl"
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-5">
        <SetupSection title="The day">
          <Timeline periods={periods.map((p) => ({ key: p.periodId, name: p.periodName, start: p.start, end: p.end, startMin: p.startMin, endMin: p.endMin, periodType: p.periodType }))} />
          <TimelineLegend />
        </SetupSection>
        <SetupSection title="Periods">
          {periods.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line px-3 py-3 text-sm text-muted">No periods yet.</p>
          ) : (
            <div className="space-y-2">
              <ColumnHeads columns={`${VIEW_COLUMNS} px-3`} heads={[{ label: 'Name' }, { label: 'Kind' }, { label: 'Time' }]} />
              <ul className="divide-y divide-line rounded-xl border border-line text-sm" aria-label={`Periods of ${schedule.name}`}>
                {periods.map((p) => (
                  <li key={p.periodId} className={cn('grid items-center gap-x-2 gap-y-0.5 px-3 py-2', VIEW_COLUMNS)}>
                    <span className="font-semibold">{p.periodName}</span>
                    <span className="text-muted">{PERIOD_TYPE_LABELS[p.periodType]}</span>
                    <span className="tabular-nums text-muted">
                      {p.start} – {p.end}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SetupSection>
      </div>
    </Modal>
  );
}

function NameModal({ schedule, mode, onClose }: { schedule: BellScheduleDTO; mode: 'copy' | 'rename'; onClose: () => void }) {
  const [name, setName] = useState(mode === 'copy' ? `${schedule.name} copy` : schedule.name);
  const [kind, setKind] = useState<string>(mode === 'copy' ? 'JUNIOR' : schedule.kind);
  const save = useTimetableMutation(
    () => (mode === 'copy' ? api.post(`/bell-schedules/${schedule.bellScheduleId}/duplicate`, { name: name.trim(), kind }) : api.patch(`/bell-schedules/${schedule.bellScheduleId}`, { name: name.trim(), kind })),
    { success: mode === 'copy' ? 'Copy made.' : 'Saved.' },
  );
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={mode === 'copy' ? 'Make A Copy' : 'Edit Name'}
      description={mode === 'copy' ? 'The copy has the same periods. Change them after. Use it for Junior classes or Saturday.' : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!name.trim()} loading={save.isPending} loadingText="Saving…" onClick={async () => void (await save.mutateAsync(undefined).then(onClose, () => undefined))}>
            {mode === 'copy' ? 'Make Copy' : 'Save Name'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} hint="Example: Regular, Junior, Saturday." />
        <ComboboxField label="Class category" required value={kind} onChange={setKind} options={categoryOptions(kind)} searchPlaceholder="Search categories…" hint="Which classes this day is for." />
      </div>
    </Modal>
  );
}
