import type { ExamDecideData, ExamGraceDTO, ExamRejectData, ExamResultBriefDTO, ProposeGraceData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { hundredths, marksText } from './calc';
import { assertNotMaker, emitExamEvent, recordExamAudit, userNames } from './context';
import { ExamCandidate, ExamGrace, type ExamCandidateDoc, type ExamDoc, type ExamGraceDoc } from './models';
import { examPlan, loadExam, type ExamPlan } from './plan';
import { calculateStudent, sectionInputs, type SectionInputs } from './results.engine';
import { resultsExam, sectionOf } from './results.service';

/**
 * Grace marks: only when the Exam Rules allow them, never above the cap for one subject, added to the subject total (the marks on the
 * sheet never change) and approved by someone other than the person who proposed them. An approved grace makes the section's results out
 * of date, so they are worked out again before release.
 */

const capText = (cap: number | null) => (cap === null ? 'No cap is set in the Exam Rules.' : `Up to ${marksText(hundredths(cap))} ${cap === 1 ? 'mark' : 'marks'} a subject.`);

function brief(inputs: SectionInputs, studentId: string, subjectId: string, grace: ExamGraceDoc[]): ExamResultBriefDTO | null {
  const student = inputs.students.find((s) => s.studentId === studentId);
  if (!student) return null;
  const r = calculateStudent({ ...inputs, grace }, student);
  const subject = r.subjects.find((s) => s.subjectId === subjectId);
  return subject ? { total: subject.total, outOf: subject.outOf, grade: subject.grade, outcome: subject.outcome } : null;
}

async function toDTOs(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, rows: ExamGraceDoc[]): Promise<ExamGraceDTO[]> {
  const users = await userNames(ctx, rows.flatMap((g) => [g.proposedBy, g.decidedBy ?? '']));
  const inputsBySection = new Map<string, SectionInputs>();
  for (const id of [...new Set(rows.map((g) => g.sectionOfferingId))]) inputsBySection.set(id, await sectionInputs(ctx, exam, plan, sectionOf(plan, id)));
  const content = plan.rules.content;
  return rows.map((g) => {
    const inputs = inputsBySection.get(g.sectionOfferingId)!;
    const others = inputs.grace.filter((x) => x._id !== g._id);
    const whyNotDecide = g.status !== 'PENDING' ? 'Already decided.' : !can(ctx, 'exam:result:approve') ? 'Only an exam approver can decide grace marks.' : g.proposedBy === ctx.userId ? 'You proposed this, so someone else approves it.' : null;
    return {
      graceId: g._id,
      examId: g.examId,
      studentId: g.studentId,
      fullName: inputs.students.find((s) => s.studentId === g.studentId)?.fullName ?? 'Student',
      sectionLabel: inputs.section.label,
      subjectId: g.subjectId,
      subjectName: plan.subjectNames.get(g.subjectId) ?? 'Subject',
      amount: marksText(g.amount),
      reason: g.reason,
      status: g.status,
      proposedBy: users.get(g.proposedBy) ?? null,
      proposedAt: g.createdAt.toISOString(),
      decidedBy: g.decidedBy ? (users.get(g.decidedBy) ?? null) : null,
      decidedAt: g.decidedAt?.toISOString() ?? null,
      note: g.note,
      before: brief(inputs, g.studentId, g.subjectId, others),
      after: brief(inputs, g.studentId, g.subjectId, [...others, g]),
      capText: capText(content.grace.capPerSubject),
      canDecide: whyNotDecide === null,
      whyNotDecide,
    };
  });
}

export async function listGrace(ctx: ServiceContext, examId: string): Promise<ExamGraceDTO[]> {
  const exam = await resultsExam(ctx, examId);
  const rows = await ExamGrace.find({ tenantId: ctx.tenantId, examId }).sort({ createdAt: -1 }).lean<ExamGraceDoc[]>();
  return toDTOs(ctx, exam, await examPlan(ctx, exam), rows);
}

/** Proposes grace for one student and subject. Refused when the rules do not allow grace or it would go over the cap. */
export async function proposeGrace(ctx: ServiceContext, examId: string, data: ProposeGraceData): Promise<ExamGraceDTO> {
  const exam = await resultsExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const rules = plan.rules.content.grace;
  if (!rules.allowed) throw new AppError('EXAM_GRACE_NOT_ALLOWED');
  const candidate = await ExamCandidate.findOne({ tenantId: ctx.tenantId, examId, studentId: data.studentId, removedAt: null, notTaking: false }).lean<ExamCandidateDoc>();
  if (!candidate) throw AppError.notFound('This student is not taking this exam.');
  if (!candidate.subjects.some((s) => s.subjectId === data.subjectId && s.taking)) throw AppError.validation({ subjectId: 'This student does not take this subject in this exam.' });
  const amount = hundredths(data.amount);
  if (rules.capPerSubject !== null) {
    const given = await ExamGrace.find({ tenantId: ctx.tenantId, examId, studentId: data.studentId, subjectId: data.subjectId, status: { $in: ['PENDING', 'APPROVED'] } }).select('amount').lean<{ amount: number }[]>();
    const used = given.reduce((s, g) => s + g.amount, 0);
    const cap = hundredths(rules.capPerSubject);
    if (used + amount > cap) throw new AppError('EXAM_GRACE_OVER_CAP', `${capText(rules.capPerSubject)} ${used ? `${marksText(used)} already given or waiting, so at most ${marksText(Math.max(0, cap - used))} more.` : ''}`.trim(), { cap: rules.capPerSubject, used: used / 100 });
  }
  const id = await withTransaction(async (db) => {
    const [doc] = await ExamGrace.create(
      [{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId, locationId: exam.locationId, sectionOfferingId: candidate.sectionOfferingId, studentId: data.studentId, subjectId: data.subjectId, amount, reason: data.reason, status: 'PENDING', proposedBy: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    await recordExamAudit(ctx, db, { entityType: 'exam_grace', entityId: doc!._id, action: 'exam_grace.proposed', locationId: exam.locationId, metadata: { examId, studentId: data.studentId, subjectId: data.subjectId, amount: data.amount } });
    await emitExamEvent(db, ctx.tenantId, 'exam.grace.proposed', { examId, graceId: doc!._id });
    return doc!._id;
  });
  return (await toDTOs(ctx, exam, plan, [(await ExamGrace.findOne({ tenantId: ctx.tenantId, _id: id }).lean<ExamGraceDoc>())!]))[0]!;
}

/** Approve or reject: never by the person who proposed it. */
export async function decideGrace(ctx: ServiceContext, graceId: string, approve: boolean, data: ExamDecideData | ExamRejectData): Promise<ExamGraceDTO> {
  const grace = await ExamGrace.findOne({ tenantId: ctx.tenantId, _id: graceId }).lean<ExamGraceDoc>();
  if (!grace) throw AppError.notFound('Grace marks not found.');
  const exam = await loadExam(ctx, grace.examId).catch(() => {
    throw AppError.notFound('Grace marks not found.');
  });
  if (grace.status !== 'PENDING') throw new AppError('EXAM_DECISION_TAKEN');
  assertNotMaker(ctx, [grace.proposedBy]);
  const status = approve ? 'APPROVED' : 'REJECTED';
  await withTransaction(async (db) => {
    const res = await ExamGrace.updateOne({ _id: graceId, tenantId: ctx.tenantId, status: 'PENDING' }, { $set: { status, decidedBy: ctx.userId, decidedAt: new Date(), note: data.note ?? null, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('EXAM_DECISION_TAKEN');
    await recordExamAudit(ctx, db, { entityType: 'exam_grace', entityId: graceId, action: `exam_grace.${approve ? 'approved' : 'rejected'}`, locationId: exam.locationId, changes: [{ field: 'status', from: 'PENDING', to: status }], metadata: { examId: exam._id, studentId: grace.studentId, subjectId: grace.subjectId, amount: grace.amount / 100 } });
    await emitExamEvent(db, ctx.tenantId, 'exam.grace.decided', { examId: exam._id, graceId, status });
  });
  const plan = await examPlan(ctx, exam);
  return (await toDTOs(ctx, exam, plan, [(await ExamGrace.findOne({ tenantId: ctx.tenantId, _id: graceId }).lean<ExamGraceDoc>())!]))[0]!;
}
