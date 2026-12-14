import { type ConfirmExamListData, type ExamStudentListDTO, type ExamStudentRowDTO, type UpdateExamCandidateData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { attendanceService } from '../attendance/attendanceService';
import { recordExamAudit } from './context';
import { addMissingSheets } from './marks.service';
import { Exam, ExamCandidate, type ExamCandidateDoc, type ExamDoc } from './models';
import { examPlan, listHash, liveList, loadExam, studentNames, type ExamPlan, type LiveRow } from './plan';

/**
 * Student Lists: who takes the exam in each section. The preview is live (Module 4 on the exam's dates, with each student's subject
 * choices: a subject they do not study is NA, never 0). Confirm freezes it; a later joiner or leaver shows as "List changed" until someone
 * presses Accept Change. Attendance (Module 9) is shown for review only and never keeps a student out.
 */

const OPEN_FOR_LISTS = ['DRAFT', 'PLANNED', 'OPEN', 'RESULTS'];

function sectionOf(plan: ExamPlan, sectionId: string) {
  const section = plan.sections.find((s) => s.sectionOfferingId === sectionId);
  if (!section) throw AppError.notFound('This section is not part of the exam.');
  return section;
}

const sameSubjects = (a: { subjectId: string; taking: boolean }[], b: { subjectId: string; taking: boolean }[]) =>
  JSON.stringify(a.filter((s) => s.taking).map((s) => s.subjectId).sort()) === JSON.stringify(b.filter((s) => s.taking).map((s) => s.subjectId).sort());

export async function getStudentList(ctx: ServiceContext, examId: string, sectionId: string): Promise<ExamStudentListDTO> {
  const exam = await loadExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const section = sectionOf(plan, sectionId);
  const live = await liveList(ctx, exam, plan, section);
  const liveById = new Map(live.map((r) => [r.studentId, r]));
  const confirmed = exam.sectionLists.find((l) => l.sectionOfferingId === sectionId) ?? null;
  const frozen = confirmed ? await ExamCandidate.find({ tenantId: ctx.tenantId, examId, sectionOfferingId: sectionId, removedAt: null }).lean<ExamCandidateDoc[]>() : [];
  const frozenIds = new Set(frozen.map((c) => c.studentId));
  const names = await studentNames(ctx, frozen.filter((c) => !liveById.has(c.studentId)).map((c) => c.studentId));
  const sensitive = can(ctx, 'exam:sensitive:view');
  const subjectList = (plan.classes.get(section.classOfferingId)?.subjects ?? []).map((s) => ({ subjectId: s.subjectId, name: s.name }));
  const reasonFor = (taking: boolean) => (taking ? null : 'Not studying this subject');

  const rows: Omit<ExamStudentRowDTO, 'attendance'>[] = [];
  if (!confirmed) {
    for (const r of live) rows.push(fromLive(r, null, reasonFor));
  } else {
    for (const c of frozen) {
      const now = liveById.get(c.studentId);
      const change: ExamStudentRowDTO['change'] = !now ? 'LEFT' : !sameSubjects(c.subjects, now.subjects) ? 'SUBJECTS_CHANGED' : null;
      rows.push({
        studentId: c.studentId,
        fullName: now?.fullName ?? names.get(c.studentId) ?? 'Student',
        rollNumber: c.rollNumber,
        admissionNumber: now?.admissionNumber ?? null,
        change,
        joinedDuring: c.joinedDuring,
        leftDuring: c.leftDuring,
        subjects: c.subjects.map((s) => ({ subjectId: s.subjectId, taking: s.taking, reason: reasonFor(s.taking) })),
        notTaking: c.notTaking,
        notTakingReason: c.notTakingReason,
        extraTimeMinutes: c.extraTimeMinutes,
        extraTimeNote: sensitive ? c.extraTimeNote : null,
      });
    }
    for (const r of live.filter((x) => !frozenIds.has(x.studentId))) rows.push(fromLive(r, 'JOINED', reasonFor));
  }

  const stats = await attendanceService.getStatsForStudents(ctx, { locationId: exam.locationId, academicSessionId: exam.academicSessionId, studentIds: rows.map((r) => r.studentId) }).catch(() => new Map());
  const withAttendance: ExamStudentRowDTO[] = rows
    .map((r) => {
      const s = stats.get(r.studentId);
      const review = Boolean(s && (s.shortage.state === 'AT_RISK' || s.shortage.state === 'APPROACHING'));
      return { ...r, attendance: s ? { percent: s.percent, text: s.text, review, message: review ? `${s.percent}% attendance: review. This never stops the student sitting the exam.` : null } : null };
    })
    .sort((a, b) => (a.rollNumber ?? '~').localeCompare(b.rollNumber ?? '~', 'en', { numeric: true }) || a.fullName.localeCompare(b.fullName));

  const changed = withAttendance.filter((r) => r.change).length;
  return {
    examId,
    sectionOfferingId: sectionId,
    label: section.label,
    state: !confirmed ? 'NOT_CONFIRMED' : changed > 0 ? 'LIST_CHANGED' : 'CONFIRMED',
    rosterHash: listHash(live),
    confirmedAt: confirmed?.confirmedAt.toISOString() ?? null,
    subjects: subjectList,
    rows: withAttendance,
    counts: { students: withAttendance.filter((r) => r.change !== 'LEFT').length, notTaking: withAttendance.filter((r) => r.notTaking).length, changed, attentionReview: withAttendance.filter((r) => r.attendance?.review).length },
  };
}

function fromLive(r: LiveRow, change: ExamStudentRowDTO['change'], reasonFor: (taking: boolean) => string | null): Omit<ExamStudentRowDTO, 'attendance'> {
  return {
    studentId: r.studentId,
    fullName: r.fullName,
    rollNumber: r.rollNumber,
    admissionNumber: r.admissionNumber,
    change,
    joinedDuring: r.joinedDuring,
    leftDuring: r.leftDuring,
    subjects: r.subjects.map((s) => ({ subjectId: s.subjectId, taking: s.taking, reason: reasonFor(s.taking) })),
    notTaking: false,
    notTakingReason: null,
    extraTimeMinutes: 0,
    extraTimeNote: null,
  };
}

async function listExam(ctx: ServiceContext, examId: string, sectionId: string) {
  const exam = await loadExam(ctx, examId);
  if (!OPEN_FOR_LISTS.includes(exam.status)) throw new AppError('EXAM_NOT_EDITABLE', 'The student lists of this exam can no longer change.');
  const plan = await examPlan(ctx, exam);
  const section = sectionOf(plan, sectionId);
  const live = await liveList(ctx, exam, plan, section);
  return { exam, plan, section, live };
}

const rowFor = (exam: ExamDoc, classOfferingId: string, sectionId: string, r: LiveRow, ctx: ServiceContext) => ({
  tenantId: ctx.tenantId,
  schoolId: exam.schoolId,
  examId: exam._id,
  locationId: exam.locationId,
  academicSessionId: exam.academicSessionId,
  classOfferingId,
  sectionOfferingId: sectionId,
  studentId: r.studentId,
  rollNumber: r.rollNumber,
  subjects: r.subjects,
  joinedDuring: r.joinedDuring,
  leftDuring: r.leftDuring,
  createdBy: ctx.userId,
  updatedBy: ctx.userId,
});

/** Freezes the list the admin is looking at. A list that changed meanwhile is refused, so nobody confirms names they did not see. */
export async function confirmList(ctx: ServiceContext, examId: string, data: ConfirmExamListData): Promise<ExamStudentListDTO> {
  const { exam, section, live } = await listExam(ctx, examId, data.sectionId);
  if (exam.sectionLists.some((l) => l.sectionOfferingId === data.sectionId)) throw new AppError('EXAM_NOT_EDITABLE', 'This list is already confirmed. Use Accept Change when it changes.');
  const hash = listHash(live);
  if (hash !== data.rosterHash) throw new AppError('EXAM_LIST_CHANGED', undefined, { rosterHash: hash });
  await withTransaction(async (db) => {
    const res = await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId, 'sectionLists.sectionOfferingId': { $ne: data.sectionId } }, { $push: { sectionLists: { sectionOfferingId: data.sectionId, confirmedAt: new Date(), confirmedBy: ctx.userId, rosterHash: hash } }, $set: { updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('EXAM_NOT_EDITABLE', 'This list is already confirmed.');
    // A list confirmed again after the class was taken off and put back reuses the old rows.
    await ExamCandidate.deleteMany({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: data.sectionId }, { session: db });
    if (live.length) await ExamCandidate.create(live.map((r) => rowFor(exam, section.classOfferingId, data.sectionId, r, ctx)), { session: db, ordered: true });
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.list_confirmed', locationId: exam.locationId, metadata: { sectionOfferingId: data.sectionId, students: live.length, rosterHash: hash } });
  });
  return getStudentList(ctx, examId, data.sectionId);
}

/** Takes in what changed since the list was confirmed: joiners are added, leavers are taken off (their row stays), subjects updated. */
export async function acceptListChange(ctx: ServiceContext, examId: string, data: ConfirmExamListData): Promise<ExamStudentListDTO> {
  const { exam, section, live } = await listExam(ctx, examId, data.sectionId);
  const state = exam.sectionLists.find((l) => l.sectionOfferingId === data.sectionId);
  if (!state) throw new AppError('EXAM_LIST_NOT_CONFIRMED');
  const hash = listHash(live);
  if (hash !== data.rosterHash) throw new AppError('EXAM_LIST_CHANGED', undefined, { rosterHash: hash });
  const frozen = await ExamCandidate.find({ tenantId: ctx.tenantId, examId, sectionOfferingId: data.sectionId }).lean<ExamCandidateDoc[]>();
  const frozenById = new Map(frozen.map((c) => [c.studentId, c]));
  const liveIds = new Set(live.map((r) => r.studentId));
  const added = live.filter((r) => !frozenById.has(r.studentId) || frozenById.get(r.studentId)!.removedAt);
  const removed = frozen.filter((c) => !c.removedAt && !liveIds.has(c.studentId));
  const updated = live.filter((r) => frozenById.get(r.studentId) && !frozenById.get(r.studentId)!.removedAt && !sameSubjects(frozenById.get(r.studentId)!.subjects, r.subjects));
  await withTransaction(async (db) => {
    for (const r of added) {
      if (frozenById.has(r.studentId)) await ExamCandidate.updateOne({ tenantId: ctx.tenantId, examId, studentId: r.studentId }, { $set: { removedAt: null, subjects: r.subjects, rollNumber: r.rollNumber, joinedDuring: r.joinedDuring, leftDuring: r.leftDuring, updatedBy: ctx.userId } }, { session: db });
      else await ExamCandidate.create([rowFor(exam, section.classOfferingId, data.sectionId, r, ctx)], { session: db });
    }
    if (removed.length) await ExamCandidate.updateMany({ tenantId: ctx.tenantId, examId, studentId: { $in: removed.map((c) => c.studentId) } }, { $set: { removedAt: new Date(), updatedBy: ctx.userId } }, { session: db });
    for (const r of updated) await ExamCandidate.updateOne({ tenantId: ctx.tenantId, examId, studentId: r.studentId }, { $set: { subjects: r.subjects, joinedDuring: r.joinedDuring, leftDuring: r.leftDuring, updatedBy: ctx.userId } }, { session: db });
    await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId, 'sectionLists.sectionOfferingId': data.sectionId }, { $set: { 'sectionLists.$.rosterHash': hash, 'sectionLists.$.confirmedAt': new Date(), 'sectionLists.$.confirmedBy': ctx.userId, updatedBy: ctx.userId } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.list_change_accepted', locationId: exam.locationId, metadata: { sectionOfferingId: data.sectionId, added: added.map((r) => r.studentId), removed: removed.map((c) => c.studentId), subjectsChanged: updated.map((r) => r.studentId) } });
  });
  // Marks entry already open: a section or subject that now has students gets its marks sheet (new rows show as blank on the others).
  if (exam.status === 'OPEN' || exam.status === 'RESULTS') await addMissingSheets(ctx, examId);
  return getStudentList(ctx, examId, data.sectionId);
}

/** Not taking this exam (with a reason) and extra time. The extra-time note is private: only `exam:sensitive:view` may set or read it. */
export async function updateCandidate(ctx: ServiceContext, examId: string, studentId: string, data: UpdateExamCandidateData): Promise<ExamStudentRowDTO> {
  const exam = await loadExam(ctx, examId);
  if (!OPEN_FOR_LISTS.includes(exam.status)) throw new AppError('EXAM_NOT_EDITABLE', 'The student lists of this exam can no longer change.');
  const row = await ExamCandidate.findOne({ tenantId: ctx.tenantId, examId, studentId, removedAt: null }).lean<ExamCandidateDoc>();
  if (!row) throw new AppError('EXAM_LIST_NOT_CONFIRMED', 'Confirm the student list of this student’s section first.');
  if (data.extraTimeNote !== undefined && !can(ctx, 'exam:sensitive:view')) throw new AppError('FORBIDDEN', 'Only people who may see private exam notes can write one.', { required: ['exam:sensitive:view'] });
  const $set: Record<string, unknown> = { updatedBy: ctx.userId };
  if (data.notTaking !== undefined) {
    $set.notTaking = data.notTaking;
    $set.notTakingReason = data.notTaking ? data.notTakingReason!.trim() : null;
  }
  if (data.extraTimeMinutes !== undefined) $set.extraTimeMinutes = data.extraTimeMinutes;
  if (data.extraTimeNote !== undefined) $set.extraTimeNote = data.extraTimeNote?.trim() || null;
  await withTransaction(async (db) => {
    await ExamCandidate.updateOne({ _id: row._id, tenantId: ctx.tenantId }, { $set }, { session: db });
    const changes = [];
    if (data.notTaking !== undefined && data.notTaking !== row.notTaking) changes.push({ field: 'notTaking', from: row.notTaking, to: data.notTaking });
    if (data.extraTimeMinutes !== undefined && data.extraTimeMinutes !== row.extraTimeMinutes) changes.push({ field: 'extraTimeMinutes', from: row.extraTimeMinutes, to: data.extraTimeMinutes });
    // Reasons and notes are private: the audit says they changed, not what they say.
    if (data.extraTimeNote !== undefined) changes.push({ field: 'extraTimeNote', from: '(private)', to: '(private)' });
    await recordExamAudit(ctx, db, { entityType: 'exam_candidate', entityId: row._id, action: 'exam_candidate.updated', locationId: exam.locationId, changes, metadata: { examId, studentId } });
  });
  const list = await getStudentList(ctx, examId, row.sectionOfferingId);
  return list.rows.find((r) => r.studentId === studentId)!;
}
