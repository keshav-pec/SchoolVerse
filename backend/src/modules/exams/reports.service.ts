import { randomUUID } from 'node:crypto';
import { EXAM_CELL_STATUS_LABELS, EXAM_OUTCOME_LABELS, EXAM_REPORT_LABELS, type ExamReportDTO, type ExamReportQuery, type ExamReportType } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { toCsv } from '../../platform/identity/csv';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { campusAndSession, recordExamAudit, shortDate } from './context';
import { cellText } from './marks.cells';
import { cellKey, examFacts, shapesFor } from './marks.context';
import { sheetSummaries } from './marks.service';
import { Exam, ExamMarkSheet, ExamResult, type ExamDoc, type ExamMarkSheetDoc, type ExamResultDoc } from './models';
import { examPlan, loadExam, studentNames, type ExamPlan } from './plan';
import { latestRun, sectionOf } from './results.service';
import { sectionInputs } from './results.engine';

/**
 * The four exam reports: Marks progress (sheets by state and teacher), Marks register (every mark of a section, labelled "Draft" until
 * approved), Tabulation sheet (students × subjects with totals and the outcome) and Result analysis (counts with the number of students
 * behind each, and the grade spread; "No results yet" instead of 0%). JSON for the screen; CSV needs `exam:report:export`, is audited and
 * safe from spreadsheet formulas.
 */

type Col = ExamReportDTO['columns'][number];
const col = (key: string, label: string): Col => ({ key, label });

async function examsOf(ctx: ServiceContext, q: ExamReportQuery): Promise<ExamDoc[]> {
  if (q.examId) {
    const exam = await loadExam(ctx, q.examId);
    if (exam.locationId !== q.locationId || exam.academicSessionId !== q.academicSessionId) throw AppError.notFound('Exam not found.');
    return [exam];
  }
  return Exam.find({ tenantId: ctx.tenantId, locationId: q.locationId, academicSessionId: q.academicSessionId, status: { $ne: 'CANCELLED' } }).sort({ startDate: 1 }).lean<ExamDoc[]>();
}

const needExam = (q: ExamReportQuery) => {
  if (!q.examId) throw AppError.validation({ examId: 'Choose an exam.' });
};

async function marksProgress(ctx: ServiceContext, q: ExamReportQuery): Promise<ExamReportDTO> {
  const exams = await examsOf(ctx, q);
  const sheets = await ExamMarkSheet.find({ tenantId: ctx.tenantId, examId: { $in: exams.map((e) => e._id) }, ...(q.sectionId ? { sectionOfferingId: q.sectionId } : {}) }).lean<ExamMarkSheetDoc[]>();
  const rows = (await sheetSummaries(ctx, sheets))
    .map(({ summary }) => ({ exam: summary.examName, sheet: summary.title, teacher: summary.assignedName ?? 'No teacher yet', state: summary.state === 'APPROVED' ? 'Approved' : summary.state === 'SUBMITTED' ? 'Waiting for review' : summary.state === 'RETURNED' ? 'Sent back' : summary.state === 'IN_PROGRESS' ? 'In progress' : 'Not started', entered: `${summary.counts.entered} of ${summary.counts.expected}`, due: shortDate(summary.dueDate), overdue: summary.overdue ? 'Overdue' : '' }))
    .sort((a, b) => a.exam.localeCompare(b.exam) || a.sheet.localeCompare(b.sheet, 'en', { numeric: true }));
  return {
    type: 'marks-progress',
    title: EXAM_REPORT_LABELS['marks-progress'],
    columns: [col('exam', 'Exam'), col('sheet', 'Sheet'), col('teacher', 'Teacher'), col('state', 'State'), col('entered', 'Entered'), col('due', 'Due'), col('overdue', 'Overdue')],
    rows,
    draft: false,
    notes: [`${rows.filter((r) => r.state === 'Approved').length} of ${rows.length} sheets approved.`],
    empty: rows.length ? null : 'No marks sheets yet. They are made when marks entry opens.',
  };
}

async function marksRegister(ctx: ServiceContext, q: ExamReportQuery): Promise<ExamReportDTO> {
  needExam(q);
  if (!q.sectionId) throw AppError.validation({ sectionId: 'Choose a section.' });
  const [exam] = await examsOf(ctx, q);
  const plan = await examPlan(ctx, exam!);
  const section = sectionOf(plan, q.sectionId);
  const f = await examFacts(ctx, exam!, plan);
  const sheets = await ExamMarkSheet.find({ tenantId: ctx.tenantId, examId: exam!._id, sectionOfferingId: section.sectionOfferingId, kind: 'SUBJECT' }).lean<ExamMarkSheetDoc[]>();
  const shapes = (await shapesFor(ctx, f, sheets)).sort((a, b) => (a.subjectName ?? '').localeCompare(b.subjectName ?? ''));
  const columns = [col('roll', 'Roll'), col('name', 'Name')];
  for (const s of shapes) for (const c of s.columns) columns.push(col(`${s.sheet._id}|${c.key}`, `${s.subjectName} ${c.name}${c.maxMarks !== null ? ` /${c.maxMarks}` : ''}`));
  const students = new Map<string, { roll: string; name: string }>();
  for (const s of shapes) for (const r of s.rows) students.set(r.studentId, { roll: r.rollNumber ?? '', name: r.fullName });
  const rows = [...students].map(([id, who]) => {
    const row: Record<string, string> = { roll: who.roll, name: who.name };
    for (const s of shapes) {
      for (const c of s.columns) {
        const onSheet = s.rows.some((r) => r.studentId === id);
        const m = s.marks.get(cellKey(id, c.key)) ?? null;
        row[`${s.sheet._id}|${c.key}`] = !onSheet ? 'NA' : m && m.status !== 'MARKS' && m.status !== 'LEVEL' && m.status !== 'TEXT' ? EXAM_CELL_STATUS_LABELS[m.status] : cellText(m) || 'Not entered';
      }
    }
    return row;
  });
  rows.sort((a, b) => a.roll!.localeCompare(b.roll!, 'en', { numeric: true }) || a.name!.localeCompare(b.name!));
  const draft = shapes.some((s) => s.sheet.status !== 'APPROVED');
  return { type: 'marks-register', title: `${EXAM_REPORT_LABELS['marks-register']} · ${exam!.name} · ${section.label}`, columns, rows, draft, notes: draft ? ['Draft: some marks sheets are not approved yet.'] : [], empty: shapes.length ? null : 'No marks sheets yet. They are made when marks entry opens.' };
}

/** The latest calculation of each section of the exam (all sections, or the one asked for). */
async function resultsOf(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, sectionId?: string) {
  const sections = sectionId ? [sectionOf(plan, sectionId)] : plan.sections;
  const out: { label: string; classOfferingId: string; results: ExamResultDoc[]; draft: boolean }[] = [];
  for (const section of sections) {
    const run = await latestRun(ctx, exam._id, section.sectionOfferingId);
    if (!run) continue;
    const inputs = await sectionInputs(ctx, exam, plan, section);
    const results = await ExamResult.find({ tenantId: ctx.tenantId, runId: run._id }).lean<ExamResultDoc[]>();
    out.push({ label: section.label, classOfferingId: section.classOfferingId, results, draft: run.status !== 'APPROVED' || inputs.hash !== run.inputHash });
  }
  return out;
}

async function tabulation(ctx: ServiceContext, q: ExamReportQuery): Promise<ExamReportDTO> {
  needExam(q);
  const [exam] = await examsOf(ctx, q);
  const plan = await examPlan(ctx, exam!);
  const sections = await resultsOf(ctx, exam!, plan, q.sectionId);
  const subjectIds = [...new Set(sections.flatMap((s) => (plan.classes.get(s.classOfferingId)?.subjects ?? []).map((x) => x.subjectId)))];
  const names = await studentNames(ctx, sections.flatMap((s) => s.results.map((r) => r.studentId)));
  const columns = [col('section', 'Section'), col('roll', 'Roll'), col('name', 'Name'), ...subjectIds.map((id) => col(id, plan.subjectNames.get(id) ?? 'Subject')), col('total', 'Total'), col('percent', '%'), col('grade', 'Grade'), col('outcome', 'Result')];
  const rows = sections.flatMap((s) =>
    s.results.map((r) => {
      const row: Record<string, string> = { section: s.label, roll: r.rollNumber ?? '', name: names.get(r.studentId) ?? 'Student', total: r.total && r.outOf ? `${r.total}/${r.outOf}` : '', percent: r.percent ?? '', grade: r.grade ?? '', outcome: EXAM_OUTCOME_LABELS[r.outcome] };
      for (const id of subjectIds) {
        const sub = r.subjects.find((x) => x.subjectId === id);
        row[id] = !sub ? '' : sub.state === 'NOT_APPLICABLE' ? 'NA' : sub.state === 'INCOMPLETE' ? 'Incomplete' : sub.state === 'GRADES' ? (sub.parts.find((p) => p.status === 'LEVEL')?.text ?? '') : `${sub.total}/${sub.outOf}${sub.grade ? ` ${sub.grade}` : ''}`;
      }
      return row;
    }).sort((a, b) => a.roll!.localeCompare(b.roll!, 'en', { numeric: true }) || a.name!.localeCompare(b.name!)),
  );
  const draft = sections.some((s) => s.draft);
  return { type: 'tabulation', title: `${EXAM_REPORT_LABELS.tabulation} · ${exam!.name}`, columns, rows, draft, notes: draft ? ['Draft: some results are not approved or are out of date.'] : [], empty: rows.length ? null : 'No results yet. Work the results out on the Results screen.' };
}

async function resultAnalysis(ctx: ServiceContext, q: ExamReportQuery): Promise<ExamReportDTO> {
  needExam(q);
  const [exam] = await examsOf(ctx, q);
  const plan = await examPlan(ctx, exam!);
  const sections = await resultsOf(ctx, exam!, plan, q.sectionId);
  const results = sections.flatMap((s) => s.results);
  const of = (n: number, total: number) => (total ? `${n} of ${total} (${Math.round((n * 1000) / total) / 10}%)` : 'No results yet');
  const subjectIds = [...new Set(sections.flatMap((s) => (plan.classes.get(s.classOfferingId)?.subjects ?? []).map((x) => x.subjectId)))];
  const lines = [
    { what: 'Whole exam', pick: (r: ExamResultDoc) => ({ outcome: r.outcome as string, grade: r.grade }) },
    ...subjectIds.map((id) => ({ what: plan.subjectNames.get(id) ?? 'Subject', pick: (r: ExamResultDoc) => { const s = r.subjects.find((x) => x.subjectId === id); return s && s.state !== 'NOT_APPLICABLE' ? { outcome: s.outcome as string, grade: s.grade } : null; } })),
  ];
  const rows = lines.map(({ what, pick }) => {
    const picked = results.map(pick).filter((x): x is { outcome: string; grade: string | null } => x !== null);
    const grades = new Map<string, number>();
    for (const p of picked) if (p.grade) grades.set(p.grade, (grades.get(p.grade) ?? 0) + 1);
    return {
      what,
      students: String(picked.length),
      pass: of(picked.filter((p) => p.outcome === 'PASS').length, picked.length),
      notMet: of(picked.filter((p) => p.outcome === 'NOT_MET').length, picked.length),
      incomplete: of(picked.filter((p) => p.outcome === 'INCOMPLETE').length, picked.length),
      grades: [...grades].sort((a, b) => a[0].localeCompare(b[0])).map(([g, n]) => `${g}: ${n}`).join(', '),
    };
  });
  const draft = sections.some((s) => s.draft);
  return {
    type: 'result-analysis',
    title: `${EXAM_REPORT_LABELS['result-analysis']} · ${exam!.name}`,
    columns: [col('what', 'Subject'), col('students', 'Students'), col('pass', 'Pass'), col('notMet', 'Not met'), col('incomplete', 'Incomplete'), col('grades', 'Grades')],
    rows: results.length ? rows : [],
    draft,
    notes: draft ? ['Draft: some results are not approved or are out of date.'] : [],
    empty: results.length ? null : 'No results yet. Work the results out on the Results screen.',
  };
}

const BUILDERS: Record<ExamReportType, (ctx: ServiceContext, q: ExamReportQuery) => Promise<ExamReportDTO>> = { 'marks-progress': marksProgress, 'marks-register': marksRegister, tabulation, 'result-analysis': resultAnalysis };

export async function report(ctx: ServiceContext, type: ExamReportType, q: ExamReportQuery): Promise<ExamReportDTO> {
  await campusAndSession(ctx, q.locationId, q.academicSessionId);
  return BUILDERS[type](ctx, q);
}

/** The same report as a CSV file: `exam:report:export` only, audited, cells safe from spreadsheet formulas. */
export async function reportCsv(ctx: ServiceContext, type: ExamReportType, q: ExamReportQuery): Promise<{ fileName: string; body: string }> {
  if (!can(ctx, 'exam:report:export')) throw new AppError('FORBIDDEN', undefined, { required: ['exam:report:export'] });
  const data = await report(ctx, type, q);
  const body = toCsv(
    data.columns.map((c) => c.label),
    data.rows.map((r) => data.columns.map((c) => r[c.key] ?? '')),
  );
  await withTransaction(async (db) => {
    await recordExamAudit(ctx, db, { entityType: 'exam_report', entityId: randomUUID(), action: 'exam_report.exported', locationId: q.locationId, metadata: { type, examId: q.examId ?? null, sectionId: q.sectionId ?? null, rows: data.rows.length, draft: data.draft } });
  });
  return { fileName: `${type}${data.draft ? '-draft' : ''}.csv`, body };
}
