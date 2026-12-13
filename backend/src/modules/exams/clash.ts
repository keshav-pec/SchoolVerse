import { DEFAULT_SCHOOL_DAYS, EXAM_TYPES_WITHOUT_ROOMS, type ExamClashDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { spaceService } from '../spaces/spaceService';
import { weekdayOf } from '../timetable/engine/effective';
import { timetableService } from '../timetable/schedule/effective.service';
import { clockOf, employeeNames, instantAt, schoolTimeZone, shortDate } from './context';
import { Exam, ExamDuty, ExamSitting, type ExamDoc, type ExamDutyDoc, type ExamSittingDoc } from './models';
import { examPlan, partOf, sittersOf, type ExamPlan, type Sitter } from './plan';

/**
 * The date sheet checks, in plain words. HARD clashes stop Publish; WARNINGs are shown only.
 *   hard     a paper with no date (or no room, unless the exam is classwork), a paper outside the exam dates or no longer in the rules,
 *            the same student in two papers at once (their own extra time counted), a room used by two papers at once (the longest extra
 *            time counted) or over its seats, a room that cannot be used then (Module 5), an invigilator in two places
 *   warning  more than two papers a day for a class, a day that is not a school day, a room with no seat count
 * Other exams at the same campus count too: a room or a student cannot be in two exams at once.
 */

export interface RoomFact {
  id: string;
  name: string;
  capacity: number | null;
  locationId: string | null;
  missing: boolean;
}

/** What the screen and the checks need about each room. Rooms come from Module 5 only. */
export async function roomFacts(ctx: ServiceContext, ids: string[]): Promise<Map<string, RoomFact>> {
  const out = new Map<string, RoomFact>();
  for (const id of new Set(ids)) {
    try {
      const room = await spaceService.getSpaceContext(ctx, id);
      out.set(id, { id, name: room.spaceName, capacity: room.examCapacity ?? room.academicCapacity.value, locationId: room.locationId, missing: false });
    } catch {
      out.set(id, { id, name: 'Room not found', capacity: null, locationId: null, missing: true });
    }
  }
  return out;
}

export interface SittingView {
  sitting: ExamSittingDoc;
  examId: string;
  examName: string;
  className: string;
  subjectName: string;
  partName: string;
  /** "Class VIII Mathematics · Written" */
  label: string;
  inRules: boolean;
  sitters: Sitter[];
  maxExtra: number;
}

export function sittingViews(exam: ExamDoc, plan: ExamPlan, sittings: ExamSittingDoc[], sitters: Map<string, Sitter[]>): SittingView[] {
  return sittings.map((s) => {
    const part = partOf(plan, s.classOfferingId, s.subjectId, s.partKey);
    const list = sitters.get(`${s.classOfferingId}|${s.subjectId}`) ?? [];
    const className = plan.classNames.get(s.classOfferingId) ?? 'Class';
    const subjectName = plan.subjectNames.get(s.subjectId) ?? 'Subject';
    const partName = part?.name ?? s.partKey;
    return { sitting: s, examId: exam._id, examName: exam.name, className, subjectName, partName, label: `${className} ${subjectName} · ${partName}`, inRules: Boolean(part?.needsSitting) && Boolean(plan.classes.get(s.classOfferingId)?.subjects.some((x) => x.subjectId === s.subjectId)), sitters: list, maxExtra: Math.max(0, ...list.map((x) => x.extraMin)) };
  });
}

/** Papers that start together share rooms and seats. */
export const slotKeyOf = (date: string, startMin: number) => `${date}|${startMin}`;

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
const names = (list: string[]) => (list.length <= 3 ? list.join(', ') : `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`);
const at = (v: SittingView) => `${clockOf(v.sitting.startMin!)} on ${shortDate(v.sitting.date!)}`;
const roomEnd = (v: SittingView) => v.sitting.startMin! + v.sitting.durationMin + v.maxExtra;

export interface DateSheetCheck {
  views: SittingView[];
  rooms: Map<string, RoomFact>;
  clashes: ExamClashDTO[];
}

export async function checkDateSheet(ctx: ServiceContext, exam: ExamDoc, known?: ExamPlan): Promise<DateSheetCheck> {
  const plan = known ?? (await examPlan(ctx, exam));
  const sittings = await ExamSitting.find({ tenantId: ctx.tenantId, examId: exam._id }).lean<ExamSittingDoc[]>();
  const views = sittingViews(exam, plan, sittings, await sittersOf(ctx, exam, plan));
  const clashes: ExamClashDTO[] = [];
  const hard = (code: ExamClashDTO['code'], message: string, sittingIds: string[], studentIds?: string[]) => clashes.push({ code, severity: 'HARD', message, sittingIds, ...(studentIds ? { studentIds } : {}) });
  const warn = (code: ExamClashDTO['code'], message: string, sittingIds: string[]) => clashes.push({ code, severity: 'WARNING', message, sittingIds });
  const needsRooms = !EXAM_TYPES_WITHOUT_ROOMS.includes(exam.type);

  // Each paper on its own.
  for (const v of views) {
    const id = [v.sitting._id];
    if (!v.inRules) hard('PAPER_NOT_IN_RULES', `${v.label} is no longer part of this exam. Delete it from the date sheet.`, id);
    if (!v.sitting.date || v.sitting.startMin === null) {
      hard('NO_DATE', `${v.label} has no date and time yet.`, id);
      continue;
    }
    if (v.sitting.date < exam.startDate || v.sitting.date > exam.endDate) hard('OUTSIDE_EXAM_DATES', `${v.label} is on ${shortDate(v.sitting.date)}, outside the exam dates (${shortDate(exam.startDate)} to ${shortDate(exam.endDate)}).`, id);
    if (needsRooms && v.sitting.roomIds.length === 0) hard('NO_ROOM', `${v.label} has no room yet.`, id);
  }
  const dated = views.filter((v) => v.sitting.date && v.sitting.startMin !== null);
  const dates = [...new Set(dated.map((v) => v.sitting.date!))];

  // Other exams at this campus on the same days.
  const otherSittings = dates.length ? await ExamSitting.find({ tenantId: ctx.tenantId, locationId: exam.locationId, date: { $in: dates }, examId: { $ne: exam._id }, startMin: { $ne: null } }).lean<ExamSittingDoc[]>() : [];
  const otherExams = otherSittings.length ? await Exam.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(otherSittings.map((s) => s.examId))] }, status: { $ne: 'CANCELLED' } }).lean<ExamDoc[]>() : [];
  const others: SittingView[] = [];
  for (const other of otherExams) {
    const otherPlan = await examPlan(ctx, other);
    others.push(...sittingViews(other, otherPlan, otherSittings.filter((s) => s.examId === other._id), await sittersOf(ctx, other, otherPlan)));
  }
  const all = [...dated, ...others];
  const mine = new Set(dated.map((v) => v.sitting._id));
  const otherLabel = (v: SittingView) => (v.examId === exam._id ? v.label : `${v.label} (${v.examName})`);

  // The same student in two papers at once (each student's own extra time counted).
  const byStudent = new Map<string, { v: SittingView; s: Sitter }[]>();
  for (const v of all) for (const s of v.sitters) (byStudent.get(s.studentId) ?? byStudent.set(s.studentId, []).get(s.studentId)!).push({ v, s });
  const pairs = new Map<string, { a: SittingView; b: SittingView; who: Sitter[]; extraOnly: boolean }>();
  for (const list of byStudent.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const [x, y] = [list[i]!, list[j]!];
        if (x.v.sitting._id === y.v.sitting._id || x.v.sitting.date !== y.v.sitting.date || (!mine.has(x.v.sitting._id) && !mine.has(y.v.sitting._id))) continue;
        const wx = { start: x.v.sitting.startMin!, end: x.v.sitting.startMin! + x.v.sitting.durationMin + x.s.extraMin };
        const wy = { start: y.v.sitting.startMin!, end: y.v.sitting.startMin! + y.v.sitting.durationMin + y.s.extraMin };
        if (!overlaps(wx, wy)) continue;
        const plain = overlaps({ start: wx.start, end: wx.start + x.v.sitting.durationMin }, { start: wy.start, end: wy.start + y.v.sitting.durationMin });
        const [a, b] = mine.has(x.v.sitting._id) ? [x.v, y.v] : [y.v, x.v];
        const key = [a.sitting._id, b.sitting._id].sort().join('|');
        const entry = pairs.get(key) ?? pairs.set(key, { a, b, who: [], extraOnly: true }).get(key)!;
        entry.who.push(x.s);
        if (plain) entry.extraOnly = false;
      }
    }
  }
  for (const { a, b, who, extraOnly } of pairs.values()) {
    const people = who.map((s) => `${s.fullName} (${s.sectionLabel})`);
    const lead = who.length === 1 ? people[0]! : `${who.length} students (${names(people)})`;
    hard('STUDENT_TWO_PAPERS', `${lead} ${who.length === 1 ? 'has' : 'have'} ${a.label} and also ${otherLabel(b)} at ${clockOf(b.sitting.startMin!)} on ${shortDate(b.sitting.date!)}${extraOnly ? ', counting extra time' : ''}.`, [a.sitting._id, b.sitting._id].filter((id) => mine.has(id)), who.map((s) => s.studentId));
  }

  // Rooms: used twice at once, over their seats, or not usable then.
  const roomIds = [...new Set(all.flatMap((v) => v.sitting.roomIds))];
  const rooms = await roomFacts(ctx, roomIds);
  const roomName = (id: string) => rooms.get(id)?.name ?? 'A room';
  for (const roomId of roomIds) {
    const using = all.filter((v) => v.sitting.roomIds.includes(roomId));
    for (let i = 0; i < using.length; i += 1) {
      for (let j = i + 1; j < using.length; j += 1) {
        const [x, y] = [using[i]!, using[j]!];
        if (x.sitting.date !== y.sitting.date || (!mine.has(x.sitting._id) && !mine.has(y.sitting._id))) continue;
        // Papers of one exam that start together share a room on purpose (mixed seating): only seats can run out.
        if (x.examId === y.examId && x.sitting.startMin === y.sitting.startMin) continue;
        if (!overlaps({ start: x.sitting.startMin!, end: roomEnd(x) }, { start: y.sitting.startMin!, end: roomEnd(y) })) continue;
        const [a, b] = mine.has(x.sitting._id) ? [x, y] : [y, x];
        hard('ROOM_DOUBLE_BOOKED', `${roomName(roomId)} is used by ${a.label} (${clockOf(a.sitting.startMin!)}–${clockOf(roomEnd(a))}) and ${otherLabel(b)} (${clockOf(b.sitting.startMin!)}–${clockOf(roomEnd(b))}) on ${shortDate(a.sitting.date!)}${a.maxExtra || b.maxExtra ? ', counting extra time' : ''}.`, [a.sitting._id, b.sitting._id].filter((id) => mine.has(id)));
      }
    }
  }
  const timeZone = await schoolTimeZone(ctx);
  const checked = new Map<string, string | null>();
  for (const v of dated) {
    for (const roomId of v.sitting.roomIds) {
      const fact = rooms.get(roomId)!;
      if (fact.missing) {
        hard('ROOM_NOT_AVAILABLE', `A room of ${v.label} was not found. Choose another room.`, [v.sitting._id]);
        continue;
      }
      if (fact.locationId !== exam.locationId) {
        hard('ROOM_NOT_AVAILABLE', `${fact.name} is at another campus. Choose a room at this campus for ${v.label}.`, [v.sitting._id]);
        continue;
      }
      const key = `${roomId}|${v.sitting.date}|${v.sitting.startMin}|${roomEnd(v)}`;
      if (!checked.has(key)) {
        const answer = await spaceService.checkAvailability(ctx, roomId, instantAt(v.sitting.date!, v.sitting.startMin!, timeZone), instantAt(v.sitting.date!, roomEnd(v), timeZone));
        checked.set(key, answer.available ? null : answer.reasons.map((r) => r.message).join(' '));
      }
      const why = checked.get(key);
      if (why) hard('ROOM_NOT_AVAILABLE', `${fact.name} cannot be used for ${v.label} at ${at(v)}: ${why}`, [v.sitting._id]);
    }
    if (needsRooms) {
      const seats = v.sitting.roomIds.reduce((n, id) => n + (rooms.get(id)?.capacity ?? 0), 0);
      if (v.sitting.roomIds.length && v.sitters.length > seats) hard('ROOM_OVER_CAPACITY', `${v.label} has ${v.sitters.length} students but only ${seats} seats in ${v.sitting.roomIds.map(roomName).join(', ')}. Add a room.`, [v.sitting._id]);
    }
  }
  if (needsRooms) {
    const slots = new Map<string, SittingView[]>();
    for (const v of dated.filter((x) => x.sitting.roomIds.length)) (slots.get(slotKeyOf(v.sitting.date!, v.sitting.startMin!)) ?? slots.set(slotKeyOf(v.sitting.date!, v.sitting.startMin!), []).get(slotKeyOf(v.sitting.date!, v.sitting.startMin!))!).push(v);
    for (const group of slots.values()) {
      if (group.length < 2) continue;
      const union = [...new Set(group.flatMap((v) => v.sitting.roomIds))];
      const students = new Set(group.flatMap((v) => v.sitters.map((s) => s.studentId))).size;
      const seats = union.reduce((n, id) => n + (rooms.get(id)?.capacity ?? 0), 0);
      if (students > seats) hard('ROOM_OVER_CAPACITY', `Not enough seats at ${at(group[0]!)}: ${students} students, ${seats} seats in ${union.map(roomName).join(', ')}.`, group.map((v) => v.sitting._id));
    }
    for (const roomId of new Set(dated.flatMap((v) => v.sitting.roomIds))) {
      const fact = rooms.get(roomId);
      if (fact && !fact.missing && fact.capacity === null) warn('ROOM_NO_SEAT_COUNT', `${fact.name} has no seat count. Add its exam capacity under Campus so seats can be filled.`, dated.filter((v) => v.sitting.roomIds.includes(roomId)).map((v) => v.sitting._id));
    }
  }

  // Invigilators in two places at once (this exam's duties use the papers' current times).
  const duties = dates.length ? await ExamDuty.find({ tenantId: ctx.tenantId, locationId: exam.locationId, date: { $in: dates } }).lean<ExamDutyDoc[]>() : [];
  const window = (d: ExamDutyDoc) => {
    if (d.examId !== exam._id) return { start: d.startMin, end: d.endMin };
    const here = dated.filter((v) => slotKeyOf(v.sitting.date!, v.sitting.startMin!) === d.slotKey && v.sitting.roomIds.includes(d.physicalSpaceId));
    return here.length ? { start: d.startMin, end: Math.max(...here.map(roomEnd)) } : { start: d.startMin, end: d.endMin };
  };
  const people = await employeeNames(ctx, duties.map((d) => d.employeeId));
  const byPerson = new Map<string, ExamDutyDoc[]>();
  for (const d of duties) (byPerson.get(d.employeeId) ?? byPerson.set(d.employeeId, []).get(d.employeeId)!).push(d);
  for (const list of byPerson.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const [x, y] = [list[i]!, list[j]!];
        if (x.date !== y.date || (x.examId !== exam._id && y.examId !== exam._id)) continue;
        if (x.examId === y.examId && x.slotKey === y.slotKey && x.physicalSpaceId === y.physicalSpaceId) continue;
        if (!overlaps(window(x), window(y))) continue;
        const roomsNamed = [...new Set([x.physicalSpaceId, y.physicalSpaceId])].map((id) => rooms.get(id)?.name ?? 'another room');
        hard('INVIGILATOR_TWO_PLACES', `${people.get(x.employeeId) ?? 'A teacher'} is on duty in ${roomsNamed.join(' and ')} at the same time on ${shortDate(x.date)}.`, dated.filter((v) => [x, y].some((d) => d.examId === exam._id && slotKeyOf(v.sitting.date!, v.sitting.startMin!) === d.slotKey)).map((v) => v.sitting._id));
      }
    }
  }

  // Warnings: a heavy day for a class, a day that is not a school day.
  const perClassDay = new Map<string, SittingView[]>();
  for (const v of dated) (perClassDay.get(`${v.sitting.classOfferingId}|${v.sitting.date}`) ?? perClassDay.set(`${v.sitting.classOfferingId}|${v.sitting.date}`, []).get(`${v.sitting.classOfferingId}|${v.sitting.date}`)!).push(v);
  for (const group of perClassDay.values()) if (group.length > 2) warn('MORE_THAN_TWO_A_DAY', `${group[0]!.className} has ${group.length} papers on ${shortDate(group[0]!.sitting.date!)}. Two a day is a lot for students.`, group.map((v) => v.sitting._id));
  const schoolDays = (await timetableService.getSchoolDays(ctx, exam.locationId, exam.academicSessionId)) ?? DEFAULT_SCHOOL_DAYS;
  for (const date of dates) {
    if (schoolDays.includes(weekdayOf(date))) continue;
    const day = new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
    warn('NOT_A_SCHOOL_DAY', `${shortDate(date)} is a ${day}, which is not a school day here.`, dated.filter((v) => v.sitting.date === date).map((v) => v.sitting._id));
  }
  return { views, rooms, clashes };
}
