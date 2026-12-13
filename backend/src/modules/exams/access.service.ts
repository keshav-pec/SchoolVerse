import type { ExamAccessData, ExamAccessGrantDTO } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { Location } from '../locations/location.model';
import { recordExamAudit, requireSchool } from './context';
import { ExamGrant, type ExamGrantDoc } from './models';

/** The Exam Office and Exam Approver bundles. Staff and Faculty logins only: a bundle adds permissions and never widens the campuses a person works at. */

type UserRow = { _id: string; fullName: string; email: string; role: string };
const dto = (user: UserRow, grant: ExamGrantDoc | null): ExamAccessGrantDTO => ({ userId: user._id, fullName: user.fullName, email: user.email, role: user.role, bundles: grant?.bundles ?? [], locationIds: grant?.locationIds ?? null });

async function loadUser(ctx: ServiceContext, userId: string): Promise<UserRow> {
  const user = await User.findOne({ _id: userId, tenantId: ctx.tenantId }).select('fullName email role').lean<UserRow>();
  if (!user) throw AppError.notFound('User not found.');
  return user;
}

/** Every Staff and Faculty login that is not disabled, with the exam jobs it holds (none = an empty list). */
export async function listAccess(ctx: ServiceContext): Promise<ExamAccessGrantDTO[]> {
  const [users, grants] = await Promise.all([
    User.find({ tenantId: ctx.tenantId, role: { $in: ['STAFF', 'FACULTY'] }, status: { $ne: 'DISABLED' } }).select('fullName email role').lean<UserRow[]>(),
    ExamGrant.find({ tenantId: ctx.tenantId }).lean<ExamGrantDoc[]>(),
  ]);
  const grantOf = new Map(grants.map((g) => [g.userId, g]));
  return users.map((u) => dto(u, grantOf.get(u._id) ?? null)).sort((a, b) => a.fullName.localeCompare(b.fullName, 'en', { sensitivity: 'base' }));
}

export async function getAccess(ctx: ServiceContext, userId: string): Promise<ExamAccessGrantDTO> {
  return dto(await loadUser(ctx, userId), await ExamGrant.findOne({ tenantId: ctx.tenantId, userId }).lean<ExamGrantDoc>());
}

export async function setAccess(ctx: ServiceContext, userId: string, data: ExamAccessData): Promise<ExamAccessGrantDTO> {
  const user = await loadUser(ctx, userId);
  if (user.role !== 'STAFF' && user.role !== 'FACULTY') throw new AppError('VALIDATION_FAILED', 'Exam job bundles are for Staff and Faculty logins.', { fields: { bundles: 'Choose a Staff or Faculty login.' } });
  const school = await requireSchool(ctx);
  const locationIds = data.locationIds?.length ? [...new Set(data.locationIds)] : null;
  if (locationIds && (await Location.countDocuments({ tenantId: ctx.tenantId, _id: { $in: locationIds } })) !== locationIds.length) throw AppError.notFound('One of these campuses was not found.');
  const bundles = [...new Set(data.bundles)];
  await withTransaction(async (db) => {
    const before = await ExamGrant.findOne({ tenantId: ctx.tenantId, userId }).session(db).lean<ExamGrantDoc>();
    if (bundles.length === 0) {
      if (before) await ExamGrant.deleteOne({ _id: before._id, tenantId: ctx.tenantId }, { session: db });
    } else if (before) await ExamGrant.updateOne({ _id: before._id, tenantId: ctx.tenantId }, { $set: { bundles, locationIds, updatedBy: ctx.userId } }, { session: db });
    else await ExamGrant.create([{ tenantId: ctx.tenantId, schoolId: school._id, userId, bundles, locationIds, grantedBy: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_access', entityId: userId, action: 'exam_access.set', changes: [{ field: 'bundles', from: before?.bundles ?? [], to: bundles }] });
  });
  return getAccess(ctx, userId);
}
