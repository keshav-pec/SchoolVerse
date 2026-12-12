import type { CreateDelegationData, DelegationDTO } from '@shared';
import { AppError } from '../../core/errors';
import { duplicateKeyFields } from '../../db/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { currentLocationIds } from '../staff/access';
import { Employee, LIVE_EMPLOYEE_STATUSES } from '../staff/employee.model';
import { attendanceScope, clockOf, emitAttendanceEvent, inScope, recordAttendanceAudit, requireSchool } from './context';
import { Delegation, type DelegationDoc } from './models';
import { employeeNames } from './names';
import { authorityFor, dailyTarget, periodTarget } from './target';

/**
 * "Let X Mark This Class": for one class on one day, another teacher may take the register when the class's own teacher is away. Made by
 * an admin or clerk, or by the class's own teacher. The register then says "Marked by X for Y".
 */

async function toDTOs(ctx: ServiceContext, docs: DelegationDoc[]): Promise<DelegationDTO[]> {
  const names = await employeeNames(ctx, docs.map((d) => d.toEmployeeId));
  const out: DelegationDTO[] = [];
  for (const d of docs) {
    const target = await (d.kind === 'DAILY' ? dailyTarget(ctx, d.sectionOfferingId!, d.date) : periodTarget(ctx, d.timetableEntryId!, d.date)).catch(() => null);
    const classLabel = target?.classLabel ?? 'Class';
    out.push({ delegationId: d._id, kind: d.kind, date: d.date, locationId: d.locationId, sectionOfferingId: d.sectionOfferingId, timetableEntryId: d.timetableEntryId, classLabel, toEmployeeId: d.toEmployeeId, toName: names.get(d.toEmployeeId) ?? 'Unknown', reason: d.reason, createdBy: d.createdBy ?? '', createdAt: d.createdAt.toISOString() });
  }
  return out;
}

export async function createDelegation(ctx: ServiceContext, data: CreateDelegationData): Promise<DelegationDTO> {
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  const target = data.kind === 'DAILY' ? await dailyTarget(ctx, data.sectionOfferingId!, data.date) : await periodTarget(ctx, data.timetableEntryId!, data.date);
  const authority = await authorityFor(ctx, scope, target);
  if (authority.how === 'DELEGATE') throw new AppError('NOT_AUTHORIZED', 'Only the class teacher or your admin can let someone else mark this class.');
  if (data.date < clock.today) throw AppError.validation({ date: 'Choose today or a later day.' });
  const employee = await Employee.findOne({ _id: data.toEmployeeId, tenantId: ctx.tenantId, status: { $in: LIVE_EMPLOYEE_STATUSES } }).select('_id').lean();
  if (!employee) throw AppError.notFound('Teacher not found.');
  if (!(await currentLocationIds(ctx.tenantId, data.toEmployeeId, clock.today)).includes(target.locationId)) throw AppError.validation({ toEmployeeId: 'This person does not work at this campus.' });
  if (authority.ownerEmployeeIds.includes(data.toEmployeeId)) throw AppError.validation({ toEmployeeId: 'This teacher can already mark this class.' });
  const school = await requireSchool(ctx);
  try {
    const id = await withTransaction(async (db) => {
      const [doc] = await Delegation.create(
        [{ tenantId: ctx.tenantId, schoolId: school._id, locationId: target.locationId, kind: target.kind, date: target.date, registerKey: target.registerKey, sectionOfferingId: data.sectionOfferingId ?? null, timetableEntryId: data.timetableEntryId ?? null, toEmployeeId: data.toEmployeeId, reason: data.reason, createdBy: ctx.userId, updatedBy: ctx.userId }],
        { session: db },
      );
      await recordAttendanceAudit(ctx, db, { entityType: 'attendance_delegation', entityId: doc!._id, action: 'attendance_delegation.created', locationId: target.locationId, metadata: { registerKey: target.registerKey, toEmployeeId: data.toEmployeeId, reason: data.reason } });
      await emitAttendanceEvent(db, ctx.tenantId, 'attendance.delegation.created', { delegationId: doc!._id, registerKey: target.registerKey, toEmployeeId: data.toEmployeeId });
      return doc!._id;
    });
    return (await toDTOs(ctx, [(await Delegation.findOne({ _id: id, tenantId: ctx.tenantId }).lean<DelegationDoc>())!]))[0]!;
  } catch (err) {
    if (duplicateKeyFields(err)) throw new AppError('CONFLICT', 'This teacher can already mark this class on that day.');
    throw err;
  }
}

export async function listDelegations(ctx: ServiceContext, query: { date?: string; locationId?: string }): Promise<DelegationDTO[]> {
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  const docs = await Delegation.find({ tenantId: ctx.tenantId, revokedAt: null, date: query.date ?? { $gte: clock.today }, ...(query.locationId ? { locationId: query.locationId } : {}) })
    .sort({ date: 1 })
    .limit(200)
    .lean<DelegationDoc[]>();
  // Admin and clerks see their campuses; a teacher sees the ones they made or were given.
  const visible = docs.filter((d) => (can(ctx, 'attendance:mark_any') ? inScope(scope, d.locationId) : d.createdBy === ctx.userId || d.toEmployeeId === scope.employeeId));
  return toDTOs(ctx, visible);
}

export async function revokeDelegation(ctx: ServiceContext, id: string): Promise<void> {
  const doc = await Delegation.findOne({ _id: id, tenantId: ctx.tenantId, revokedAt: null }).lean<DelegationDoc>();
  if (!doc) throw AppError.notFound('Not found.');
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  const allowed = (can(ctx, 'attendance:mark_any') && inScope(scope, doc.locationId)) || doc.createdBy === ctx.userId;
  if (!allowed) throw AppError.notFound('Not found.');
  await withTransaction(async (db) => {
    await Delegation.updateOne({ _id: doc._id, tenantId: ctx.tenantId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: ctx.userId, updatedBy: ctx.userId } }, { session: db });
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_delegation', entityId: doc._id, action: 'attendance_delegation.revoked', locationId: doc.locationId });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.delegation.revoked', { delegationId: doc._id, registerKey: doc.registerKey });
  });
}
