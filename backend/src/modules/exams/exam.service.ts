import type { ClientSession } from 'mongoose';
import { EXAM_PLANNING_STATUSES, type CancelExamData, type CreateExamData, type ExamDTO, type UpdateExamData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { AcademicTerm } from '../academic/session.model';
import { assertSessionOpen, campusAndSession, emitExamEvent, loadSession, recordExamAudit, requireSchool, sectionsOf } from './context';
import { Exam, ExamCandidate, ExamLayout, ExamMark, ExamMarkSheet, ExamReportCard, ExamRules, ExamSeat, ExamSitting, type ExamDoc, type ExamRulesDoc, type ExamSittingDoc } from './models';
import { examPlan, loadExam, type ExamPlan } from './plan';
import { activeRules, rulesFacts } from './rules.service';

/** Exams: one exam event for some classes, pinned to the rules in use when it was made. Papers are generated from the rules. */

export async function examDTO(ctx: ServiceContext, exam: ExamDoc, plan?: ExamPlan): Promise<ExamDTO> {
  const p = plan ?? (await examPlan(ctx, exam));
  const paperCount = await ExamSitting.countDocuments({ tenantId: ctx.tenantId, examId: exam._id });
  const marks = exam.marksOpenedAt ? await marksSummary(ctx, exam._id, exam.marksOpenedAt) : null;
  const confirmed = new Map(exam.sectionLists.map((l) => [l.sectionOfferingId, l]));
  const original = exam.supplementaryOfExamId ? await Exam.findOne({ tenantId: ctx.tenantId, _id: exam.supplementaryOfExamId }).select('name').lean<{ _id: string; name: string }>() : null;
  return {
    examId: exam._id,
    locationId: exam.locationId,
    academicSessionId: exam.academicSessionId,
    name: exam.name,
    type: exam.type,
    termId: exam.termId,
    combineKey: exam.combineKey,
    classOfferingIds: exam.classOfferingIds,
    subjectIds: exam.subjectIds,
    startDate: exam.startDate,
    endDate: exam.endDate,
    marksDueDate: exam.marksDueDate,
    rulesId: exam.rulesId,
    rulesVersion: exam.rulesVersion,
    layoutId: exam.layoutId,
    instructions: exam.instructions,
    status: exam.status,
    cancelReason: exam.cancelReason,
    revision: exam.revision,
    classNames: Object.fromEntries(p.classNames),
    sectionLists: p.sections.map((s) => ({ sectionOfferingId: s.sectionOfferingId, label: s.label, state: confirmed.has(s.sectionOfferingId) ? 'CONFIRMED' : 'NOT_CONFIRMED', confirmedAt: confirmed.get(s.sectionOfferingId)?.confirmedAt.toISOString() ?? null })),
    dateSheet: { publishedVersion: exam.publishedVersion, publishedAt: exam.publishedAt?.toISOString() ?? null, changedSincePublish: exam.changedSincePublish },
    hallTicketsReleasedAt: exam.hallTicketsReleasedAt?.toISOString() ?? null,
    paperCount,
    marks,
    supplementaryOf: original ? { examId: original._id, name: original.name } : null,
    supplementaryStudents: exam.supplementaryStudents?.length ?? 0,
    updatedAt: exam.updatedAt.toISOString(),
  };
}

/** How far marks entry has got: sheets by state. An open sheet with any saved cell is "in progress". */
async function marksSummary(ctx: ServiceContext, examId: string, openedAt: Date): Promise<NonNullable<ExamDTO['marks']>> {
  const [sheets, started] = await Promise.all([
    ExamMarkSheet.find({ tenantId: ctx.tenantId, examId }).select('status').lean<{ _id: string; status: string }[]>(),
    ExamMark.distinct('sheetId', { tenantId: ctx.tenantId, examId, status: { $ne: 'BLANK' } }),
  ]);
  const begun = new Set(started as string[]);
  const n = (status: string) => sheets.filter((s) => s.status === status).length;
  return { openedAt: openedAt.toISOString(), sheets: sheets.length, notStarted: sheets.filter((s) => s.status === 'OPEN' && !begun.has(s._id)).length, inProgress: sheets.filter((s) => s.status === 'OPEN' && begun.has(s._id)).length, submitted: n('SUBMITTED'), returned: n('RETURNED'), approved: n('APPROVED') };
}

export async function listExams(ctx: ServiceContext, locationId: string, academicSessionId: string, includeCancelled = false): Promise<ExamDTO[]> {
  await campusAndSession(ctx, locationId, academicSessionId);
  const exams = await Exam.find({ tenantId: ctx.tenantId, locationId, academicSessionId, ...(includeCancelled ? {} : { status: { $ne: 'CANCELLED' } }) }).sort({ startDate: 1, name: 1 }).lean<ExamDoc[]>();
  return Promise.all(exams.map((e) => examDTO(ctx, e)));
}

export async function getExam(ctx: ServiceContext, examId: string): Promise<ExamDTO> {
  return examDTO(ctx, await loadExam(ctx, examId));
}

// ───────────────────────────────────────────────────────────── checks shared by create and edit

interface ExamFields {
  classOfferingIds: string[];
  subjectIds: string[] | null;
  startDate: string;
  endDate: string;
  marksDueDate: string;
  termId: string | null;
  combineKey: string | null;
  layoutId: string | null;
}

async function checkFields(ctx: ServiceContext, scope: { locationId: string; academicSessionId: string }, rules: ExamRulesDoc, f: ExamFields) {
  const session = await loadSession(ctx, scope.academicSessionId);
  if (f.startDate < session.startDate || f.endDate > session.endDate) throw AppError.validation({ startDate: `Choose dates inside the session (${session.startDate} to ${session.endDate}).` });
  if (f.endDate < f.startDate) throw AppError.validation({ endDate: 'The last day is before the first day.' });
  if (f.marksDueDate < f.endDate) throw AppError.validation({ marksDueDate: 'Marks are due on or after the last exam day.' });
  const facts = await rulesFacts(ctx, scope.locationId, scope.academicSessionId);
  const groups = f.classOfferingIds.map((id) => {
    if (!facts.classIds.has(id)) throw AppError.validation({ classOfferingIds: 'One of these classes is not taught at this campus in this session.' });
    const group = rules.content.classes.find((g) => g.classOfferingIds.includes(id));
    if (!group) throw AppError.validation({ classOfferingIds: `${facts.classNames.get(id)} has no Exam Rules yet. Add it to the Exam Rules first.` });
    return group;
  });
  if (f.subjectIds) {
    const known = new Set(groups.flatMap((g) => g.subjects.map((s) => s.subjectId)));
    if (f.subjectIds.some((id) => !known.has(id))) throw AppError.validation({ subjectIds: 'One of these subjects is not in the Exam Rules of these classes.' });
  }
  if (f.combineKey && groups.some((g) => !g.combine.some((c) => c.key === f.combineKey))) throw AppError.validation({ combineKey: 'Not every class adds up its exams this way. Check How Exams Add Up in the Exam Rules.' });
  if (f.termId && !(await AcademicTerm.exists({ tenantId: ctx.tenantId, _id: f.termId, sessionId: scope.academicSessionId }))) throw AppError.validation({ termId: 'This term is not part of the session.' });
  if (f.layoutId) {
    const layout = await ExamLayout.findOne({ tenantId: ctx.tenantId, _id: f.layoutId }).select('status locationId academicSessionId').lean<{ status: string; locationId: string; academicSessionId: string }>();
    if (!layout || layout.locationId !== scope.locationId || layout.academicSessionId !== scope.academicSessionId) throw AppError.validation({ layoutId: 'Choose a report card layout of this campus and session.' });
    if (layout.status !== 'APPROVED') throw new AppError('EXAM_LAYOUT_NOT_APPROVED');
  }
}

// ───────────────────────────────────────────────────────────── papers

/**
 * One paper per class × subject × part that needs a sitting (Written, Practical). Parts without a sitting (Internal, Project) only need
 * the marks due date. Papers that are no longer in the plan are removed if they have no date yet; a dated one stays and is flagged, so
 * nothing on a published date sheet disappears without someone deciding.
 */
export async function syncPapers(ctx: ServiceContext, exam: ExamDoc, db: ClientSession): Promise<{ added: number; removed: number }> {
  const plan = await examPlan(ctx, exam);
  const existing = await ExamSitting.find({ tenantId: ctx.tenantId, examId: exam._id }).session(db).lean<ExamSittingDoc[]>();
  const key = (c: string, s: string, p: string) => `${c}|${s}|${p}`;
  const have = new Map(existing.map((s) => [key(s.classOfferingId, s.subjectId, s.partKey), s]));
  const wanted = new Set<string>();
  const rows: Partial<ExamSittingDoc>[] = [];
  for (const [classOfferingId, entry] of plan.classes) {
    for (const subject of entry.subjects) {
      for (const part of subject.rules.parts.filter((x) => x.needsSitting)) {
        const k = key(classOfferingId, subject.subjectId, part.key);
        wanted.add(k);
        if (!have.has(k)) rows.push({ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId: exam._id, locationId: exam.locationId, academicSessionId: exam.academicSessionId, classOfferingId, subjectId: subject.subjectId, subjectOfferingId: subject.subjectOfferingId, partKey: part.key, durationMin: exam.type === 'UNIT_TEST' || exam.type === 'CLASSWORK' ? 60 : 180, createdBy: ctx.userId, updatedBy: ctx.userId });
      }
    }
  }
  if (rows.length) await ExamSitting.create(rows, { session: db, ordered: true });
  const stale = existing.filter((s) => !wanted.has(key(s.classOfferingId, s.subjectId, s.partKey)) && !s.date).map((s) => s._id);
  if (stale.length) {
    await ExamSitting.deleteMany({ tenantId: ctx.tenantId, _id: { $in: stale } }, { session: db });
    await ExamSeat.deleteMany({ tenantId: ctx.tenantId, sittingId: { $in: stale } }, { session: db });
  }
  return { added: rows.length, removed: stale.length };
}

export async function generatePapers(ctx: ServiceContext, examId: string): Promise<{ added: number; removed: number; exam: ExamDTO }> {
  const exam = await planningExam(ctx, examId);
  const result = await withTransaction(async (db) => {
    const r = await syncPapers(ctx, exam, db);
    if (r.added || r.removed) {
      await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId }, { $set: { changedSincePublish: exam.publishedVersion !== null, updatedBy: ctx.userId } }, { session: db });
      await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.papers_generated', locationId: exam.locationId, metadata: r });
    }
    return r;
  });
  return { ...result, exam: await getExam(ctx, examId) };
}

/** An exam whose plan can still change (Draft or Planned). */
export async function planningExam(ctx: ServiceContext, examId: string): Promise<ExamDoc> {
  const exam = await loadExam(ctx, examId);
  if (!EXAM_PLANNING_STATUSES.includes(exam.status)) throw new AppError('EXAM_NOT_EDITABLE', exam.status === 'CANCELLED' ? 'This exam was cancelled.' : 'Marks entry has started, so the plan of this exam cannot change.');
  assertSessionOpen(await loadSession(ctx, exam.academicSessionId));
  return exam;
}

// ───────────────────────────────────────────────────────────── create, edit, cancel

export async function createExam(ctx: ServiceContext, data: CreateExamData): Promise<ExamDTO> {
  const { session } = await campusAndSession(ctx, data.locationId, data.academicSessionId);
  assertSessionOpen(session);
  const rules = await activeRules(ctx, data.locationId, data.academicSessionId);
  if (!rules) throw new AppError('NO_ACTIVE_EXAM_RULES');
  const fields: ExamFields = { classOfferingIds: [...new Set(data.classOfferingIds)], subjectIds: data.subjectIds ? [...new Set(data.subjectIds)] : null, startDate: data.startDate, endDate: data.endDate, marksDueDate: data.marksDueDate, termId: data.termId ?? null, combineKey: data.combineKey ?? null, layoutId: data.layoutId ?? null };
  await checkFields(ctx, data, rules, fields);
  const school = await requireSchool(ctx);
  const id = await withTransaction(async (db) => {
    const [doc] = await Exam.create(
      [{ tenantId: ctx.tenantId, schoolId: school._id, locationId: data.locationId, academicSessionId: data.academicSessionId, name: data.name, type: data.type, ...fields, rulesId: rules._id, rulesVersion: rules.versionNumber, instructions: data.instructions ?? '', status: 'DRAFT', createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    const papers = await syncPapers(ctx, doc!.toObject() as ExamDoc, db);
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: doc!._id, action: 'exam.created', locationId: data.locationId, metadata: { name: data.name, type: data.type, rulesId: rules._id, rulesVersion: rules.versionNumber, papers: papers.added } });
    await emitExamEvent(db, ctx.tenantId, 'exam.created', { examId: doc!._id, locationId: data.locationId, academicSessionId: data.academicSessionId });
    return doc!._id;
  });
  return getExam(ctx, id);
}

const EDITABLE = ['name', 'type', 'termId', 'combineKey', 'classOfferingIds', 'subjectIds', 'startDate', 'endDate', 'marksDueDate', 'layoutId', 'instructions'] as const;

export async function updateExam(ctx: ServiceContext, examId: string, data: UpdateExamData): Promise<ExamDTO> {
  const exam = await planningExam(ctx, examId);
  if (exam.revision !== data.revision) throw new AppError('STALE_VERSION', undefined, { revision: exam.revision });
  const next = { ...exam, ...Object.fromEntries(EDITABLE.filter((k) => data[k] !== undefined).map((k) => [k, data[k]])) } as ExamDoc;
  next.classOfferingIds = [...new Set(next.classOfferingIds)];
  const rules = await ExamRules.findOne({ _id: exam.rulesId, tenantId: ctx.tenantId }).lean<ExamRulesDoc>();
  if (!rules) throw AppError.notFound('The Exam Rules of this exam were not found.');
  await checkFields(ctx, exam, rules, next);
  const changes = EDITABLE.filter((k) => JSON.stringify(exam[k]) !== JSON.stringify(next[k]));
  if (changes.length === 0) return getExam(ctx, examId);
  const removedClasses = exam.classOfferingIds.filter((id) => !next.classOfferingIds.includes(id));
  const removedSections = (await sectionsOf(ctx, removedClasses)).map((s) => s.sectionOfferingId);
  await withTransaction(async (db) => {
    const $set = { ...Object.fromEntries(changes.map((k) => [k, next[k]])), sectionLists: exam.sectionLists.filter((l) => !removedSections.includes(l.sectionOfferingId)), updatedBy: ctx.userId };
    const res = await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId, revision: exam.revision }, { $set, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    if (removedSections.length) await ExamCandidate.deleteMany({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: { $in: removedSections } }, { session: db });
    const papers = changes.some((k) => k === 'classOfferingIds' || k === 'subjectIds') ? await syncPapers(ctx, next, db) : { added: 0, removed: 0 };
    if (exam.publishedVersion !== null && (papers.added || papers.removed || changes.some((k) => k === 'startDate' || k === 'endDate'))) await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId }, { $set: { changedSincePublish: true } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.updated', locationId: exam.locationId, changes: changes.map((k) => ({ field: k, from: exam[k] as never, to: next[k] as never })), metadata: papers });
  });
  return getExam(ctx, examId);
}

/** Cancelling keeps everything (nothing is deleted) and says why. Released exams are never cancelled. */
export async function cancelExam(ctx: ServiceContext, examId: string, data: CancelExamData): Promise<ExamDTO> {
  const exam = await loadExam(ctx, examId);
  if (['RELEASED', 'CLOSED', 'CANCELLED'].includes(exam.status)) throw new AppError('EXAM_NOT_EDITABLE', exam.status === 'CANCELLED' ? 'This exam is already cancelled.' : 'Released results cannot be cancelled.');
  if (await ExamReportCard.exists({ tenantId: ctx.tenantId, examId, releasedAt: { $ne: null } })) throw new AppError('EXAM_NOT_EDITABLE', 'Some report cards of this exam are released, so it cannot be cancelled.');
  await withTransaction(async (db) => {
    await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId }, { $set: { status: 'CANCELLED', cancelReason: data.reason, cancelledAt: new Date(), cancelledBy: ctx.userId, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.cancelled', locationId: exam.locationId, changes: [{ field: 'status', from: exam.status, to: 'CANCELLED' }], metadata: { reason: data.reason } });
    await emitExamEvent(db, ctx.tenantId, 'exam.cancelled', { examId: exam._id, locationId: exam.locationId });
  });
  return getExam(ctx, examId);
}
