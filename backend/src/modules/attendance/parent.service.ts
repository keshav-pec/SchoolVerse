import type { CreateDisputeData, DisputeDTO } from '@shared';
import { addDays } from '../../core/dates';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { assertParentCanAccess, assertParentRole } from '../students/parent-access';
import { clockOf, emitAttendanceEvent, recordAttendanceAudit, requireSchool } from './context';
import { disputeDTOs } from './correction.service';
import { DailySummary, Dispute, type DailySummaryDoc, type DisputeDoc } from './models';

/**
 * A parent's "Report An Error": ask the school to check one day. It never edits a mark. The school accepts it (it becomes a correction
 * request an approver decides) or declines it with a message. One open request per child per day; only days the school has submitted,
 * up to 30 days back.
 */

const BACK_DAYS = 30;

export async function createDispute(ctx: ServiceContext, studentId: string, data: CreateDisputeData): Promise<DisputeDTO> {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  const { today } = await clockOf(ctx);
  if (data.date > today) throw new AppError('DATE_IN_FUTURE', 'This day has not come yet.');
  if (data.date < addDays(today, -BACK_DAYS)) throw AppError.validation({ date: `Ask about a day in the last ${BACK_DAYS} days.` });
  const day = await DailySummary.findOne({ tenantId: ctx.tenantId, studentId, date: data.date }).lean<DailySummaryDoc>();
  if (!day) throw AppError.validation({ date: 'The school has not submitted attendance for this day yet, so there is nothing to check.' });
  if (await Dispute.exists({ tenantId: ctx.tenantId, studentId, date: data.date, status: 'OPEN' })) throw new AppError('CONFLICT', 'You already asked the school to check this day.');
  const school = await requireSchool(ctx);
  const id = await withTransaction(async (db) => {
    const [doc] = await Dispute.create(
      [{ tenantId: ctx.tenantId, schoolId: school._id, locationId: day.locationId, academicSessionId: day.academicSessionId, studentId, date: data.date, message: data.message, status: 'OPEN', requestedByUserId: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_dispute', entityId: doc!._id, action: 'attendance_dispute.raised', locationId: day.locationId, metadata: { studentId, date: data.date } });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.dispute.raised', { disputeId: doc!._id, studentId, date: data.date, locationId: day.locationId });
    return doc!._id;
  });
  return (await disputeDTOs(ctx, [(await Dispute.findOne({ _id: id, tenantId: ctx.tenantId }).lean<DisputeDoc>())!]))[0]!;
}

export async function listDisputesForParent(ctx: ServiceContext, studentId: string): Promise<DisputeDTO[]> {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  return disputeDTOs(ctx, await Dispute.find({ tenantId: ctx.tenantId, studentId }).sort({ date: -1 }).limit(100).lean<DisputeDoc[]>());
}
