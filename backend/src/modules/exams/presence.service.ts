import type { CreateExamIncidentData, ExamIncidentDTO, ExamPresenceStatus, ExamRegisterDTO, ExamSittingRegistersDTO, SaveExamRegisterData, SubmitExamRegisterData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { employeeService } from '../staff/employee-contract';
import { roomFacts, slotKeyOf } from './clash';
import { clockOf, emitExamEvent, recordExamAudit, shortDate, todayAtSchool, userNames } from './context';
import { callerOf, rowsHashOf } from './marks.context';
import { ExamDuty, ExamIncident, ExamPresence, ExamSeat, ExamSitting, type ExamDoc, type ExamIncidentDoc, type ExamPresenceDoc, type ExamSeatDoc, type ExamSittingDoc } from './models';
import { examPlan, loadExam, partOf, sittersOf, studentNames, type Sitter } from './plan';

/**
 * The Exam-Day Register: who was in the room for one paper. One register per paper and room (students without a room or seat form their
 * own group). The invigilator on duty in that room marks Present, Absent, Late or Left early and submits; until then the paper is
 * "pending" for those students, never absent. It only suggests AB on the marks sheet (the teacher confirms) and never touches Module 9
 * attendance. Incident notes are private and change nothing by themselves.
 */

const NONE = 'NONE';
const MARKABLE = ['PLANNED', 'OPEN', 'RESULTS'];

interface Group {
  roomKey: string;
  roomId: string | null;
  roomName: string;
  sitters: (Sitter & { seatNumber: number | null })[];
}

interface Loaded {
  exam: ExamDoc;
  sitting: ExamSittingDoc;
  paper: string;
  endMin: number;
  groups: Group[];
}

async function loadPaper(ctx: ServiceContext, sittingId: string): Promise<Loaded> {
  const sitting = await ExamSitting.findOne({ _id: sittingId, tenantId: ctx.tenantId }).lean<ExamSittingDoc>();
  if (!sitting) throw AppError.notFound('Paper not found.');
  const exam = await loadExam(ctx, sitting.examId).catch(() => {
    throw AppError.notFound('Paper not found.');
  });
  if (!sitting.date || sitting.startMin === null) throw AppError.notFound('This paper has no date yet.');
  const plan = await examPlan(ctx, exam);
  const sitters = (await sittersOf(ctx, exam, plan)).get(`${sitting.classOfferingId}|${sitting.subjectId}`) ?? [];
  const seats = await ExamSeat.find({ tenantId: ctx.tenantId, examId: exam._id, slotKey: slotKeyOf(sitting.date, sitting.startMin), sittingId: sitting._id }).lean<ExamSeatDoc[]>();
  const seatOf = new Map(seats.map((s) => [s.studentId, s]));
  const rooms = await roomFacts(ctx, sitting.roomIds);
  const groups: Group[] = sitting.roomIds.map((id) => ({ roomKey: id, roomId: id, roomName: rooms.get(id)?.name ?? 'Room', sitters: [] }));
  const none: Group = { roomKey: NONE, roomId: null, roomName: sitting.roomIds.length ? 'No seat yet' : 'Whole class', sitters: [] };
  for (const s of sitters) {
    const seat = seatOf.get(s.studentId);
    const group = seat ? groups.find((g) => g.roomId === seat.physicalSpaceId) : undefined;
    (group ?? none).sitters.push({ ...s, seatNumber: seat?.seatNumber ?? null });
  }
  if (none.sitters.length || groups.length === 0) groups.push(none);
  for (const g of groups) g.sitters.sort((a, b) => (a.seatNumber ?? 9999) - (b.seatNumber ?? 9999) || a.sectionSequence - b.sectionSequence || (a.rollNumber ?? '~').localeCompare(b.rollNumber ?? '~', 'en', { numeric: true }));
  const part = partOf(plan, sitting.classOfferingId, sitting.subjectId, sitting.partKey);
  const paper = `${plan.classNames.get(sitting.classOfferingId) ?? 'Class'} · ${plan.subjectNames.get(sitting.subjectId) ?? 'Subject'}${part ? ` · ${part.name}` : ''}`;
  return { exam, sitting, paper, endMin: sitting.startMin + sitting.durationMin + Math.max(0, ...sitters.map((s) => s.extraMin)), groups };
}

/**
 * Who may mark which group: the exam office everything; an invigilator the rooms of their duty in this slot (and the students with no
 * seat); a subject teacher of the paper the students with no room. Anyone else does not see the paper at all (404).
 */
async function markableGroups(ctx: ServiceContext, l: Loaded): Promise<Group[]> {
  if (can(ctx, 'exam:plan')) return l.groups;
  const caller = await callerOf(ctx);
  if (!caller.employeeId) return [];
  const duties = await ExamDuty.find({ tenantId: ctx.tenantId, examId: l.exam._id, slotKey: slotKeyOf(l.sitting.date!, l.sitting.startMin!), employeeId: caller.employeeId }).select('physicalSpaceId').lean<{ physicalSpaceId: string }[]>();
  const rooms = new Set(duties.map((d) => d.physicalSpaceId));
  let teachesIt = false;
  if (!rooms.size) {
    const sections = [...new Set(l.groups.flatMap((g) => g.sitters.map((s) => s.sectionOfferingId)))];
    for (const section of sections) {
      const teachers = await employeeService.listFacultyForSection(ctx, section, { onDate: l.sitting.date! });
      if (teachers.some((t) => t.employeeId === caller.employeeId && t.assignmentType === 'SUBJECT_FACULTY' && t.subjectOfferingId === l.sitting.subjectOfferingId)) teachesIt = true;
    }
  }
  return l.groups.filter((g) => (g.roomId ? rooms.has(g.roomId) : rooms.size > 0 || teachesIt));
}

async function visible(ctx: ServiceContext, sittingId: string) {
  const l = await loadPaper(ctx, sittingId);
  const groups = await markableGroups(ctx, l);
  if (groups.length === 0) throw AppError.notFound('Paper not found.');
  return { l, groups };
}

function registerDTO(l: Loaded, g: Group, doc: ExamPresenceDoc | null, names: Map<string, string>, incidents: ExamIncidentDoc[], sensitive: boolean, studentName: Map<string, string>): ExamRegisterDTO {
  const status = new Map((doc?.entries ?? []).map((e) => [e.studentId, e.status]));
  const rows = g.sitters.map((s) => ({ studentId: s.studentId, fullName: s.fullName, rollNumber: s.rollNumber, sectionLabel: s.sectionLabel, seatNumber: s.seatNumber, status: status.get(s.studentId) ?? null, extraTimeMinutes: s.extraMin }));
  const counted = (st: ExamPresenceStatus) => rows.filter((r) => (r.status ?? 'PRESENT') === st).length;
  const mine = incidents.filter((i) => (i.physicalSpaceId ?? NONE) === g.roomKey);
  return {
    examId: l.exam._id,
    sittingId: l.sitting._id,
    roomId: g.roomId,
    roomName: g.roomName,
    state: doc?.status === 'SUBMITTED' ? 'SUBMITTED' : 'PENDING',
    version: doc?.version ?? 0,
    bookletCount: doc?.bookletCount ?? null,
    rosterHash: rowsHashOf(g.sitters.map((s) => s.studentId)),
    rows,
    counts: { students: rows.length, present: counted('PRESENT'), absent: counted('ABSENT'), late: counted('LATE'), leftEarly: counted('LEFT_EARLY') },
    submittedAt: doc?.submittedAt?.toISOString() ?? null,
    submittedBy: doc?.submittedBy ? (names.get(doc.submittedBy) ?? null) : null,
    incidents: sensitive ? mine.map((i) => ({ incidentId: i._id, studentId: i.studentId, fullName: i.studentId ? (studentName.get(i.studentId) ?? null) : null, kind: i.kind, note: i.note, createdAt: i.createdAt.toISOString(), createdBy: names.get(i.createdBy ?? '') ?? 'Someone' }) satisfies ExamIncidentDTO) : null,
    incidentCount: mine.length,
  };
}

async function whyNotMark(ctx: ServiceContext, l: Loaded): Promise<string | null> {
  if (!MARKABLE.includes(l.exam.status)) return l.exam.status === 'CANCELLED' ? 'This exam was cancelled.' : l.exam.status === 'DRAFT' ? 'The date sheet is not published yet.' : 'This exam is finished.';
  const today = await todayAtSchool(ctx);
  if (l.sitting.date! > today) return `This paper is on ${shortDate(l.sitting.date!)}. Take exam-day attendance on the day.`;
  return null;
}

export async function getRegisters(ctx: ServiceContext, sittingId: string): Promise<ExamSittingRegistersDTO> {
  const { l, groups } = await visible(ctx, sittingId);
  const [docs, incidents] = await Promise.all([
    ExamPresence.find({ tenantId: ctx.tenantId, sittingId }).lean<ExamPresenceDoc[]>(),
    ExamIncident.find({ tenantId: ctx.tenantId, sittingId }).sort({ createdAt: 1 }).lean<ExamIncidentDoc[]>(),
  ]);
  const [names, students] = await Promise.all([userNames(ctx, [...docs.map((d) => d.submittedBy ?? ''), ...incidents.map((i) => i.createdBy ?? '')]), studentNames(ctx, incidents.map((i) => i.studentId ?? '').filter(Boolean))]);
  const sensitive = can(ctx, 'exam:sensitive:view');
  const why = await whyNotMark(ctx, l);
  return {
    examId: l.exam._id,
    examName: l.exam.name,
    sittingId,
    paper: l.paper,
    date: l.sitting.date!,
    startTime: clockOf(l.sitting.startMin!),
    endTime: clockOf(l.endMin),
    canMark: why === null,
    whyNot: why,
    registers: groups.map((g) => registerDTO(l, g, docs.find((d) => d.roomKey === g.roomKey) ?? null, names, incidents, sensitive, students)),
  };
}

async function forChange(ctx: ServiceContext, sittingId: string, roomId: string | null) {
  const { l, groups } = await visible(ctx, sittingId);
  const group = groups.find((g) => g.roomId === roomId);
  if (!group) throw AppError.notFound('This room has no register for this paper, or it is not yours.');
  const why = await whyNotMark(ctx, l);
  if (why) throw new AppError(l.sitting.date! > (await todayAtSchool(ctx)) ? 'EXAM_PAPER_NOT_YET' : 'EXAM_NOT_EDITABLE', why);
  return { l, group };
}

function cleanEntries(group: Group, entries: { studentId: string; status: ExamPresenceStatus }[]) {
  const on = new Set(group.sitters.map((s) => s.studentId));
  const stray = entries.filter((e) => !on.has(e.studentId));
  if (stray.length) throw AppError.validation({ entries: 'A student on this register is not in this room for this paper. Load the register again.' });
  return [...new Map(entries.map((e) => [e.studentId, e])).values()];
}

/** Saves the marks so far (not official until submitted). */
export async function saveRegister(ctx: ServiceContext, sittingId: string, data: SaveExamRegisterData): Promise<ExamSittingRegistersDTO> {
  const { l, group } = await forChange(ctx, sittingId, data.roomId);
  const entries = cleanEntries(group, data.entries);
  await withTransaction(async (db) => {
    const doc = await ExamPresence.findOne({ tenantId: ctx.tenantId, sittingId, roomKey: group.roomKey }).session(db).lean<ExamPresenceDoc>();
    if (doc?.status === 'SUBMITTED') throw new AppError('EXAM_REGISTER_SUBMITTED');
    if ((doc?.version ?? 0) !== data.version) throw new AppError('STALE_VERSION', 'Someone else saved this register just now. We loaded the latest copy.');
    if (doc) await ExamPresence.updateOne({ _id: doc._id, tenantId: ctx.tenantId, version: doc.version }, { $set: { entries, bookletCount: data.bookletCount ?? doc.bookletCount, updatedBy: ctx.userId }, $inc: { version: 1 } }, { session: db });
    else await ExamPresence.create([{ tenantId: ctx.tenantId, schoolId: l.exam.schoolId, examId: l.exam._id, locationId: l.exam.locationId, sittingId, roomKey: group.roomKey, physicalSpaceId: group.roomId, date: l.sitting.date!, entries, bookletCount: data.bookletCount ?? null, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
  });
  return getRegisters(ctx, sittingId);
}

/**
 * Makes the register official, with an `Idempotency-Key`. Students not marked are Present. A retry with the same key gets the same answer;
 * a register someone already submitted is refused. A roster that changed since it was loaded is refused too.
 */
export async function submitRegister(ctx: ServiceContext, sittingId: string, data: SubmitExamRegisterData, idempotencyKey: string | undefined): Promise<ExamSittingRegistersDTO> {
  if (!idempotencyKey?.trim()) throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  const key = idempotencyKey.trim().slice(0, 120);
  const done = await ExamPresence.findOne({ tenantId: ctx.tenantId, sittingId, roomKey: data.roomId ?? NONE }).lean<ExamPresenceDoc>();
  if (done?.status === 'SUBMITTED') {
    const registers = await getRegisters(ctx, sittingId);
    if (done.submitKey === key && registers.registers.some((r) => r.roomId === data.roomId)) return registers;
    throw new AppError('EXAM_REGISTER_SUBMITTED');
  }
  const { l, group } = await forChange(ctx, sittingId, data.roomId);
  const hash = rowsHashOf(group.sitters.map((s) => s.studentId));
  if (data.rosterHash !== hash) throw new AppError('EXAM_LIST_CHANGED', 'The students in this room changed. We loaded the latest list: check it, then submit.', { rosterHash: hash });
  const given = new Map(cleanEntries(group, data.entries).map((e) => [e.studentId, e.status]));
  const entries = group.sitters.map((s) => ({ studentId: s.studentId, status: given.get(s.studentId) ?? ('PRESENT' as const) }));
  const now = new Date();
  await withTransaction(async (db) => {
    const doc = await ExamPresence.findOne({ tenantId: ctx.tenantId, sittingId, roomKey: group.roomKey }).session(db).lean<ExamPresenceDoc>();
    if (doc?.status === 'SUBMITTED') throw new AppError('EXAM_REGISTER_SUBMITTED');
    if ((doc?.version ?? 0) !== data.version) throw new AppError('STALE_VERSION', 'Someone else saved this register just now. We loaded the latest copy.');
    const $set = { status: 'SUBMITTED' as const, entries, bookletCount: data.bookletCount ?? doc?.bookletCount ?? null, rosterHash: hash, submittedAt: now, submittedBy: ctx.userId, submitKey: key, updatedBy: ctx.userId };
    if (doc) await ExamPresence.updateOne({ _id: doc._id, tenantId: ctx.tenantId, version: doc.version }, { $set, $inc: { version: 1 } }, { session: db });
    else await ExamPresence.create([{ tenantId: ctx.tenantId, schoolId: l.exam.schoolId, examId: l.exam._id, locationId: l.exam.locationId, sittingId, roomKey: group.roomKey, physicalSpaceId: group.roomId, date: l.sitting.date!, ...$set, createdBy: ctx.userId }], { session: db });
    const absent = entries.filter((e) => e.status === 'ABSENT').length;
    await recordExamAudit(ctx, db, { entityType: 'exam_register', entityId: sittingId, action: 'exam_register.submitted', locationId: l.exam.locationId, metadata: { examId: l.exam._id, roomId: group.roomId, students: entries.length, absent, bookletCount: $set.bookletCount } });
    await emitExamEvent(db, ctx.tenantId, 'exam.register.submitted', { examId: l.exam._id, sittingId, roomId: group.roomId });
  });
  return getRegisters(ctx, sittingId);
}

/** A short private note (late arrival, illness, copying suspected …). It changes nothing by itself. */
export async function addIncident(ctx: ServiceContext, sittingId: string, data: CreateExamIncidentData): Promise<{ incidentId: string }> {
  const roomId = data.roomId ?? null;
  const { l, group } = await forChange(ctx, sittingId, roomId);
  if (data.studentId && !group.sitters.some((s) => s.studentId === data.studentId)) throw AppError.validation({ studentId: 'This student is not in this room for this paper.' });
  const id = await withTransaction(async (db) => {
    const [doc] = await ExamIncident.create([{ tenantId: ctx.tenantId, schoolId: l.exam.schoolId, examId: l.exam._id, locationId: l.exam.locationId, sittingId, physicalSpaceId: roomId, studentId: data.studentId ?? null, kind: data.kind, note: data.note, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    // The note is private: the audit says one was written, not what it says.
    await recordExamAudit(ctx, db, { entityType: 'exam_incident', entityId: doc!._id, action: 'exam_incident.created', locationId: l.exam.locationId, metadata: { examId: l.exam._id, sittingId, kind: data.kind, studentId: data.studentId ?? null } });
    return doc!._id;
  });
  return { incidentId: id };
}
