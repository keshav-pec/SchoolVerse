import { clockToMinutes, type ExamDateSheetDTO, type ExamDateSheetVersionDTO, type ExamSittingDTO, type PublishDateSheetData, type UpdateExamSittingData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { checkDateSheet, roomFacts, type DateSheetCheck, type SittingView } from './clash';
import { clockOf, emitExamEvent, loadSession, recordExamAudit, userNames } from './context';
import { planningExam } from './exam.service';
import { Exam, ExamDateSheetVersion, ExamSeat, ExamSitting, type ExamDateSheetVersionDoc, type ExamDoc, type ExamSittingDoc } from './models';
import { examPlan, loadExam, partOf } from './plan';

/**
 * The date sheet: when and where each paper is. Every save is checked; Publish is refused while a hard clash remains. Publishing makes a
 * frozen version for parents; a change after that waits as "changed since publish" until the next publish, and old versions are kept.
 */

function sittingDTO(v: SittingView, check: DateSheetCheck, maxMarks: number | null): ExamSittingDTO {
  const s = v.sitting;
  return {
    sittingId: s._id,
    classOfferingId: s.classOfferingId,
    className: v.className,
    subjectId: s.subjectId,
    subjectName: v.subjectName,
    subjectOfferingId: s.subjectOfferingId,
    partKey: s.partKey,
    partName: v.partName,
    maxMarks,
    date: s.date,
    startTime: s.startMin === null ? null : clockOf(s.startMin),
    durationMinutes: s.durationMin,
    roomIds: s.roomIds,
    roomNames: s.roomIds.map((id) => check.rooms.get(id)?.name ?? 'Room'),
    students: v.sitters.length,
    version: s.version,
    clashes: check.clashes.filter((c) => c.sittingIds.includes(s._id)),
  };
}

const byWhen = (a: ExamSittingDTO, b: ExamSittingDTO) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.className.localeCompare(b.className, 'en', { numeric: true }) || a.subjectName.localeCompare(b.subjectName);

export async function dateSheetFor(ctx: ServiceContext, exam: ExamDoc): Promise<ExamDateSheetDTO> {
  const plan = await examPlan(ctx, exam);
  const check = await checkDateSheet(ctx, exam, plan);
  const sittings = check.views.map((v) => sittingDTO(v, check, partOf(plan, v.sitting.classOfferingId, v.sitting.subjectId, v.sitting.partKey)?.maxMarks ?? null)).sort(byWhen);
  const noSittingParts = [...plan.classes].flatMap(([classOfferingId, entry]) => entry.subjects.flatMap((s) => s.rules.parts.filter((p) => !p.needsSitting).map((p) => ({ classOfferingId, subjectId: s.subjectId, partKey: p.key, partName: `${s.name} · ${p.name}`, dueDate: exam.marksDueDate }))));
  const hard = check.clashes.filter((c) => c.severity === 'HARD');
  return {
    examId: exam._id,
    sittings,
    noSittingParts,
    hard,
    warnings: check.clashes.filter((c) => c.severity === 'WARNING'),
    canPublish: hard.length === 0 && sittings.length > 0 && (exam.publishedVersion === null || exam.changedSincePublish),
    publishedVersion: exam.publishedVersion,
    publishedAt: exam.publishedAt?.toISOString() ?? null,
    changedSincePublish: exam.changedSincePublish,
  };
}

export async function getDateSheet(ctx: ServiceContext, examId: string): Promise<ExamDateSheetDTO> {
  return dateSheetFor(ctx, await loadExam(ctx, examId));
}

async function loadSitting(ctx: ServiceContext, exam: ExamDoc, sittingId: string) {
  const sitting = await ExamSitting.findOne({ _id: sittingId, tenantId: ctx.tenantId, examId: exam._id }).lean<ExamSittingDoc>();
  if (!sitting) throw AppError.notFound('Paper not found.');
  return sitting;
}

/** Date, start time, length and rooms of one paper. Rooms come from Module 5 and must be at the exam's campus. */
export async function updateSitting(ctx: ServiceContext, examId: string, sittingId: string, data: UpdateExamSittingData): Promise<ExamDateSheetDTO> {
  const exam = await planningExam(ctx, examId);
  const sitting = await loadSitting(ctx, exam, sittingId);
  if (sitting.version !== data.version) throw new AppError('STALE_VERSION', 'Someone else changed this paper just now. We loaded the latest copy.', { version: sitting.version });
  const next = {
    date: data.date !== undefined ? data.date : sitting.date,
    startMin: data.startTime !== undefined ? (data.startTime === null ? null : clockToMinutes(data.startTime)) : sitting.startMin,
    durationMin: data.durationMinutes ?? sitting.durationMin,
    roomIds: data.roomIds ?? sitting.roomIds,
  };
  if (next.date) {
    const session = await loadSession(ctx, exam.academicSessionId);
    if (next.date < session.startDate || next.date > session.endDate) throw AppError.validation({ date: `Choose a day inside the session (${session.startDate} to ${session.endDate}).` });
  }
  if (next.startMin !== null && next.startMin + next.durationMin > 24 * 60) throw AppError.validation({ durationMinutes: 'The paper must end before midnight.' });
  if (data.roomIds) {
    const rooms = await roomFacts(ctx, data.roomIds);
    for (const room of rooms.values()) {
      if (room.missing) throw AppError.validation({ roomIds: 'One of these rooms was not found.' });
      if (room.locationId !== exam.locationId) throw AppError.validation({ roomIds: `${room.name} is at another campus. Choose rooms at the exam's campus.` });
    }
  }
  const changed = (['date', 'startMin', 'durationMin', 'roomIds'] as const).filter((k) => JSON.stringify(sitting[k]) !== JSON.stringify(next[k]));
  if (changed.length === 0) return getDateSheet(ctx, examId);
  await withTransaction(async (db) => {
    const res = await ExamSitting.updateOne({ _id: sitting._id, tenantId: ctx.tenantId, version: sitting.version }, { $set: { ...next, updatedBy: ctx.userId }, $inc: { version: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    // Seats belong to a time and a room: a paper that moves loses the seats it can no longer use.
    if (changed.includes('date') || changed.includes('startMin')) await ExamSeat.deleteMany({ tenantId: ctx.tenantId, sittingId: sitting._id }, { session: db });
    else if (changed.includes('roomIds')) await ExamSeat.deleteMany({ tenantId: ctx.tenantId, sittingId: sitting._id, physicalSpaceId: { $nin: next.roomIds } }, { session: db });
    if (exam.publishedVersion !== null) await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId }, { $set: { changedSincePublish: true, updatedBy: ctx.userId } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_sitting', entityId: sitting._id, action: 'exam_sitting.updated', locationId: exam.locationId, changes: changed.map((k) => ({ field: k, from: sitting[k] as never, to: next[k] as never })), metadata: { examId } });
  });
  return getDateSheet(ctx, examId);
}

/** Only a paper that is no longer part of the exam can be deleted; the others come from the rules. */
export async function deleteSitting(ctx: ServiceContext, examId: string, sittingId: string): Promise<ExamDateSheetDTO> {
  const exam = await planningExam(ctx, examId);
  const sitting = await loadSitting(ctx, exam, sittingId);
  const plan = await examPlan(ctx, exam);
  const part = partOf(plan, sitting.classOfferingId, sitting.subjectId, sitting.partKey);
  if (part?.needsSitting) throw new AppError('EXAM_NOT_EDITABLE', 'This paper is part of the exam. To drop it, change the subjects of the exam or the Exam Rules.');
  await withTransaction(async (db) => {
    await ExamSitting.deleteOne({ _id: sitting._id, tenantId: ctx.tenantId }, { session: db });
    await ExamSeat.deleteMany({ tenantId: ctx.tenantId, sittingId: sitting._id }, { session: db });
    if (exam.publishedVersion !== null) await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId }, { $set: { changedSincePublish: true } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_sitting', entityId: sitting._id, action: 'exam_sitting.deleted', locationId: exam.locationId, metadata: { examId, subjectId: sitting.subjectId, partKey: sitting.partKey } });
  });
  return getDateSheet(ctx, examId);
}

/**
 * Publishes the date sheet as a new version. Refused while a hard clash remains. The first publish makes the exam Planned; a later one
 * keeps every earlier version and sends `exam.datesheet.revised`, so parents can be told the dates changed.
 */
export async function publishDateSheet(ctx: ServiceContext, examId: string, data: PublishDateSheetData): Promise<ExamDateSheetDTO> {
  const exam = await planningExam(ctx, examId);
  const sheet = await dateSheetFor(ctx, exam);
  if (sheet.hard.length > 0) throw new AppError('DATE_SHEET_CLASHES', `The date sheet has ${sheet.hard.length} clash${sheet.hard.length === 1 ? '' : 'es'} to fix first.`, { clashes: sheet.hard });
  if (sheet.sittings.length === 0) throw new AppError('DATE_SHEET_CLASHES', 'There are no papers to publish. Check the subjects of the exam.');
  if (exam.publishedVersion !== null && !exam.changedSincePublish) return sheet;
  const versionNumber = (exam.publishedVersion ?? 0) + 1;
  const sittings = await ExamSitting.find({ tenantId: ctx.tenantId, examId }).lean<ExamSittingDoc[]>();
  await withTransaction(async (db) => {
    const res = await Exam.updateOne(
      { _id: exam._id, tenantId: ctx.tenantId, publishedVersion: exam.publishedVersion },
      { $set: { publishedVersion: versionNumber, publishedAt: new Date(), changedSincePublish: false, ...(exam.status === 'DRAFT' ? { status: 'PLANNED' } : {}), updatedBy: ctx.userId }, $inc: { revision: 1 } },
      { session: db },
    );
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION', 'The date sheet was just published on another screen.');
    await ExamDateSheetVersion.create(
      [{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId, versionNumber, note: data.note ?? null, publishedAt: new Date(), publishedBy: ctx.userId, papers: sittings.map((s) => ({ sittingId: s._id, classOfferingId: s.classOfferingId, subjectId: s.subjectId, partKey: s.partKey, date: s.date!, startMin: s.startMin!, durationMin: s.durationMin, roomIds: s.roomIds })) }],
      { session: db },
    );
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.date_sheet_published', locationId: exam.locationId, metadata: { versionNumber, papers: sittings.length, note: data.note ?? null } });
    await emitExamEvent(db, ctx.tenantId, versionNumber === 1 ? 'exam.datesheet.published' : 'exam.datesheet.revised', { examId, locationId: exam.locationId, versionNumber, previousVersion: exam.publishedVersion });
  });
  return getDateSheet(ctx, examId);
}

export async function dateSheetVersions(ctx: ServiceContext, examId: string): Promise<ExamDateSheetVersionDTO[]> {
  const exam = await loadExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const versions = await ExamDateSheetVersion.find({ tenantId: ctx.tenantId, examId }).sort({ versionNumber: -1 }).lean<ExamDateSheetVersionDoc[]>();
  const rooms = await roomFacts(ctx, versions.flatMap((v) => v.papers.flatMap((p) => p.roomIds)));
  const people = await userNames(ctx, versions.map((v) => v.publishedBy));
  return versions.map((v) => ({
    versionNumber: v.versionNumber,
    publishedAt: v.publishedAt.toISOString(),
    publishedBy: people.get(v.publishedBy) ?? 'Someone',
    note: v.note,
    papers: v.papers
      .map((p) => ({ sittingId: p.sittingId, classOfferingId: p.classOfferingId, className: plan.classNames.get(p.classOfferingId) ?? 'Class', subjectName: plan.subjectNames.get(p.subjectId) ?? 'Subject', partName: partOf(plan, p.classOfferingId, p.subjectId, p.partKey)?.name ?? p.partKey, date: p.date, startTime: clockOf(p.startMin), durationMinutes: p.durationMin, roomNames: p.roomIds.map((id) => rooms.get(id)?.name ?? 'Room') }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.className.localeCompare(b.className, 'en', { numeric: true })),
  }));
}
