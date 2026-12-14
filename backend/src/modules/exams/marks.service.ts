import type { ClientSession } from 'mongoose';
import { EXAM_MARKS_STATUSES } from '@shared';
import type {
  AssignExamSheetData,
  ExamCellConflictDTO,
  ExamCellHistoryDTO,
  ExamCellSaveResultDTO,
  ExamDTO,
  ExamImportResultDTO,
  ExamInboxDTO,
  ExamMarkSheetDTO,
  ExamPastePreviewDTO,
  ExamSheetSummaryDTO,
  ExamSubmitReceiptDTO,
  OpenMarksData,
  PasteExamCellsData,
  SaveExamCellsData,
  SubmitExamSheetData,
} from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { parseCsv, toCsv } from '../../platform/identity/csv';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { currentLocationIds } from '../staff/access';
import { employeeService } from '../staff/employee-contract';
import { clockOf, emitExamEvent, employeeNames, recordExamAudit, schoolTimeZone, shortDate, todayAtSchool, userNames } from './context';
import { getExam } from './exam.service';
import { cellDTO, cellText, parseCell, sameCell, storedOf, UNSAFE_START, type CellInput, type SheetColumn } from './marks.cells';
import { callerOf, cellKey, cellOpen, countsOf, examFacts, loadSheet, mayEnter, shapeOf, shapesFor, sheetDTO, summaryOf, wantedSheets, whyLocked, type Caller, type ExamFacts, type SheetShape } from './marks.context';
import { Exam, ExamDuty, ExamMark, ExamMarkHistory, ExamMarkSheet, ExamPresence, ExamSheetSnapshot, ExamSitting, type ExamDoc, type ExamDutyDoc, type ExamMarkDoc, type ExamMarkHistoryDoc, type ExamMarkSheetDoc, type StoredCell } from './models';
import { examPlan, loadExam } from './plan';
import { roomFacts } from './clash';

/**
 * Marks entry. The exam office opens marks entry once the lists are confirmed; each teacher then fills their own sheets. Autosave sends
 * each changed cell with the version it was based on: two people saving the same cell never overwrite each other silently. Paste and
 * import are checked row by row against the sheet's own row order or student ids, so a bad row never moves marks onto another student.
 * Autosave is not Submit: only a submitted and approved sheet counts in results (Part 5).
 */

// ───────────────────────────────────────────────────────────── opening marks entry

async function syncSheets(ctx: ServiceContext, exam: ExamDoc, db: ClientSession): Promise<number> {
  const f = await examFacts(ctx, exam);
  const wanted = await wantedSheets(ctx, exam, f);
  const have = await ExamMarkSheet.find({ tenantId: ctx.tenantId, examId: exam._id }).select('sectionOfferingId kind subjectId').session(db).lean<{ sectionOfferingId: string; kind: string; subjectId: string | null }[]>();
  const key = (s: { sectionOfferingId?: string; kind?: string; subjectId?: string | null }) => `${s.sectionOfferingId}|${s.kind}|${s.subjectId ?? ''}`;
  const existing = new Set(have.map(key));
  const rows = wanted.filter((w) => !existing.has(key(w)));
  if (rows.length) await ExamMarkSheet.create(rows, { session: db, ordered: true });
  return rows.length;
}

/** Freezes the plan and makes the marks sheets. Every student list must be confirmed and the published date sheet up to date. */
export async function openMarks(ctx: ServiceContext, examId: string, data: OpenMarksData): Promise<ExamDTO> {
  const exam = await loadExam(ctx, examId);
  if (exam.revision !== data.revision) throw new AppError('STALE_VERSION', undefined, { revision: exam.revision });
  const papers = await ExamSitting.countDocuments({ tenantId: ctx.tenantId, examId });
  if (exam.status !== 'PLANNED' && !(exam.status === 'DRAFT' && papers === 0)) {
    throw new AppError('EXAM_NOT_EDITABLE', exam.status === 'DRAFT' ? 'Publish the date sheet before marks entry opens.' : exam.status === 'OPEN' ? 'Marks entry is already open.' : 'Marks entry cannot be opened for this exam now.');
  }
  if (exam.changedSincePublish) throw new AppError('DATE_SHEET_NOT_PUBLISHED', 'The date sheet changed since it was published. Publish it again first, so parents see the right dates.');
  const plan = await examPlan(ctx, exam);
  const open = plan.sections.filter((s) => !exam.sectionLists.some((l) => l.sectionOfferingId === s.sectionOfferingId));
  if (open.length) throw new AppError('EXAM_LIST_NOT_CONFIRMED', `Confirm the student lists of ${open.map((s) => s.label).join(', ')} first. The lists freeze when marks entry opens.`);
  await withTransaction(async (db) => {
    const res = await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId, revision: exam.revision, status: exam.status }, { $set: { status: 'OPEN', marksOpenedAt: new Date(), marksOpenedBy: ctx.userId, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    const sheets = await syncSheets(ctx, { ...exam, status: 'OPEN' }, db);
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.marks_opened', locationId: exam.locationId, changes: [{ field: 'status', from: exam.status, to: 'OPEN' }], metadata: { sheets } });
    await emitExamEvent(db, ctx.tenantId, 'exam.marks.opened', { examId: exam._id, locationId: exam.locationId });
  });
  return getExam(ctx, examId);
}

/** After an accepted list change on an open exam: a section or subject that now has students gets its sheet. */
export async function addMissingSheets(ctx: ServiceContext, examId: string): Promise<void> {
  const exam = await loadExam(ctx, examId);
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) return;
  await withTransaction(async (db) => {
    const added = await syncSheets(ctx, exam, db);
    if (added) await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.mark_sheets_added', locationId: exam.locationId, metadata: { sheets: added } });
  });
}

// ───────────────────────────────────────────────────────────── reading a sheet

async function shapeFor(ctx: ServiceContext, exam: ExamDoc, sheet: ExamMarkSheetDoc): Promise<{ f: ExamFacts; shape: SheetShape }> {
  const f = await examFacts(ctx, exam);
  const [shape] = await shapesFor(ctx, f, [sheet]);
  return { f, shape: shape! };
}

export async function getSheet(ctx: ServiceContext, sheetId: string): Promise<ExamMarkSheetDTO> {
  const { sheet, exam, caller } = await loadSheet(ctx, sheetId);
  const { shape } = await shapeFor(ctx, exam, sheet);
  return sheetDTO(ctx, shape, exam, caller);
}

/**
 * One student's changes on a sheet, newest first, for the side panel. The private note and Exempt reasons follow the same rules as the
 * sheet itself; a student who is not on the sheet is 404.
 */
export async function cellHistory(ctx: ServiceContext, sheetId: string, studentId: string): Promise<ExamCellHistoryDTO[]> {
  const { sheet, exam, caller } = await loadSheet(ctx, sheetId);
  const { shape } = await shapeFor(ctx, exam, sheet);
  if (!shape.rows.some((r) => r.studentId === studentId)) throw AppError.notFound('This student is not on the sheet.');
  const showPrivate = caller.sensitive || mayEnter(caller, sheet);
  const showReason = showPrivate || caller.canReview;
  const columns = new Map(shape.columns.filter((c) => !c.private || showPrivate).map((c) => [c.key, c]));
  const rows = await ExamMarkHistory.find({ tenantId: ctx.tenantId, sheetId: sheet._id, studentId }).sort({ changedAt: -1, version: -1 }).limit(100).lean<ExamMarkHistoryDoc[]>();
  const names = await userNames(ctx, rows.map((r) => r.changedBy));
  return rows
    .filter((r) => columns.has(r.partKey))
    .map((r) => ({ partKey: r.partKey, partName: columns.get(r.partKey)!.name, status: r.status, text: cellText(storedOf(r)), reason: showReason ? (r.reason ?? null) : null, source: r.source, changedAt: r.changedAt.toISOString(), changedBy: names.get(r.changedBy) ?? 'Someone' }));
}

/** The sheet for someone about to change it: the teacher it is given to (or an admin), while marks entry is open and the sheet is not waiting or approved. */
async function editableSheet(ctx: ServiceContext, sheetId: string) {
  const { sheet, exam, caller } = await loadSheet(ctx, sheetId);
  if (!mayEnter(caller, sheet)) throw new AppError('FORBIDDEN', 'Only the teacher this sheet is given to can change its marks.', { required: ['exam:marks:enter'] });
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) throw new AppError('EXAM_MARKS_NOT_OPEN');
  const locked = whyLocked(caller, exam, sheet, null);
  if (locked) throw new AppError('EXAM_SHEET_LOCKED', locked);
  const { f, shape } = await shapeFor(ctx, exam, sheet);
  return { sheet, exam, caller, f, shape };
}

// ───────────────────────────────────────────────────────────── checking and writing cells

interface Planned {
  studentId: string;
  partKey: string;
  input: string;
  column: SheetColumn;
  next: StoredCell;
  /** The version the change was based on; null = whatever is saved now (CSV import). */
  basedOn: number | null;
}

/** Checks one typed cell against the sheet: a row of this sheet, a column of it, a value the column accepts, and not locked. */
function check(shape: SheetShape, studentId: string, partKey: string, input: CellInput): { ok: true; column: SheetColumn; next: StoredCell } | { ok: false; message: string } {
  const column = shape.columns.find((c) => c.key === partKey);
  if (!column) return { ok: false, message: 'This column is not on the sheet.' };
  if (!shape.rows.some((r) => r.studentId === studentId)) return { ok: false, message: 'This student is not on the sheet.' };
  if (!cellOpen(shape.sheet, studentId, partKey)) return { ok: false, message: 'Only the marks sent back can be changed.' };
  const parsed = parseCell(column, input, shape.markDecimals);
  return parsed.ok ? { ok: true, column, next: parsed.cell } : parsed;
}

class Conflicts extends Error {
  constructor(readonly refs: { studentId: string; partKey: string; yours: string }[]) {
    super('conflicts');
  }
}

/**
 * Writes cells in one transaction with the sheet's revision. A cell whose saved version is not the one the change was based on is a
 * conflict: nothing is written and the caller gets every conflicting cell with its current value. An unchanged cell is left alone.
 */
async function writeCells(ctx: ServiceContext, sheet: ExamMarkSheetDoc, planned: Planned[], source: 'TYPED' | 'PASTE' | 'IMPORT'): Promise<{ revision: number; docs: ExamMarkDoc[]; at: Date }> {
  const at = new Date();
  try {
    return await withTransaction(async (db) => {
      const fresh = await ExamMarkSheet.findOne({ _id: sheet._id, tenantId: ctx.tenantId }).session(db).lean<ExamMarkSheetDoc>();
      if (!fresh || (fresh.status !== 'OPEN' && fresh.status !== 'RETURNED')) throw new AppError('EXAM_SHEET_LOCKED', fresh?.status === 'APPROVED' ? 'Approved. A change now needs a correction.' : 'Submitted. It is waiting for review.');
      const studentIds = [...new Set(planned.map((p) => p.studentId))];
      const current = new Map((await ExamMark.find({ tenantId: ctx.tenantId, sheetId: sheet._id, studentId: { $in: studentIds } }).session(db).lean<ExamMarkDoc[]>()).map((m) => [cellKey(m.studentId, m.partKey), m]));
      const conflicts: { studentId: string; partKey: string; yours: string }[] = [];
      const todo: (Planned & { cur: ExamMarkDoc | null })[] = [];
      for (const p of planned) {
        if (!cellOpen(fresh, p.studentId, p.partKey)) throw new AppError('EXAM_SHEET_LOCKED', 'Only the marks sent back can be changed.');
        const cur = current.get(cellKey(p.studentId, p.partKey)) ?? null;
        if (sameCell(cur ? storedOf(cur) : null, p.next)) continue;
        if (p.basedOn !== null && p.basedOn !== (cur?.version ?? 0)) conflicts.push({ studentId: p.studentId, partKey: p.partKey, yours: p.input });
        else todo.push({ ...p, cur });
      }
      if (conflicts.length) throw new Conflicts(conflicts);
      const docs: ExamMarkDoc[] = [];
      for (const p of todo) {
        if (p.cur) {
          const doc = await ExamMark.findOneAndUpdate({ _id: p.cur._id, tenantId: ctx.tenantId, version: p.cur.version }, { $set: { ...p.next, source, updatedBy: ctx.userId }, $inc: { version: 1 } }, { session: db, new: true }).lean<ExamMarkDoc>();
          if (!doc) throw new Conflicts([{ studentId: p.studentId, partKey: p.partKey, yours: p.input }]);
          docs.push(doc);
        } else {
          const [doc] = await ExamMark.create([{ tenantId: ctx.tenantId, schoolId: sheet.schoolId, examId: sheet.examId, sheetId: sheet._id, studentId: p.studentId, partKey: p.partKey, ...p.next, version: 1, source, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
          docs.push(doc!.toObject() as ExamMarkDoc);
        }
      }
      if (docs.length === 0) return { revision: fresh.revision, docs, at };
      await ExamMarkHistory.insertMany(
        docs.map((d) => ({ tenantId: ctx.tenantId, schoolId: sheet.schoolId, examId: sheet.examId, sheetId: sheet._id, markId: d._id, studentId: d.studentId, partKey: d.partKey, ...storedOf(d), version: d.version, source, changedBy: ctx.userId, changedAt: at })),
        { session: db },
      );
      const updated = await ExamMarkSheet.findOneAndUpdate({ _id: sheet._id, tenantId: ctx.tenantId, status: { $in: ['OPEN', 'RETURNED'] } }, { $inc: { revision: 1 }, $addToSet: { editedBy: ctx.userId }, $set: { updatedBy: ctx.userId } }, { session: db, new: true }).lean<ExamMarkSheetDoc>();
      if (!updated) throw new AppError('EXAM_SHEET_LOCKED');
      return { revision: updated.revision, docs, at };
    });
  } catch (err) {
    if (err instanceof Conflicts) throw await conflictError(ctx, sheet, err.refs);
    if ((err as { code?: number }).code === 11000) throw await conflictError(ctx, sheet, planned.map((p) => ({ studentId: p.studentId, partKey: p.partKey, yours: p.input })));
    throw err;
  }
}

async function conflictError(ctx: ServiceContext, sheet: ExamMarkSheetDoc, refs: { studentId: string; partKey: string; yours: string }[]) {
  const marks = await ExamMark.find({ tenantId: ctx.tenantId, sheetId: sheet._id, studentId: { $in: refs.map((r) => r.studentId) } }).lean<ExamMarkDoc[]>();
  const byKey = new Map(marks.map((m) => [cellKey(m.studentId, m.partKey), m]));
  const names = await userNames(ctx, marks.map((m) => m.updatedBy ?? ''));
  const conflicts: ExamCellConflictDTO[] = refs.map((r) => {
    const m = byKey.get(cellKey(r.studentId, r.partKey)) ?? null;
    return { studentId: r.studentId, partKey: r.partKey, yours: r.yours, theirs: cellDTO(r.partKey, m ? storedOf(m) : null, { version: m?.version ?? 0, suggestion: null, returned: false, locked: false, updatedAt: m?.updatedAt ?? null, updatedBy: m?.updatedBy ? (names.get(m.updatedBy) ?? null) : null, showReason: true }) };
  });
  const first = conflicts[0]!;
  const who = first.theirs.updatedBy ?? 'Someone else';
  return new AppError('EXAM_CELL_CONFLICT', `${who} changed this mark just now to “${first.theirs.text || 'blank'}”. Check it, then save yours again if it is right.`, { conflicts });
}

/** Autosave. Every cell is checked first; one bad cell refuses the whole save with the reason beside each cell. */
export async function saveCells(ctx: ServiceContext, sheetId: string, data: SaveExamCellsData): Promise<ExamCellSaveResultDTO> {
  const { sheet, shape, f } = await editableSheet(ctx, sheetId);
  const errors: { studentId: string; partKey: string; input: string; message: string }[] = [];
  const planned: Planned[] = [];
  for (const c of data.cells) {
    if (!cellOpen(shape.sheet, c.studentId, c.partKey)) throw new AppError('EXAM_SHEET_LOCKED', 'Only the marks sent back can be changed.');
    const res = check(shape, c.studentId, c.partKey, { value: c.value, reason: c.reason, rubric: c.rubric });
    if (!res.ok) errors.push({ studentId: c.studentId, partKey: c.partKey, input: c.value, message: res.message });
    else planned.push({ studentId: c.studentId, partKey: c.partKey, input: c.value, column: res.column, next: res.next, basedOn: c.version });
  }
  if (errors.length) throw new AppError('EXAM_CELL_INVALID', errors.length === 1 ? errors[0]!.message : undefined, { cells: errors });
  const { revision, at } = await writeCells(ctx, sheet, planned, 'TYPED');
  return saveResult(ctx, f, { ...sheet, revision }, planned, revision, at);
}

async function saveResult(ctx: ServiceContext, f: ExamFacts, sheet: ExamMarkSheetDoc, refs: { studentId: string; partKey: string }[], revision: number, at: Date): Promise<ExamCellSaveResultDTO> {
  const marks = await ExamMark.find({ tenantId: ctx.tenantId, sheetId: sheet._id }).lean<ExamMarkDoc[]>();
  const shape = shapeOf(f, sheet, marks);
  const names = await userNames(ctx, marks.map((m) => m.updatedBy ?? ''));
  return {
    revision,
    savedAt: at.toISOString(),
    cells: refs.map((r) => {
      const m = shape.marks.get(cellKey(r.studentId, r.partKey)) ?? null;
      const column = shape.columns.find((c) => c.key === r.partKey)!;
      const day = column.sittingId ? (f.presence.get(column.sittingId)?.get(r.studentId) ?? 'PENDING') : null;
      const stored = m ? storedOf(m) : null;
      return {
        studentId: r.studentId,
        cell: cellDTO(r.partKey, stored, { version: m?.version ?? 0, suggestion: day === 'ABSENT' && (!stored || stored.status === 'BLANK') ? 'AB' : null, returned: false, locked: !cellOpen(sheet, r.studentId, r.partKey), updatedAt: m?.updatedAt ?? null, updatedBy: m?.updatedBy ? (names.get(m.updatedBy) ?? null) : null, showReason: true }),
      };
    }),
    counts: countsOf(shape),
  };
}

// ───────────────────────────────────────────────────────────── paste

/**
 * Pasted rows go onto the sheet's rows in order, from the chosen row. Each pasted line belongs to exactly one student, whatever happens
 * on other lines: a line with an error saves nothing and never shifts marks onto the next student. Empty cells change nothing.
 */
export async function pastePreview(ctx: ServiceContext, sheetId: string, data: PasteExamCellsData): Promise<ExamPastePreviewDTO> {
  const { shape } = await editableSheet(ctx, sheetId);
  if (data.rowsHash !== shape.rowsHash) throw new AppError('EXAM_LIST_CHANGED', 'The student list of this sheet changed. We loaded the latest list: copy again.', { rowsHash: shape.rowsHash });
  const unknown = data.partKeys.filter((k) => !shape.columns.some((c) => c.key === k));
  if (unknown.length) throw AppError.validation({ partKeys: 'Choose columns of this sheet.' });
  const lines = data.text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1]!.trim() === '') lines.pop();
  const out: ExamPastePreviewDTO = { rows: [], toSave: [], counts: { lines: lines.length, rowsOk: 0, rowsWithErrors: 0, cellsToSave: 0, extraLines: 0 } };
  lines.forEach((line, i) => {
    const row = shape.rows[data.startRow + i];
    const values = line.split('\t');
    if (!row) {
      out.counts.extraLines += 1;
      out.rows.push({ line: i + 1, studentId: null, fullName: null, rollNumber: null, cells: [], error: 'There is no student for this line. Nothing from it is saved.' });
      return;
    }
    const extra = values.slice(data.partKeys.length).filter((v) => v.trim() !== '');
    const cells: ExamPastePreviewDTO['rows'][number]['cells'] = [];
    const save: ExamPastePreviewDTO['toSave'] = [];
    let error: string | null = extra.length ? `This line has ${values.length} values but you chose ${data.partKeys.length} column${data.partKeys.length === 1 ? '' : 's'}. Nothing from it is saved.` : null;
    data.partKeys.forEach((partKey, k) => {
      const input = (values[k] ?? '').trim();
      const cur = shape.marks.get(cellKey(row.studentId, partKey)) ?? null;
      if (input === '') {
        cells.push({ partKey, input, ok: true, text: cellText(cur ? storedOf(cur) : null), change: false, error: null });
        return;
      }
      const res = check(shape, row.studentId, partKey, { value: input });
      if (!res.ok) {
        cells.push({ partKey, input, ok: false, text: '', change: false, error: res.message });
        error ??= res.message;
        return;
      }
      const change = !sameCell(cur ? storedOf(cur) : null, res.next);
      cells.push({ partKey, input, ok: true, text: cellText(res.next), change, error: null });
      if (change) save.push({ studentId: row.studentId, partKey, version: cur?.version ?? 0, value: input });
    });
    out.rows.push({ line: i + 1, studentId: row.studentId, fullName: row.fullName, rollNumber: row.rollNumber, cells, error });
    if (error) out.counts.rowsWithErrors += 1;
    else {
      out.counts.rowsOk += 1;
      out.toSave.push(...save);
    }
  });
  out.counts.cellsToSave = out.toSave.length;
  return out;
}

// ───────────────────────────────────────────────────────────── CSV template and import

const header = (c: SheetColumn) => `${c.key}: ${c.name}${c.kind === 'MARKS' && c.maxMarks !== null ? ` (out of ${c.maxMarks})` : ''}`;
const FIXED = ['sheet_id', 'list_check', 'student_id', 'roll_number', 'student_name'];

/** The sheet as a CSV with ids (and names for reading only), filled with what is saved now. */
export async function templateCsv(ctx: ServiceContext, sheetId: string): Promise<{ fileName: string; body: string }> {
  const { sheet, exam, caller } = await loadSheet(ctx, sheetId);
  if (!mayEnter(caller, sheet)) throw new AppError('FORBIDDEN', 'Only the teacher this sheet is given to can download its template.', { required: ['exam:marks:enter'] });
  const { shape } = await shapeFor(ctx, exam, sheet);
  const saved = (studentId: string, partKey: string) => {
    const m = shape.marks.get(cellKey(studentId, partKey));
    return cellText(m ? storedOf(m) : null);
  };
  const rows = shape.rows.map((r) => [sheet._id, shape.rowsHash, r.studentId, r.rollNumber ?? '', r.fullName, ...shape.columns.map((c) => saved(r.studentId, c.key))]);
  const slug = shape.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return { fileName: `marks-${slug}.csv`, body: toCsv([...FIXED, ...shape.columns.map(header)], rows) };
}

/**
 * Import from the template: rows are matched by student id, never by position. The whole file is refused for another sheet, a list
 * that changed since the template was made, or a student listed twice. Each other row is checked on its own: good rows are saved together,
 * bad rows are listed and saved nothing. Empty cells leave the sheet as it is; a cell starting with = + - or @ is refused.
 */
export async function importCsv(ctx: ServiceContext, sheetId: string, file: Express.Multer.File | undefined, dryRun: boolean): Promise<ExamImportResultDTO> {
  if (!file) throw AppError.validation({ file: 'Choose the CSV file to import.' });
  const { sheet, shape } = await editableSheet(ctx, sheetId);
  const table = parseCsv(file.buffer.toString('utf8'));
  const refuse = (message: string, problems: { line: number; message: string }[] = []) => new AppError('EXAM_IMPORT_REFUSED', message, { problems });
  if (table.length < 2) throw refuse('The file has no student rows. Download the template, fill it in and import it.');
  const head = table[0]!.map((h) => h.split(':')[0]!.trim().toLowerCase());
  const at = (name: string) => head.indexOf(name);
  if (at('sheet_id') < 0 || at('student_id') < 0 || at('list_check') < 0) throw refuse('This is not a marks template: the sheet_id, list_check and student_id columns are missing. Download the template of this sheet.');
  const body = table.slice(1).map((cells, i) => ({ line: i + 2, cells }));
  const wrongSheet = body.filter((r) => (r.cells[at('sheet_id')] ?? '') !== sheet._id);
  if (wrongSheet.length) throw refuse('This file is for another marks sheet. Download the template of this sheet.', wrongSheet.map((r) => ({ line: r.line, message: 'Another sheet.' })));
  if (body.some((r) => (r.cells[at('list_check')] ?? '') !== shape.rowsHash)) throw new AppError('EXAM_LIST_CHANGED', 'The student list changed after this template was downloaded. Download it again and copy your marks into it.', { rowsHash: shape.rowsHash });
  const seen = new Map<string, number>();
  const twice: { line: number; message: string }[] = [];
  for (const r of body) {
    const id = r.cells[at('student_id')] ?? '';
    if (seen.has(id)) twice.push({ line: r.line, message: `This student is also on line ${seen.get(id)}.` });
    else seen.set(id, r.line);
  }
  if (twice.length) throw refuse('A student is listed more than once, so we cannot tell which marks are right. Keep one line per student.', twice);

  const columns = shape.columns.map((c) => ({ column: c, index: head.indexOf(c.key.toLowerCase()) })).filter((x) => x.index >= 0);
  const errors: ExamImportResultDTO['errors'] = [];
  const planned: Planned[] = [];
  let rowsOk = 0;
  for (const r of body) {
    const studentId = r.cells[at('student_id')] ?? '';
    const row = shape.rows.find((x) => x.studentId === studentId);
    if (!row) {
      errors.push({ line: r.line, fullName: r.cells[at('student_name')] || null, message: 'This student is not on the sheet.' });
      continue;
    }
    const mine: Planned[] = [];
    let problem: string | null = null;
    for (const { column, index } of columns) {
      const input = (r.cells[index] ?? '').trim();
      if (input === '') continue;
      if (UNSAFE_START.test(input)) {
        problem = `${column.name}: “${input}” looks like a formula. Type the plain value.`;
        break;
      }
      const res = check(shape, row.studentId, column.key, { value: input });
      if (!res.ok) {
        problem = `${column.name}: ${res.message}`;
        break;
      }
      const cur = shape.marks.get(cellKey(row.studentId, column.key)) ?? null;
      if (!sameCell(cur ? storedOf(cur) : null, res.next)) mine.push({ studentId: row.studentId, partKey: column.key, input, column, next: res.next, basedOn: null });
    }
    if (problem) errors.push({ line: r.line, fullName: row.fullName, message: problem });
    else {
      rowsOk += 1;
      planned.push(...mine);
    }
  }
  let revision = sheet.revision;
  if (!dryRun && planned.length) {
    revision = (await writeCells(ctx, sheet, planned, 'IMPORT')).revision;
    await withTransaction(async (db) => {
      await recordExamAudit(ctx, db, { entityType: 'exam_mark_sheet', entityId: sheet._id, action: 'exam_mark_sheet.imported', locationId: sheet.locationId, metadata: { rows: body.length, rowsOk, cells: planned.length, rowsWithErrors: errors.length } });
    });
  }
  return { dryRun, rows: body.length, rowsOk, cellsSaved: planned.length, errors, revision };
}

// ───────────────────────────────────────────────────────────── submit

const timeIn = (at: Date, timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);

async function receipt(ctx: ServiceContext, sheet: ExamMarkSheetDoc, replayed: boolean, caller: Caller): Promise<ExamSubmitReceiptDTO> {
  const [names, tz, next] = await Promise.all([userNames(ctx, [sheet.submittedBy ?? '']), schoolTimeZone(ctx), nextSheet(ctx, caller, sheet._id)]);
  const at = sheet.submittedAt ?? new Date();
  return {
    sheetId: sheet._id,
    submissionNumber: sheet.submissionNumber,
    submittedAt: at.toISOString(),
    submittedBy: names.get(sheet.submittedBy ?? '') ?? 'Someone',
    students: sheet.submittedStudents,
    text: `Submitted ${timeIn(at, tz)} · ${sheet.submittedStudents} student${sheet.submittedStudents === 1 ? '' : 's'}`,
    replayed,
    next,
  };
}

/**
 * Submit with an `Idempotency-Key`: every row has a value or a status in each required column, every Exempt has a reason, the list is the
 * one the teacher saw and nothing they saved is missing from what they saw (`revision`). Saves a frozen copy. A retry with the same key
 * gets the same receipt; another submit of a waiting sheet is refused with the first receipt.
 */
export async function submitSheet(ctx: ServiceContext, sheetId: string, data: SubmitExamSheetData, idempotencyKey: string | undefined): Promise<ExamSubmitReceiptDTO> {
  if (!idempotencyKey?.trim()) throw new AppError('IDEMPOTENCY_KEY_REQUIRED');
  const key = idempotencyKey.trim().slice(0, 120);
  const { sheet, exam, caller } = await loadSheet(ctx, sheetId);
  if (!mayEnter(caller, sheet)) throw new AppError('FORBIDDEN', 'Only the teacher this sheet is given to can submit it.', { required: ['exam:marks:enter'] });
  if (sheet.status === 'SUBMITTED' || sheet.status === 'APPROVED') {
    if (sheet.submitKey === key) return receipt(ctx, sheet, true, caller);
    throw new AppError('EXAM_SHEET_SUBMITTED', sheet.status === 'APPROVED' ? 'This marks sheet is already approved.' : undefined, { receipt: await receipt(ctx, sheet, true, caller) });
  }
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) throw new AppError('EXAM_MARKS_NOT_OPEN');
  const { shape } = await shapeFor(ctx, exam, sheet);
  if (data.rowsHash !== shape.rowsHash) throw new AppError('EXAM_LIST_CHANGED', 'The student list of this sheet changed. We loaded the latest list: check the new rows, then submit.', { rowsHash: shape.rowsHash });
  if (data.revision !== sheet.revision) throw new AppError('STALE_VERSION', 'There are saved changes you have not seen yet. We loaded the latest marks: check them, then submit.', { revision: sheet.revision });
  const blockers = shapeProblems(shape);
  if (blockers.length) throw new AppError('EXAM_SHEET_INCOMPLETE', blockers.length === 1 ? blockers[0]!.message : `${blockers.length} cells still need attention. ${blockers[0]!.message}`, { problems: blockers });

  const now = new Date();
  const cells = [...shape.marks.values()].filter((m) => shape.rows.some((r) => r.studentId === m.studentId)).map((m) => ({ studentId: m.studentId, partKey: m.partKey, version: m.version, ...storedOf(m) }));
  await withTransaction(async (db) => {
    const res = await ExamMarkSheet.updateOne(
      { _id: sheet._id, tenantId: ctx.tenantId, status: { $in: ['OPEN', 'RETURNED'] }, revision: sheet.revision },
      { $set: { status: 'SUBMITTED', submitKey: key, submittedAt: now, submittedBy: ctx.userId, submittedRowsHash: shape.rowsHash, submittedStudents: shape.rows.length, returnedCells: null, updatedBy: ctx.userId }, $inc: { submissionNumber: 1, revision: 1 } },
      { session: db },
    );
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION', 'There are saved changes you have not seen yet. We loaded the latest marks: check them, then submit.');
    await ExamSheetSnapshot.create([{ tenantId: ctx.tenantId, schoolId: sheet.schoolId, examId: sheet.examId, sheetId: sheet._id, submissionNumber: sheet.submissionNumber + 1, rowsHash: shape.rowsHash, studentIds: shape.rows.map((r) => r.studentId), cells, submittedAt: now, submittedBy: ctx.userId }], { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_mark_sheet', entityId: sheet._id, action: 'exam_mark_sheet.submitted', locationId: sheet.locationId, changes: [{ field: 'status', from: sheet.status, to: 'SUBMITTED' }], metadata: { examId: sheet.examId, submissionNumber: sheet.submissionNumber + 1, students: shape.rows.length, onBehalf: caller.employeeId !== sheet.assignedEmployeeId } });
    await emitExamEvent(db, ctx.tenantId, 'exam.marksheet.submitted', { examId: sheet.examId, sheetId: sheet._id, sectionOfferingId: sheet.sectionOfferingId });
  });
  const fresh = await ExamMarkSheet.findOne({ _id: sheet._id, tenantId: ctx.tenantId }).lean<ExamMarkSheetDoc>();
  return receipt(ctx, fresh!, false, caller);
}

/** Every cell that stops Submit, in words. */
function shapeProblems(shape: SheetShape): { studentId: string | null; partKey: string | null; message: string }[] {
  if (shape.rows.length === 0) return [{ studentId: null, partKey: null, message: 'There are no students on this sheet.' }];
  const out: { studentId: string; partKey: string; message: string }[] = [];
  for (const row of shape.rows) {
    for (const column of shape.columns) {
      const m = shape.marks.get(cellKey(row.studentId, column.key)) ?? null;
      if (column.required && (!m || m.status === 'BLANK')) out.push({ studentId: row.studentId, partKey: column.key, message: `${row.fullName}: ${column.name} is not entered. A blank is never counted as zero: type the marks, or AB, EX or LT.` });
      else if (column.required && column.kind === 'RUBRIC' && m?.status === 'LEVEL' && !column.criteria.every((p) => m.rubric?.[p])) out.push({ studentId: row.studentId, partKey: column.key, message: `${row.fullName}: ${column.name} needs a level for every point.` });
      else if (m?.status === 'EX' && !m.reason) out.push({ studentId: row.studentId, partKey: column.key, message: `${row.fullName}: ${column.name} is Exempt. Say why.` });
    }
  }
  return out;
}

// ───────────────────────────────────────────────────────────── lists of sheets

async function summaries(ctx: ServiceContext, sheets: ExamMarkSheetDoc[]): Promise<{ summary: ExamSheetSummaryDTO; shape: SheetShape; exam: ExamDoc }[]> {
  if (sheets.length === 0) return [];
  const today = await todayAtSchool(ctx);
  const exams = await Exam.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(sheets.map((s) => s.examId))] } }).lean<ExamDoc[]>();
  const names = await employeeNames(ctx, sheets.map((s) => s.assignedEmployeeId ?? ''));
  const out: { summary: ExamSheetSummaryDTO; shape: SheetShape; exam: ExamDoc }[] = [];
  for (const exam of exams) {
    const f = await examFacts(ctx, exam);
    for (const shape of await shapesFor(ctx, f, sheets.filter((s) => s.examId === exam._id))) out.push({ shape, exam, summary: summaryOf(shape, exam, shape.sheet.assignedEmployeeId ? (names.get(shape.sheet.assignedEmployeeId) ?? null) : null, today) });
  }
  return out;
}

const ACTION_ORDER: Record<ExamSheetSummaryDTO['nextAction'], number> = { FIX_RETURNED: 0, CONTINUE: 1, ENTER: 1, NO_TEACHER: 2, WAITING: 3, DONE: 4 };
const inboxOrder = (a: ExamSheetSummaryDTO, b: ExamSheetSummaryDTO) => ACTION_ORDER[a.nextAction] - ACTION_ORDER[b.nextAction] || a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title, 'en', { numeric: true });

async function nextSheet(ctx: ServiceContext, caller: Caller, notId: string): Promise<{ sheetId: string; title: string } | null> {
  if (!caller.employeeId) return null;
  const mine = await ExamMarkSheet.find({ tenantId: ctx.tenantId, assignedEmployeeId: caller.employeeId, status: { $in: ['OPEN', 'RETURNED'] }, _id: { $ne: notId } }).lean<ExamMarkSheetDoc[]>();
  const open = await Exam.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(mine.map((s) => s.examId))] }, status: 'OPEN' }).select('_id').lean<{ _id: string }[]>();
  const live = mine.filter((s) => open.some((e) => e._id === s.examId));
  const first = (await summaries(ctx, live)).map((x) => x.summary).sort(inboxOrder)[0];
  return first ? { sheetId: first.sheetId, title: first.title } : null;
}

/**
 * My Marks: the caller's sheets in exams that are open or have results, returned ones first, then by due date; and their exam duties from
 * a week ago (a register still pending) to two weeks ahead.
 */
export async function inbox(ctx: ServiceContext): Promise<ExamInboxDTO> {
  const caller = await callerOf(ctx);
  if (!caller.employeeId) return { sheets: [], duties: [], counts: { toDo: 0, returned: 0, waiting: 0, done: 0 } };
  const today = await todayAtSchool(ctx);
  const liveExams = await Exam.find({ tenantId: ctx.tenantId, status: { $in: ['OPEN', 'RESULTS', 'RELEASED'] } }).select('_id').lean<{ _id: string }[]>();
  const sheets = await ExamMarkSheet.find({ tenantId: ctx.tenantId, assignedEmployeeId: caller.employeeId, examId: { $in: liveExams.map((e) => e._id) } }).lean<ExamMarkSheetDoc[]>();
  const items = (await summaries(ctx, sheets)).map((x) => x.summary).sort(inboxOrder);
  const duties = await dutiesOf(ctx, caller.employeeId, today);
  return {
    sheets: items,
    duties,
    counts: {
      toDo: items.filter((s) => s.nextAction === 'ENTER' || s.nextAction === 'CONTINUE').length,
      returned: items.filter((s) => s.nextAction === 'FIX_RETURNED').length,
      waiting: items.filter((s) => s.nextAction === 'WAITING').length,
      done: items.filter((s) => s.nextAction === 'DONE').length,
    },
  };
}

async function dutiesOf(ctx: ServiceContext, employeeId: string, today: string): Promise<ExamInboxDTO['duties']> {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.parse(`${today}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
  const duties = await ExamDuty.find({ tenantId: ctx.tenantId, employeeId, date: { $gte: from, $lte: to } }).sort({ date: 1, startMin: 1 }).lean<ExamDutyDoc[]>();
  if (duties.length === 0) return [];
  const exams = new Map((await Exam.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(duties.map((d) => d.examId))] }, status: { $nin: ['CANCELLED', 'DRAFT'] } }).lean<ExamDoc[]>()).map((e) => [e._id, e]));
  const [rooms, sittings, registers] = await Promise.all([
    roomFacts(ctx, duties.map((d) => d.physicalSpaceId)),
    ExamSitting.find({ tenantId: ctx.tenantId, examId: { $in: [...exams.keys()] } }).lean<{ _id: string; examId: string; classOfferingId: string; subjectId: string; partKey: string; date: string | null; startMin: number | null; roomIds: string[] }[]>(),
    ExamPresence.find({ tenantId: ctx.tenantId, examId: { $in: [...exams.keys()] }, status: 'SUBMITTED' }).select('sittingId roomKey').lean<{ sittingId: string; roomKey: string }[]>(),
  ]);
  const out: ExamInboxDTO['duties'] = [];
  for (const d of duties) {
    const exam = exams.get(d.examId);
    if (!exam) continue;
    const plan = await examPlan(ctx, exam);
    const here = sittings.filter((s) => s.examId === d.examId && s.date === d.date && s.startMin === d.startMin && s.roomIds.includes(d.physicalSpaceId));
    const papers = here.map((s) => ({ sittingId: s._id, label: `${plan.classNames.get(s.classOfferingId) ?? 'Class'} · ${plan.subjectNames.get(s.subjectId) ?? 'Subject'}`, state: registers.some((r) => r.sittingId === s._id && r.roomKey === d.physicalSpaceId) ? ('SUBMITTED' as const) : ('PENDING' as const) }));
    if (d.date < today && papers.every((p) => p.state === 'SUBMITTED')) continue;
    out.push({ examId: exam._id, examName: exam.name, date: d.date, startTime: clockOf(d.startMin), endTime: clockOf(d.endMin), roomId: d.physicalSpaceId, roomName: rooms.get(d.physicalSpaceId)?.name ?? 'Room', today: d.date === today, papers });
  }
  return out;
}

/** Every sheet of an exam with its progress, for the exam office and reviewers. */
export async function examSheets(ctx: ServiceContext, examId: string): Promise<ExamSheetSummaryDTO[]> {
  const exam = await loadExam(ctx, examId);
  const sheets = await ExamMarkSheet.find({ tenantId: ctx.tenantId, examId: exam._id }).lean<ExamMarkSheetDoc[]>();
  return (await summaries(ctx, sheets)).map((x) => x.summary).sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }));
}

export { summaries as sheetSummaries };

// ───────────────────────────────────────────────────────────── hand a sheet to someone else

/** The exam office gives a sheet to another teacher at the campus, with a reason. The old teacher loses access at once. */
export async function assignSheet(ctx: ServiceContext, sheetId: string, data: AssignExamSheetData): Promise<ExamSheetSummaryDTO> {
  const sheet = await ExamMarkSheet.findOne({ _id: sheetId, tenantId: ctx.tenantId }).lean<ExamMarkSheetDoc>();
  if (!sheet) throw AppError.notFound('Marks sheet not found.');
  const exam = await loadExam(ctx, sheet.examId).catch(() => {
    throw AppError.notFound('Marks sheet not found.');
  });
  if (sheet.status === 'APPROVED') throw new AppError('EXAM_SHEET_LOCKED', 'Approved. A change now needs a correction.');
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) throw new AppError('EXAM_MARKS_NOT_OPEN');
  const summaryNow = async () => (await summaries(ctx, [(await ExamMarkSheet.findOne({ _id: sheetId, tenantId: ctx.tenantId }).lean<ExamMarkSheetDoc>())!]))[0]!.summary;
  if (sheet.assignedEmployeeId === data.employeeId) return summaryNow();
  const summary = await employeeService.assertEmployeeUsable(ctx, data.employeeId, { purpose: 'NEW_ASSIGNMENT' });
  const today = await todayAtSchool(ctx);
  if (!(await currentLocationIds(ctx.tenantId, data.employeeId, today)).includes(exam.locationId)) throw AppError.validation({ employeeId: `${summary.displayName} does not work at this campus on ${shortDate(today)}.` });
  await withTransaction(async (db) => {
    await ExamMarkSheet.updateOne(
      { _id: sheet._id, tenantId: ctx.tenantId },
      { $set: { assignedEmployeeId: data.employeeId, assignedHow: 'HANDED_OVER', updatedBy: ctx.userId }, $push: { handovers: { fromEmployeeId: sheet.assignedEmployeeId, toEmployeeId: data.employeeId, reason: data.reason, at: new Date(), by: ctx.userId } }, $inc: { revision: 1 } },
      { session: db },
    );
    await recordExamAudit(ctx, db, { entityType: 'exam_mark_sheet', entityId: sheet._id, action: 'exam_mark_sheet.reassigned', locationId: sheet.locationId, changes: [{ field: 'assignedEmployeeId', from: sheet.assignedEmployeeId, to: data.employeeId }], metadata: { examId: sheet.examId, reason: data.reason } });
    await emitExamEvent(db, ctx.tenantId, 'exam.marksheet.reassigned', { examId: sheet.examId, sheetId: sheet._id, employeeId: data.employeeId });
  });
  return summaryNow();
}
