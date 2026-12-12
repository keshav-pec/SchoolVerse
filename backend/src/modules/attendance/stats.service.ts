import {
  DEFAULT_ATTENDANCE_SETTINGS,
  type AttendanceStatsDTO,
  type CalendarDayDTO,
  type ParentAttendanceChildDTO,
  type ParentAttendanceSummaryDTO,
  type ParentDayDTO,
  type StudentAttendanceQuery,
  type StudentAttendanceSummaryDTO,
  type StudentTimelineDTO,
  type SubjectStatsDTO,
} from '@shared';
import { addDays } from '../../core/dates';
import { AppError } from '../../core/errors';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { assertFacultyCanSeeStudent } from '../students/access';
import { studentService } from '../students/context.service';
import { assertParentCanAccess, assertParentRole, parentLinksFor } from '../students/parent-access';
import { officialKind } from './alerts';
import { attendanceService } from './attendanceService';
import { percentOf, shortageOf, statsText, weightOf } from './calc';
import { assertCampus, attendanceScope, clockOf } from './context';
import { campusCalendar, datesFrom, placedOn, placementsIn, type CampusCalendar, type PlacementSpan } from './expected';
import { AttendanceMark, AttendanceRegister, DailySummary, LeaveRequest, type AttendanceMarkDoc, type DailySummaryDoc } from './models';
import { registerLabels, studentNames, subjectName } from './names';

/**
 * The official numbers, worked out from Day Summaries only (submitted registers and approved corrections). Every result carries
 * "X of Y", the rules versions behind it and how complete it is: with days not in yet it shows the percentage of the days that ARE in
 * and says so, never a quietly higher number. No eligible days = N/A (null), never 0% or 100%.
 *
 *   Daily and Hybrid  days (a half day counts as a half, Excused leaves the total by default)
 *   Period            lessons held
 *   Hybrid            days, plus a separate number per subject from the lessons
 */

export interface StudentStats {
  stats: AttendanceStatsDTO;
  classOfferingId: string | null;
}

/** Numbers for many students of one campus + session in a few queries (reports and the shortage list use this). */
export async function statsForStudents(ctx: ServiceContext, cal: CampusCalendar, studentIds: string[], from: string, to: string, today: string): Promise<Map<string, StudentStats>> {
  const end = [to, today, cal.session.endDate].sort()[0]!;
  const start = from < cal.session.startDate ? cal.session.startDate : from;
  const out = new Map<string, StudentStats>();
  if (studentIds.length === 0) return out;
  const [summaries, spansAll] = await Promise.all([
    end < start ? [] : DailySummary.find({ tenantId: ctx.tenantId, studentId: { $in: studentIds }, academicSessionId: cal.academicSessionId, date: { $gte: start, $lte: end } }).lean<DailySummaryDoc[]>(),
    end < start ? [] : placementsIn(ctx, { studentIds }, start, end),
  ]);
  const spans = spansAll.filter((p) => p.locationId === cal.locationId && p.academicSessionId === cal.academicSessionId);
  const counted = end < start ? [] : datesFrom(start, end).filter((d) => { const day = cal.day(d); return day.ok && day.policy !== null; });
  const policy = cal.policyOn(end) ?? cal.policies.at(-1) ?? null;
  const versionOf = new Map(cal.policies.map((p) => [p._id, p.versionNumber]));
  for (const studentId of studentIds) {
    const mine = summaries.filter((s) => s.studentId === studentId);
    const placed = spans.filter((p) => p.studentId === studentId);
    const expected = new Set(counted.filter((d) => placed.some((p) => placedOn(p, d))));
    const recorded = mine.filter((s) => expected.has(s.date)).length;
    const attended = mine.reduce((n, s) => n + s.attended, 0);
    const eligible = mine.reduce((n, s) => n + s.eligible, 0);
    const lastSpan = [...placed].sort((a, b) => a.from.localeCompare(b.from)).at(-1);
    const classOfferingId = lastSpan?.classOfferingId ?? mine.at(-1)?.classOfferingId ?? null;
    const rules = policy ?? DEFAULT_ATTENDANCE_SETTINGS;
    const line = rules.classShortage.find((c) => c.classOfferingId === classOfferingId)?.percent ?? rules.shortagePercent;
    const unit = policy?.mode === 'PERIOD' ? 'LESSONS' : 'DAYS';
    const missing = expected.size - recorded;
    out.set(studentId, {
      classOfferingId,
      stats: {
        from: start,
        to: end,
        unit,
        attended,
        eligible,
        percent: percentOf(attended, eligible),
        text: statsText(attended, eligible, unit),
        daysExpected: expected.size,
        daysRecorded: recorded,
        complete: missing <= 0,
        warning: missing > 0 ? `${missing} school day${missing === 1 ? ' has' : 's have'} no attendance yet. The percentage counts only the days that are in.` : null,
        policyVersions: [...new Set(mine.map((s) => versionOf.get(s.policyId)).filter((v): v is number => v !== undefined))].sort((a, b) => a - b),
        shortage: shortageOf(attended, eligible, { line, margin: rules.approachingMargin, minDays: rules.minDaysForShortage }),
      },
    });
  }
  return out;
}

// ───────────────────────────────────────────────────────────── days for a calendar or a timeline

/** Each date as the family or the office sees it: the official status, Not submitted, No school, Not in the class, or still to come. */
export async function calendarDays(ctx: ServiceContext, cal: CampusCalendar, studentId: string, dates: string[], today: string): Promise<CalendarDayDTO[]> {
  if (dates.length === 0) return [];
  const [from, to] = [dates[0]!, dates.at(-1)!];
  const [summaries, spans, marks, leave] = await Promise.all([
    DailySummary.find({ tenantId: ctx.tenantId, studentId, date: { $gte: from, $lte: to } }).lean<DailySummaryDoc[]>(),
    placementsIn(ctx, { studentIds: [studentId] }, from, to),
    AttendanceMark.find({ tenantId: ctx.tenantId, studentId, date: { $gte: from, $lte: to }, status: { $ne: 'PRESENT' } }).select('date kind status reason').lean<Pick<AttendanceMarkDoc, 'date' | 'kind' | 'status' | 'reason'>[]>(),
    LeaveRequest.find({ tenantId: ctx.tenantId, studentId, status: { $in: ['APPROVED', 'PARTLY_APPROVED'] }, approvedDates: { $gte: from, $lte: to } }).select('approvedDates').lean<{ approvedDates: string[] }[]>(),
  ]);
  const onLeave = new Set(leave.flatMap((l) => l.approvedDates));
  return dates.map((date) => {
    const summary = summaries.find((s) => s.date === date);
    const kind = officialKind(cal.policyOn(date)?.mode ?? 'DAILY');
    const reason = marks.find((m) => m.date === date && m.kind === kind && m.reason)?.reason ?? null;
    let state: CalendarDayDTO['state'];
    if (summary) state = summary.status;
    else if (date > today) state = 'FUTURE';
    else if (!spans.some((p: PlacementSpan) => placedOn(p, date))) state = 'NOT_ENROLLED';
    else {
      const day = cal.day(date);
      state = day.ok && day.policy ? 'NOT_SUBMITTED' : 'NO_SCHOOL';
    }
    return { date, state, reason: summary ? reason : null, onLeave: onLeave.has(date) };
  });
}

/** The last `n` school days up to a date, newest first. */
function lastSchoolDays(cal: CampusCalendar, to: string, n: number): string[] {
  const out: string[] = [];
  for (let d = to; d >= cal.session.startDate && out.length < n; d = addDays(d, -1)) if (cal.day(d).ok) out.push(d);
  return out;
}

// ───────────────────────────────────────────────────────────── one student, for the office and teachers

async function placeOf(ctx: ServiceContext, studentId: string, academicSessionId?: string) {
  const c = await studentService.getStudentContext(ctx, { studentId, ...(academicSessionId ? { academicSessionId } : {}) });
  return { name: (await studentNames(ctx, [studentId])).get(studentId) ?? 'Student', locationId: c.locationId, academicSessionId: c.academicSessionId, classLabel: c.classSection?.label ?? null };
}

/** Office staff with reports or "mark any class" see their campuses; a teacher sees only students of their own classes. Anything else is 404. */
async function assertStaffCanSee(ctx: ServiceContext, studentId: string, locationId: string | null) {
  if (can(ctx, 'attendance:report:view') || can(ctx, 'attendance:mark_any')) {
    if (!locationId) throw AppError.notFound('Student not found.');
    await assertCampus(ctx, await attendanceScope(ctx, (await clockOf(ctx)).today), locationId, 'student_attendance', studentId, 'Student not found.');
    return;
  }
  if (ctx.role === 'FACULTY') {
    await assertFacultyCanSeeStudent(ctx, studentId);
    return;
  }
  throw AppError.notFound('Student not found.');
}

async function rangeFor(ctx: ServiceContext, studentId: string, query: StudentAttendanceQuery) {
  const place = await placeOf(ctx, studentId, query.academicSessionId);
  await assertStaffCanSee(ctx, studentId, place.locationId);
  if (!place.locationId || !place.academicSessionId) return { place, cal: null, from: '', to: '', today: (await clockOf(ctx)).today };
  const cal = await campusCalendar(ctx, place.locationId, place.academicSessionId);
  const { today } = await clockOf(ctx);
  const to = [query.to ?? today, cal.session.endDate, today].sort()[0]!;
  return { place, cal, from: query.from ?? cal.session.startDate, to, today };
}

const NO_STATS = (today: string): AttendanceStatsDTO => ({
  from: today, to: today, unit: 'DAYS', attended: 0, eligible: 0, percent: null, text: 'No attendance yet', daysExpected: 0, daysRecorded: 0, complete: true, warning: null, policyVersions: [],
  shortage: shortageOf(0, 0, { line: DEFAULT_ATTENDANCE_SETTINGS.shortagePercent, margin: DEFAULT_ATTENDANCE_SETTINGS.approachingMargin, minDays: DEFAULT_ATTENDANCE_SETTINGS.minDaysForShortage }),
});

/** Per subject, from the lessons marked in the range (Period and Hybrid). */
async function subjectStats(ctx: ServiceContext, cal: CampusCalendar, studentId: string, from: string, to: string): Promise<SubjectStatsDTO[]> {
  const marks = await AttendanceMark.find({ tenantId: ctx.tenantId, studentId, kind: 'PERIOD', date: { $gte: from, $lte: to }, subjectOfferingId: { $ne: null } }).select('date status subjectOfferingId').lean<Pick<AttendanceMarkDoc, 'date' | 'status' | 'subjectOfferingId'>[]>();
  const bySubject = new Map<string, { attended: number; eligible: number }>();
  for (const m of marks) {
    const policy = cal.policyOn(m.date);
    const w = policy ? weightOf(policy.weights, m.status) : null;
    if (w === null) continue;
    const row = bySubject.get(m.subjectOfferingId!) ?? { attended: 0, eligible: 0 };
    row.attended += w;
    row.eligible += 1;
    bySubject.set(m.subjectOfferingId!, row);
  }
  const out: SubjectStatsDTO[] = [];
  for (const [id, row] of bySubject) out.push({ subjectOfferingId: id, subjectName: (await subjectName(ctx, id)) ?? 'Subject', ...row, percent: percentOf(row.attended, row.eligible) });
  return out.sort((a, b) => a.subjectName.localeCompare(b.subjectName));
}

export async function studentSummary(ctx: ServiceContext, studentId: string, query: StudentAttendanceQuery): Promise<StudentAttendanceSummaryDTO> {
  const { place, cal, from, to, today } = await rangeFor(ctx, studentId, query);
  const base = { studentId, studentName: place.name, classLabel: place.classLabel, locationId: place.locationId, academicSessionId: place.academicSessionId };
  if (!cal) return { ...base, mode: null, stats: NO_STATS(today), subjects: [], recent: [] };
  const stats = (await statsForStudents(ctx, cal, [studentId], from, to, today)).get(studentId)!.stats;
  const mode = (cal.policyOn(to) ?? cal.policies.at(-1))?.mode ?? null;
  const recent = await calendarDays(ctx, cal, studentId, lastSchoolDays(cal, to, 10).reverse(), today);
  return { ...base, mode, stats, subjects: mode && mode !== 'DAILY' ? await subjectStats(ctx, cal, studentId, from, to) : [], recent: recent.reverse() };
}

/** Day by day with every mark behind it (lessons too). Free-text notes and medical reasons only with `attendance:sensitive_reason:view`. */
export async function studentTimeline(ctx: ServiceContext, studentId: string, query: StudentAttendanceQuery): Promise<StudentTimelineDTO> {
  const { cal, from, to, today } = await rangeFor(ctx, studentId, query);
  if (!cal) return { studentId, from: today, to: today, days: [] };
  const start = from < addDays(to, -92) ? addDays(to, -92) : from;
  const dates = datesFrom(start, to);
  const days = await calendarDays(ctx, cal, studentId, dates, today);
  const [summaries, marks] = await Promise.all([
    DailySummary.find({ tenantId: ctx.tenantId, studentId, date: { $gte: start, $lte: to } }).select('date attended eligible').lean<Pick<DailySummaryDoc, 'date' | 'attended' | 'eligible'>[]>(),
    AttendanceMark.find({ tenantId: ctx.tenantId, studentId, date: { $gte: start, $lte: to } }).lean<AttendanceMarkDoc[]>(),
  ]);
  const registers = await AttendanceRegister.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(marks.map((m) => m.registerId))] } }).select('sectionOfferingIds subjectOfferingId periodId').lean<{ _id: string; sectionOfferingIds: string[]; subjectOfferingId: string | null }[]>();
  const labels = await registerLabels(ctx, registers);
  const sensitive = can(ctx, 'attendance:sensitive_reason:view');
  return {
    studentId,
    from: start,
    to,
    days: days
      .filter((d) => d.state !== 'NO_SCHOOL' && d.state !== 'NOT_ENROLLED')
      .reverse()
      .map((d) => {
        const s = summaries.find((x) => x.date === d.date);
        return {
          ...d,
          reason: sensitive || d.reason !== 'MEDICAL' ? d.reason : null,
          attended: s?.attended ?? null,
          eligible: s?.eligible ?? null,
          marks: marks
            .filter((m) => m.date === d.date)
            .map((m) => ({ registerId: m.registerId, kind: m.kind, subjectName: labels.get(m.registerId)?.subjectName ?? null, periodName: null, status: m.status, reason: sensitive || m.reason !== 'MEDICAL' ? m.reason : null, note: sensitive ? m.note : null, revision: m.revision })),
        };
      }),
  };
}

/** For other modules (no caller checks): a student's official numbers for a session, or null when they are not enrolled in one. */
export async function studentStatsFor(ctx: ServiceContext, studentId: string, query: StudentAttendanceQuery): Promise<AttendanceStatsDTO | null> {
  const c = await studentService.getStudentContext(ctx, { studentId, ...(query.academicSessionId ? { academicSessionId: query.academicSessionId } : {}) });
  if (!c.locationId || !c.academicSessionId) return null;
  const cal = await campusCalendar(ctx, c.locationId, c.academicSessionId);
  const { today } = await clockOf(ctx);
  return (await statsForStudents(ctx, cal, [studentId], query.from ?? cal.session.startDate, query.to ?? today, today)).get(studentId)!.stats;
}

// ───────────────────────────────────────────────────────────── parents

async function parentDay(ctx: ServiceContext, studentId: string, date: string): Promise<ParentDayDTO> {
  const day = await attendanceService.getDayStatus(ctx, studentId, date);
  let updatedAt: string | null = null;
  if (day.state === 'RECORDED') {
    const marks = await AttendanceMark.find({ tenantId: ctx.tenantId, studentId, date }).select('markedAt').lean<{ markedAt: Date }[]>();
    updatedAt = marks.map((m) => m.markedAt).sort((a, b) => b.getTime() - a.getTime())[0]?.toISOString() ?? null;
  }
  return { date, state: day.state, status: day.status, updatedAt };
}

/** The parent's children who may be seen (academics allowed), each with today's status. */
export async function parentChildren(ctx: ServiceContext): Promise<ParentAttendanceChildDTO[]> {
  assertParentRole(ctx);
  const found = await parentLinksFor(ctx, 'ACADEMICS');
  const ids = [...new Set((found?.links ?? []).map((l) => l.studentId))];
  const { today } = await clockOf(ctx);
  const names = await studentNames(ctx, ids);
  const out: ParentAttendanceChildDTO[] = [];
  for (const studentId of ids) {
    const c = await studentService.getStudentContext(ctx, { studentId }).catch(() => null);
    out.push({ studentId, studentName: names.get(studentId) ?? 'Student', classLabel: c?.classSection?.label ?? null, today: await parentDay(ctx, studentId, today) });
  }
  return out.sort((a, b) => a.studentName.localeCompare(b.studentName));
}

/** Today, one month as a calendar (default this month), the year so far as "X of Y" and percent (or N/A), and leave still waiting. */
export async function parentChildSummary(ctx: ServiceContext, studentId: string, month?: string): Promise<ParentAttendanceSummaryDTO> {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  const { today } = await clockOf(ctx);
  const c = await studentService.getStudentContext(ctx, { studentId });
  const name = (await studentNames(ctx, [studentId])).get(studentId) ?? 'Student';
  const m = month ?? today.slice(0, 7);
  const monthDates = datesFrom(`${m}-01`, addDays(`${addDays(`${m}-28`, 4).slice(0, 7)}-01`, -1));
  const base = { studentId, studentName: name, classLabel: c.classSection?.label ?? null, today: await parentDay(ctx, studentId, today), month: m };
  const pendingLeave = await LeaveRequest.countDocuments({ tenantId: ctx.tenantId, studentId, status: 'PENDING' });
  if (!c.locationId || !c.academicSessionId) return { ...base, calendar: [], stats: NO_STATS(today), pendingLeave };
  const cal = await campusCalendar(ctx, c.locationId, c.academicSessionId);
  const [calendar, stats] = await Promise.all([calendarDays(ctx, cal, studentId, monthDates, today), statsForStudents(ctx, cal, [studentId], cal.session.startDate, today, today)]);
  return { ...base, calendar, stats: stats.get(studentId)!.stats, pendingLeave };
}
