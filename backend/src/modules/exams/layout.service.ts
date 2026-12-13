import { randomUUID } from 'node:crypto';
import type { CreateExamLayoutData, ExamLayoutDTO, ExamLayoutPreviewDTO, ExamRevisionData, SaveExamLayoutData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { assertCampus, assertNotMaker, assertSessionOpen, campusAndSession, loadSession, recordExamAudit, requireSchool } from './context';
import { ExamLayout, type ExamLayoutDoc } from './models';
import { layoutStarter } from './starters';

/**
 * Report Card Layouts: what a report card shows and in what order. An approved version never changes: "Make New Version" copies it into
 * a draft, and approving that draft retires the old one. Exams keep the version they chose, so a released card is never touched.
 */

export function layoutDTO(doc: ExamLayoutDoc): ExamLayoutDTO {
  return {
    layoutId: doc._id,
    familyId: doc.familyId,
    locationId: doc.locationId,
    academicSessionId: doc.academicSessionId,
    starter: doc.starter,
    status: doc.status,
    versionNumber: doc.versionNumber,
    revision: doc.revision,
    name: doc.name,
    blocks: doc.blocks,
    title: doc.title,
    signatures: doc.signatures.map((s) => ({ label: s.label, name: s.name })),
    footerText: doc.footerText,
    approvedBy: doc.approvedBy,
    approvedAt: doc.approvedAt?.toISOString() ?? null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export async function loadLayout(ctx: ServiceContext, layoutId: string): Promise<ExamLayoutDoc> {
  const doc = await ExamLayout.findOne({ _id: layoutId, tenantId: ctx.tenantId }).lean<ExamLayoutDoc>();
  if (!doc) throw AppError.notFound('Report card layout not found.');
  await assertCampus(ctx, doc.locationId, 'exam_layout', layoutId, 'Report card layout not found.');
  return doc;
}

/** Every version, newest first within each layout. */
export async function listLayouts(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<ExamLayoutDTO[]> {
  await campusAndSession(ctx, locationId, academicSessionId);
  const docs = await ExamLayout.find({ tenantId: ctx.tenantId, locationId, academicSessionId }).lean<ExamLayoutDoc[]>();
  return docs.sort((a, b) => a.name.localeCompare(b.name) || b.versionNumber - a.versionNumber).map(layoutDTO);
}

export async function createLayout(ctx: ServiceContext, data: CreateExamLayoutData): Promise<ExamLayoutDTO> {
  const { session } = await campusAndSession(ctx, data.locationId, data.academicSessionId);
  assertSessionOpen(session);
  const school = await requireSchool(ctx);
  const content = layoutStarter(data.starter);
  const id = await withTransaction(async (db) => {
    const [doc] = await ExamLayout.create(
      [{ tenantId: ctx.tenantId, schoolId: school._id, locationId: data.locationId, academicSessionId: data.academicSessionId, familyId: randomUUID(), versionNumber: 1, starter: data.starter, status: 'DRAFT', ...content, name: data.name?.trim() || content.name, editedBy: [ctx.userId], createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    await recordExamAudit(ctx, db, { entityType: 'exam_layout', entityId: doc!._id, action: 'exam_layout.created', locationId: data.locationId, metadata: { starter: data.starter } });
    return doc!._id;
  });
  return layoutDTO((await ExamLayout.findOne({ _id: id, tenantId: ctx.tenantId }).lean<ExamLayoutDoc>())!);
}

export async function saveLayout(ctx: ServiceContext, layoutId: string, data: SaveExamLayoutData): Promise<ExamLayoutDTO> {
  const doc = await loadLayout(ctx, layoutId);
  if (doc.status !== 'DRAFT') throw new AppError('EXAM_LAYOUT_NOT_EDITABLE');
  if (doc.revision !== data.revision) throw new AppError('STALE_VERSION', undefined, { revision: doc.revision });
  assertSessionOpen(await loadSession(ctx, doc.academicSessionId));
  const { revision: _revision, ...content } = data;
  await withTransaction(async (db) => {
    const res = await ExamLayout.updateOne({ _id: doc._id, tenantId: ctx.tenantId, status: 'DRAFT', revision: doc.revision }, { $set: { ...content, updatedBy: ctx.userId }, $inc: { revision: 1 }, $addToSet: { editedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    const changed = (Object.keys(content) as (keyof typeof content)[]).filter((k) => JSON.stringify(doc[k]) !== JSON.stringify(content[k]));
    await recordExamAudit(ctx, db, { entityType: 'exam_layout', entityId: doc._id, action: 'exam_layout.saved', locationId: doc.locationId, changes: changed.map((k) => ({ field: k, from: doc[k] as never, to: content[k] as never })) });
  });
  return layoutDTO((await ExamLayout.findOne({ _id: doc._id, tenantId: ctx.tenantId }).lean<ExamLayoutDoc>())!);
}

/** Someone other than the people who edited it approves a layout. The version it replaces is retired; exams that chose it keep it. */
export async function approveLayout(ctx: ServiceContext, layoutId: string, data: ExamRevisionData): Promise<ExamLayoutDTO> {
  const doc = await loadLayout(ctx, layoutId);
  if (doc.status !== 'DRAFT') throw new AppError('EXAM_LAYOUT_NOT_EDITABLE', 'This layout is already approved.');
  if (doc.revision !== data.revision) throw new AppError('STALE_VERSION', undefined, { revision: doc.revision });
  assertNotMaker(ctx, doc.editedBy);
  await withTransaction(async (db) => {
    await ExamLayout.updateMany({ tenantId: ctx.tenantId, familyId: doc.familyId, status: 'APPROVED' }, { $set: { status: 'RETIRED', updatedBy: ctx.userId } }, { session: db });
    const res = await ExamLayout.updateOne({ _id: doc._id, tenantId: ctx.tenantId, status: 'DRAFT', revision: doc.revision }, { $set: { status: 'APPROVED', approvedBy: ctx.userId, approvedAt: new Date(), updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    await recordExamAudit(ctx, db, { entityType: 'exam_layout', entityId: doc._id, action: 'exam_layout.approved', locationId: doc.locationId, metadata: { versionNumber: doc.versionNumber } });
  });
  return layoutDTO((await ExamLayout.findOne({ _id: doc._id, tenantId: ctx.tenantId }).lean<ExamLayoutDoc>())!);
}

/** Copies an approved layout into a new draft version. Only one draft per layout at a time. */
export async function newLayoutVersion(ctx: ServiceContext, layoutId: string): Promise<ExamLayoutDTO> {
  const doc = await loadLayout(ctx, layoutId);
  if (doc.status === 'DRAFT') throw new AppError('EXAM_LAYOUT_NOT_EDITABLE', 'This layout is still a draft: change it directly.');
  assertSessionOpen(await loadSession(ctx, doc.academicSessionId));
  const id = await withTransaction(async (db) => {
    if (await ExamLayout.exists({ tenantId: ctx.tenantId, familyId: doc.familyId, status: 'DRAFT' }).session(db)) throw new AppError('EXAM_LAYOUT_NOT_EDITABLE', 'There is already a new version of this layout being worked on.');
    const latest = await ExamLayout.findOne({ tenantId: ctx.tenantId, familyId: doc.familyId }).sort({ versionNumber: -1 }).session(db).lean<ExamLayoutDoc>();
    const [copy] = await ExamLayout.create(
      [{ tenantId: ctx.tenantId, schoolId: doc.schoolId, locationId: doc.locationId, academicSessionId: doc.academicSessionId, familyId: doc.familyId, versionNumber: (latest?.versionNumber ?? doc.versionNumber) + 1, starter: doc.starter, status: 'DRAFT', name: doc.name, blocks: doc.blocks, title: doc.title, signatures: doc.signatures, footerText: doc.footerText, editedBy: [ctx.userId], createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    await recordExamAudit(ctx, db, { entityType: 'exam_layout', entityId: copy!._id, action: 'exam_layout.new_version', locationId: doc.locationId, metadata: { fromLayoutId: doc._id } });
    return copy!._id;
  });
  return layoutDTO((await ExamLayout.findOne({ _id: id, tenantId: ctx.tenantId }).lean<ExamLayoutDoc>())!);
}

/** The layout filled with a made-up student, so it can be looked at before any marks exist. */
export async function previewLayout(ctx: ServiceContext, layoutId: string): Promise<ExamLayoutPreviewDTO> {
  const layout = layoutDTO(await loadLayout(ctx, layoutId));
  const grades = layout.starter !== 'MARKS_REPORT';
  const subject = (name: string, written: number, internal: number) => ({
    name,
    parts: grades ? [] : [{ name: 'Written', marks: String(written), outOf: '80' }, { name: 'Internal', marks: String(internal), outOf: '20' }],
    total: grades ? '' : String(written + internal),
    grade: written + internal >= 91 ? 'A1' : written + internal >= 81 ? 'A2' : 'B1',
  });
  return {
    layout,
    sample: {
      studentName: 'Sample Student',
      classLabel: '8-A',
      rollNumber: '1',
      subjects: [subject('English', 70, 18), subject('Mathematics', 64, 18), subject('Science', 72, 19)],
      attendance: 'Present on 18 of 20 school days',
      remarks: 'A keen learner who helps others.',
      outcome: layout.blocks.outcome ? 'Pass' : '',
    },
  };
}
