import type { ClientSession } from 'mongoose';
import { DEFAULT_SCHOOL_DAYS, DEFAULT_TIMEZONE, type AttendanceEventType, type AuditChangeDTO, type AuditEntityType, type Weekday } from '@shared';
import { addDays } from '../../core/dates';
import { AppError } from '../../core/errors';
import { recordSecurityEvent } from '../../platform/identity/security-events';
import { actorFrom, type ServiceContext } from '../../platform/rbac/tenant-context';
import { AcademicSession, type AcademicSessionDoc } from '../academic/session.model';
import { recordAudit } from '../audit/audit.service';
import { School, type SchoolDoc } from '../school/school.model';
import { OutboxEvent } from '../spaces/space.models';
import { currentLocationIds, findCallerEmployee } from '../staff/access';
import { weekdayOf } from '../timetable/engine/effective';
import { timetableService } from '../timetable/schedule/effective.service';
import { AttendanceGrant, AttendancePolicy, NoSchoolDay, type AttendancePolicyDoc } from './models';

/** What every attendance service needs: the school, its clock, the caller's campus scope, the rules for a date, audit and events. */

export async function requireSchool(ctx: ServiceContext, db?: ClientSession): Promise<SchoolDoc> {
  const school = await School.findOne({ tenantId: ctx.tenantId }).session(db ?? null).lean<SchoolDoc>();
  if (!school) throw AppError.notFound('Set up the school profile first.');
  return school;
}

export interface SchoolClock {
  timeZone: string;
  today: string;
  /** Minutes since midnight, school time. */
  nowMin: number;
  now: Date;
}

/** Today and the time of day in the school's time zone. */
export async function clockOf(ctx: ServiceContext, now = new Date()): Promise<SchoolClock> {
  const school = await School.findOne({ tenantId: ctx.tenantId }).select('defaultTimezone').lean<{ defaultTimezone: string }>();
  const timeZone = school?.defaultTimezone ?? DEFAULT_TIMEZONE;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
  return { timeZone, today: `${parts.year}-${parts.month}-${parts.day}`, nowMin: Number(parts.hour) * 60 + Number(parts.minute), now };
}

export const minutesOf = (clock: string): number => {
  const [h, m] = clock.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

// ───────────────────────────────────────────────────────────── campus scope

/**
 * A School Admin reaches every campus. Everyone else reaches the campuses where they work today, narrowed by the campuses on their
 * Attendance Clerk bundle if the admin set any. Another campus answers 404, as for an id that does not exist.
 */
export interface AttendanceScope {
  all: boolean;
  locationIds: string[];
  employeeId: string | null;
}

export async function attendanceScope(ctx: ServiceContext, today: string): Promise<AttendanceScope> {
  const employee = ctx.role === 'PARENT' ? null : await findCallerEmployee(ctx);
  if (ctx.role === 'SCHOOL_ADMIN') return { all: true, locationIds: [], employeeId: employee?._id ?? null };
  if (!employee) return { all: false, locationIds: [], employeeId: null };
  const own = await currentLocationIds(ctx.tenantId, employee._id, today);
  const grant = await AttendanceGrant.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }).select('locationIds').lean<{ locationIds: string[] | null }>();
  return { all: false, locationIds: grant?.locationIds ? own.filter((id) => grant.locationIds!.includes(id)) : own, employeeId: employee._id };
}

export const inScope = (scope: AttendanceScope, locationId: string) => scope.all || scope.locationIds.includes(locationId);

/** Another campus is a 404 (written as `CROSS_SCOPE_DENIED`), exactly like another school's id. */
export async function assertCampus(ctx: ServiceContext, scope: AttendanceScope, locationId: string, resource: string, targetId: string, message = 'Not found.') {
  if (inScope(scope, locationId)) return;
  await recordSecurityEvent({ tenantId: ctx.tenantId, type: 'CROSS_SCOPE_DENIED', actorUserId: ctx.userId, targetId, ip: ctx.ip ?? null, outcome: 'DENIED', metadata: { resource, locationId } });
  throw AppError.notFound(message);
}

// ───────────────────────────────────────────────────────────── session and rules

export async function loadSession(ctx: ServiceContext, academicSessionId: string, db?: ClientSession): Promise<AcademicSessionDoc> {
  const doc = await AcademicSession.findOne({ _id: academicSessionId, tenantId: ctx.tenantId }).session(db ?? null).lean<AcademicSessionDoc>();
  if (!doc) throw AppError.notFound('Academic session not found.');
  return doc;
}

export function assertSessionHasCampus(session: AcademicSessionDoc, locationId: string) {
  if (!session.locations.some((l) => l.locationId === locationId)) throw AppError.notFound('This campus is not part of the session.');
}

/** The published rules in force on a date, or null. */
export async function policyOn(ctx: ServiceContext, locationId: string, academicSessionId: string, date: string, db?: ClientSession): Promise<AttendancePolicyDoc | null> {
  return AttendancePolicy.findOne({
    tenantId: ctx.tenantId,
    locationId,
    academicSessionId,
    status: 'PUBLISHED',
    effectiveFrom: { $lte: date },
    $or: [{ effectiveTo: null }, { effectiveTo: { $gte: date } }],
  })
    .session(db ?? null)
    .lean<AttendancePolicyDoc>();
}

export async function requirePolicyOn(ctx: ServiceContext, locationId: string, academicSessionId: string, date: string, db?: ClientSession): Promise<AttendancePolicyDoc> {
  const policy = await policyOn(ctx, locationId, academicSessionId, date, db);
  if (!policy) throw new AppError('NO_ATTENDANCE_RULES');
  return policy;
}

/** The days attendance is taken: the rules' own list, else the timetable's school days, else Monday to Saturday. */
export async function schoolDaysOf(ctx: ServiceContext, policy: Pick<AttendancePolicyDoc, 'schoolDays' | 'locationId' | 'academicSessionId'>): Promise<Weekday[]> {
  if (policy.schoolDays.length > 0) return policy.schoolDays;
  return (await timetableService.getSchoolDays(ctx, policy.locationId, policy.academicSessionId)) ?? DEFAULT_SCHOOL_DAYS;
}

export interface DayCheck {
  ok: boolean;
  /** Plain words for the screen when it is not a school day. */
  reason: string | null;
}

/** Is attendance taken at this campus on this date? Session dates, the school days and the No-School Days decide. */
export async function checkSchoolDay(ctx: ServiceContext, policy: AttendancePolicyDoc, session: Pick<AcademicSessionDoc, 'startDate' | 'endDate'>, date: string, db?: ClientSession): Promise<DayCheck> {
  if (date < session.startDate || date > session.endDate) return { ok: false, reason: 'This date is outside the academic session.' };
  const days = await schoolDaysOf(ctx, policy);
  if (!days.includes(weekdayOf(date))) return { ok: false, reason: 'The school is closed on this day of the week.' };
  const off = await NoSchoolDay.findOne({ tenantId: ctx.tenantId, locationId: policy.locationId, date }).session(db ?? null).select('name').lean<{ name: string }>();
  if (off) return { ok: false, reason: `No-School Day: ${off.name}.` };
  return { ok: true, reason: null };
}

/** The first day a submitted register is locked. */
export const locksOn = (date: string, lockAfterDays: number) => addDays(date, lockAfterDays + 1);

// ───────────────────────────────────────────────────────────── audit and events

export function recordAttendanceAudit(
  ctx: ServiceContext,
  db: ClientSession,
  event: { entityType: AuditEntityType; entityId: string; action: string; changes?: AuditChangeDTO[]; locationId?: string; metadata?: Record<string, unknown> },
) {
  return recordAudit(
    {
      tenantId: ctx.tenantId,
      entityType: event.entityType,
      entityId: event.entityId,
      action: event.action,
      actor: actorFrom(ctx),
      changes: event.changes ?? [],
      metadata: { ...(event.locationId ? { locationId: event.locationId } : {}), ...event.metadata },
      requestId: ctx.requestId,
    },
    db,
  );
}

/** Domain events go to `outbox_events` in the same transaction. Ids only; sending messages is Communication's job later. */
export async function emitAttendanceEvent(db: ClientSession, tenantId: string, type: AttendanceEventType, payload: Record<string, unknown>) {
  await OutboxEvent.create([{ tenantId, type, payload }], { session: db });
}
