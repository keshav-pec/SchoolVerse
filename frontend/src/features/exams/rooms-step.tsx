import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Armchair, Pin, PinOff, Printer, Repeat, Trash2, UserPlus } from 'lucide-react';
import { plural, EXAM_TYPES_WITHOUT_ROOMS, type ExamDTO, type ExamRoomDTO, type ExamSeatDTO, type ExamSlotDTO } from '@shared';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { ComboboxField, TextField, TextareaField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { examApi, shortDay, useDateSheet, useExamMutation, usePlanningOptions, useSlot } from './api';
import { COPY, type PlannerStep } from './help-copy';

interface SlotRef {
  key: string;
  date: string;
  startTime: string;
  label: string;
}

function PinDialog({ exam, slot, seat, onClose }: { exam: ExamDTO; slot: ExamSlotDTO; seat: ExamSeatDTO; onClose: () => void }) {
  const [room, setRoom] = useState(slot.rooms.find((r) => r.seats.some((s) => s.seatId === seat.seatId))?.physicalSpaceId ?? slot.rooms[0]!.physicalSpaceId);
  const [number, setNumber] = useState(String(seat.seatNumber));
  const [error, setError] = useState<string | null>(null);
  const pin = useExamMutation(() => examApi.pinSeat(exam.examId, { date: slot.date, startTime: slot.startTime, studentId: seat.studentId, physicalSpaceId: room, seatNumber: Number(number) }), { quiet: true, success: `${seat.fullName} pinned to seat ${number}.` });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !pin.isPending && onClose()}
      title={`Pin ${seat.fullName}`}
      description="A pinned seat stays when the seats are filled again. Useful for a student who needs to sit near the door."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={pin.isPending}>
            Cancel
          </Button>
          <Button onClick={() => pin.mutate(undefined, { onSuccess: onClose, onError: (e) => setError(messageFor(e)) })} loading={pin.isPending} loadingText="Pinning…" disabled={!Number(number)}>
            <Pin aria-hidden="true" /> Pin Seat
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        <ComboboxField label="Room" required value={room} onChange={setRoom} options={slot.rooms.map((r) => ({ value: r.physicalSpaceId, label: r.name, hint: r.capacity !== null ? `${r.capacity} seats` : undefined }))} searchPlaceholder="Search rooms…" />
        <TextField label="Seat number" required type="number" min={1} max={500} value={number} onChange={(e) => setNumber(e.target.value)} containerClassName="sm:w-40" />
      </div>
    </Modal>
  );
}

function ReplaceDialog({ exam, duty, staff, onClose }: { exam: ExamDTO; duty: ExamRoomDTO['duties'][number]; staff: { value: string; label: string; hint?: string }[]; onClose: () => void }) {
  const [employeeId, setEmployeeId] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const replace = useExamMutation(() => examApi.replaceDuty(exam.examId, duty.dutyId, { employeeId, reason: reason.trim() }), { quiet: true, success: 'Invigilator replaced.' });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !replace.isPending && onClose()}
      title={`Replace ${duty.fullName}`}
      description="Another teacher takes this duty. They must work at this campus and be free at this time."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={replace.isPending}>
            Cancel
          </Button>
          <Button onClick={() => replace.mutate(undefined, { onSuccess: onClose, onError: (e) => setError(messageFor(e)) })} loading={replace.isPending} loadingText="Replacing…" disabled={!employeeId || !reason.trim()}>
            <Repeat aria-hidden="true" /> Replace
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        <ComboboxField label="New invigilator" required value={employeeId} onChange={setEmployeeId} options={staff.filter((s) => s.value !== duty.employeeId)} placeholder="Choose…" searchPlaceholder="Search staff…" />
        <TextareaField label="Reason" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="On leave that day" />
      </div>
    </Modal>
  );
}

function RoomCard({ exam, slot, room, staff, editable, onPin }: { exam: ExamDTO; slot: ExamSlotDTO; room: ExamRoomDTO; staff: { value: string; label: string; hint?: string }[]; editable: boolean; onPin: (seat: ExamSeatDTO) => void }) {
  const [adding, setAdding] = useState('');
  const [replacing, setReplacing] = useState<ExamRoomDTO['duties'][number] | null>(null);
  const add = useExamMutation((employeeId: string) => examApi.addDuty(exam.examId, { date: slot.date, startTime: slot.startTime, physicalSpaceId: room.physicalSpaceId, employeeId }), { success: 'Invigilator added.' });
  const remove = useExamMutation((dutyId: string) => examApi.removeDuty(exam.examId, dutyId), { success: 'Invigilator removed.' });
  const unpin = useExamMutation((seatId: string) => examApi.unpinSeat(exam.examId, seatId), { success: 'Seat unpinned.' });
  const over = room.capacity !== null && room.seats.length > room.capacity;
  return (
    <Card aria-label={`Room ${room.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-base font-bold">
          <Armchair className="size-4 text-brand" aria-hidden="true" /> {room.name}
        </h3>
        <Badge tone={over ? 'danger' : 'neutral'}>
          {room.seats.length} seated{room.capacity !== null ? ` of ${room.capacity} seats` : ''}
        </Badge>
      </div>
      <div className="mt-2">
        <p className="text-[13px] font-semibold text-muted">Invigilators</p>
        {room.duties.length === 0 && <p className="text-sm text-warning">No invigilator yet.</p>}
        <ul className="mt-1 space-y-1">
          {room.duties.map((d) => (
            <li key={d.dutyId} className="flex items-center justify-between gap-2 text-sm">
              <span>{d.fullName}</span>
              {editable && (
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setReplacing(d)} aria-label={`Replace ${d.fullName}`}>
                    <Repeat aria-hidden="true" /> Replace
                  </Button>
                  <Button size="icon-sm" variant="ghost" onClick={() => remove.mutate(d.dutyId)} aria-label={`Remove ${d.fullName}`}>
                    <Trash2 aria-hidden="true" />
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
        {editable && (
          <div className="mt-2 flex items-center gap-2">
            <Combobox aria-label={`Add an invigilator to ${room.name}`} className="h-9 flex-1" value={adding} onChange={setAdding} options={staff.filter((s) => !room.duties.some((d) => d.employeeId === s.value))} placeholder="Choose a teacher…" searchPlaceholder="Search staff…" />
            <Button
              size="sm"
              variant="outline"
              disabled={!adding}
              loading={add.isPending}
              loadingText="Adding…"
              onClick={() => add.mutate(adding, { onSuccess: () => setAdding('') })}
            >
              <UserPlus aria-hidden="true" /> Add
            </Button>
          </div>
        )}
      </div>
      {room.seats.length > 0 && (
        <details className="mt-3" open={room.seats.length <= 12}>
          <summary className="cursor-pointer text-[13px] font-semibold text-brand">Seats ({room.seats.length})</summary>
          <table className="mt-1 w-full text-[13px]" aria-label={`Seats in ${room.name}`}>
            <tbody>
              {room.seats.map((s) => (
                <tr key={s.seatId} className="border-t border-line">
                  <td className="py-1 pr-2 font-semibold">#{s.seatNumber}</td>
                  <td className="py-1 pr-2">
                    {s.fullName} <span className="text-muted">· {s.sectionLabel} · Roll {s.rollNumber ?? '—'}</span>
                  </td>
                  <td className="py-1 text-right">
                    {editable &&
                      (s.pinned ? (
                        <Button size="sm" variant="ghost" onClick={() => unpin.mutate(s.seatId)} aria-label={`Unpin ${s.fullName}`}>
                          <PinOff aria-hidden="true" /> Pinned
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => onPin(s)} aria-label={`Pin ${s.fullName}`}>
                          <Pin aria-hidden="true" />
                        </Button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {replacing && <ReplaceDialog exam={exam} duty={replacing} staff={staff} onClose={() => setReplacing(null)} />}
    </Card>
  );
}

/** What is printed: the seat list of each room, or the duty list. Only shown while printing. */
function PrintSheet({ exam, slot, kind }: { exam: ExamDTO; slot: ExamSlotDTO; kind: 'rooms' | 'duties' }) {
  return (
    <div className="sv-print hidden print:block" data-testid={`print-${kind}`}>
      <h1 className="text-lg font-bold">
        {exam.name} · {shortDay(slot.date)} {slot.startTime}–{slot.endTime}
      </h1>
      <p className="text-sm">{slot.papers.join(', ')}</p>
      {kind === 'duties' ? (
        <table className="mt-3 w-full text-sm">
          <tbody>
            {slot.rooms.map((r) => (
              <tr key={r.physicalSpaceId} className="border-t">
                <td className="py-1 pr-3 font-semibold">{r.name}</td>
                <td className="py-1">{r.duties.map((d) => d.fullName).join(', ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        slot.rooms.map((r) => (
          <section key={r.physicalSpaceId} className="sv-page-break mt-4">
            <h2 className="font-bold">
              {r.name} · {r.duties.map((d) => d.fullName).join(', ')}
            </h2>
            <table className="mt-1 w-full text-sm">
              <tbody>
                {r.seats.map((s) => (
                  <tr key={s.seatId} className="border-t">
                    <td className="py-0.5 pr-3">#{s.seatNumber}</td>
                    <td className="py-0.5 pr-3">{s.fullName}</td>
                    <td className="py-0.5 pr-3">{s.sectionLabel}</td>
                    <td className="py-0.5">Roll {s.rollNumber ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))
      )}
    </div>
  );
}

function SlotPanel({ exam, slotRef, editable }: { exam: ExamDTO; slotRef: SlotRef; editable: boolean }) {
  const q = useSlot(exam.examId, slotRef.date, slotRef.startTime);
  const options = usePlanningOptions(editable ? exam.examId : undefined);
  const [mix, setMix] = useState(false);
  const [pinning, setPinning] = useState<ExamSeatDTO | null>(null);
  const [printing, setPrinting] = useState<'rooms' | 'duties' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fill = useExamMutation(() => examApi.fillSeats(exam.examId, { date: slotRef.date, startTime: slotRef.startTime, mixClasses: mix }), { quiet: true, success: (r) => r.message });
  const staff = useMemo(() => (options.data?.staff ?? []).map((s) => ({ value: s.employeeId, label: s.fullName, hint: s.employeeCode })), [options.data]);

  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(null);
  }, [printing]);

  if (q.isLoading) return <Skeleton className="h-48 rounded-card" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const slot = q.data;
  return (
    <div className="space-y-4">
      <Card aria-label="Slot">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold">
              {shortDay(slot.date)} · {slot.startTime}–{slot.endTime}
            </h2>
            <p className="text-sm text-muted">{slot.papers.join(' · ')}</p>
            <p className="mt-1 text-sm" data-testid="slot-seated">
              {slot.seated} of {plural(slot.students, 'student')} seated
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setPrinting('rooms')} disabled={slot.seated === 0}>
              <Printer aria-hidden="true" /> Print Room Lists
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPrinting('duties')}>
              <Printer aria-hidden="true" /> Print Duty List
            </Button>
          </div>
        </div>
        {slot.problems.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-[13px] font-medium text-warning">
            {slot.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {error && (
          <Alert tone="danger" className="mt-2">
            {error}
          </Alert>
        )}
        {editable && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button onClick={() => (setError(null), fill.mutate(undefined, { onError: (e) => setError(messageFor(e)) }))} loading={fill.isPending} loadingText="Filling…">
              <Armchair aria-hidden="true" /> Fill Seats
            </Button>
            {slot.papers.length > 1 && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={mix} onChange={(e) => setMix(e.target.checked)} />
                Mix classes in each room
              </label>
            )}
            <span className="text-[13px] text-muted">By roll number, room by room. Pinned seats stay.</span>
          </div>
        )}
      </Card>
      <div className="grid gap-4 md:grid-cols-2">
        {slot.rooms.map((r) => (
          <RoomCard key={r.physicalSpaceId} exam={exam} slot={slot} room={r} staff={staff} editable={editable} onPin={setPinning} />
        ))}
      </div>
      {pinning && <PinDialog exam={exam} slot={slot} seat={pinning} onClose={() => setPinning(null)} />}
      {printing && <PrintSheet exam={exam} slot={slot} kind={printing} />}
    </div>
  );
}

export function RoomsStep({ exam, onStep }: { exam: ExamDTO; onStep: (s: PlannerStep) => void }) {
  const { can } = useAuth();
  const sheet = useDateSheet(exam.examId);
  const [params, setParams] = useSearchParams();
  const editable = can('exam:plan') && !['RELEASED', 'CLOSED', 'CANCELLED'].includes(exam.status);

  const slots = useMemo<SlotRef[]>(() => {
    const map = new Map<string, SlotRef & { names: string[] }>();
    for (const s of sheet.data?.sittings ?? []) {
      if (!s.date || !s.startTime) continue;
      const key = `${s.date}|${s.startTime}`;
      const slot = map.get(key) ?? map.set(key, { key, date: s.date, startTime: s.startTime, label: '', names: [] }).get(key)!;
      slot.names.push(`${s.className} ${s.subjectName}`);
    }
    return [...map.values()].sort((a, b) => a.key.localeCompare(b.key)).map((s) => ({ ...s, label: `${shortDay(s.date)} · ${s.startTime} · ${[...new Set(s.names)].join(', ')}` }));
  }, [sheet.data]);
  const current = slots.find((s) => s.key === params.get('slot')) ?? slots[0];

  if (EXAM_TYPES_WITHOUT_ROOMS.includes(exam.type)) return <Alert tone="info">Classwork happens in the classroom, so there are no exam rooms, seats or duties to plan.</Alert>;
  if (sheet.isLoading) return <Skeleton className="h-48 rounded-card" />;
  if (slots.length === 0)
    return (
      <Card aria-label="Rooms need dates first" className="border-warning/30">
        <h2 className="text-base font-bold">Give the papers dates and rooms first</h2>
        <p className="mt-1 text-sm text-muted">Seats and duties are planned for each paper time on the date sheet.</p>
        <Button size="sm" className="mt-3" onClick={() => onStep('date-sheet')}>
          Go To Date Sheet
        </Button>
      </Card>
    );
  const unconfirmed = exam.sectionLists.filter((s) => s.state !== 'CONFIRMED').length;
  return (
    <div className="space-y-4">
      <Card aria-label="Paper times">
        <HelpHeading title="Rooms & duties" help={<p>{COPY.roomsHelp}</p>} helpLabel="About rooms and duties" className="text-base font-bold" />
        <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Paper times">
          {slots.map((s) => (
            <button
              key={s.key}
              type="button"
              role="tab"
              aria-selected={s.key === current!.key}
              onClick={() => setParams((p) => (p.set('slot', s.key), p), { replace: true })}
              className={cn('rounded-pill border px-3 py-1.5 text-left text-sm', s.key === current!.key ? 'border-brand bg-brand-soft font-semibold text-brand' : 'border-line bg-white')}
            >
              {s.label}
            </button>
          ))}
        </div>
      </Card>
      {unconfirmed > 0 && (
        <Alert tone="warning" title="Student lists first">
          Seats can be filled once every student list is confirmed ({plural(unconfirmed, 'section')} left).{' '}
          <button type="button" className="font-semibold text-brand hover:underline" onClick={() => onStep('students')}>
            Go To Students
          </button>
        </Alert>
      )}
      <SlotPanel key={current!.key} exam={exam} slotRef={current!} editable={editable} />
    </div>
  );
}

