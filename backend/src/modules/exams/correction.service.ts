import type { ClientSession } from 'mongoose';
import { EXAM_OUTCOME_LABELS, type CorrectionListQuery, type CreateSupplementaryData, type ExamCorrectionDTO, type ExamCorrectionImpactDTO, type ExamDTO, type ExamDecideData, type ExamRejectData, type PreviewCorrectionData, type RequestCorrectionData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { assertNotMaker, assertSessionOpen, campusAndSession, emitExamEvent, loadSession, recordExamAudit, userNames } from './context';
import { getExam, syncPapers } from './exam.service';
import { cellText, parseCell, sameCell, storedOf, type SheetColumn } from './marks.cells';
import { cellKey, examFacts, shapesFor } from './marks.context';
import { Exam, ExamCandidate, ExamCorrection, ExamMark, ExamMarkHistory, ExamMarkSheet, ExamQuery, ExamReportCard, ExamResultRun, type ExamResultRunDoc, type ExamCandidateDoc, type ExamCorrectionDoc, type ExamDoc, type ExamMarkDoc, type ExamMarkSheetDoc, type StoredCell } from './models';
import { examPlan, loadExam, studentNames, type ExamPlan } from './plan';
import { buildCardsFor } from './reportcard.service';
import { calculateStudent, sectionInputs, type StudentResult } from './results.engine';
import { latestRun, saveRun, sectionOf } from './results.service';

/**
 * Corrections change an approved (or released) mark. Each shows its impact first (totals, grade, outcome, report card, the year's result),
 * is approved by someone other than the person who asked, writes a new revision of the mark (the old one stays in its history) and works the
 * section out again. The student's released card stays current until the new version is released. Supplementary exams give chosen
 * students a second attempt in chosen subjects; both attempts are kept and the rules pick which one counts.
 */

// ───────────────────────────────────────────────────────────── impact

async function sheetColumn(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, sheet: ExamMarkSheetDoc, studentId: string, partKey: string): Promise<{ column: SheetColumn; markDecimals: number }> {
  const f = await examFacts(ctx, exam, plan);
  const [shape] = await shapesFor(ctx, f, [sheet]);
  if (!shape!.rows.some((r) => r.studentId === studentId)) throw AppError.notFound('This student is not on this marks sheet.');
  const column = shape!.columns.find((c) => c.key === partKey);
  if (!column) throw AppError.validation({ partKey: 'Choose a column of this sheet.' });
  return { column, markDecimals: shape!.markDecimals };
}

const brief = (r: StudentResult | null, subjectId: string | null) => {
  const s = r?.subjects.find((x) => x.subjectId === subjectId) ?? null;
  return { total: r?.total ?? null, outOf: r?.outOf ?? null, grade: r?.grade ?? null, outcome: r?.outcome ?? 'NOT_APPLICABLE', subjectTotal: s?.total ?? null, subjectGrade: s?.grade ?? null };
};

/** What a new value would change, worked out now, in words. Nothing is saved. */
async function impactOf(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, sheet: ExamMarkSheetDoc, studentId: string, partKey: string, partName: string, next: StoredCell): Promise<ExamCorrectionImpactDTO> {
  const inputs = await sectionInputs(ctx, exam, plan, sectionOf(plan, sheet.sectionOfferingId));
  const student = inputs.students.find((s) => s.studentId === studentId);
  const current = inputs.marks.get(sheet._id)?.get(cellKey(studentId, partKey)) ?? null;
  const lines = [`${partName}: ${cellText(current) || 'blank'} → ${cellText(next) || 'blank'}.`];
  let before: StudentResult | null = null;
  let after: StudentResult | null = null;
  if (student && sheet.kind === 'SUBJECT') {
    before = calculateStudent(inputs, student);
    const marks = new Map(inputs.marks);
    const inner = new Map(marks.get(sheet._id) ?? []);
    inner.set(cellKey(studentId, partKey), { ...(current ?? {}), ...next, studentId, partKey, sheetId: sheet._id } as ExamMarkDoc);
    marks.set(sheet._id, inner);
    after = calculateStudent({ ...inputs, marks }, student);
    const b = brief(before, sheet.subjectId);
    const a = brief(after, sheet.subjectId);
    const subject = plan.subjectNames.get(sheet.subjectId ?? '') ?? 'Subject';
    if (b.subjectTotal !== a.subjectTotal) lines.push(`${subject} total ${b.subjectTotal ?? 'none'} → ${a.subjectTotal ?? 'none'}.`);
    if (b.subjectGrade !== a.subjectGrade) lines.push(`${subject} grade ${b.subjectGrade ?? 'none'} → ${a.subjectGrade ?? 'none'}.`);
    if (before.percent !== after.percent) lines.push(`Exam percentage ${before.percent ?? 'none'}% → ${after.percent ?? 'none'}%.`);
    if (before.outcome !== after.outcome) lines.push(`Result ${EXAM_OUTCOME_LABELS[before.outcome]} → ${EXAM_OUTCOME_LABELS[after.outcome]}.`);
  }
  const cards = await ExamReportCard.find({ tenantId: ctx.tenantId, examId: exam._id, studentId }).select('current').lean<{ current: boolean }[]>();
  const reportCard: ExamCorrectionImpactDTO['reportCard'] = cards.some((c) => c.current) ? 'WILL_UPDATE' : cards.length ? 'NOT_RELEASED_YET' : 'NONE';
  if (reportCard === 'WILL_UPDATE') lines.push('The report card will be updated: a new version is released, and the old one stays in the history.');
  else if (reportCard === 'NOT_RELEASED_YET') lines.push('The report card is not released yet: it will be made again.');
  const promotion = exam.combineKey && before && after && before.outcome !== after.outcome ? "The year's result may change: the promotion screen will show it for review." : null;
  if (promotion) lines.push(promotion);
  return { lines, before: brief(before, sheet.subjectId), after: brief(after, sheet.subjectId), reportCard, promotion };
}

// ───────────────────────────────────────────────────────────── DTO

async function toDTOs(ctx: ServiceContext, rows: ExamCorrectionDoc[]): Promise<ExamCorrectionDTO[]> {
  if (rows.length === 0) return [];
  const exams = new Map<string, { exam: ExamDoc; plan: ExamPlan }>();
  for (const id of [...new Set(rows.map((r) => r.examId))]) {
    const exam = (await Exam.findOne({ tenantId: ctx.tenantId, _id: id }).lean<ExamDoc>())!;
    exams.set(id, { exam, plan: await examPlan(ctx, exam) });
  }
  const sheets = new Map((await ExamMarkSheet.find({ tenantId: ctx.tenantId, _id: { $in: rows.map((r) => r.sheetId) } }).lean<ExamMarkSheetDoc[]>()).map((s) => [s._id, s]));
  const [names, users] = await Promise.all([studentNames(ctx, rows.map((r) => r.studentId)), userNames(ctx, rows.flatMap((r) => [r.requestedBy, r.decidedBy ?? '']))]);
  return rows.map((c) => {
    const { exam, plan } = exams.get(c.examId)!;
    const sheet = sheets.get(c.sheetId);
    const part = sheet?.kind === 'SUBJECT' ? plan.classes.get(sheet.classOfferingId)?.subjects.find((s) => s.subjectId === sheet.subjectId)?.rules.parts.find((p) => p.key === c.partKey) : null;
    const coArea = sheet?.kind === 'CO_SCHOLASTIC' ? plan.classes.get(sheet.classOfferingId)?.group?.coScholastic.areas.find((a) => a.key === c.partKey) : null;
    const partName = part?.name ?? coArea?.name ?? (c.partKey === 'REMARK' ? 'Remark' : c.partKey);
    const whyNotDecide = c.status !== 'PENDING' ? 'Already decided.' : !can(ctx, 'exam:result:approve') ? 'Only an exam approver can decide corrections.' : c.requestedBy === ctx.userId ? 'You asked for this, so someone else approves it.' : null;
    return {
      correctionId: c._id,
      examId: c.examId,
      examName: exam.name,
      sheetId: c.sheetId,
      studentId: c.studentId,
      fullName: names.get(c.studentId) ?? 'Student',
      sectionOfferingId: c.sectionOfferingId,
      sectionLabel: plan.sections.find((s) => s.sectionOfferingId === c.sectionOfferingId)?.label ?? '',
      subjectName: sheet?.subjectId ? (plan.subjectNames.get(sheet.subjectId) ?? null) : null,
      partKey: c.partKey,
      partName,
      from: cellText(c.before) || 'blank',
      to: cellText(c.after) || 'blank',
      reason: c.reason,
      status: c.status,
      requestedBy: users.get(c.requestedBy) ?? null,
      requestedAt: c.createdAt.toISOString(),
      decidedBy: c.decidedBy ? (users.get(c.decidedBy) ?? null) : null,
      decidedAt: c.decidedAt?.toISOString() ?? null,
      note: c.note,
      impact: c.impact,
      canDecide: whyNotDecide === null,
      whyNotDecide,
      queryId: c.queryId,
      runId: c.runId,
    };
  });
}

async function loadCorrection(ctx: ServiceContext, correctionId: string) {
  const c = await ExamCorrection.findOne({ tenantId: ctx.tenantId, _id: correctionId }).lean<ExamCorrectionDoc>();
  if (!c) throw AppError.notFound('Correction not found.');
  const exam = await loadExam(ctx, c.examId).catch(() => {
    throw AppError.notFound('Correction not found.');
  });
  return { c, exam };
}

export async function getCorrection(ctx: ServiceContext, correctionId: string): Promise<ExamCorrectionDTO> {
  const { c } = await loadCorrection(ctx, correctionId);
  return (await toDTOs(ctx, [c]))[0]!;
}

export async function listCorrections(ctx: ServiceContext, q: CorrectionListQuery): Promise<ExamCorrectionDTO[]> {
  await campusAndSession(ctx, q.locationId, q.academicSessionId);
  const rows = await ExamCorrection.find({ tenantId: ctx.tenantId, locationId: q.locationId, academicSessionId: q.academicSessionId, ...(q.examId ? { examId: q.examId } : {}), ...(q.status === 'ALL' ? {} : { status: q.status }) })
    .sort({ createdAt: -1 })
    .limit(200)
    .lean<ExamCorrectionDoc[]>();
  return toDTOs(ctx, rows);
}

// ───────────────────────────────────────────────────────────── ask, approve, reject

/** Checks a change to an approved mark (typed like a marks sheet cell) and works out what it would do. Saves nothing. */
async function checkCorrection(ctx: ServiceContext, data: PreviewCorrectionData) {
  const sheet = await ExamMarkSheet.findOne({ tenantId: ctx.tenantId, _id: data.sheetId }).lean<ExamMarkSheetDoc>();
  if (!sheet) throw AppError.notFound('Marks sheet not found.');
  const exam = await loadExam(ctx, sheet.examId).catch(() => {
    throw AppError.notFound('Marks sheet not found.');
  });
  if (sheet.status !== 'APPROVED') throw new AppError('EXAM_CORRECTION_NOT_ALLOWED');
  const plan = await examPlan(ctx, exam);
  const { column, markDecimals } = await sheetColumn(ctx, exam, plan, sheet, data.studentId, data.partKey);
  if (column.private) throw AppError.validation({ partKey: 'The private note is never on the report card. Change it on the sheet before approval.' });
  const parsed = parseCell(column, { value: data.value, reason: data.cellReason ?? null }, markDecimals);
  if (!parsed.ok) throw new AppError('EXAM_CELL_INVALID', parsed.message, { cells: [{ studentId: data.studentId, partKey: data.partKey, input: data.value, message: parsed.message }] });
  if (parsed.cell.status === 'EX' && !parsed.cell.reason) throw AppError.validation({ cellReason: 'Say why the student is exempt.' });
  if (parsed.cell.status === 'BLANK' && column.required) throw AppError.validation({ value: 'A correction cannot leave a mark blank. Type the marks, or AB, EX or LT.' });
  const current = await ExamMark.findOne({ tenantId: ctx.tenantId, sheetId: sheet._id, studentId: data.studentId, partKey: data.partKey }).lean<ExamMarkDoc>();
  if (sameCell(current ? storedOf(current) : null, parsed.cell)) throw AppError.validation({ value: 'That is already the saved value.' });
  if (await ExamCorrection.exists({ tenantId: ctx.tenantId, sheetId: sheet._id, studentId: data.studentId, partKey: data.partKey, status: 'PENDING' })) throw new AppError('CONFLICT', 'A correction of this mark is already waiting for approval.');
  const impact = await impactOf(ctx, exam, plan, sheet, data.studentId, data.partKey, column.name, parsed.cell);
  return { sheet, exam, parsed, current, impact };
}

/** "What will change": the effect of a correction before anyone asks for it. */
export async function previewCorrection(ctx: ServiceContext, data: PreviewCorrectionData): Promise<ExamCorrectionImpactDTO> {
  return (await checkCorrection(ctx, data)).impact;
}

/** Asks for a change to an approved mark, with its impact worked out. Nothing changes until someone else approves it. */
export async function requestCorrection(ctx: ServiceContext, data: RequestCorrectionData, db?: ClientSession): Promise<ExamCorrectionDTO> {
  const { sheet, exam, parsed, current, impact } = await checkCorrection(ctx, data);
  if (data.queryId && !(await ExamQuery.exists({ tenantId: ctx.tenantId, _id: data.queryId, studentId: data.studentId, examId: exam._id }))) throw AppError.validation({ queryId: "This question is about another student's result." });

  const write = async (s: ClientSession) => {
    const [doc] = await ExamCorrection.create(
      [
        {
          tenantId: ctx.tenantId,
          schoolId: exam.schoolId,
          examId: exam._id,
          locationId: exam.locationId,
          academicSessionId: exam.academicSessionId,
          sheetId: sheet._id,
          sectionOfferingId: sheet.sectionOfferingId,
          studentId: data.studentId,
          partKey: data.partKey,
          before: current ? storedOf(current) : storedOf({ status: 'BLANK' } as StoredCell),
          beforeVersion: current?.version ?? 0,
          after: parsed.cell,
          reason: data.reason,
          status: 'PENDING',
          impact,
          requestedBy: ctx.userId,
          queryId: data.queryId ?? null,
          createdBy: ctx.userId,
          updatedBy: ctx.userId,
        },
      ],
      { session: s },
    );
    if (data.queryId) await ExamQuery.updateOne({ tenantId: ctx.tenantId, _id: data.queryId }, { $set: { status: 'UNDER_REVIEW', correctionId: doc!._id, updatedBy: ctx.userId } }, { session: s });
    await recordExamAudit(ctx, s, { entityType: 'exam_correction', entityId: doc!._id, action: 'exam_correction.requested', locationId: exam.locationId, metadata: { examId: exam._id, sheetId: sheet._id, studentId: data.studentId, partKey: data.partKey, from: cellText(current), to: cellText(parsed.cell), queryId: data.queryId ?? null } });
    await emitExamEvent(s, ctx.tenantId, 'exam.correction.requested', { examId: exam._id, correctionId: doc!._id });
    return doc!._id;
  };
  const id = db ? await write(db) : await withTransaction(write);
  return getCorrection(ctx, id);
}

/**
 * Approve: someone other than the person who asked. Writes the new value as a new revision of the mark (the history keeps the old one),
 * then works the section out again. When the section's results were approved and only this student's result changes, the new calculation
 * is approved with the correction (its approver already saw that impact) and the student's new report card is made, ready to release.
 */
export async function approveCorrection(ctx: ServiceContext, correctionId: string, data: ExamDecideData): Promise<ExamCorrectionDTO> {
  const { c, exam } = await loadCorrection(ctx, correctionId);
  if (c.status !== 'PENDING') throw new AppError('EXAM_DECISION_TAKEN');
  assertNotMaker(ctx, [c.requestedBy]);
  const sheet = await ExamMarkSheet.findOne({ tenantId: ctx.tenantId, _id: c.sheetId }).lean<ExamMarkSheetDoc>();
  if (!sheet || sheet.status !== 'APPROVED') throw new AppError('EXAM_CORRECTION_NOT_ALLOWED');
  const current = await ExamMark.findOne({ tenantId: ctx.tenantId, sheetId: c.sheetId, studentId: c.studentId, partKey: c.partKey }).lean<ExamMarkDoc>();
  if ((current?.version ?? 0) !== c.beforeVersion) throw new AppError('STALE_VERSION', 'This mark changed after the correction was asked for. Ask for it again.');
  const now = new Date();
  await withTransaction(async (db) => {
    let doc: ExamMarkDoc | null;
    if (current) doc = await ExamMark.findOneAndUpdate({ _id: current._id, tenantId: ctx.tenantId, version: current.version }, { $set: { ...c.after, source: 'CORRECTION', updatedBy: ctx.userId }, $inc: { version: 1 } }, { session: db, returnDocument: 'after' }).lean<ExamMarkDoc>();
    else doc = (await ExamMark.create([{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId: exam._id, sheetId: c.sheetId, studentId: c.studentId, partKey: c.partKey, ...c.after, version: 1, source: 'CORRECTION', createdBy: c.requestedBy, updatedBy: ctx.userId }], { session: db }))[0]!.toObject() as ExamMarkDoc;
    if (!doc) throw new AppError('STALE_VERSION', 'This mark changed just now. Ask for the correction again.');
    await ExamMarkHistory.create([{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId: exam._id, sheetId: c.sheetId, markId: doc._id, studentId: c.studentId, partKey: c.partKey, ...storedOf(doc), version: doc.version, source: 'CORRECTION', changedBy: ctx.userId, changedAt: now }], { session: db });
    await ExamMarkSheet.updateOne({ tenantId: ctx.tenantId, _id: c.sheetId }, { $inc: { revision: 1 }, $set: { updatedBy: ctx.userId } }, { session: db });
    const res = await ExamCorrection.updateOne({ tenantId: ctx.tenantId, _id: c._id, status: 'PENDING' }, { $set: { status: 'APPROVED', decidedBy: ctx.userId, decidedAt: now, note: data.note ?? null, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('EXAM_DECISION_TAKEN');
    if (c.queryId) {
      const query = await ExamQuery.findOne({ tenantId: ctx.tenantId, _id: c.queryId }).select('answer').session(db).lean<{ answer: string | null }>();
      const answer = query?.answer ?? 'We checked the result and corrected the mark. The updated report card will be shared with you.';
      await ExamQuery.updateOne({ tenantId: ctx.tenantId, _id: c.queryId, status: { $in: ['OPEN', 'UNDER_REVIEW'] } }, { $set: { status: 'DECIDED', decision: 'CORRECTED', decidedBy: ctx.userId, decidedAt: now, answer, updatedBy: ctx.userId } }, { session: db });
    }
    await recordExamAudit(ctx, db, { entityType: 'exam_correction', entityId: c._id, action: 'exam_correction.approved', locationId: exam.locationId, changes: [{ field: c.partKey, from: cellText(c.before), to: cellText(c.after) }], metadata: { examId: exam._id, sheetId: c.sheetId, studentId: c.studentId, markVersion: doc.version } });
    await emitExamEvent(db, ctx.tenantId, 'exam.correction.decided', { examId: exam._id, correctionId: c._id, status: 'APPROVED' });
  });

  // Work the section out again, if it had results.
  const plan = await examPlan(ctx, exam);
  const last = await latestRun(ctx, exam._id, c.sectionOfferingId);
  if (last) {
    const inputs = await sectionInputs(ctx, exam, plan, sectionOf(plan, c.sectionOfferingId));
    if (inputs.unapproved.length === 0 && inputs.hash !== last.inputHash) {
      const runId = await saveRun(ctx, exam, plan, inputs, last, c.requestedBy, { by: ctx.userId, onlyFor: [c.studentId] });
      await ExamCorrection.updateOne({ tenantId: ctx.tenantId, _id: c._id }, { $set: { runId } });
      const run = await ExamResultRun.findOne({ tenantId: ctx.tenantId, _id: runId }).lean<ExamResultRunDoc>();
      const hadCard = await ExamReportCard.exists({ tenantId: ctx.tenantId, examId: exam._id, studentId: c.studentId });
      if (run?.status === 'APPROVED' && hadCard) await buildCardsFor(ctx, exam, plan, run, [c.studentId]).catch(() => null);
    }
  }
  return getCorrection(ctx, c._id);
}

export async function rejectCorrection(ctx: ServiceContext, correctionId: string, data: ExamRejectData): Promise<ExamCorrectionDTO> {
  const { c, exam } = await loadCorrection(ctx, correctionId);
  if (c.status !== 'PENDING') throw new AppError('EXAM_DECISION_TAKEN');
  assertNotMaker(ctx, [c.requestedBy]);
  const now = new Date();
  await withTransaction(async (db) => {
    const res = await ExamCorrection.updateOne({ tenantId: ctx.tenantId, _id: c._id, status: 'PENDING' }, { $set: { status: 'REJECTED', decidedBy: ctx.userId, decidedAt: now, note: data.note, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('EXAM_DECISION_TAKEN');
    if (c.queryId) await ExamQuery.updateOne({ tenantId: ctx.tenantId, _id: c.queryId, status: { $in: ['OPEN', 'UNDER_REVIEW'] } }, { $set: { status: 'DECIDED', decision: 'NOT_CORRECTED', answer: data.note, decidedBy: ctx.userId, decidedAt: now, updatedBy: ctx.userId } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_correction', entityId: c._id, action: 'exam_correction.rejected', locationId: exam.locationId, changes: [{ field: 'status', from: 'PENDING', to: 'REJECTED' }], metadata: { examId: exam._id, note: data.note } });
    await emitExamEvent(db, ctx.tenantId, 'exam.correction.decided', { examId: exam._id, correctionId: c._id, status: 'REJECTED' });
  });
  return getCorrection(ctx, c._id);
}

// ───────────────────────────────────────────────────────────── supplementary exams

/**
 * A second attempt for chosen students and subjects of a released exam: an exam of its own (same rules version, own dates, papers and
 * marks sheets) linked to the first. It has no report cards of its own: once its marks are approved, the first exam's results are out of
 * date, and working them out again uses the attempt the rules choose (both stay).
 */
export async function createSupplementary(ctx: ServiceContext, examId: string, data: CreateSupplementaryData): Promise<ExamDTO> {
  const first = await loadExam(ctx, examId);
  if (first.supplementaryOfExamId) throw new AppError('EXAM_SUPPLEMENTARY_NOT_ALLOWED', 'A supplementary exam cannot have a supplementary exam of its own. Make it from the first exam.');
  if (first.status !== 'RELEASED') throw new AppError('EXAM_SUPPLEMENTARY_NOT_ALLOWED');
  const session = await loadSession(ctx, first.academicSessionId);
  assertSessionOpen(session);
  if (data.startDate < session.startDate || data.endDate > session.endDate) throw AppError.validation({ startDate: `Choose dates inside the session (${session.startDate} to ${session.endDate}).` });
  if (data.endDate < data.startDate) throw AppError.validation({ endDate: 'The last day is before the first day.' });
  if (data.marksDueDate < data.endDate) throw AppError.validation({ marksDueDate: 'Marks are due on or after the last exam day.' });
  if (data.startDate <= first.endDate) throw AppError.validation({ startDate: `A supplementary exam starts after ${first.name} ends (${first.endDate}).` });
  const ids = data.students.map((s) => s.studentId);
  if (new Set(ids).size !== ids.length) throw AppError.validation({ students: 'Each student can only be chosen once.' });
  const candidates = await ExamCandidate.find({ tenantId: ctx.tenantId, examId, studentId: { $in: ids }, removedAt: null, notTaking: false }).lean<ExamCandidateDoc[]>();
  for (const s of data.students) {
    const c = candidates.find((x) => x.studentId === s.studentId);
    if (!c) throw AppError.validation({ students: 'Some of these students did not take this exam.' });
    if (s.subjectIds.some((id) => !c.subjects.some((x) => x.subjectId === id && x.taking))) throw AppError.validation({ students: 'Choose only subjects the student took in this exam.' });
  }
  const id = await withTransaction(async (db) => {
    const [doc] = await Exam.create(
      [
        {
          tenantId: ctx.tenantId,
          schoolId: first.schoolId,
          locationId: first.locationId,
          academicSessionId: first.academicSessionId,
          name: data.name ?? `${first.name} (Supplementary)`.slice(0, 80),
          type: first.type,
          termId: first.termId,
          combineKey: null,
          classOfferingIds: [...new Set(candidates.map((c) => c.classOfferingId))],
          subjectIds: [...new Set(data.students.flatMap((s) => s.subjectIds))],
          startDate: data.startDate,
          endDate: data.endDate,
          marksDueDate: data.marksDueDate,
          rulesId: first.rulesId,
          rulesVersion: first.rulesVersion,
          layoutId: null,
          instructions: data.instructions ?? first.instructions,
          status: 'DRAFT',
          supplementaryOfExamId: first._id,
          supplementaryStudents: data.students.map((s) => ({ ...s, sectionOfferingId: candidates.find((c) => c.studentId === s.studentId)!.sectionOfferingId })),
          createdBy: ctx.userId,
          updatedBy: ctx.userId,
        },
      ],
      { session: db },
    );
    const papers = await syncPapers(ctx, doc!.toObject() as ExamDoc, db);
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: doc!._id, action: 'exam.supplementary_created', locationId: first.locationId, metadata: { supplementaryOf: first._id, students: data.students.length, papers: papers.added } });
    await emitExamEvent(db, ctx.tenantId, 'exam.supplementary.created', { examId: doc!._id, supplementaryOf: first._id });
    return doc!._id;
  });
  return getExam(ctx, id);
}
