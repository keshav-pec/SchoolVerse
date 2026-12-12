import type { AttendanceTodayDTO, TodayItemDTO, TodayNoticeDTO, TodayState } from '@shared';
import { addDays } from '../../core/dates';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { AcademicSession, type AcademicSessionDoc } from '../academic/session.model';
import { AcademicAssignment } from '../staff/assignment.models';
import { timetableService, type DayLessons } from '../timetable/schedule/effective.service';
import { attendanceScope, checkSchoolDay, clockOf, minutesOf, policyOn, type SchoolClock } from './context';
import { AttendanceRegister, Delegation, type AttendancePolicyDoc, type AttendanceRegisterDoc } from './models';
import { rosterFor } from './roster';
import { dailyTarget, periodTargetOf, sectionOwners, type RegisterTarget } from './target';

/**
 * A teacher's day: the daily roll call of their own section and, when lessons are marked, their lessons from the timetable (substitutes
 * included, cancelled lessons dropped), plus any class someone let them mark. Each row says what to do next and why.
 */

interface Candidate {
  target: RegisterTarget;
  policy: AttendancePolicyDoc;
  isDelegated: boolean;
}

const sessionsOn = (ctx: ServiceContext, locationIds: string[], date: string) =>
  AcademicSession.find({ tenantId: ctx.tenantId, status: { $in: ['PUBLISHED', 'ACTIVE'] }, startDate: { $lte: date }, endDate: { $gte: date }, 'locations.locationId': { $in: locationIds } }).lean<AcademicSessionDoc[]>();

function stateOf(c: Candidate, reg: AttendanceRegisterDoc | undefined, clock: SchoolClock): { state: TodayState; reason: string | null } {
  if (reg && reg.status !== 'DRAFT') return { state: 'SUBMITTED', reason: null };
  const past = c.target.date < clock.today;
  const dueMin = c.target.kind === 'DAILY' ? minutesOf(c.policy.submitBy) : (c.target.endMin ?? 0);
  if (past || clock.nowMin > dueMin) return { state: 'OVERDUE', reason: past ? `Not submitted on ${c.target.date}.` : c.target.kind === 'DAILY' ? `Should be in by ${c.policy.submitBy}.` : `The lesson ended at ${c.target.end}.` };
  if (reg?.draftSavedAt) return { state: 'DRAFT', reason: null };
  if (c.target.kind === 'PERIOD' && c.target.startMin !== null && clock.nowMin < c.target.startMin) return { state: 'UP_NEXT', reason: null };
  return { state: 'READY', reason: null };
}

/** The registers this teacher should take on one date. */
async function candidatesOn(ctx: ServiceContext, employeeId: string, locationIds: string[], date: string, notices: TodayNoticeDTO[]): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const delegations = await Delegation.find({ tenantId: ctx.tenantId, toEmployeeId: employeeId, date, revokedAt: null }).lean();
  for (const session of await sessionsOn(ctx, locationIds, date)) {
    for (const locationId of session.locations.map((l) => l.locationId).filter((id) => locationIds.includes(id))) {
      const policy = await policyOn(ctx, locationId, session._id, date);
      if (!policy) {
        notices.push({ code: 'NO_RULES', message: 'Attendance rules are not published for your campus yet. Ask your admin to publish them.' });
        continue;
      }
      const day = await checkSchoolDay(ctx, policy, session, date);
      if (!day.ok) {
        notices.push({ code: 'NOT_A_SCHOOL_DAY', message: day.reason ?? 'No school today.' });
        continue;
      }
      if (policy.mode !== 'PERIOD') {
        const mine = await AcademicAssignment.find({ tenantId: ctx.tenantId, employeeId, academicSessionId: session._id, locationId, sectionId: { $ne: null }, cancelledAt: null, effectiveFrom: { $lte: date }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: date } }] })
          .select('sectionId')
          .lean<{ sectionId: string }[]>();
        const delegated = delegations.filter((d) => d.kind === 'DAILY' && d.locationId === locationId).map((d) => d.sectionOfferingId!);
        for (const sectionId of [...new Set([...mine.map((m) => m.sectionId), ...delegated])]) {
          const owners = await sectionOwners(ctx, sectionId, date);
          const own = owners.classTeachers.includes(employeeId) || (owners.classTeachers.length === 0 && owners.sectionTeachers.includes(employeeId));
          if (!own && !delegated.includes(sectionId)) continue;
          out.push({ target: await dailyTarget(ctx, sectionId, date), policy, isDelegated: !own });
        }
      }
      if (policy.mode !== 'DAILY') {
        const lessons: DayLessons = await timetableService.getDayLessons(ctx, { locationId, academicSessionId: session._id, date });
        if (!lessons.published) {
          notices.push({ code: 'NO_TIMETABLE', message: 'There is no published timetable for your campus yet. Ask your admin to publish the timetable.' });
          continue;
        }
        const delegated = new Set(delegations.filter((d) => d.kind === 'PERIOD').map((d) => d.timetableEntryId));
        for (const lesson of lessons.lessons) {
          if (!lesson.held) continue;
          const teaches = lesson.teachers.some((t) => t.employeeId === employeeId);
          if (!teaches && !delegated.has(lesson.entryId)) continue;
          out.push({ target: await periodTargetOf(ctx, lesson, { locationId, academicSessionId: session._id }), policy, isDelegated: !teaches });
        }
      }
    }
  }
  return out;
}

async function itemsFor(ctx: ServiceContext, employeeId: string, candidates: Candidate[], clock: SchoolClock): Promise<TodayItemDTO[]> {
  const regs = await AttendanceRegister.find({ tenantId: ctx.tenantId, registerKey: { $in: candidates.map((c) => c.target.registerKey) } }).lean<AttendanceRegisterDoc[]>();
  const regOf = new Map(regs.map((r) => [r.registerKey, r]));
  const items: TodayItemDTO[] = [];
  for (const c of candidates) {
    const reg = regOf.get(c.target.registerKey);
    const { state, reason } = stateOf(c, reg, clock);
    const studentCount = reg && reg.status !== 'DRAFT' ? reg.rosterSnapshot.length : (await rosterFor(ctx, c.target)).length;
    const t = c.target;
    items.push({
      kind: t.kind,
      date: t.date,
      target: { kind: t.kind, date: t.date, sectionOfferingId: t.kind === 'DAILY' ? t.sectionOfferingIds[0]! : null, timetableEntryId: t.timetableEntryId },
      registerId: reg?._id ?? null,
      locationId: t.locationId,
      academicSessionId: t.academicSessionId,
      classLabel: t.classLabel,
      subjectName: t.subjectName,
      periodName: t.periodName,
      start: t.start,
      end: t.end,
      startMin: t.startMin,
      studentCount,
      state: studentCount === 0 && state !== 'SUBMITTED' ? 'NOT_MARKABLE' : state,
      reason: studentCount === 0 && state !== 'SUBMITTED' ? 'No students are in this class on this day.' : reason,
      isSubstitute: t.kind === 'PERIOD' && !t.scheduledTeacherIds.includes(employeeId) && t.currentTeacherIds.includes(employeeId),
      isDelegated: c.isDelegated,
      submittedAt: reg?.submittedAt?.toISOString() ?? null,
    });
  }
  // The roll call first, then lessons by time.
  return items.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'DAILY' ? -1 : 1) || (a.startMin ?? 0) - (b.startMin ?? 0) || a.classLabel.localeCompare(b.classLabel, 'en', { numeric: true }));
}

export async function myToday(ctx: ServiceContext, date?: string): Promise<AttendanceTodayDTO> {
  const clock = await clockOf(ctx);
  const day = date ?? clock.today;
  const scope = await attendanceScope(ctx, clock.today);
  const out: AttendanceTodayDTO = { date: day, now: clock.now.toISOString(), current: null, items: [], overdue: [], notices: [] };
  if (!scope.employeeId) {
    out.notices.push({ code: 'NOT_A_TEACHER', message: 'Your login is not linked to a teacher record. Ask your admin.' });
    return out;
  }
  const notices: TodayNoticeDTO[] = [];
  out.items = await itemsFor(ctx, scope.employeeId, await candidatesOn(ctx, scope.employeeId, scope.locationIds, day, notices), clock);

  // Earlier days inside the back-date limit that still have nothing submitted.
  const backDays = Math.max(0, ...(await backDayLimits(ctx, scope.locationIds, day)));
  for (let i = 1; i <= backDays; i += 1) {
    const earlier = (await candidatesOn(ctx, scope.employeeId, scope.locationIds, addDays(day, -i), [])).filter((c) => i <= c.policy.backDays);
    out.overdue.push(...(await itemsFor(ctx, scope.employeeId, earlier, clock)).filter((it) => it.state === 'OVERDUE'));
  }
  out.notices = [...new Map(notices.map((n) => [n.code + n.message, n])).values()];
  if (out.items.length === 0 && out.notices.length === 0) out.notices.push({ code: 'NOTHING_TO_MARK', message: 'You have no classes to mark on this day.' });
  const order: TodayState[] = ['READY', 'DRAFT', 'OVERDUE', 'UP_NEXT'];
  out.current = order.map((s) => out.items.find((i) => i.state === s)).find(Boolean) ?? null;
  return out;
}

/** The largest back-date limit among the rules in force at the teacher's campuses. */
async function backDayLimits(ctx: ServiceContext, locationIds: string[], date: string): Promise<number[]> {
  const out: number[] = [];
  for (const session of await sessionsOn(ctx, locationIds, date)) for (const l of session.locations) if (locationIds.includes(l.locationId)) out.push((await policyOn(ctx, l.locationId, session._id, date))?.backDays ?? 0);
  return out;
}
