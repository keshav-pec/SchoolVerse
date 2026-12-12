import { DEFAULT_SCHOOL_DAYS, type ExpectedState, type RegisterKind, type RegisterTargetDTO, type Weekday } from '@shared';
import { addDays } from '../../core/dates';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { SectionOffering } from '../academic/offering.model';
import type { AcademicSessionDoc } from '../academic/session.model';
import { AcademicAssignment } from '../staff/assignment.models';
import { StudentEnrollment, StudentSectionAssignment } from '../students/student.models';
import { weekdayOf } from '../timetable/engine/effective';
import { timetableService } from '../timetable/schedule/effective.service';
import { loadSession, minutesOf, type SchoolClock } from './context';
import { AttendancePolicy, AttendanceRegister, NoSchoolDay, NotHeld, Reminder, type AttendancePolicyDoc, type AttendanceRegisterDoc, type NotHeldDoc, type ReminderDoc } from './models';
import { joinLabels, sectionFacts } from './names';
import { registerKeyOf } from './target';

/**
 * Which registers SHOULD exist, worked out (never stored) from the rules, the school days, the No-School Days, the sections and their
 * students, the timetable and its cancellations. Missing, Pending and Exempt come from here; so do completeness and the reports.
 *
 *   Daily and Hybrid  one roll call per section with students on the day (Hybrid lessons add detail only, so they are never "missing")
 *   Period            one register per lesson held; a cancelled lesson is Exempt, a lesson joined into another one is not expected
 *
 * Everything is read in bulk for a range of days, so a month of a campus costs a handful of queries (plus one timetable read a day in
 * Period mode).
 */

// ───────────────────────────────────────────────────────────── a campus's calendar

export interface DayRule {
  ok: boolean;
  reason: string | null;
  /** The rules in force on the day; null before the first version starts. */
  policy: AttendancePolicyDoc | null;
}

export interface CampusCalendar {
  locationId: string;
  academicSessionId: string;
  session: AcademicSessionDoc;
  /** Published versions, oldest first. */
  policies: AttendancePolicyDoc[];
  policyOn(date: string): AttendancePolicyDoc | null;
  /** Is attendance taken on this day? With no rules in force the latest rules (or the timetable's days) answer the question of school days. */
  day(date: string): DayRule;
}

export async function campusCalendar(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<CampusCalendar> {
  const [session, policies, offDays, timetableDays] = await Promise.all([
    loadSession(ctx, academicSessionId),
    AttendancePolicy.find({ tenantId: ctx.tenantId, locationId, academicSessionId, status: 'PUBLISHED' }).sort({ effectiveFrom: 1 }).lean<AttendancePolicyDoc[]>(),
    NoSchoolDay.find({ tenantId: ctx.tenantId, locationId, academicSessionId }).select('date name').lean<{ date: string; name: string }[]>(),
    timetableService.getSchoolDays(ctx, locationId, academicSessionId),
  ]);
  const off = new Map(offDays.map((d) => [d.date, d.name]));
  const policyOn = (date: string) => policies.find((p) => (p.effectiveFrom ?? '') <= date && (!p.effectiveTo || p.effectiveTo >= date)) ?? null;
  const daysOf = (p: AttendancePolicyDoc | null): Weekday[] => (p && p.schoolDays.length > 0 ? p.schoolDays : (timetableDays ?? DEFAULT_SCHOOL_DAYS));
  return {
    locationId,
    academicSessionId,
    session,
    policies,
    policyOn,
    day(date) {
      const policy = policyOn(date);
      if (date < session.startDate || date > session.endDate) return { ok: false, reason: 'Outside the academic session.', policy };
      if (!daysOf(policy ?? policies.at(-1) ?? null).includes(weekdayOf(date))) return { ok: false, reason: 'The school is closed on this day of the week.', policy };
      const name = off.get(date);
      if (name) return { ok: false, reason: `No-School Day: ${name}.`, policy };
      return { ok: true, reason: null, policy };
    },
  };
}

/** Every date from `from` to `to`, both included. */
export function datesFrom(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// ───────────────────────────────────────────────────────────── who sits where, for a range of days

export interface PlacementSpan {
  studentId: string;
  sectionId: string;
  classOfferingId: string;
  rollNumber: string | null;
  from: string;
  to: string | null;
  enrolFrom: string;
  enrolTo: string | null;
  locationId: string;
  academicSessionId: string;
}

/** Section placements that overlap the range, inside enrollments that are not cancelled (the same rule as a register's roster). */
export async function placementsIn(ctx: ServiceContext, where: { sectionIds?: string[]; studentIds?: string[] }, from: string, to: string): Promise<PlacementSpan[]> {
  const rows = await StudentSectionAssignment.find({
    tenantId: ctx.tenantId,
    ...(where.sectionIds ? { sectionId: { $in: where.sectionIds } } : {}),
    ...(where.studentIds ? { studentId: { $in: where.studentIds } } : {}),
    cancelledAt: null,
    effectiveFrom: { $lte: to },
    $or: [{ effectiveTo: null }, { effectiveTo: { $gte: from } }],
  })
    .select('studentId enrollmentId sectionId classOfferingId rollNumber effectiveFrom effectiveTo')
    .lean<{ studentId: string; enrollmentId: string; sectionId: string; classOfferingId: string; rollNumber: string | null; effectiveFrom: string; effectiveTo: string | null }[]>();
  if (rows.length === 0) return [];
  const enrollments = new Map(
    (
      await StudentEnrollment.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(rows.map((r) => r.enrollmentId))] }, state: { $ne: 'CANCELLED' } })
        .select('effectiveFrom effectiveTo locationId academicSessionId')
        .lean<{ _id: string; effectiveFrom: string; effectiveTo: string | null; locationId: string; academicSessionId: string }[]>()
    ).map((e) => [e._id, e]),
  );
  return rows.flatMap((r) => {
    const e = enrollments.get(r.enrollmentId);
    return e ? [{ studentId: r.studentId, sectionId: r.sectionId, classOfferingId: r.classOfferingId, rollNumber: r.rollNumber ?? null, from: r.effectiveFrom, to: r.effectiveTo, enrolFrom: e.effectiveFrom, enrolTo: e.effectiveTo, locationId: e.locationId, academicSessionId: e.academicSessionId }] : [];
  });
}

export const placedOn = (p: PlacementSpan, date: string) => p.from <= date && (!p.to || p.to >= date) && p.enrolFrom <= date && (!p.enrolTo || p.enrolTo >= date);

/** The students placed in any of these sections on a date. */
export const studentsOn = (spans: PlacementSpan[], sectionIds: string[], date: string) => [...new Set(spans.filter((p) => sectionIds.includes(p.sectionId) && placedOn(p, date)).map((p) => p.studentId))];

// ───────────────────────────────────────────────────────────── expected registers

export interface ExpectedRow {
  key: string;
  kind: RegisterKind;
  date: string;
  target: RegisterTargetDTO;
  classOfferingId: string;
  sectionOfferingIds: string[];
  classLabel: string;
  subjectOfferingId: string | null;
  subjectName: string | null;
  periodName: string | null;
  start: string | null;
  end: string | null;
  /** Minutes after midnight (school time) by which it should be in. */
  dueMin: number;
  dueBy: string;
  teacherIds: string[];
  studentIds: string[];
  /** Set when the timetable cancelled the lesson. */
  cancelledReason: string | null;
  policy: AttendancePolicyDoc;
}

const CLASS_TEACHER_TYPES = ['CLASS_TEACHER', 'CO_CLASS_TEACHER'];

/** The registers the rules expect between two dates (optionally only for some sections). */
export async function expectedRows(ctx: ServiceContext, cal: CampusCalendar, from: string, to: string, options: { sectionIds?: string[] } = {}): Promise<ExpectedRow[]> {
  const start = from < cal.session.startDate ? cal.session.startDate : from;
  const end = to > cal.session.endDate ? cal.session.endDate : to;
  const days = datesFrom(start, end).map((date) => ({ date, rule: cal.day(date) })).filter((d) => d.rule.ok && d.rule.policy);
  if (days.length === 0) return [];
  const sections = await SectionOffering.find({ tenantId: ctx.tenantId, sessionId: cal.academicSessionId, locationId: cal.locationId, status: 'ACTIVE', ...(options.sectionIds ? { _id: { $in: options.sectionIds } } : {}) })
    .select('_id')
    .lean<{ _id: string }[]>();
  const sectionIds = sections.map((s) => s._id);
  const [facts, spans, assignments] = await Promise.all([
    sectionFacts(ctx, sectionIds),
    placementsIn(ctx, { sectionIds }, start, end),
    AcademicAssignment.find({ tenantId: ctx.tenantId, sectionId: { $in: sectionIds }, cancelledAt: null, effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }] })
      .select('employeeId sectionId assignmentType effectiveFrom effectiveTo')
      .lean<{ employeeId: string; sectionId: string; assignmentType: string; effectiveFrom: string; effectiveTo: string | null }[]>(),
  ]);
  const ownersOn = (sectionId: string, date: string) => {
    const live = assignments.filter((a) => a.sectionId === sectionId && a.effectiveFrom <= date && (!a.effectiveTo || a.effectiveTo >= date));
    const classTeachers = live.filter((a) => CLASS_TEACHER_TYPES.includes(a.assignmentType)).map((a) => a.employeeId);
    return [...new Set(classTeachers.length > 0 ? classTeachers : live.map((a) => a.employeeId))];
  };
  const groupMembers = new Map<string, Set<string>>();
  const membersOf = async (groupId: string) => {
    if (!groupMembers.has(groupId)) groupMembers.set(groupId, new Set(await timetableService.getGroupMembers(ctx, groupId)));
    return groupMembers.get(groupId)!;
  };

  const rows: ExpectedRow[] = [];
  for (const { date, rule } of days) {
    const policy = rule.policy!;
    if (policy.mode !== 'PERIOD') {
      for (const sectionId of sectionIds) {
        const studentIds = studentsOn(spans, [sectionId], date);
        if (studentIds.length === 0) continue;
        const f = facts.get(sectionId)!;
        rows.push({
          key: registerKeyOf('DAILY', sectionId, date), kind: 'DAILY', date, target: { kind: 'DAILY', date, sectionOfferingId: sectionId, timetableEntryId: null }, classOfferingId: f.classOfferingId,
          sectionOfferingIds: [sectionId], classLabel: f.label, subjectOfferingId: null, subjectName: null, periodName: null, start: null, end: null, dueMin: minutesOf(policy.submitBy), dueBy: policy.submitBy,
          teacherIds: ownersOn(sectionId, date), studentIds, cancelledReason: null, policy,
        });
      }
      continue;
    }
    const day = await timetableService.getDayLessons(ctx, { locationId: cal.locationId, academicSessionId: cal.academicSessionId, date });
    if (!day.published) continue;
    for (const lesson of day.lessons) {
      if (lesson.joinedInto) continue;
      const pool = lesson.teachingGroupId ? lesson.groupSectionPool : lesson.sections.map((s) => s.sectionOfferingId);
      if (options.sectionIds && !pool.some((id) => options.sectionIds!.includes(id))) continue;
      let studentIds = studentsOn(spans, pool, date);
      if (lesson.teachingGroupId) {
        const members = await membersOf(lesson.teachingGroupId);
        studentIds = studentIds.filter((id) => members.has(id));
      }
      if (studentIds.length === 0 && lesson.held) continue;
      rows.push({
        key: registerKeyOf('PERIOD', lesson.entryId, date), kind: 'PERIOD', date, target: { kind: 'PERIOD', date, sectionOfferingId: null, timetableEntryId: lesson.entryId },
        classOfferingId: lesson.groupClassOfferingId ?? facts.get(pool[0] ?? '')?.classOfferingId ?? '', sectionOfferingIds: pool,
        classLabel: lesson.groupName ?? joinLabels(lesson.sections.map((s) => s.label)), subjectOfferingId: lesson.subjectOfferingId, subjectName: lesson.subjectName ?? lesson.activityName ?? null,
        periodName: lesson.periodName, start: lesson.start, end: lesson.end, dueMin: lesson.endMin, dueBy: lesson.end, teacherIds: lesson.teachers.map((t) => t.employeeId), studentIds,
        cancelledReason: lesson.held ? null : `Lesson cancelled${lesson.reason ? `: ${lesson.reason}` : ''}.`, policy,
      });
    }
  }
  return rows;
}

export interface ExpectedWithState extends ExpectedRow {
  state: ExpectedState;
  register: AttendanceRegisterDoc | null;
  notHeld: NotHeldDoc | null;
  reminder: ReminderDoc | null;
  exemptReason: string | null;
}

/** Due means: an earlier day, or today after the submit-by time (or the lesson's end). Before that it is only Pending. */
export const isDue = (row: Pick<ExpectedRow, 'date' | 'dueMin'>, clock: Pick<SchoolClock, 'today' | 'nowMin'>) => row.date < clock.today || (row.date === clock.today && clock.nowMin > row.dueMin);

/** Adds what happened to each expected register: submitted, closed as not held, cancelled, Missing or still Pending. */
export async function withState(ctx: ServiceContext, rows: ExpectedRow[], clock: SchoolClock): Promise<ExpectedWithState[]> {
  const keys = rows.map((r) => r.key);
  const [registers, notHeld, reminders] = await Promise.all([
    AttendanceRegister.find({ tenantId: ctx.tenantId, registerKey: { $in: keys } }).lean<AttendanceRegisterDoc[]>(),
    NotHeld.find({ tenantId: ctx.tenantId, registerKey: { $in: keys }, revokedAt: null }).lean<NotHeldDoc[]>(),
    Reminder.find({ tenantId: ctx.tenantId, registerKey: { $in: keys }, sentOn: clock.today }).lean<ReminderDoc[]>(),
  ]);
  const regOf = new Map(registers.map((r) => [r.registerKey, r]));
  const heldOf = new Map(notHeld.map((n) => [n.registerKey, n]));
  const remindedOf = new Map(reminders.map((r) => [r.registerKey, r]));
  return rows.map((row) => {
    const register = regOf.get(row.key) ?? null;
    const closed = heldOf.get(row.key) ?? null;
    let state: ExpectedState;
    let exemptReason: string | null = null;
    if (register && register.status !== 'DRAFT') state = 'SUBMITTED';
    else if (row.cancelledReason) [state, exemptReason] = ['EXEMPT', row.cancelledReason];
    else if (closed) [state, exemptReason] = ['EXEMPT', `Not held: ${closed.reason}`];
    else state = isDue(row, clock) ? 'MISSING' : 'PENDING';
    return { ...row, state, register, notHeld: closed, reminder: remindedOf.get(row.key) ?? null, exemptReason };
  });
}
