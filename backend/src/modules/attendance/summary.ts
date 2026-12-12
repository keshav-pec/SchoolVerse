import type { ClientSession } from 'mongoose';
import type { AttendanceStatus, DayStatus, StatusWeights } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { AttendanceMark, AttendancePolicy, AttendanceRegister, DailySummary, type AttendanceMarkDoc, type AttendancePolicyDoc, type AttendanceRegisterDoc } from './models';

/**
 * The official result of a day, one row per student, rebuilt from SUBMITTED (or locked) registers only. A draft or a missing register
 * changes nothing: "missing is not absent".
 *
 *   Daily and Hybrid   the daily roll call is the day. Lessons in Hybrid add subject detail only and never change the day.
 *   Period             the lessons held that day: eligible = lessons that count, attended = their weights added up.
 */

const weightOf = (weights: StatusWeights, status: AttendanceStatus) => weights[status] ?? null;

function dayOf(marks: AttendanceMarkDoc[], weights: StatusWeights): { status: DayStatus; eligible: number; attended: number } {
  const counted = marks.filter((m) => weightOf(weights, m.status) !== null);
  const statuses = new Set(marks.map((m) => m.status));
  const status: DayStatus = statuses.size === 1 ? marks[0]!.status : 'PARTIAL';
  return { status, eligible: counted.length, attended: counted.reduce((n, m) => n + (weightOf(weights, m.status) ?? 0), 0) };
}

/** Rebuilds the Day Summaries of some students on one date, inside the caller's transaction. */
export async function rebuildDays(ctx: ServiceContext, schoolId: string, studentIds: string[], date: string, db: ClientSession) {
  if (studentIds.length === 0) return;
  const registers = await AttendanceRegister.find({ tenantId: ctx.tenantId, date, status: { $ne: 'DRAFT' }, 'rosterSnapshot.studentId': { $in: studentIds } }).session(db).lean<AttendanceRegisterDoc[]>();
  const policies = new Map((await AttendancePolicy.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(registers.map((r) => r.policyId))] } }).session(db).lean<AttendancePolicyDoc[]>()).map((p) => [p._id, p]));
  const marks = await AttendanceMark.find({ tenantId: ctx.tenantId, date, studentId: { $in: studentIds }, registerId: { $in: registers.map((r) => r._id) } }).session(db).lean<AttendanceMarkDoc[]>();
  const registerOf = new Map(registers.map((r) => [r._id, r]));

  for (const studentId of studentIds) {
    const mine = marks.filter((m) => m.studentId === studentId);
    const daily = mine.filter((m) => m.kind === 'DAILY');
    const anchor = registerOf.get((daily[0] ?? mine[0])?.registerId ?? '');
    const policy = anchor ? policies.get(anchor.policyId) : undefined;
    // Daily and Hybrid read the roll call only; Period reads the lessons.
    const used = !anchor || !policy ? [] : policy.mode === 'PERIOD' ? mine.filter((m) => m.kind === 'PERIOD') : daily;
    if (used.length === 0 || !anchor || !policy) {
      await DailySummary.deleteOne({ tenantId: ctx.tenantId, studentId, date }, { session: db });
      continue;
    }
    const day = dayOf(used, policy.weights);
    await DailySummary.updateOne(
      { tenantId: ctx.tenantId, studentId, date },
      {
        $set: {
          schoolId,
          locationId: anchor.locationId,
          academicSessionId: anchor.academicSessionId,
          classOfferingId: anchor.classOfferingId,
          sectionOfferingId: used[0]!.sectionOfferingId,
          mode: policy.mode,
          ...day,
          registerIds: [...new Set(used.map((m) => m.registerId))],
          policyId: policy._id,
        },
      },
      { upsert: true, session: db },
    );
  }
}
