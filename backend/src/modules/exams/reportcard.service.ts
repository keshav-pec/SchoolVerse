import { createHash } from 'node:crypto';
import {
  EXAM_LAYOUT_BLOCKS,
  EXAM_TYPE_LABELS,
  type BuildReportCardsData,
  type ExamHoldDTO,
  type ExamLayoutBlock,
  type ExamReleaseDTO,
  type ExamReleasePreviewDTO,
  type ExamReleaseStudentDTO,
  type ExamReportCardBuildDTO,
  type ExamReportCardContent,
  type ExamReportCardDTO,
  type HoldStudentData,
  type ReleaseScopeData,
} from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { attendanceService } from '../attendance/attendanceService';
import { studentService } from '../students/context.service';
import { simplePdf } from '../students/tc.service';
import { emitExamEvent, loadSession, recordExamAudit, requireSchool, schoolTimeZone, shortDate, userNames } from './context';
import {
  Exam,
  ExamCandidate,
  ExamHold,
  ExamLayout,
  ExamMark,
  ExamRelease,
  ExamReportCard,
  ExamResult,
  ExamResultRun,
  type ExamDoc,
  type ExamHoldDoc,
  type ExamLayoutDoc,
  type ExamMarkDoc,
  type ExamReleaseDoc,
  type ExamReportCardDoc,
  type ExamResultDoc,
  type ExamResultRunDoc,
} from './models';
import { examPlan, loadExam, studentNames, type ExamPlan } from './plan';
import { scaleOf, sectionInputs } from './results.engine';
import { attendancePeriod, loadRun, resultsExam, sectionOf, sectionStatus, type SectionStatus } from './results.service';

/**
 * Report cards are frozen copies of an approved, up-to-date result in the exam's approved layout, with the class teacher's approved
 * remarks and co-scholastic levels and attendance from Module 9 ("Present on 18 of 20 school days", or left out with a note — never
 * made up). Each has a version and a content hash; the HTML view and the PDF come from the same copy. Release makes a version current
 * (what parents see); an older version stays current until a newer one is released.
 */

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** "14 Dec" in school time. */
export async function dayText(ctx: ServiceContext, at: Date): Promise<string> {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: await schoolTimeZone(ctx), year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  return shortDate(date);
}

export async function updatedText(ctx: ServiceContext, card: Pick<ExamReportCardDoc, 'versionNumber' | 'releasedAt'>): Promise<string | null> {
  return card.versionNumber > 1 && card.releasedAt ? `Updated on ${await dayText(ctx, card.releasedAt)}` : null;
}

export async function cardDTO(ctx: ServiceContext, card: ExamReportCardDoc, names: Map<string, string>, sectionLabel: string): Promise<ExamReportCardDTO> {
  return {
    reportCardId: card._id,
    examId: card.examId,
    studentId: card.studentId,
    fullName: names.get(card.studentId) ?? card.content.student.fullName,
    sectionLabel,
    versionNumber: card.versionNumber,
    status: card.status,
    current: card.current,
    builtAt: card.builtAt.toISOString(),
    releasedAt: card.releasedAt?.toISOString() ?? null,
    updatedText: await updatedText(ctx, card),
    contentHash: card.contentHash,
    content: card.content,
  };
}

// ───────────────────────────────────────────────────────────── building

const OUTCOME_WORDS = { PASS: 'Pass', NOT_MET: 'Not met', INCOMPLETE: 'Incomplete', NOT_APPLICABLE: 'Not applicable', NEEDS_REVIEW: 'Needs review', WITHHELD: 'Withheld' } as const;

async function contentsFor(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, run: ExamResultRunDoc, results: ExamResultDoc[], layout: ExamLayoutDoc): Promise<Map<string, ExamReportCardContent | Error>> {
  const section = sectionOf(plan, run.sectionOfferingId);
  const inputs = await sectionInputs(ctx, exam, plan, section);
  const [school, session, roster, names] = await Promise.all([requireSchool(ctx), loadSession(ctx, exam.academicSessionId), studentService.listStudentsForSection(ctx, section.sectionOfferingId, exam.startDate), studentNames(ctx, results.map((r) => r.studentId))]);
  const admission = new Map(roster.map((r) => [r.studentId, r.admissionNumber]));
  const blocks = Object.fromEntries(EXAM_LAYOUT_BLOCKS.map((b) => [b, Boolean(layout.blocks[b])])) as Record<ExamLayoutBlock, boolean>;

  // The class teacher's approved sheets only: a remark or level that is not approved is left out.
  const remarksSheet = inputs.sheets.find((s) => s.kind === 'REMARKS' && s.status === 'APPROVED');
  const coSheet = inputs.sheets.find((s) => s.kind === 'CO_SCHOLASTIC' && s.status === 'APPROVED');
  const classMarks = remarksSheet || coSheet ? await ExamMark.find({ tenantId: ctx.tenantId, sheetId: { $in: [remarksSheet?._id, coSheet?._id].filter((id): id is string => Boolean(id)) } }).lean<ExamMarkDoc[]>() : [];
  const markOf = (sheetId: string | undefined, studentId: string, key: string) => (sheetId ? classMarks.find((m) => m.sheetId === sheetId && m.studentId === studentId && m.partKey === key) : undefined);
  const group = plan.classes.get(section.classOfferingId)?.group ?? null;
  const levelScale = plan.rules.content.levelScales.find((s) => s.key === group?.coScholastic.levelScaleKey);

  let attendance = new Map<string, { complete: boolean; percent: number | null; text: string }>();
  if (blocks.attendance) {
    try {
      attendance = await attendanceService.getStatsForStudents(ctx, { locationId: exam.locationId, academicSessionId: exam.academicSessionId, studentIds: results.map((r) => r.studentId), ...(await attendancePeriod(ctx, exam)) });
    } catch {
      attendance = new Map();
    }
  }
  const scale = scaleOf(plan, section.classOfferingId);
  const year = exam.endDate.slice(0, 4);
  const out = new Map<string, ExamReportCardContent | Error>();
  for (const r of results) {
    try {
      const stats = attendance.get(r.studentId);
      const subjects = r.subjects
        .filter((s) => s.state !== 'NOT_APPLICABLE')
        .map((s) => ({
          name: plan.subjectNames.get(s.subjectId) ?? 'Subject',
          parts: blocks.partColumns ? s.parts.map((p) => ({ name: p.name, marks: p.text, outOf: p.outOf })) : [],
          total: s.total === null ? null : s.grace ? `${s.total} (includes ${s.grace} grace)` : s.total,
          outOf: s.outOf,
          percent: s.percent,
          grade: s.grade ?? (s.state === 'GRADES' ? (s.parts.find((p) => p.status === 'LEVEL')?.text ?? null) : null),
          result: s.state === 'GRADES' ? 'Graded' : OUTCOME_WORDS[s.outcome],
        }));
      const notMet = r.subjects.filter((s) => s.outcome === 'NOT_MET').map((s) => plan.subjectNames.get(s.subjectId) ?? 'Subject');
      const outcome = !blocks.outcome
        ? null
        : r.outcome === 'NOT_MET'
          ? `Not met: ${notMet.join(', ')}`
          : r.outcome === 'INCOMPLETE'
            ? `Incomplete: ${r.reasons[0] ?? 'some marks are not in yet.'}`
            : r.outcome === 'PASS'
              ? 'Pass'
              : null;
      out.set(r.studentId, {
        schoolName: school.displayName,
        title: layout.title || 'Report Card',
        examName: exam.name,
        examType: EXAM_TYPE_LABELS[exam.type],
        dates: exam.startDate === exam.endDate ? `${shortDate(exam.startDate)} ${year}` : `${shortDate(exam.startDate)} – ${shortDate(exam.endDate)} ${year}`,
        sessionName: session.name,
        student: { fullName: names.get(r.studentId) ?? 'Student', admissionNumber: admission.get(r.studentId) ?? null, rollNumber: r.rollNumber, classLabel: section.label },
        blocks,
        subjects: blocks.marksTable ? subjects : [],
        total: r.total && r.outOf && r.percent ? { total: r.total, outOf: r.outOf, percent: r.percent, grade: r.grade } : null,
        outcome,
        attendance: stats && stats.complete && stats.percent !== null ? { text: stats.text, percent: `${stats.percent}%` } : { note: 'Attendance for these dates is not complete yet, so it is left out.' },
        coScholastic: blocks.coScholastic && coSheet
          ? (group?.coScholastic.areas ?? []).map((a) => {
              const code = markOf(coSheet._id, r.studentId, a.key)?.code ?? null;
              return { area: a.name, level: code ? `${code}${levelScale?.levels.find((l) => l.code === code) ? ` (${levelScale.levels.find((l) => l.code === code)!.label})` : ''}` : 'Not given' };
            })
          : [],
        remarks: blocks.remarks ? (markOf(remarksSheet?._id, r.studentId, 'REMARK')?.text ?? null) : null,
        gradeKey: blocks.gradeKey && scale ? scale.bands.map((b) => ({ code: b.code, label: b.label, from: b.from, to: b.to })) : [],
        signatures: blocks.signatures ? layout.signatures : [],
        footerText: blocks.footer ? layout.footerText : '',
        assessmentNote: 'School assessment',
      });
    } catch (err) {
      out.set(r.studentId, err instanceof Error ? err : new Error('Could not make this report card.'));
    }
  }
  return out;
}

async function approvedLayout(ctx: ServiceContext, exam: ExamDoc): Promise<ExamLayoutDoc> {
  const layout = exam.layoutId ? await ExamLayout.findOne({ tenantId: ctx.tenantId, _id: exam.layoutId }).lean<ExamLayoutDoc>() : null;
  if (!layout || layout.status === 'DRAFT') throw new AppError('EXAM_LAYOUT_NOT_APPROVED', 'Choose an approved report card layout for this exam first (exam Details).');
  return layout;
}

/**
 * Makes report cards from an approved, up-to-date run (all its students, or the ones given: Try Again). A card whose content is the same
 * as the student's latest card is not made again. A student whose card fails is listed and the rest are saved together.
 */
export async function buildCards(ctx: ServiceContext, runId: string, data: BuildReportCardsData): Promise<ExamReportCardBuildDTO> {
  const { run, exam, plan } = await loadRun(ctx, runId);
  return buildCardsFor(ctx, exam, plan, run, data.studentIds ?? null);
}

export async function buildCardsFor(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, run: ExamResultRunDoc, studentIds: string[] | null): Promise<ExamReportCardBuildDTO> {
  if (run.status === 'REPLACED') throw new AppError('EXAM_RESULT_OUT_OF_DATE', 'A newer calculation replaced these results. Use the latest one.');
  if (run.status !== 'APPROVED') throw new AppError('EXAM_RESULT_NOT_APPROVED', 'Report cards are made from approved results only.');
  const inputs = await sectionInputs(ctx, exam, plan, sectionOf(plan, run.sectionOfferingId));
  if (inputs.hash !== run.inputHash) throw new AppError('EXAM_RESULT_OUT_OF_DATE');
  const layout = await approvedLayout(ctx, exam);
  const results = await ExamResult.find({ tenantId: ctx.tenantId, runId: run._id, ...(studentIds ? { studentId: { $in: studentIds } } : {}) }).lean<ExamResultDoc[]>();
  const contents = await contentsFor(ctx, exam, plan, run, results, layout);
  const existing = await ExamReportCard.find({ tenantId: ctx.tenantId, examId: exam._id, studentId: { $in: results.map((r) => r.studentId) } }).sort({ versionNumber: -1 }).lean<ExamReportCardDoc[]>();
  const latestOf = (id: string) => existing.find((c) => c.studentId === id) ?? null;
  const failed: ExamReportCardBuildDTO['failed'] = [];
  const now = new Date();
  const fresh: Partial<ExamReportCardDoc>[] = [];
  const unchanged: string[] = [];
  for (const r of results) {
    const content = contents.get(r.studentId);
    if (!content || content instanceof Error) {
      failed.push({ studentId: r.studentId, fullName: inputs.students.find((s) => s.studentId === r.studentId)?.fullName ?? 'Student', message: content?.message ?? 'Could not make this report card.' });
      continue;
    }
    const contentHash = sha(content);
    const latest = latestOf(r.studentId);
    if (latest && latest.contentHash === contentHash) {
      unchanged.push(r.studentId);
      continue;
    }
    fresh.push({ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId: exam._id, locationId: exam.locationId, academicSessionId: exam.academicSessionId, sectionOfferingId: run.sectionOfferingId, studentId: r.studentId, runId: run._id, resultId: r._id, layoutId: layout._id, versionNumber: (latest?.versionNumber ?? 0) + 1, status: 'READY', current: false, content, contentHash, builtAt: now, builtBy: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId });
  }
  const done = [...fresh.map((f) => f.studentId!), ...unchanged];
  await withTransaction(async (db) => {
    if (fresh.length) await ExamReportCard.create(fresh, { session: db, ordered: true });
    if (done.length) await ExamResultRun.updateOne({ _id: run._id, tenantId: ctx.tenantId }, { $addToSet: { cardsBuiltFor: { $each: done } } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_result_run', entityId: run._id, action: 'exam_report_cards.built', locationId: exam.locationId, metadata: { examId: exam._id, sectionOfferingId: run.sectionOfferingId, built: fresh.length, unchanged: unchanged.length, failed: failed.length } });
    if (fresh.length) await emitExamEvent(db, ctx.tenantId, 'exam.report_cards.built', { examId: exam._id, sectionOfferingId: run.sectionOfferingId, runId: run._id });
  });
  const names = new Map(inputs.students.map((s) => [s.studentId, s.fullName]));
  const cards = await ExamReportCard.find({ tenantId: ctx.tenantId, examId: exam._id, studentId: { $in: done } }).sort({ versionNumber: -1 }).lean<ExamReportCardDoc[]>();
  return {
    runId: run._id,
    built: fresh.length,
    unchanged: unchanged.length,
    failed,
    cards: done.map((id) => cards.find((c) => c.studentId === id)!).map((c) => ({ reportCardId: c._id, studentId: c.studentId, fullName: names.get(c.studentId) ?? 'Student', versionNumber: c.versionNumber, status: c.status })),
  };
}

// ───────────────────────────────────────────────────────────── reading (staff)

/** The latest card of each student in a section. */
export async function listCards(ctx: ServiceContext, examId: string, sectionId: string): Promise<ExamReportCardDTO[]> {
  const exam = await resultsExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const section = sectionOf(plan, sectionId);
  const cards = await ExamReportCard.find({ tenantId: ctx.tenantId, examId, sectionOfferingId: sectionId }).sort({ versionNumber: -1 }).lean<ExamReportCardDoc[]>();
  const latest = [...new Map(cards.map((c) => [c.studentId, c] as const).reverse()).values()];
  const names = await studentNames(ctx, latest.map((c) => c.studentId));
  const out = await Promise.all(latest.map((c) => cardDTO(ctx, c, names, section.label)));
  return out.sort((a, b) => (a.content.student.rollNumber ?? '~').localeCompare(b.content.student.rollNumber ?? '~', 'en', { numeric: true }) || a.fullName.localeCompare(b.fullName));
}

async function loadCard(ctx: ServiceContext, cardId: string) {
  const card = await ExamReportCard.findOne({ tenantId: ctx.tenantId, _id: cardId }).lean<ExamReportCardDoc>();
  if (!card) throw AppError.notFound('Report card not found.');
  const exam = await loadExam(ctx, card.examId).catch(() => {
    throw AppError.notFound('Report card not found.');
  });
  const plan = await examPlan(ctx, exam);
  return { card, exam, plan };
}

export async function getCard(ctx: ServiceContext, cardId: string): Promise<ExamReportCardDTO> {
  const { card, plan } = await loadCard(ctx, cardId);
  return cardDTO(ctx, card, await studentNames(ctx, [card.studentId]), sectionOf(plan, card.sectionOfferingId).label);
}

export async function cardPdfForStaff(ctx: ServiceContext, cardId: string): Promise<{ fileName: string; body: Buffer }> {
  const { card } = await loadCard(ctx, cardId);
  return pdfOf(card);
}

const wrap = (text: string, width = 88): string[] => {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if ((line + ' ' + word).trim().length > width) {
      out.push(line);
      line = word;
    } else line = `${line} ${word}`.trim();
  }
  if (line) out.push(line);
  return out;
};

/** The PDF, made from the same frozen copy as the HTML view (one A4 page, a standard font). */
export function pdfOf(card: Pick<ExamReportCardDoc, 'content' | 'versionNumber' | 'studentId' | 'examId'>): { fileName: string; body: Buffer } {
  const c = card.content;
  const lines: string[] = [];
  if (c.blocks.schoolHeader) lines.push(c.schoolName);
  lines.push(`${c.title} - ${c.examName} (${c.examType}), ${c.dates}`, `Session ${c.sessionName}${card.versionNumber > 1 ? ` - version ${card.versionNumber}` : ''}`, '');
  if (c.blocks.studentDetails) lines.push(`Student: ${c.student.fullName}   Class: ${c.student.classLabel}   Roll: ${c.student.rollNumber ?? '-'}   Admission: ${c.student.admissionNumber ?? '-'}`, '');
  for (const s of c.subjects) {
    const parts = s.parts.length ? ` [${s.parts.map((p) => `${p.name} ${p.marks}${p.outOf ? `/${p.outOf}` : ''}`).join(', ')}]` : '';
    lines.push(...wrap(`${s.name}${parts}: ${s.total !== null ? `${s.total}/${s.outOf}` : ''}${s.percent ? ` (${s.percent}%)` : ''}${s.grade ? ` Grade ${s.grade}` : ''} - ${s.result}`));
  }
  if (c.total) lines.push('', `Total: ${c.total.total} out of ${c.total.outOf} (${c.total.percent}%)${c.total.grade ? ` Grade ${c.total.grade}` : ''}`);
  if (c.outcome) lines.push(`Result: ${c.outcome}`);
  if (c.blocks.attendance) lines.push('attendance' in c.attendance && 'text' in c.attendance ? `Attendance: ${c.attendance.text}` : `Attendance: ${'note' in c.attendance ? c.attendance.note : ''}`);
  if (c.coScholastic.length) lines.push(...wrap(`Co-scholastic: ${c.coScholastic.map((a) => `${a.area} ${a.level}`).join('; ')}`));
  if (c.remarks) lines.push('', ...wrap(`Remarks: ${c.remarks}`));
  if (c.gradeKey.length) lines.push('', ...wrap(`Grades: ${c.gradeKey.map((g) => `${g.code} ${g.from}-${g.to}`).join(', ')}`));
  if (c.signatures.length) lines.push('', c.signatures.map((s) => `${s.label}: ${s.name || '________'}`).join('     '));
  if (c.footerText) lines.push(...wrap(c.footerText));
  lines.push(c.assessmentNote);
  const page = lines.length > 42 ? [...lines.slice(0, 41), '(continued on the screen version)'] : lines;
  const safeName = c.student.fullName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'student';
  return { fileName: `report-card-${safeName}-v${card.versionNumber}.pdf`, body: simplePdf(page) };
}

// ───────────────────────────────────────────────────────────── release

async function scopeStatuses(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, scope: ReleaseScopeData): Promise<{ statuses: SectionStatus[]; studentIds: Set<string> | null }> {
  const sectionIds = new Set(scope.sectionIds ?? []);
  let studentIds: Set<string> | null = null;
  if (scope.studentIds?.length) {
    studentIds = new Set(scope.studentIds);
    const rows = await ExamCandidate.find({ tenantId: ctx.tenantId, examId: exam._id, studentId: { $in: scope.studentIds }, removedAt: null }).select('studentId sectionOfferingId').lean<{ studentId: string; sectionOfferingId: string }[]>();
    if (rows.length !== studentIds.size) throw AppError.validation({ studentIds: 'Some of these students are not taking this exam.' });
    for (const r of rows) sectionIds.add(r.sectionOfferingId);
    // A section chosen as a whole releases everyone in it.
    if (scope.sectionIds?.length) studentIds = null;
  }
  const statuses = await Promise.all([...sectionIds].map((id) => sectionStatus(ctx, exam, plan, sectionOf(plan, id))));
  return { statuses, studentIds: scope.sectionIds?.length ? null : studentIds };
}

function previewOf(examId: string, statuses: SectionStatus[], studentIds: Set<string> | null): ExamReleasePreviewDTO {
  const students: ExamReleaseStudentDTO[] = [];
  for (const st of statuses) {
    for (const s of st.inputs.students) {
      if (studentIds && !studentIds.has(s.studentId)) continue;
      const r = st.students.get(s.studentId)!;
      students.push({ studentId: s.studentId, fullName: s.fullName, sectionOfferingId: st.section.sectionOfferingId, sectionLabel: st.section.label, state: r.state, reasons: r.reasons, reportCardId: r.latest?._id ?? null, versionNumber: r.latest?.versionNumber ?? null });
    }
  }
  const n = (state: ExamReleaseStudentDTO['state']) => students.filter((s) => s.state === state).length;
  const counts = { ready: n('READY'), updates: n('UPDATE'), alreadyReleased: n('RELEASED'), held: n('HELD'), blocked: n('BLOCKED') };
  const parts = [`${counts.ready} ready`, ...(counts.updates ? [`${counts.updates} ${counts.updates === 1 ? 'update' : 'updates'}`] : []), ...(counts.alreadyReleased ? [`${counts.alreadyReleased} already released`] : []), `${counts.held} on hold`, `${counts.blocked} blocked`];
  return { examId, students, counts, message: parts.join(', '), canRelease: counts.blocked === 0 && counts.ready + counts.updates > 0 };
}

/** What Release Now would do for these classes, sections or students: counts, who is held and what blocks the rest. */
export async function previewRelease(ctx: ServiceContext, examId: string, scope: ReleaseScopeData): Promise<ExamReleasePreviewDTO> {
  const exam = await resultsExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const { statuses, studentIds } = await scopeStatuses(ctx, exam, plan, scope);
  return previewOf(examId, statuses, studentIds);
}

async function releaseDTO(ctx: ServiceContext, release: ExamReleaseDoc, replayed: boolean): Promise<ExamReleaseDTO> {
  const [users, exam] = await Promise.all([userNames(ctx, [release.releasedBy]), Exam.findOne({ tenantId: ctx.tenantId, _id: release.examId }).select('status').lean<{ status: ExamDoc['status'] }>()]);
  const fresh = release.cardIds.length - release.updates;
  return {
    releaseId: release._id,
    examId: release.examId,
    releaseNumber: release.releaseNumber,
    releasedAt: release.releasedAt.toISOString(),
    releasedBy: users.get(release.releasedBy) ?? null,
    students: release.cardIds.length,
    updates: release.updates,
    examStatus: exam?.status ?? 'RELEASED',
    message: `Released ${fresh} report ${fresh === 1 ? 'card' : 'cards'}${release.updates ? ` and ${release.updates} ${release.updates === 1 ? 'update' : 'updates'}` : ''}.`,
    replayed,
  };
}

/**
 * Release Now. Needs an Idempotency-Key: the same key again is the same release. In one transaction, each ready student's newest card
 * becomes current (the older one is kept as replaced), with one audit entry and one event. Refused while anyone in the scope is blocked.
 * The exam becomes Released when every student on its lists is released or held.
 */
export async function release(ctx: ServiceContext, examId: string, scope: ReleaseScopeData, idempotencyKey: string | undefined): Promise<ExamReleaseDTO> {
  if (!idempotencyKey?.trim()) throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  const key = idempotencyKey.trim().slice(0, 120);
  const exam = await resultsExam(ctx, examId);
  const again = await ExamRelease.findOne({ tenantId: ctx.tenantId, examId, idempotencyKey: key }).lean<ExamReleaseDoc>();
  if (again) return releaseDTO(ctx, again, true);
  const plan = await examPlan(ctx, exam);
  const { statuses, studentIds } = await scopeStatuses(ctx, exam, plan, scope);
  const preview = previewOf(examId, statuses, studentIds);
  if (preview.counts.blocked) {
    const blocked = preview.students.filter((s) => s.state === 'BLOCKED');
    throw new AppError('EXAM_RELEASE_BLOCKED', `${blocked.length} ${blocked.length === 1 ? 'student is' : 'students are'} blocked: ${blocked[0]!.fullName} (${blocked[0]!.sectionLabel}) — ${blocked[0]!.reasons[0]}`, { students: blocked });
  }
  const go = preview.students.filter((s) => s.state === 'READY' || s.state === 'UPDATE');
  if (go.length === 0) throw new AppError('EXAM_RELEASE_BLOCKED', 'There is nothing new to release for these students.');
  const now = new Date();
  try {
    const releaseId = await withTransaction(async (db) => {
      const number = (await ExamRelease.countDocuments({ tenantId: ctx.tenantId, examId }).session(db)) + 1;
      const [doc] = await ExamRelease.create(
        [{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId, locationId: exam.locationId, releaseNumber: number, idempotencyKey: key, sectionIds: scope.sectionIds ?? [], studentIds: scope.studentIds ?? [], cardIds: go.map((s) => s.reportCardId!), updates: go.filter((s) => s.state === 'UPDATE').length, releasedAt: now, releasedBy: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId }],
        { session: db },
      );
      for (const s of go) {
        await ExamReportCard.updateMany({ tenantId: ctx.tenantId, examId, studentId: s.studentId, current: true }, { $set: { current: false, status: 'REPLACED', replacedAt: now, updatedBy: ctx.userId } }, { session: db });
        const res = await ExamReportCard.updateOne({ tenantId: ctx.tenantId, _id: s.reportCardId, status: 'READY' }, { $set: { current: true, status: 'RELEASED', releasedAt: now, releaseId: doc!._id, updatedBy: ctx.userId } }, { session: db });
        if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION', 'A report card changed just now. Check the release again.');
      }
      await recordExamAudit(ctx, db, { entityType: 'exam_release', entityId: doc!._id, action: 'exam_results.released', locationId: exam.locationId, metadata: { examId, releaseNumber: number, students: go.length, updates: doc!.updates, cardIds: doc!.cardIds } });
      await emitExamEvent(db, ctx.tenantId, go.every((s) => s.state === 'UPDATE') ? 'exam.report.revised' : 'exam.results.released', { examId, releaseId: doc!._id, students: go.length });
      return doc!._id;
    });
    await markReleasedIfDone(ctx, exam);
    return releaseDTO(ctx, (await ExamRelease.findOne({ tenantId: ctx.tenantId, _id: releaseId }).lean<ExamReleaseDoc>())!, false);
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      const same = await ExamRelease.findOne({ tenantId: ctx.tenantId, examId, idempotencyKey: key }).lean<ExamReleaseDoc>();
      if (same) return releaseDTO(ctx, same, true);
    }
    throw err;
  }
}

/** Released when every student on the lists has a released card or is on hold. */
async function markReleasedIfDone(ctx: ServiceContext, exam: ExamDoc): Promise<void> {
  const [students, current, held] = await Promise.all([
    ExamCandidate.distinct('studentId', { tenantId: ctx.tenantId, examId: exam._id, removedAt: null, notTaking: false }),
    ExamReportCard.distinct('studentId', { tenantId: ctx.tenantId, examId: exam._id, current: true }),
    ExamHold.distinct('studentId', { tenantId: ctx.tenantId, examId: exam._id, liftedAt: null }),
  ]);
  const covered = new Set([...(current as string[]), ...(held as string[])]);
  if ((students as string[]).every((id) => covered.has(id)) && exam.status !== 'RELEASED') {
    await withTransaction(async (db) => {
      const res = await Exam.updateOne({ tenantId: ctx.tenantId, _id: exam._id, status: { $in: ['OPEN', 'RESULTS'] } }, { $set: { status: 'RELEASED', updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
      if (res.modifiedCount === 1) await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.released', locationId: exam.locationId, changes: [{ field: 'status', from: exam.status, to: 'RELEASED' }] });
    });
  }
}

// ───────────────────────────────────────────────────────────── holds

async function holdDTOs(ctx: ServiceContext, plan: ExamPlan, holds: ExamHoldDoc[]): Promise<ExamHoldDTO[]> {
  const [names, users] = await Promise.all([studentNames(ctx, holds.map((h) => h.studentId)), userNames(ctx, holds.map((h) => h.heldBy))]);
  const sensitive = can(ctx, 'exam:sensitive:view') || can(ctx, 'exam:result:release');
  return holds.map((h) => ({ studentId: h.studentId, fullName: names.get(h.studentId) ?? 'Student', sectionLabel: plan.sections.find((s) => s.sectionOfferingId === h.sectionOfferingId)?.label ?? '', reason: sensitive ? h.reason : null, heldAt: h.heldAt.toISOString(), heldBy: users.get(h.heldBy) ?? null }));
}

export async function listHolds(ctx: ServiceContext, examId: string): Promise<ExamHoldDTO[]> {
  const exam = await resultsExam(ctx, examId);
  return holdDTOs(ctx, await examPlan(ctx, exam), await ExamHold.find({ tenantId: ctx.tenantId, examId, liftedAt: null }).sort({ heldAt: 1 }).lean<ExamHoldDoc[]>());
}

/** Holds a student's results back (private reason). The parent sees "Results not yet released" and no card until the hold is lifted. */
export async function holdStudent(ctx: ServiceContext, examId: string, data: HoldStudentData): Promise<ExamHoldDTO[]> {
  const exam = await resultsExam(ctx, examId);
  const candidate = await ExamCandidate.findOne({ tenantId: ctx.tenantId, examId, studentId: data.studentId, removedAt: null, notTaking: false }).lean<{ sectionOfferingId: string }>();
  if (!candidate) throw AppError.notFound('This student is not taking this exam.');
  if (await ExamHold.exists({ tenantId: ctx.tenantId, examId, studentId: data.studentId, liftedAt: null })) throw new AppError('CONFLICT', 'This student is already on hold.');
  await withTransaction(async (db) => {
    const [doc] = await ExamHold.create([{ tenantId: ctx.tenantId, schoolId: exam.schoolId, examId, studentId: data.studentId, sectionOfferingId: candidate.sectionOfferingId, reason: data.reason, heldBy: ctx.userId, heldAt: new Date(), createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_hold', entityId: doc!._id, action: 'exam_hold.added', locationId: exam.locationId, metadata: { examId, studentId: data.studentId } });
  });
  await markReleasedIfDone(ctx, exam);
  return listHolds(ctx, examId);
}

export async function liftHold(ctx: ServiceContext, examId: string, studentId: string): Promise<ExamHoldDTO[]> {
  const exam = await resultsExam(ctx, examId);
  const hold = await ExamHold.findOne({ tenantId: ctx.tenantId, examId, studentId, liftedAt: null }).lean<ExamHoldDoc>();
  if (!hold) throw AppError.notFound('This student is not on hold.');
  await withTransaction(async (db) => {
    await ExamHold.updateOne({ tenantId: ctx.tenantId, _id: hold._id }, { $set: { liftedAt: new Date(), liftedBy: ctx.userId, updatedBy: ctx.userId } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_hold', entityId: hold._id, action: 'exam_hold.lifted', locationId: exam.locationId, metadata: { examId, studentId } });
  });
  return listHolds(ctx, examId);
}
