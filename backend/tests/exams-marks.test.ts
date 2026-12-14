import { type ExamApproveSelectedDTO, type ExamCellHistoryDTO, type ExamCellSaveResultDTO, type ExamDTO, type ExamImportResultDTO, type ExamInboxDTO, type ExamMarkSheetDTO, type ExamPastePreviewDTO, type ExamReviewItemDTO, type ExamSheetSummaryDTO, type ExamSittingRegistersDTO, type ExamSubmitReceiptDTO } from '@shared';
import { describe, expect, it } from 'vitest';
import { AuditEvent } from '../src/modules/audit/audit.model';
import { ExamMark, ExamMarkHistory, ExamSheetSnapshot } from '../src/modules/exams/models';
import { API, addActiveEmployee, addStudent, createUserAndLogin, expectError, loginAs, marksSchool, teacherWith, today, useTestDatabase, type MarksSchool } from './helpers';

useTestDatabase();

/** Module 10, Part 3 — exam day, marks entry and review. */

const csvOf = (rows: string[][]) => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
const parseTemplate = (text: string) => text.trim().split(/\r\n/).map((line) => line.split(','));
const importCsv = (t: MarksSchool, sheetId: string, csv: string, dryRun: boolean, agent = t.teacher.agent) =>
  agent.post(`${API}/exams/mark-sheets/${sheetId}/import`).field('dryRun', String(dryRun)).attach('file', Buffer.from(csv), { filename: 'marks.csv', contentType: 'text/csv' });
const actionsOf = async (t: MarksSchool, entityId: string) => (await AuditEvent.find({ tenantId: t.tenantId, entityId }).sort({ occurredAt: 1 }).lean<{ action: string; metadata: Record<string, unknown> }[]>());
const template = async (t: MarksSchool, sheetId: string) => (await t.teacher.agent.get(`${API}/exams/mark-sheets/${sheetId}/template.csv`).expect(200)).text;

describe('Opening marks entry', () => {
  it('needs confirmed lists and a published date sheet, then makes one sheet per section and subject for the subject teacher', async () => {
    const t = await marksSchool();
    expect(t.exam).toMatchObject({ status: 'OPEN', marks: { sheets: 2, notStarted: 2, inProgress: 0, submitted: 0, approved: 0 } });
    const sheets = await t.sheets();
    // 8-C has nobody on its list, so it gets no sheet.
    expect(sheets.map((s) => `${s.title} ${s.parts} ${s.nextAction}`).sort()).toEqual(['8-A · Mathematics Written /80, Internal /20 ENTER', '8-B · Mathematics Written /80, Internal /20 ENTER']);
    expect(sheets.every((s) => s.assignedEmployeeId === t.maths.employeeId)).toBe(true);
    expectError(await t.ex('post', `/${t.exam.examId}/open-marks`, { revision: t.exam.revision }), 409, 'EXAM_NOT_EDITABLE');
    // The plan is frozen now.
    expectError(await t.ex('patch', `/${t.exam.examId}`, { revision: t.exam.revision, name: 'Renamed' }), 409, 'EXAM_NOT_EDITABLE');

    // Another exam cannot open before its lists are confirmed, nor before its date sheet is published.
    const second = await t.newExam({ name: 'Unit Test 3', subjectIds: [t.subjectIds.MATH] });
    expectError(await t.ex('post', `/${second.examId}/open-marks`, { revision: second.revision }), 409, 'EXAM_NOT_EDITABLE');
    await t.ex('patch', `/${second.examId}`, { revision: second.revision, subjectIds: [t.subjectIds.SCI] });
    const noPapers = t.unwrap<ExamDTO>(await t.ex('get', `/${second.examId}`));
    expect(noPapers.paperCount).toBe(1);
    expect((await actionsOf(t, t.exam.examId)).map((a) => a.action)).toContain('exam.marks_opened');
  });

  it('with a layout that shows them, the class teacher gets a Remarks and a Co-scholastic sheet; private notes stay private', async () => {
    const t = await marksSchool({ layout: true });
    const ct = t.classTeacher!;
    const sheets = await t.sheets();
    expect(sheets.filter((s) => s.kind !== 'SUBJECT').map((s) => `${s.title} ${s.assignedEmployeeId === ct.employee.employeeId}`).sort()).toEqual(['8-A · Co-scholastic areas true', '8-A · Remarks true', '8-B · Co-scholastic areas false', '8-B · Remarks false']);
    // 8-B has no class teacher: its sheets are made but given to nobody yet.
    expect(sheets.find((s) => s.sectionOfferingId === t.sections.B && s.kind === 'REMARKS')).toMatchObject({ assignedEmployeeId: null, nextAction: 'NO_TEACHER' });

    const remarks = await t.sheetIdOf('A', 'REMARKS');
    const [riya] = t.studentsA;
    t.unwrap(await t.save(remarks, [[riya!, 'REMARK', 'Works hard and takes part in class.'], [riya!, 'PRIVATE', 'Family moving house this month.']], ct.agent));
    const own = await t.sheet(remarks, ct.agent);
    expect(own.columns.map((c) => c.key)).toEqual(['REMARK', 'PRIVATE']);
    expect(own.rows.find((r) => r.studentId === riya)!.cells.PRIVATE!.text).toBe('Family moving house this month.');
    // The approver reviews remarks but never sees the private note.
    const seen = await t.sheet(remarks, t.approver.agent);
    expect(seen.columns.map((c) => c.key)).toEqual(['REMARK']);
    expect(JSON.stringify(seen)).not.toContain('moving house');
    // The side panel's history follows the same rule: the teacher sees both changes, the approver only the remark.
    const history = (agent = ct.agent) => agent.get(`${API}/exams/mark-sheets/${remarks}/history?studentId=${riya}`);
    expect(t.unwrap<ExamCellHistoryDTO[]>(await history()).map((h) => `${h.partName}: ${h.text} (${h.source})`).sort()).toEqual(['Private note: Family moving house this month. (TYPED)', 'Remark for the report card: Works hard and takes part in class. (TYPED)']);
    expect(t.unwrap<ExamCellHistoryDTO[]>(await history(t.approver.agent)).map((h) => h.partKey)).toEqual(['REMARK']);
    expectError(await ct.agent.get(`${API}/exams/mark-sheets/${remarks}/history?studentId=${t.studentsB[0]}`), 404, 'NOT_FOUND');
    // Remarks are plain text: "AB" is just text there, and the length is limited.
    expectError(await t.save(remarks, [[riya!, 'REMARK', 'x'.repeat(501)]], ct.agent), 422, 'EXAM_CELL_INVALID');

    const co = await t.sheetIdOf('A', 'CO_SCHOLASTIC');
    const coSheet = await t.sheet(co, ct.agent);
    expect(coSheet.columns.map((c) => `${c.key}:${c.levels.map((l) => l.code).join('')}`)).toEqual(['ART:ABCD', 'HPE:ABCD', 'WORK:ABCD']);
    const bad = await t.save(co, [[riya!, 'ART', 'Z']], ct.agent);
    expectError(bad, 422, 'EXAM_CELL_INVALID');
    expect(bad.body.error.message).toBe('Choose one of: A, B, C, D, or AB, EX or LT.');
    expect(t.unwrap<ExamCellSaveResultDTO>(await t.save(co, [[riya!, 'ART', 'b']], ct.agent)).cells[0]!.cell).toMatchObject({ status: 'LEVEL', text: 'B' });
  });
});

describe('Typing marks', () => {
  it('EXM-MRK-01: 0 is saved as a mark; a blank stays "not entered" and is never a zero', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('A');
    const fresh = await t.sheet(id);
    expect(fresh).toMatchObject({ state: 'NOT_STARTED', canEdit: true, canSubmit: false, counts: { students: 3, expected: 6, entered: 0, missing: 6 } });
    expect(fresh.rows[0]!.cells.W).toMatchObject({ status: 'BLANK', text: '', version: 0 });
    const [a, b] = t.studentsA;

    const saved = t.unwrap<ExamCellSaveResultDTO>(await t.save(id, [[a!, 'W', '0'], [b!, 'W', '']]));
    expect(saved.cells.map((c) => `${c.cell.status}:${c.cell.text}:${c.cell.version}`)).toEqual(['MARKS:0:1', 'BLANK::0']);
    expect(saved.counts).toMatchObject({ entered: 1, missing: 5 });
    expect(await ExamMark.countDocuments({ tenantId: t.tenantId, sheetId: id })).toBe(1);

    // Clearing a mark puts the cell back to blank (a new version, kept in the history), and it is missing again.
    const cleared = t.unwrap<ExamCellSaveResultDTO>(await t.save(id, [[a!, 'W', '']]));
    expect(cleared.cells[0]!.cell).toMatchObject({ status: 'BLANK', version: 2 });
    expect(cleared.counts.missing).toBe(6);
    expect((await ExamMarkHistory.find({ tenantId: t.tenantId, sheetId: id }).sort({ version: 1 }).lean()).map((h) => `${h.status}:${h.value}`)).toEqual(['MARKS:0', 'BLANK:null']);
    expect((await t.sheet(id)).state).toBe('NOT_STARTED');
  });

  it('EXM-MRK-02 / EXM-MRK-03 / EXM-MRK-04: over the maximum, formulas, minus signs, letters and too many decimals are refused in words', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('A');
    const [a] = t.studentsA;
    const refused = async (part: string, value: string, message: string) => {
      const res = await t.save(id, [[a!, part, value]]);
      expectError(res, 422, 'EXAM_CELL_INVALID');
      expect(res.body.error.message).toBe(message);
      expect(res.body.error.details.cells).toEqual([expect.objectContaining({ studentId: a, partKey: part, input: value })]);
    };
    await refused('W', '81', '81 is more than the maximum of 80.');
    await refused('INT', '20.5', '20.5 is more than the maximum of 20.');
    await refused('W', '=1+1', 'Formulas and minus signs are not allowed. Type the marks as a number.');
    await refused('W', '-5', 'Formulas and minus signs are not allowed. Type the marks as a number.');
    await refused('W', 'sixty', 'Type a number such as 64 or 64.5, or AB, EX or LT.');
    await refused('W', 'NA', 'NA is set by SchoolVerse for students who do not study this subject. Type marks, AB, EX or LT.');
    // The 80/20 starter allows one decimal place.
    await refused('W', '64.55', 'Use at most 1 decimal place.');
    expect(await ExamMark.countDocuments({ tenantId: t.tenantId, sheetId: id })).toBe(0);

    const ok = t.unwrap<ExamCellSaveResultDTO>(await t.save(id, [[a!, 'W', '80'], [a!, 'INT', '19.5']]));
    expect(ok.cells.map((c) => c.cell.text)).toEqual(['80', '19.5']);
    const codes = t.unwrap<ExamCellSaveResultDTO>(await t.save(id, [[t.studentsA[1]!, 'W', 'ab'], [t.studentsA[1]!, 'INT', 'LT'], [t.studentsA[2]!, 'W', 'EX']]));
    expect(codes.cells.map((c) => c.cell.status)).toEqual(['AB', 'LT', 'EX']);
    // An Exempt with no reason is flagged to check.
    expect(codes.counts.toCheck).toBe(1);
  });

  it('EXM-MRK-05: the same cell saved by two people gives a 409 with the other value; nothing is overwritten', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('A');
    const [a] = t.studentsA;
    t.unwrap(await t.save(id, [[a!, 'W', '50']]));
    // The admin enters on the teacher's behalf, from version 1.
    t.unwrap(await t.save(id, [[a!, 'W', '60', 1]], t.agent));
    const late = await t.save(id, [[a!, 'W', '55', 1]]);
    expectError(late, 409, 'EXAM_CELL_CONFLICT');
    expect(late.body.error.details.conflicts).toEqual([expect.objectContaining({ studentId: a, partKey: 'W', yours: '55', theirs: expect.objectContaining({ text: '60', version: 2, updatedBy: expect.any(String) }) })]);
    expect(late.body.error.message).toMatch(/changed this mark just now to “60”/);
    expect((await t.sheet(id)).rows.find((r) => r.studentId === a)!.cells.W!.text).toBe('60');
    // Saving the value that is already there is not a conflict.
    expect(t.unwrap<ExamCellSaveResultDTO>(await t.save(id, [[a!, 'W', '60', 1]])).cells[0]!.cell.version).toBe(2);
  });

  it('EXM-MRK-06: a pasted line with an error saves nothing and never shifts marks onto the next student', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('A');
    const sheet = await t.sheet(id);
    const [first, second, third] = sheet.rows;
    const preview = t.unwrap<ExamPastePreviewDTO>(await t.ex('post', `/mark-sheets/${id}/paste-preview`, { partKeys: ['W', 'INT'], text: '50\t15\r\nabc\t10\n70\t18\n12\t3\n', rowsHash: sheet.rowsHash }, t.teacher.agent));
    expect(preview.rows.map((r) => `${r.line}:${r.fullName ?? '-'}:${r.error ?? 'ok'}`)).toEqual([
      `1:${first!.fullName}:ok`,
      `2:${second!.fullName}:Type a number such as 64 or 64.5, or AB, EX or LT.`,
      `3:${third!.fullName}:ok`,
      '4:-:There is no student for this line. Nothing from it is saved.',
    ]);
    expect(preview.counts).toEqual({ lines: 4, rowsOk: 2, rowsWithErrors: 1, cellsToSave: 4, extraLines: 1 });
    expect(preview.toSave.map((c) => `${c.studentId === first!.studentId ? 1 : c.studentId === third!.studentId ? 3 : '?'}${c.partKey}=${c.value}`)).toEqual(['1W=50', '1INT=15', '3W=70', '3INT=18']);
    expect(await ExamMark.countDocuments({ tenantId: t.tenantId, sheetId: id })).toBe(0);

    t.unwrap(await t.ex('patch', `/mark-sheets/${id}/cells`, { cells: preview.toSave }, t.teacher.agent));
    const after = await t.sheet(id);
    expect(after.rows.map((r) => `${r.cells.W!.text}/${r.cells.INT!.text}`)).toEqual(['50/15', '/', '70/18']);
    // A line with more values than columns is refused as a whole; empty cells change nothing.
    const again = t.unwrap<ExamPastePreviewDTO>(await t.ex('post', `/mark-sheets/${id}/paste-preview`, { partKeys: ['W'], startRow: 1, text: '40\t9\n\n', rowsHash: after.rowsHash }, t.teacher.agent));
    expect(again.rows[0]!.error).toMatch(/has 2 values but you chose 1 column/);
    expectError(await t.ex('post', `/mark-sheets/${id}/paste-preview`, { partKeys: ['W'], text: '40', rowsHash: 'old-list' }, t.teacher.agent), 409, 'EXAM_LIST_CHANGED');
  });

  it('EXM-MRK-07 / EXM-MRK-08: CSV import matches by student id; duplicates, another sheet and a changed list are refused; bad rows are listed', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('A');
    const rows = parseTemplate(await template(t, id));
    expect(rows[0]).toEqual(['sheet_id', 'list_check', 'student_id', 'roll_number', 'student_name', 'W: Written (out of 80)', 'INT: Internal (out of 20)']);
    expect(rows).toHaveLength(4);
    const [head, r1, r2, r3] = rows as [string[], string[], string[], string[]];
    const filled = (r: string[], w: string, int: string) => [...r.slice(0, 5), w, int];

    // The same student twice: the whole file is refused.
    const dup = await importCsv(t, id, csvOf([head, filled(r1, '50', '10'), filled(r1, '60', '12')]), false);
    expectError(dup, 422, 'EXAM_IMPORT_REFUSED');
    expect(dup.body.error.details.problems).toEqual([{ line: 3, message: 'This student is also on line 2.' }]);
    // Another sheet's file is refused too.
    expectError(await importCsv(t, await t.sheetIdOf('B'), csvOf([head, filled(r1, '50', '10')]), false), 422, 'EXAM_IMPORT_REFUSED');

    // A formula and a bad mark are listed; the good row is saved (dry run first, then for real). Rows are matched by id, not position.
    const file = csvOf([head, filled(r3, '72', '18'), filled(r1, '=SUM(A1)', '10'), filled(r2, '90', '')]);
    const dry = t.unwrap<ExamImportResultDTO>(await importCsv(t, id, file, true));
    expect(dry).toMatchObject({ dryRun: true, rows: 3, rowsOk: 1, cellsSaved: 2 });
    expect(dry.errors.map((e) => `${e.line} ${e.message}`)).toEqual(['3 Written: “=SUM(A1)” looks like a formula. Type the plain value.', '4 Written: 90 is more than the maximum of 80.']);
    expect(await ExamMark.countDocuments({ tenantId: t.tenantId, sheetId: id })).toBe(0);
    t.unwrap<ExamImportResultDTO>(await importCsv(t, id, file, false));
    const after = await t.sheet(id);
    expect(after.rows.find((r) => r.studentId === r3[2])!.cells).toMatchObject({ W: { text: '72' }, INT: { text: '18' } });
    expect(after.counts.entered).toBe(2);

    // A student joins 8-A and the change is accepted: the old template is now refused, and the new student has a blank row.
    await addStudent(t, { sectionId: t.sections.A, admissionDate: today() });
    const list = await t.studentList(t.exam.examId, 'A');
    expect(list.state).toBe('LIST_CHANGED');
    t.unwrap(await t.ex('post', `/${t.exam.examId}/students/accept-changes`, { sectionId: t.sections.A, rosterHash: list.rosterHash }));
    const stale = await importCsv(t, id, file, false);
    expectError(stale, 409, 'EXAM_LIST_CHANGED');
    expect((await t.sheet(id)).counts.students).toBe(4);
  });
});

describe('Submit', () => {
  it('EXM-MRK-09 / EXM-MRK-10 / EXM-MRK-11: blanks and Exempt without a reason stop Submit; a retry gives the same receipt', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('A');
    const [a, b, c] = t.studentsA;
    t.unwrap(await t.save(id, [[a!, 'W', '64.5'], [a!, 'INT', '0'], [b!, 'W', 'AB'], [b!, 'INT', '12']]));
    const partial = await t.sheet(id);
    expect(partial.canSubmit).toBe(false);
    expect(partial.submitBlockers).toEqual(['2 marks are not entered yet. A blank is never counted as zero: type the marks, or AB, EX or LT.']);
    expectError(await t.teacher.agent.post(`${API}/exams/mark-sheets/${id}/submit`).send({ revision: partial.revision, rowsHash: partial.rowsHash }), 400, 'IDEMPOTENCY_KEY_REQUIRED');
    const blank = await t.submit(id);
    expectError(blank, 422, 'EXAM_SHEET_INCOMPLETE');
    expect(blank.body.error.details.problems).toHaveLength(2);

    // Exempt needs a reason before Submit.
    t.unwrap(await t.save(id, [[c!, 'W', 'EX'], [c!, 'INT', '14']]));
    const noReason = await t.submit(id);
    expectError(noReason, 422, 'EXAM_SHEET_INCOMPLETE');
    expect(noReason.body.error.message).toMatch(/is Exempt\. Say why\./);
    t.unwrap(await t.save(id, [[c!, 'W', 'EX']], t.teacher.agent, { reason: 'Broken arm: cannot write.' }));

    // A stale revision (a save the teacher has not seen) is refused.
    const seen = await t.sheet(id);
    expectError(await t.teacher.agent.post(`${API}/exams/mark-sheets/${id}/submit`).set('Idempotency-Key', 'k1').send({ revision: seen.revision - 1, rowsHash: seen.rowsHash }), 409, 'STALE_VERSION');

    const first = t.unwrap<ExamSubmitReceiptDTO>(await t.submit(id, 'k1'));
    expect(first).toMatchObject({ submissionNumber: 1, students: 3, replayed: false });
    expect(first.text).toMatch(/^Submitted \d\d:\d\d · 3 students$/);
    expect(first.next).toMatchObject({ title: '8-B · Mathematics' });
    const retry = t.unwrap<ExamSubmitReceiptDTO>(await t.submit(id, 'k1'));
    expect(retry).toMatchObject({ submissionNumber: 1, submittedAt: first.submittedAt, replayed: true });
    const other = await t.submit(id, 'k2');
    expectError(other, 409, 'EXAM_SHEET_SUBMITTED');
    expect(other.body.error.details.receipt.submissionNumber).toBe(1);
    expect(await ExamSheetSnapshot.countDocuments({ tenantId: t.tenantId, sheetId: id })).toBe(1);

    // Waiting for review: autosave is refused.
    const locked = await t.save(id, [[a!, 'W', '65']]);
    expectError(locked, 409, 'EXAM_SHEET_LOCKED');
    expect(locked.body.error.message).toBe('Submitted. It is waiting for review.');
    expect(await t.sheet(id)).toMatchObject({ state: 'SUBMITTED', canEdit: false, whyLocked: 'Submitted. It is waiting for review.' });
  });
});

describe('Review', () => {
  it('EXM-REV-01 / EXM-REV-02 / EXM-REV-03: return chosen cells, only those can change; nobody approves their own sheet; approved is frozen', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('A');
    const [a, b] = t.studentsA;
    await t.fill(id, '60', '15');
    t.unwrap(await t.save(id, [[b!, 'W', '0']]));
    t.unwrap(await t.submit(id));

    const queue = t.unwrap<{ items: ExamReviewItemDTO[] }>(await t.ex('get', `/review?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`, {}, t.approver.agent));
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ title: '8-A · Mathematics', className: 'Class 8', ownWork: false, average: '55%' });
    expect(queue.items[0]!.flags.map((f) => f.message)).toEqual(['1 zero mark. Zero is a mark: check it is right.']);

    // The teacher cannot review; the reviewer sends back one cell.
    expectError(await t.ex('post', `/mark-sheets/${id}/return`, { reason: 'Check' }, t.teacher.agent), 403, 'FORBIDDEN');
    const returned = t.unwrap<ExamMarkSheetDTO>(await t.ex('post', `/mark-sheets/${id}/return`, { reason: 'Is 0 right for Written?', cells: [{ studentId: b, partKey: 'W' }] }, t.approver.agent));
    expect(returned).toMatchObject({ status: 'RETURNED', returnReason: 'Is 0 right for Written?' });
    const mine = await t.sheet(id);
    expect(mine.counts.returned).toBe(1);
    expect(mine.rows.find((r) => r.studentId === b)!.cells.W).toMatchObject({ returned: true, locked: false });
    expect(mine.rows.find((r) => r.studentId === a)!.cells.W).toMatchObject({ returned: false, locked: true });
    const inbox = t.unwrap<ExamInboxDTO>(await t.ex('get', '/me/inbox', {}, t.teacher.agent));
    expect(inbox.sheets[0]).toMatchObject({ sheetId: id, nextAction: 'FIX_RETURNED', returnReason: 'Is 0 right for Written?' });
    expectError(await t.save(id, [[a!, 'W', '61']]), 409, 'EXAM_SHEET_LOCKED');
    t.unwrap(await t.save(id, [[b!, 'W', '40']]));
    t.unwrap(await t.submit(id, 'second'));

    // Sent back whole; the admin changes a mark on the teacher's behalf, so the admin may not approve it afterwards.
    t.unwrap(await t.ex('post', `/mark-sheets/${id}/return`, { reason: 'One more look, please.' }, t.approver.agent));
    t.unwrap(await t.save(id, [[a!, 'W', '62']], t.agent));
    t.unwrap(await t.submit(id, 'third'));
    const after = await t.sheet(id, t.agent);
    expect(after).toMatchObject({ submissionNumber: 3, canReview: false });
    expectError(await t.ex('post', `/mark-sheets/${id}/approve`, { revision: after.revision }), 403, 'SELF_APPROVAL_BLOCKED');
    expectError(await t.ex('post', `/mark-sheets/${id}/approve`, { revision: after.revision - 1 }, t.approver.agent), 409, 'STALE_VERSION');
    const approved = t.unwrap<ExamMarkSheetDTO>(await t.ex('post', `/mark-sheets/${id}/approve`, { revision: after.revision }, t.approver.agent));
    expect(approved).toMatchObject({ status: 'APPROVED', state: 'APPROVED', canEdit: false, whyLocked: 'Approved. A change now needs a correction.' });

    // Approved is frozen: no edits, no return.
    expectError(await t.save(id, [[a!, 'W', '70']]), 409, 'EXAM_SHEET_LOCKED');
    expectError(await t.ex('post', `/mark-sheets/${id}/return`, { reason: 'Late change' }, t.approver.agent), 409, 'EXAM_SHEET_LOCKED');
    expect((await actionsOf(t, id)).map((x) => x.action)).toEqual(expect.arrayContaining(['exam_mark_sheet.submitted', 'exam_mark_sheet.returned', 'exam_mark_sheet.approved']));
  });

  it('Approve Selected says how many will be approved and which are skipped and why', async () => {
    const t = await marksSchool();
    const a = await t.sheetIdOf('A');
    const b = await t.sheetIdOf('B');
    await t.fill(a);
    t.unwrap(await t.submit(a));
    const dry = t.unwrap<ExamApproveSelectedDTO>(await t.ex('post', '/review/approve', { sheetIds: [a, b], dryRun: true }, t.approver.agent));
    expect(dry).toMatchObject({ approved: [{ sheetId: a }], skipped: [{ sheetId: b, reason: 'Not submitted yet.' }], message: '1 will be approved, 1 skipped: not submitted yet.' });
    expect((await t.sheet(a)).status).toBe('SUBMITTED');
    const done = t.unwrap<ExamApproveSelectedDTO>(await t.ex('post', '/review/approve', { sheetIds: [a, b] }, t.approver.agent));
    expect(done.message).toBe('1 approved, 1 skipped: not submitted yet.');
    expect((await t.sheet(a)).status).toBe('APPROVED');
    expect(t.unwrap<ExamDTO>(await t.ex('get', `/${t.exam.examId}`)).marks).toMatchObject({ approved: 1, notStarted: 1 });
  });
});

describe('Exam day', () => {
  it('EXM-PLN-08: an exam-day register not submitted is pending, never absent; once submitted, Absent is only suggested on the marks sheet', async () => {
    // Seats and an invigilator for Room 101 are planned before marks entry opens (the plan freezes then).
    const t = await marksSchool({
      beforeOpen: async (s, examId) => {
        s.unwrap(await s.ex('post', `/${examId}/seats/fill`, { date: today(), startTime: '09:00' }));
        const watcher = await addActiveEmployee(s);
        s.unwrap(await s.ex('post', `/${examId}/duties`, { date: today(), startTime: '09:00', physicalSpaceId: s.rooms.A, employeeId: watcher.employeeId }), 201);
        return watcher;
      },
    });
    const invigilator = await loginAs(t, 'FACULTY', t.prepared);
    const sheetId = await t.sheetIdOf('A');
    const paperId = (await t.sheet(sheetId)).columns.find((c) => c.key === 'W')!.sittingId!;

    const before = await t.sheet(sheetId);
    expect(before.rows.map((r) => r.examDay.W)).toEqual(['PENDING', 'PENDING', 'PENDING']);
    expect(before.rows.every((r) => r.cells.W!.suggestion === null && r.examDay.INT === undefined)).toBe(true);

    const inbox = t.unwrap<ExamInboxDTO>(await t.ex('get', '/me/inbox', {}, invigilator.agent));
    expect(inbox.duties).toEqual([expect.objectContaining({ roomName: 'Room 101', today: true, papers: [expect.objectContaining({ sittingId: paperId, state: 'PENDING' })] })]);

    const view = t.unwrap<ExamSittingRegistersDTO>(await t.ex('get', `/sittings/${paperId}/register`, {}, invigilator.agent));
    expect(view).toMatchObject({ paper: 'Class 8 · Mathematics · Written', canMark: true });
    expect(view.registers.map((r) => r.roomName)).toEqual(['Room 101']);
    const room = view.registers[0]!;
    const absentee = room.rows[0]!.studentId;
    // A draft is not official: the marks sheet still says pending.
    t.unwrap(await t.ex('put', `/sittings/${paperId}/register`, { roomId: t.rooms.A, version: 0, entries: [{ studentId: absentee, status: 'ABSENT' }] }, invigilator.agent));
    expect((await t.sheet(sheetId)).rows.find((r) => r.studentId === absentee)!.examDay.W).toBe('PENDING');

    const send = (key: string, version: number) => invigilator.agent.post(`${API}/exams/sittings/${paperId}/register/submit`).set('Idempotency-Key', key).send({ roomId: t.rooms.A, version, rosterHash: room.rosterHash, bookletCount: room.rows.length, entries: [{ studentId: absentee, status: 'ABSENT' }] });
    const done = t.unwrap<ExamSittingRegistersDTO>(await send('reg-1', 1));
    expect(done.registers[0]).toMatchObject({ state: 'SUBMITTED', counts: { absent: 1, present: room.rows.length - 1 } });
    expect(t.unwrap<ExamSittingRegistersDTO>(await send('reg-1', 1)).registers[0]!.state).toBe('SUBMITTED');
    expectError(await send('reg-2', 2), 409, 'EXAM_REGISTER_SUBMITTED');

    const after = await t.sheet(sheetId);
    const row = after.rows.find((r) => r.studentId === absentee)!;
    expect(row.examDay.W).toBe('ABSENT');
    expect(row.cells.W).toMatchObject({ status: 'BLANK', suggestion: 'AB' });
    // Marks typed for a student the register says was absent are flagged to check.
    t.unwrap(await t.save(sheetId, [[absentee, 'W', '40']]));
    expect((await t.sheet(sheetId)).counts.toCheck).toBe(1);

    // Incidents are private: the invigilator writes one but sees only the count; the admin reads it.
    t.unwrap(await t.ex('post', `/sittings/${paperId}/incidents`, { roomId: t.rooms.A, studentId: absentee, kind: 'ILLNESS', note: 'Felt dizzy at 09:40, went to the nurse.' }, invigilator.agent), 201);
    const theirs = t.unwrap<ExamSittingRegistersDTO>(await t.ex('get', `/sittings/${paperId}/register`, {}, invigilator.agent)).registers[0]!;
    expect(theirs).toMatchObject({ incidents: null, incidentCount: 1 });
    const admin = t.unwrap<ExamSittingRegistersDTO>(await t.ex('get', `/sittings/${paperId}/register`));
    expect(admin.registers.map((r) => r.roomName)).toEqual(['Room 101', 'Room 102']);
    expect(admin.registers[0]!.incidents).toEqual([expect.objectContaining({ kind: 'ILLNESS', note: 'Felt dizzy at 09:40, went to the nurse.' })]);
    // Someone with no duty for this paper does not see it.
    const stranger = await loginAs(t, 'FACULTY', await addActiveEmployee(t));
    expectError(await t.ex('get', `/sittings/${paperId}/register`, {}, stranger.agent), 404, 'NOT_FOUND');
  });
});

describe('Access', () => {
  it('EXM-SEC-03 / EXM-SEC-04: another teacher gets 404; a sheet handed to someone else leaves the old teacher at once', async () => {
    const t = await marksSchool();
    const id = await t.sheetIdOf('B');
    const sci = await loginAs(t, 'FACULTY', t.sci);
    expectError(await t.ex('get', `/mark-sheets/${id}`, {}, sci.agent), 404, 'NOT_FOUND');
    expectError(await t.ex('patch', `/mark-sheets/${id}/cells`, { cells: [{ studentId: t.studentsB[0], partKey: 'W', version: 0, value: '50' }] }, sci.agent), 404, 'NOT_FOUND');
    expect(t.unwrap<ExamInboxDTO>(await t.ex('get', '/me/inbox', {}, sci.agent)).sheets).toEqual([]);
    expectError(await t.ex('get', `/${t.exam.examId}/mark-sheets`, {}, t.teacher.agent), 403, 'FORBIDDEN');

    // The exam office hands 8-B Maths to another teacher, with a reason.
    const office = await loginAs(t, 'STAFF', await addActiveEmployee(t));
    t.unwrap(await t.agent.put(`${API}/exams/access/${office.userId}`).send({ bundles: ['EXAM_OFFICE'] }));
    const helper = await teacherWith(t, [{ assignmentType: 'SUBJECT_FACULTY', sectionId: t.sections.C, subjectOfferingId: t.offerings.MATH }]);
    expectError(await t.ex('post', `/mark-sheets/${id}/assign`, { employeeId: helper.employee.employeeId }, office.agent), 400, 'VALIDATION_FAILED');
    const moved = t.unwrap<ExamSheetSummaryDTO>(await t.ex('post', `/mark-sheets/${id}/assign`, { employeeId: helper.employee.employeeId, reason: 'Mr Sharma is on leave.' }, office.agent));
    expect(moved).toMatchObject({ assignedEmployeeId: helper.employee.employeeId, nextAction: 'ENTER' });
    expectError(await t.ex('get', `/mark-sheets/${id}`, {}, t.teacher.agent), 404, 'NOT_FOUND');
    expectError(await t.ex('patch', `/mark-sheets/${id}/cells`, { cells: [{ studentId: t.studentsB[0], partKey: 'W', version: 0, value: '50' }] }, t.teacher.agent), 404, 'NOT_FOUND');
    expect(t.unwrap<ExamInboxDTO>(await t.ex('get', '/me/inbox', {}, helper.agent)).sheets.map((s) => s.sheetId)).toEqual([id]);
    t.unwrap(await t.save(id, [[t.studentsB[0]!, 'W', '50']], helper.agent));
    expect((await actionsOf(t, id)).find((x) => x.action === 'exam_mark_sheet.reassigned')!.metadata).toMatchObject({ reason: 'Mr Sharma is on leave.' });

    // Parents never reach marks.
    const scope = `locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`;
    const parent = await createUserAndLogin(t.tenantId, 'PARENT');
    for (const path of ['/exams/me/inbox', `/exams/review?${scope}`, `/exams/mark-sheets/${id}`]) expectError(await parent.agent.get(`${API}${path}`), 403, 'FORBIDDEN');
  });
});
