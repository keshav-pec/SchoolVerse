import { useMemo, useState } from 'react';
import { CircleAlert, History, Pencil, Send, Trash2, TriangleAlert } from 'lucide-react';
import { plural, EXAM_PLANNING_STATUSES, EXAM_TYPES_WITHOUT_ROOMS, type ExamClashDTO, type ExamDTO, type ExamDateSheetDTO, type ExamSittingDTO } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { endClock, examApi, shortDay, useDateSheet, useDateSheetVersions, useExamMutation, usePlanningOptions } from './api';
import { TickChips } from './bits';
import { CLASH_TITLES, COPY } from './help-copy';

export const paperLabel = (s: Pick<ExamSittingDTO, 'className' | 'subjectName' | 'partName' | 'maxMarks'>) => `${s.className} · ${s.subjectName} · ${s.partName}${s.maxMarks ? ` (${s.maxMarks})` : ''}`;
export const timeText = (s: Pick<ExamSittingDTO, 'startTime' | 'durationMinutes'>) => (s.startTime ? `${s.startTime}–${endClock(s.startTime, s.durationMinutes)}` : 'No time');

function Clashes({ clashes }: { clashes: ExamClashDTO[] }) {
  if (clashes.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5" aria-label="Clashes">
      {clashes.map((c, i) => (
        <li key={`${c.code}-${i}`} className={cn('flex items-start gap-1.5 text-[13px] font-medium', c.severity === 'HARD' ? 'text-danger' : 'text-warning')}>
          {c.severity === 'HARD' ? <CircleAlert className="mt-0.5 size-[14px] shrink-0" aria-hidden="true" /> : <TriangleAlert className="mt-0.5 size-[14px] shrink-0" aria-hidden="true" />}
          <span>
            <b className="font-semibold">{CLASH_TITLES[c.code]}:</b> {c.message}
          </span>
        </li>
      ))}
    </ul>
  );
}

function EditPaper({ exam, paper, onClose }: { exam: ExamDTO; paper: ExamSittingDTO; onClose: () => void }) {
  const options = usePlanningOptions(exam.examId);
  const needsRooms = !EXAM_TYPES_WITHOUT_ROOMS.includes(exam.type);
  const [date, setDate] = useState(paper.date ?? exam.startDate);
  const [start, setStart] = useState(paper.startTime ?? '09:00');
  const [duration, setDuration] = useState(String(paper.durationMinutes));
  const [rooms, setRooms] = useState(paper.roomIds);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useExamMutation(() => examApi.updatePaper(exam.examId, paper.sittingId, { version: paper.version, date, startTime: start, durationMinutes: Number(duration), roomIds: rooms }), { quiet: true, success: `${paper.subjectName} saved.` });
  const roomOptions = (options.data?.rooms ?? []).map((r) => ({ value: r.physicalSpaceId, label: r.name, hint: r.capacity !== null ? `${r.capacity} seats` : 'seats unknown' }));
  // Rooms already on the paper stay pickable even if the list no longer offers them.
  for (const [i, id] of paper.roomIds.entries()) if (!roomOptions.some((o) => o.value === id)) roomOptions.push({ value: id, label: paper.roomNames[i] ?? 'Room', hint: 'not offered now' });
  const seats = rooms.reduce((n, id) => n + (options.data?.rooms.find((r) => r.physicalSpaceId === id)?.capacity ?? 0), 0);

  const submit = () => {
    const next: Record<string, string> = {};
    if (!date) next.date = 'Choose the date.';
    if (!/^\d{2}:\d{2}$/.test(start)) next.startTime = 'Enter a time like 09:30.';
    const d = Number(duration);
    if (!Number.isInteger(d) || d < 10 || d > 480) next.durationMinutes = 'Enter whole minutes from 10 to 480.';
    setErrors(next);
    if (Object.keys(next).length) return;
    save.mutate(undefined, {
      onSuccess: onClose,
      onError: (e) => setErrors(e instanceof ApiError && Object.keys(e.fieldErrors).length ? e.fieldErrors : { form: e instanceof ApiError && e.code === 'STALE_VERSION' ? 'Someone else changed this paper meanwhile. Close and open it again.' : messageFor(e) }),
    });
  };

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !save.isPending && onClose()}
      title={paperLabel(paper)}
      description={`${plural(paper.students, 'student')} sit this paper. Clashes are checked when you save.`}
      className="max-w-xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={save.isPending} loadingText="Saving…">
            Save Paper
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {errors.form && <Alert tone="danger">{errors.form}</Alert>}
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label="Date" required type="date" value={date} min={exam.startDate} max={exam.endDate} onChange={(e) => setDate(e.target.value)} error={errors.date} />
          <TextField label="Start time" required type="time" value={start} onChange={(e) => setStart(e.target.value)} error={errors.startTime} />
          <TextField label="Minutes" required type="number" min={10} max={480} value={duration} onChange={(e) => setDuration(e.target.value)} error={errors.durationMinutes} hint={/^\d{2}:\d{2}$/.test(start) && Number(duration) ? `Ends ${endClock(start, Number(duration))}` : undefined} />
        </div>
        {needsRooms ? (
          options.isLoading ? (
            <Skeleton className="h-16" />
          ) : roomOptions.length === 0 ? (
            <Alert tone="warning" title="No rooms to choose">
              No open rooms at this campus can be used. Add rooms in Space Setup first.
            </Alert>
          ) : (
            <TickChips label="Rooms" required options={roomOptions} value={rooms} onChange={setRooms} error={errors.roomIds} hint={rooms.length ? `${seats} seats picked for ${plural(paper.students, 'student')}.` : 'Pick one or more rooms.'} />
          )
        ) : (
          <p className="text-[13px] text-muted">Classwork happens in the classroom, so no exam room is needed.</p>
        )}
      </div>
    </Modal>
  );
}

function PaperRow({ s, editable, onEdit, onRemove }: { s: ExamSittingDTO; editable: boolean; onEdit: () => void; onRemove: () => void }) {
  const removable = s.clashes.some((c) => c.code === 'PAPER_NOT_IN_RULES');
  return (
    <li className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:justify-between" aria-label={paperLabel(s)} data-testid="paper-row">
      <div className="min-w-0 text-sm">
        <p>
          <b className="font-semibold">{timeText(s)}</b> · {paperLabel(s)}
        </p>
        <p className="text-[13px] text-muted">
          {s.roomNames.length ? s.roomNames.join(', ') : 'No room'} · {plural(s.students, 'student')}
        </p>
        <Clashes clashes={s.clashes} />
      </div>
      {editable && (
        <div className="flex shrink-0 gap-1">
          {removable && (
            <Button size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove ${paperLabel(s)}`}>
              <Trash2 aria-hidden="true" /> Remove
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={onEdit} aria-label={`Edit ${paperLabel(s)}`}>
            <Pencil aria-hidden="true" /> {s.date ? 'Edit' : 'Set Date'}
          </Button>
        </div>
      )}
    </li>
  );
}

/** Classes down the side, days across the top. */
function Grid({ sheet }: { sheet: ExamDateSheetDTO }) {
  const dates = [...new Set(sheet.sittings.map((s) => s.date).filter((d): d is string => !!d))].sort();
  const classes = [...new Map(sheet.sittings.map((s) => [s.classOfferingId, s.className])).entries()];
  if (dates.length === 0) return <p className="text-sm text-muted">No paper has a date yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-[13px]" aria-label="Date sheet grid">
        <thead>
          <tr>
            <th className="border border-line bg-canvas px-2 py-1.5 text-left">Class</th>
            {dates.map((d) => (
              <th key={d} className="border border-line bg-canvas px-2 py-1.5 text-left">
                {shortDay(d)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {classes.map(([id, name]) => (
            <tr key={id}>
              <th className="border border-line px-2 py-1.5 text-left font-semibold">{name}</th>
              {dates.map((d) => {
                const here = sheet.sittings.filter((s) => s.classOfferingId === id && s.date === d);
                return (
                  <td key={d} className={cn('border border-line px-2 py-1.5 align-top', here.some((s) => s.clashes.some((c) => c.severity === 'HARD')) && 'bg-danger-soft/50')}>
                    {here.map((s) => (
                      <span key={s.sittingId} className="block">
                        {s.startTime} {s.subjectName}
                      </span>
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Versions({ examId }: { examId: string }) {
  const [open, setOpen] = useState(false);
  const q = useDateSheetVersions(examId, open);
  return (
    <Card aria-label="Published versions" className="p-0 sm:p-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold sm:px-5">
        <History className="size-4" aria-hidden="true" /> Published Versions
      </button>
      {open && (
        <div className="border-t border-line px-4 py-3 sm:px-5">
          {q.isLoading ? (
            <Skeleton className="h-12" />
          ) : (q.data ?? []).length === 0 ? (
            <p className="text-sm text-muted">Not published yet.</p>
          ) : (
            <ul className="space-y-2">
              {q.data!.map((v) => (
                <li key={v.versionNumber} className="text-sm">
                  <b>Version {v.versionNumber}</b> · {formatDateTime(v.publishedAt)} by {v.publishedBy} · {plural(v.papers.length, 'paper')}
                  {v.note ? <span className="block text-[13px] text-muted">“{v.note}”</span> : null}
                  <details className="text-[13px]">
                    <summary className="cursor-pointer text-brand">Show dates</summary>
                    <ul className="mt-1 text-muted">
                      {v.papers.map((p) => (
                        <li key={p.sittingId}>
                          {shortDay(p.date)} {p.startTime} · {p.className} · {p.subjectName} · {p.partName} · {p.roomNames.join(', ') || 'No room'}
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

export function DateSheetStep({ exam }: { exam: ExamDTO }) {
  const { can } = useAuth();
  const q = useDateSheet(exam.examId);
  const editable = can('exam:plan') && EXAM_PLANNING_STATUSES.includes(exam.status);
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [editing, setEditing] = useState<ExamSittingDTO | null>(null);
  const [removing, setRemoving] = useState<ExamSittingDTO | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [note, setNote] = useState('');
  const publish = useExamMutation(() => examApi.publish(exam.examId, note.trim() || undefined), { quiet: true, success: (s) => `Date sheet published as version ${s.publishedVersion}.` });
  const remove = useExamMutation((id: string) => examApi.deletePaper(exam.examId, id), { quiet: true, success: 'Paper removed.' });

  const byDate = useMemo(() => {
    const groups = new Map<string, ExamSittingDTO[]>();
    for (const s of [...(q.data?.sittings ?? [])].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.className.localeCompare(b.className))) {
      const key = s.date ?? '';
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(s);
    }
    return [...groups];
  }, [q.data]);

  if (q.isLoading) return <Skeleton className="h-64 rounded-card" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const sheet = q.data;
  const hard = sheet.hard.length;

  return (
    <div className="space-y-4">
      <Card aria-label="Date sheet status">
        <HelpHeading title="Date sheet" help={<p>{COPY.dateSheetHelp}</p>} helpLabel="About the date sheet" className="text-base font-bold" />
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" data-testid="datesheet-status">
          {sheet.publishedVersion ? <Badge tone="success">Published · version {sheet.publishedVersion}</Badge> : <Badge tone="warning">Not published yet</Badge>}
          {sheet.changedSincePublish && <Badge tone="sun">Changed since publishing</Badge>}
          {hard > 0 && <Badge tone="danger">{plural(hard, 'clash', 'clashes')} to fix</Badge>}
          {sheet.warnings.length > 0 && <Badge tone="warning">{plural(sheet.warnings.length, 'warning')}</Badge>}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1" role="group" aria-label="View">
            <Button size="sm" variant={view === 'list' ? 'secondary' : 'ghost'} aria-pressed={view === 'list'} onClick={() => setView('list')}>
              List
            </Button>
            <Button size="sm" variant={view === 'grid' ? 'secondary' : 'ghost'} aria-pressed={view === 'grid'} onClick={() => setView('grid')}>
              Grid
            </Button>
          </div>
          {editable && (
            <div className="flex flex-wrap items-center gap-2">
              {!sheet.canPublish && <span className="text-[13px] text-danger">{hard > 0 ? 'Fix the red clashes before publishing.' : 'Nothing to publish.'}</span>}
              {sheet.canPublish && sheet.publishedVersion !== null && !sheet.changedSincePublish && <span className="text-[13px] text-muted">No changes since version {sheet.publishedVersion}.</span>}
              <Button onClick={() => setPublishOpen(true)} disabled={!sheet.canPublish || (sheet.publishedVersion !== null && !sheet.changedSincePublish)}>
                <Send aria-hidden="true" /> Publish Date Sheet
              </Button>
            </div>
          )}
        </div>
      </Card>

      {view === 'grid' ? (
        <Card aria-label="Grid">
          <Grid sheet={sheet} />
        </Card>
      ) : (
        byDate.map(([date, papers]) => (
          <Card key={date || 'none'} aria-label={date ? shortDay(date) : 'No date yet'}>
            <h2 className="text-base font-bold">{date ? shortDay(date) : 'No date yet'}</h2>
            <ul className="divide-y divide-line">
              {papers.map((s) => (
                <PaperRow key={s.sittingId} s={s} editable={editable} onEdit={() => setEditing(s)} onRemove={() => setRemoving(s)} />
              ))}
            </ul>
          </Card>
        ))
      )}
      {sheet.sittings.length === 0 && <Alert tone="info">This exam has no papers that need a sitting. Marks for its parts are due on the marks due date.</Alert>}

      {sheet.noSittingParts.length > 0 && (
        <Card aria-label="No paper needed">
          <h2 className="text-base font-bold">No paper needed</h2>
          <p className="text-[13px] text-muted">Teachers enter these marks from class work. They are due by the date shown.</p>
          <ul className="mt-2 space-y-1 text-sm">
            {sheet.noSittingParts.map((p) => (
              <li key={`${p.classOfferingId}-${p.subjectId}-${p.partKey}`}>
                {exam.classNames[p.classOfferingId] ?? 'Class'} · {p.partName}
                {sheet.sittings.find((s) => s.subjectId === p.subjectId) ? ` (${sheet.sittings.find((s) => s.subjectId === p.subjectId)!.subjectName})` : ''} · due {shortDay(p.dueDate)}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Versions examId={exam.examId} />

      {editing && <EditPaper exam={exam} paper={editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this paper?"
        description={removing ? `${paperLabel(removing)} is no longer in the Exam Rules for this exam.` : ''}
        confirmLabel="Remove Paper"
        loadingLabel="Removing…"
        tone="danger"
        onConfirm={async () => {
          if (removing) await remove.mutateAsync(removing.sittingId);
        }}
      />
      <ConfirmDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        title={sheet.publishedVersion ? `Publish version ${sheet.publishedVersion + 1}?` : 'Publish the date sheet?'}
        description={sheet.publishedVersion ? 'The new dates replace the old ones. The old version is kept in the history.' : 'Everyone planning the exam works from this version. A change later makes a new version and keeps this one.'}
        confirmLabel="Publish Date Sheet"
        loadingLabel="Publishing…"
        onConfirm={async () => {
          await publish.mutateAsync(undefined);
          setNote('');
        }}
      >
        <TextareaField label="Note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} hint="Optional. Example: Science moved to Friday." />
      </ConfirmDialog>
    </div>
  );
}
