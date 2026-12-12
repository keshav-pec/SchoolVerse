import {
  DEFAULT_SCHOOL_DAYS,
  type AddNoSchoolDaysData,
  type AddNoSchoolDaysResultDTO,
  type AttendancePolicyDTO,
  type AttendanceReadinessDTO,
  type AttendanceReadinessItemDTO,
  type AttendanceRulesDTO,
  type AttendanceSettings,
  type NoSchoolDayDTO,
  type PublishAttendancePolicyData,
  type SaveAttendanceDraftData,
} from '@shared';
import { addDays } from '../../core/dates';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { ClassOffering, SectionOffering } from '../academic/offering.model';
import { AcademicAssignment } from '../staff/assignment.models';
import { StudentEnrollment } from '../students/student.models';
import { daysBetween } from '../timetable/engine/effective';
import { timetableService } from '../timetable/schedule/effective.service';
import { assertCampus, assertSessionHasCampus, attendanceScope, clockOf, emitAttendanceEvent, loadSession, recordAttendanceAudit, requireSchool } from './context';
import { AttendancePolicy, AttendanceRegister, NoSchoolDay, type AttendancePolicyDoc, type NoSchoolDayDoc } from './models';

/** Attendance Rules (one versioned set per campus + session) and No-School Days. */

const SETTINGS_KEYS = ['mode', 'schoolDays', 'submitBy', 'backDays', 'lockAfterDays', 'weights', 'shortagePercent', 'approachingMargin', 'minDaysForShortage', 'classShortage', 'sameDaySelfCorrection', 'parentAlerts'] as const satisfies readonly (keyof AttendanceSettings)[];

export function policyDTO(doc: AttendancePolicyDoc): AttendancePolicyDTO {
  return {
    policyId: doc._id,
    locationId: doc.locationId,
    academicSessionId: doc.academicSessionId,
    status: doc.status,
    versionNumber: doc.versionNumber,
    effectiveFrom: doc.effectiveFrom,
    effectiveTo: doc.effectiveTo,
    revision: doc.revision,
    mode: doc.mode,
    schoolDays: doc.schoolDays,
    submitBy: doc.submitBy,
    backDays: doc.backDays,
    lockAfterDays: doc.lockAfterDays,
    weights: { PRESENT: doc.weights.PRESENT ?? null, ABSENT: doc.weights.ABSENT ?? null, LATE: doc.weights.LATE ?? null, HALF_DAY: doc.weights.HALF_DAY ?? null, EXCUSED: doc.weights.EXCUSED ?? null },
    shortagePercent: doc.shortagePercent,
    approachingMargin: doc.approachingMargin,
    minDaysForShortage: doc.minDaysForShortage,
    classShortage: doc.classShortage.map((c) => ({ classOfferingId: c.classOfferingId, percent: c.percent })),
    sameDaySelfCorrection: doc.sameDaySelfCorrection,
    parentAlerts: { enabled: doc.parentAlerts.enabled, sendAfter: doc.parentAlerts.sendAfter, includeLate: doc.parentAlerts.includeLate },
    publishedAt: doc.publishedAt?.toISOString() ?? null,
    publishedBy: doc.publishedBy,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/** The campus must be one the caller works at, and part of the session. */
async function campusAndSession(ctx: ServiceContext, locationId: string, academicSessionId: string) {
  const clock = await clockOf(ctx);
  await assertCampus(ctx, await attendanceScope(ctx, clock.today), locationId, 'attendance_policy', locationId, 'Campus not found.');
  const session = await loadSession(ctx, academicSessionId);
  assertSessionHasCampus(session, locationId);
  return { session, clock };
}

export async function getRules(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<AttendanceRulesDTO> {
  const { session, clock } = await campusAndSession(ctx, locationId, academicSessionId);
  const docs = await AttendancePolicy.find({ tenantId: ctx.tenantId, locationId, academicSessionId }).lean<AttendancePolicyDoc[]>();
  const versions = docs.filter((d) => d.status === 'PUBLISHED').sort((a, b) => b.versionNumber - a.versionNumber);
  const current = versions.find((v) => (v.effectiveFrom ?? '') <= clock.today && (!v.effectiveTo || v.effectiveTo >= clock.today)) ?? versions.find((v) => (v.effectiveFrom ?? '') > clock.today) ?? versions[0] ?? null;
  const draft = docs.find((d) => d.status === 'DRAFT') ?? null;
  return {
    locationId,
    academicSessionId,
    current: current ? policyDTO(current) : null,
    draft: draft ? policyDTO(draft) : null,
    versions: versions.map(policyDTO),
    defaultSchoolDays: (await timetableService.getSchoolDays(ctx, locationId, academicSessionId)) ?? DEFAULT_SCHOOL_DAYS,
    sessionStart: session.startDate,
    sessionEnd: session.endDate,
  };
}

/** Saves the editable draft. A new draft starts from what was sent; a stale screen is refused with the latest revision. */
export async function saveDraft(ctx: ServiceContext, data: SaveAttendanceDraftData): Promise<AttendancePolicyDTO> {
  const { session } = await campusAndSession(ctx, data.locationId, data.academicSessionId);
  if (session.status === 'CLOSED' || session.status === 'ARCHIVED') throw new AppError('SESSION_READ_ONLY');
  if (data.classShortage.length > 0) {
    const found = await ClassOffering.countDocuments({ tenantId: ctx.tenantId, sessionId: data.academicSessionId, locationId: data.locationId, _id: { $in: data.classShortage.map((c) => c.classOfferingId) } });
    if (found !== data.classShortage.length) throw AppError.validation({ classShortage: 'One of these classes is not taught at this campus in this session.' });
  }
  const school = await requireSchool(ctx);
  const settings = Object.fromEntries(SETTINGS_KEYS.map((k) => [k, data[k]])) as unknown as AttendanceSettings;
  const id = await withTransaction(async (db) => {
    const draft = await AttendancePolicy.findOne({ tenantId: ctx.tenantId, locationId: data.locationId, academicSessionId: data.academicSessionId, status: 'DRAFT' }).session(db).lean<AttendancePolicyDoc>();
    if (draft) {
      if (data.revision !== draft.revision) throw new AppError('REVISION_CONFLICT', undefined, { revision: draft.revision });
      await AttendancePolicy.updateOne({ _id: draft._id, tenantId: ctx.tenantId, revision: draft.revision }, { $set: { ...settings, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
      await recordAttendanceAudit(ctx, db, { entityType: 'attendance_policy', entityId: draft._id, action: 'attendance_policy.draft_saved', locationId: data.locationId, changes: SETTINGS_KEYS.filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(settings[k])).map((k) => ({ field: k, from: draft[k] as never, to: settings[k] as never })) });
      return draft._id;
    }
    if (data.revision !== undefined) throw new AppError('REVISION_CONFLICT', 'These rules were published on another screen. We loaded the latest copy.', { revision: null });
    const [doc] = await AttendancePolicy.create([{ tenantId: ctx.tenantId, schoolId: school._id, locationId: data.locationId, academicSessionId: data.academicSessionId, status: 'DRAFT', versionNumber: 0, ...settings, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_policy', entityId: doc!._id, action: 'attendance_policy.draft_created', locationId: data.locationId });
    return doc!._id;
  });
  return policyDTO((await AttendancePolicy.findOne({ _id: id, tenantId: ctx.tenantId }).lean<AttendancePolicyDoc>())!);
}

/**
 * Publishes the draft from a start date. The first version may start on any day of the session; a later one starts today or later and
 * after the version before it, which then ends the day before. Registers keep the version they were taken with.
 */
export async function publishPolicy(ctx: ServiceContext, policyId: string, data: PublishAttendancePolicyData): Promise<AttendancePolicyDTO> {
  const draft = await AttendancePolicy.findOne({ _id: policyId, tenantId: ctx.tenantId }).lean<AttendancePolicyDoc>();
  if (!draft) throw AppError.notFound('Attendance rules not found.');
  const { session, clock } = await campusAndSession(ctx, draft.locationId, draft.academicSessionId);
  if (draft.status !== 'DRAFT') throw new AppError('POLICY_NOT_EDITABLE');
  if (draft.revision !== data.revision) throw new AppError('REVISION_CONFLICT', undefined, { revision: draft.revision });
  if (session.status === 'CLOSED' || session.status === 'ARCHIVED') throw new AppError('SESSION_READ_ONLY');
  if (data.effectiveFrom < session.startDate || data.effectiveFrom > session.endDate) throw AppError.validation({ effectiveFrom: `Choose a start date inside the session (${session.startDate} to ${session.endDate}).` });
  const latest = await AttendancePolicy.findOne({ tenantId: ctx.tenantId, locationId: draft.locationId, academicSessionId: draft.academicSessionId, status: 'PUBLISHED' }).sort({ versionNumber: -1 }).lean<AttendancePolicyDoc>();
  if (latest) {
    if (data.effectiveFrom < clock.today) throw AppError.validation({ effectiveFrom: 'New rules start today or later. Days already taken keep the rules they used.' });
    if (data.effectiveFrom <= (latest.effectiveFrom ?? '')) throw AppError.validation({ effectiveFrom: `Choose a day after ${latest.effectiveFrom}, when the current rules started.` });
  }
  await withTransaction(async (db) => {
    if (latest) await AttendancePolicy.updateOne({ _id: latest._id, tenantId: ctx.tenantId }, { $set: { effectiveTo: addDays(data.effectiveFrom, -1), updatedBy: ctx.userId } }, { session: db });
    const res = await AttendancePolicy.updateOne(
      { _id: draft._id, tenantId: ctx.tenantId, status: 'DRAFT', revision: draft.revision },
      { $set: { status: 'PUBLISHED', versionNumber: (latest?.versionNumber ?? 0) + 1, effectiveFrom: data.effectiveFrom, effectiveTo: null, publishedAt: new Date(), publishedBy: ctx.userId, updatedBy: ctx.userId } },
      { session: db },
    );
    if (res.modifiedCount !== 1) throw new AppError('REVISION_CONFLICT');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_policy', entityId: draft._id, action: 'attendance_policy.published', locationId: draft.locationId, changes: [{ field: 'effectiveFrom', from: null, to: data.effectiveFrom }], metadata: { versionNumber: (latest?.versionNumber ?? 0) + 1, previousPolicyId: latest?._id ?? null } });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.policy.published', { policyId: draft._id, locationId: draft.locationId, academicSessionId: draft.academicSessionId, effectiveFrom: data.effectiveFrom });
  });
  return policyDTO((await AttendancePolicy.findOne({ _id: draft._id, tenantId: ctx.tenantId }).lean<AttendancePolicyDoc>())!);
}

// ───────────────────────────────────────────────────────────── readiness

/** What is still missing before teachers can take attendance, each with a link to fix it. */
export async function readiness(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<AttendanceReadinessDTO> {
  const { session, clock } = await campusAndSession(ctx, locationId, academicSessionId);
  const docs = await AttendancePolicy.find({ tenantId: ctx.tenantId, locationId, academicSessionId }).lean<AttendancePolicyDoc[]>();
  const published = docs.filter((d) => d.status === 'PUBLISHED').sort((a, b) => b.versionNumber - a.versionNumber);
  const mode = (docs.find((d) => d.status === 'DRAFT') ?? published[0])?.mode ?? 'DAILY';
  const items: AttendanceReadinessItemDTO[] = [];

  const sessionOk = session.status === 'PUBLISHED' || session.status === 'ACTIVE';
  items.push({
    key: 'SESSION',
    ok: sessionOk,
    severity: 'BLOCKER',
    title: 'Academic session',
    message: sessionOk ? `${session.name} is ready.` : session.status === 'DRAFT' ? `${session.name} is still a draft. Publish it first.` : `${session.name} is closed. Choose the current session.`,
    fix: sessionOk ? null : { label: 'Go To Academic Setup', href: '/academics' },
  });

  items.push({
    key: 'RULES',
    ok: published.length > 0,
    severity: 'BLOCKER',
    title: 'Attendance Rules',
    message: published.length > 0 ? `Rules published (version ${published[0]!.versionNumber}, from ${published[0]!.effectiveFrom}).` : 'Choose how you take attendance below, then press Publish Rules.',
    fix: null,
  });

  const needsTimetable = mode !== 'DAILY';
  const hasTimetable = needsTimetable ? await timetableService.hasPublished(ctx, locationId, academicSessionId) : true;
  items.push({
    key: 'TIMETABLE',
    ok: hasTimetable,
    severity: 'BLOCKER',
    title: 'Timetable',
    message: !needsTimetable ? 'Not needed when attendance is taken once a day.' : hasTimetable ? 'A published timetable gives each teacher their lessons.' : 'Attendance for every lesson needs a published timetable for this campus.',
    fix: hasTimetable ? null : { label: 'Go To Timetable', href: '/timetable/versions' },
  });

  const sections = await SectionOffering.find({ tenantId: ctx.tenantId, sessionId: academicSessionId, locationId, status: 'ACTIVE' }).select('_id').lean<{ _id: string }[]>();
  const withTeacher = new Set<string>(
    await AcademicAssignment.distinct('sectionId', {
      tenantId: ctx.tenantId,
      sectionId: { $in: sections.map((s) => s._id) },
      assignmentType: { $in: ['CLASS_TEACHER', 'CO_CLASS_TEACHER'] },
      cancelledAt: null,
      effectiveFrom: { $lte: clock.today },
      $or: [{ effectiveTo: null }, { effectiveTo: { $gte: clock.today } }],
    }),
  );
  const missing = sections.filter((s) => !withTeacher.has(s._id)).length;
  items.push({
    key: 'CLASS_TEACHERS',
    ok: missing === 0,
    severity: 'WARNING',
    title: 'Class teachers',
    message: missing === 0 ? 'Every section has a class teacher.' : `${missing} section${missing === 1 ? ' has' : 's have'} no class teacher. Any teacher of ${missing === 1 ? 'that section' : 'those sections'} may take the roll call.`,
    fix: missing === 0 ? null : { label: 'Go To People', href: '/people' },
  });

  const students = await StudentEnrollment.countDocuments({ tenantId: ctx.tenantId, academicSessionId, locationId, state: 'OPEN' });
  items.push({
    key: 'STUDENTS',
    ok: students > 0,
    severity: 'WARNING',
    title: 'Students',
    message: students > 0 ? `${students} student${students === 1 ? ' is' : 's are'} enrolled.` : 'No students are enrolled at this campus yet.',
    fix: students > 0 ? null : { label: 'Go To Students', href: '/students' },
  });

  return { locationId, academicSessionId, ready: items.every((i) => i.ok || i.severity === 'WARNING'), items };
}

// ───────────────────────────────────────────────────────────── No-School Days

const noSchoolDTO = (d: NoSchoolDayDoc): NoSchoolDayDTO => ({ noSchoolDayId: d._id, locationId: d.locationId, academicSessionId: d.academicSessionId, date: d.date, name: d.name, createdAt: d.createdAt.toISOString() });

export async function listNoSchoolDays(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<NoSchoolDayDTO[]> {
  await campusAndSession(ctx, locationId, academicSessionId);
  return (await NoSchoolDay.find({ tenantId: ctx.tenantId, locationId, academicSessionId }).sort({ date: 1 }).lean<NoSchoolDayDoc[]>()).map(noSchoolDTO);
}

/**
 * Adds one day or a run of days. A day that already has submitted attendance is refused with the count: those registers are left for the
 * admin to review, never rewritten.
 */
export async function addNoSchoolDays(ctx: ServiceContext, data: AddNoSchoolDaysData): Promise<AddNoSchoolDaysResultDTO> {
  const { session } = await campusAndSession(ctx, data.locationId, data.academicSessionId);
  const dates = daysBetween(data.from, data.to ?? data.from);
  if (dates.length > 31) throw AppError.validation({ to: 'Add at most 31 days at a time.' });
  if (dates[0]! < session.startDate || dates.at(-1)! > session.endDate) throw AppError.validation({ from: `Choose days inside the session (${session.startDate} to ${session.endDate}).` });
  const taken = await AttendanceRegister.aggregate<{ _id: string; count: number }>([
    { $match: { tenantId: ctx.tenantId, locationId: data.locationId, date: { $in: dates }, status: { $ne: 'DRAFT' } } },
    { $group: { _id: '$date', count: { $sum: 1 } } },
  ]);
  if (taken.length > 0) {
    const count = taken.reduce((n, t) => n + t.count, 0);
    throw new AppError('NO_SCHOOL_DAY_HAS_REGISTERS', `Attendance was already submitted for ${count} class${count === 1 ? '' : 'es'} on ${taken.map((t) => t._id).sort().join(', ')}. Correct those registers first, or choose other days.`, { count, dates: taken.map((t) => t._id).sort() });
  }
  const school = await requireSchool(ctx);
  const existing = new Set((await NoSchoolDay.find({ tenantId: ctx.tenantId, locationId: data.locationId, date: { $in: dates } }).select('date').lean<{ date: string }[]>()).map((d) => d.date));
  const fresh = dates.filter((d) => !existing.has(d));
  const added = await withTransaction(async (db) => {
    if (fresh.length === 0) return [];
    const docs = await NoSchoolDay.create(fresh.map((date) => ({ tenantId: ctx.tenantId, schoolId: school._id, locationId: data.locationId, academicSessionId: data.academicSessionId, date, name: data.name, createdBy: ctx.userId, updatedBy: ctx.userId })), { session: db, ordered: true });
    for (const doc of docs) await recordAttendanceAudit(ctx, db, { entityType: 'attendance_no_school_day', entityId: doc._id, action: 'attendance_no_school_day.added', locationId: data.locationId, changes: [{ field: 'date', from: null, to: doc.date }] });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.no_school_day.added', { locationId: data.locationId, academicSessionId: data.academicSessionId, dates: fresh });
    return docs.map((d) => noSchoolDTO(d.toObject() as NoSchoolDayDoc));
  });
  return { added, skipped: dates.filter((d) => existing.has(d)) };
}

export async function removeNoSchoolDay(ctx: ServiceContext, id: string): Promise<void> {
  const doc = await NoSchoolDay.findOne({ _id: id, tenantId: ctx.tenantId }).lean<NoSchoolDayDoc>();
  if (!doc) throw AppError.notFound('No-School Day not found.');
  await campusAndSession(ctx, doc.locationId, doc.academicSessionId);
  await withTransaction(async (db) => {
    await NoSchoolDay.deleteOne({ _id: doc._id, tenantId: ctx.tenantId }, { session: db });
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_no_school_day', entityId: doc._id, action: 'attendance_no_school_day.removed', locationId: doc.locationId, changes: [{ field: 'date', from: doc.date, to: null }] });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.no_school_day.removed', { locationId: doc.locationId, date: doc.date });
  });
}
