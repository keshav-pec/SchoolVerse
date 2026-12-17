import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { BellGenerateResultDTO, TimetablePlanDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/sv/modal';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { useBellPreview, useBellSchedules, useTimetableMutation, type GenerateBody } from '../api';
import { Timeline, TimelineLegend } from '../timeline';
import { categoryOptions } from './schedule-editor';
import { ColumnHeads, RowCell, SetupSection } from './setup-form-parts';

interface BreakRow {
  id: number;
  name: string;
  start: string;
  end: string;
  type: 'BREAK' | 'LUNCH';
}

/** Break rows: name, from, to, remove. The column titles above use the same grid. */
const BREAK_COLUMNS = 'sm:grid-cols-[minmax(0,1fr)_7.5rem_7.5rem_2.75rem]';
const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** The school day form and its live preview, in a pop-up. Opens from "Create New Daily Period"; closes when the set is made. */
export function CreateDailyPeriodDialog({ plan, onClose, onCreated }: { plan: TimetablePlanDTO; onClose: () => void; onCreated: (bellScheduleId: string) => void }) {
  const bells = useBellSchedules(plan.planId);
  const [name, setName] = useState('Regular');
  const [category, setCategory] = useState('REGULAR');
  const [start, setStart] = useState('08:00');
  const [end, setEnd] = useState('14:00');
  const [minutes, setMinutes] = useState('40');
  const [breaks, setBreaks] = useState<BreakRow[]>([{ id: 1, name: 'Lunch', start: '11:40', end: '12:00', type: 'LUNCH' }]);
  // On by default, so Period 1 starts at 8:20.
  const [assembly, setAssembly] = useState(true);
  const [assemblyTime, setAssemblyTime] = useState({ start: '08:00', end: '08:20' });
  const [nextId, setNextId] = useState(2);

  const body = useMemo<GenerateBody | null>(() => {
    const length = Number(minutes);
    const rows = breaks.filter((b) => b.name.trim());
    const times = [start, end, ...rows.flatMap((b) => [b.start, b.end]), ...(assembly ? [assemblyTime.start, assemblyTime.end] : [])];
    if (!name.trim() || !Number.isInteger(length) || length < 10 || length > 180 || !times.every((t) => TIME.test(t))) return null;
    return {
      name: name.trim(),
      kind: category,
      start,
      end,
      periodMinutes: length,
      breaks: rows.map((b) => ({ name: b.name.trim(), start: b.start, end: b.end, type: b.type })),
      ...(assembly ? { assembly: { name: 'Assembly', ...assemblyTime } } : {}),
    };
  }, [name, category, start, end, minutes, breaks, assembly, assemblyTime]);

  const preview = useBellPreview(plan.planId, body);
  const create = useTimetableMutation((b: GenerateBody) => api.post<BellGenerateResultDTO>(`/timetable-plans/${plan.planId}/bell-schedules/generate`, b), {
    success: (r) => (r.alreadyExisted ? `“${r.schedule.name}” already exists with these periods.` : `Daily Setup “${r.schedule.name}” created.`),
  });
  const setBreak = (id: number, patch: Partial<BreakRow>) => setBreaks(breaks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const exists = bells.data?.some((b) => b.name.toLowerCase() === name.trim().toLowerCase());

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Create New Daily Setup"
      description="Choose the times. The preview shows the day as it will be made."
      className="max-w-5xl"
      footer={
        <>
          {exists && <p className="mr-auto self-center text-sm text-muted">There is already a Daily Setup called “{name.trim()}”. Use another name.</p>}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!body || preview.isError || !!exists}
            loading={create.isPending}
            loadingText="Creating…"
            onClick={async () => {
              if (!body) return;
              const made = await create.mutateAsync(body).catch(() => undefined);
              if (made) {
                onCreated(made.schedule.bellScheduleId);
                onClose();
              }
            }}
          >
            Create Daily Setup
          </Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-5 divide-y divide-line [&>section:not(:first-child)]:pt-5">
          <SetupSection title="The school day" help="When the day starts and ends, and how long each period is.">
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} hint="Example: Regular, Junior, Saturday." />
              <ComboboxField label="Class category" required value={category} onChange={setCategory} options={categoryOptions()} searchPlaceholder="Search categories…" hint="Which classes this day is for." />
            </div>
            <div className="grid items-start gap-3 sm:grid-cols-3">
              <TextField label="School starts" required type="time" value={start} onChange={(e) => setStart(e.target.value)} />
              <TextField label="School ends" required type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
              <TextField label="Period length" required type="number" min={10} max={180} value={minutes} onChange={(e) => setMinutes(e.target.value)} hint="In minutes." />
            </div>
          </SetupSection>

          <SetupSection title="Breaks" help="Short break, lunch or any gap with no lesson. Optional.">
            {breaks.length === 0 && <p className="rounded-xl border border-dashed border-line px-3 py-3 text-sm text-muted">No breaks. The day has lessons only.</p>}
            {breaks.length > 0 && (
              <div className="space-y-2">
                <ColumnHeads columns={BREAK_COLUMNS} heads={[{ label: 'Break name', required: true }, { label: 'From', required: true }, { label: 'To', required: true }, { label: '' }]} />
                {breaks.map((b) => (
                  <div key={b.id} className={cn('grid grid-cols-2 items-end gap-2', BREAK_COLUMNS)}>
                    <RowCell label="Break name" className="col-span-2 sm:col-span-1">
                      <Input aria-label="Break name" aria-required="true" value={b.name} onChange={(e) => setBreak(b.id, { name: e.target.value })} />
                    </RowCell>
                    <RowCell label="From">
                      <Input aria-label="From" aria-required="true" type="time" value={b.start} onChange={(e) => setBreak(b.id, { start: e.target.value })} />
                    </RowCell>
                    <RowCell label="To">
                      <Input aria-label="To" aria-required="true" type="time" value={b.end} onChange={(e) => setBreak(b.id, { end: e.target.value })} />
                    </RowCell>
                    <Button variant="ghost" size="icon" className="col-span-2 justify-self-end sm:col-span-1 sm:justify-self-auto" aria-label={`Remove ${b.name || 'break'}`} onClick={() => setBreaks(breaks.filter((x) => x.id !== b.id))}>
                      <Trash2 />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setBreaks([...breaks, { id: nextId, name: '', start: '11:00', end: '11:15', type: 'BREAK' }]);
                setNextId(nextId + 1);
              }}
            >
              <Plus /> Add Break
            </Button>
          </SetupSection>

          <SetupSection title="Morning assembly" help="Optional. Turn it on if the day starts with an assembly.">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={assembly} onChange={(e) => setAssembly(e.target.checked)} className="size-4 accent-brand" />
              Include a morning assembly
            </label>
            {assembly && (
              <div className="grid items-start gap-3 sm:grid-cols-2">
                <TextField label="Assembly from" required type="time" value={assemblyTime.start} onChange={(e) => setAssemblyTime({ ...assemblyTime, start: e.target.value })} />
                <TextField label="Assembly to" required type="time" value={assemblyTime.end} onChange={(e) => setAssemblyTime({ ...assemblyTime, end: e.target.value })} />
              </div>
            )}
          </SetupSection>
        </div>

        <SetupSection title="Preview" help="The day as it will be made." className="content-start self-start rounded-xl border border-line bg-canvas/60 p-4">
          {!body && <p className="text-sm text-muted">Fill in the times and the period length to see the day.</p>}
          {preview.isError && <Alert tone="danger">{messageFor(preview.error)}</Alert>}
          {body && preview.data && !preview.isError && (
            <div className="space-y-3">
              <Timeline periods={preview.data.periods.map((p) => ({ key: p.periodCode, name: p.periodName, start: p.start, end: p.end, startMin: p.startMin, endMin: p.endMin, periodType: p.periodType }))} />
              <TimelineLegend />
              <p className="text-sm font-semibold" data-testid="preview-summary">
                {preview.data.lessonPeriods} lesson periods a day.
              </p>
              {preview.data.message && <Alert tone="warning">{preview.data.message}</Alert>}
              <ul className="divide-y divide-line rounded-xl border border-line bg-white text-sm" aria-label="Periods">
                {preview.data.periods.map((p) => (
                  <li key={p.periodCode} className="flex items-center justify-between gap-3 px-3 py-1.5">
                    <span className="font-medium">{p.periodName}</span>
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
