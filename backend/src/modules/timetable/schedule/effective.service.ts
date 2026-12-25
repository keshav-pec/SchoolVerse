import { minutesToClock, MAX_RANGE_DAYS, PERMISSIONS, type EffectiveDayDTO, type EffectiveItemDTO, type EffectiveQuery, type EffectiveScheduleDTO, type FreeSlotDTO, type ScheduleTarget } from '@shared';
import { AppError } from '../../../core/errors';
import { can, type ServiceContext } from '../../../platform/rbac/tenant-context';
import { SectionOffering } from '../../academic/offering.model';
import { PhysicalSpace } from '../../spaces/space.models';
import { findCallerEmployee } from '../../staff/access';
import { todayFor } from '../../staff/status';
import { StudentSectionAssignment } from '../../students/student.models';
import { applyOverrides, daysBetween, weekdayOf, type EffectiveRec } from '../engine/effective';
import { loadLite, type LiteBook } from '../engine/lite';
import { namerOf } from '../engine/messages';
import { loadGroupFacts } from '../group.service';
import { readablePlan } from '../guards';
import { plansInUse, setupOn } from '../setup';
import { AvailabilityException, TeachingGroup, TimetablePlan, TimetableVersion, type AvailabilityExceptionDoc, type TimetablePlanDoc, type TimetableVersionDoc } from '../models';
import { resolveBell } from '../bell.resolve';
import { campusSchoolDays } from '../../locations/school-days';
import { loadOverrides } from './day';
import { periodsOf } from './mappers';

/**
 * The one way to read what is on today. The weekly timetable of the published version that runs on a date, with that date's one-day
 * changes put on top, and teachers' absences marked. Attendance, Homework, Daily Operations, the views and the reports all read it here,
 * so nobody has to rebuild versions and overrides themselves.
 */

export interface DayRec {
  date: string;
  weekday: ReturnType<typeof weekdayOf>;
  isSchoolDay: boolean;
  version: TimetableVersionDoc | null;
  eff: EffectiveRec[];
}

export interface RangeRead {
  plan: TimetablePlanDoc;
  book: LiteBook;
  days: DayRec[];
  absences: AvailabilityExceptionDoc[];
}

/** Reads a plan's effective lessons for a run of dates (at most 31 days). */
export async function readRange(ctx: ServiceContext, plan: TimetablePlanDoc, from: string, to: string): Promise<RangeRead> {
  if (to < from) throw AppError.validation({ to: 'The end date is before the start date.' });
  const dates = daysBetween(from, to);
  if (dates.length > MAX_RANGE_DAYS) throw AppError.validation({ to: `Choose at most ${MAX_RANGE_DAYS} days at a time.` });
  const versions = await TimetableVersion.find({ tenantId: ctx.tenantId, planId: plan._id, status: 'PUBLISHED', effectiveFrom: { $lte: to }, effectiveTo: { $gte: from } }).lean<TimetableVersionDoc[]>();
  const weekdays = [...new Set(dates.map(weekdayOf))];
  const book = await loadLite(ctx, plan, versions.map((v) => v._id), undefined, { weekdays });
  const { docs, recs: overrides } = await loadOverrides(ctx, { planId: plan._id, from, to });
  const absences = await AvailabilityException.find({ tenantId: ctx.tenantId, status: 'ACTIVE', dateFrom: { $lte: to }, dateTo: { $gte: from } }).lean<AvailabilityExceptionDoc[]>();
  await book.addTeachers([...overrides.flatMap((o) => o.faculty.map((f) => f.employeeId)), ...absences.map((a) => a.employeeId)]);
  await book.addRooms(overrides.map((o) => o.payload.physicalSpaceId).filter((id): id is string => typeof id === 'string'));
  const dateOfOverride = new Map(docs.map((d) => [d._id, d.date]));
  const days: DayRec[] = dates.map((date) => {
    const weekday = weekdayOf(date);
    const version = versions.find((v) => (v.effectiveFrom ?? '') <= date && date <= (v.effectiveTo ?? '9999-12-31')) ?? null;
    const base = version ? (book.recs.get(version._id) ?? []).filter((e) => e.weekday === weekday) : [];
    const mine = overrides.filter((o) => dateOfOverride.get(o.id) === date);
    return { date, weekday, isSchoolDay: plan.operatingDays.includes(weekday), version, eff: version ? applyOverrides(base, mine, book.periods) : [] };
  });
  return { plan, book, days, absences };
}

/** The teacher is away (or not available) at that time on that date. */
export function isAway(absences: AvailabilityExceptionDoc[], employeeId: string, date: string, startMin: number, endMin: number): boolean {
  return absences.some((x) => x.employeeId === employeeId && x.dateFrom <= date && date <= x.dateTo && (x.startMin === null || x.endMin === null || (x.startMin < endMin && startMin < x.endMin)));
}

const subjectLabel = (book: LiteBook, e: EffectiveRec) => (e.entryType === 'SUBJECT' && e.subjectOfferingId ? namerOf(book).subject(e.subjectOfferingId) : (e.activityName ?? 'The lesson'));

export function itemOf(book: LiteBook, date: string, version: TimetableVersionDoc, e: EffectiveRec, absences: AvailabilityExceptionDoc[], hideRooms = false): EffectiveItemDTO {
  const n = namerOf(book);
  const period = book.periods.get(e.periodId);
  const originPeriod = book.periods.get(e.origin.periodId);
  const teachersOf = (list: { employeeId: string; role: 'MAIN' | 'CO_TEACHER' }[]) => list.map((t) => ({ employeeId: t.employeeId, fullName: n.teacher(t.employeeId), role: t.role }));
  const changed = e.state !== 'NORMAL';
  const names = e.teachers.map((t) => n.teacher(t.employeeId)).join(', ');
  const host = e.joinedInto ? book.recs.get(version._id)?.find((r) => r.id === e.joinedInto) : undefined;
  const note = !changed
    ? null
    : e.state === 'CANCELLED'
      ? `${subjectLabel(book, e.origin as EffectiveRec)} is cancelled${e.reason ? `: ${e.reason}` : ''}`
      : e.joinedInto
        ? `Joins ${host ? n.lesson(host) : 'another lesson'}${host?.spaceId && !hideRooms ? ` in ${n.room(host.spaceId)}` : ''}`
        : e.state === 'SUBSTITUTED'
          ? `${subjectLabel(book, e)} today is taken by ${names || 'another teacher'}`
          : e.state === 'ROOM_CHANGED'
            ? hideRooms
              ? 'Today in a different room'
              : `Today in ${e.spaceId ? n.room(e.spaceId) : 'no room'}`
            : e.state === 'SWAPPED'
              ? `Swapped with another period: now ${period?.name ?? 'a different period'}`
              : e.overrideType === 'SPECIAL_ACTIVITY'
                ? `Today: ${e.activityName}`
                : e.overrideType === 'COMBINED_CLASS'
                  ? `Combined with another section: ${n.sections(e.sectionIds)}`
                  : `Today taught as ${subjectLabel(book, e)}`;
  return {
    date,
    weekday: weekdayOf(date),
    entryId: e.id,
    versionId: version._id,
    periodId: e.periodId,
    periodCode: period?.code ?? '',
    periodName: period?.name ?? '',
    start: minutesToClock(e.startMin),
    end: minutesToClock(e.endMin),
    startMin: e.startMin,
    endMin: e.endMin,
    state: e.joinedInto ? 'CHANGED' : e.state,
    entryType: e.entryType,
    subjectOfferingId: e.subjectOfferingId,
    subjectName: e.subjectOfferingId ? n.subject(e.subjectOfferingId) : null,
    activityName: e.activityName,
    teachingGroupId: e.groupId,
    groupName: e.groupId ? n.group(e.groupId) : null,
    sections: e.sectionIds.map((id) => ({ sectionOfferingId: id, label: n.section(id) })).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })),
    teachers: teachersOf(e.teachers),
    physicalSpaceId: hideRooms ? null : e.spaceId,
    roomName: e.spaceId && !hideRooms ? n.room(e.spaceId) : null,
    original: changed
      ? {
          teachers: teachersOf(e.origin.teachers),
          roomName: e.origin.spaceId && !hideRooms ? n.room(e.origin.spaceId) : null,
          subjectName: e.origin.subjectOfferingId ? n.subject(e.origin.subjectOfferingId) : null,
          activityName: e.origin.activityName,
          periodName: originPeriod?.name ?? '',
          start: minutesToClock(e.origin.startMin),
          end: minutesToClock(e.origin.endMin),
        }
      : null,
    overrideId: e.overrideId,
    overrideType: e.overrideType,
    reason: e.reason,
    uncovered: !e.cancelled && e.state !== 'CANCELLED' && e.teachers.some((t) => isAway(absences, t.employeeId, date, e.startMin, e.endMin)),
    note,
  };
}

// ───────────────────────────────────────────────────────────── targets

interface Resolved {
  kind: ScheduleTarget;
  id: string;
  label: string;
  plans: TimetablePlanDoc[];
  /** Does this lesson belong to the target on this date? */
  matches: (e: EffectiveRec, date: string, book: LiteBook) => boolean;
  /** The section whose Daily Setup draws the day. A teacher or a room has none. */
  sectionOn: (date: string) => string | undefined;
}

const plansOverlapping = async (ctx: ServiceContext, from: string, to: string, where: Record<string, unknown>) =>
  plansInUse(ctx, await TimetablePlan.find({ tenantId: ctx.tenantId, status: { $ne: 'ARCHIVED' }, effectiveFrom: { $lte: to }, effectiveTo: { $gte: from }, ...where }).lean<TimetablePlanDoc[]>());

async function resolveTarget(ctx: ServiceContext, q: EffectiveQuery, from: string, to: string, options: { employeeId?: string }): Promise<Resolved> {
  if (q.sectionId) {
    const section = await SectionOffering.findOne({ _id: q.sectionId, tenantId: ctx.tenantId }).lean();
    if (!section) throw AppError.notFound('Section not found.');
    const plans = await plansOverlapping(ctx, from, to, { locationId: section.locationId, academicSessionId: section.sessionId });
    const id = q.sectionId;
    return { kind: 'section', id, label: '', plans, sectionOn: () => id, matches: (e, _d, book) => e.sectionIds.includes(id) || Boolean(e.groupId && book.groups.get(e.groupId)?.sectionPool.includes(id)) };
  }
  if (q.employeeId) {
    const id = options.employeeId!;
    return { kind: 'employee', id, label: '', sectionOn: () => undefined, plans: await plansOverlapping(ctx, from, to, {}), matches: (e) => e.teachers.some((t) => t.employeeId === id) || e.origin.teachers.some((t) => t.employeeId === id) };
  }
  if (q.physicalSpaceId) {
    const space = await PhysicalSpace.findOne({ _id: q.physicalSpaceId, tenantId: ctx.tenantId }).select('locationId spaceName').lean<{ locationId: string; spaceName: string }>();
    if (!space) throw AppError.notFound('Room not found.');
    const id = q.physicalSpaceId;
    return { kind: 'space', id, label: space.spaceName, sectionOn: () => undefined, plans: await plansOverlapping(ctx, from, to, { locationId: space.locationId }), matches: (e) => e.spaceId === id || e.origin.spaceId === id };
  }
  if (q.groupId) {
    const group = await TeachingGroup.findOne({ _id: q.groupId, tenantId: ctx.tenantId }).select('planId name sectionPool').lean<{ planId: string; name: string; sectionPool: string[] }>();
    if (!group) throw AppError.notFound('Teaching Group not found.');
    const plan = await TimetablePlan.findOne({ _id: group.planId, tenantId: ctx.tenantId }).lean<TimetablePlanDoc>();
    const id = q.groupId;
    return { kind: 'group', id, label: group.name, sectionOn: () => group.sectionPool[0], plans: plan ? [plan] : [], matches: (e) => e.groupId === id };
  }
  // A student: their section on the date, plus the Teaching Groups they are in.
  const studentId = q.studentId!;
  const rows = await StudentSectionAssignment.find({ tenantId: ctx.tenantId, studentId, effectiveFrom: { $lte: to }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: from } }] }).select('sectionId classOfferingId effectiveFrom effectiveTo').lean<{ sectionId: string; effectiveFrom: string; effectiveTo: string | null }[]>();
  if (rows.length === 0) throw AppError.notFound('Student not found.');
  const sections = await SectionOffering.find({ tenantId: ctx.tenantId, _id: { $in: rows.map((r) => r.sectionId) } }).select('locationId sessionId').lean();
  const plans = (await Promise.all(sections.map((s) => plansOverlapping(ctx, from, to, { locationId: s.locationId, academicSessionId: s.sessionId })))).flat();
  const sectionOn = (date: string) => rows.find((r) => r.effectiveFrom <= date && (!r.effectiveTo || r.effectiveTo >= date))?.sectionId;
  const memberOf = new Map<string, Set<string>>();
  for (const p of plans) for (const [gid, g] of await loadGroupFacts(ctx, p)) if (g.members.has(studentId)) memberOf.set(gid, g.members);
  return { kind: 'student', id: studentId, label: '', plans, sectionOn, matches: (e, date) => (e.groupId ? memberOf.has(e.groupId) : e.sectionIds.includes(sectionOn(date) ?? '')) };
}

/**
 * The Daily Setups that draw one day of the week table: the ones its lessons sit in, plus the section's own for that day. A teacher or a
 * room has no section, so a day without lessons follows the rest of the week, else the school default.
 */
function templatesOf(range: RangeRead, target: Resolved, day: DayRec, mine: EffectiveRec[], usual: ReadonlySet<string>): Set<string> {
  const { book, plan } = range;
  const own = mine.map((e) => book.periods.get(e.periodId)?.templateId).filter((id): id is string => Boolean(id));
  const section = book.facts.sectionOf.get(target.sectionOn(day.date) ?? '');
  const bell = section && resolveBell(book.bell, section.classOfferingId, section._id, day.weekday)?.templateId;
  if (bell) own.push(bell);
  if (own.length > 0) return new Set(own);
  return usual.size > 0 ? new Set(usual) : new Set([plan.defaultBellScheduleId ?? ''].filter(Boolean));
}

const freeSlots = (book: LiteBook, plan: TimetablePlanDoc, items: EffectiveItemDTO[]): FreeSlotDTO[] => {
  const template = plan.defaultBellScheduleId ?? [...book.bell.templates.keys()][0];
  const periods = [...book.periods.values()].filter((p) => p.templateId === template && p.schedulable).sort((a, b) => a.startMin - b.startMin);
  return periods
    .filter((p) => !items.some((i) => i.state !== 'CANCELLED' && i.startMin < p.endMin && p.startMin < i.endMin))
    .map((p) => ({ periodId: p.id, periodName: p.name, start: minutesToClock(p.startMin), end: minutesToClock(p.endMin), startMin: p.startMin, endMin: p.endMin }));
};

export interface ReadOptions {
  /** Skip the campus check (a parent was already checked through their guardian link; another module is calling). */
  trusted?: boolean;
  /** Parents are not shown room numbers, not even inside a change note. */
  hideRooms?: boolean;
}

/** Every timetable permission except plain `timetable:view`: holding any of them is a timetable job (scheduling, cover, front office, reports). */
const TIMETABLE_JOBS = PERMISSIONS.filter((p) => p.startsWith('timetable:') && p !== 'timetable:view');

/**
 * A teacher with only `timetable:view` (no timetable job) sees their own timetable and nobody else's:
 * no class, room, group, student or colleague timetables.
 */
export const ownTimetableOnly = (ctx: ServiceContext) => !TIMETABLE_JOBS.some((p) => can(ctx, p));

/** The effective schedule of a section, teacher, room, student or group for one date or a run of dates. */
export async function readEffective(ctx: ServiceContext, q: EffectiveQuery, options: ReadOptions = {}): Promise<EffectiveScheduleDTO> {
  const today = await todayFor(ctx);
  const from = q.from ?? q.date ?? today;
  const to = q.to ?? q.date ?? from;
  let employeeId = q.employeeId === 'me' ? undefined : q.employeeId;
  if (q.employeeId === 'me') {
    const me = await findCallerEmployee(ctx);
    if (!me) throw AppError.notFound('Your login is not linked to a teacher record.');
    employeeId = me._id;
  }
  if (!options.trusted && ownTimetableOnly(ctx)) {
    const me = q.employeeId === 'me' ? null : await findCallerEmployee(ctx);
    if (!q.employeeId || (q.employeeId !== 'me' && (!me || me._id !== employeeId))) throw new AppError('FORBIDDEN', 'You can only see your own timetable.');
  }
  const target = await resolveTarget(ctx, q, from, to, { employeeId });
  const plans: TimetablePlanDoc[] = [];
  for (const p of target.plans) {
    if (options.trusted) plans.push(p);
    else
      try {
        plans.push(await readablePlan(ctx, p._id));
      } catch (err) {
        // A teacher reading their own week across campuses only sees the campuses they may read.
        if (target.kind !== 'employee') throw err;
      }
  }
  if (plans.length === 0 && target.kind !== 'employee') throw AppError.notFound('Nothing to show for this.');
  if (target.kind === 'employee' && plans.length === 0 && !options.trusted) {
    // A teacher with no readable campus: only themselves may ask.
    const me = await findCallerEmployee(ctx);
    if (!me || me._id !== employeeId) throw new AppError('FORBIDDEN', "You don't have access to this teacher's timetable.");
  }

  const dates = daysBetween(from, to);
  const merged = new Map<string, EffectiveDayDTO>(dates.map((date) => [date, { date, weekday: weekdayOf(date), isSchoolDay: false, versionId: null, versionName: null, items: [], free: [], periods: [] }]));
  let label = target.label;
  for (const plan of plans) {
    const range = await readRange(ctx, plan, from, to);
    const n = namerOf(range.book);
    if (!label) label = target.kind === 'section' ? n.section(target.id) : target.kind === 'employee' ? (range.book.teacherNames.get(target.id) ?? n.teacher(target.id)) : target.kind === 'group' ? n.group(target.id) : label;
    const lessonsOn = (day: DayRec) => day.eff.filter((e) => target.matches(e, day.date, range.book));
    const usual = new Set(range.days.flatMap(lessonsOn).map((e) => range.book.periods.get(e.periodId)?.templateId ?? '').filter(Boolean));
    for (const day of range.days) {
      const out = merged.get(day.date)!;
      // The timetable that runs on the day says whether it is a school day. Only when none runs do the setups themselves decide.
      if (!day.version) {
        if (!out.versionId) out.isSchoolDay = out.isSchoolDay || day.isSchoolDay;
        continue;
      }
      out.isSchoolDay = out.versionId ? out.isSchoolDay || day.isSchoolDay : day.isSchoolDay;
      out.versionId = out.versionId ?? day.version._id;
      out.versionName = out.versionName ?? day.version.versionName;
      const mine = lessonsOn(day);
      const items = mine.map((e) => itemOf(range.book, day.date, day.version!, e, range.absences, options.hideRooms));
      out.items.push(...items);
      if (day.isSchoolDay) out.periods.push(...periodsOf(range.book, templatesOf(range, target, day, mine, usual)));
      if ((target.kind === 'employee' || target.kind === 'space') && day.isSchoolDay) out.free = freeSlots(range.book, plan, items);
    }
  }
  if (!label && target.kind === 'student') label = 'Student';
  for (const day of merged.values()) {
    day.items.sort((a, b) => a.startMin - b.startMin || a.entryId.localeCompare(b.entryId));
    day.periods.sort((a, b) => a.startMin - b.startMin || a.periodCode.localeCompare(b.periodCode));
  }
  return { from, to, target: { kind: target.kind, id: target.id, label }, planId: plans.length === 1 ? plans[0]!._id : null, days: [...merged.values()] };
}

// ───────────────────────────────────────────────────────────── for other modules

export interface DayLesson extends EffectiveItemDTO {
  planId: string;
  /** False when the lesson was cancelled or joined another lesson on this date. */
  held: boolean;
  joinedInto: string | null;
  /** The teachers the published timetable named, before substitutes. */
  scheduledTeacherIds: string[];
  /** Teaching Group lessons: the sections the group draws from, and its class. */
  groupSectionPool: string[];
  groupClassOfferingId: string | null;
}

export interface DayLessons {
  planId: string | null;
  /** The plan's school days, or null when the campus has no timetable plan for the date. */
  operatingDays: TimetablePlanDoc['operatingDays'] | null;
  /** A published timetable runs on this date. */
  published: boolean;
  isSchoolDay: boolean;
  lessons: DayLesson[];
}

/**
 * The only way other modules (Attendance, Homework, Communication) read the schedule. Do not rebuild versions and overrides yourself. Store
 * `timetableEntryId` and `date` and ask here what was on.
 */
export const timetableService = {
  /** What is on, for a section, teacher, room, student or group, on one date or up to 31 days. */
  getEffectiveSchedule: (ctx: ServiceContext, query: EffectiveQuery) => readEffective(ctx, query, { trusted: true }),

  /** One lesson as it is on a date, or null when the weekly lesson does not fall on that date. */
  async getEntryContext(ctx: ServiceContext, entryId: string, date: string): Promise<EffectiveItemDTO | null> {
    const { TimetableEntry } = await import('../models');
    const entry = await TimetableEntry.findOne({ _id: entryId, tenantId: ctx.tenantId }).select('planId versionId weekday').lean<{ planId: string; versionId: string; weekday: string }>();
    if (!entry || entry.weekday !== weekdayOf(date)) return null;
    const plan = await TimetablePlan.findOne({ _id: entry.planId, tenantId: ctx.tenantId }).lean<TimetablePlanDoc>();
    if (!plan) return null;
    const range = await readRange(ctx, plan, date, date);
    const day = range.days[0]!;
    if (!day.version || day.version._id !== entry.versionId) return null;
    const rec = day.eff.find((e) => e.id === entryId || e.origin.id === entryId);
    return rec ? itemOf(range.book, date, day.version, rec, range.absences) : null;
  },

  /**
   * Every lesson of one campus + session on a date, held or not, with the teachers the published timetable named before any one-day
   * change. A lesson that was cancelled or joined another one is `held: false`. Attendance builds its period registers from this.
   */
  async getDayLessons(ctx: ServiceContext, where: { locationId: string; academicSessionId: string; date: string }): Promise<DayLessons> {
    const plans = await plansOverlapping(ctx, where.date, where.date, { locationId: where.locationId, academicSessionId: where.academicSessionId });
    const main = plans.length > 1 ? await setupOn(ctx, where, where.date) : (plans[0] ?? null);
    const out: DayLessons = { planId: main?._id ?? null, operatingDays: main?.operatingDays ?? null, published: false, isSchoolDay: false, lessons: [] };
    for (const plan of plans) {
      const range = await readRange(ctx, plan, where.date, where.date);
      const day = range.days[0]!;
      if (!day.version) continue;
      out.published = true;
      out.isSchoolDay = out.isSchoolDay || day.isSchoolDay;
      for (const e of day.eff) {
        const group = e.groupId ? range.book.groupDocs.get(e.groupId) : undefined;
        out.lessons.push({
          ...itemOf(range.book, where.date, day.version, e, range.absences),
          planId: plan._id,
          held: !e.cancelled && e.state !== 'CANCELLED',
          joinedInto: e.joinedInto,
          scheduledTeacherIds: e.origin.teachers.map((t) => t.employeeId),
          groupSectionPool: group?.sectionPool ?? [],
          groupClassOfferingId: group?.classOfferingId ?? null,
        });
      }
    }
    out.lessons.sort((a, b) => a.startMin - b.startMin || a.entryId.localeCompare(b.entryId));
    return out;
  },

  /** The campus and session a lesson belongs to, or null for an id that does not exist in this school. */
  async getEntryCampus(ctx: ServiceContext, entryId: string): Promise<{ locationId: string; academicSessionId: string } | null> {
    const { TimetableEntry } = await import('../models');
    const entry = await TimetableEntry.findOne({ _id: entryId, tenantId: ctx.tenantId }).select('planId').lean<{ planId: string }>();
    const plan = entry ? await TimetablePlan.findOne({ _id: entry.planId, tenantId: ctx.tenantId }).select('locationId academicSessionId').lean<{ locationId: string; academicSessionId: string }>() : null;
    return plan ? { locationId: plan.locationId, academicSessionId: plan.academicSessionId } : null;
  },

  /** The school days of a campus in a session: the ones its timetable ran on, or the days in School Setup when there is no timetable. */
  async getSchoolDays(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<TimetablePlanDoc['operatingDays']> {
    const plan = await setupOn(ctx, { locationId, academicSessionId }, await todayFor(ctx));
    return plan?.operatingDays.length ? plan.operatingDays : campusSchoolDays(ctx, locationId);
  },

  /** Whether a published timetable exists for the campus and session. */
  async hasPublished(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<boolean> {
    const plans = await TimetablePlan.find({ tenantId: ctx.tenantId, locationId, academicSessionId, status: { $ne: 'ARCHIVED' } }).select('_id').lean<{ _id: string }[]>();
    return plans.length > 0 && Boolean(await TimetableVersion.exists({ tenantId: ctx.tenantId, planId: { $in: plans.map((p) => p._id) }, status: 'PUBLISHED' }));
  },

  /** The students in a Teaching Group today. */
  async getGroupMembers(ctx: ServiceContext, groupId: string): Promise<string[]> {
    const group = await TeachingGroup.findOne({ _id: groupId, tenantId: ctx.tenantId }).select('planId').lean<{ planId: string }>();
    const plan = group ? await TimetablePlan.findOne({ _id: group.planId, tenantId: ctx.tenantId }).lean<TimetablePlanDoc>() : null;
    if (!plan) return [];
    return [...((await loadGroupFacts(ctx, plan)).get(groupId)?.members ?? [])];
  },

  /** Was this period of this section taught on that date? False when it was cancelled or there was no lesson. */
  async isClassHeld(ctx: ServiceContext, sectionId: string, periodId: string, date: string): Promise<boolean> {
    const schedule = await readEffective(ctx, { sectionId, date }, { trusted: true });
    return schedule.days[0]!.items.some((i) => i.periodId === periodId && i.state !== 'CANCELLED');
  },
};
