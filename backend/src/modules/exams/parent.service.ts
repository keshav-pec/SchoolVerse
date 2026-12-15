import type { ExamQueryStatus, CreateExamQueryData, DecideExamQueryData, ExamQueryDTO, ExamQueryListQuery, ParentExamDTO, ParentExamsDTO, ParentReportCardDTO } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { recordSecurityEvent } from '../../platform/identity/security-events';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { studentService } from '../students/context.service';
import { assertParentCanAccess, assertParentRole } from '../students/parent-access';
import { campusAndSession, clockOf, emitExamEvent, recordExamAudit } from './context';
import { requestCorrection } from './correction.service';
import { hallTicketsFor } from './hallticket.service';
import { Exam, ExamCandidate, ExamDateSheetVersion, ExamHold, ExamQuery, ExamReportCard, type ExamCandidateDoc, type ExamDateSheetVersionDoc, type ExamDoc, type ExamQueryDoc, type ExamReportCardDoc } from './models';
import { examPlan, loadExam, partOf, studentNames } from './plan';
import { dayText, pdfOf, updatedText } from './reportcard.service';

/**
 * What parents see of exams: their own child only, read through the guardian link on every request (another child is 404). Published date
 * sheets, released hall tickets and released report cards: never a draft, a private note or another student. A held student shows
 * "Results not yet released", with no reason. Parents can ask the school to check a released result; the office answers or raises a
 * correction (which someone else approves).
 */

async function access(ctx: ServiceContext, studentId: string) {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
}

const isHeld = async (ctx: ServiceContext, examId: string, studentId: string) => Boolean(await ExamHold.exists({ tenantId: ctx.tenantId, examId, studentId, liftedAt: null }));

/** The child's exams: date sheet (published), hall ticket (released), report cards (released, with current and updated markers). */
export async function parentExams(ctx: ServiceContext, studentId: string): Promise<ParentExamsDTO> {
  await access(ctx, studentId);
  const [names, context] = await Promise.all([studentNames(ctx, [studentId]), studentService.getStudentContext(ctx, { studentId }).catch(() => null)]);
  const candidates = await ExamCandidate.find({ tenantId: ctx.tenantId, studentId, removedAt: null, notTaking: false }).lean<ExamCandidateDoc[]>();
  const exams = await Exam.find({ tenantId: ctx.tenantId, _id: { $in: candidates.map((c) => c.examId) }, status: { $ne: 'CANCELLED' }, publishedVersion: { $ne: null } }).sort({ startDate: -1 }).lean<ExamDoc[]>();
  const out: ParentExamDTO[] = [];
  for (const exam of exams) {
    const c = candidates.find((x) => x.examId === exam._id)!;
    const plan = await examPlan(ctx, exam);
    const version = await ExamDateSheetVersion.findOne({ tenantId: ctx.tenantId, examId: exam._id, versionNumber: exam.publishedVersion }).lean<ExamDateSheetVersionDoc>();
    const taking = new Set(c.subjects.filter((s) => s.taking).map((s) => s.subjectId));
    const papers = (version?.papers ?? [])
      .filter((p) => p.classOfferingId === c.classOfferingId && taking.has(p.subjectId))
      .sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin)
      .map((p) => ({ subjectName: plan.subjectNames.get(p.subjectId) ?? 'Subject', partName: partOf(plan, p.classOfferingId, p.subjectId, p.partKey)?.name ?? p.partKey, date: p.date, startTime: clockOf(p.startMin), endTime: clockOf(p.startMin + p.durationMin) }));
    let hallTicket: ParentExamDTO['hallTicket'] = null;
    if (exam.hallTicketsReleasedAt) {
      const tickets = await hallTicketsFor(ctx, exam, c.sectionOfferingId).catch(() => null);
      const mine = tickets?.tickets.find((t) => t.studentId === studentId);
      if (tickets && mine) hallTicket = { ...mine, examName: tickets.examName, schoolName: tickets.schoolName, instructions: tickets.instructions, signatureLabel: tickets.signatureLabel };
    }
    const held = await isHeld(ctx, exam._id, studentId);
    const cards = held ? [] : await ExamReportCard.find({ tenantId: ctx.tenantId, examId: exam._id, studentId, releasedAt: { $ne: null } }).sort({ versionNumber: -1 }).lean<ExamReportCardDoc[]>();
    out.push({
      examId: exam._id,
      name: exam.name,
      type: exam.type,
      startDate: exam.startDate,
      endDate: exam.endDate,
      dateSheet: { papers, changedText: (exam.publishedVersion ?? 0) > 1 && exam.publishedAt ? `Changed on ${await dayText(ctx, exam.publishedAt)}` : null },
      hallTicket,
      supplementaryOf: exam.supplementaryOfExamId ? ((await Exam.findOne({ tenantId: ctx.tenantId, _id: exam.supplementaryOfExamId }).select('name').lean<{ name: string }>())?.name ?? null) : null,
      results: {
        state: cards.some((x) => x.current) ? 'RELEASED' : 'NOT_RELEASED',
        cards: await Promise.all(cards.map(async (x) => ({ reportCardId: x._id, versionNumber: x.versionNumber, current: x.current, releasedAt: x.releasedAt!.toISOString(), updatedText: await updatedText(ctx, x) }))),
      },
    });
  }
  return { studentId, studentName: names.get(studentId) ?? 'Student', classLabel: context?.classSection?.label ?? null, exams: out };
}

/** A released card of this child (older released versions too, marked replaced). Anything else is 404. */
async function releasedCard(ctx: ServiceContext, studentId: string, cardId: string): Promise<ExamReportCardDoc> {
  await access(ctx, studentId);
  const card = await ExamReportCard.findOne({ tenantId: ctx.tenantId, _id: cardId, studentId, releasedAt: { $ne: null } }).lean<ExamReportCardDoc>();
  if (!card || (await isHeld(ctx, card.examId, studentId))) {
    await recordSecurityEvent({ tenantId: ctx.tenantId, type: 'PARENT_ACCESS_DENIED', actorUserId: ctx.userId, targetId: cardId, ip: ctx.ip ?? null, outcome: 'DENIED', metadata: { resource: 'exam_report_card' } });
    throw AppError.notFound('Report card not found.');
  }
  return card;
}

/** The subjects on a card: those of the student's class in this exam. */
async function cardSubjects(ctx: ServiceContext, exam: ExamDoc, card: ExamReportCardDoc) {
  const plan = await examPlan(ctx, exam);
  const classId = plan.sections.find((s) => s.sectionOfferingId === card.sectionOfferingId)?.classOfferingId ?? '';
  const candidate = await ExamCandidate.findOne({ tenantId: ctx.tenantId, examId: exam._id, studentId: card.studentId }).select('subjects').lean<Pick<ExamCandidateDoc, 'subjects'>>();
  return (plan.classes.get(classId)?.subjects ?? []).filter((s) => candidate?.subjects.some((x) => x.subjectId === s.subjectId && x.taking) ?? true);
}

export async function parentReportCard(ctx: ServiceContext, studentId: string, cardId: string): Promise<ParentReportCardDTO> {
  const card = await releasedCard(ctx, studentId, cardId);
  const exam = (await Exam.findOne({ tenantId: ctx.tenantId, _id: card.examId }).lean<ExamDoc>())!;
  return { reportCardId: card._id, examId: card.examId, examName: exam.name, versionNumber: card.versionNumber, current: card.current, releasedAt: card.releasedAt!.toISOString(), updatedText: await updatedText(ctx, card), replaced: !card.current, subjects: (await cardSubjects(ctx, exam, card)).map((s) => ({ subjectId: s.subjectId, name: s.name })), content: card.content };
}

/** The PDF of a released card. The guardian link is checked again on every download. */
export async function parentReportCardPdf(ctx: ServiceContext, studentId: string, cardId: string) {
  return pdfOf(await releasedCard(ctx, studentId, cardId));
}

// ───────────────────────────────────────────────────────────── result queries

async function queryDTOs(ctx: ServiceContext, rows: ExamQueryDoc[]): Promise<ExamQueryDTO[]> {
  if (rows.length === 0) return [];
  const exams = new Map<string, { exam: ExamDoc; plan: Awaited<ReturnType<typeof examPlan>> }>();
  for (const id of [...new Set(rows.map((r) => r.examId))]) {
    const exam = (await Exam.findOne({ tenantId: ctx.tenantId, _id: id }).lean<ExamDoc>())!;
    exams.set(id, { exam, plan: await examPlan(ctx, exam) });
  }
  const [names, cards] = await Promise.all([studentNames(ctx, rows.map((r) => r.studentId)), ExamReportCard.find({ tenantId: ctx.tenantId, _id: { $in: rows.map((r) => r.reportCardId) } }).select('versionNumber').lean<{ _id: string; versionNumber: number }[]>()]);
  return rows.map((q) => {
    const { exam, plan } = exams.get(q.examId)!;
    return {
      queryId: q._id,
      examId: q.examId,
      examName: exam.name,
      studentId: q.studentId,
      fullName: names.get(q.studentId) ?? 'Student',
      sectionOfferingId: q.sectionOfferingId,
      sectionLabel: plan.sections.find((s) => s.sectionOfferingId === q.sectionOfferingId)?.label ?? '',
      reportCardId: q.reportCardId,
      versionNumber: cards.find((c) => c._id === q.reportCardId)?.versionNumber ?? 1,
      subjectId: q.subjectId,
      subjectName: q.subjectId ? (plan.subjectNames.get(q.subjectId) ?? null) : null,
      category: q.category,
      message: q.message,
      status: q.status,
      decision: q.decision,
      answer: q.answer,
      createdAt: q.createdAt.toISOString(),
      decidedAt: q.decidedAt?.toISOString() ?? null,
      correctionId: q.correctionId,
    };
  });
}

export async function parentQueries(ctx: ServiceContext, studentId: string): Promise<ExamQueryDTO[]> {
  await access(ctx, studentId);
  const rows = await queryDTOs(ctx, await ExamQuery.find({ tenantId: ctx.tenantId, studentId }).sort({ createdAt: -1 }).lean<ExamQueryDoc[]>());
  // A message written with a correction reaches the parent only once someone has decided that correction.
  return rows.map((q) => (q.status === 'OPEN' || q.status === 'UNDER_REVIEW' ? { ...q, answer: null, correctionId: null } : q));
}

/** "Ask About This Result": about a released card of this child. Nothing changes until the school decides. */
export async function createQuery(ctx: ServiceContext, studentId: string, data: CreateExamQueryData): Promise<ExamQueryDTO> {
  const card = await releasedCard(ctx, studentId, data.reportCardId);
  const exam = (await Exam.findOne({ tenantId: ctx.tenantId, _id: card.examId }).lean<ExamDoc>())!;
  if (data.subjectId && !(await cardSubjects(ctx, exam, card)).some((s) => s.subjectId === data.subjectId)) throw AppError.validation({ subjectId: 'Choose a subject on this report card.' });
  const open = await ExamQuery.countDocuments({ tenantId: ctx.tenantId, studentId, examId: exam._id, status: { $in: ['OPEN', 'UNDER_REVIEW'] } });
  if (open >= 5) throw new AppError('CONFLICT', 'You already have 5 questions about this exam waiting for an answer.');
  const id = await withTransaction(async (db) => {
    const [doc] = await ExamQuery.create(
      [{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId: exam._id, locationId: exam.locationId, academicSessionId: exam.academicSessionId, studentId, sectionOfferingId: card.sectionOfferingId, reportCardId: card._id, askedByUserId: ctx.userId, subjectId: data.subjectId ?? null, category: data.category, message: data.message, status: 'OPEN', createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    await recordExamAudit(ctx, db, { entityType: 'exam_query', entityId: doc!._id, action: 'exam_query.raised', locationId: exam.locationId, metadata: { examId: exam._id, studentId, reportCardId: card._id, category: data.category } });
    await emitExamEvent(db, ctx.tenantId, 'exam.query.raised', { examId: exam._id, queryId: doc!._id });
    return doc!._id;
  });
  return (await queryDTOs(ctx, [(await ExamQuery.findOne({ tenantId: ctx.tenantId, _id: id }).lean<ExamQueryDoc>())!]))[0]!;
}

/** The office's inbox: open questions at a campus (ACTIVE = sent or being checked). */
export async function listQueries(ctx: ServiceContext, q: ExamQueryListQuery): Promise<ExamQueryDTO[]> {
  await campusAndSession(ctx, q.locationId, q.academicSessionId);
  const wanted: ExamQueryStatus[] | null = q.status === 'ALL' ? null : q.status === 'ACTIVE' ? ['OPEN', 'UNDER_REVIEW'] : [q.status];
  const status = wanted ? { status: { $in: wanted } } : {};
  return queryDTOs(ctx, await ExamQuery.find({ tenantId: ctx.tenantId, locationId: q.locationId, academicSessionId: q.academicSessionId, ...status }).sort({ createdAt: 1 }).limit(300).lean<ExamQueryDoc[]>());
}

async function loadQuery(ctx: ServiceContext, queryId: string) {
  const query = await ExamQuery.findOne({ tenantId: ctx.tenantId, _id: queryId }).lean<ExamQueryDoc>();
  if (!query) throw AppError.notFound('Question not found.');
  const exam = await loadExam(ctx, query.examId).catch(() => {
    throw AppError.notFound('Question not found.');
  });
  return { query, exam };
}

/** No Change (the answer goes to the parent) or Raise Correction (marks do not change until someone else approves it). */
export async function decideQuery(ctx: ServiceContext, queryId: string, data: DecideExamQueryData): Promise<ExamQueryDTO> {
  const { query, exam } = await loadQuery(ctx, queryId);
  if (query.status === 'DECIDED' || query.status === 'CLOSED') throw new AppError('EXAM_QUERY_CLOSED');
  if (query.correctionId && query.status === 'UNDER_REVIEW') throw new AppError('CONFLICT', 'A correction for this question is waiting for approval.');
  if (data.decision === 'NO_CHANGE') {
    await withTransaction(async (db) => {
      await ExamQuery.updateOne({ tenantId: ctx.tenantId, _id: queryId }, { $set: { status: 'DECIDED', decision: 'NO_CHANGE', answer: data.answer, decidedBy: ctx.userId, decidedAt: new Date(), updatedBy: ctx.userId } }, { session: db });
      await recordExamAudit(ctx, db, { entityType: 'exam_query', entityId: queryId, action: 'exam_query.no_change', locationId: exam.locationId, changes: [{ field: 'status', from: query.status, to: 'DECIDED' }], metadata: { examId: exam._id } });
      await emitExamEvent(db, ctx.tenantId, 'exam.query.decided', { examId: exam._id, queryId, decision: 'NO_CHANGE' });
    });
  } else {
    if (data.correction.studentId !== query.studentId) throw AppError.validation({ correction: "Correct this student's own marks." });
    if (data.answer) await ExamQuery.updateOne({ tenantId: ctx.tenantId, _id: queryId }, { $set: { answer: data.answer, updatedBy: ctx.userId } });
    await requestCorrection(ctx, { ...data.correction, queryId });
  }
  return (await queryDTOs(ctx, [(await ExamQuery.findOne({ tenantId: ctx.tenantId, _id: queryId }).lean<ExamQueryDoc>())!]))[0]!;
}

export async function closeQuery(ctx: ServiceContext, queryId: string): Promise<ExamQueryDTO> {
  const { query, exam } = await loadQuery(ctx, queryId);
  if (query.status !== 'DECIDED') throw new AppError('CONFLICT', query.status === 'CLOSED' ? 'This question is already closed.' : 'Answer the question before closing it.');
  await withTransaction(async (db) => {
    await ExamQuery.updateOne({ tenantId: ctx.tenantId, _id: queryId, status: 'DECIDED' }, { $set: { status: 'CLOSED', updatedBy: ctx.userId } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_query', entityId: queryId, action: 'exam_query.closed', locationId: exam.locationId, changes: [{ field: 'status', from: 'DECIDED', to: 'CLOSED' }] });
  });
  return (await queryDTOs(ctx, [(await ExamQuery.findOne({ tenantId: ctx.tenantId, _id: queryId }).lean<ExamQueryDoc>())!]))[0]!;
}
