import { randomUUID } from 'node:crypto';
import { EXAM_DATA_CLASSIFICATION, type ExamDTO, type ExamDateSheetDTO, type ExamDateSheetVersionDTO, type ExamFillResultDTO, type ExamHallTicketsDTO, type ExamLayoutDTO, type ExamLayoutPreviewDTO, type ExamPlanningOptionsDTO, type ExamReadinessDTO, type ExamAccessGrantDTO, type ExamRulesDTO, type ExamRulesOverviewDTO, type ExamSimulationDTO, type ExamSlotDTO, type ExamStudentRowDTO } from '@shared';
import { describe, expect, it } from 'vitest';
import { AuditEvent } from '../src/modules/audit/audit.model';
import { EXAM_MODELS, ExamCandidate, ExamRules } from '../src/modules/exams/models';
import { OutboxEvent } from '../src/modules/spaces/space.models';
import { API, addActiveEmployee, addClasses, addStudent, attendanceRules, createSession, expectClassified, expectError, forceStatus, loginAs, offer, plusDays, rulesContentOf, staffSchool, examSchool, today, useTestDatabase, type ExamSchool } from './helpers';

useTestDatabase();

/** Module 10, Part 1 — Exam Rules, report card layouts, exams, Student Lists, the Date Sheet, seats, duties and hall tickets. */

const day = (t: ExamSchool, n: number) => plusDays(t.examStart, n);

/** Every paper of Unit Test 1 placed without a clash: Maths on day 1, Science on day 2, Hindi and English on day 3 (09:00 and 11:00). */
async function placeAll(t: ExamSchool, examId: string) {
  await t.placePaper(examId, 'MATH', day(t, 0), '09:00', [t.rooms.A, t.rooms.B]);
  await t.placePaper(examId, 'SCI', day(t, 1), '09:00', [t.rooms.A, t.rooms.B]);
  await t.placePaper(examId, 'HIN', day(t, 2), '09:00', [t.rooms.A]);
  return t.placePaper(examId, 'ENG', day(t, 2), '11:00', [t.rooms.A]);
}

describe('Exam Rules', () => {
  it('EXM-CFG-01: a draft from a starter saves with problems, and weights that add up to 99.99 cannot be sent for approval', async () => {
    const t = await examSchool();
    const draft = await t.draftRules();
    expect(draft).toMatchObject({ status: 'DRAFT', versionNumber: 0, starter: 'MARKS_INTERNAL_80_20', needsBoardCheck: true, problems: [] });
    const group = draft.classes[0]!;
    expect(group.classOfferingIds).toEqual([t.classOfferingId]);
    expect(group.subjects.map((s) => s.subjectId).sort()).toEqual(Object.values(t.subjectIds).sort());
    expect(group.subjects[0]!.parts.map((p) => `${p.key}:${p.maxMarks}`)).toEqual(['W:80', 'INT:20']);

    const content = rulesContentOf(draft);
    content.classes[0]!.combine = [{ key: 'T1', label: 'Term 1', weight: 40 }, { key: 'T2', label: 'Term 2', weight: 59.99 }];
    const saved = t.unwrap<ExamRulesDTO>(await t.ex('put', `/rules/${draft.rulesId}`, { revision: draft.revision, content }));
    expect(saved.problems).toEqual([expect.objectContaining({ code: 'COMBINE_WEIGHTS', severity: 'ERROR' })]);
    expect(saved.problems[0]!.message).toMatch(/99\.99/);
    const refused = await t.ex('post', `/rules/${draft.rulesId}/submit`, { revision: saved.revision });
    expectError(refused, 422, 'EXAM_RULES_INVALID');
    expect(refused.body.error.details.problems).toEqual([expect.objectContaining({ code: 'COMBINE_WEIGHTS' })]);

    // Three decimals are refused when typed; an old revision is refused too.
    content.classes[0]!.combine[1]!.weight = 59.999;
    expectError(await t.ex('put', `/rules/${draft.rulesId}`, { revision: saved.revision, content }), 400, 'VALIDATION_FAILED');
    content.classes[0]!.combine[1]!.weight = 60;
    expectError(await t.ex('put', `/rules/${draft.rulesId}`, { revision: draft.revision, content }), 409, 'STALE_VERSION');
    const fixed = t.unwrap<ExamRulesDTO>(await t.ex('put', `/rules/${draft.rulesId}`, { revision: saved.revision, content }));
    expect(fixed.problems).toEqual([]);
    expect(t.unwrap<ExamRulesDTO>(await t.ex('post', `/rules/${draft.rulesId}/submit`, { revision: fixed.revision })).status).toBe('PENDING_APPROVAL');
  });

  it('EXM-CFG-02: a gap of more than one mark between grades, or an overlap, is a problem; a one-mark gap is fine', async () => {
    const t = await examSchool();
    const draft = await t.draftRules();
    const content = rulesContentOf(draft);
    const bands = content.gradeScales[0]!.bands;
    expect(bands.slice(0, 2).map((b) => `${b.code} ${b.from}-${b.to}`)).toEqual(['A1 91-100', 'A2 81-90']);

    bands[0]!.from = 92;
    const gap = t.unwrap<ExamRulesDTO>(await t.ex('put', `/rules/${draft.rulesId}`, { revision: draft.revision, content }));
    expect(gap.problems.map((p) => p.code)).toEqual(['BAND_GAP']);

    bands[0]!.from = 90;
    const overlap = t.unwrap<ExamRulesDTO>(await t.ex('put', `/rules/${draft.rulesId}`, { revision: gap.revision, content }));
    expect(overlap.problems.map((p) => p.code)).toEqual(['BAND_OVERLAP']);
    expectError(await t.ex('post', `/rules/${draft.rulesId}/submit`, { revision: overlap.revision }), 422, 'EXAM_RULES_INVALID');

    bands[0]!.from = 90.5;
    const ok = t.unwrap<ExamRulesDTO>(await t.ex('put', `/rules/${draft.rulesId}`, { revision: overlap.revision, content }));
    expect(ok.problems).toEqual([]);
  });

  it('EXM-CFG-03: the person who prepared the rules cannot approve them; someone else can, and only then are they put in use', async () => {
    const t = await examSchool();
    const draft = await t.draftRules();
    const sent = t.unwrap<ExamRulesDTO>(await t.ex('post', `/rules/${draft.rulesId}/submit`, { revision: draft.revision }));
    expectError(await t.ex('post', `/rules/${draft.rulesId}/approve`, { revision: sent.revision }), 403, 'SELF_APPROVAL_BLOCKED');
    expectError(await t.ex('post', `/rules/${draft.rulesId}/activate`, { revision: sent.revision }), 409, 'EXAM_RULES_NOT_EDITABLE');
    // While waiting, the draft cannot change; the approver can send it back with a note.
    expectError(await t.ex('put', `/rules/${draft.rulesId}`, { revision: sent.revision, content: rulesContentOf(sent) }), 409, 'EXAM_RULES_NOT_EDITABLE');
    const back = t.unwrap<ExamRulesDTO>(await t.ex('post', `/rules/${draft.rulesId}/send-back`, { revision: sent.revision, note: 'Fill in who checked these with the board.' }, t.approver.agent));
    expect(back).toMatchObject({ status: 'DRAFT', sentBackNote: 'Fill in who checked these with the board.' });

    const content = { ...rulesContentOf(back), checkedBy: 'R. Sharma', checkedOn: '2026-04-10' };
    const checked = t.unwrap<ExamRulesDTO>(await t.ex('put', `/rules/${draft.rulesId}`, { revision: back.revision, content }));
    expect(checked.needsBoardCheck).toBe(false);
    const active = await t.approveRules(checked);
    expect(active).toMatchObject({ status: 'ACTIVE', versionNumber: 1, approvedBy: t.approver.userId, sentBackNote: null });

    const overview = t.unwrap<ExamRulesOverviewDTO>(await t.ex('get', `/rules?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`));
    expect(overview.active?.rulesId).toBe(draft.rulesId);
    expect(overview.working).toBeNull();
    const actions = (await AuditEvent.find({ tenantId: t.tenantId, entityId: draft.rulesId }).lean()).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['exam_rules.draft_created', 'exam_rules.submitted', 'exam_rules.sent_back', 'exam_rules.approved', 'exam_rules.activated']));
    expect(await OutboxEvent.countDocuments({ tenantId: t.tenantId, type: 'exam.rules.activated' })).toBe(1);
  });

  it('EXM-CFG-04: rules in use cannot be edited; a new version is a copy, and putting it in use keeps the old one for history', async () => {
    const t = await examSchool();
    const v1 = await t.activeRules();
    expectError(await t.ex('put', `/rules/${v1.rulesId}`, { revision: v1.revision, content: rulesContentOf(v1) }), 409, 'EXAM_RULES_NOT_EDITABLE');
    expectError(await t.ex('delete', `/rules/${v1.rulesId}`), 409, 'EXAM_RULES_NOT_EDITABLE');

    const exam = await t.newExam();
    expect(exam).toMatchObject({ rulesId: v1.rulesId, rulesVersion: 1 });

    const copy = t.unwrap<ExamRulesDTO>(await t.ex('post', '/rules', { ...t.scope, from: 'COPY', copyFromRulesId: v1.rulesId }), 201);
    expect(copy).toMatchObject({ status: 'DRAFT', versionNumber: 0 });
    expectError(await t.ex('post', '/rules', { ...t.scope, from: 'BLANK' }), 409, 'EXAM_RULES_DRAFT_EXISTS');
    const content = rulesContentOf(copy);
    content.classes[0]!.subjects[0]!.passPercent = 40;
    const saved = t.unwrap<ExamRulesDTO>(await t.ex('put', `/rules/${copy.rulesId}`, { revision: copy.revision, content }));
    const v2 = await t.approveRules(saved);
    expect(v2).toMatchObject({ status: 'ACTIVE', versionNumber: 2 });
    expect((await ExamRules.findOne({ _id: v1.rulesId, tenantId: t.tenantId }).lean())!.status).toBe('RETIRED');
    // The exam made with version 1 keeps version 1.
    expect(t.unwrap<ExamDTO>(await t.ex('get', `/${exam.examId}`))).toMatchObject({ rulesId: v1.rulesId, rulesVersion: 1 });
  });

  it('EXM-CFG-05: copying last session’s rules brings the rules only, matched to this session’s classes, with no marks or exams', async () => {
    const t = await examSchool();
    const old = await createSession(t.agent, [t.ref.pin(t.moh.locationId)], { name: 'Academic Year 2025-26', code: '2025-26', startDate: '2025-04-01', endDate: '2026-03-31' });
    const [oldClass] = await addClasses(t.agent, old.academicSessionId, t.moh.locationId, [t.ref.classId.G08!]);
    await offer(t.agent, oldClass!.classOfferingId, [t.subjectIds.MATH, t.subjectIds.SCI]);
    const oldScope = { locationId: t.moh.locationId, academicSessionId: old.academicSessionId };
    const oldRules = await t.approveRules(await t.draftRules('THEORY_PRACTICAL_70_30', [oldClass!.classOfferingId], oldScope));
    await forceStatus(t.tenantId, old.academicSessionId, 'CLOSED');

    const overview = t.unwrap<ExamRulesOverviewDTO>(await t.ex('get', `/rules?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`));
    expect(overview.lastSession).toEqual({ rulesId: oldRules.rulesId, sessionName: 'Academic Year 2025-26' });
    const copy = t.unwrap<ExamRulesDTO>(await t.ex('post', '/rules', { ...t.scope, from: 'COPY', copyFromRulesId: oldRules.rulesId }), 201);
    expect(copy).toMatchObject({ status: 'DRAFT', versionNumber: 0, academicSessionId: t.sessionId });
    expect(copy.classes[0]!.classOfferingIds).toEqual([t.classOfferingId]);
    expect(copy.classes[0]!.subjects[0]!.parts.map((p) => p.key)).toEqual(['TH', 'PR']);
    expect(t.unwrap<ExamDTO[]>(await t.ex('get', `?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`))).toEqual([]);
    expect(await ExamCandidate.countDocuments({ tenantId: t.tenantId })).toBe(0);
  });

  it('Try It shows every step, and a student who does not take a subject is not applicable, never 0 (EXM-PLN-01)', async () => {
    const t = await examSchool();
    const rules = await t.draftRules();
    const samples = t.unwrap<ExamSimulationDTO>(await t.ex('post', `/rules/${rules.rulesId}/simulate`, { classOfferingId: t.classOfferingId, subjectId: t.subjectIds.MATH }));
    expect(samples.students.map((s) => `${s.label}:${s.result.state}:${s.result.percent}`)).toEqual(['Scored:RESULT:75.00', 'Zero:RESULT:0.00', 'Blank:INCOMPLETE:null', 'Absent:INCOMPLETE:null', 'Exempt:RESULT:75.00']);
    expect(samples.students[0]!.result).toMatchObject({ total: '75', outOf: '100', grade: 'B1', outcome: 'PASS' });
    expect(samples.students[0]!.result.steps.length).toBeGreaterThan(1);

    const typed = t.unwrap<ExamSimulationDTO>(await t.ex('post', `/rules/${rules.rulesId}/simulate`, { classOfferingId: t.classOfferingId, subjectId: t.subjectIds.HIN, students: [{ label: 'Not taking Hindi', cells: { W: 'NA', INT: 'NA' } }, { label: 'Just passes', cells: { W: '26.5', INT: '6.5' } }] }));
    expect(typed.students[0]!.result).toMatchObject({ state: 'NOT_APPLICABLE', outcome: 'NOT_APPLICABLE', total: null, percent: null });
    expect(typed.students[1]!.result).toMatchObject({ total: '33', percent: '33.00', grade: 'D', outcome: 'PASS' });
  });
});

describe('Report card layouts', () => {
  it('starts from a starter, shows or hides blocks, is approved by someone else, and changes only as a new version', async () => {
    const t = await examSchool();
    const layout = t.unwrap<ExamLayoutDTO>(await t.ex('post', '/layouts', { ...t.scope, starter: 'MARKS_REPORT' }), 201);
    expect(layout).toMatchObject({ status: 'DRAFT', versionNumber: 1, name: 'Marks report' });
    expect(layout.blocks).toMatchObject({ marksTable: true, gradeKey: true, outcome: true });
    const { name, blocks, title, signatures, footerText } = layout;
    const saved = t.unwrap<ExamLayoutDTO>(await t.ex('put', `/layouts/${layout.layoutId}`, { revision: layout.revision, name, title, signatures, footerText, blocks: { ...blocks, gradeKey: false, outcome: false } }));
    expect(saved.blocks).toMatchObject({ gradeKey: false, outcome: false });
    const preview = t.unwrap<ExamLayoutPreviewDTO>(await t.ex('get', `/layouts/${layout.layoutId}/preview`));
    expect(preview.sample).toMatchObject({ studentName: 'Sample Student', outcome: '' });

    expectError(await t.ex('post', `/layouts/${layout.layoutId}/approve`, { revision: saved.revision }), 403, 'SELF_APPROVAL_BLOCKED');
    await t.activeRules();
    expectError(await t.ex('post', '', t.examBody({ layoutId: layout.layoutId })), 409, 'EXAM_LAYOUT_NOT_APPROVED');
    const approved = t.unwrap<ExamLayoutDTO>(await t.ex('post', `/layouts/${layout.layoutId}/approve`, { revision: saved.revision }, t.approver.agent));
    expect(approved).toMatchObject({ status: 'APPROVED', approvedBy: t.approver.userId });
    expectError(await t.ex('put', `/layouts/${layout.layoutId}`, { revision: approved.revision, name, title, signatures, footerText, blocks }), 409, 'EXAM_LAYOUT_NOT_EDITABLE');
    expect((await t.newExam({ layoutId: layout.layoutId })).layoutId).toBe(layout.layoutId);

    const v2 = t.unwrap<ExamLayoutDTO>(await t.ex('post', `/layouts/${layout.layoutId}/new-version`), 201);
    expect(v2).toMatchObject({ status: 'DRAFT', versionNumber: 2, familyId: layout.familyId });
    expectError(await t.ex('post', `/layouts/${layout.layoutId}/new-version`), 409, 'EXAM_LAYOUT_NOT_EDITABLE');
    t.unwrap(await t.ex('post', `/layouts/${v2.layoutId}/approve`, { revision: v2.revision }, t.approver.agent));
    const list = t.unwrap<ExamLayoutDTO[]>(await t.ex('get', `/layouts?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`));
    expect(list.map((l) => `${l.versionNumber}:${l.status}`).sort()).toEqual(['1:RETIRED', '2:APPROVED']);
  });
});

describe('Exams and Student Lists', () => {
  it('an exam needs rules in use; it pins the rules version and makes one paper per subject part that needs a sitting', async () => {
    const t = await examSchool();
    expectError(await t.ex('post', '', t.examBody()), 409, 'NO_ACTIVE_EXAM_RULES');
    await t.activeRules();
    expectError(await t.ex('post', '', t.examBody({ startDate: '2027-03-30', endDate: '2027-04-02', marksDueDate: '2027-04-05' })), 400, 'VALIDATION_FAILED');
    const exam = await t.newExam();
    expect(exam).toMatchObject({ status: 'DRAFT', rulesVersion: 1, paperCount: 4, classNames: { [t.classOfferingId]: expect.any(String) } });
    const sheet = await t.dateSheet(exam.examId);
    expect(sheet.sittings.map((s) => `${s.partKey}:${s.durationMinutes}:${s.date}`)).toEqual(Array(4).fill('W:60:null'));
    expect(sheet.noSittingParts).toHaveLength(4);
    expect(sheet.canPublish).toBe(false);
    expect(sheet.hard.every((c) => c.code === 'NO_DATE')).toBe(true);
    expect(await OutboxEvent.countDocuments({ tenantId: t.tenantId, type: 'exam.created' })).toBe(1);

    // Only Maths: the other papers go (they had no date yet).
    const narrowed = t.unwrap<ExamDTO>(await t.ex('patch', `/${exam.examId}`, { revision: exam.revision, subjectIds: [t.subjectIds.MATH] }));
    expect(narrowed.paperCount).toBe(1);
    const cancelled = t.unwrap<ExamDTO>(await t.ex('post', `/${exam.examId}/cancel`, { reason: 'Moved to next month' }));
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'Moved to next month' });
    expectError(await t.ex('patch', `/${exam.examId}`, { revision: cancelled.revision, name: 'Again' }), 409, 'EXAM_NOT_EDITABLE');
  });

  it('EXM-PLN-01: the Student List shows each student’s subjects; a student who does not take an elective sits no paper in it', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    const list = await t.studentList(exam.examId, 'A');
    expect(list).toMatchObject({ state: 'NOT_CONFIRMED', label: '8-A', counts: { students: 3, notTaking: 0 } });
    const taking = (row: ExamStudentRowDTO, code: 'HIN' | 'ENG' | 'MATH') => row.subjects.find((s) => s.subjectId === t.subjectIds[code])!.taking;
    const rowOf = (id: string) => list.rows.find((r) => r.studentId === id)!;
    expect([t.studentsA[0], t.studentsA[1], t.studentsA[2]].map((id) => `${taking(rowOf(id!), 'MATH')}/${taking(rowOf(id!), 'HIN')}/${taking(rowOf(id!), 'ENG')}`)).toEqual(['true/true/true', 'true/true/false', 'true/false/false']);
    const sheet = await t.dateSheet(exam.examId);
    expect(t.paperOf(sheet, 'MATH').students).toBe(5);
    expect(t.paperOf(sheet, 'HIN').students).toBe(2);
    expect(t.paperOf(sheet, 'ENG').students).toBe(1);

    // Not taking this exam needs a reason, and takes the student off every paper.
    t.unwrap(await t.ex('post', `/${exam.examId}/students/confirm`, { sectionId: t.sections.A, rosterHash: list.rosterHash }));
    expectError(await t.ex('patch', `/${exam.examId}/students/${t.studentsA[1]}`, { notTaking: true }), 400, 'VALIDATION_FAILED');
    const off = t.unwrap<ExamStudentRowDTO>(await t.ex('patch', `/${exam.examId}/students/${t.studentsA[1]}`, { notTaking: true, notTakingReason: 'Away for a national sports meet' }));
    expect(off).toMatchObject({ notTaking: true, notTakingReason: 'Away for a national sports meet' });
    expect(t.paperOf(await t.dateSheet(exam.examId), 'HIN').students).toBe(1);
  });

  it('EXM-PLN-02: a student who joins after the list is confirmed shows as "List changed" until someone accepts the change', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    const first = await t.studentList(exam.examId, 'A');
    expectError(await t.ex('post', `/${exam.examId}/students/confirm`, { sectionId: t.sections.A, rosterHash: 'not-what-you-saw' }), 409, 'EXAM_LIST_CHANGED');
    const confirmed = t.unwrap<{ state: string }>(await t.ex('post', `/${exam.examId}/students/confirm`, { sectionId: t.sections.A, rosterHash: first.rosterHash }));
    expect(confirmed.state).toBe('CONFIRMED');

    const joiner = (await addStudent(t, { sectionId: t.sections.A })).student.studentId as string;
    const changed = await t.studentList(exam.examId, 'A');
    expect(changed.state).toBe('LIST_CHANGED');
    expect(changed.rows.find((r) => r.studentId === joiner)).toMatchObject({ change: 'JOINED' });
    expect(changed.counts.changed).toBe(1);
    // The confirmed list still decides who sits until the change is accepted.
    expect(t.paperOf(await t.dateSheet(exam.examId), 'MATH').students).toBe(5);
    expectError(await t.ex('post', `/${exam.examId}/students/confirm`, { sectionId: t.sections.A, rosterHash: changed.rosterHash }), 409, 'EXAM_NOT_EDITABLE');
    expectError(await t.ex('post', `/${exam.examId}/students/accept-changes`, { sectionId: t.sections.A, rosterHash: first.rosterHash }), 409, 'EXAM_LIST_CHANGED');
    const accepted = t.unwrap<{ state: string; rows: ExamStudentRowDTO[] }>(await t.ex('post', `/${exam.examId}/students/accept-changes`, { sectionId: t.sections.A, rosterHash: changed.rosterHash }));
    expect(accepted.state).toBe('CONFIRMED');
    expect(accepted.rows.map((r) => r.change)).toEqual([null, null, null, null]);
    expect(t.paperOf(await t.dateSheet(exam.examId), 'MATH').students).toBe(6);
  });

  it('EXM-PLN-03: low attendance is flagged for review and never takes the student off the list', async () => {
    const t = await examSchool();
    const draft = await t.agent.put(`${API}/attendance/policies/draft`).send({ ...t.scope, ...attendanceRules({ minDaysForShortage: 1 }) });
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    t.unwrap(await t.agent.post(`${API}/attendance/policies/${draft.body.data.policyId}/publish`).send({ effectiveFrom: t.start, revision: draft.body.data.revision }));
    const reg = t.unwrap<{ registerId: string; revision: number; rosterHash: string }>(await t.agent.post(`${API}/attendance/registers/resolve`).send({ kind: 'DAILY', date: today(), sectionOfferingId: t.sections.A }));
    const submitted = await t.agent.post(`${API}/attendance/registers/${reg.registerId}/submit`).set('Idempotency-Key', `exam-att-${Date.now()}`).send({ expectedRevision: reg.revision, rosterHash: reg.rosterHash, marks: [{ studentId: t.studentsA[2], status: 'ABSENT' }], reason: 'Typed in from the paper register' });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);

    await t.activeRules();
    const exam = await t.newExam();
    const list = await t.studentList(exam.examId, 'A');
    const low = list.rows.find((r) => r.studentId === t.studentsA[2])!;
    expect(low.attendance).toMatchObject({ percent: 0, review: true });
    expect(low.attendance!.message).toMatch(/never stops the student/);
    expect(low.notTaking).toBe(false);
    expect(list.rows.find((r) => r.studentId === t.studentsA[0])!.attendance).toMatchObject({ review: false });
    expect(list.counts).toMatchObject({ students: 3, attentionReview: 1 });
    expect(t.paperOf(await t.dateSheet(exam.examId), 'MATH').students).toBe(5);
  });

  it('extra time and its private note: the note needs the private-notes permission to be written or seen', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    expectError(await t.ex('patch', `/${exam.examId}/students/${t.studentsA[0]}`, { extraTimeMinutes: 20 }), 409, 'EXAM_LIST_NOT_CONFIRMED');
    await t.confirmLists(exam.examId);
    const row = t.unwrap<ExamStudentRowDTO>(await t.ex('patch', `/${exam.examId}/students/${t.studentsA[0]}`, { extraTimeMinutes: 20, extraTimeNote: 'Writer allowed: injured hand' }));
    expect(row).toMatchObject({ extraTimeMinutes: 20, extraTimeNote: 'Writer allowed: injured hand' });
    const audit = await AuditEvent.findOne({ tenantId: t.tenantId, action: 'exam_candidate.updated' }).lean();
    expect(JSON.stringify(audit)).not.toContain('injured');

    const office = await loginAs(t, 'STAFF', t.approverEmployee);
    t.unwrap(await t.agent.put(`${API}/exams/access/${office.userId}`).send({ bundles: ['EXAM_OFFICE'] }));
    const seen = t.unwrap<{ rows: ExamStudentRowDTO[] }>(await t.ex('get', `/${exam.examId}/students?sectionId=${t.sections.A}`, {}, office.agent));
    expect(seen.rows.find((r) => r.studentId === t.studentsA[0])).toMatchObject({ extraTimeMinutes: 20, extraTimeNote: null });
    expectError(await t.ex('patch', `/${exam.examId}/students/${t.studentsA[0]}`, { extraTimeNote: 'Changed' }, office.agent), 403, 'FORBIDDEN');
    t.unwrap(await t.ex('patch', `/${exam.examId}/students/${t.studentsA[0]}`, { extraTimeMinutes: 30 }, office.agent));
  });
});

describe('Date sheet, seats, duties and hall tickets', () => {
  it('EXM-PLN-04: the same student in two electives at the same time is a hard clash and stops Publish', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    await placeAll(t, exam.examId);
    const clash = await t.placePaper(exam.examId, 'ENG', day(t, 2), '09:00', [t.rooms.B]);
    const twice = clash.hard.filter((c) => c.code === 'STUDENT_TWO_PAPERS');
    expect(twice).toHaveLength(1);
    expect(twice[0]!.studentIds).toEqual([t.studentsA[0]]);
    expect(twice[0]!.message).toMatch(/has .* and also /);
    expect(clash.canPublish).toBe(false);
    const refused = await t.ex('post', `/${exam.examId}/date-sheet/publish`);
    expectError(refused, 409, 'DATE_SHEET_CLASHES');
    expect(refused.body.error.details.clashes).toEqual([expect.objectContaining({ code: 'STUDENT_TWO_PAPERS' })]);

    const fixed = await t.placePaper(exam.examId, 'ENG', day(t, 2), '11:00', [t.rooms.A]);
    expect(fixed).toMatchObject({ hard: [], canPublish: true });
  });

  it('EXM-PLN-05: extra time makes a room busy longer, so the next paper in that room clashes', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    await placeAll(t, exam.examId);
    const sheet = await t.placePaper(exam.examId, 'SCI', day(t, 0), '10:00', [t.rooms.A, t.rooms.B]);
    expect(sheet.hard).toEqual([]);
    expect(sheet.warnings).toEqual([]);

    await t.confirmLists(exam.examId);
    t.unwrap(await t.ex('patch', `/${exam.examId}/students/${t.studentsA[2]}`, { extraTimeMinutes: 30 }));
    const after = await t.dateSheet(exam.examId);
    const room = after.hard.find((c) => c.code === 'ROOM_DOUBLE_BOOKED')!;
    expect(room.message).toMatch(/Room 101 is used by .*09:00–10:30.*counting extra time/);
    expect(after.hard.find((c) => c.code === 'STUDENT_TWO_PAPERS')!.message).toMatch(/counting extra time/);
    expectError(await t.ex('post', `/${exam.examId}/date-sheet/publish`), 409, 'DATE_SHEET_CLASHES');

    // A stale version of a paper is refused; moving Science to 10:30 clears it.
    const sci = t.paperOf(after, 'SCI');
    expectError(await t.ex('patch', `/${exam.examId}/papers/${sci.sittingId}`, { version: sci.version - 1, startTime: '10:30' }), 409, 'STALE_VERSION');
    const moved = t.unwrap<ExamDateSheetDTO>(await t.ex('patch', `/${exam.examId}/papers/${sci.sittingId}`, { version: sci.version, startTime: '10:30' }));
    expect(moved.hard).toEqual([]);
  });

  it('EXM-PLN-06: a teacher on duty in one room cannot be put in another room at the same time', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    await placeAll(t, exam.examId);
    await t.confirmLists(exam.examId);
    const slot = { date: day(t, 0), startTime: '09:00' };
    t.unwrap<ExamSlotDTO>(await t.ex('post', `/${exam.examId}/duties`, { ...slot, physicalSpaceId: t.rooms.A, employeeId: t.maths.employeeId }), 201);
    const refused = await t.ex('post', `/${exam.examId}/duties`, { ...slot, physicalSpaceId: t.rooms.B, employeeId: t.maths.employeeId });
    expectError(refused, 409, 'EXAM_DUTY_CLASH');
    expect(refused.body.error.message).toMatch(/already on duty in Room 101 from 09:00 to 10:00/);
    expectError(await t.ex('post', `/${exam.examId}/duties`, { ...slot, physicalSpaceId: t.rooms.C, employeeId: t.sci.employeeId }), 400, 'VALIDATION_FAILED');
    const both = t.unwrap<ExamSlotDTO>(await t.ex('post', `/${exam.examId}/duties`, { ...slot, physicalSpaceId: t.rooms.B, employeeId: t.sci.employeeId }), 201);
    expect(both.rooms.map((r) => r.duties.map((d) => d.employeeId))).toEqual([[t.maths.employeeId], [t.sci.employeeId]]);

    // Replacing a duty needs a reason and a free teacher.
    const dutyId = both.rooms[0]!.duties[0]!.dutyId;
    expectError(await t.ex('post', `/${exam.examId}/duties/${dutyId}/replace`, { employeeId: t.sci.employeeId, reason: 'Unwell' }), 409, 'EXAM_DUTY_CLASH');
    const replaced = t.unwrap<ExamSlotDTO>(await t.ex('post', `/${exam.examId}/duties/${dutyId}/replace`, { employeeId: t.approverEmployee.employeeId, reason: 'Unwell' }));
    expect(replaced.rooms[0]!.duties.map((d) => d.employeeId)).toEqual([t.approverEmployee.employeeId]);
  });

  it('EXM-PLN-07: publishing makes version 1; a change after publishing is a new version and version 1 stays as it was', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    await placeAll(t, exam.examId);
    await t.confirmLists(exam.examId);
    expectError(await t.ex('get', `/${exam.examId}/hall-tickets?sectionId=${t.sections.A}`), 409, 'DATE_SHEET_NOT_PUBLISHED');
    const v1 = t.unwrap<ExamDateSheetDTO>(await t.ex('post', `/${exam.examId}/date-sheet/publish`));
    expect(v1).toMatchObject({ publishedVersion: 1, changedSincePublish: false });
    expect(t.unwrap<ExamDTO>(await t.ex('get', `/${exam.examId}`)).status).toBe('PLANNED');
    // Publishing again with nothing changed makes no new version.
    expect(t.unwrap<ExamDateSheetDTO>(await t.ex('post', `/${exam.examId}/date-sheet/publish`)).publishedVersion).toBe(1);

    const moved = await t.placePaper(exam.examId, 'SCI', day(t, 3), '09:00', [t.rooms.A, t.rooms.B]);
    expect(moved.changedSincePublish).toBe(true);
    const v2 = t.unwrap<ExamDateSheetDTO>(await t.ex('post', `/${exam.examId}/date-sheet/publish`, { note: 'Science moved by a day' }));
    expect(v2.publishedVersion).toBe(2);
    const versions = t.unwrap<ExamDateSheetVersionDTO[]>(await t.ex('get', `/${exam.examId}/date-sheet/versions`));
    const sciIn = (v: ExamDateSheetVersionDTO) => v.papers.find((p) => p.subjectName === 'Science')!.date;
    expect(versions.map((v) => `${v.versionNumber}:${sciIn(v)}:${v.note}`)).toEqual([`2:${day(t, 3)}:Science moved by a day`, `1:${day(t, 1)}:null`]);
    expect(await OutboxEvent.countDocuments({ tenantId: t.tenantId, type: { $in: ['exam.datesheet.published', 'exam.datesheet.revised'] } })).toBe(2);

    const tickets = t.unwrap<ExamHallTicketsDTO>(await t.ex('get', `/${exam.examId}/hall-tickets?sectionId=${t.sections.A}`));
    expect(tickets.dateSheetVersion).toBe(2);
    expect(tickets.tickets[0]!.papers.find((p) => p.subjectName === 'Science')!.date).toBe(day(t, 3));
  });

  it('plans a whole exam: seats filled room by room, duties, hall tickets released, and the readiness list all green', async () => {
    const t = await examSchool();
    const campus = t.unwrap<ExamReadinessDTO>(await t.ex('get', `/readiness?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`));
    expect(campus.ready).toBe(false);
    expect(campus.items.find((i) => i.key === 'RULES')).toMatchObject({ ok: false, fix: { to: expect.stringContaining('/exams/rules') } });
    await t.activeRules();
    const exam = await t.newExam();
    // The planner's pick lists: open rooms at the campus with their seats, and the staff working there.
    const options = t.unwrap<ExamPlanningOptionsDTO>(await t.ex('get', `/${exam.examId}/options`));
    expect(options.rooms.map((r) => r.physicalSpaceId)).toEqual(expect.arrayContaining([t.rooms.A, t.rooms.B]));
    expect(options.staff.map((p) => p.employeeId)).toEqual(expect.arrayContaining([t.maths.employeeId, t.sci.employeeId]));
    await placeAll(t, exam.examId);
    expectError(await t.ex('post', `/${exam.examId}/seats/fill`, { date: day(t, 0), startTime: '09:00' }), 409, 'EXAM_LIST_NOT_CONFIRMED');
    await t.confirmLists(exam.examId);
    t.unwrap(await t.ex('post', `/${exam.examId}/date-sheet/publish`));

    for (const [date, time, rooms] of [[day(t, 0), '09:00', [t.rooms.A, t.rooms.B]], [day(t, 1), '09:00', [t.rooms.A, t.rooms.B]], [day(t, 2), '09:00', [t.rooms.A]], [day(t, 2), '11:00', [t.rooms.A]]] as const) {
      const filled = t.unwrap<ExamFillResultDTO>(await t.ex('post', `/${exam.examId}/seats/fill`, { date, startTime: time }));
      expect(filled.unseated).toBe(0);
      for (const room of rooms) t.unwrap(await t.ex('post', `/${exam.examId}/duties`, { date, startTime: time, physicalSpaceId: room, employeeId: room === t.rooms.A ? t.maths.employeeId : t.sci.employeeId }), 201);
    }
    const maths = t.unwrap<ExamSlotDTO>(await t.ex('get', `/${exam.examId}/slots?date=${day(t, 0)}&startTime=09:00`));
    expect(maths).toMatchObject({ students: 5, seated: 5, endTime: '10:00' });
    expect(maths.rooms.map((r) => r.seats.map((s) => s.seatNumber))).toEqual([[1, 2, 3, 4, 5], []]);

    // Pin a student to a seat: Fill Seats keeps it.
    const pinned = t.unwrap<ExamSlotDTO>(await t.ex('post', `/${exam.examId}/seats/pin`, { date: day(t, 0), startTime: '09:00', studentId: t.studentsB[0], physicalSpaceId: t.rooms.B, seatNumber: 7 }));
    expect(pinned.rooms[1]!.seats).toEqual([expect.objectContaining({ studentId: t.studentsB[0], seatNumber: 7, pinned: true })]);
    const refilled = t.unwrap<ExamFillResultDTO>(await t.ex('post', `/${exam.examId}/seats/fill`, { date: day(t, 0), startTime: '09:00' }));
    expect(refilled.slot.rooms[1]!.seats).toEqual([expect.objectContaining({ studentId: t.studentsB[0], seatNumber: 7 })]);

    const tickets = t.unwrap<ExamHallTicketsDTO>(await t.ex('get', `/${exam.examId}/hall-tickets?sectionId=${t.sections.A}`));
    expect(tickets).toMatchObject({ sectionLabel: '8-A', dateSheetVersion: 1, releasedAt: null });
    const first = tickets.tickets.find((x) => x.studentId === t.studentsA[0])!;
    expect(first.papers.map((p) => `${p.subjectName} ${p.date} ${p.startTime}-${p.endTime} ${p.room} #${p.seatNumber !== null}`)).toEqual([
      `Mathematics ${day(t, 0)} 09:00-10:00 Room 101 #true`,
      `Science ${day(t, 1)} 09:00-10:00 Room 101 #true`,
      `Hindi ${day(t, 2)} 09:00-10:00 Room 101 #true`,
      `English ${day(t, 2)} 11:00-12:00 Room 101 #true`,
    ]);
    expect(tickets.tickets.find((x) => x.studentId === t.studentsA[2])!.papers).toHaveLength(2);

    const released = t.unwrap<ExamDTO>(await t.ex('post', `/${exam.examId}/hall-tickets/release`));
    expect(released.hallTicketsReleasedAt).not.toBeNull();
    const ready = t.unwrap<ExamReadinessDTO>(await t.ex('get', `/${exam.examId}/readiness`));
    expect(ready.items.filter((i) => !i.ok && i.severity === 'BLOCKER')).toEqual([]);
    expect(ready.ready).toBe(true);
  });

  it('a room used by an exam paper is listed when someone tries to archive it', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    await placeAll(t, exam.examId);
    const { findSpaceDependencies } = await import('../src/modules/spaces/dependencies');
    const found = await findSpaceDependencies({ tenantId: t.tenantId, physicalSpaceId: t.rooms.A });
    expect(found).toEqual(expect.arrayContaining([{ kind: 'EXAM', label: 'Exam papers of Unit Test 1 are planned in this room.', count: 4 }]));
  });
});

describe('Exam access and data', () => {
  it('EXM-SEC-01: a teacher can see the rules but not change or approve them; the Exam Office plans exams but cannot change rules', async () => {
    const t = await examSchool();
    const rules = await t.draftRules();
    const teacher = await loginAs(t, 'FACULTY', t.maths);
    t.unwrap(await t.ex('get', `/rules/${rules.rulesId}`, {}, teacher.agent));
    expectError(await t.ex('put', `/rules/${rules.rulesId}`, { revision: rules.revision, content: rulesContentOf(rules) }, teacher.agent), 403, 'FORBIDDEN');
    expectError(await t.ex('post', '/rules', { ...t.scope, from: 'BLANK' }, teacher.agent), 403, 'FORBIDDEN');
    expectError(await t.ex('post', `/rules/${rules.rulesId}/approve`, { revision: rules.revision }, teacher.agent), 403, 'FORBIDDEN');
    expectError(await t.ex('post', '', t.examBody(), teacher.agent), 403, 'FORBIDDEN');
    expectError(await t.ex('put', `/access/${teacher.userId}`, { bundles: ['EXAM_OFFICE'] }, teacher.agent), 403, 'FORBIDDEN');

    const office = await loginAs(t, 'STAFF', t.approverEmployee);
    t.unwrap(await t.agent.put(`${API}/exams/access/${office.userId}`).send({ bundles: ['EXAM_OFFICE'] }));
    // The access list shows every Staff and Faculty login, with or without an exam job.
    const people = t.unwrap<ExamAccessGrantDTO[]>(await t.agent.get(`${API}/exams/access`));
    expect(people.find((p) => p.userId === teacher.userId)).toMatchObject({ role: 'FACULTY', bundles: [] });
    expect(people.find((p) => p.userId === office.userId)).toMatchObject({ role: 'STAFF', bundles: ['EXAM_OFFICE'] });
    expect(people.some((p) => p.userId === t.ctx.userId)).toBe(false);
    // The planner's pick lists need exam planning: a teacher is refused before anything is looked up.
    expectError(await t.ex('get', `/${randomUUID()}/options`, {}, teacher.agent), 403, 'FORBIDDEN');
    expectError(await t.ex('put', `/rules/${rules.rulesId}`, { revision: rules.revision, content: rulesContentOf(rules) }, office.agent), 403, 'FORBIDDEN');
    await t.approveRules(rules);
    const exam = t.unwrap<ExamDTO>(await t.ex('post', '', t.examBody(), office.agent), 201);
    expect(exam.status).toBe('DRAFT');
    // A bundle is for Staff and Faculty logins only.
    expectError(await t.agent.put(`${API}/exams/access/${t.ctx.userId}`).send({ bundles: ['EXAM_OFFICE'] }), 400, 'VALIDATION_FAILED');
  });

  it('EXM-SEC-02: an exam at another campus or in another school is not found', async () => {
    const t = await examSchool();
    await t.activeRules();
    const exam = await t.newExam();
    const elsewhere = await loginAs(t, 'STAFF', await addActiveEmployee(t));
    t.unwrap(await t.agent.put(`${API}/exams/access/${elsewhere.userId}`).send({ bundles: ['EXAM_OFFICE'], locationIds: [t.chd.locationId] }));
    expectError(await t.ex('get', `/${exam.examId}`, {}, elsewhere.agent), 404, 'NOT_FOUND');
    expectError(await t.ex('get', `/${exam.examId}/date-sheet`, {}, elsewhere.agent), 404, 'NOT_FOUND');
    expectError(await t.ex('get', `?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`, {}, elsewhere.agent), 404, 'NOT_FOUND');

    const other = await staffSchool('Another School');
    expectError(await other.agent.get(`${API}/exams/${exam.examId}`), 404, 'NOT_FOUND');
    expectError(await other.agent.get(`${API}/exams/rules/${exam.rulesId}`), 404, 'NOT_FOUND');
    expectError(await other.agent.patch(`${API}/exams/${exam.examId}`).send({ revision: exam.revision, name: 'Taken over' }), 404, 'NOT_FOUND');
  });

  it('every stored field of the exam collections has a data class; reasons, private notes and incident notes are personal', () => {
    expectClassified(EXAM_DATA_CLASSIFICATION, {
      exam_rules: EXAM_MODELS.ExamRules, exam_report_layout: EXAM_MODELS.ExamLayout, exam: EXAM_MODELS.Exam, exam_sitting: EXAM_MODELS.ExamSitting, exam_date_sheet_version: EXAM_MODELS.ExamDateSheetVersion,
      exam_candidate: EXAM_MODELS.ExamCandidate, exam_seat: EXAM_MODELS.ExamSeat, exam_duty: EXAM_MODELS.ExamDuty, exam_access_grant: EXAM_MODELS.ExamGrant,
      exam_presence: EXAM_MODELS.ExamPresence, exam_incident: EXAM_MODELS.ExamIncident, exam_mark_sheet: EXAM_MODELS.ExamMarkSheet, exam_mark: EXAM_MODELS.ExamMark, exam_mark_history: EXAM_MODELS.ExamMarkHistory,
      exam_mark_sheet_snapshot: EXAM_MODELS.ExamSheetSnapshot,
      exam_result_run: EXAM_MODELS.ExamResultRun, exam_result: EXAM_MODELS.ExamResult, exam_grace: EXAM_MODELS.ExamGrace, exam_report_card: EXAM_MODELS.ExamReportCard,
      exam_release: EXAM_MODELS.ExamRelease, exam_hold: EXAM_MODELS.ExamHold, exam_correction: EXAM_MODELS.ExamCorrection, exam_query: EXAM_MODELS.ExamQuery,
    });
    // Part 3: Exempt reasons, the class teacher's private notes and exam-day incident notes are personal.
    expect(EXAM_DATA_CLASSIFICATION.exam_mark.reason).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_mark.privateText).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_incident.note).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_candidate.extraTimeNote).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_candidate.notTakingReason).toBe('PERSONAL');
    // Part 5: results, report cards, hold reasons, corrections and parents' questions are personal.
    expect(EXAM_DATA_CLASSIFICATION.exam_result.subjects).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_report_card.content).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_hold.reason).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_correction.reason).toBe('PERSONAL');
    expect(EXAM_DATA_CLASSIFICATION.exam_query.message).toBe('PERSONAL');
  });
});
