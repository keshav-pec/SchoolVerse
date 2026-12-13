import type { ClientSession } from 'mongoose';
import { DEFAULT_TIMEZONE, type AuditChangeDTO, type AuditEntityType, type ExamEventType } from '@shared';
import { AppError } from '../../core/errors';
import { recordSecurityEvent } from '../../platform/identity/security-events';
import { actorFrom, can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { ClassOffering, SectionOffering } from '../academic/offering.model';
import { AcademicSession, type AcademicSessionDoc } from '../academic/session.model';
import { Subject } from '../academic/subject.model';
import { recordAudit } from '../audit/audit.service';
import { School, type SchoolDoc } from '../school/school.model';
import { OutboxEvent } from '../spaces/space.models';
import { currentLocationIds, findCallerEmployee } from '../staff/access';
import { Employee } from '../staff/employee.model';
import { Person, type PersonDoc } from '../staff/person.model';
import { displayNameOf } from '../students/directory';
import { ExamGrant } from './models';

/** What every exam service needs: the school, its clock, the caller's campus scope, names for ids, audit and events. */

export async function requireSchool(ctx: ServiceContext, db?: ClientSession): Promise<SchoolDoc> {
  const school = await School.findOne({ tenantId: ctx.tenantId }).session(db ?? null).lean<SchoolDoc>();
  if (!school) throw AppError.notFound('Set up the school profile first.');
  return school;
}

export async function schoolTimeZone(ctx: ServiceContext): Promise<string> {
  const school = await School.findOne({ tenantId: ctx.tenantId }).select('defaultTimezone').lean<{ defaultTimezone: string }>();
  return school?.defaultTimezone ?? DEFAULT_TIMEZONE;
}

export async function todayAtSchool(ctx: ServiceContext): Promise<string> {
  return new Intl.DateTimeFormat('en-CA', { timeZone: await schoolTimeZone(ctx), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** A school-time clock reading on a date, as an instant (for room availability checks). */
export function instantAt(date: string, minutes: number, timeZone: string): Date {
  const hh = String(Math.floor(minutes / 60) % 24).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  const guess = new Date(`${date}T${hh}:${mm}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess).map((p) => [p.type, p.value]));
  const shownAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(guess.getTime() - (shownAsUtc - guess.getTime()) + Math.floor(minutes / 1440) * 86_400_000);
}

export const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** "12 Dec" */
export const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// ───────────────────────────────────────────────────────────── campus scope

/**
 * A School Admin reaches every campus. Everyone else reaches the campuses where they work today, narrowed by the campuses on their exam
 * bundle if the admin set any. Another campus answers 404, as for an id that does not exist.
 */
export interface ExamScope {
  all: boolean;
  locationIds: string[];
  employeeId: string | null;
}

export async function examScope(ctx: ServiceContext): Promise<ExamScope> {
  const employee = ctx.role === 'PARENT' ? null : await findCallerEmployee(ctx);
  if (ctx.role === 'SCHOOL_ADMIN') return { all: true, locationIds: [], employeeId: employee?._id ?? null };
  if (!employee) return { all: false, locationIds: [], employeeId: null };
  const own = await currentLocationIds(ctx.tenantId, employee._id, await todayAtSchool(ctx));
  const grant = await ExamGrant.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }).select('locationIds').lean<{ locationIds: string[] | null }>();
  return { all: false, locationIds: grant?.locationIds ? own.filter((id) => grant.locationIds!.includes(id)) : own, employeeId: employee._id };
}

export async function assertCampus(ctx: ServiceContext, locationId: string, resource: string, targetId: string, message = 'Not found.'): Promise<ExamScope> {
  const scope = await examScope(ctx);
  if (scope.all || scope.locationIds.includes(locationId)) return scope;
  await recordSecurityEvent({ tenantId: ctx.tenantId, type: 'CROSS_SCOPE_DENIED', actorUserId: ctx.userId, targetId, ip: ctx.ip ?? null, outcome: 'DENIED', metadata: { resource, locationId } });
  throw AppError.notFound(message);
}

export async function loadSession(ctx: ServiceContext, academicSessionId: string, db?: ClientSession): Promise<AcademicSessionDoc> {
  const doc = await AcademicSession.findOne({ _id: academicSessionId, tenantId: ctx.tenantId }).session(db ?? null).lean<AcademicSessionDoc>();
  if (!doc) throw AppError.notFound('Academic session not found.');
  return doc;
}

/** The campus must be one the caller reaches and part of the session. */
export async function campusAndSession(ctx: ServiceContext, locationId: string, academicSessionId: string) {
  const scope = await assertCampus(ctx, locationId, 'exam_scope', locationId, 'Campus not found.');
  const session = await loadSession(ctx, academicSessionId);
  if (!session.locations.some((l) => l.locationId === locationId)) throw AppError.notFound('This campus is not part of the session.');
  return { scope, session };
}

export function assertSessionOpen(session: Pick<AcademicSessionDoc, 'status'>) {
  if (session.status === 'CLOSED' || session.status === 'ARCHIVED') throw new AppError('SESSION_READ_ONLY');
}

/** Maker-checker: nobody approves what they prepared. */
export function assertNotMaker(ctx: ServiceContext, makers: (string | null)[]) {
  if (makers.includes(ctx.userId)) throw new AppError('SELF_APPROVAL_BLOCKED', 'Someone other than the person who prepared this has to approve it.');
}

export const canApprove = (ctx: ServiceContext) => can(ctx, 'exam:setup') || can(ctx, 'exam:result:approve');

// ───────────────────────────────────────────────────────────── names

/** Class offering id → its name ("Class VIII") and order. */
export async function classFacts(ctx: ServiceContext, classOfferingIds: string[]): Promise<Map<string, { name: string; code: string; sequence: number; locationId: string; sessionId: string; classId: string }>> {
  const ids = [...new Set(classOfferingIds)];
  if (ids.length === 0) return new Map();
  const rows = await ClassOffering.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('displayName displayCode sequenceOrder locationId sessionId classId').lean<{ _id: string; displayName: string; displayCode: string; sequenceOrder: number; locationId: string; sessionId: string; classId: string }[]>();
  return new Map(rows.map((r) => [r._id, { name: r.displayName, code: r.displayCode, sequence: r.sequenceOrder, locationId: r.locationId, sessionId: r.sessionId, classId: r.classId }]));
}

export interface SectionFact {
  sectionOfferingId: string;
  classOfferingId: string;
  label: string;
  sequence: number;
}

/** Sections of these classes (active ones), labelled "8-A". */
export async function sectionsOf(ctx: ServiceContext, classOfferingIds: string[]): Promise<SectionFact[]> {
  if (classOfferingIds.length === 0) return [];
  const [sections, classes] = await Promise.all([
    SectionOffering.find({ tenantId: ctx.tenantId, classOfferingId: { $in: classOfferingIds }, status: 'ACTIVE' }).select('classOfferingId sectionCode sequenceOrder').lean<{ _id: string; classOfferingId: string; sectionCode: string; sequenceOrder: number }[]>(),
    classFacts(ctx, classOfferingIds),
  ]);
  return sections
    .map((s) => ({ sectionOfferingId: s._id, classOfferingId: s.classOfferingId, label: `${classes.get(s.classOfferingId)?.code ?? '?'}-${s.sectionCode}`, sequence: (classes.get(s.classOfferingId)?.sequence ?? 0) * 100 + s.sequenceOrder }))
    .sort((a, b) => a.sequence - b.sequence || a.label.localeCompare(b.label, 'en', { numeric: true }));
}

export async function subjectNames(ctx: ServiceContext, subjectIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(subjectIds)];
  if (ids.length === 0) return new Map();
  return new Map((await Subject.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name').lean<{ _id: string; name: string }[]>()).map((s) => [s._id, s.name]));
}

export async function employeeNames(ctx: ServiceContext, employeeIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(employeeIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const employees = await Employee.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('personId').lean<{ _id: string; personId: string }[]>();
  const people = new Map((await Person.find({ tenantId: ctx.tenantId, _id: { $in: employees.map((e) => e.personId) } }).lean<PersonDoc[]>()).map((p) => [p._id, p]));
  return new Map(employees.map((e) => [e._id, people.get(e.personId) ? displayNameOf(people.get(e.personId)!) : 'Unknown']));
}

export async function userNames(ctx: ServiceContext, userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  return new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('fullName').lean<{ _id: string; fullName: string }[]>()).map((u) => [u._id, u.fullName]));
}

// ───────────────────────────────────────────────────────────── audit and events

export function recordExamAudit(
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

/** Domain events go to `outbox_events` in the same transaction. Ids only, never marks. */
export async function emitExamEvent(db: ClientSession, tenantId: string, type: ExamEventType, payload: Record<string, unknown>) {
  await OutboxEvent.create([{ tenantId, type, payload }], { session: db });
}
