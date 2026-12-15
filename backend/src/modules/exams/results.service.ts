import {
  EXAM_MARKS_STATUSES,
  EXAM_RESULT_STEPS,
  EXAM_SHEET_KIND_LABELS,
  type CalculateResultsData,
  type ExamAttentionRowDTO,
  type ExamResultExplainDTO,
  type ExamResultRunDTO,
  type ExamResultStep,
  type ExamResultsReadinessDTO,
  type ExamResultsSectionDTO,
  type ExamStudentResultDTO,
} from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { attendanceService } from '../attendance/attendanceService';
import { AcademicTerm } from '../academic/session.model';
import { assertNotMaker, emitExamEvent, employeeNames, recordExamAudit, requireSchool, todayAtSchool, userNames, type SectionFact } from './context';
import { stateLabel } from './marks.context';
import { Exam, ExamHold, ExamLayout, ExamMarkSheet, ExamReportCard, ExamResult, ExamResultRun, type ExamDoc, type ExamHoldDoc, type ExamReportCardDoc, type ExamResultDoc, type ExamResultRunDoc } from './models';
import { examPlan, listHash, liveList, loadExam, studentNames, type ExamPlan } from './plan';
import { calculateStudent, outcomeText, sectionInputs, type SectionInputs } from './results.engine';

/**
 * Results: worked out per section from approved marks only, approved by someone other than the person who worked them out, and never
 * released while out of date. The readiness view says, per section, what still stands in the way and who should fix it.
 */

// ───────────────────────────────────────────────────────────── shared loading

/** An exam whose marks entry has started (results can only come after that). */
export async function resultsExam(ctx: ServiceContext, examId: string): Promise<ExamDoc> {
  const exam = await loadExam(ctx, examId);
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) throw new AppError('EXAM_MARKS_NOT_OPEN', exam.status === 'CANCELLED' ? 'This exam was cancelled.' : 'Marks entry has not started for this exam, so there are no results yet.');
  return exam;
}

export function sectionOf(plan: ExamPlan, sectionId: string): SectionFact {
  const section = plan.sections.find((s) => s.sectionOfferingId === sectionId);
  if (!section) throw AppError.notFound('This section is not part of the exam.');
  return section;
}

export const latestRun = (ctx: ServiceContext, examId: string, sectionId: string) =>
  ExamResultRun.findOne({ tenantId: ctx.tenantId, examId, sectionOfferingId: sectionId }).sort({ runNumber: -1 }).lean<ExamResultRunDoc>();

/** The dates the report card's attendance covers: the exam's term (when it has one), otherwise the session up to the exam's last day. */
export async function attendancePeriod(ctx: ServiceContext, exam: ExamDoc): Promise<{ from?: string; to: string }> {
  const today = await todayAtSchool(ctx);
  const to = exam.endDate < today ? exam.endDate : today;
  if (!exam.termId) return { to };
  const term = await AcademicTerm.findOne({ tenantId: ctx.tenantId, _id: exam.termId }).select('startDate').lean<{ startDate: string }>();
  return { from: term?.startDate, to };
}

// ───────────────────────────────────────────────────────────── calculate

/**
 * Works out the results of the chosen sections. Every SUBJECT sheet of a section must be approved (`EXAM_RESULTS_NOT_READY` lists the
 * rest). The same inputs as the section's last calculation give that run back (`replayed`), never a second one.
 */
export async function calculate(ctx: ServiceContext, examId: string, data: CalculateResultsData): Promise<ExamResultRunDTO[]> {
  const exam = await resultsExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const sections = [...new Set(data.sectionIds)].map((id) => sectionOf(plan, id));
  const all = await Promise.all(sections.map((s) => sectionInputs(ctx, exam, plan, s)));
  const waiting = all.flatMap((i) => i.unapproved.map((sheet) => ({ sheetId: sheet._id, title: `${i.section.label} · ${plan.subjectNames.get(sheet.subjectId ?? '') ?? EXAM_SHEET_KIND_LABELS[sheet.kind]}` })));
  if (waiting.length) throw new AppError('EXAM_RESULTS_NOT_READY', `Approve these marks sheets first: ${waiting.map((w) => w.title).join(', ')}.`, { sheets: waiting });
  const empty = all.filter((i) => i.students.length === 0);
  if (empty.length) throw AppError.validation({ sectionIds: `${empty.map((i) => i.section.label).join(', ')} has nobody on the list for this exam.` });

  const out: ExamResultRunDTO[] = [];
  for (const inputs of all) {
    const last = await latestRun(ctx, exam._id, inputs.section.sectionOfferingId);
    if (last && last.inputHash === inputs.hash) {
      out.push(await runDTO(ctx, last, exam, plan, inputs, true));
      continue;
    }
    const runId = await saveRun(ctx, exam, plan, inputs, last, ctx.userId);
    const run = await ExamResultRun.findOne({ tenantId: ctx.tenantId, _id: runId }).lean<ExamResultRunDoc>();
    out.push(await runDTO(ctx, run!, exam, plan, inputs, false));
  }
  return out;
}

/**
 * Stores a new run (the section's older runs become REPLACED). Used by Calculate and by an approved correction: then `approve` approves the
 * new run at once, but only when the only students whose result changed are the corrected ones (the approver saw that impact already).
 */
export async function saveRun(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, inputs: SectionInputs, last: ExamResultRunDoc | null, calculatedBy: string, approve?: { by: string; onlyFor: string[] }): Promise<string> {
  const results = inputs.students.map((s) => calculateStudent(inputs, s));
  const previous = last ? new Map((await ExamResult.find({ tenantId: ctx.tenantId, runId: last._id }).select('studentId resultHash').lean<{ studentId: string; resultHash: string }[]>()).map((r) => [r.studentId, r.resultHash])) : new Map<string, string>();
  const changed = last ? results.filter((r) => previous.get(r.studentId) !== r.resultHash).map((r) => r.studentId) : [];
  const counts = { students: results.length, pass: results.filter((r) => r.outcome === 'PASS').length, notMet: results.filter((r) => r.outcome === 'NOT_MET').length, incomplete: results.filter((r) => r.outcome === 'INCOMPLETE').length, notApplicable: results.filter((r) => r.outcome === 'NOT_APPLICABLE').length };
  const now = new Date();
  const approved = approve && last?.status === 'APPROVED' && changed.every((id) => approve.onlyFor.includes(id)) ? approve : null;
  return withTransaction(async (db) => {
    await ExamResultRun.updateMany({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: inputs.section.sectionOfferingId, status: { $ne: 'REPLACED' } }, { $set: { status: 'REPLACED', updatedBy: ctx.userId } }, { session: db });
    const [run] = await ExamResultRun.create(
      [
        {
          tenantId: ctx.tenantId,
          schoolId: exam.schoolId,
          examId: exam._id,
          locationId: exam.locationId,
          academicSessionId: exam.academicSessionId,
          classOfferingId: inputs.section.classOfferingId,
          sectionOfferingId: inputs.section.sectionOfferingId,
          runNumber: (last?.runNumber ?? 0) + 1,
          status: approved ? 'APPROVED' : 'CALCULATED',
          inputHash: inputs.hash,
          rulesId: plan.rules._id,
          rulesVersion: plan.rules.versionNumber,
          calculatedAt: now,
          calculatedBy,
          approvedAt: approved ? now : null,
          approvedBy: approved?.by ?? null,
          counts,
          changedStudentIds: changed,
          // Cards of students whose result did not change still match.
          cardsBuiltFor: last ? (last.cardsBuiltFor ?? []).filter((id) => !changed.includes(id) && results.some((r) => r.studentId === id)) : [],
          createdBy: ctx.userId,
          updatedBy: ctx.userId,
        },
      ],
      { session: db },
    );
    if (results.length) await ExamResult.insertMany(results.map((r) => ({ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId: exam._id, runId: run!._id, sectionOfferingId: inputs.section.sectionOfferingId, ...r })), { session: db });
    if (exam.status === 'OPEN') await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId, status: 'OPEN' }, { $set: { status: 'RESULTS', updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_result_run', entityId: run!._id, action: 'exam_results.calculated', locationId: exam.locationId, metadata: { examId: exam._id, sectionOfferingId: inputs.section.sectionOfferingId, runNumber: run!.runNumber, counts, changed: changed.length, approvedWith: approved ? 'correction' : null } });
    await emitExamEvent(db, ctx.tenantId, 'exam.results.calculated', { examId: exam._id, sectionOfferingId: inputs.section.sectionOfferingId, runId: run!._id });
    return run!._id;
  });
}

// ───────────────────────────────────────────────────────────── read

function studentDTO(r: ExamResultDoc, names: Map<string, string>, plan: ExamPlan, changed: Set<string>): ExamStudentResultDTO {
  return {
    resultId: r._id,
    runId: r.runId,
    studentId: r.studentId,
    fullName: names.get(r.studentId) ?? 'Student',
    rollNumber: r.rollNumber,
    subjects: r.subjects.map(({ exact: _e, ...s }) => ({ ...s, subjectName: plan.subjectNames.get(s.subjectId) ?? 'Subject' })),
    total: r.total,
    outOf: r.outOf,
    percent: r.percent,
    grade: r.grade,
    outcome: r.outcome,
    outcomeText: outcomeText(r.outcome, r.reasons),
    reasons: r.reasons,
    changed: changed.has(r.studentId),
  };
}

/** Why the caller may not approve this run now, in words; null when they may. */
function whyNotApproveRun(ctx: ServiceContext, run: ExamResultRunDoc, outOfDate: boolean): string | null {
  if (!can(ctx, 'exam:result:approve')) return 'Only an exam approver can approve results.';
  if (run.status === 'APPROVED') return 'Already approved.';
  if (run.status === 'REPLACED') return 'A newer calculation replaced this one.';
  if (outOfDate) return 'Marks or the student list changed after this was worked out. Work it out again first.';
  return run.calculatedBy === ctx.userId ? 'You worked these results out, so someone else approves them.' : null;
}

export async function runDTO(ctx: ServiceContext, run: ExamResultRunDoc, exam: ExamDoc, plan: ExamPlan, inputs?: SectionInputs, replayed = false): Promise<ExamResultRunDTO> {
  const section = sectionOf(plan, run.sectionOfferingId);
  const now = inputs ?? (await sectionInputs(ctx, exam, plan, section));
  const outOfDate = run.status === 'REPLACED' || now.hash !== run.inputHash;
  const [results, users] = await Promise.all([ExamResult.find({ tenantId: ctx.tenantId, runId: run._id }).lean<ExamResultDoc[]>(), userNames(ctx, [run.calculatedBy, run.approvedBy ?? ''])]);
  const names = new Map(now.students.map((s) => [s.studentId, s.fullName]));
  const missing = results.filter((r) => !names.has(r.studentId)).map((r) => r.studentId);
  if (missing.length) for (const [id, name] of await studentNames(ctx, missing)) names.set(id, name);
  const whyNotApprove = whyNotApproveRun(ctx, run, outOfDate);
  const order = new Map(now.students.map((s, i) => [s.studentId, i]));
  return {
    runId: run._id,
    examId: exam._id,
    examName: exam.name,
    sectionOfferingId: run.sectionOfferingId,
    sectionLabel: section.label,
    classOfferingId: run.classOfferingId,
    className: plan.classNames.get(run.classOfferingId) ?? '',
    runNumber: run.runNumber,
    status: run.status,
    outOfDate,
    rulesVersion: run.rulesVersion,
    calculatedAt: run.calculatedAt.toISOString(),
    calculatedBy: users.get(run.calculatedBy) ?? null,
    approvedAt: run.approvedAt?.toISOString() ?? null,
    approvedBy: run.approvedBy ? (users.get(run.approvedBy) ?? null) : null,
    canApprove: whyNotApprove === null,
    whyNotApprove,
    counts: run.counts,
    subjects: (plan.classes.get(run.classOfferingId)?.subjects ?? []).map((s) => ({ subjectId: s.subjectId, name: s.name })),
    results: results.map((r) => studentDTO(r, names, plan, new Set(run.changedStudentIds))).sort((a, b) => (order.get(a.studentId) ?? 999) - (order.get(b.studentId) ?? 999)),
    replayed,
  };
}

export async function loadRun(ctx: ServiceContext, runId: string) {
  const run = await ExamResultRun.findOne({ tenantId: ctx.tenantId, _id: runId }).lean<ExamResultRunDoc>();
  if (!run) throw AppError.notFound('Results not found.');
  const exam = await loadExam(ctx, run.examId).catch(() => {
    throw AppError.notFound('Results not found.');
  });
  return { run, exam, plan: await examPlan(ctx, exam) };
}

export async function getRun(ctx: ServiceContext, runId: string): Promise<ExamResultRunDTO> {
  const { run, exam, plan } = await loadRun(ctx, runId);
  return runDTO(ctx, run, exam, plan);
}

/** The section's latest calculation, or null when there is none yet. */
export async function sectionResults(ctx: ServiceContext, examId: string, sectionId: string): Promise<ExamResultRunDTO | null> {
  const exam = await resultsExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  sectionOf(plan, sectionId);
  const run = await latestRun(ctx, examId, sectionId);
  return run ? runDTO(ctx, run, exam, plan) : null;
}

/** Approve a run: someone with `exam:result:approve` who did not work it out, and only while it is up to date. */
export async function approveRun(ctx: ServiceContext, runId: string): Promise<ExamResultRunDTO> {
  const { run, exam, plan } = await loadRun(ctx, runId);
  if (run.status === 'APPROVED') throw new AppError('EXAM_DECISION_TAKEN', 'These results are already approved.');
  if (run.status === 'REPLACED') throw new AppError('EXAM_RESULT_OUT_OF_DATE', 'A newer calculation replaced these results. Open the latest one.');
  assertNotMaker(ctx, [run.calculatedBy]);
  const inputs = await sectionInputs(ctx, exam, plan, sectionOf(plan, run.sectionOfferingId));
  if (inputs.hash !== run.inputHash) throw new AppError('EXAM_RESULT_OUT_OF_DATE');
  await withTransaction(async (db) => {
    const res = await ExamResultRun.updateOne({ _id: run._id, tenantId: ctx.tenantId, status: 'CALCULATED' }, { $set: { status: 'APPROVED', approvedAt: new Date(), approvedBy: ctx.userId, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    await recordExamAudit(ctx, db, { entityType: 'exam_result_run', entityId: run._id, action: 'exam_results.approved', locationId: exam.locationId, changes: [{ field: 'status', from: 'CALCULATED', to: 'APPROVED' }], metadata: { examId: exam._id, sectionOfferingId: run.sectionOfferingId, runNumber: run.runNumber } });
    await emitExamEvent(db, ctx.tenantId, 'exam.results.approved', { examId: exam._id, sectionOfferingId: run.sectionOfferingId, runId: run._id });
  });
  return getRun(ctx, runId);
}

/** "How was this worked out?": every step for one subject, the rules version and the approved sheets the marks came from. */
export async function explain(ctx: ServiceContext, resultId: string, subjectId: string): Promise<ExamResultExplainDTO> {
  const result = await ExamResult.findOne({ tenantId: ctx.tenantId, _id: resultId }).lean<ExamResultDoc>();
  if (!result) throw AppError.notFound('Result not found.');
  const { run, plan } = await loadRun(ctx, result.runId);
  const subject = result.subjects.find((s) => s.subjectId === subjectId);
  if (!subject) throw AppError.notFound('This subject is not part of the result.');
  const { exact: _e, ...rest } = subject;
  const sheets = await ExamMarkSheet.find({ tenantId: ctx.tenantId, _id: { $in: [subject.sheetId].filter((x): x is string => Boolean(x)) } }).lean<{ _id: string; approvedAt: Date | null; approvedBy: string | null; sectionOfferingId: string }[]>();
  const users = await userNames(ctx, sheets.map((s) => s.approvedBy ?? ''));
  const section = sectionOf(plan, run.sectionOfferingId);
  const names = await studentNames(ctx, [result.studentId]);
  return {
    resultId,
    runId: run._id,
    studentId: result.studentId,
    fullName: names.get(result.studentId) ?? 'Student',
    subject: { ...rest, subjectName: plan.subjectNames.get(subjectId) ?? 'Subject' },
    rulesVersion: run.rulesVersion,
    sheets: sheets.map((s) => ({ sheetId: s._id, title: `${section.label} · ${plan.subjectNames.get(subjectId) ?? 'Subject'}`, approvedAt: s.approvedAt?.toISOString() ?? null, approvedBy: s.approvedBy ? (users.get(s.approvedBy) ?? null) : null })),
  };
}

// ───────────────────────────────────────────────────────────── where each section stands

export interface StudentRelease {
  state: 'READY' | 'UPDATE' | 'RELEASED' | 'HELD' | 'BLOCKED';
  reasons: string[];
  latest: ExamReportCardDoc | null;
  current: ExamReportCardDoc | null;
}

export interface SectionStatus {
  section: SectionFact;
  inputs: SectionInputs;
  run: ExamResultRunDoc | null;
  outOfDate: boolean;
  listChanged: boolean;
  /** Section-wide reasons nobody there can be released. */
  blockers: string[];
  holds: Map<string, ExamHoldDoc>;
  students: Map<string, StudentRelease>;
}

/** Where one section stands for release, student by student. */
export async function sectionStatus(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, section: SectionFact): Promise<SectionStatus> {
  const inputs = await sectionInputs(ctx, exam, plan, section);
  const [run, holds, cards] = await Promise.all([
    latestRun(ctx, exam._id, section.sectionOfferingId),
    ExamHold.find({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: section.sectionOfferingId, liftedAt: null }).lean<ExamHoldDoc[]>(),
    ExamReportCard.find({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: section.sectionOfferingId }).sort({ versionNumber: 1 }).lean<ExamReportCardDoc[]>(),
  ]);
  const confirmed = exam.sectionLists.find((l) => l.sectionOfferingId === section.sectionOfferingId);
  const listChanged = Boolean(confirmed) && listHash(await liveList(ctx, exam, plan, section)) !== confirmed!.rosterHash;
  const outOfDate = run ? inputs.hash !== run.inputHash : false;
  const blockers: string[] = [];
  for (const sheet of inputs.sheets.filter((s) => s.status !== 'APPROVED')) blockers.push(`${sheet.kind === 'SUBJECT' ? `Marks of ${plan.subjectNames.get(sheet.subjectId ?? '') ?? 'a subject'}` : EXAM_SHEET_KIND_LABELS[sheet.kind]} are not approved yet.`);
  if (listChanged) blockers.push('The student list changed. Accept the change, then work the results out again.');
  if (!run) blockers.push('Results are not worked out yet.');
  else if (outOfDate) blockers.push('Marks changed after the results were worked out. Work them out again.');
  else if (run.status !== 'APPROVED') blockers.push('The results are waiting for approval.');
  const built = new Set(run?.cardsBuiltFor ?? []);
  const students = new Map<string, StudentRelease>();
  for (const s of inputs.students) {
    const mine = cards.filter((c) => c.studentId === s.studentId);
    const latest = mine[mine.length - 1] ?? null;
    const current = mine.find((c) => c.current) ?? null;
    const hold = holds.find((h) => h.studentId === s.studentId);
    if (hold) {
      students.set(s.studentId, { state: 'HELD', reasons: ['On hold.'], latest, current });
      continue;
    }
    const reasons = [...blockers];
    if (reasons.length === 0 && (!built.has(s.studentId) || !latest)) reasons.push('The report card is not made yet.');
    // A blocked student who was released before keeps their released card: parents go on seeing it.
    const state: StudentRelease['state'] = reasons.length ? 'BLOCKED' : current && current._id === latest!._id ? 'RELEASED' : current ? 'UPDATE' : 'READY';
    students.set(s.studentId, { state, reasons, latest, current });
  }
  return { section, inputs, run, outOfDate, listChanged, blockers, holds: new Map(holds.map((h) => [h.studentId, h])), students };
}

const STEP_ORDER = new Map(EXAM_RESULT_STEPS.map((s, i) => [s, i]));

function stepOf(st: SectionStatus): ExamResultStep {
  if (st.inputs.sheets.some((s) => s.status !== 'APPROVED') || st.listChanged) return 'MARKS';
  if (!st.run || st.outOfDate) return 'CALCULATE';
  if (st.run.status !== 'APPROVED') return 'APPROVE';
  if (st.inputs.students.some((s) => !st.holds.has(s.studentId) && !(st.run!.cardsBuiltFor ?? []).includes(s.studentId))) return 'REPORT_CARDS';
  if ([...st.students.values()].some((s) => s.state === 'READY' || s.state === 'UPDATE')) return 'RELEASE';
  return 'DONE';
}

/** Per class and section: what is approved, what is missing, who should fix it, and the next step. */
export async function readiness(ctx: ServiceContext, examId: string): Promise<ExamResultsReadinessDTO> {
  const exam = await resultsExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const statuses = await Promise.all(plan.sections.map((s) => sectionStatus(ctx, exam, plan, s)));
  const teachers = await employeeNames(ctx, statuses.flatMap((st) => st.inputs.sheets.map((s) => s.assignedEmployeeId ?? '')));
  const layout = exam.layoutId ? await ExamLayout.findOne({ tenantId: ctx.tenantId, _id: exam.layoutId }).select('status').lean<{ status: string }>() : null;
  const rows: ExamAttentionRowDTO[] = [];
  const resultsLink = (sectionId: string) => ({ label: 'Open Results', to: `/exams/${examId}/results?section=${sectionId}` });
  const sections: ExamResultsSectionDTO[] = [];
  for (const st of statuses) {
    const { section, inputs, run } = st;
    if (inputs.students.length === 0) continue;
    const base = { sectionOfferingId: section.sectionOfferingId, sectionLabel: section.label, sheetId: null, studentId: null };
    if (!plan.classes.get(section.classOfferingId)?.group) rows.push({ ...base, kind: 'RULES_PROBLEM', blocking: true, message: `${plan.classNames.get(section.classOfferingId)} has no Exam Rules.`, who: 'Exam office', fix: { label: 'Go To Exam Rules', to: '/exams/rules' } });
    for (const sheet of inputs.sheets.filter((s) => s.status !== 'APPROVED')) {
      const what = sheet.kind === 'SUBJECT' ? (plan.subjectNames.get(sheet.subjectId ?? '') ?? 'Subject') : EXAM_SHEET_KIND_LABELS[sheet.kind];
      const teacher = sheet.assignedEmployeeId ? (teachers.get(sheet.assignedEmployeeId) ?? 'The teacher') : 'Exam office (no teacher given yet)';
      const submitted = sheet.status === 'SUBMITTED';
      rows.push({ ...base, sheetId: sheet._id, kind: submitted ? 'SHEET_NOT_APPROVED' : 'MISSING_MARKS', blocking: true, message: submitted ? `${section.label} · ${what} is waiting for review.` : `${section.label} · ${what}: ${stateLabel(sheet.status === 'RETURNED' ? 'RETURNED' : 'IN_PROGRESS').toLowerCase()}, not submitted yet.`, who: submitted ? 'Exam approver' : teacher, fix: { label: 'Open Sheet', to: `/exams/mark-sheets/${sheet._id}` } });
    }
    if (st.listChanged) rows.push({ ...base, kind: 'LIST_CHANGED', blocking: true, message: `The student list of ${section.label} changed since it was confirmed.`, who: 'Exam office', fix: { label: 'Check The List', to: `/exams/${examId}?step=students&section=${section.sectionOfferingId}` } });
    const marksDone = inputs.sheets.every((s) => s.status === 'APPROVED') && !st.listChanged;
    if (marksDone && !run) rows.push({ ...base, kind: 'NOT_CALCULATED', blocking: true, message: `Results of ${section.label} are not worked out yet.`, who: 'Exam office', fix: resultsLink(section.sectionOfferingId) });
    if (marksDone && run && st.outOfDate) rows.push({ ...base, kind: 'RESULT_OUT_OF_DATE', blocking: true, message: `Marks of ${section.label} changed after the results were worked out.`, who: 'Exam office', fix: resultsLink(section.sectionOfferingId) });
    if (run && !st.outOfDate && run.status === 'CALCULATED') rows.push({ ...base, kind: 'NOT_APPROVED', blocking: true, message: `Results of ${section.label} are waiting for approval.`, who: 'Exam approver', fix: resultsLink(section.sectionOfferingId) });
    const toBuild = run && !st.outOfDate && run.status === 'APPROVED' ? inputs.students.filter((s) => !st.holds.has(s.studentId) && !(run.cardsBuiltFor ?? []).includes(s.studentId)).length : 0;
    if (toBuild) rows.push({ ...base, kind: 'CARDS_NOT_BUILT', blocking: true, message: `${toBuild} report ${toBuild === 1 ? 'card is' : 'cards are'} not made yet in ${section.label}.`, who: 'Exam office', fix: resultsLink(section.sectionOfferingId) });
    for (const hold of st.holds.values()) rows.push({ ...base, studentId: hold.studentId, kind: 'RELEASE_ON_HOLD', blocking: false, message: `${inputs.students.find((s) => s.studentId === hold.studentId)?.fullName ?? 'A student'} (${section.label}) is on hold.`, who: 'Exam office', fix: { label: 'Open Holds', to: `/exams/${examId}/results?section=${section.sectionOfferingId}&show=held` } });
    const states = [...st.students.values()];
    const whyNotApprove = run ? whyNotApproveRun(ctx, run, st.outOfDate) : null;
    sections.push({
      sectionOfferingId: section.sectionOfferingId,
      label: section.label,
      classOfferingId: section.classOfferingId,
      students: inputs.students.length,
      sheets: { expected: inputs.sheets.length, approved: inputs.sheets.filter((s) => s.status === 'APPROVED').length },
      studentsMissing: inputs.unapproved.length ? inputs.students.filter((s) => inputs.unapproved.some((sheet) => s.subjects.some((x) => x.subjectId === sheet.subjectId && x.taking))).length : 0,
      listChanged: st.listChanged,
      remarksMissing: inputs.sheets.some((s) => s.kind !== 'SUBJECT' && s.status !== 'APPROVED'),
      run: run ? { runId: run._id, status: run.status, outOfDate: st.outOfDate, calculatedAt: run.calculatedAt.toISOString(), approvedAt: run.approvedAt?.toISOString() ?? null, canApprove: whyNotApprove === null, whyNotApprove } : null,
      cards: { built: (run?.cardsBuiltFor ?? []).length, toBuild },
      released: states.filter((s) => s.current !== null).length,
      held: st.holds.size,
      step: stepOf(st),
    });
  }
  const steps = sections.map((s) => s.step);
  const step = steps.length === 0 ? 'MARKS' : steps.reduce((a, b) => ((STEP_ORDER.get(a) ?? 0) <= (STEP_ORDER.get(b) ?? 0) ? a : b));
  const every = statuses.flatMap((st) => [...st.students.values()]);
  return {
    examId,
    examName: exam.name,
    examStatus: exam.status,
    layoutApproved: layout?.status === 'APPROVED',
    attendanceAvailable: await attendanceAvailable(ctx, exam, statuses.flatMap((st) => st.inputs.students.map((s) => s.studentId))),
    sections,
    rows,
    step,
    counts: { students: every.length, released: every.filter((s) => s.current !== null).length, held: every.filter((s) => s.state === 'HELD').length, readyToRelease: every.filter((s) => s.state === 'READY' || s.state === 'UPDATE').length, blocked: every.filter((s) => s.state === 'BLOCKED').length },
  };
}

async function attendanceAvailable(ctx: ServiceContext, exam: ExamDoc, studentIds: string[]): Promise<boolean> {
  if (studentIds.length === 0) return false;
  try {
    const period = await attendancePeriod(ctx, exam);
    const stats = await attendanceService.getStatsForStudents(ctx, { locationId: exam.locationId, academicSessionId: exam.academicSessionId, studentIds: studentIds.slice(0, 50), ...period });
    return [...stats.values()].some((s) => s.complete && s.percent !== null);
  } catch {
    return false;
  }
}

/** Needed by the report cards: the school's name for the header. */
export const schoolName = async (ctx: ServiceContext) => (await requireSchool(ctx)).displayName;
