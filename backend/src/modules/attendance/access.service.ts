import type { AttendanceAccessData, AttendanceAccessGrantDTO } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { Location } from '../locations/location.model';
import { recordAttendanceAudit, requireSchool } from './context';
import { AttendanceGrant, type AttendanceGrantDoc } from './models';

/** The Attendance Clerk bundle. Staff and Faculty logins only: a bundle adds permissions and never widens the campuses a person works at. */

type UserRow = { _id: string; fullName: string; email: string; role: string };
const dto = (user: UserRow, grant: AttendanceGrantDoc | null): AttendanceAccessGrantDTO => ({ userId: user._id, fullName: user.fullName, email: user.email, role: user.role, bundles: grant?.bundles ?? [], locationIds: grant?.locationIds ?? null });

async function loadUser(ctx: ServiceContext, userId: string): Promise<UserRow> {
  const user = await User.findOne({ _id: userId, tenantId: ctx.tenantId }).select('fullName email role').lean<UserRow>();
  if (!user) throw AppError.notFound('User not found.');
  return user;
}

export async function listAccess(ctx: ServiceContext): Promise<AttendanceAccessGrantDTO[]> {
  const grants = await AttendanceGrant.find({ tenantId: ctx.tenantId }).lean<AttendanceGrantDoc[]>();
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: grants.map((g) => g.userId) } }).select('fullName email role').lean<UserRow[]>();
  const userOf = new Map(users.map((u) => [u._id, u]));
  return grants.filter((g) => userOf.has(g.userId)).map((g) => dto(userOf.get(g.userId)!, g)).sort((a, b) => a.fullName.localeCompare(b.fullName, 'en', { sensitivity: 'base' }));
}

export async function getAccess(ctx: ServiceContext, userId: string): Promise<AttendanceAccessGrantDTO> {
  return dto(await loadUser(ctx, userId), await AttendanceGrant.findOne({ tenantId: ctx.tenantId, userId }).lean<AttendanceGrantDoc>());
}

export async function setAccess(ctx: ServiceContext, userId: string, data: AttendanceAccessData): Promise<AttendanceAccessGrantDTO> {
  const user = await loadUser(ctx, userId);
  if (user.role !== 'STAFF' && user.role !== 'FACULTY') throw new AppError('VALIDATION_FAILED', 'Attendance job bundles are for Staff and Faculty logins.', { fields: { bundles: 'Choose a Staff or Faculty login.' } });
  const school = await requireSchool(ctx);
  const locationIds = data.locationIds?.length ? [...new Set(data.locationIds)] : null;
  if (locationIds && (await Location.countDocuments({ tenantId: ctx.tenantId, _id: { $in: locationIds } })) !== locationIds.length) throw AppError.notFound('One of these campuses was not found.');
  const bundles = [...new Set(data.bundles)];
  await withTransaction(async (db) => {
    const before = await AttendanceGrant.findOne({ tenantId: ctx.tenantId, userId }).session(db).lean<AttendanceGrantDoc>();
    if (bundles.length === 0) {
      if (before) await AttendanceGrant.deleteOne({ _id: before._id, tenantId: ctx.tenantId }, { session: db });
    } else if (before) await AttendanceGrant.updateOne({ _id: before._id, tenantId: ctx.tenantId }, { $set: { bundles, locationIds, updatedBy: ctx.userId } }, { session: db });
    else await AttendanceGrant.create([{ tenantId: ctx.tenantId, schoolId: school._id, userId, bundles, locationIds, grantedBy: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_access', entityId: userId, action: 'attendance_access.set', changes: [{ field: 'bundles', from: before?.bundles ?? [], to: bundles }] });
  });
  return getAccess(ctx, userId);
}
