import type { ExamCorrectionDTO, ExamCorrectionImpactDTO, ExamDTO, ExamGraceDTO, ExamHoldDTO, ExamQueryDTO, ExamReleaseDTO, ExamReleasePreviewDTO, ExamReportCardBuildDTO, ExamReportCardDTO, ExamReportDTO, ExamResultExplainDTO, ExamResultRunDTO, ExamResultsReadinessDTO, ExamSheetSummaryDTO, ParentExamsDTO, ParentReportCardDTO, PromotionReadinessDTO } from '@shared';
import { describe, expect, it } from 'vitest';
import { AuditEvent } from '../src/modules/audit/audit.model';
import { ExamCorrection, ExamMark, ExamMarkHistory, ExamRelease, ExamReportCard, ExamResultRun } from '../src/modules/exams/models';
import { StudentEnrollment } from '../src/modules/students/student.models';
import { API, expectError, forceStatus, plusDays, resultsSchool, staffSchool, today, useTestDatabase, type ResultsSchool } from './helpers';

useTestDatabase();

/** Module 10, Part 5 — results, report cards, release, holds, corrections, supplementary exams, parents and promotion. */

describe('Working out results', () => {
  it('waits for every subject sheet, then works out each student from approved marks only; the same inputs make no new run (EXM-CALC-12)', async () => {
    const t = await resultsSchool();
    const [riya, sam, tara] = t.studentsA;
    // Nothing approved yet: refused, and the answer names the sheets.
    const early = await t.calculate(['A']);
    expectError(early, 409, 'EXAM_RESULTS_NOT_READY');
    expect(JSON.stringify(early.body.error.details)).toContain('8-A · Mathematics');
    expect((await t.readiness()).sections.find((s) => s.sectionOfferingId === t.sections.A)).toMatchObject({ step: 'MARKS', run: null });

    await t.approveSection('A', { [riya!]: ['64', '18'], [sam!]: ['20', '5'] });
    const [run] = t.unwrap<ExamResultRunDTO[]>(await t.calculate(['A']));
    expect(run).toMatchObject({ runNumber: 1, status: 'CALCULATED', outOfDate: false, replayed: false, counts: { students: 3, pass: 2, notMet: 1, incomplete: 0 } });
    const byId = new Map(run!.results.map((r) => [r.studentId, r]));
    expect(byId.get(riya!)).toMatchObject({ total: '82', outOf: '100', percent: '82.00', outcome: 'PASS', outcomeText: 'Pass' });
    expect(byId.get(sam!)).toMatchObject({ percent: '25.00', outcome: 'NOT_MET' });
    expect(byId.get(sam!)!.outcomeText).toContain('Not met');
    expect(byId.get(tara!)).toMatchObject({ percent: '75.00', outcome: 'PASS' });
    expect(t.unwrap<ExamDTO>(await t.ex('get', `/${t.examId}`)).status).toBe('RESULTS');

    // EXM-CALC-12: the same approved marks again give the same run back.
    const [again] = t.unwrap<ExamResultRunDTO[]>(await t.calculate(['A']));
    expect(again).toMatchObject({ runId: run!.runId, replayed: true });
    expect(await ExamResultRun.countDocuments({ tenantId: t.tenantId, examId: t.examId })).toBe(1);

    // "How was this worked out?" shows each step and the sheet it came from.
    const explain = t.unwrap<ExamResultExplainDTO>(await t.ex('get', `/student-results/${byId.get(riya!)!.resultId}/explain?subjectId=${t.subjectIds.MATH}`));
    expect(explain.subject.steps.map((s) => s.label)).toEqual(expect.arrayContaining(['Written', 'Internal', 'Total', 'Percentage']));
    expect(explain.sheets.map((s) => s.title)).toEqual(['8-A · Mathematics']);
  });

  it('EXM-REL-01: the person who worked results out may not approve them; someone else can', async () => {
    const t = await resultsSchool();
    await t.approveSection('A');
    const [run] = t.unwrap<ExamResultRunDTO[]>(await t.calculate(['A']));
    expect(run).toMatchObject({ canApprove: false });
    expectError(await t.approveRun(run!.runId, t.agent), 403, 'SELF_APPROVAL_BLOCKED');
    const runSeenBy = async (agent = t.agent) => t.unwrap<ExamResultsReadinessDTO>(await t.ex('get', `/${t.examId}/results/readiness`, undefined, agent)).sections[0]!.run;
    expect(await runSeenBy()).toMatchObject({ canApprove: false, whyNotApprove: expect.stringContaining('someone else') });
    expect(await runSeenBy(t.approver.agent)).toMatchObject({ canApprove: true, whyNotApprove: null });
    expect(t.unwrap<ExamResultRunDTO>(await t.approveRun(run!.runId))).toMatchObject({ status: 'APPROVED', approvedBy: expect.any(String) });
    expectError(await t.approveRun(run!.runId), 409, 'EXAM_DECISION_TAKEN');
    // The approver bundle cannot work results out or release them.
    expectError(await t.calculate(['A'], t.approver.agent), 403, 'FORBIDDEN');
    expect((await AuditEvent.find({ tenantId: t.tenantId, entityId: run!.runId }).lean<{ action: string }[]>()).map((a) => a.action)).toEqual(expect.arrayContaining(['exam_results.calculated', 'exam_results.approved']));
  });
});

describe('Report cards and release', () => {
  it('makes frozen report cards from the approved run, releases them once per key, and finishes the exam when everyone is out', async () => {
    const t = await resultsSchool();
    const runA = await t.readySection('A');
    const cards = t.unwrap<ExamReportCardDTO[]>(await t.ex('get', `/${t.examId}/report-cards?sectionId=${t.sections.A}`));
    expect(cards).toHaveLength(3);
    const card = cards[0]!;
    expect(card).toMatchObject({ versionNumber: 1, status: 'READY', current: false });
    expect(card.content).toMatchObject({ examName: 'Unit Test 1', remarks: 'Works hard and takes part in class.', assessmentNote: expect.any(String) });
    expect(card.content.coScholastic.map((c) => c.level.split(' ')[0])).toEqual(['A', 'B', 'A']);
    expect(JSON.stringify(card.content)).not.toMatch(/NOT_MET|PASS"/);
    // Building again changes nothing.
    expect(t.unwrap<ExamReportCardBuildDTO>(await t.buildCards(runA.runId))).toMatchObject({ built: 0, unchanged: 3, failed: [] });

    const preview = t.unwrap<ExamReleasePreviewDTO>(await t.ex('post', `/${t.examId}/release/preview`, { sectionIds: [t.sections.A] }));
    expect(preview).toMatchObject({ counts: { ready: 3, updates: 0, held: 0, blocked: 0 }, canRelease: true });
    expectError(await t.ex('post', `/${t.examId}/release`, { sectionIds: [t.sections.A] }), 400, 'IDEMPOTENCY_KEY_REQUIRED');

    // EXM-REL-03: a retry with the same key makes no second release.
    const first = t.unwrap<ExamReleaseDTO>(await t.release({ sectionIds: [t.sections.A] }, 'release-a'));
    expect(first).toMatchObject({ releaseNumber: 1, students: 3, updates: 0, replayed: false, examStatus: 'RESULTS' });
    const retry = t.unwrap<ExamReleaseDTO>(await t.release({ sectionIds: [t.sections.A] }, 'release-a'));
    expect(retry).toMatchObject({ releaseId: first.releaseId, replayed: true });
    expect(await ExamRelease.countDocuments({ tenantId: t.tenantId, examId: t.examId })).toBe(1);
    // Nothing new to release with another key.
    expectError(await t.release({ sectionIds: [t.sections.A] }, 'release-a-2'), 409, 'EXAM_RELEASE_BLOCKED');
    expect(await ExamReportCard.countDocuments({ tenantId: t.tenantId, examId: t.examId, current: true })).toBe(3);

    await t.publishAll('B');
    const ready = await t.readiness();
    expect(ready).toMatchObject({ examStatus: 'RELEASED', step: 'DONE', counts: { students: 5, released: 5, blocked: 0 } });
    expect(ready.rows).toEqual([]);
  });

  it('EXM-REL-02: a mark changed after approval (by a correction) makes the run out of date, and release is blocked until it is approved again', async () => {
    const t = await resultsSchool();
    const run = await t.readySection('A');
    const [riya] = t.studentsA;
    const sheetId = await t.sheetIdOf('A');
    // Simulate a change behind the run's back: the approved mark moves.
    await ExmMarkBump(t.tenantId, sheetId, riya!);
    const preview = t.unwrap<ExamReleasePreviewDTO>(await t.ex('post', `/${t.examId}/release/preview`, { sectionIds: [t.sections.A] }));
    expect(preview.canRelease).toBe(false);
    expect(preview.students.every((s) => s.state === 'BLOCKED')).toBe(true);
    expect(preview.students[0]!.reasons.join(' ')).toMatch(/out of date|work/i);
    expectError(await t.release({ sectionIds: [t.sections.A] }, 'blocked'), 409, 'EXAM_RELEASE_BLOCKED');
    const got = t.unwrap<ExamResultRunDTO>(await t.ex('get', `/result-runs/${run.runId}`));
    expect(got.outOfDate).toBe(true);
    expect((await t.readiness()).rows.map((r) => r.kind)).toContain('RESULT_OUT_OF_DATE');
  });
});

describe('Holds', () => {
  it('EXM-REL-04: a held student is left out of the release and the parent only sees "not released yet"', async () => {
    const t = await resultsSchool();
    const [riya, , tara] = t.studentsA;
    await t.readySection('A');
    const held = t.unwrap<ExamHoldDTO[]>(await t.ex('post', `/${t.examId}/holds`, { studentId: tara, reason: 'Library books not returned.' }));
    expect(held).toMatchObject([{ studentId: tara, reason: 'Library books not returned.' }]);
    expectError(await t.ex('post', `/${t.examId}/holds`, { studentId: tara, reason: 'Again' }), 409, 'CONFLICT');
    const preview = t.unwrap<ExamReleasePreviewDTO>(await t.ex('post', `/${t.examId}/release/preview`, { sectionIds: [t.sections.A] }));
    expect(preview).toMatchObject({ counts: { ready: 2, held: 1, blocked: 0 }, canRelease: true });
    expect(t.unwrap<ExamReleaseDTO>(await t.release({ sectionIds: [t.sections.A] }, 'with-hold'))).toMatchObject({ students: 2 });

    const parent = await t.parentOf(tara!);
    const view = t.unwrap<ParentExamsDTO>(await parent.agent.get(`${API}/exams/parents/me/children/${tara}`));
    expect(view.exams[0]!.results).toEqual({ state: 'NOT_RELEASED', cards: [] });
    const card = await ExamReportCard.findOne({ tenantId: t.tenantId, examId: t.examId, studentId: tara }).lean<{ _id: string }>();
    expectError(await parent.agent.get(`${API}/exams/parents/me/children/${tara}/report-cards/${card!._id}`), 404, 'NOT_FOUND');
    expect((await t.readiness()).rows.find((r) => r.kind === 'RELEASE_ON_HOLD')).toMatchObject({ blocking: false, studentId: tara });

    // Lifted: the card is ready to go out with the next release.
    t.unwrap(await t.ex('post', `/${t.examId}/holds/${tara}/lift`));
    const next = t.unwrap<ExamReleasePreviewDTO>(await t.ex('post', `/${t.examId}/release/preview`, { studentIds: [tara, riya] }));
    expect(next.counts).toMatchObject({ ready: 1, alreadyReleased: 1, held: 0 });
  });
});

describe('Grace marks', () => {
  it('EXM-COR-01: grace over the cap is refused; approved grace raises the total and the raw mark never changes', async () => {
    const t = await resultsSchool({ rules: (c) => void (c.grace = { allowed: true, capPerSubject: 5 }) });
    const [, sam] = t.studentsA;
    await t.approveSection('A', { [sam!]: ['26', '3'] });
    const [run] = t.unwrap<ExamResultRunDTO[]>(await t.calculate(['A']));
    expect(run!.results.find((r) => r.studentId === sam)).toMatchObject({ percent: '29.00', outcome: 'NOT_MET' });

    const grace = t.unwrap<ExamGraceDTO>(await t.ex('post', `/${t.examId}/grace`, { studentId: sam, subjectId: t.subjectIds.MATH, amount: 4, reason: 'Moderation after the board meeting.' }), 201);
    expect(grace).toMatchObject({ status: 'PENDING', amount: '4', before: { total: '29', outcome: 'NOT_MET' }, after: { total: '33', outcome: 'PASS' } });
    const over = await t.ex('post', `/${t.examId}/grace`, { studentId: sam, subjectId: t.subjectIds.MATH, amount: 2, reason: 'More' });
    expectError(over, 422, 'EXAM_GRACE_OVER_CAP');
    expect(over.body.error.message).toContain('at most 1 more');
    expectError(await t.ex('post', `/grace/${grace.graceId}/approve`, {}), 403, 'SELF_APPROVAL_BLOCKED');
    expect(t.unwrap<ExamGraceDTO>(await t.ex('post', `/grace/${grace.graceId}/approve`, {}, t.approver.agent))).toMatchObject({ status: 'APPROVED' });

    // The run is now out of date; worked out again, Sam passes with the grace shown, and the sheet still says 26 + 3.
    expect(t.unwrap<ExamResultRunDTO>(await t.ex('get', `/result-runs/${run!.runId}`)).outOfDate).toBe(true);
    const [again] = t.unwrap<ExamResultRunDTO[]>(await t.calculate(['A']));
    const samNow = again!.results.find((r) => r.studentId === sam)!;
    expect(samNow).toMatchObject({ total: '33', outcome: 'PASS', changed: true });
    expect(samNow.subjects[0]!.grace).toBe('4');
    const marks = await ExamMark.find({ tenantId: t.tenantId, studentId: sam, sheetId: await t.sheetIdOf('A') }).lean<{ partKey: string; value: number }[]>();
    expect(marks.map((m) => `${m.partKey}:${m.value}`).sort()).toEqual(['INT:300', 'W:2600']);
  });

  it('grace is refused when the rules do not allow it', async () => {
    const t = await resultsSchool();
    expectError(await t.ex('post', `/${t.examId}/grace`, { studentId: t.studentsA[0], subjectId: t.subjectIds.MATH, amount: 1, reason: 'Kindness' }), 409, 'EXAM_GRACE_NOT_ALLOWED');
  });
});

const correct = (t: ResultsSchool, sheetId: string, studentId: string, value: string, agent = t.agent) => t.ex('post', '/corrections', { sheetId, studentId, partKey: 'W', value, reason: 'Page 3 was not added.' }, agent);

describe('Corrections', () => {
  it('EXM-COR-02 / EXM-COR-03: a correction shows its effect, needs someone else, and the old card stays until the new one is released', async () => {
    const t = await resultsSchool();
    const [riya] = t.studentsA;
    await t.publishAll('A', { [riya!]: ['64', '18'] });
    const sheetId = await t.sheetIdOf('A');
    expectError(await correct(t, sheetId, riya!, '64'), 400, 'VALIDATION_FAILED');
    // What it would change, before anyone asks for it: nothing is saved, and approvers cannot start one.
    const change = { sheetId, studentId: riya, partKey: 'W', value: '70' };
    const effect = t.unwrap<ExamCorrectionImpactDTO>(await t.ex('post', '/corrections/preview', change));
    expect(effect).toMatchObject({ reportCard: 'WILL_UPDATE', before: { subjectTotal: '82' }, after: { subjectTotal: '88' } });
    expectError(await t.ex('post', '/corrections/preview', change, t.approver.agent), 403, 'FORBIDDEN');
    expect(await ExamCorrection.countDocuments({ tenantId: t.tenantId })).toBe(0);
    const asked = t.unwrap<ExamCorrectionDTO>(await correct(t, sheetId, riya!, '70'), 201);
    expect(asked.sectionOfferingId).toBe(t.sections.A);
    expect(asked).toMatchObject({ status: 'PENDING', from: '64', to: '70', partName: 'Written', impact: { reportCard: 'WILL_UPDATE', before: { subjectTotal: '82' }, after: { subjectTotal: '88' } } });
    expect(asked.impact.lines.join(' ')).toContain('82 → 88');
    expectError(await correct(t, sheetId, riya!, '71'), 409, 'CONFLICT');

    // EXM-COR-03: not by the person who asked for it.
    expectError(await t.ex('post', `/corrections/${asked.correctionId}/approve`, {}), 403, 'SELF_APPROVAL_BLOCKED');
    const done = t.unwrap<ExamCorrectionDTO>(await t.ex('post', `/corrections/${asked.correctionId}/approve`, {}, t.approver.agent));
    expect(done).toMatchObject({ status: 'APPROVED', runId: expect.any(String) });
    const history = await ExamMarkHistory.find({ tenantId: t.tenantId, sheetId, studentId: riya, partKey: 'W' }).sort({ version: 1 }).lean<{ source: string; value: number | null }[]>();
    expect(history.at(-1)).toMatchObject({ source: 'CORRECTION', value: 7000 });

    // A new version of the card is made at once, but the parent keeps seeing version 1 until it is released.
    const cards = await ExamReportCard.find({ tenantId: t.tenantId, examId: t.examId, studentId: riya }).sort({ versionNumber: 1 }).lean<{ _id: string; versionNumber: number; current: boolean; status: string }[]>();
    expect(cards.map((c) => `${c.versionNumber}:${c.status}:${c.current}`)).toEqual(['1:RELEASED:true', '2:READY:false']);
    const parent = await t.parentOf(riya!);
    const before = t.unwrap<ParentExamsDTO>(await parent.agent.get(`${API}/exams/parents/me/children/${riya}`));
    expect(before.exams[0]!.results.cards).toMatchObject([{ reportCardId: cards[0]!._id, versionNumber: 1 }]);

    const preview = t.unwrap<ExamReleasePreviewDTO>(await t.ex('post', `/${t.examId}/release/preview`, { sectionIds: [t.sections.A] }));
    expect(preview.counts).toMatchObject({ updates: 1, alreadyReleased: 2, blocked: 0 });
    expect(t.unwrap<ExamReleaseDTO>(await t.release({ sectionIds: [t.sections.A] }, 'update-riya'))).toMatchObject({ releaseNumber: 2, students: 1, updates: 1, message: 'Released 0 report cards and 1 update.' });
    const after = t.unwrap<ParentExamsDTO>(await parent.agent.get(`${API}/exams/parents/me/children/${riya}`));
    expect(after.exams[0]!.results.cards[0]).toMatchObject({ versionNumber: 2, current: true, updatedText: expect.stringMatching(/^Updated on /) });
    const newCard = t.unwrap<ParentReportCardDTO>(await parent.agent.get(`${API}/exams/parents/me/children/${riya}/report-cards/${cards[1]!._id}`));
    expect(newCard.content.subjects[0]).toMatchObject({ total: '88' });
    expect(newCard.subjects).toEqual([{ subjectId: t.subjectIds.MATH, name: 'Mathematics' }]);
  });

  it('a rejected correction changes nothing; only approved sheets can be corrected', async () => {
    const t = await resultsSchool();
    const [riya] = t.studentsA;
    expectError(await correct(t, await t.sheetIdOf('A'), riya!, '70'), 409, 'EXAM_CORRECTION_NOT_ALLOWED');
    await t.publishAll('A');
    const sheetId = await t.sheetIdOf('A');
    const asked = t.unwrap<ExamCorrectionDTO>(await correct(t, sheetId, riya!, '70'), 201);
    expectError(await t.ex('post', `/corrections/${asked.correctionId}/reject`, {}, t.approver.agent), 400, 'VALIDATION_FAILED');
    expect(t.unwrap<ExamCorrectionDTO>(await t.ex('post', `/corrections/${asked.correctionId}/reject`, { note: 'The paper says 60.' }, t.approver.agent))).toMatchObject({ status: 'REJECTED', note: 'The paper says 60.' });
    expect((await ExamMark.findOne({ tenantId: t.tenantId, sheetId, studentId: riya, partKey: 'W' }).lean<{ value: number }>())!.value).toBe(6000);
    expect(await ExamReportCard.countDocuments({ tenantId: t.tenantId, examId: t.examId, studentId: riya })).toBe(1);
  });
});

describe('Supplementary exams', () => {
  it('EXM-COR-04: a second attempt keeps both attempts and the first exam uses the better one, capped by the rules', async () => {
    const t = await resultsSchool({ rules: (c) => void (c.supplementary = { rule: 'BETTER', capPercent: 40 }) });
    const [, sam] = t.studentsA;
    await t.publishAll('A', { [sam!]: ['20', '5'] });
    const body = { students: [{ studentId: sam, subjectIds: [t.subjectIds.MATH] }], startDate: plusDays(today(), 3), endDate: plusDays(today(), 3), marksDueDate: plusDays(today(), 6) };
    // Not before every candidate is released or held.
    expectError(await t.ex('post', `/${t.examId}/supplementary`, body), 409, 'EXAM_SUPPLEMENTARY_NOT_ALLOWED');
    await t.publishAll('B');
    expectError(await t.ex('post', `/${t.examId}/supplementary`, { ...body, startDate: today(), endDate: today() }), 400, 'VALIDATION_FAILED');
    const supp = t.unwrap<ExamDTO>(await t.ex('post', `/${t.examId}/supplementary`, body), 201);
    expect(supp).toMatchObject({ status: 'DRAFT', name: 'Unit Test 1 (Supplementary)', supplementaryOf: { examId: t.examId }, supplementaryStudents: 1, layoutId: null });

    // Plan, sit and mark it: only Sam is on the list.
    const list = t.unwrap<{ rosterHash: string; rows: { studentId: string }[] }>(await t.ex('get', `/${supp.examId}/students?sectionId=${t.sections.A}`));
    expect(list.rows.map((r) => r.studentId)).toEqual([sam]);
    t.unwrap(await t.ex('post', `/${supp.examId}/students/confirm`, { sectionId: t.sections.A, rosterHash: list.rosterHash }));
    const paper = t.unwrap<{ sittings: { sittingId: string; version: number; subjectId: string }[] }>(await t.ex('get', `/${supp.examId}/date-sheet`)).sittings[0]!;
    t.unwrap(await t.ex('patch', `/${supp.examId}/papers/${paper.sittingId}`, { version: paper.version, date: body.startDate, startTime: '09:00', roomIds: [t.rooms.A] }));
    t.unwrap(await t.ex('post', `/${supp.examId}/date-sheet/publish`, {}));
    const planned = t.unwrap<ExamDTO>(await t.ex('get', `/${supp.examId}`));
    t.unwrap(await t.ex('post', `/${supp.examId}/open-marks`, { revision: planned.revision }));
    const [suppSheet] = t.unwrap<ExamSheetSummaryDTO[]>(await t.ex('get', `/${supp.examId}/mark-sheets`));
    expect(suppSheet).toMatchObject({ kind: 'SUBJECT' });
    const now = await t.sheet(suppSheet!.sheetId);
    expect(now.rows.map((r) => r.studentId)).toEqual([sam]);
    t.unwrap(await t.save(suppSheet!.sheetId, [[sam!, 'W', '60'], [sam!, 'INT', '15']]));
    t.unwrap(await t.submit(suppSheet!.sheetId));
    await t.approveSheet(suppSheet!.sheetId);

    // The first exam's section is out of date; worked out again, Sam's attempt counts, capped at 40%.
    expect((await t.readiness()).rows.map((r) => r.kind)).toContain('RESULT_OUT_OF_DATE');
    const [run] = t.unwrap<ExamResultRunDTO[]>(await t.calculate(['A']));
    const samNow = run!.results.find((r) => r.studentId === sam)!;
    expect(samNow).toMatchObject({ percent: '40.00', outcome: 'PASS', changed: true });
    expect(samNow.subjects[0]!.attempt).toMatch(/Supplementary/);
    // Both attempts are kept.
    expect(await ExamMark.countDocuments({ tenantId: t.tenantId, studentId: sam, partKey: 'W' })).toBe(2);
  });
});

describe('Parents', () => {
  it('EXM-PAR-01 / 02 / 03 / EXM-SEC-05: only their own child, only released cards, and the PDF checks the link again; fees never hide results', async () => {
    const t = await resultsSchool();
    const [riya, sam] = t.studentsA;
    await t.readySection('A');
    const parent = await t.parentOf(riya!);
    const child = (path = '') => parent.agent.get(`${API}/exams/parents/me/children/${riya}${path}`);
    const card = await ExamReportCard.findOne({ tenantId: t.tenantId, examId: t.examId, studentId: riya }).lean<{ _id: string }>();

    // EXM-PAR-02: made but not released.
    const notYet = t.unwrap<ParentExamsDTO>(await child());
    expect(notYet.exams[0]).toMatchObject({ name: 'Unit Test 1', results: { state: 'NOT_RELEASED', cards: [] } });
    expect(notYet.exams[0]!.dateSheet!.papers.map((p) => p.subjectName)).toEqual(['Mathematics']);
    expectError(await child(`/report-cards/${card!._id}`), 404, 'NOT_FOUND');
    expectError(await child(`/report-cards/${card!._id}/pdf`), 404, 'NOT_FOUND');

    // EXM-SEC-05: released with nothing paid — results never wait on fees.
    t.unwrap(await t.release({ sectionIds: [t.sections.A] }, 'parents'));
    const out = t.unwrap<ParentExamsDTO>(await child());
    expect(out.exams[0]!.results).toMatchObject({ state: 'RELEASED', cards: [{ reportCardId: card!._id, versionNumber: 1, current: true, updatedText: null }] });
    const pdf = await child(`/report-cards/${card!._id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['cache-control']).toBe('private, no-store');
    expect(pdf.headers['x-content-type-options']).toBe('nosniff');

    // EXM-PAR-01: a child who is not theirs is not found, even by a real card id.
    const samCard = await ExamReportCard.findOne({ tenantId: t.tenantId, examId: t.examId, studentId: sam }).lean<{ _id: string }>();
    expectError(await parent.agent.get(`${API}/exams/parents/me/children/${sam}`), 404, 'NOT_FOUND');
    expectError(await parent.agent.get(`${API}/exams/parents/me/children/${riya}/report-cards/${samCard!._id}`), 404, 'NOT_FOUND');
    // Staff routes stay closed to parents.
    expectError(await parent.agent.get(`${API}/exams/${t.examId}/results/readiness`), 403, 'FORBIDDEN');
    expectError(await parent.agent.get(`${API}/exams/report-cards/${card!._id}/pdf`), 403, 'FORBIDDEN');

    // EXM-PAR-03: access ended after the page was opened — the PDF asks again and is refused.
    t.unwrap(await t.agent.post(`${API}/guardian-links/${parent.linkId}/revoke-portal`));
    expect([401, 403, 404]).toContain((await child(`/report-cards/${card!._id}/pdf`)).status);
  });

  it('EXM-PAR-04: a parent query can raise a correction; the marks change only when someone else approves it', async () => {
    const t = await resultsSchool();
    const [riya] = t.studentsA;
    await t.publishAll('A');
    const parent = await t.parentOf(riya!);
    const card = await ExamReportCard.findOne({ tenantId: t.tenantId, examId: t.examId, studentId: riya }).lean<{ _id: string }>();
    const asked = t.unwrap<ExamQueryDTO>(await parent.agent.post(`${API}/exams/parents/me/children/${riya}/queries`).send({ reportCardId: card!._id, subjectId: t.subjectIds.MATH, category: 'MARKS_ADDED_WRONG', message: 'Page 3 of the paper was not added.' }), 201);
    expect(asked).toMatchObject({ status: 'OPEN', subjectName: 'Mathematics', sectionOfferingId: t.sections.A });
    const list = t.unwrap<ExamQueryDTO[]>(await t.ex('get', `/queries?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`));
    expect(list.map((q) => q.queryId)).toEqual([asked.queryId]);

    const sheetId = await t.sheetIdOf('A');
    const decided = t.unwrap<ExamQueryDTO>(await t.ex('post', `/queries/${asked.queryId}/decide`, { decision: 'CORRECTION', correction: { sheetId, studentId: riya, partKey: 'W', value: '66', reason: 'Page 3 adds 6 marks.' }, answer: 'You were right about page 3.' }));
    expect(decided).toMatchObject({ status: 'UNDER_REVIEW', correctionId: expect.any(String) });
    // The message waits with the correction: the parent reads nothing until someone has decided.
    expect(t.unwrap<ExamQueryDTO[]>(await parent.agent.get(`${API}/exams/parents/me/children/${riya}/queries`))[0]).toMatchObject({ status: 'UNDER_REVIEW', answer: null, correctionId: null });
    // Nothing changed yet.
    expect((await ExamMark.findOne({ tenantId: t.tenantId, sheetId, studentId: riya, partKey: 'W' }).lean<{ value: number }>())!.value).toBe(6000);
    t.unwrap(await t.ex('post', `/corrections/${decided.correctionId}/approve`, {}, t.approver.agent));
    const mine = t.unwrap<ExamQueryDTO[]>(await parent.agent.get(`${API}/exams/parents/me/children/${riya}/queries`));
    expect(mine[0]).toMatchObject({ status: 'DECIDED', decision: 'CORRECTED' });

    // No Change answers the parent and closes nothing else.
    const second = t.unwrap<ExamQueryDTO>(await parent.agent.post(`${API}/exams/parents/me/children/${riya}/queries`).send({ reportCardId: card!._id, category: 'GRADE_WRONG', message: 'The grade looks low.' }), 201);
    expect(t.unwrap<ExamQueryDTO>(await t.ex('post', `/queries/${second.queryId}/decide`, { decision: 'NO_CHANGE', answer: 'The grade follows the school bands.' }))).toMatchObject({ status: 'DECIDED', decision: 'NO_CHANGE', answer: 'The grade follows the school bands.' });
  });
});

describe('Scope and reports', () => {
  it('EXM-SEC-06: another school gets 404 for runs, cards and corrections; cancelling a released exam is refused', async () => {
    const t = await resultsSchool();
    const run = await t.publishAll('A');
    const card = await ExamReportCard.findOne({ tenantId: t.tenantId, examId: t.examId }).lean<{ _id: string }>();
    const other = await staffSchool('Another School');
    expectError(await other.agent.get(`${API}/exams/result-runs/${run.runId}`), 404, 'NOT_FOUND');
    expectError(await other.agent.get(`${API}/exams/report-cards/${card!._id}`), 404, 'NOT_FOUND');
    expectError(await other.agent.get(`${API}/exams/${t.examId}/results/readiness`), 404, 'NOT_FOUND');
    expectError(await other.agent.post(`${API}/exams/${t.examId}/release`).set('Idempotency-Key', 'x').send({ sectionIds: [t.sections.A] }), 404, 'NOT_FOUND');
    expectError(await t.ex('post', `/${t.examId}/cancel`, { reason: 'Wrong exam' }), 409, 'EXAM_NOT_EDITABLE');
  });

  it('the four reports: Draft until approved, "No results yet" instead of 0%, and CSV only with the export permission', async () => {
    const t = await resultsSchool();
    const q = `locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}&examId=${t.examId}`;
    const report = async (type: string, extra = '') => t.unwrap<ExamReportDTO>(await t.ex('get', `/reports/${type}?${q}${extra}`));
    expect(await report('result-analysis')).toMatchObject({ rows: [], empty: expect.stringMatching(/^No results yet/) });
    const progress = await report('marks-progress');
    expect(progress.rows).toHaveLength(6);
    expect(progress.notes[0]).toBe('0 of 6 sheets approved.');

    await t.approveSection('A', { [t.studentsA[1]!]: ['20', '5'] });
    t.unwrap(await t.calculate(['A']));
    const tab = await report('tabulation', `&sectionId=${t.sections.A}`);
    // In roll number order within the section.
    const rolls = tab.rows.map((r) => r.roll ?? '');
    expect(rolls).toEqual([...rolls].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
    expect(tab).toMatchObject({ draft: true, notes: ['Draft: some results are not approved or are out of date.'] });
    expect(tab.rows.map((r) => r.outcome).sort()).toEqual(['Not met', 'Pass', 'Pass']);
    const analysis = await report('result-analysis', `&sectionId=${t.sections.A}`);
    expect(analysis.rows[0]).toMatchObject({ what: 'Whole exam', students: '3', pass: '2 of 3 (66.7%)', notMet: '1 of 3 (33.3%)' });
    const register = await report('marks-register', `&sectionId=${t.sections.A}`);
    expect(register.draft).toBe(false);
    expect(register.rows[0]).toHaveProperty('name');

    const csv = await t.agent.get(`${API}/exams/reports/tabulation?${q}&sectionId=${t.sections.A}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\r\n')[0]).toContain('Roll');
    expect(await AuditEvent.countDocuments({ tenantId: t.tenantId, action: 'exam_report.exported' })).toBe(1);
    // The Exam Approver can read reports but not download them.
    expect((await t.approver.agent.get(`${API}/exams/reports/tabulation?${q}`)).status).toBe(200);
    expectError(await t.approver.agent.get(`${API}/exams/reports/tabulation?${q}&format=csv`), 403, 'FORBIDDEN');
  });
});

describe('Promotion (Module 4)', () => {
  it('EXM-PRO-01: a Not met year puts the student in Needs review with the exam reason; nobody is moved by it', async () => {
    const t = await resultsSchool({ rules: (c) => void (c.classes[0]!.combine = [{ key: 'T1', label: 'Term 1', weight: 100 }]), exam: { combineKey: 'T1' } });
    const [riya, sam] = t.studentsA;
    await t.publishAll('A', { [sam!]: ['20', '5'] });
    const next = (await t.agent.post(`${API}/academic-sessions/${t.sessionId}/clone`).send({ name: 'Academic Year 2027-28', code: '2027-28', startDate: '2027-04-01', endDate: '2028-03-31' }).expect(201)).body.data as { academicSessionId: string };
    await forceStatus(t.tenantId, next.academicSessionId, 'PUBLISHED');
    const enrollments = await StudentEnrollment.countDocuments({ tenantId: t.tenantId });
    const r = t.unwrap<PromotionReadinessDTO>(await t.agent.get(`${API}/promotions/readiness?fromSessionId=${t.sessionId}&toSessionId=${next.academicSessionId}&locationId=${t.scope.locationId}`));
    const rows = [...r.readyRows, ...r.reviewRows];
    const codes = (id: string) => rows.find((x) => x.studentId === id)!.reasons.map((x) => x.code);
    expect(codes(sam!)).toContain('EXAM_NOT_MET');
    expect(codes(riya!)).not.toContain('EXAM_NOT_MET');
    expect(rows.find((x) => x.studentId === sam)!.reasons.find((x) => x.code === 'EXAM_NOT_MET')).toMatchObject({ message: expect.stringMatching(/exam/i), examResult: { examId: t.examId, sectionOfferingId: t.sections.A } });
    expect(await StudentEnrollment.countDocuments({ tenantId: t.tenantId })).toBe(enrollments);
  });
});

/** Moves one approved Written mark by a mark, as if it had changed after the run (only a correction may do this through the API). */
async function ExmMarkBump(tenantId: string, sheetId: string, studentId: string) {
  await ExamMark.updateOne({ tenantId, sheetId, studentId, partKey: 'W' }, { $inc: { value: 100 } });
}
