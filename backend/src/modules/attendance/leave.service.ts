import type { ApproveLeaveData, AttendanceStatus, CreateLeaveData, LeaveDayDTO, LeaveDaysDTO, LeaveRequestDTO, ListLeaveQuery } from '@shared';
import { addDays, daysBetween } from '../../core/dates';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { studentService } from '../students/context.service';
import { assertParentCanAccess, assertParentRole } from '../students/parent-access';
import { officialKind } from './alerts';
import { assertCampus, attendanceScope, clockOf, emitAttendanceEvent, inScope, recordAttendanceAudit, requireSchool } from './context';
import { applyCorrection, insertCorrection } from './correction.service';
import { campusCalendar, datesFrom, type CampusCalendar } from './expected';
import { AttendanceMark, AttendanceRegister, Correction, LeaveRequest, type AttendanceMarkDoc, type AttendanceRegisterDoc, type LeaveRequestDoc } from './models';
import { studentNames, userNames } from './names';

/**
 * Leave requests. A parent asks for days off for their child; the server lists the school days the request covers (No-School Days and
 * closed weekdays are left out). A reviewer approves all of it, some days, or none. Approving NEVER edits a mark:
 *   - a day still to come shows the child as "On approved leave" in the register (the teacher's screen proposes Excused);
 *   - a day already marked Absent gets a one-click Suggested Correction for the admin (Apply, or Keep the Mark).
 * Overlapping requests are refused. Parents reach only their own children (another child is a 404).
 */

const BACK_DAYS = 7;
const AHEAD_DAYS = 90;
const MAX_SPAN = 31;

/** Where the student sits on a date (campus, session, class), or null. */
async function placeOf(ctx: ServiceContext, studentId: string, date: string) {
  const c = await studentService.getStudentContext(ctx, { studentId, date }).catch(() => null);
  if (!c?.enrollmentId || !c.locationId || !c.academicSessionId) return null;
  return { locationId: c.locationId, academicSessionId: c.academicSessionId, classLabel: c.classSection?.label ?? null };
}

function schoolDaysIn(cal: CampusCalendar, fromDate: string, toDate: string): LeaveDaysDTO {
  const schoolDays: string[] = [];
  const skipped: LeaveDaysDTO['skipped'] = [];
  for (const date of datesFrom(fromDate, toDate)) {
    const day = cal.day(date);
    if (day.ok) schoolDays.push(date);
    else skipped.push({ date, reason: day.reason ?? 'No school.' });
  }
  return { fromDate, toDate, schoolDays, skipped };
}

// ───────────────────────────────────────────────────────────── DTOs

async function toDTOs(ctx: ServiceContext, docs: LeaveRequestDoc[], viewer: 'PARENT' | 'STAFF'): Promise<LeaveRequestDTO[]> {
  if (docs.length === 0) return [];
  const [names, users] = await Promise.all([studentNames(ctx, docs.map((d) => d.studentId)), userNames(ctx, docs.flatMap((d) => [d.requestedByUserId, d.reviewedBy ?? '']))]);
  const marks = await AttendanceMark.find({ tenantId: ctx.tenantId, $or: docs.map((d) => ({ studentId: d.studentId, date: { $in: d.requestedDates } })) }).lean<AttendanceMarkDoc[]>();
  const pending = new Set((await Correction.find({ tenantId: ctx.tenantId, markId: { $in: marks.map((m) => m._id) }, status: 'PENDING' }).select('markId').lean<{ markId: string }[]>()).map((c) => c.markId));
  const calendars = new Map<string, CampusCalendar>();
  const calOf = async (d: LeaveRequestDoc) => {
    const key = `${d.locationId}|${d.academicSessionId}`;
    if (!calendars.has(key)) calendars.set(key, await campusCalendar(ctx, d.locationId, d.academicSessionId));
    return calendars.get(key)!;
  };
  const sensitive = viewer === 'PARENT' || can(ctx, 'attendance:sensitive_reason:view');
  const out: LeaveRequestDTO[] = [];
  for (const d of docs) {
    const cal = await calOf(d);
    const days: LeaveDayDTO[] = d.requestedDates.map((date) => {
      const kind = officialKind(cal.policyOn(date)?.mode ?? 'DAILY');
      const official = marks.filter((m) => m.studentId === d.studentId && m.date === date && m.kind === kind);
      const approved = d.status === 'PENDING' ? null : d.approvedDates.includes(date);
      const absent = official.filter((m) => m.status === 'ABSENT' && !pending.has(m._id));
      const suggest = viewer === 'STAFF' && approved === true && absent.length > 0 && !d.dismissedDates.includes(date);
      return {
        date,
        approved,
        mark: official[0]?.status ?? null,
        suggestion: suggest ? { toStatus: d.dayPart === 'FULL' ? 'EXCUSED' : 'HALF_DAY', registerIds: absent.map((m) => m.registerId) } : null,
      };
    });
    const place = viewer === 'STAFF' ? await placeOf(ctx, d.studentId, d.fromDate) : null;
    out.push({
      leaveRequestId: d._id, studentId: d.studentId, studentName: names.get(d.studentId) ?? 'Student', classLabel: place?.classLabel ?? null, locationId: d.locationId, academicSessionId: d.academicSessionId,
      fromDate: d.fromDate, toDate: d.toDate, dayPart: d.dayPart, category: d.category, note: sensitive ? d.note : null, status: d.status, days, requestedDates: d.requestedDates, approvedDates: d.approvedDates,
      requestedBy: users.get(d.requestedByUserId) ?? 'Parent', requestedAt: d.createdAt.toISOString(), reviewedBy: d.reviewedBy ? (users.get(d.reviewedBy) ?? 'Someone') : null, reviewedAt: d.reviewedAt?.toISOString() ?? null,
      reviewMessage: d.reviewMessage, canWithdraw: viewer === 'PARENT' && d.status === 'PENDING',
    });
  }
  return out;
}

// ───────────────────────────────────────────────────────────── parents

/** The school days a request would cover, before it is sent. */
export async function leaveDaysForParent(ctx: ServiceContext, studentId: string, fromDate: string, toDate: string): Promise<LeaveDaysDTO> {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  if (daysBetween(fromDate, toDate) >= MAX_SPAN) throw AppError.validation({ toDate: `Ask for at most ${MAX_SPAN} days at a time.` });
  const place = (await placeOf(ctx, studentId, fromDate)) ?? (await placeOf(ctx, studentId, toDate));
  if (!place) throw AppError.validation({ fromDate: 'Your child is not in a class on these dates.' });
  return schoolDaysIn(await campusCalendar(ctx, place.locationId, place.academicSessionId), fromDate, toDate);
}

export async function createLeave(ctx: ServiceContext, studentId: string, data: CreateLeaveData): Promise<LeaveRequestDTO> {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  const { today } = await clockOf(ctx);
  if (data.fromDate < addDays(today, -BACK_DAYS)) throw AppError.validation({ fromDate: `Leave can be asked for up to ${BACK_DAYS} days back.` });
  if (data.toDate > addDays(today, AHEAD_DAYS)) throw AppError.validation({ toDate: `Leave can be asked for up to ${AHEAD_DAYS} days ahead.` });
  const preview = await leaveDaysForParent(ctx, studentId, data.fromDate, data.toDate);
  if (preview.schoolDays.length === 0) throw new AppError('NO_SCHOOL_DAYS_IN_RANGE', `There are no school days from ${data.fromDate} to ${data.toDate}.`);
  const place = ((await placeOf(ctx, studentId, data.fromDate)) ?? (await placeOf(ctx, studentId, data.toDate)))!;
  const clash = await LeaveRequest.find({
    tenantId: ctx.tenantId,
    studentId,
    $or: [{ status: 'PENDING', requestedDates: { $in: preview.schoolDays } }, { status: { $in: ['APPROVED', 'PARTLY_APPROVED'] }, approvedDates: { $in: preview.schoolDays } }],
  }).lean<LeaveRequestDoc[]>();
  if (clash.length > 0) {
    const dates = [...new Set(clash.flatMap((c) => (c.status === 'PENDING' ? c.requestedDates : c.approvedDates)).filter((d) => preview.schoolDays.includes(d)))].sort();
    throw new AppError('LEAVE_OVERLAP', `There is already a leave request for ${dates.join(', ')}.`, { dates });
  }
  const school = await requireSchool(ctx);
  const id = await withTransaction(async (db) => {
    const [doc] = await LeaveRequest.create(
      [
        {
          tenantId: ctx.tenantId, schoolId: school._id, locationId: place.locationId, academicSessionId: place.academicSessionId, studentId, fromDate: data.fromDate, toDate: data.toDate, dayPart: data.dayPart,
          category: data.category, note: data.note ?? null, status: 'PENDING', requestedDates: preview.schoolDays, approvedDates: [], requestedByUserId: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId,
        },
      ],
      { session: db },
    );
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_leave', entityId: doc!._id, action: 'attendance_leave.requested', locationId: place.locationId, metadata: { studentId, fromDate: data.fromDate, toDate: data.toDate, days: preview.schoolDays.length } });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.leave.requested', { leaveRequestId: doc!._id, studentId, locationId: place.locationId, dates: preview.schoolDays });
    return doc!._id;
  });
  return (await toDTOs(ctx, [(await LeaveRequest.findOne({ _id: id, tenantId: ctx.tenantId }).lean<LeaveRequestDoc>())!], 'PARENT'))[0]!;
}

export async function listLeaveForParent(ctx: ServiceContext, studentId: string): Promise<LeaveRequestDTO[]> {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  return toDTOs(ctx, await LeaveRequest.find({ tenantId: ctx.tenantId, studentId }).sort({ fromDate: -1 }).limit(100).lean<LeaveRequestDoc[]>(), 'PARENT');
}

export async function withdrawLeave(ctx: ServiceContext, studentId: string, id: string): Promise<LeaveRequestDTO> {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  const doc = await LeaveRequest.findOne({ _id: id, tenantId: ctx.tenantId, studentId }).lean<LeaveRequestDoc>();
  if (!doc) throw AppError.notFound('Leave request not found.');
  if (doc.status !== 'PENDING') throw new AppError('REQUEST_DECIDED');
  await withTransaction(async (db) => {
    const res = await LeaveRequest.updateOne({ _id: id, tenantId: ctx.tenantId, status: 'PENDING' }, { $set: { status: 'WITHDRAWN', updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_leave', entityId: id, action: 'attendance_leave.withdrawn', locationId: doc.locationId, changes: [{ field: 'status', from: 'PENDING', to: 'WITHDRAWN' }] });
  });
  return (await toDTOs(ctx, [(await LeaveRequest.findOne({ _id: id, tenantId: ctx.tenantId }).lean<LeaveRequestDoc>())!], 'PARENT'))[0]!;
}

// ───────────────────────────────────────────────────────────── the school's side

async function loadForReview(ctx: ServiceContext, id: string): Promise<LeaveRequestDoc> {
  const doc = await LeaveRequest.findOne({ _id: id, tenantId: ctx.tenantId }).lean<LeaveRequestDoc>();
  if (!doc) throw AppError.notFound('Leave request not found.');
  await assertCampus(ctx, await attendanceScope(ctx, (await clockOf(ctx)).today), doc.locationId, 'attendance_leave', id, 'Leave request not found.');
  return doc;
}

const reload = async (ctx: ServiceContext, id: string) => (await toDTOs(ctx, [(await LeaveRequest.findOne({ _id: id, tenantId: ctx.tenantId }).lean<LeaveRequestDoc>())!], 'STAFF'))[0]!;

export async function listLeave(ctx: ServiceContext, query: ListLeaveQuery): Promise<LeaveRequestDTO[]> {
  const scope = await attendanceScope(ctx, (await clockOf(ctx)).today);
  const where: Record<string, unknown> = { tenantId: ctx.tenantId };
  if (query.locationId) where.locationId = query.locationId;
  else if (!scope.all) where.locationId = { $in: scope.locationIds };
  if (query.status) where.status = query.status;
  if (query.from) where.toDate = { $gte: query.from };
  if (query.to) where.fromDate = { $lte: query.to };
  const docs = await LeaveRequest.find(where).sort({ status: 1, fromDate: 1 }).limit(200).lean<LeaveRequestDoc[]>();
  return toDTOs(ctx, docs.filter((d) => inScope(scope, d.locationId)), 'STAFF');
}

export const getLeave = async (ctx: ServiceContext, id: string) => (await toDTOs(ctx, [await loadForReview(ctx, id)], 'STAFF'))[0]!;

/** Approve every day (no `dates`) or only the days ticked. */
export async function approveLeave(ctx: ServiceContext, id: string, data: ApproveLeaveData): Promise<LeaveRequestDTO> {
  const doc = await loadForReview(ctx, id);
  if (doc.status !== 'PENDING') throw new AppError('REQUEST_DECIDED');
  const dates = data.dates ? [...new Set(data.dates)].sort() : doc.requestedDates;
  const stray = dates.filter((d) => !doc.requestedDates.includes(d));
  if (stray.length > 0) throw AppError.validation({ dates: `${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} not part of this request.` });
  const status = dates.length === doc.requestedDates.length ? 'APPROVED' : 'PARTLY_APPROVED';
  await withTransaction(async (db) => {
    const res = await LeaveRequest.updateOne({ _id: id, tenantId: ctx.tenantId, status: 'PENDING' }, { $set: { status, approvedDates: dates, reviewedBy: ctx.userId, reviewedAt: new Date(), reviewMessage: data.message ?? null, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_leave', entityId: id, action: 'attendance_leave.approved', locationId: doc.locationId, changes: [{ field: 'status', from: 'PENDING', to: status }, { field: 'approvedDates', from: [], to: dates }] });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.leave.decided', { leaveRequestId: id, studentId: doc.studentId, status, approvedDates: dates });
  });
  return reload(ctx, id);
}

export async function rejectLeave(ctx: ServiceContext, id: string, message: string): Promise<LeaveRequestDTO> {
  const doc = await loadForReview(ctx, id);
  if (doc.status !== 'PENDING') throw new AppError('REQUEST_DECIDED');
  await withTransaction(async (db) => {
    const res = await LeaveRequest.updateOne({ _id: id, tenantId: ctx.tenantId, status: 'PENDING' }, { $set: { status: 'REJECTED', approvedDates: [], reviewedBy: ctx.userId, reviewedAt: new Date(), reviewMessage: message, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_leave', entityId: id, action: 'attendance_leave.rejected', locationId: doc.locationId, changes: [{ field: 'status', from: 'PENDING', to: 'REJECTED' }] });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.leave.decided', { leaveRequestId: id, studentId: doc.studentId, status: 'REJECTED', approvedDates: [] });
  });
  return reload(ctx, id);
}

/**
 * Suggested correction: an approved leave day already marked Absent becomes Excused (Half-day for half-day leave) in one click. It is a
 * correction like any other (history kept, day rebuilt, parent told once), asked by the parent through the leave and approved by the caller.
 */
export async function applyLeaveSuggestion(ctx: ServiceContext, id: string, date: string): Promise<LeaveRequestDTO> {
  if (!can(ctx, 'attendance:correction:approve')) throw new AppError('FORBIDDEN', undefined, { required: ['attendance:correction:approve'] });
  const dto = await getLeave(ctx, id);
  const day = dto.days.find((d) => d.date === date);
  if (!day?.suggestion) throw AppError.validation({ date: 'There is nothing to change on this day.' });
  const doc = (await LeaveRequest.findOne({ _id: id, tenantId: ctx.tenantId }).lean<LeaveRequestDoc>())!;
  const clock = await clockOf(ctx);
  const school = await requireSchool(ctx);
  const registers = await AttendanceRegister.find({ tenantId: ctx.tenantId, _id: { $in: day.suggestion.registerIds } }).lean<AttendanceRegisterDoc[]>();
  const toStatus: AttendanceStatus = day.suggestion.toStatus;
  await withTransaction(async (db) => {
    for (const reg of registers) {
      const mark = await AttendanceMark.findOne({ tenantId: ctx.tenantId, registerId: reg._id, studentId: doc.studentId }).session(db).lean<AttendanceMarkDoc>();
      if (!mark || mark.status !== 'ABSENT') continue;
      const correction = await insertCorrection(ctx, db, { schoolId: school._id, reg, mark, toStatus, toReason: doc.category, note: `Approved leave (${doc.fromDate}${doc.toDate !== doc.fromDate ? ` to ${doc.toDate}` : ''}).`, source: 'LEAVE', requestedBy: doc.requestedByUserId, leaveRequestId: doc._id });
      await applyCorrection(ctx, db, correction, clock, { note: 'Approved leave applied.', selfApproved: false });
    }
  });
  return reload(ctx, id);
}

/** Keep the mark: the suggestion for that day goes away. */
export async function dismissLeaveSuggestion(ctx: ServiceContext, id: string, date: string): Promise<LeaveRequestDTO> {
  const doc = await loadForReview(ctx, id);
  if (!doc.approvedDates.includes(date)) throw AppError.validation({ date: 'This day is not approved leave.' });
  await withTransaction(async (db) => {
    await LeaveRequest.updateOne({ _id: id, tenantId: ctx.tenantId }, { $addToSet: { dismissedDates: date }, $set: { updatedBy: ctx.userId } }, { session: db });
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_leave', entityId: id, action: 'attendance_leave.suggestion_dismissed', locationId: doc.locationId, metadata: { date } });
  });
  return reload(ctx, id);
}

/** Approved leave days already marked Absent, waiting for Apply or Keep the Mark (for Needs Attention). */
export async function leaveSuggestions(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<LeaveRequestDTO[]> {
  const docs = await LeaveRequest.find({ tenantId: ctx.tenantId, locationId, academicSessionId, status: { $in: ['APPROVED', 'PARTLY_APPROVED'] } }).sort({ fromDate: -1 }).limit(200).lean<LeaveRequestDoc[]>();
  if (docs.length === 0) return [];
  const withAbsence = await AttendanceMark.distinct('studentId', { tenantId: ctx.tenantId, status: 'ABSENT', $or: docs.map((d) => ({ studentId: d.studentId, date: { $in: d.approvedDates } })) });
  const candidates = docs.filter((d) => withAbsence.includes(d.studentId));
  return (await toDTOs(ctx, candidates, 'STAFF')).filter((d) => d.days.some((x) => x.suggestion));
}
