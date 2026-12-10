import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { BellGenerateResultDTO, TimetablePlanDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/field';
import { Modal } from '@/components/sv/modal';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { useBellPreview, useBellSchedules, useTimetableMutation, type GenerateBody } from '../api';
import { Timeline, TimelineLegend } from '../timeline';

interface BreakRow {
  id: number;
  name: string;
  start: string;
  end: string;
  type: 'BREAK' | 'LUNCH';
}

const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** The school day form and its live preview, in a pop-up. Opens from "Create New Daily Period"; closes when the set is made. */
export function CreateDailyPeriodDialog({ plan, onClose, onCreated }: { plan: TimetablePlanDTO; onClose: () => void; onCreated: (bellScheduleId: string) => void }) {
  const bells = useBellSchedules(plan.planId);
  const [name, setName] = useState('Regular');
  const [start, setStart] = useState('08:00');
  const [end, setEnd] = useState('14:30');
  const [minutes, setMinutes] = useState('45');
  const [breaks, setBreaks] = useState<BreakRow[]>([
    { id: 1, name: 'Short Break', start: '10:15', end: '10:30', type: 'BREAK' },
    { id: 2, name: 'Lunch', start: '12:00', end: '12:30', type: 'LUNCH' },
  ]);
  const [assembly, setAssembly] = useState(false);
  const [assemblyTime, setAssemblyTime] = useState({ start: '08:00', end: '08:10' });
  const [nextId, setNextId] = useState(3);

  const body = useMemo<GenerateBody | null>(() => {
    const length = Number(minutes);
    const rows = breaks.filter((b) => b.name.trim());
    const times = [start, end, ...rows.flatMap((b) => [b.start, b.end]), ...(assembly ? [assemblyTime.start, assemblyTime.end] : [])];
    if (!name.trim() || !Number.isInteger(length) || length < 10 || length > 180 || !times.every((t) => TIME.test(t))) return null;
    return {
      name: name.trim(),
      kind: 'REGULAR',
      start,
      end,
      periodMinutes: length,
      breaks: rows.map((b) => ({ name: b.name.trim(), start: b.start, end: b.end, type: b.type })),
      ...(assembly ? { assembly: { name: 'Assembly', ...assemblyTime } } : {}),
    };
  }, [name, start, end, minutes, breaks, assembly, assemblyTime]);

  const preview = useBellPreview(plan.planId, body);
  const create = useTimetableMutation((b: GenerateBody) => api.post<BellGenerateResultDTO>(`/timetable-plans/${plan.planId}/bell-schedules/generate`, b), {
    success: (r) => (r.alreadyExisted ? `“${r.schedule.name}” already exists with these periods.` : `Daily Periods “${r.schedule.name}” created.`),
  });
  const setBreak = (id: number, patch: Partial<BreakRow>) => setBreaks(breaks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const exists = bells.data?.some((b) => b.name.toLowerCase() === name.trim().toLowerCase());

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Create New Daily Period"
      description="Choose the times. The preview shows the day as it will be made."
      className="max-w-5xl"
      footer={
        <>
          {exists && <p className="mr-auto self-center text-sm text-muted">There are already Daily Periods called “{name.trim()}”. Use another name.</p>}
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
            Create Daily Periods
          </Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="space-y-4">
          <h3 className="text-base font-bold">The school day</h3>
          <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} hint="Example: Regular, Junior, Saturday." />
          <div className="grid gap-3 sm:grid-cols-3">
            <TextField label="School starts" required type="time" value={start} onChange={(e) => setStart(e.target.value)} />
            <TextField label="School ends" required type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
            <TextField label="Period length (minutes)" required type="number" min={10} max={180} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Breaks</legend>
            {breaks.map((b) => (
              <div key={b.id} className="grid grid-cols-[1fr_auto_auto_auto] items-end gap-2">
                <TextField label="Break name" required value={b.name} onChange={(e) => setBreak(b.id, { name: e.target.value })} />
                <TextField label="From" required type="time" value={b.start} onChange={(e) => setBreak(b.id, { start: e.target.value })} />
                <TextField label="To" required type="time" value={b.end} onChange={(e) => setBreak(b.id, { end: e.target.value })} />
                <Button variant="ghost" size="icon" aria-label={`Remove ${b.name || 'break'}`} onClick={() => setBreaks(breaks.filter((x) => x.id !== b.id))}>
                  <Trash2 />
                </Button>
              </div>
            ))}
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
          </fieldset>
          <fieldset className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={assembly} onChange={(e) => setAssembly(e.target.checked)} className="size-4 accent-brand" />
              Morning assembly (optional)
            </label>
            {assembly && (
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField label="Assembly from" required type="time" value={assemblyTime.start} onChange={(e) => setAssemblyTime({ ...assemblyTime, start: e.target.value })} />
                <TextField label="Assembly to" required type="time" value={assemblyTime.end} onChange={(e) => setAssemblyTime({ ...assemblyTime, end: e.target.value })} />
              </div>
            )}
          </fieldset>
        </div>

        <div className="space-y-3">
          <h3 className="text-base font-bold">Preview</h3>
          {!body && <p className="text-sm text-muted">Fill in the times and the period length to see the day.</p>}
          {preview.isError && <Alert tone="danger">{messageFor(preview.error)}</Alert>}
          {body && preview.data && !preview.isError && (
            <>
              <Timeline periods={preview.data.periods.map((p) => ({ key: p.periodCode, name: p.periodName, start: p.start, end: p.end, startMin: p.startMin, endMin: p.endMin, periodType: p.periodType }))} />
              <TimelineLegend />
              <p className="text-sm font-semibold" data-testid="preview-summary">
                {preview.data.lessonPeriods} lesson periods a day.
              </p>
              {preview.data.message && <Alert tone="warning">{preview.data.message}</Alert>}
              <ul className="grid gap-1 text-sm sm:grid-cols-2" aria-label="Periods">
                {preview.data.periods.map((p) => (
                  <li key={p.periodCode} className="flex justify-between gap-2 border-b border-line/60 py-1">
                    <span>{p.periodName}</span>
                    <span className="text-muted">
                      {p.start} – {p.end}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
