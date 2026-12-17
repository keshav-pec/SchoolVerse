import { OPEN_VERSION_STATUSES, type CreateVersionData, type Permission, type RenameVersionData, type TimetableVersionDTO, type VersionPhase } from '@shared';
import type { ClientSession } from 'mongoose';
import { AppError } from '../../../core/errors';
import { withTransaction } from '../../../db/transaction';
import { can, type ServiceContext } from '../../../platform/rbac/tenant-context';
import { User } from '../../../platform/users/user.model';
import { todayFor } from '../../staff/status';
import { recordTimetableAudit } from '../audit';
import { lockYear, readablePlan, setupsOf, writablePlan } from '../guards';
import { createFreshSetup } from '../plan.service';
import { TimetableEntry, TimetableVersion, type TimetablePlanDoc, type TimetableVersionDoc } from '../models';

/** TT-06 — versions: an empty Draft (a plan may have several at once), renaming one and reading them. Ready, Publish and Revision are in `publish.service`. */

export async function loadVersion(ctx: ServiceContext, versionId: string, db?: ClientSession): Promise<TimetableVersionDoc> {
  const doc = await TimetableVersion.findOne({ _id: versionId, tenantId: ctx.tenantId }).session(db ?? null).lean<TimetableVersionDoc>();
  if (!doc) throw AppError.notFound('Timetable version not found.');
  return doc;
}

/** People who work on the timetable may read drafts. Everyone else (Faculty, front office, substitution managers) reads published versions only. */
const DRAFT_READERS: Permission[] = ['timetable:setup:manage', 'timetable:draft:create', 'timetable:entry:create', 'timetable:entry:edit', 'timetable:smart_draft:run', 'timetable:review', 'timetable:publish'];
export const canReadDrafts = (ctx: ServiceContext) => DRAFT_READERS.some((p) => can(ctx, p));

/** A version the caller may read, with its plan. Another campus is a 403, another school a 404. A draft is a 404 for someone who may not read drafts. */
export async function readableVersion(ctx: ServiceContext, versionId: string): Promise<{ version: TimetableVersionDoc; plan: TimetablePlanDoc }> {
  const version = await loadVersion(ctx, versionId);
  const plan = await readablePlan(ctx, version.planId);
  if (version.status !== 'PUBLISHED' && !canReadDrafts(ctx)) throw AppError.notFound('Timetable version not found.');
  return { version, plan };
}

/** Draft and Ready until published; then Upcoming, Published (running) or Superseded, worked out from the dates. No nightly job. */
export function phaseOf(version: Pick<TimetableVersionDoc, 'status' | 'effectiveFrom' | 'effectiveTo'>, today: string): VersionPhase {
  if (version.status === 'DRAFT' || version.status === 'READY' || version.status === 'DISCARDED') return version.status;
  // Replaced on or before the day it started: it ends before it begins, so it is never the one in use and never the next one.
  if (version.effectiveFrom && version.effectiveTo && version.effectiveTo < version.effectiveFrom) return 'SUPERSEDED';
  if (version.effectiveFrom && today < version.effectiveFrom) return 'UPCOMING';
  if (version.effectiveTo && today > version.effectiveTo) return 'SUPERSEDED';
  return 'ACTIVE';
}

/** Filter for versions that can still be changed. */
export const OPEN = { status: { $in: [...OPEN_VERSION_STATUSES] } };
export const isOpen = (version: Pick<TimetableVersionDoc, 'status'>) => OPEN_VERSION_STATUSES.includes(version.status);

/** Published and discarded versions never change. The answer points at Create Revision. */
export function assertEditable(version: Pick<TimetableVersionDoc, 'status' | '_id'>) {
  if (isOpen(version)) return;
  throw new AppError('VERSION_PUBLISHED', version.status === 'DISCARDED' ? 'This draft was discarded and cannot be edited.' : undefined, { versionId: version._id, status: version.status, action: version.status === 'PUBLISHED' ? 'CREATE_REVISION' : null });
}

export async function versionDTOs(ctx: ServiceContext, versions: TimetableVersionDoc[]): Promise<TimetableVersionDTO[]> {
  const counts = await TimetableEntry.aggregate<{ _id: string; n: number }>([{ $match: { tenantId: ctx.tenantId, versionId: { $in: versions.map((v) => v._id) } } }, { $group: { _id: '$versionId', n: { $sum: 1 } } }]);
  const countOf = new Map(counts.map((c) => [c._id, c.n]));
  const today = await todayFor(ctx);
  const publishers = await User.find({ tenantId: ctx.tenantId, _id: { $in: versions.map((v) => v.publishedBy).filter((id): id is string => Boolean(id)) } }).select('fullName').lean<{ _id: string; fullName: string }[]>();
  const nameOf = new Map(publishers.map((u) => [u._id, u.fullName]));
  return versions.map((v) => ({
    versionId: v._id,
    planId: v.planId,
    versionNumber: v.versionNumber,
    versionName: v.versionName,
    sourceVersionId: v.sourceVersionId,
    status: v.status,
    rev: v.rev,
    entryCount: countOf.get(v._id) ?? 0,
    effectiveFrom: v.effectiveFrom,
    effectiveTo: v.effectiveTo,
    publishedAt: v.publishedAt ? v.publishedAt.toISOString() : null,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
    phase: phaseOf(v, today),
    publishedByName: v.publishedBy ? (nameOf.get(v.publishedBy) ?? null) : null,
    publishedWarningCount: v.publishedWarningCount ?? 0,
    publishedUnplacedCount: v.publishedUnplacedCount ?? 0,
  }));
}

/** The next number for this campus and year. Call it inside a transaction that holds `lockYear`, so two people never get the same one. */
export async function nextVersionNumber(ctx: ServiceContext, plan: TimetablePlanDoc, db: ClientSession): Promise<number> {
  const last = await TimetableVersion.findOne({ tenantId: ctx.tenantId, planId: { $in: (await setupsOf(ctx, plan, db)).map((p) => p._id) } }).sort({ versionNumber: -1 }).select('versionNumber').session(db).lean<{ versionNumber: number }>();
  return (last?.versionNumber ?? 0) + 1;
}

/** An empty draft. It uses the setup of the plan it is made in, or (`freshSetup`) starts with a blank setup that nobody else uses. */
export async function createDraft(ctx: ServiceContext, besidePlanId: string, data: Partial<CreateVersionData>): Promise<TimetableVersionDTO> {
  const beside = await writablePlan(ctx, besidePlanId);
  const id = await withTransaction(async (db) => {
    await lockYear(ctx, beside, db);
    const number = await nextVersionNumber(ctx, beside, db);
    const plan = data.freshSetup ? await createFreshSetup(ctx, beside, db) : beside;
    const planId = plan._id;
    const [doc] = await TimetableVersion.create([{ tenantId: ctx.tenantId, schoolId: plan.schoolId, planId, versionNumber: number, versionName: data.versionName ?? `Draft ${number}`, status: 'DRAFT', rev: 0, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await recordTimetableAudit(ctx, db, { entityType: 'timetable_version', entityId: doc!._id, action: 'timetable_version.created', planId, locationId: plan.locationId, metadata: { versionNumber: number, ...(data.freshSetup ? { freshSetup: true } : {}) } });
    return doc!._id;
  });
  return (await versionDTOs(ctx, [await loadVersion(ctx, id)]))[0]!;
}

/** Gives a draft a name people can find it by. The lessons are not touched, so nobody's open screen goes stale. */
export async function renameDraft(ctx: ServiceContext, versionId: string, data: RenameVersionData): Promise<TimetableVersionDTO> {
  const version = await loadVersion(ctx, versionId);
  const plan = await writablePlan(ctx, version.planId);
  assertEditable(version);
  if (version.versionName !== data.versionName) {
    await withTransaction(async (db) => {
      const done = await TimetableVersion.findOneAndUpdate({ _id: versionId, tenantId: ctx.tenantId, ...OPEN }, { $set: { versionName: data.versionName, updatedBy: ctx.userId } }, { session: db });
      if (!done) throw new AppError('VERSION_PUBLISHED', undefined, { versionId });
      await recordTimetableAudit(ctx, db, { entityType: 'timetable_version', entityId: versionId, action: 'timetable_version.renamed', planId: plan._id, locationId: plan.locationId, changes: [{ field: 'versionName', from: version.versionName, to: data.versionName }] });
    });
  }
  return (await versionDTOs(ctx, [await loadVersion(ctx, versionId)]))[0]!;
}

/** Every version of the plan's campus and year, newest first, whichever setup each one uses (`planId` says which). */
export async function listVersions(ctx: ServiceContext, planId: string): Promise<TimetableVersionDTO[]> {
  const plan = await readablePlan(ctx, planId);
  const setups = (await setupsOf(ctx, plan)).filter((p) => p.status !== 'ARCHIVED' || p._id === planId);
  const versions = await TimetableVersion.find({ tenantId: ctx.tenantId, planId: { $in: setups.map((p) => p._id) }, ...(canReadDrafts(ctx) ? {} : { status: 'PUBLISHED' }) }).sort({ versionNumber: -1 }).lean<TimetableVersionDoc[]>();
  return versionDTOs(ctx, versions);
}

export async function getVersion(ctx: ServiceContext, versionId: string): Promise<TimetableVersionDTO> {
  const { version } = await readableVersion(ctx, versionId);
  return (await versionDTOs(ctx, [version]))[0]!;
}
