import { clockToMinutes, type CreateExamDutyData, type ExamFillResultDTO, type ExamPlanningOptionsDTO, type ExamRoomDTO, type ExamSlotDTO, type FillSeatsData, type PinSeatData, type ReplaceExamDutyData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { currentLocationIds, employeeIdsAt } from '../staff/access';
import { Employee } from '../staff/employee.model';
import { ASSIGNABLE_STATUSES } from '../staff/lifecycle';
import { spaceService } from '../spaces/spaceService';
import { employeeService } from '../staff/employee-contract';
import { roomFacts, sittingViews, slotKeyOf, type SittingView } from './clash';
import { clockOf, employeeNames, recordExamAudit, shortDate, todayAtSchool } from './context';
import { planningExam } from './exam.service';
import { ExamDuty, ExamSeat, ExamSitting, type ExamDoc, type ExamDutyDoc, type ExamSeatDoc, type ExamSittingDoc } from './models';
import { examPlan, loadExam, sittersOf, type Sitter } from './plan';

/**
 * Rooms on exam day. Papers that start together form a slot: they share their rooms, so classes can be mixed. Seats are filled room by
 * room by roll number; a pinned seat stays when the room is filled again, and no student is seated twice. One or more invigilators sit in
 * each room; nobody can be in two rooms at once.
 */

interface Slot {
  exam: ExamDoc;
  date: string;
  startMin: number;
  key: string;
  views: SittingView[];
  roomIds: string[];
}

async function loadSlot(ctx: ServiceContext, exam: ExamDoc, date: string, startTime: string): Promise<Slot> {
  const startMin = clockToMinutes(startTime)!;
  const plan = await examPlan(ctx, exam);
  const sittings = await ExamSitting.find({ tenantId: ctx.tenantId, examId: exam._id, date, startMin }).lean<ExamSittingDoc[]>();
  if (sittings.length === 0) throw AppError.notFound(`No paper of this exam starts at ${startTime} on ${shortDate(date)}.`);
  const views = sittingViews(exam, plan, sittings, await sittersOf(ctx, exam, plan));
  return { exam, date, startMin, key: slotKeyOf(date, startMin), views, roomIds: [...new Set(views.flatMap((v) => v.sitting.roomIds))] };
}

const endOf = (views: SittingView[]) => Math.max(...views.map((v) => v.sitting.startMin! + v.sitting.durationMin + v.maxExtra));

async function slotDTO(ctx: ServiceContext, slot: Slot): Promise<ExamSlotDTO> {
  const [rooms, seats, duties] = await Promise.all([
    roomFacts(ctx, slot.roomIds),
    ExamSeat.find({ tenantId: ctx.tenantId, examId: slot.exam._id, slotKey: slot.key }).lean<ExamSeatDoc[]>(),
    ExamDuty.find({ tenantId: ctx.tenantId, examId: slot.exam._id, slotKey: slot.key }).lean<ExamDutyDoc[]>(),
  ]);
  const sitterOf = new Map(slot.views.flatMap((v) => v.sitters.map((s) => [s.studentId, s] as const)));
  const people = await employeeNames(ctx, duties.map((d) => d.employeeId));
  const students = new Set(slot.views.flatMap((v) => v.sitters.map((s) => s.studentId)));
  const seated = seats.filter((s) => students.has(s.studentId));
  const roomList: ExamRoomDTO[] = slot.roomIds.map((id) => ({
    physicalSpaceId: id,
    name: rooms.get(id)?.name ?? 'Room',
    capacity: rooms.get(id)?.capacity ?? null,
    seats: seated
      .filter((s) => s.physicalSpaceId === id)
      .sort((a, b) => a.seatNumber - b.seatNumber)
      .map((s) => ({ seatId: s._id, seatNumber: s.seatNumber, studentId: s.studentId, fullName: sitterOf.get(s.studentId)?.fullName ?? 'Student', rollNumber: sitterOf.get(s.studentId)?.rollNumber ?? null, sectionLabel: sitterOf.get(s.studentId)?.sectionLabel ?? '', sittingId: s.sittingId, pinned: s.pinned })),
    duties: duties.filter((d) => d.physicalSpaceId === id).map((d) => ({ dutyId: d._id, employeeId: d.employeeId, fullName: people.get(d.employeeId) ?? 'Teacher' })),
  }));
  const unseated = students.size - seated.length;
  const problems: string[] = [];
  if (unseated > 0 && seated.length > 0) problems.push(`${unseated} student${unseated === 1 ? ' has' : 's have'} no seat. Add a room or fill the seats again.`);
  if (seated.length === 0 && students.size > 0) problems.push('No seats filled yet. Press Fill Seats.');
  for (const room of roomList) if (room.duties.length === 0) problems.push(`${room.name} has no invigilator.`);
  return { date: slot.date, startTime: clockOf(slot.startMin), endTime: clockOf(endOf(slot.views)), sittingIds: slot.views.map((v) => v.sitting._id), papers: slot.views.map((v) => v.label), students: students.size, seated: seated.length, rooms: roomList, problems };
}

export async function getSlot(ctx: ServiceContext, examId: string, date: string, startTime: string): Promise<ExamSlotDTO> {
  return slotDTO(ctx, await loadSlot(ctx, await loadExam(ctx, examId), date, startTime));
}

/** Seats need the confirmed lists, so a seat is never given to someone who is not on the list. */
function assertListsConfirmed(slot: Slot, plan: Awaited<ReturnType<typeof examPlan>>) {
  const classes = new Set(slot.views.map((v) => v.sitting.classOfferingId));
  const open = plan.sections.filter((s) => classes.has(s.classOfferingId) && !slot.exam.sectionLists.some((l) => l.sectionOfferingId === s.sectionOfferingId));
  if (open.length) throw new AppError('EXAM_LIST_NOT_CONFIRMED', `Confirm the student lists of ${open.map((s) => s.label).join(', ')} before filling seats.`);
}

/**
 * Fills the rooms of a slot in order, by class, section and roll number. With "mix classes", the papers of the slot take turns, so
 * students of one class do not sit side by side. A student only sits in a room their own paper uses. Pinned seats stay.
 */
export async function fillSeats(ctx: ServiceContext, examId: string, data: FillSeatsData): Promise<ExamFillResultDTO> {
  const exam = await planningExam(ctx, examId);
  const slot = await loadSlot(ctx, exam, data.date, data.startTime);
  assertListsConfirmed(slot, await examPlan(ctx, exam));
  if (slot.roomIds.length === 0) throw AppError.validation({ startTime: 'Give these papers a room on the date sheet first.' });
  const rooms = await roomFacts(ctx, slot.roomIds);
  const existing = await ExamSeat.find({ tenantId: ctx.tenantId, examId, slotKey: slot.key }).lean<ExamSeatDoc[]>();
  const paperOf = new Map<string, SittingView>();
  for (const v of slot.views) for (const s of v.sitters) if (!paperOf.has(s.studentId)) paperOf.set(s.studentId, v);
  // A pinned seat stays while it still makes sense: the student still sits here, in a room of their paper, inside the room's seats.
  const kept = existing.filter((s) => s.pinned && paperOf.get(s.studentId)?.sitting.roomIds.includes(s.physicalSpaceId) && (rooms.get(s.physicalSpaceId)?.capacity ?? Infinity) >= s.seatNumber);
  const seatedIds = new Set(kept.map((s) => s.studentId));
  const queues = slot.views.map((v) => v.sitters.filter((s) => !seatedIds.has(s.studentId) && paperOf.get(s.studentId) === v));
  const rows: Partial<ExamSeatDoc>[] = [];
  for (const roomId of slot.roomIds) {
    const capacity = rooms.get(roomId)?.capacity ?? 0;
    const taken = new Set(kept.filter((s) => s.physicalSpaceId === roomId).map((s) => s.seatNumber));
    const allowed = slot.views.map((v) => v.sitting.roomIds.includes(roomId));
    let turn = 0;
    for (let seat = 1; seat <= capacity; seat += 1) {
      if (taken.has(seat)) continue;
      let next: { s: Sitter; v: SittingView } | null = null;
      for (let tries = 0; tries < queues.length && !next; tries += 1) {
        const i = data.mixClasses ? (turn + tries) % queues.length : queues.findIndex((q, k) => allowed[k] && q.length > 0);
        if (i < 0) break;
        if (allowed[i] && queues[i]!.length > 0) next = { s: queues[i]!.shift()!, v: slot.views[i]! };
        if (!data.mixClasses) break;
      }
      if (!next) break;
      turn += 1;
      rows.push({ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId, slotKey: slot.key, date: slot.date, startMin: slot.startMin, sittingId: next.v.sitting._id, studentId: next.s.studentId, physicalSpaceId: roomId, seatNumber: seat, pinned: false, createdBy: ctx.userId, updatedBy: ctx.userId });
    }
  }
  await withTransaction(async (db) => {
    await ExamSeat.deleteMany({ tenantId: ctx.tenantId, examId, slotKey: slot.key, _id: { $nin: kept.map((s) => s._id) } }, { session: db });
    if (rows.length) await ExamSeat.create(rows, { session: db, ordered: true });
    await recordExamAudit(ctx, db, { entityType: 'exam_seat', entityId: examId, action: 'exam_seats.filled', locationId: exam.locationId, metadata: { slotKey: slot.key, seated: rows.length + kept.length, pinnedKept: kept.length, mixClasses: data.mixClasses } });
  });
  const dto = await slotDTO(ctx, slot);
  const unseated = dto.students - dto.seated;
  return { slot: dto, seated: dto.seated, unseated, message: unseated > 0 ? `${dto.seated} students seated. ${unseated} still need a seat: add a room to these papers.` : `All ${dto.seated} students have a seat.` };
}

/** Puts one student in one seat and pins it, so filling again keeps it. A student in that seat who is not pinned loses it. */
export async function pinSeat(ctx: ServiceContext, examId: string, data: PinSeatData): Promise<ExamSlotDTO> {
  const exam = await planningExam(ctx, examId);
  const slot = await loadSlot(ctx, exam, data.date, data.startTime);
  assertListsConfirmed(slot, await examPlan(ctx, exam));
  const paper = slot.views.find((v) => v.sitters.some((s) => s.studentId === data.studentId));
  if (!paper) throw AppError.validation({ studentId: 'This student does not sit any of these papers.' });
  if (!paper.sitting.roomIds.includes(data.physicalSpaceId)) throw AppError.validation({ physicalSpaceId: `${paper.label} does not use this room.` });
  const capacity = (await roomFacts(ctx, [data.physicalSpaceId])).get(data.physicalSpaceId)?.capacity;
  if (capacity !== null && capacity !== undefined && data.seatNumber > capacity) throw AppError.validation({ seatNumber: `This room has ${capacity} seats.` });
  await withTransaction(async (db) => {
    const occupant = await ExamSeat.findOne({ tenantId: ctx.tenantId, examId, slotKey: slot.key, physicalSpaceId: data.physicalSpaceId, seatNumber: data.seatNumber }).session(db).lean<ExamSeatDoc>();
    if (occupant && occupant.studentId !== data.studentId) {
      if (occupant.pinned) throw new AppError('CONFLICT', 'Someone is already pinned to this seat. Unpin them first.');
      await ExamSeat.deleteOne({ _id: occupant._id, tenantId: ctx.tenantId }, { session: db });
    }
    await ExamSeat.deleteOne({ tenantId: ctx.tenantId, examId, slotKey: slot.key, studentId: data.studentId }, { session: db });
    await ExamSeat.create([{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId, slotKey: slot.key, date: slot.date, startMin: slot.startMin, sittingId: paper.sitting._id, studentId: data.studentId, physicalSpaceId: data.physicalSpaceId, seatNumber: data.seatNumber, pinned: true, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_seat', entityId: examId, action: 'exam_seat.pinned', locationId: exam.locationId, metadata: { slotKey: slot.key, studentId: data.studentId, physicalSpaceId: data.physicalSpaceId, seatNumber: data.seatNumber } });
  });
  return slotDTO(ctx, slot);
}

export async function unpinSeat(ctx: ServiceContext, examId: string, seatId: string): Promise<{ seatId: string; pinned: false }> {
  const exam = await planningExam(ctx, examId);
  const seat = await ExamSeat.findOne({ _id: seatId, tenantId: ctx.tenantId, examId }).lean<ExamSeatDoc>();
  if (!seat) throw AppError.notFound('Seat not found.');
  await withTransaction(async (db) => {
    await ExamSeat.updateOne({ _id: seat._id, tenantId: ctx.tenantId }, { $set: { pinned: false, updatedBy: ctx.userId } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_seat', entityId: examId, action: 'exam_seat.unpinned', locationId: exam.locationId, metadata: { seatId } });
  });
  return { seatId, pinned: false };
}

// ───────────────────────────────────────────────────────────── duties

/** The teacher must work at the exam's campus and be free: not on duty anywhere else at the campus at that time, in any exam. */
async function assertFree(ctx: ServiceContext, exam: ExamDoc, slot: Slot, roomId: string, employeeId: string, ignoreDutyId?: string) {
  const summary = await employeeService.assertEmployeeUsable(ctx, employeeId, { purpose: 'NEW_ASSIGNMENT' });
  if (!(await currentLocationIds(ctx.tenantId, employeeId, slot.date)).includes(exam.locationId)) throw AppError.validation({ employeeId: `${summary.displayName} does not work at this campus on ${shortDate(slot.date)}.` });
  const here = slot.views.filter((v) => v.sitting.roomIds.includes(roomId));
  const end = here.length ? endOf(here) : endOf(slot.views);
  const busy = await ExamDuty.find({ tenantId: ctx.tenantId, locationId: exam.locationId, date: slot.date, employeeId, ...(ignoreDutyId ? { _id: { $ne: ignoreDutyId } } : {}) }).lean<ExamDutyDoc[]>();
  const clash = busy.find((d) => !(d.examId === exam._id && d.slotKey === slot.key && d.physicalSpaceId === roomId) && d.startMin < end && slot.startMin < d.endMin);
  if (clash) {
    const room = (await roomFacts(ctx, [clash.physicalSpaceId])).get(clash.physicalSpaceId)?.name ?? 'another room';
    throw new AppError('EXAM_DUTY_CLASH', `${summary.displayName} is already on duty in ${room} from ${clockOf(clash.startMin)} to ${clockOf(clash.endMin)} on ${shortDate(slot.date)}.`);
  }
  return { end, summary };
}

export async function addDuty(ctx: ServiceContext, examId: string, data: CreateExamDutyData): Promise<ExamSlotDTO> {
  const exam = await planningExam(ctx, examId);
  const slot = await loadSlot(ctx, exam, data.date, data.startTime);
  if (!slot.roomIds.includes(data.physicalSpaceId)) throw AppError.validation({ physicalSpaceId: 'No paper of this slot uses this room.' });
  const { end } = await assertFree(ctx, exam, slot, data.physicalSpaceId, data.employeeId);
  await withTransaction(async (db) => {
    if (await ExamDuty.exists({ tenantId: ctx.tenantId, examId, slotKey: slot.key, physicalSpaceId: data.physicalSpaceId, employeeId: data.employeeId }).session(db)) return;
    const [duty] = await ExamDuty.create([{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId, locationId: exam.locationId, slotKey: slot.key, date: slot.date, startMin: slot.startMin, endMin: end, physicalSpaceId: data.physicalSpaceId, employeeId: data.employeeId, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_duty', entityId: duty!._id, action: 'exam_duty.added', locationId: exam.locationId, metadata: { examId, slotKey: slot.key, physicalSpaceId: data.physicalSpaceId, employeeId: data.employeeId } });
  });
  return slotDTO(ctx, slot);
}

async function loadDuty(ctx: ServiceContext, exam: ExamDoc, dutyId: string) {
  const duty = await ExamDuty.findOne({ _id: dutyId, tenantId: ctx.tenantId, examId: exam._id }).lean<ExamDutyDoc>();
  if (!duty) throw AppError.notFound('Duty not found.');
  return duty;
}

/** Replace: another teacher takes the duty, with a reason. */
export async function replaceDuty(ctx: ServiceContext, examId: string, dutyId: string, data: ReplaceExamDutyData): Promise<ExamSlotDTO> {
  const exam = await loadExam(ctx, examId);
  if (['RELEASED', 'CLOSED', 'CANCELLED'].includes(exam.status)) throw new AppError('EXAM_NOT_EDITABLE');
  const duty = await loadDuty(ctx, exam, dutyId);
  const slot = await loadSlot(ctx, exam, duty.date, clockOf(duty.startMin));
  const { end } = await assertFree(ctx, exam, slot, duty.physicalSpaceId, data.employeeId, duty._id);
  await withTransaction(async (db) => {
    await ExamDuty.updateOne({ _id: duty._id, tenantId: ctx.tenantId }, { $set: { employeeId: data.employeeId, endMin: end, replacedEmployeeId: duty.employeeId, replaceReason: data.reason, updatedBy: ctx.userId } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_duty', entityId: duty._id, action: 'exam_duty.replaced', locationId: exam.locationId, changes: [{ field: 'employeeId', from: duty.employeeId, to: data.employeeId }], metadata: { examId, reason: data.reason } });
  });
  return slotDTO(ctx, slot);
}

export async function removeDuty(ctx: ServiceContext, examId: string, dutyId: string): Promise<ExamSlotDTO> {
  const exam = await planningExam(ctx, examId);
  const duty = await loadDuty(ctx, exam, dutyId);
  const slot = await loadSlot(ctx, exam, duty.date, clockOf(duty.startMin));
  await withTransaction(async (db) => {
    await ExamDuty.deleteOne({ _id: duty._id, tenantId: ctx.tenantId }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_duty', entityId: duty._id, action: 'exam_duty.removed', locationId: exam.locationId, metadata: { examId, employeeId: duty.employeeId } });
  });
  return slotDTO(ctx, slot);
}

// ───────────────────────────────────────────────────────────── pick lists

/**
 * Rooms and staff for the planner's pickers, so the Exam Office does not need the room or staff screens: open, schedulable rooms at the
 * exam's campus (through `spaceService`), and the staff working there today who can take a duty. The server checks each pick again.
 */
export async function planningOptions(ctx: ServiceContext, examId: string): Promise<ExamPlanningOptionsDTO> {
  const exam = await loadExam(ctx, examId);
  const today = await todayAtSchool(ctx);
  const [rooms, ids] = await Promise.all([spaceService.listSchedulableRooms(ctx, exam.locationId), employeeIdsAt(ctx.tenantId, [exam.locationId], today, false)]);
  const usable = await Employee.find({ tenantId: ctx.tenantId, _id: { $in: ids }, status: { $in: ASSIGNABLE_STATUSES } }).select('employeeCode').lean<{ _id: string; employeeCode: string }[]>();
  const [names, facts] = await Promise.all([employeeNames(ctx, usable.map((e) => e._id)), roomFacts(ctx, rooms.map((r) => r.spaceId))]);
  return {
    // The same seat count the clash check uses (exam seats when set, else classroom seats).
    rooms: rooms.map((r) => ({ physicalSpaceId: r.spaceId, name: r.spaceName, capacity: facts.get(r.spaceId)?.capacity ?? r.academicCapacity ?? null })).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })),
    staff: usable.map((e) => ({ employeeId: e._id, fullName: names.get(e._id) ?? 'Unknown', employeeCode: e.employeeCode })).sort((a, b) => a.fullName.localeCompare(b.fullName, 'en', { sensitivity: 'base' })),
  };
}
