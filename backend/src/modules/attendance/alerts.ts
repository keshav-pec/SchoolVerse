import type { ClientSession } from 'mongoose';
import type { AttendanceMode, AttendanceStatus, RegisterKind } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { emitAttendanceEvent, minutesOf, type SchoolClock } from './context';
import { AttendanceAlert, AttendanceMark, type AlertDoc, type AttendancePolicyDoc } from './models';

/**
 * Parent alerts. Only a SUBMITTED absence (or a late, when the rules include it) makes an alert decision: a draft, a missing register or a
 * cancelled lesson never does, because nothing is submitted. One decision per student per day, never one per lesson:
 *
 *   QUEUED       Communication sends it from the rules' "send after" time on the day (an outbox event; delivery is not Attendance's job)
 *   SUPPRESSED   alerts are off in the rules, or the register was for an earlier day
 *   CORRECTED    a correction took the absence away: exactly one `attendance.alert.corrected` event, so the parent hears about it once
 *
 * A failed message never touches attendance: nothing here reads delivery back.
 */

/** The register kind that counts for the day: the roll call, or lessons when every lesson is marked. */
export const officialKind = (mode: AttendanceMode): RegisterKind => (mode === 'PERIOD' ? 'PERIOD' : 'DAILY');

const alertWorthy = (status: AttendanceStatus, policy: AttendancePolicyDoc) => status === 'ABSENT' || (status === 'LATE' && policy.parentAlerts.includeLate);

/** Called inside the submit (or correction) transaction for the students whose official mark may need an alert. */
export async function decideAlerts(
  ctx: ServiceContext,
  db: ClientSession,
  input: { schoolId: string; registerId: string; kind: RegisterKind; date: string; locationId: string; policy: AttendancePolicyDoc; marks: { studentId: string; status: AttendanceStatus }[]; clock: SchoolClock },
): Promise<number> {
  if (input.kind !== officialKind(input.policy.mode)) return 0;
  let made = 0;
  for (const m of input.marks.filter((x) => alertWorthy(x.status, input.policy))) {
    // One per student per day: another lesson already decided it. (Checked, not caught: a duplicate key aborts the transaction.)
    if (await AttendanceAlert.exists({ tenantId: ctx.tenantId, studentId: m.studentId, date: input.date }).session(db)) continue;
    const reason = !input.policy.parentAlerts.enabled ? 'ALERTS_OFF' : input.date < input.clock.today ? 'OLD_DAY' : null;
    const [doc] = await AttendanceAlert.create(
      [{ tenantId: ctx.tenantId, schoolId: input.schoolId, locationId: input.locationId, studentId: m.studentId, date: input.date, registerId: input.registerId, markStatus: m.status, status: reason ? 'SUPPRESSED' : 'QUEUED', reason, sendAfter: input.policy.parentAlerts.sendAfter }],
      { session: db },
    );
    if (!reason) {
      await emitAttendanceEvent(db, ctx.tenantId, 'attendance.alert.queued', { alertId: doc!._id, studentId: m.studentId, date: input.date, status: m.status, sendAfter: input.policy.parentAlerts.sendAfter });
      made += 1;
    }
  }
  return made;
}

/**
 * After a correction: when the student has no alert-worthy official mark left that day, a queued alert becomes CORRECTED with one event
 * (whether or not the message already went: Communication cancels it or sends a correction). A new absence from a correction gets its
 * own decision. Returns true when a correction event was written.
 */
export async function afterCorrection(
  ctx: ServiceContext,
  db: ClientSession,
  input: { schoolId: string; registerId: string; kind: RegisterKind; date: string; locationId: string; studentId: string; from: AttendanceStatus; to: AttendanceStatus; policy: AttendancePolicyDoc; clock: SchoolClock },
): Promise<boolean> {
  if (input.kind !== officialKind(input.policy.mode)) return false;
  const alert = await AttendanceAlert.findOne({ tenantId: ctx.tenantId, studentId: input.studentId, date: input.date }).session(db).lean<AlertDoc>();
  if (alertWorthy(input.to, input.policy)) {
    if (!alert) await decideAlerts(ctx, db, { ...input, marks: [{ studentId: input.studentId, status: input.to }] });
    return false;
  }
  if (!alert || alert.status !== 'QUEUED') return false;
  const others = await AttendanceMark.find({ tenantId: ctx.tenantId, studentId: input.studentId, date: input.date, kind: input.kind }).session(db).select('status').lean<{ status: AttendanceStatus }[]>();
  if (others.some((m) => alertWorthy(m.status, input.policy))) return false;
  const res = await AttendanceAlert.updateOne({ _id: alert._id, tenantId: ctx.tenantId, status: 'QUEUED' }, { $set: { status: 'CORRECTED', correctedAt: new Date() } }, { session: db });
  if (res.modifiedCount !== 1) return false;
  const alreadyDue = input.date < input.clock.today || input.clock.nowMin >= minutesOf(alert.sendAfter);
  await emitAttendanceEvent(db, ctx.tenantId, 'attendance.alert.corrected', { alertId: alert._id, studentId: input.studentId, date: input.date, from: input.from, to: input.to, alreadyDue });
  return true;
}
