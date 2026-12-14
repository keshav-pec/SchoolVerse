import { EXAM_MARKS_STATUSES, type ApproveExamSheetData, type ApproveSelectedSheetsData, type ExamApproveSelectedDTO, type ExamMarkSheetDTO, type ExamReviewFlagDTO, type ExamReviewItemDTO, type ExamReviewQuery, type ReturnExamSheetData } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { add, cmp, div, frac, hundredths, roundText, ZERO, type Frac } from './calc';
import { campusAndSession, emitExamEvent, recordExamAudit, userNames } from './context';
import { cellKey, examDayOf, examFacts, loadSheet, shapesFor, type SheetShape } from './marks.context';
import { getSheet, sheetSummaries } from './marks.service';
import { Exam, ExamMarkSheet, type ExamDoc, type ExamMarkSheetDoc } from './models';

/**
 * Marks Review: sheets that teachers submitted, with what stands out written in words (zeros, absents, exempts, very high or low averages
 * are information only). A reviewer sends back the whole sheet or chosen cells with a reason, or approves it. Nobody approves a sheet
 * they entered marks on. An approved sheet is frozen; a change after that is a correction (Part 5).
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The average percentage over the parts counted in the total, for students with marks in every one of them. */
function averageOf(shape: SheetShape): Frac | null {
  const marks = shape.columns.filter((c) => c.kind === 'MARKS' && c.countsInTotal && c.maxMarks);
  if (shape.sheet.kind !== 'SUBJECT' || marks.length === 0) return null;
  const max = marks.reduce((s, c) => s + hundredths(c.maxMarks!), 0);
  let sum = ZERO;
  let n = 0;
  for (const row of shape.rows) {
    const cells = marks.map((c) => shape.marks.get(cellKey(row.studentId, c.key)));
    if (cells.some((m) => m?.status !== 'MARKS')) continue;
    sum = add(sum, frac(cells.reduce((s, m) => s + (m!.value ?? 0), 0) * 100, max));
    n += 1;
  }
  return n === 0 ? null : div(sum, frac(n));
}

function flagsOf(shape: SheetShape, average: Frac | null): ExamReviewFlagDTO[] {
  const all = shape.rows.flatMap((r) => shape.columns.map((c) => ({ r, c, m: shape.marks.get(cellKey(r.studentId, c.key)) ?? null })));
  const count = (status: string) => all.filter((x) => x.m?.status === status).length;
  const flags: ExamReviewFlagDTO[] = [];
  const zeros = all.filter((x) => x.m?.status === 'MARKS' && x.m.value === 0).length;
  if (zeros) flags.push({ code: 'ZEROS', severity: 'INFO', message: `${plural(zeros, 'zero mark')}. Zero is a mark: check ${zeros === 1 ? 'it is' : 'they are'} right.` });
  if (count('AB')) flags.push({ code: 'ABSENT', severity: 'INFO', message: `${plural(count('AB'), 'Absent')}.` });
  if (count('EX')) flags.push({ code: 'EXEMPT', severity: 'INFO', message: `${plural(count('EX'), 'Exempt')}, each with a reason.` });
  if (count('LT')) flags.push({ code: 'LATER', severity: 'INFO', message: `${plural(count('LT'), 'student')} will take ${count('LT') === 1 ? 'it' : 'them'} later.` });
  const absentMarked = all.filter((x) => x.m?.status === 'MARKS' && examDayOf(shape, x.c, x.r.studentId) === 'ABSENT');
  if (absentMarked.length) flags.push({ code: 'MARKS_FOR_ABSENT', severity: 'CHECK', message: `${plural(absentMarked.length, 'student')} ${absentMarked.length === 1 ? 'has' : 'have'} marks but the exam-day register says absent: ${absentMarked.slice(0, 3).map((x) => x.r.fullName).join(', ')}.` });
  if (average !== null) {
    if (cmp(average, frac(35)) < 0) flags.push({ code: 'LOW_AVERAGE', severity: 'INFO', message: `Low class average: ${roundText(average, 1)}%. For information only.` });
    else if (cmp(average, frac(90)) > 0) flags.push({ code: 'HIGH_AVERAGE', severity: 'INFO', message: `Very high class average: ${roundText(average, 1)}%. For information only.` });
  }
  if (shape.sheet.submittedRowsHash && shape.sheet.submittedRowsHash !== shape.rowsHash) flags.push({ code: 'LIST_CHANGED', severity: 'CHECK', message: 'The student list changed after this was submitted. Send it back so the teacher can fill in the new rows.' });
  return flags;
}

/** Sheets at a campus and session for review (waiting by default), oldest submit first. */
export async function reviewList(ctx: ServiceContext, q: ExamReviewQuery): Promise<{ items: ExamReviewItemDTO[] }> {
  await campusAndSession(ctx, q.locationId, q.academicSessionId);
  const exams = await Exam.find({ tenantId: ctx.tenantId, locationId: q.locationId, academicSessionId: q.academicSessionId, status: { $ne: 'CANCELLED' }, ...(q.examId ? { _id: q.examId } : {}) }).select('_id').lean<{ _id: string }[]>();
  const sheets = await ExamMarkSheet.find({ tenantId: ctx.tenantId, examId: { $in: exams.map((e) => e._id) }, ...(q.status === 'ALL' ? { status: { $in: ['SUBMITTED', 'RETURNED', 'APPROVED'] } } : { status: q.status }) }).lean<ExamMarkSheetDoc[]>();
  const rows = await sheetSummaries(ctx, sheets);
  const names = await userNames(ctx, sheets.map((s) => s.submittedBy ?? ''));
  const items = rows.map(({ summary, shape }) => {
    const average = averageOf(shape);
    return { ...summary, submittedBy: shape.sheet.submittedBy ? (names.get(shape.sheet.submittedBy) ?? null) : null, className: shape.className, average: average ? `${roundText(average, 1)}%` : null, flags: flagsOf(shape, average), ownWork: shape.sheet.editedBy.includes(ctx.userId) || shape.sheet.submittedBy === ctx.userId };
  });
  items.sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? '') || a.title.localeCompare(b.title, 'en', { numeric: true }));
  return { items };
}

async function waiting(ctx: ServiceContext, sheetId: string) {
  const { sheet, exam, caller } = await loadSheet(ctx, sheetId);
  if (!caller.canReview) throw new AppError('FORBIDDEN', undefined, { required: ['exam:marks:review'] });
  if (sheet.status !== 'SUBMITTED') throw new AppError('EXAM_SHEET_LOCKED', sheet.status === 'APPROVED' ? 'This sheet is already approved.' : 'This sheet is not waiting for review.');
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) throw new AppError('EXAM_MARKS_NOT_OPEN');
  return { sheet, exam };
}

/** Sends back the whole sheet, or only chosen cells: then the teacher may change those cells and nothing else. */
export async function returnSheet(ctx: ServiceContext, sheetId: string, data: ReturnExamSheetData): Promise<ExamMarkSheetDTO> {
  const { sheet, exam } = await waiting(ctx, sheetId);
  if (data.cells) {
    const [shape] = await shapesFor(ctx, await examFacts(ctx, exam), [sheet]);
    const bad = data.cells.filter((c) => !shape!.rows.some((r) => r.studentId === c.studentId) || !shape!.columns.some((col) => col.key === c.partKey));
    if (bad.length) throw AppError.validation({ cells: 'Choose cells of this sheet.' });
  }
  const cells = data.cells ? [...new Map(data.cells.map((c) => [cellKey(c.studentId, c.partKey), c])).values()] : null;
  await withTransaction(async (db) => {
    const res = await ExamMarkSheet.updateOne({ _id: sheet._id, tenantId: ctx.tenantId, status: 'SUBMITTED' }, { $set: { status: 'RETURNED', returnReason: data.reason, returnedCells: cells, returnedAt: new Date(), returnedBy: ctx.userId, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('EXAM_SHEET_LOCKED', 'This sheet is not waiting for review.');
    await recordExamAudit(ctx, db, { entityType: 'exam_mark_sheet', entityId: sheet._id, action: 'exam_mark_sheet.returned', locationId: sheet.locationId, changes: [{ field: 'status', from: 'SUBMITTED', to: 'RETURNED' }], metadata: { examId: sheet.examId, reason: data.reason, cells: cells?.length ?? 'ALL' } });
    await emitExamEvent(db, ctx.tenantId, 'exam.marksheet.returned', { examId: sheet.examId, sheetId: sheet._id });
  });
  return getSheet(ctx, sheetId);
}

/** Why this reviewer cannot approve this sheet now, or null. */
function whyNotApprove(ctx: ServiceContext, sheet: ExamMarkSheetDoc, exam: ExamDoc, rowsHash: string | null): string | null {
  if (!EXAM_MARKS_STATUSES.includes(exam.status)) return 'Marks entry is not open for this exam.';
  if (sheet.status !== 'SUBMITTED') return sheet.status === 'APPROVED' ? 'Already approved.' : sheet.status === 'RETURNED' ? 'Sent back to the teacher.' : 'Not submitted yet.';
  if (sheet.editedBy.includes(ctx.userId) || sheet.submittedBy === ctx.userId) return 'You entered marks on it, so someone else approves it.';
  if (rowsHash !== null && sheet.submittedRowsHash !== rowsHash) return 'The student list changed after it was submitted.';
  return null;
}

async function approveMany(ctx: ServiceContext, sheets: ExamMarkSheetDoc[]) {
  const now = new Date();
  await withTransaction(async (db) => {
    for (const sheet of sheets) {
      const res = await ExamMarkSheet.updateOne({ _id: sheet._id, tenantId: ctx.tenantId, status: 'SUBMITTED', revision: sheet.revision }, { $set: { status: 'APPROVED', approvedAt: now, approvedBy: ctx.userId, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
      if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION', 'A sheet changed just now. We loaded the latest list.');
      await recordExamAudit(ctx, db, { entityType: 'exam_mark_sheet', entityId: sheet._id, action: 'exam_mark_sheet.approved', locationId: sheet.locationId, changes: [{ field: 'status', from: 'SUBMITTED', to: 'APPROVED' }], metadata: { examId: sheet.examId, submissionNumber: sheet.submissionNumber } });
      await emitExamEvent(db, ctx.tenantId, 'exam.marksheet.approved', { examId: sheet.examId, sheetId: sheet._id });
    }
  });
}

/** Approve one sheet: not by anyone who entered marks on it, and only the version the reviewer looked at. */
export async function approveSheet(ctx: ServiceContext, sheetId: string, data: ApproveExamSheetData): Promise<ExamMarkSheetDTO> {
  const { sheet, exam } = await waiting(ctx, sheetId);
  if (sheet.editedBy.includes(ctx.userId) || sheet.submittedBy === ctx.userId) throw new AppError('SELF_APPROVAL_BLOCKED', 'You entered marks on this sheet, so someone else has to approve it.');
  if (sheet.revision !== data.revision) throw new AppError('STALE_VERSION', undefined, { revision: sheet.revision });
  const [shape] = await shapesFor(ctx, await examFacts(ctx, exam), [sheet]);
  const why = whyNotApprove(ctx, sheet, exam, shape!.rowsHash);
  if (why) throw new AppError('EXAM_LIST_CHANGED', `${why} Send it back so the teacher can fill in the new rows.`);
  await approveMany(ctx, [sheet]);
  return getSheet(ctx, sheetId);
}

/** Approve Selected: says first how many will be approved and which are skipped and why (`dryRun`), then approves the rest together. */
export async function approveSelected(ctx: ServiceContext, data: ApproveSelectedSheetsData): Promise<ExamApproveSelectedDTO> {
  const ids = [...new Set(data.sheetIds)];
  const sheets = await ExamMarkSheet.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).lean<ExamMarkSheetDoc[]>();
  const approved: ExamApproveSelectedDTO['approved'] = [];
  const skipped: ExamApproveSelectedDTO['skipped'] = [];
  const ok: ExamMarkSheetDoc[] = [];
  const rows = await sheetSummaries(ctx, sheets);
  for (const id of ids) {
    const row = rows.find((r) => r.shape.sheet._id === id);
    if (!row) {
      skipped.push({ sheetId: id, title: 'Marks sheet', reason: 'Not found.' });
      continue;
    }
    // Campus scope: a sheet at another campus is skipped as not found.
    const visible = await loadSheet(ctx, id).then(() => true, () => false);
    const why = !visible ? 'Not found.' : whyNotApprove(ctx, row.shape.sheet, row.exam, row.shape.rowsHash);
    if (why) skipped.push({ sheetId: id, title: row.summary.title, reason: why });
    else {
      approved.push({ sheetId: id, title: row.summary.title });
      ok.push(row.shape.sheet);
    }
  }
  if (!data.dryRun && ok.length) await approveMany(ctx, ok);
  const reasons = [...new Set(skipped.map((s) => s.reason.replace(/\.$/, '').toLowerCase()))];
  const verb = data.dryRun ? 'will be approved' : 'approved';
  return { dryRun: data.dryRun, approved, skipped, message: `${approved.length} ${verb}${skipped.length ? `, ${skipped.length} skipped: ${reasons.join('; ')}` : ''}.` };
}
