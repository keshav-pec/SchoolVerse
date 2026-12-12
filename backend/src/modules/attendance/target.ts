import type { ClientSession } from 'mongoose';
import type { RegisterKind } from '@shared';
import { AppError } from '../../core/errors';
import { recordSecurityEvent } from '../../platform/identity/security-events';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { AcademicAssignment } from '../staff/assignment.models';
import { timetableService, type DayLesson } from '../timetable/schedule/effective.service';
import { assertCampus, type AttendanceScope } from './context';
import { Delegation } from './models';
import { joinLabels, sectionFacts, subjectName } from './names';

/**
 * What a register is about: a section on a day (DAILY), or a timetable lesson on a day (PERIOD). Built from Modules 2 and 6, never typed.
 * The register key makes it "one class, one day, one register".
 */
export interface RegisterTarget {
  kind: RegisterKind;
  date: string;
  registerKey: string;
  locationId: string;
  academicSessionId: string;
  classOfferingId: string;
  sectionOfferingIds: string[];
  timetableEntryId: string | null;
  teachingGroupId: string | null;
  subjectOfferingId: string | null;
  subjectName: string | null;
  periodId: string | null;
  periodName: string | null;
  start: string | null;
  end: string | null;
  startMin: number | null;
  endMin: number | null;
  classLabel: string;
  /** The teachers the published timetable named (period registers). */
  scheduledTeacherIds: string[];
  /** Who teaches it on this date, substitutes included (period registers). */
  currentTeacherIds: string[];
  isSubstituted: boolean;
}

export const registerKeyOf = (kind: RegisterKind, id: string, date: string) => `${kind === 'DAILY' ? 'D' : 'P'}|${id}|${date}`;

export async function dailyTarget(ctx: ServiceContext, sectionOfferingId: string, date: string): Promise<RegisterTarget> {
  const facts = (await sectionFacts(ctx, [sectionOfferingId])).get(sectionOfferingId);
  if (!facts) throw AppError.notFound('Section not found.');
  return {
    kind: 'DAILY',
    date,
    registerKey: registerKeyOf('DAILY', sectionOfferingId, date),
    locationId: facts.locationId,
    academicSessionId: facts.sessionId,
    classOfferingId: facts.classOfferingId,
    sectionOfferingIds: [sectionOfferingId],
    timetableEntryId: null,
    teachingGroupId: null,
    subjectOfferingId: null,
    subjectName: null,
    periodId: null,
    periodName: null,
    start: null,
    end: null,
    startMin: null,
    endMin: null,
    classLabel: facts.label,
    scheduledTeacherIds: [],
    currentTeacherIds: [],
    isSubstituted: false,
  };
}

/** A lesson as it runs on the date, from the timetable. Not held (cancelled, joined another lesson) is `OCCURRENCE_CANCELLED`. */
export async function periodTarget(ctx: ServiceContext, entryId: string, date: string, lessons?: DayLesson[]): Promise<RegisterTarget> {
  const campus = await timetableService.getEntryCampus(ctx, entryId);
  if (!campus) throw AppError.notFound('Lesson not found.');
  const list = lessons ?? (await timetableService.getDayLessons(ctx, { ...campus, date })).lessons;
  const lesson = list.find((l) => l.entryId === entryId);
  if (!lesson) throw AppError.notFound('This lesson is not in the timetable on that date.');
  return periodTargetOf(ctx, lesson, campus);
}

export async function periodTargetOf(ctx: ServiceContext, lesson: DayLesson, campus: { locationId: string; academicSessionId: string }, options: { allowCancelled?: boolean } = {}): Promise<RegisterTarget> {
  if (!lesson.held && !options.allowCancelled) {
    throw new AppError('OCCURRENCE_CANCELLED', lesson.joinedInto ? 'This lesson joins another lesson on this day. Take attendance in that lesson.' : `This lesson is cancelled on ${lesson.date}${lesson.reason ? `: ${lesson.reason}` : ''}. There is no attendance to take.`);
  }
  const sectionIds = lesson.teachingGroupId ? lesson.groupSectionPool : lesson.sections.map((s) => s.sectionOfferingId);
  const facts = await sectionFacts(ctx, sectionIds);
  const classOfferingId = lesson.groupClassOfferingId ?? facts.get(sectionIds[0] ?? '')?.classOfferingId ?? '';
  return {
    kind: 'PERIOD',
    date: lesson.date,
    registerKey: registerKeyOf('PERIOD', lesson.entryId, lesson.date),
    locationId: campus.locationId,
    academicSessionId: campus.academicSessionId,
    classOfferingId,
    sectionOfferingIds: sectionIds,
    timetableEntryId: lesson.entryId,
    teachingGroupId: lesson.teachingGroupId,
    subjectOfferingId: lesson.subjectOfferingId,
    subjectName: lesson.subjectName ?? lesson.activityName ?? (await subjectName(ctx, lesson.subjectOfferingId)),
    periodId: lesson.periodId,
    periodName: lesson.periodName,
    start: lesson.start,
    end: lesson.end,
    startMin: lesson.startMin,
    endMin: lesson.endMin,
    classLabel: lesson.groupName ?? joinLabels(lesson.sections.map((s) => s.label)),
    scheduledTeacherIds: lesson.scheduledTeacherIds,
    currentTeacherIds: lesson.teachers.map((t) => t.employeeId),
    isSubstituted: lesson.state === 'SUBSTITUTED' || lesson.teachers.some((t) => !lesson.scheduledTeacherIds.includes(t.employeeId)),
  };
}

// ───────────────────────────────────────────────────────────── who may mark

const CLASS_TEACHER_TYPES = ['CLASS_TEACHER', 'CO_CLASS_TEACHER'];

const runningOn = (date: string) => ({ cancelledAt: null, effectiveFrom: { $lte: date }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: date } }] });

/** The section's class teachers on the date; when none is named, every teacher with an assignment in that section. */
export async function sectionOwners(ctx: ServiceContext, sectionOfferingId: string, date: string, db?: ClientSession): Promise<{ classTeachers: string[]; sectionTeachers: string[] }> {
  const rows = await AcademicAssignment.find({ tenantId: ctx.tenantId, sectionId: sectionOfferingId, ...runningOn(date) }).select('employeeId assignmentType').session(db ?? null).lean<{ employeeId: string; assignmentType: string }[]>();
  return {
    classTeachers: [...new Set(rows.filter((r) => CLASS_TEACHER_TYPES.includes(r.assignmentType)).map((r) => r.employeeId))],
    sectionTeachers: [...new Set(rows.map((r) => r.employeeId))],
  };
}

export type AuthorityHow = 'ANY' | 'CLASS_TEACHER' | 'SECTION_TEACHER' | 'LESSON_TEACHER' | 'DELEGATE';

export interface Authority {
  how: AuthorityHow;
  employeeId: string | null;
  /** The class's own teachers: when someone else marks, the register says "Marked by X for Y". */
  ownerEmployeeIds: string[];
}

/** The class's own teachers on the date (class teachers, or the lesson's teachers). */
export async function ownersOf(ctx: ServiceContext, target: RegisterTarget, db?: ClientSession): Promise<string[]> {
  if (target.kind === 'PERIOD') return target.currentTeacherIds;
  const owners = await sectionOwners(ctx, target.sectionOfferingIds[0]!, target.date, db);
  return owners.classTeachers.length > 0 ? owners.classTeachers : owners.sectionTeachers;
}

/**
 * May the caller mark this register? Another campus is a 404. Admin and clerks (`attendance:mark_any`) may mark any class at their campus.
 * A teacher may mark their own class (the class teacher for the daily roll call, the lesson's teacher or that day's substitute for a
 * lesson), or a class someone let them mark. Anything else is `NOT_AUTHORIZED` (403) and a security event.
 */
export async function authorityFor(ctx: ServiceContext, scope: AttendanceScope, target: RegisterTarget, db?: ClientSession): Promise<Authority> {
  await assertCampus(ctx, scope, target.locationId, 'attendance_register', target.registerKey, target.kind === 'DAILY' ? 'Section not found.' : 'Lesson not found.');
  const owners = await ownersOf(ctx, target, db);
  if (can(ctx, 'attendance:mark_any')) return { how: 'ANY', employeeId: scope.employeeId, ownerEmployeeIds: owners };
  const me = scope.employeeId;
  if (me && can(ctx, 'attendance:mark')) {
    if (target.kind === 'DAILY') {
      const { classTeachers, sectionTeachers } = await sectionOwners(ctx, target.sectionOfferingIds[0]!, target.date, db);
      if (classTeachers.includes(me)) return { how: 'CLASS_TEACHER', employeeId: me, ownerEmployeeIds: owners };
      if (classTeachers.length === 0 && sectionTeachers.includes(me)) return { how: 'SECTION_TEACHER', employeeId: me, ownerEmployeeIds: owners };
    } else if (target.currentTeacherIds.includes(me)) return { how: 'LESSON_TEACHER', employeeId: me, ownerEmployeeIds: owners };
    if (await Delegation.exists({ tenantId: ctx.tenantId, registerKey: target.registerKey, toEmployeeId: me, revokedAt: null }).session(db ?? null)) return { how: 'DELEGATE', employeeId: me, ownerEmployeeIds: owners };
  }
  await recordSecurityEvent({ tenantId: ctx.tenantId, type: 'CROSS_SCOPE_DENIED', actorUserId: ctx.userId, targetId: target.registerKey, ip: ctx.ip ?? null, outcome: 'DENIED', metadata: { resource: 'attendance_register' } });
  throw new AppError('NOT_AUTHORIZED', target.kind === 'DAILY' ? `You are not the class teacher of ${target.classLabel}. Ask the class teacher or your admin.` : `You don't teach ${target.subjectName ?? 'this lesson'} in ${target.classLabel} on this day.`);
}
