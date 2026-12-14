import { createHash } from 'node:crypto';
import { EXAM_CELL_STATUS_LABELS, EXAM_OUTCOME_LABELS, type ExamCellStatus, type ExamGradeScaleDTO, type ExamOutcome, type ExamPartDTO, type ExamResultPartDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { cmp, examTotal, fracText, hundredths, marksText, roundText, subjectExact, type Cell, type SubjectExact } from './calc';
import type { SectionFact } from './context';
import { cellKey } from './marks.context';
import { Exam, ExamCandidate, ExamGrace, ExamMark, ExamMarkSheet, type CandidateSubject, type ExamDoc, type ExamGraceDoc, type ExamMarkDoc, type ExamMarkSheetDoc, type StoredCell, type StoredSubjectResult } from './models';
import { studentNames, type ExamPlan, type PlanSubject } from './plan';

/**
 * The result engine for one section. It reads only APPROVED marks sheets of the exam (and approved sheets of its supplementary exams),
 * approved grace and the frozen student list, then works out each student's subjects, the exam total and the outcome with the exact
 * calculator. Every input goes into a fingerprint (`hash`): the same inputs give the same result, and a different fingerprint later means
 * the result is out of date.
 */

export interface SectionStudent {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  subjects: CandidateSubject[];
}

/** A supplementary attempt of one student in one subject: the cells of its approved sheet. */
interface Attempt {
  examId: string;
  examName: string;
  sheetId: string;
  marks: Map<string, StoredCell>;
}

export interface SectionInputs {
  exam: ExamDoc;
  plan: ExamPlan;
  section: SectionFact;
  /** On the list and taking the exam, by roll number. */
  students: SectionStudent[];
  sheets: ExamMarkSheetDoc[];
  /** SUBJECT sheets not approved yet: results wait for them. */
  unapproved: ExamMarkSheetDoc[];
  /** sheetId → studentId|partKey → saved cell (approved sheets only). */
  marks: Map<string, Map<string, ExamMarkDoc>>;
  grace: ExamGraceDoc[];
  attempts: Map<string, Attempt>;
  hash: string;
}

const byRoll = (a: SectionStudent, b: SectionStudent) => (a.rollNumber ?? '~').localeCompare(b.rollNumber ?? '~', 'en', { numeric: true }) || a.fullName.localeCompare(b.fullName);
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const cellSig = (m: StoredCell) => [m.status, m.value ?? null, m.code ?? null, m.rubric ? Object.entries(m.rubric).sort() : null];

/** Everything one section's results are made from, with its fingerprint. */
export async function sectionInputs(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan, section: SectionFact): Promise<SectionInputs> {
  const [candidates, sheets, grace, supplementaries] = await Promise.all([
    ExamCandidate.find({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: section.sectionOfferingId, removedAt: null }).lean<{ studentId: string; rollNumber: string | null; subjects: CandidateSubject[]; notTaking: boolean }[]>(),
    ExamMarkSheet.find({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: section.sectionOfferingId }).lean<ExamMarkSheetDoc[]>(),
    ExamGrace.find({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: section.sectionOfferingId, status: 'APPROVED' }).lean<ExamGraceDoc[]>(),
    Exam.find({ tenantId: ctx.tenantId, supplementaryOfExamId: exam._id, status: { $ne: 'CANCELLED' } }).select('name').lean<{ _id: string; name: string }[]>(),
  ]);
  const names = await studentNames(ctx, candidates.map((c) => c.studentId));
  const students = candidates.filter((c) => !c.notTaking).map((c) => ({ studentId: c.studentId, fullName: names.get(c.studentId) ?? 'Student', rollNumber: c.rollNumber, subjects: c.subjects })).sort(byRoll);
  const approved = sheets.filter((s) => s.status === 'APPROVED');
  const unapproved = sheets.filter((s) => s.kind === 'SUBJECT' && s.status !== 'APPROVED');

  const suppSheets = supplementaries.length
    ? await ExamMarkSheet.find({ tenantId: ctx.tenantId, examId: { $in: supplementaries.map((e) => e._id) }, sectionOfferingId: section.sectionOfferingId, kind: 'SUBJECT', status: 'APPROVED' }).lean<ExamMarkSheetDoc[]>()
    : [];
  const allMarks = await ExamMark.find({ tenantId: ctx.tenantId, sheetId: { $in: [...approved, ...suppSheets].map((s) => s._id) } }).lean<ExamMarkDoc[]>();
  const marks = new Map<string, Map<string, ExamMarkDoc>>();
  for (const m of allMarks) (marks.get(m.sheetId) ?? marks.set(m.sheetId, new Map()).get(m.sheetId)!).set(cellKey(m.studentId, m.partKey), m);

  // The latest approved supplementary attempt of each student and subject.
  const attempts = new Map<string, Attempt>();
  const examName = new Map(supplementaries.map((e) => [e._id, e.name]));
  for (const sheet of [...suppSheets].sort((a, b) => (a.approvedAt?.getTime() ?? 0) - (b.approvedAt?.getTime() ?? 0))) {
    const byStudent = new Map<string, Map<string, StoredCell>>();
    for (const m of marks.get(sheet._id)?.values() ?? []) (byStudent.get(m.studentId) ?? byStudent.set(m.studentId, new Map()).get(m.studentId)!).set(m.partKey, m);
    for (const [studentId, cells] of byStudent) attempts.set(`${studentId}|${sheet.subjectId}`, { examId: sheet.examId, examName: examName.get(sheet.examId) ?? 'Supplementary exam', sheetId: sheet._id, marks: cells });
  }

  const hash = sha({
    rules: [plan.rules._id, plan.rules.versionNumber],
    students: students.map((s) => [s.studentId, s.subjects.filter((x) => x.taking).map((x) => x.subjectId).sort()]).sort(),
    sheets: sheets.map((s) => [s._id, s.status]).sort(),
    cells: approved
      .filter((s) => s.kind === 'SUBJECT')
      .map((s) => [s._id, [...(marks.get(s._id)?.values() ?? [])].map((m) => [m.studentId, m.partKey, ...cellSig(m)]).sort()])
      .sort(),
    grace: grace.map((g) => [g.studentId, g.subjectId, g.amount]).sort(),
    attempts: [...attempts].map(([k, a]) => [k, a.sheetId, [...a.marks].map(([p, m]) => [p, ...cellSig(m)]).sort()]).sort(),
    supplementaryRule: attempts.size ? plan.rules.content.supplementary : null,
  });
  return { exam, plan, section, students, sheets, unapproved, marks, grace, attempts, hash };
}

// ───────────────────────────────────────────────────────────── one student

const toCell = (m: StoredCell | null | undefined): Cell => {
  if (!m) return { status: 'BLANK' };
  if (m.status === 'MARKS') return { status: 'MARKS', value: m.value ?? 0 };
  if (m.status === 'LEVEL') return { status: 'LEVEL', code: m.code ?? (m.rubric ? Object.values(m.rubric).join('/') : undefined) };
  return { status: m.status };
};

function partView(part: ExamPartDTO, m: StoredCell | null | undefined, na: boolean): ExamResultPartDTO {
  const status: ExamCellStatus = na ? 'NA' : (m?.status ?? 'BLANK');
  const outOf = part.kind === 'MARKS' && part.maxMarks !== null ? marksText(hundredths(part.maxMarks)) : null;
  let text: string;
  if (status === 'MARKS') text = marksText(m!.value ?? 0);
  else if (status === 'LEVEL') text = m!.code ?? (m!.rubric ? Object.values(m!.rubric).join('/') : '');
  else if (status === 'TEXT') text = m!.text ?? '';
  else text = EXAM_CELL_STATUS_LABELS[status];
  return { partKey: part.key, name: part.name, kind: part.kind, status, text, outOf };
}

/** Which attempt counts when there is a supplementary one, as the rules say. Both attempts are kept; this only picks. */
function chooseAttempt(subject: PlanSubject, inputs: SectionInputs, original: Map<string, StoredCell>, attempt: Attempt, work: (cells: Map<string, StoredCell>, capped: boolean) => SubjectExact) {
  const rule = inputs.plan.rules.content.supplementary.rule;
  const first = work(original, false);
  if (rule === 'NEW') return { cells: attempt.marks, result: work(attempt.marks, true), text: `${attempt.examName} counts: the rules use the new attempt.` };
  if (rule === 'REPLACE_FAILED_PART') {
    const failed = subject.rules.parts.filter((p) => {
      const m = original.get(p.key);
      if (!attempt.marks.has(p.key)) return false;
      if (!m || m.status === 'AB' || m.status === 'LT' || m.status === 'BLANK') return true;
      return p.passMarks !== null && m.status === 'MARKS' && (m.value ?? 0) < hundredths(p.passMarks);
    });
    const replace = failed.length ? failed : subject.rules.parts.filter((p) => attempt.marks.get(p.key)?.status === 'MARKS');
    const merged = new Map(original);
    for (const p of replace) merged.set(p.key, attempt.marks.get(p.key)!);
    return { cells: merged, result: work(merged, true), text: `${attempt.examName} replaces ${replace.map((p) => p.name).join(' and ') || 'nothing'}; the other parts keep the first attempt.` };
  }
  const second = work(attempt.marks, true);
  const better = second.percent !== null && (first.percent === null || cmp(second.percent, first.percent) > 0);
  return better
    ? { cells: attempt.marks, result: second, text: `${attempt.examName} counts: it is better than the first attempt (${second.dto.percent}% against ${first.dto.percent ?? 'no percentage'}${first.dto.percent ? '%' : ''}).` }
    : { cells: original, result: first, text: `The first attempt counts: it is not lower than ${attempt.examName} (${first.dto.percent ?? '–'}% against ${second.dto.percent ?? '–'}%).` };
}

export interface StudentResult {
  studentId: string;
  rollNumber: string | null;
  subjects: StoredSubjectResult[];
  total: string | null;
  outOf: string | null;
  percent: string | null;
  exactPercent: string | null;
  grade: string | null;
  outcome: ExamOutcome;
  reasons: string[];
  resultHash: string;
}

export function scaleOf(plan: ExamPlan, classOfferingId: string): ExamGradeScaleDTO | null {
  const key = plan.classes.get(classOfferingId)?.group?.gradeScaleKey ?? null;
  return plan.rules.content.gradeScales.find((s) => s.key === key) ?? null;
}

export function calculateStudent(inputs: SectionInputs, student: SectionStudent): StudentResult {
  const content = inputs.plan.rules.content;
  const entry = inputs.plan.classes.get(inputs.section.classOfferingId);
  const scale = scaleOf(inputs.plan, inputs.section.classOfferingId);
  const subjects: StoredSubjectResult[] = [];
  const forTotal: { name: string; inTotal: boolean; result: SubjectExact }[] = [];
  for (const subject of entry?.subjects ?? []) {
    const taking = student.subjects.some((s) => s.subjectId === subject.subjectId && s.taking);
    const sheet = inputs.sheets.find((s) => s.kind === 'SUBJECT' && s.subjectId === subject.subjectId) ?? null;
    const grace = inputs.grace.filter((g) => g.studentId === student.studentId && g.subjectId === subject.subjectId).reduce((s, g) => s + g.amount, 0);
    const original = new Map<string, StoredCell>();
    for (const part of subject.rules.parts) {
      const m = sheet && sheet.status === 'APPROVED' ? inputs.marks.get(sheet._id)?.get(cellKey(student.studentId, part.key)) : undefined;
      if (m) original.set(part.key, m);
    }
    const work = (cells: Map<string, StoredCell>, capped: boolean) =>
      subjectExact(subject.rules, content, scale, taking ? Object.fromEntries(subject.rules.parts.map((p) => [p.key, toCell(cells.get(p.key))])) : Object.fromEntries(subject.rules.parts.map((p) => [p.key, { status: 'NA' } as Cell])), {
        grace,
        capPercent: capped ? content.supplementary.capPercent : null,
      });
    const attempt = taking ? inputs.attempts.get(`${student.studentId}|${subject.subjectId}`) : undefined;
    const chosen = attempt ? chooseAttempt(subject, inputs, original, attempt, work) : { cells: original, result: work(original, false), text: null };
    const dto = chosen.result.dto;
    subjects.push({
      ...dto,
      subjectId: subject.subjectId,
      inTotal: subject.rules.inTotal,
      parts: subject.rules.parts.map((p) => partView(p, chosen.cells.get(p.key), !taking)),
      grace: grace > 0 ? marksText(grace) : null,
      attempt: chosen.text,
      sheetId: sheet?._id ?? null,
      exact: chosen.result.total && chosen.result.outOf ? { total: fracText(chosen.result.total), outOf: fracText(chosen.result.outOf) } : null,
    });
    if (taking) forTotal.push({ name: subject.name, inTotal: subject.rules.inTotal, result: chosen.result });
  }
  const t = examTotal(forTotal, content, scale);
  const result = {
    studentId: student.studentId,
    rollNumber: student.rollNumber,
    subjects,
    total: t.total ? roundText(t.total, content.displayDecimals) : null,
    outOf: t.outOf ? roundText(t.outOf, 2) : null,
    percent: t.percent ? roundText(t.percent, content.displayDecimals, true) : null,
    exactPercent: t.percent ? fracText(t.percent) : null,
    grade: t.grade,
    outcome: t.outcome as ExamOutcome,
    reasons: t.reasons,
  };
  return { ...result, resultHash: sha({ ...result, subjects: subjects.map(({ steps: _s, ...rest }) => rest) }) };
}

/** "Incomplete — Mathematics: Written is not entered yet." Never just a code. */
export function outcomeText(outcome: ExamOutcome, reasons: string[]): string {
  const label = EXAM_OUTCOME_LABELS[outcome];
  if (outcome === 'PASS' || reasons.length === 0) return outcome === 'NOT_APPLICABLE' ? 'Not applicable — grades and comments only' : label;
  return `${label} — ${reasons[0]}${reasons.length > 1 ? ` (and ${reasons.length - 1} more)` : ''}`;
}
