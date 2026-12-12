import type { ClientSession } from 'mongoose';
import {
  type RegisterCountsDTO,
  type RegisterDTO,
  type RegisterMarkDTO,
  type ResolveRegisterData,
  type RosterChangeDTO,
  type SaveRegisterDraftData,
  type SubmitRegisterData,
  type SubmitResultDTO,
} from '@shared';
import { addDays, daysBetween } from '../../core/dates';
import { AppError } from '../../core/errors';
import { duplicateKeyFields } from '../../db/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { checkSchoolDay, clockOf, emitAttendanceEvent, loadSession, locksOn, recordAttendanceAudit, requirePolicyOn, requireSchool, attendanceScope, type AttendanceScope, type SchoolClock } from './context';
import { AttendanceMark, AttendancePolicy, AttendanceRegister, MarkHistory, type AttendancePolicyDoc, type AttendanceRegisterDoc, type MarkInput, type RegisterCounts } from './models';
import { personRef, studentNames } from './names';
import { rosterDTO, rosterFor, rosterHashOf, type RosterEntry } from './roster';
import { decideAlerts } from './alerts';
import { rebuildDays } from './summary';
import { authorityFor, dailyTarget, periodTarget, type Authority, type RegisterTarget } from './target';

/**
 * One register per class per day (or lesson per day): `DRAFT → SUBMITTED → LOCKED`.
 *
 *   resolve  finds or makes the register and returns the roster, the saved exceptions, `rosterHash` and `revision`
 *   draft    saves the exceptions only (everyone else is Present on screen); never official, never counted
 *   submit   writes every mark, the roster snapshot, the history, the day summaries and the audit row in ONE transaction
 *
 * A submitted register never changes in place: after it, only a correction (`correction.service`) changes a mark.
 */

const emptyCounts = (): RegisterCounts => ({ PRESENT: 0, ABSENT: 0, LATE: 0, HALF_DAY: 0, EXCUSED: 0, total: 0 });

function countsOf(roster: { studentId: string }[], marks: MarkInput[]): RegisterCounts {
  const statusOf = new Map(marks.map((m) => [m.studentId, m.status]));
  const counts = emptyCounts();
  for (const r of roster) counts[statusOf.get(r.studentId) ?? 'PRESENT'] += 1;
  counts.total = roster.length;
  return counts;
}

const cleanMarks = (marks: SubmitRegisterData['marks']): MarkInput[] =>
  marks
    .map((m) => ({ studentId: m.studentId, status: m.status, reason: m.status === 'PRESENT' ? null : (m.reason ?? null), note: m.note?.trim() ? m.note.trim() : null }))
    // "Present" with nothing to say is the default, not an exception.
    .filter((m) => m.status !== 'PRESENT' || m.note);

const sameMarks = (a: MarkInput[], b: MarkInput[]) => JSON.stringify([...a].sort((x, y) => x.studentId.localeCompare(y.studentId))) === JSON.stringify([...b].sort((x, y) => x.studentId.localeCompare(y.studentId)));

// ───────────────────────────────────────────────────────────── loading

export async function loadRegister(ctx: ServiceContext, id: string, db?: ClientSession): Promise<AttendanceRegisterDoc> {
  const doc = await AttendanceRegister.findOne({ _id: id, tenantId: ctx.tenantId }).session(db ?? null).lean<AttendanceRegisterDoc>();
  if (!doc) throw AppError.notFound('Register not found.');
  return doc;
}

export async function loadPolicy(ctx: ServiceContext, policyId: string): Promise<AttendancePolicyDoc> {
  const doc = await AttendancePolicy.findOne({ _id: policyId, tenantId: ctx.tenantId }).lean<AttendancePolicyDoc>();
  if (!doc) throw new AppError('NO_ATTENDANCE_RULES');
  return doc;
}

/** The register's target as it stands now. A period register follows the lesson; a cancelled lesson is still readable here. */
export async function targetOf(ctx: ServiceContext, reg: AttendanceRegisterDoc, options: { allowCancelled?: boolean } = {}): Promise<RegisterTarget> {
  if (reg.kind === 'DAILY') return dailyTarget(ctx, reg.sectionOfferingIds[0]!, reg.date);
  try {
    return await periodTarget(ctx, reg.timetableEntryId!, reg.date);
  } catch (err) {
    if (!(options.allowCancelled && err instanceof AppError && (err.code === 'OCCURRENCE_CANCELLED' || err.code === 'NOT_FOUND'))) throw err;
    // A submitted lesson that was cancelled afterwards: show what was stored.
    return {
      kind: 'PERIOD', date: reg.date, registerKey: reg.registerKey, locationId: reg.locationId, academicSessionId: reg.academicSessionId, classOfferingId: reg.classOfferingId, sectionOfferingIds: reg.sectionOfferingIds,
      timetableEntryId: reg.timetableEntryId, teachingGroupId: reg.teachingGroupId, subjectOfferingId: reg.subjectOfferingId, subjectName: null, periodId: reg.periodId, periodName: null, start: null, end: null,
      startMin: reg.startMin, endMin: reg.endMin, classLabel: 'Lesson', scheduledTeacherIds: reg.scheduledTeacherIds, currentTeacherIds: [], isSubstituted: false,
    };
  }
}

/** A submitted register locks `lockAfterDays` after its date. Done lazily on every read and write (and by the job). */
export async function lockIfDue(ctx: ServiceContext, reg: AttendanceRegisterDoc, policy: AttendancePolicyDoc, today: string): Promise<AttendanceRegisterDoc> {
  if (reg.status !== 'SUBMITTED' || today < locksOn(reg.date, policy.lockAfterDays)) return reg;
  await AttendanceRegister.updateOne({ _id: reg._id, tenantId: ctx.tenantId, status: 'SUBMITTED' }, { $set: { status: 'LOCKED', lockedAt: new Date() } });
  return { ...reg, status: 'LOCKED', lockedAt: new Date() };
}

/** Locks every submitted register whose lock day has come. For a scheduled job; returns how many were locked. */
export async function lockDueRegisters(ctx: ServiceContext): Promise<number> {
  const { today } = await clockOf(ctx);
  const policies = await AttendancePolicy.find({ tenantId: ctx.tenantId, status: 'PUBLISHED' }).select('lockAfterDays').lean<{ _id: string; lockAfterDays: number }[]>();
  let locked = 0;
  for (const p of policies) {
    const res = await AttendanceRegister.updateMany({ tenantId: ctx.tenantId, policyId: p._id, status: 'SUBMITTED', date: { $lt: addDays(today, -p.lockAfterDays) } }, { $set: { status: 'LOCKED', lockedAt: new Date() } });
    locked += res.modifiedCount;
  }
  return locked;
}

// ───────────────────────────────────────────────────────────── date rules

/**
 * May the caller still mark this date? Never a day that has not come. A teacher may go back `backDays` days; after that it is
 * `CUT_OFF_PASSED`. An admin or clerk may go further back, with a reason.
 */
function assertWithinCutOff(authority: Authority, policy: AttendancePolicyDoc, date: string, today: string, reason?: string | null, requireReason = false) {
  if (date > today) throw new AppError('DATE_IN_FUTURE');
  const late = daysBetween(date, today);
  if (late <= policy.backDays) return;
  if (authority.how !== 'ANY') throw new AppError('CUT_OFF_PASSED', `Teachers can mark up to ${policy.backDays} day${policy.backDays === 1 ? '' : 's'} back. Ask your admin to mark ${date} or to make a correction.`);
  if (requireReason && !reason?.trim()) throw AppError.validation({ reason: `This day is more than ${policy.backDays} day${policy.backDays === 1 ? '' : 's'} ago. Say why it is being marked late.` });
}

function assertMode(policy: AttendancePolicyDoc, target: RegisterTarget) {
  if (target.kind === 'DAILY' && policy.mode === 'PERIOD') throw new AppError('WRONG_ATTENDANCE_MODE', 'This campus takes attendance in every lesson, not once a day.');
  if (target.kind === 'PERIOD' && policy.mode === 'DAILY') throw new AppError('WRONG_ATTENDANCE_MODE', 'This campus takes attendance once a day, not in every lesson.');
}

async function assertSchoolDay(ctx: ServiceContext, policy: AttendancePolicyDoc, target: RegisterTarget) {
  const session = await loadSession(ctx, target.academicSessionId);
  const check = await checkSchoolDay(ctx, policy, session, target.date);
  if (!check.ok) throw new AppError('NOT_A_SCHOOL_DAY', check.reason ?? undefined);
  return session;
}

// ───────────────────────────────────────────────────────────── DTO

async function toDTO(ctx: ServiceContext, reg: AttendanceRegisterDoc, target: RegisterTarget, policy: AttendancePolicyDoc, live: RosterEntry[] | null, authority: Authority | null, today: string): Promise<RegisterDTO> {
  const session = await loadSession(ctx, reg.academicSessionId);
  const draft = reg.status === 'DRAFT';
  const rows = draft ? (live ?? []) : reg.rosterSnapshot;
  const roster = await rosterDTO(ctx, rows, reg.date, session.startDate);
  const sensitive = can(ctx, 'attendance:sensitive_reason:view') || (authority !== null && authority.how !== 'ANY' && draft);
  let exceptions: RegisterMarkDTO[];
  if (draft) exceptions = reg.exceptions.map((m) => ({ studentId: m.studentId, status: m.status, reason: m.reason, note: m.note }));
  else {
    const marks = await AttendanceMark.find({ tenantId: ctx.tenantId, registerId: reg._id, $or: [{ status: { $ne: 'PRESENT' } }, { note: { $ne: null } }] }).lean();
    exceptions = marks.map((m) => ({ studentId: m.studentId, status: m.status, reason: sensitive || m.reason !== 'MEDICAL' ? m.reason : null, note: sensitive ? m.note : null }));
  }
  const ids = new Set(roster.map((r) => r.studentId));
  const counts: RegisterCountsDTO = reg.counts && !draft ? { ...reg.counts } : countsOf(rows, reg.exceptions.filter((m) => ids.has(m.studentId)));
  const locked = reg.status === 'LOCKED';
  let readOnlyReason: string | null = null;
  if (locked) readOnlyReason = 'This register is locked. Use a correction to change a mark.';
  else if (!draft) readOnlyReason = 'Attendance is submitted. Use a correction to change a mark.';
  else if (!authority) readOnlyReason = "You can't take attendance for this class.";
  else if (reg.date > today) readOnlyReason = "This day hasn't come yet.";
  else if (authority.how !== 'ANY' && daysBetween(reg.date, today) > policy.backDays) readOnlyReason = `It is too late to mark this day. Teachers can mark up to ${policy.backDays} day${policy.backDays === 1 ? '' : 's'} back.`;
  const scheduled = await Promise.all(reg.scheduledTeacherIds.map((id) => personRef(ctx, null, id)));
  return {
    registerId: reg._id,
    kind: reg.kind,
    date: reg.date,
    locationId: reg.locationId,
    academicSessionId: reg.academicSessionId,
    classOfferingId: reg.classOfferingId,
    classLabel: target.classLabel,
    sectionOfferingIds: reg.sectionOfferingIds,
    timetableEntryId: reg.timetableEntryId,
    teachingGroupId: reg.teachingGroupId,
    subjectOfferingId: reg.subjectOfferingId,
    subjectName: target.subjectName,
    periodName: target.periodName,
    start: target.start,
    end: target.end,
    policyId: reg.policyId,
    mode: reg.mode,
    status: reg.status,
    revision: reg.revision,
    rosterHash: draft ? rosterHashOf(rows.map((r) => r.studentId)) : (reg.rosterHash ?? ''),
    roster,
    exceptions,
    counts,
    draftSavedAt: reg.draftSavedAt?.toISOString() ?? null,
    submittedAt: reg.submittedAt?.toISOString() ?? null,
    submittedBy: reg.submittedBy ? await personRef(ctx, reg.submittedBy, reg.submittedByEmployeeId) : null,
    markedFor: reg.markedForEmployeeId ? await personRef(ctx, null, reg.markedForEmployeeId) : null,
    onBehalfReason: reg.onBehalfReason,
    scheduledTeachers: scheduled.filter((p): p is NonNullable<typeof p> => p !== null),
    lockedAt: reg.lockedAt?.toISOString() ?? null,
    locksOn: locksOn(reg.date, policy.lockAfterDays),
    canEdit: readOnlyReason === null,
    readOnlyReason,
  };
}

/** Remembers the roster shown, by hash, so a stale submit can name who was added or removed. */
async function rememberRoster(ctx: ServiceContext, reg: AttendanceRegisterDoc, live: RosterEntry[]) {
  if (reg.status !== 'DRAFT') return;
  const hash = rosterHashOf(live.map((r) => r.studentId));
  if (reg.shownRosters?.some((r) => r.hash === hash)) return;
  await AttendanceRegister.updateOne({ _id: reg._id, tenantId: ctx.tenantId, status: 'DRAFT' }, { $push: { shownRosters: { $each: [{ hash, studentIds: live.map((r) => r.studentId) }], $slice: -5 } } });
}

async function rosterChange(ctx: ServiceContext, reg: AttendanceRegisterDoc, sentHash: string, live: RosterEntry[]): Promise<RosterChangeDTO> {
  const shown = reg.shownRosters?.find((r) => r.hash === sentHash)?.studentIds ?? [];
  const now = new Set(live.map((r) => r.studentId));
  const before = new Set(shown);
  const added = [...now].filter((id) => !before.has(id) && shown.length > 0);
  const removed = shown.filter((id) => !now.has(id));
  const names = await studentNames(ctx, [...added, ...removed]);
  return { added: added.map((studentId) => ({ studentId, fullName: names.get(studentId) ?? 'Student' })), removed: removed.map((studentId) => ({ studentId, fullName: names.get(studentId) ?? 'Student' })), rosterHash: rosterHashOf([...now]) };
}

// ───────────────────────────────────────────────────────────── resolve and read

/** Finds or makes the one register for a section + date (or lesson + date) and returns it with its live roster. */
export async function resolveRegister(ctx: ServiceContext, data: ResolveRegisterData): Promise<RegisterDTO> {
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  const target = data.kind === 'DAILY' ? await dailyTarget(ctx, data.sectionOfferingId!, data.date) : await periodTarget(ctx, data.timetableEntryId!, data.date);
  const authority = await authorityFor(ctx, scope, target);
  let reg = await AttendanceRegister.findOne({ tenantId: ctx.tenantId, registerKey: target.registerKey }).lean<AttendanceRegisterDoc>();
  if (!reg) {
    const policy = await requirePolicyOn(ctx, target.locationId, target.academicSessionId, target.date);
    assertMode(policy, target);
    assertWithinCutOff(authority, policy, target.date, clock.today);
    await assertSchoolDay(ctx, policy, target);
    const school = await requireSchool(ctx);
    try {
      const [doc] = await AttendanceRegister.create([
        {
          tenantId: ctx.tenantId, schoolId: school._id, locationId: target.locationId, academicSessionId: target.academicSessionId, registerKey: target.registerKey, kind: target.kind, date: target.date,
          classOfferingId: target.classOfferingId, sectionOfferingIds: target.sectionOfferingIds, timetableEntryId: target.timetableEntryId, teachingGroupId: target.teachingGroupId, subjectOfferingId: target.subjectOfferingId,
          periodId: target.periodId, startMin: target.startMin, endMin: target.endMin, scheduledTeacherIds: target.scheduledTeacherIds, policyId: policy._id, mode: policy.mode, status: 'DRAFT', revision: 1, createdBy: ctx.userId, updatedBy: ctx.userId,
        },
      ]);
      reg = doc!.toObject() as AttendanceRegisterDoc;
    } catch (err) {
      // Two people opened it at once: both get the same register.
      if (!duplicateKeyFields(err)) throw err;
      reg = (await AttendanceRegister.findOne({ tenantId: ctx.tenantId, registerKey: target.registerKey }).lean<AttendanceRegisterDoc>())!;
    }
  }
  return readWith(ctx, reg, target, authority, clock);
}

async function readWith(ctx: ServiceContext, reg: AttendanceRegisterDoc, target: RegisterTarget, authority: Authority | null, clock: SchoolClock): Promise<RegisterDTO> {
  const policy = await loadPolicy(ctx, reg.policyId);
  const current = await lockIfDue(ctx, reg, policy, clock.today);
  const live = current.status === 'DRAFT' ? await rosterFor(ctx, target) : null;
  if (live) await rememberRoster(ctx, current, live);
  return toDTO(ctx, current, target, policy, live, authority, clock.today);
}

export async function getRegister(ctx: ServiceContext, id: string): Promise<RegisterDTO> {
  const reg = await loadRegister(ctx, id);
  const clock = await clockOf(ctx);
  const target = await targetOf(ctx, reg, { allowCancelled: reg.status !== 'DRAFT' });
  const authority = await authorityFor(ctx, await attendanceScope(ctx, clock.today), target);
  return readWith(ctx, reg, target, authority, clock);
}

// ───────────────────────────────────────────────────────────── draft

function assertDraft(reg: AttendanceRegisterDoc) {
  if (reg.status === 'LOCKED') throw new AppError('REGISTER_LOCKED');
  if (reg.status !== 'DRAFT') throw new AppError('ALREADY_SUBMITTED', 'Attendance for this class is already submitted. Use a correction to change a mark.', { registerId: reg._id });
}

/** Saves the exceptions only. Sending the same exceptions again is harmless; a stale revision with different ones is refused. */
export async function saveDraft(ctx: ServiceContext, id: string, data: SaveRegisterDraftData): Promise<RegisterDTO> {
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  let reg = await loadRegister(ctx, id);
  const target = await targetOf(ctx, reg);
  const authority = await authorityFor(ctx, scope, target);
  const policy = await loadPolicy(ctx, reg.policyId);
  reg = await lockIfDue(ctx, reg, policy, clock.today);
  assertDraft(reg);
  assertWithinCutOff(authority, policy, reg.date, clock.today);
  const exceptions = cleanMarks(data.exceptions);
  const live = await rosterFor(ctx, target);
  const onRoster = new Set(live.map((r) => r.studentId));
  if (exceptions.some((m) => !onRoster.has(m.studentId))) throw new AppError('ROSTER_CHANGED', undefined, await rosterChange(ctx, reg, '', live) as never);

  if (data.expectedRevision !== reg.revision) {
    if (sameMarks(exceptions, reg.exceptions)) return readWith(ctx, reg, target, authority, clock);
    throw new AppError('REVISION_CONFLICT', undefined, { register: await toDTO(ctx, reg, target, policy, live, authority, clock.today) });
  }
  const res = await AttendanceRegister.updateOne({ _id: reg._id, tenantId: ctx.tenantId, status: 'DRAFT', revision: reg.revision }, { $set: { exceptions, draftSavedAt: new Date(), draftSavedBy: ctx.userId, updatedBy: ctx.userId }, $inc: { revision: 1 } });
  if (res.modifiedCount !== 1) {
    const fresh = await loadRegister(ctx, id);
    assertDraft(fresh);
    throw new AppError('REVISION_CONFLICT', undefined, { register: await toDTO(ctx, fresh, target, policy, live, authority, clock.today) });
  }
  return readWith(ctx, await loadRegister(ctx, id), target, authority, clock);
}

// ───────────────────────────────────────────────────────────── submit

/** Thrown inside the transaction when the register was already submitted (by a retry, or by someone else first). */
class SubmittedAlready extends Error {
  constructor(readonly register: AttendanceRegisterDoc) {
    super('already submitted');
  }
}

async function submitted(ctx: ServiceContext, reg: AttendanceRegisterDoc, key: string, target: RegisterTarget, authority: Authority, clock: SchoolClock): Promise<SubmitResultDTO> {
  const policy = await loadPolicy(ctx, reg.policyId);
  const dto = await toDTO(ctx, reg, target, policy, null, authority, clock.today);
  if (reg.submitKey === key) return { register: dto, counts: dto.counts, submittedAt: dto.submittedAt!, submittedBy: dto.submittedBy!, replayed: true };
  const by = dto.submittedBy?.fullName ?? 'someone';
  const at = reg.submittedAt ? new Intl.DateTimeFormat('en-GB', { timeZone: clock.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(reg.submittedAt) : '';
  throw new AppError('ALREADY_SUBMITTED', `Attendance for ${dto.classLabel} was already submitted by ${by}${at ? ` at ${at}` : ''}.`, { register: dto });
}

/**
 * Makes the register official. Checks who is marking, the school day, that the lesson is held, the cut-off, the roster and the statuses;
 * then writes every mark (Present included), the roster snapshot, the history, the day summaries, the audit row and the event in one
 * transaction. A retry with the same `Idempotency-Key` gets the same answer; anyone else gets `ALREADY_SUBMITTED` with the winner's register.
 */
export async function submitRegister(ctx: ServiceContext, id: string, data: SubmitRegisterData, idempotencyKey: string | undefined): Promise<SubmitResultDTO> {
  if (!idempotencyKey?.trim()) throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  const key = idempotencyKey.trim().slice(0, 120);
  const clock = await clockOf(ctx);
  const scope: AttendanceScope = await attendanceScope(ctx, clock.today);
  let reg = await loadRegister(ctx, id);
  const target = await targetOf(ctx, reg, { allowCancelled: reg.status !== 'DRAFT' });
  const authority = await authorityFor(ctx, scope, target);
  const policy = await loadPolicy(ctx, reg.policyId);
  reg = await lockIfDue(ctx, reg, policy, clock.today);
  if (reg.status !== 'DRAFT') return submitted(ctx, reg, key, target, authority, clock);

  assertWithinCutOff(authority, policy, reg.date, clock.today, data.reason, true);
  await assertSchoolDay(ctx, policy, target);
  if (data.expectedRevision !== reg.revision) throw new AppError('REVISION_CONFLICT', undefined, { register: await toDTO(ctx, reg, target, policy, await rosterFor(ctx, target), authority, clock.today) });
  const live = await rosterFor(ctx, target);
  const hash = rosterHashOf(live.map((r) => r.studentId));
  const marks = cleanMarks(data.marks);
  const onRoster = new Set(live.map((r) => r.studentId));
  if (data.rosterHash !== hash || marks.some((m) => !onRoster.has(m.studentId))) throw new AppError('ROSTER_CHANGED', undefined, (await rosterChange(ctx, reg, data.rosterHash, live)) as never);
  if (live.length === 0) throw AppError.validation({ marks: 'There are no students in this class on this day.' }, 'There are no students in this class on this day.');

  const counts = countsOf(live, marks);
  const markOf = new Map(marks.map((m) => [m.studentId, m]));
  const own = authority.ownerEmployeeIds;
  const markedFor = authority.employeeId && own.includes(authority.employeeId) ? null : (own[0] ?? null);
  const onBehalfReason = data.reason?.trim() || null;
  const school = await requireSchool(ctx);
  const now = new Date();

  try {
    await withTransaction(async (db) => {
      const fresh = await loadRegister(ctx, id, db);
      if (fresh.status !== 'DRAFT') throw new SubmittedAlready(fresh);
      if (fresh.revision !== data.expectedRevision) throw new AppError('REVISION_CONFLICT');
      const res = await AttendanceRegister.updateOne(
        { _id: id, tenantId: ctx.tenantId, status: 'DRAFT', revision: data.expectedRevision },
        {
          $set: {
            status: 'SUBMITTED', exceptions: [], shownRosters: [], rosterHash: hash, rosterSnapshot: live.map((r) => ({ studentId: r.studentId, sectionOfferingId: r.sectionOfferingId, rollNumber: r.rollNumber })), counts,
            submittedAt: now, submittedBy: ctx.userId, submittedByEmployeeId: authority.employeeId, markedForEmployeeId: markedFor, onBehalfReason, submitKey: key, updatedBy: ctx.userId,
          },
          $inc: { revision: 1 },
        },
        { session: db },
      );
      if (res.modifiedCount !== 1) throw new AppError('REVISION_CONFLICT');
      const markDocs = await AttendanceMark.insertMany(
        live.map((r) => {
          const m = markOf.get(r.studentId);
          return {
            tenantId: ctx.tenantId, schoolId: school._id, registerId: id, kind: reg.kind, date: reg.date, locationId: reg.locationId, academicSessionId: reg.academicSessionId, studentId: r.studentId, sectionOfferingId: r.sectionOfferingId,
            subjectOfferingId: reg.subjectOfferingId, status: m?.status ?? 'PRESENT', reason: m?.reason ?? null, note: m?.note ?? null, revision: 1, markedBy: ctx.userId, markedAt: now, createdBy: ctx.userId, updatedBy: ctx.userId,
          };
        }),
        { session: db },
      );
      await MarkHistory.insertMany(
        markDocs.map((m) => ({ tenantId: ctx.tenantId, schoolId: school._id, markId: m._id, registerId: id, studentId: m.studentId, date: reg.date, revision: 1, status: m.status, reason: m.reason, note: m.note, source: 'SUBMIT', correctionId: null, changedBy: ctx.userId, changedAt: now })),
        { session: db },
      );
      await rebuildDays(ctx, school._id, live.map((r) => r.studentId), reg.date, db);
      await decideAlerts(ctx, db, { schoolId: school._id, registerId: id, kind: reg.kind, date: reg.date, locationId: reg.locationId, policy, marks: marks.map((m) => ({ studentId: m.studentId, status: m.status })), clock });
      await recordAttendanceAudit(ctx, db, {
        entityType: 'attendance_register',
        entityId: id,
        action: 'attendance_register.submitted',
        locationId: reg.locationId,
        changes: [{ field: 'status', from: 'DRAFT', to: 'SUBMITTED' }],
        metadata: {
          kind: reg.kind, date: reg.date, counts, submittedByEmployeeId: authority.employeeId, authority: authority.how, markedForEmployeeId: markedFor, onBehalfReason,
          scheduledTeacherIds: reg.scheduledTeacherIds, currentTeacherIds: target.currentTeacherIds,
        },
      });
      await emitAttendanceEvent(db, ctx.tenantId, 'attendance.register.submitted', {
        registerId: id, kind: reg.kind, date: reg.date, locationId: reg.locationId, sectionOfferingIds: reg.sectionOfferingIds,
        absentStudentIds: marks.filter((m) => m.status === 'ABSENT').map((m) => m.studentId), lateStudentIds: marks.filter((m) => m.status === 'LATE').map((m) => m.studentId),
      });
    });
  } catch (err) {
    if (err instanceof SubmittedAlready) return submitted(ctx, err.register, key, target, authority, clock);
    if (err instanceof AppError && err.code === 'REVISION_CONFLICT') {
      const fresh = await loadRegister(ctx, id);
      if (fresh.status !== 'DRAFT') return submitted(ctx, fresh, key, target, authority, clock);
    }
    throw err;
  }
  const done = await loadRegister(ctx, id);
  const dto = await toDTO(ctx, done, target, policy, null, authority, clock.today);
  return { register: dto, counts: dto.counts, submittedAt: dto.submittedAt!, submittedBy: dto.submittedBy!, replayed: false };
}
