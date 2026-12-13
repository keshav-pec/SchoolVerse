import type { AttendanceStatsDTO, DayStatusDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { StudentEnrollment, StudentSectionAssignment } from '../students/student.models';
import { checkSchoolDay, loadSession, policyOn } from './context';
import { DailySummary, type DailySummaryDoc } from './models';

/**
 * The only way other modules read attendance. It returns evidence (days, counts, the rules version) and never an exam decision such as
 * "can sit the exam": the computer suggests, people decide. Missing is never an absence.
 */

const onDate = (date: string) => ({ effectiveFrom: { $lte: date }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: date } }] });

export const attendanceService = {
  /** One student's official result for one day, or why there is none ("Not submitted" is not an absence). */
  async getDayStatus(ctx: ServiceContext, studentId: string, date: string): Promise<DayStatusDTO> {
    const summary = await DailySummary.findOne({ tenantId: ctx.tenantId, studentId, date }).lean<DailySummaryDoc>();
    if (summary) return { studentId, date, state: 'RECORDED', status: summary.status, attended: summary.eligible > 0 ? summary.attended / summary.eligible : null, policyId: summary.policyId };
    const placement = await StudentSectionAssignment.findOne({ tenantId: ctx.tenantId, studentId, cancelledAt: null, ...onDate(date) }).select('enrollmentId sectionId').lean<{ enrollmentId: string }>();
    const enrollment = placement ? await StudentEnrollment.findOne({ tenantId: ctx.tenantId, _id: placement.enrollmentId, state: { $ne: 'CANCELLED' }, ...onDate(date) }).select('locationId academicSessionId').lean<{ locationId: string; academicSessionId: string }>() : null;
    if (!enrollment) return { studentId, date, state: 'NOT_ENROLLED', status: null, attended: null, policyId: null };
    const policy = await policyOn(ctx, enrollment.locationId, enrollment.academicSessionId, date);
    const open = policy ? (await checkSchoolDay(ctx, policy, await loadSession(ctx, enrollment.academicSessionId), date)).ok : false;
    return { studentId, date, state: open ? 'NOT_SUBMITTED' : 'NO_SCHOOL', status: null, attended: null, policyId: policy?._id ?? null };
  },

  /** Recorded days of a student between two dates: "X of Y", and the percent (null = N/A when nothing counts yet). */
  async getStudentSummary(ctx: ServiceContext, studentId: string, from: string, to: string): Promise<{ studentId: string; from: string; to: string; attended: number; eligible: number; percent: number | null }> {
    const rows = await DailySummary.find({ tenantId: ctx.tenantId, studentId, date: { $gte: from, $lte: to } }).select('mode eligible attended').lean<Pick<DailySummaryDoc, 'mode' | 'eligible' | 'attended'>[]>();
    const eligible = rows.reduce((n, r) => n + r.eligible, 0);
    const attended = rows.reduce((n, r) => n + r.attended, 0);
    return { studentId, from, to, attended, eligible, percent: eligible > 0 ? Math.round((attended / eligible) * 10_000) / 100 : null };
  },

  /**
   * The full official numbers for a session (default the current one): "X of Y", percent or N/A, how complete it is, the rules versions
   * and the shortage state with the line behind it. Evidence for people (Exams, report cards); it never says "may sit the exam".
   */
  async getStudentStats(ctx: ServiceContext, studentId: string, options: { academicSessionId?: string; from?: string; to?: string } = {}): Promise<AttendanceStatsDTO | null> {
    const { studentStatsFor } = await import('./stats.service');
    return studentStatsFor(ctx, studentId, options);
  },

  /** The same numbers for many students of one campus and session at once (Exams shows them on a student list). Evidence only. */
  async getStatsForStudents(ctx: ServiceContext, input: { locationId: string; academicSessionId: string; studentIds: string[]; from?: string; to?: string }): Promise<Map<string, AttendanceStatsDTO>> {
    if (input.studentIds.length === 0) return new Map();
    const [{ campusCalendar }, { statsForStudents }, { clockOf }] = await Promise.all([import('./expected'), import('./stats.service'), import('./context')]);
    const cal = await campusCalendar(ctx, input.locationId, input.academicSessionId);
    const { today } = await clockOf(ctx);
    const rows = await statsForStudents(ctx, cal, input.studentIds, input.from ?? cal.session.startDate, input.to ?? today, today);
    return new Map([...rows].map(([id, row]) => [id, row.stats]));
  },
};
