import { createHash } from 'node:crypto';
import {
  EXAM_MARKS_STATUSES,
  EXAM_SHEET_STATE_LABELS,
  type ExamMarkSheetDTO,
  type ExamPresenceStatus,
  type ExamSheetCountsDTO,
  type ExamSheetRowDTO,
  type ExamSheetState,
  type ExamSheetSummaryDTO,
} from '@shared';
import { AppError } from '../../core/errors';
import { recordSecurityEvent } from '../../platform/identity/security-events';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { findCallerEmployee } from '../staff/access';
import { employeeService } from '../staff/employee-contract';
import { employeeNames, sectionsOf, userNames, type SectionFact } from './context';
import { cellDTO, isFilled, storedOf, type SheetColumn } from './marks.cells';
import {
  ExamCandidate,
  ExamLayout,
  ExamMark,
  ExamMarkSheet,
  ExamPresence,
  ExamSitting,
  type ExamCandidateDoc,
  type ExamDoc,
  type ExamMarkDoc,
  type ExamMarkSheetDoc,
  type ExamPresenceDoc,
  type ExamSittingDoc,
} from './models';
import { examPlan, loadExam, studentNames, type ExamPlan } from './plan';

/**
 * Everything a marks sheet is made of, worked out from the exam's pinned rules and its frozen student lists: the columns (the subject's
 * parts, the co-scholastic areas, or the remark and private note), the rows (students on the list who take the subject), the saved cells
 * and the exam-day registers. Who may see and change a sheet is decided here too.
 */

// ───────────────────────────────────────────────────────────── who

export interface Caller {
  employeeId: string | null;
  isAdmin: boolean;
  canEnter: boolean;
  canReview: boolean;
  sensitive: boolean;
}

export async function callerOf(ctx: ServiceContext): Promise<Caller> {
  const employee = ctx.role === 'PARENT' ? null : await findCallerEmployee(ctx);
  return { employeeId: employee?._id ?? null, isAdmin: ctx.role === 'SCHOOL_ADMIN', canEnter: can(ctx, 'exam:marks:enter'), canReview: can(ctx, 'exam:marks:review'), sensitive: can(ctx, 'exam:sensitive:view') };
}

/** The teacher the sheet is given to, or a School Admin entering on their behalf. */
export const mayEnter = (caller: Caller, sheet: Pick<ExamMarkSheetDoc, 'assignedEmployeeId'>) => caller.canEnter && (caller.isAdmin || (caller.employeeId !== null && caller.employeeId === sheet.assignedEmployeeId));
/** Reviewers see every sheet at their campuses; a teacher sees only their own. */
export const maySee = (caller: Caller, sheet: Pick<ExamMarkSheetDoc, 'assignedEmployeeId'>) => caller.canReview || mayEnter(caller, sheet);

/** A sheet the caller may see, with its exam. Anyone else gets 404, as for a sheet that does not exist. */
export async function loadSheet(ctx: ServiceContext, sheetId: string): Promise<{ sheet: ExamMarkSheetDoc; exam: ExamDoc; caller: Caller }> {
  const sheet = await ExamMarkSheet.findOne({ _id: sheetId, tenantId: ctx.tenantId }).lean<ExamMarkSheetDoc>();
  if (!sheet) throw AppError.notFound('Marks sheet not found.');
  const exam = await loadExam(ctx, sheet.examId).catch(() => {
    throw AppError.notFound('Marks sheet not found.');
  });
  const caller = await callerOf(ctx);
  if (!maySee(caller, sheet)) {
    await recordSecurityEvent({ tenantId: ctx.tenantId, type: 'CROSS_SCOPE_DENIED', actorUserId: ctx.userId, targetId: sheetId, ip: ctx.ip ?? null, outcome: 'DENIED', metadata: { resource: 'exam_mark_sheet' } });
    throw AppError.notFound('Marks sheet not found.');
  }
  return { sheet, exam, caller };
}

/** Why the caller cannot type in this sheet right now, in words; null when they can. */
export function whyLocked(caller: Caller, exam: ExamDoc, sheet: ExamMarkSheetDoc, assignedName: string | null): string | null {
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) return exam.status === 'CANCELLED' ? 'This exam was cancelled.' : 'Marks entry is not open for this exam.';
  if (sheet.status === 'APPROVED') return 'Approved. A change now needs a correction.';
  if (sheet.status === 'SUBMITTED') return 'Submitted. It is waiting for review.';
  if (!mayEnter(caller, sheet)) return sheet.assignedEmployeeId ? `Only ${assignedName ?? 'the teacher of this sheet'} can enter marks on this sheet.` : 'No teacher is given this sheet yet. The exam office can hand it to someone.';
  return null;
}

/** The sheet's lock for one cell: a sheet sent back with chosen cells lets only those change. */
export const cellReturned = (sheet: Pick<ExamMarkSheetDoc, 'status' | 'returnedCells'>, studentId: string, partKey: string) =>
  sheet.status === 'RETURNED' && Boolean(sheet.returnedCells?.some((c) => c.studentId === studentId && c.partKey === partKey));
export const cellOpen = (sheet: Pick<ExamMarkSheetDoc, 'status' | 'returnedCells'>, studentId: string, partKey: string) =>
  sheet.status === 'OPEN' || (sheet.status === 'RETURNED' && (!sheet.returnedCells || cellReturned(sheet, studentId, partKey)));

// ───────────────────────────────────────────────────────────── what a sheet is made of

export interface SheetRow {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
}

export interface SheetShape {
  sheet: ExamMarkSheetDoc;
  section: SectionFact;
  subjectName: string | null;
  className: string;
  title: string;
  markDecimals: number;
  columns: SheetColumn[];
  rows: SheetRow[];
  leftOut: { studentId: string; fullName: string; rollNumber: string | null; why: string }[];
  rowsHash: string;
  /** studentId|partKey → saved cell. */
  marks: Map<string, ExamMarkDoc>;
  /** sittingId → studentId → status (submitted registers only). */
  presence: Map<string, Map<string, ExamPresenceStatus>>;
}

export const rowsHashOf = (studentIds: string[]) => createHash('sha256').update([...studentIds].sort().join('|')).digest('hex').slice(0, 16);
export const cellKey = (studentId: string, partKey: string) => `${studentId}|${partKey}`;
const byRoll = <T extends { rollNumber: string | null; fullName: string }>(a: T, b: T) => (a.rollNumber ?? '~').localeCompare(b.rollNumber ?? '~', 'en', { numeric: true }) || a.fullName.localeCompare(b.fullName);

/** The shared facts of one exam, loaded once for many sheets. */
export interface ExamFacts {
  exam: ExamDoc;
  plan: ExamPlan;
  sections: Map<string, SectionFact>;
  candidates: ExamCandidateDoc[];
  names: Map<string, string>;
  sittings: Map<string, ExamSittingDoc>;
  presence: Map<string, Map<string, ExamPresenceStatus>>;
}

export async function examFacts(ctx: ServiceContext, exam: ExamDoc, plan?: ExamPlan): Promise<ExamFacts> {
  const p = plan ?? (await examPlan(ctx, exam));
  const [candidates, sittings, registers] = await Promise.all([
    ExamCandidate.find({ tenantId: ctx.tenantId, examId: exam._id, removedAt: null }).lean<ExamCandidateDoc[]>(),
    ExamSitting.find({ tenantId: ctx.tenantId, examId: exam._id }).lean<ExamSittingDoc[]>(),
    ExamPresence.find({ tenantId: ctx.tenantId, examId: exam._id, status: 'SUBMITTED' }).lean<ExamPresenceDoc[]>(),
  ]);
  const presence = new Map<string, Map<string, ExamPresenceStatus>>();
  for (const r of registers) for (const e of r.entries) (presence.get(r.sittingId) ?? presence.set(r.sittingId, new Map()).get(r.sittingId)!).set(e.studentId, e.status);
  return {
    exam,
    plan: p,
    sections: new Map(p.sections.map((s) => [s.sectionOfferingId, s])),
    candidates,
    names: await studentNames(ctx, candidates.map((c) => c.studentId)),
    sittings: new Map(sittings.map((s) => [`${s.classOfferingId}|${s.subjectId}|${s.partKey}`, s])),
    presence,
  };
}

const REMARK_COLUMNS: SheetColumn[] = [
  { key: 'REMARK', name: 'Remark for the report card', kind: 'COMMENT', maxMarks: null, countsInTotal: false, levels: [], criteria: [], maxLength: 500, required: true, allowsCodes: false, private: false, sittingId: null, sittingDate: null },
  { key: 'PRIVATE', name: 'Private note', kind: 'COMMENT', maxMarks: null, countsInTotal: false, levels: [], criteria: [], maxLength: 500, required: false, allowsCodes: false, private: true, sittingId: null, sittingDate: null },
];

export function columnsOf(f: ExamFacts, sheet: Pick<ExamMarkSheetDoc, 'kind' | 'classOfferingId' | 'subjectId'>): SheetColumn[] {
  const content = f.plan.rules.content;
  const levelsOf = (key: string | null) => content.levelScales.find((s) => s.key === key)?.levels ?? [];
  if (sheet.kind === 'REMARKS') return REMARK_COLUMNS;
  const entry = f.plan.classes.get(sheet.classOfferingId);
  if (sheet.kind === 'CO_SCHOLASTIC') {
    const co = entry?.group?.coScholastic;
    return (co?.areas ?? []).map((a) => ({ key: a.key, name: a.name, kind: 'GRADE' as const, maxMarks: null, countsInTotal: false, levels: levelsOf(co?.levelScaleKey ?? null), criteria: [], maxLength: null, required: true, allowsCodes: true, private: false, sittingId: null, sittingDate: null }));
  }
  const subject = entry?.subjects.find((s) => s.subjectId === sheet.subjectId);
  return (subject?.rules.parts ?? []).map((p) => {
    const sitting = p.needsSitting ? f.sittings.get(`${sheet.classOfferingId}|${sheet.subjectId}|${p.key}`) : undefined;
    return { key: p.key, name: p.name, kind: p.kind, maxMarks: p.maxMarks, countsInTotal: p.countsInTotal, levels: levelsOf(p.levelScaleKey), criteria: p.criteria, maxLength: p.maxLength, required: p.kind !== 'COMMENT', allowsCodes: true, private: false, sittingId: sitting?._id ?? null, sittingDate: sitting?.date ?? null };
  });
}

/** Who has a row: the section's confirmed list, minus students not taking the exam and, on a subject sheet, students who do not study it. */
export function rowsOf(f: ExamFacts, sheet: Pick<ExamMarkSheetDoc, 'kind' | 'sectionOfferingId' | 'subjectId'>) {
  const rows: SheetRow[] = [];
  const leftOut: SheetShape['leftOut'] = [];
  for (const c of f.candidates.filter((x) => x.sectionOfferingId === sheet.sectionOfferingId)) {
    const person = { studentId: c.studentId, fullName: f.names.get(c.studentId) ?? 'Student', rollNumber: c.rollNumber };
    if (c.notTaking) leftOut.push({ ...person, why: 'Not taking this exam' });
    else if (sheet.kind === 'SUBJECT' && !c.subjects.some((s) => s.subjectId === sheet.subjectId && s.taking)) leftOut.push({ ...person, why: 'Not studying this subject (NA, not a zero)' });
    else rows.push(person);
  }
  rows.sort(byRoll);
  leftOut.sort(byRoll);
  return { rows, leftOut, rowsHash: rowsHashOf(rows.map((r) => r.studentId)) };
}

export function shapeOf(f: ExamFacts, sheet: ExamMarkSheetDoc, marks: ExamMarkDoc[]): SheetShape {
  const section = f.sections.get(sheet.sectionOfferingId) ?? { sectionOfferingId: sheet.sectionOfferingId, classOfferingId: sheet.classOfferingId, label: 'Section', sequence: 0 };
  const subjectName = sheet.subjectId ? (f.plan.subjectNames.get(sheet.subjectId) ?? 'Subject') : null;
  const what = sheet.kind === 'SUBJECT' ? subjectName : sheet.kind === 'REMARKS' ? 'Remarks' : 'Co-scholastic areas';
  return { sheet, section, subjectName, className: f.plan.classNames.get(sheet.classOfferingId) ?? '', title: `${section.label} · ${what}`, markDecimals: f.plan.rules.content.markDecimals, columns: columnsOf(f, sheet), ...rowsOf(f, sheet), marks: new Map(marks.filter((m) => m.sheetId === sheet._id).map((m) => [cellKey(m.studentId, m.partKey), m])), presence: f.presence };
}

export async function shapesFor(ctx: ServiceContext, f: ExamFacts, sheets: ExamMarkSheetDoc[]): Promise<SheetShape[]> {
  if (sheets.length === 0) return [];
  const marks = await ExamMark.find({ tenantId: ctx.tenantId, sheetId: { $in: sheets.map((s) => s._id) } }).lean<ExamMarkDoc[]>();
  return sheets.map((s) => shapeOf(f, s, marks));
}

// ───────────────────────────────────────────────────────────── counts and words

/** The exam-day register for one student and column: PENDING until the register of that paper is submitted. */
export const examDayOf = (shape: SheetShape, column: SheetColumn, studentId: string): ExamPresenceStatus | 'PENDING' | null =>
  column.sittingId ? (shape.presence.get(column.sittingId)?.get(studentId) ?? 'PENDING') : null;

export function countsOf(shape: SheetShape): ExamSheetCountsDTO {
  const required = shape.columns.filter((c) => c.required);
  let entered = 0;
  let toCheck = 0;
  for (const row of shape.rows) {
    for (const column of shape.columns) {
      const m = shape.marks.get(cellKey(row.studentId, column.key)) ?? null;
      if (column.required && isFilled(column, m)) entered += 1;
      if (m?.status === 'EX' && !m.reason) toCheck += 1;
      if (m?.status === 'MARKS' && examDayOf(shape, column, row.studentId) === 'ABSENT') toCheck += 1;
    }
  }
  const expected = shape.rows.length * required.length;
  return { students: shape.rows.length, expected, entered, missing: expected - entered, toCheck, returned: shape.sheet.status === 'RETURNED' ? (shape.sheet.returnedCells?.length ?? 0) : 0 };
}

export function stateOf(shape: SheetShape): ExamSheetState {
  const s = shape.sheet.status;
  if (s !== 'OPEN') return s;
  return [...shape.marks.values()].some((m) => m.status !== 'BLANK') ? 'IN_PROGRESS' : 'NOT_STARTED';
}

const partsText = (shape: SheetShape) =>
  shape.sheet.kind === 'REMARKS' ? 'Remarks for the report card' : shape.columns.map((c) => (c.kind === 'MARKS' && c.maxMarks !== null ? `${c.name} /${c.maxMarks}` : c.name)).join(', ');

export function submitBlockers(shape: SheetShape, counts: ExamSheetCountsDTO, locked: string | null): string[] {
  if (locked) return [locked];
  const out: string[] = [];
  if (shape.rows.length === 0) out.push('There are no students on this sheet.');
  if (counts.missing > 0) out.push(`${counts.missing} ${counts.missing === 1 ? 'mark is' : 'marks are'} not entered yet. A blank is never counted as zero: type the marks, or AB, EX or LT.`);
  const noReason = shape.rows.flatMap((r) => shape.columns.filter((c) => shape.marks.get(cellKey(r.studentId, c.key))?.status === 'EX' && !shape.marks.get(cellKey(r.studentId, c.key))?.reason)).length;
  if (noReason > 0) out.push(`${noReason} Exempt ${noReason === 1 ? 'mark needs' : 'marks need'} a reason.`);
  return out;
}

export function summaryOf(shape: SheetShape, exam: ExamDoc, assignedName: string | null, today: string): ExamSheetSummaryDTO {
  const counts = countsOf(shape);
  const state = stateOf(shape);
  const s = shape.sheet;
  const nextAction: ExamSheetSummaryDTO['nextAction'] = !s.assignedEmployeeId
    ? 'NO_TEACHER'
    : state === 'RETURNED'
      ? 'FIX_RETURNED'
      : state === 'SUBMITTED'
        ? 'WAITING'
        : state === 'APPROVED'
          ? 'DONE'
          : state === 'NOT_STARTED'
            ? 'ENTER'
            : 'CONTINUE';
  return {
    sheetId: s._id,
    examId: exam._id,
    examName: exam.name,
    examType: exam.type,
    kind: s.kind,
    title: shape.title,
    sectionOfferingId: s.sectionOfferingId,
    sectionLabel: shape.section.label,
    subjectName: shape.subjectName,
    parts: partsText(shape),
    dueDate: exam.marksDueDate,
    overdue: exam.marksDueDate < today && (state === 'NOT_STARTED' || state === 'IN_PROGRESS' || state === 'RETURNED'),
    status: s.status,
    state,
    assignedEmployeeId: s.assignedEmployeeId,
    assignedName,
    counts,
    nextAction,
    submittedAt: s.submittedAt?.toISOString() ?? null,
    returnReason: s.status === 'RETURNED' ? s.returnReason : null,
  };
}

export const stateLabel = (state: ExamSheetState) => EXAM_SHEET_STATE_LABELS[state];

/** The whole sheet for the screen: columns, rows with each cell, what is locked and why, and what still stops Submit. */
export async function sheetDTO(ctx: ServiceContext, shape: SheetShape, exam: ExamDoc, caller: Caller): Promise<ExamMarkSheetDTO> {
  const s = shape.sheet;
  const [employees, users] = await Promise.all([
    employeeNames(ctx, s.assignedEmployeeId ? [s.assignedEmployeeId] : []),
    userNames(ctx, [...[...shape.marks.values()].map((m) => m.updatedBy ?? ''), s.returnedBy ?? '', s.submittedBy ?? '', s.approvedBy ?? '']),
  ]);
  const assignedName = s.assignedEmployeeId ? (employees.get(s.assignedEmployeeId) ?? null) : null;
  const locked = whyLocked(caller, exam, s, assignedName);
  const counts = countsOf(shape);
  const blockers = submitBlockers(shape, counts, locked);
  const showPrivate = caller.sensitive || mayEnter(caller, s);
  const columns = shape.columns.filter((c) => !c.private || showPrivate);
  const rows: ExamSheetRowDTO[] = shape.rows.map((row) => {
    const examDay: ExamSheetRowDTO['examDay'] = {};
    const cells: ExamSheetRowDTO['cells'] = {};
    for (const column of columns) {
      const day = examDayOf(shape, column, row.studentId);
      if (day) examDay[column.key] = day;
      const m = shape.marks.get(cellKey(row.studentId, column.key)) ?? null;
      const stored = m ? storedOf(m) : null;
      cells[column.key] = cellDTO(column.key, stored, {
        version: m?.version ?? 0,
        suggestion: day === 'ABSENT' && (!stored || stored.status === 'BLANK') ? 'AB' : null,
        returned: cellReturned(s, row.studentId, column.key),
        locked: locked !== null || !cellOpen(s, row.studentId, column.key),
        updatedAt: m?.updatedAt ?? null,
        updatedBy: m?.updatedBy ? (users.get(m.updatedBy) ?? null) : null,
        showReason: caller.sensitive || mayEnter(caller, s) || caller.canReview,
      });
    }
    return { studentId: row.studentId, fullName: row.fullName, rollNumber: row.rollNumber, examDay, cells, complete: shape.columns.filter((c) => c.required).every((c) => isFilled(c, shape.marks.get(cellKey(row.studentId, c.key)) ?? null)) };
  });
  const state = stateOf(shape);
  return {
    sheetId: s._id,
    examId: exam._id,
    examName: exam.name,
    examStatus: exam.status,
    kind: s.kind,
    title: shape.title,
    classOfferingId: s.classOfferingId,
    className: shape.className,
    sectionOfferingId: s.sectionOfferingId,
    sectionLabel: shape.section.label,
    subjectId: s.subjectId,
    subjectName: shape.subjectName,
    dueDate: exam.marksDueDate,
    status: s.status,
    state,
    assignedEmployeeId: s.assignedEmployeeId,
    assignedName,
    canEdit: locked === null,
    whyLocked: locked,
    canReview: caller.canReview && s.status === 'SUBMITTED' && !s.editedBy.includes(ctx.userId) && s.submittedBy !== ctx.userId,
    markDecimals: shape.markDecimals,
    columns,
    rows,
    leftOut: shape.leftOut,
    counts,
    rowsHash: shape.rowsHash,
    revision: s.revision,
    returnReason: s.returnReason,
    returnedAt: s.returnedAt?.toISOString() ?? null,
    returnedBy: s.returnedBy ? (users.get(s.returnedBy) ?? null) : null,
    submissionNumber: s.submissionNumber,
    submittedAt: s.submittedAt?.toISOString() ?? null,
    submittedBy: s.submittedBy ? (users.get(s.submittedBy) ?? null) : null,
    approvedAt: s.approvedAt?.toISOString() ?? null,
    approvedBy: s.approvedBy ? (users.get(s.approvedBy) ?? null) : null,
    listChangedSinceSubmit: s.submittedRowsHash !== null && s.submittedRowsHash !== shape.rowsHash,
    canSubmit: blockers.length === 0,
    submitBlockers: blockers,
  };
}

// ───────────────────────────────────────────────────────────── making the sheets

/**
 * One sheet per section × subject for students on the confirmed list, given to the section's subject teacher (Module 3) on the exam's
 * first day; plus the class teacher's Remarks and Co-scholastic sheets when the exam's report card layout shows them. A section with
 * nobody on its list gets no sheets, and a subject nobody in the section studies gets none. Existing sheets are never touched.
 */
export async function wantedSheets(ctx: ServiceContext, exam: ExamDoc, f: ExamFacts) {
  const layout = exam.layoutId ? await ExamLayout.findOne({ tenantId: ctx.tenantId, _id: exam.layoutId }).select('blocks').lean<{ blocks: Record<string, boolean> }>() : null;
  const out: Partial<ExamMarkSheetDoc>[] = [];
  const sections = await sectionsOf(ctx, exam.classOfferingIds);
  for (const section of sections) {
    const onList = f.candidates.filter((c) => c.sectionOfferingId === section.sectionOfferingId && !c.notTaking);
    if (onList.length === 0) continue;
    const entry = f.plan.classes.get(section.classOfferingId);
    const teachers = await employeeService.listFacultyForSection(ctx, section.sectionOfferingId, { onDate: exam.startDate });
    const base = { tenantId: ctx.tenantId, schoolId: exam.schoolId, examId: exam._id, locationId: exam.locationId, academicSessionId: exam.academicSessionId, classOfferingId: section.classOfferingId, sectionOfferingId: section.sectionOfferingId, createdBy: ctx.userId, updatedBy: ctx.userId };
    for (const subject of entry?.subjects ?? []) {
      if (!onList.some((c) => c.subjects.some((s) => s.subjectId === subject.subjectId && s.taking))) continue;
      const teacher = teachers.find((t) => t.assignmentType === 'SUBJECT_FACULTY' && t.subjectOfferingId === subject.subjectOfferingId);
      out.push({ ...base, kind: 'SUBJECT', subjectId: subject.subjectId, subjectOfferingId: subject.subjectOfferingId, assignedEmployeeId: teacher?.employeeId ?? null, assignedHow: teacher ? 'SUBJECT_TEACHER' : 'NONE' });
    }
    const classTeacher = teachers.find((t) => t.assignmentType === 'CLASS_TEACHER') ?? teachers.find((t) => t.assignmentType === 'CO_CLASS_TEACHER');
    const forClassTeacher = { ...base, subjectId: null, subjectOfferingId: null, assignedEmployeeId: classTeacher?.employeeId ?? null, assignedHow: classTeacher ? ('CLASS_TEACHER' as const) : ('NONE' as const) };
    if (layout?.blocks.remarks) out.push({ ...forClassTeacher, kind: 'REMARKS' });
    if (layout?.blocks.coScholastic && entry?.group?.coScholastic.areas.length && entry.group.coScholastic.levelScaleKey) out.push({ ...forClassTeacher, kind: 'CO_SCHOLASTIC' });
  }
  return out;
}
