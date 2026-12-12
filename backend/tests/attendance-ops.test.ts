import type { AttendanceAttentionDTO, AttendanceBulkResultDTO, CorrectionDTO, ExpectedRegistersDTO, LeaveRequestDTO, ParentAttendanceChildDTO, ParentAttendanceSummaryDTO, RegisterDTO } from '@shared';
import { describe, expect, it } from 'vitest';
import { attendanceService } from '../src/modules/attendance/attendanceService';
import { AttendanceAlert, AttendanceMark, AttendanceRegister, Correction, DailySummary, MarkHistory, Reminder } from '../src/modules/attendance/models';
import { AuditEvent } from '../src/modules/audit/audit.model';
import { OutboxEvent } from '../src/modules/spaces/space.models';
import { Override, TimetableVersion } from '../src/modules/timetable/models';
import { addStudent, attendanceParent, attendanceSchool, createUserAndLogin, expectError, ok, plusDays, staffWith, takeAttendance, useTestDatabase, weekdayOfDate, type AttendanceSchool } from './helpers';

useTestDatabase();

/** Module 9, Part 3 — operations, corrections, leave, parent reads and alerts. QA ids from the attendance PRD are in the titles. */

const q = (t: AttendanceSchool, date?: string) => `locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}${date ? `&date=${date}` : ''}`;
const attentionOf = async (t: AttendanceSchool, date?: string) => ok<AttendanceAttentionDTO>(await t.att('get', `/operations/attention?${q(t, date)}`));
const group = (a: AttendanceAttentionDTO, g: string) => a.groups.find((x) => x.group === g)!.rows;
const daily = (t: AttendanceSchool, date: string, section: 'A' | 'B' = 'A') => ({ kind: 'DAILY', date, sectionOfferingId: t.sections[section] });
const correct = (t: AttendanceSchool, agent: AttendanceSchool['agent'], reg: RegisterDTO, studentId: string, toStatus: string, note = 'Came in late, marked wrongly') => t.att('post', '/corrections', { registerId: reg.registerId, studentId, toStatus, note }, agent);
const events = (t: AttendanceSchool, type: string) => OutboxEvent.countDocuments({ tenantId: t.tenantId, type });

describe('Operations: expected, missing and reminders', () => {
  it('ATT-OPS-02: a register not in yet is Pending (before the due time) or Missing (after it); the students are never absent', async () => {
    const t = await attendanceSchool({ rules: { submitBy: '23:59' } });
    const today = ok<ExpectedRegistersDTO>(await t.att('get', `/registers/expected?${q(t)}`));
    // 8-A and 8-B have students; 8-C has none, so nothing is expected from it.
    expect(today.rows.map((r) => r.classLabel.slice(-1)).sort()).toEqual(['A', 'B']);
    expect(today.pulse).toEqual({ expected: 2, submitted: 0, pending: 2, missing: 0, exempt: 0 });
    expect(today.rows.find((r) => r.classLabel.endsWith('A'))).toMatchObject({ state: 'PENDING', dueBy: '23:59', studentCount: 3, teachers: [{ employeeId: t.classTeacher.employee.employeeId }] });

    await takeAttendance(t, { agent: t.classTeacher.agent, marks: [{ studentId: t.studentsA[0]!, status: 'ABSENT' }] });
    const a = await attentionOf(t);
    expect(a.pulse).toMatchObject({ expected: 2, submitted: 1, pending: 1, missing: 0 });
    // Yesterday was never submitted: both sections are Missing, newest first, with a reminder as the first action.
    const missing = group(a, 'MISSING');
    expect(missing.map((m) => [m.date, m.classLabel?.slice(-1)])).toEqual(expect.arrayContaining([[t.yesterday, 'A'], [t.yesterday, 'B']]));
    const a8 = missing.find((m) => m.date === t.yesterday && m.classLabel?.endsWith('A'))!;
    expect(a8).toMatchObject({ severity: 'ACTION', ageDays: 1, actions: ['SEND_REMINDER', 'OPEN_REGISTER', 'MARK_NOT_HELD'], who: expect.any(String) });
    expect(a8.impact).toContain('Nobody is counted absent');
    expect(await attendanceService.getDayStatus(t.ctx, t.studentsA[1]!, t.yesterday)).toMatchObject({ state: 'NOT_SUBMITTED', status: null });
    expect(await DailySummary.countDocuments({ tenantId: t.tenantId, date: t.yesterday })).toBe(0);
    // A teacher cannot read the admin's workspace.
    expectError(await t.att('get', `/operations/attention?${q(t)}`, {}, t.classTeacher.agent), 403, 'FORBIDDEN');
  });

  it('ATT-OPS-05: bulk reminders answer item by item, one reminder per register per day', async () => {
    const t = await attendanceSchool();
    await takeAttendance(t, { section: 'B' });
    const res = ok<AttendanceBulkResultDTO>(await t.att('post', '/operations/reminders', { items: [daily(t, t.yesterday), daily(t, t.yesterday), daily(t, t.day, 'B'), daily(t, plusDays(t.day, 1))] }));
    expect(res).toMatchObject({ done: 1, skipped: 3 });
    expect(res.items.map((i) => i.reason)).toEqual([null, 'Already reminded today.', 'Already submitted.', 'This day has not come yet.']);
    expect(res.message).toMatch(/^1 sent, 3 skipped/);
    expect(await Reminder.countDocuments({ tenantId: t.tenantId })).toBe(1);
    expect(await events(t, 'attendance.reminder.requested')).toBe(1);
    const row = group(await attentionOf(t), 'MISSING').find((m) => m.date === t.yesterday && m.classLabel?.endsWith('A'))!;
    expect(row.actions[0]).toBe('OPEN_REGISTER');
    expect(row.impact).toContain('Reminder sent today');
    // Too late for the teacher (past the back-date limit): no reminder, open the register instead.
    const old = ok<AttendanceBulkResultDTO>(await t.att('post', '/operations/reminders', { items: [daily(t, plusDays(t.day, -3))] }));
    expect(old.items[0]!.reason).toMatch(/Too late for the teacher/);
    expectError(await t.att('post', '/operations/reminders', { items: [daily(t, t.yesterday)] }, t.classTeacher.agent), 403, 'FORBIDDEN');
  });

  it('a class closed as not held stops being Missing, can be undone, and is refused once attendance is in', async () => {
    const t = await attendanceSchool();
    const closed = await t.att('post', '/operations/not-held', { target: daily(t, t.yesterday, 'B'), reason: 'Class trip to the museum' });
    expect(closed.status, JSON.stringify(closed.body)).toBe(201);
    expectError(await t.att('post', '/operations/not-held', { target: daily(t, t.yesterday, 'B'), reason: 'Again' }), 409, 'CONFLICT');
    const onDay = async () => group(await attentionOf(t, t.yesterday), 'MISSING').filter((m) => m.date === t.yesterday);
    expect((await onDay()).map((m) => m.classLabel?.slice(-1))).toEqual(['A']);
    const day = ok<ExpectedRegistersDTO>(await t.att('get', `/registers/expected?${q(t, t.yesterday)}`));
    expect(day.rows.find((r) => r.classLabel.endsWith('B'))).toMatchObject({ state: 'EXEMPT', exemptReason: 'Not held: Class trip to the museum', notHeldId: closed.body.data.notHeldId });
    expect(day.pulse).toMatchObject({ expected: 2, exempt: 1, missing: 1 });
    expect((await t.att('delete', `/operations/not-held/${closed.body.data.notHeldId}`)).status).toBe(204);
    expect(await onDay()).toHaveLength(2);
    await takeAttendance(t, { date: t.yesterday });
    expectError(await t.att('post', '/operations/not-held', { target: daily(t, t.yesterday), reason: 'Too late' }), 409, 'ALREADY_SUBMITTED');
  });

  it('ATT-OPS-03 / ATT-NOT-03: a cancelled lesson is not needed, gets no reminder, no register and no alert', async () => {
    const t = await attendanceSchool({ mode: 'PERIOD', timetable: true, rules: { submitBy: '00:00' } });
    // One-day changes are refused for past days, so the cancellation is written as the timetable would have stored it.
    const version = (await TimetableVersion.findOne({ _id: t.versionId, tenantId: t.tenantId }).lean())!;
    await Override.create({ tenantId: t.tenantId, schoolId: version.schoolId, planId: t.planId, versionId: t.versionId, entryId: t.lessons.yesterdaySci, date: t.yesterday, weekday: weekdayOfDate(t.yesterday), type: 'CLASS_CANCELLED', reason: 'Exam hall setup' });
    const day = ok<ExpectedRegistersDTO>(await t.att('get', `/registers/expected?${q(t, t.yesterday)}`));
    expect(day.rows.map((r) => [r.subjectName, r.state])).toEqual([['Mathematics', 'MISSING'], ['Science', 'EXEMPT']]);
    expect(day.rows[1]!.exemptReason).toContain('Exam hall setup');
    const res = ok<AttendanceBulkResultDTO>(await t.att('post', '/operations/reminders', { items: [{ kind: 'PERIOD', date: t.yesterday, timetableEntryId: t.lessons.yesterdaySci }] }));
    expect(res.items[0]).toMatchObject({ ok: false, reason: 'The lesson is cancelled, so there is nothing to mark.' });
    expect(group(await attentionOf(t, t.yesterday), 'MISSING').filter((m) => m.date === t.yesterday).map((m) => m.cause)).toEqual([expect.stringMatching(/^Mathematics/)]);
    expect(await AttendanceRegister.countDocuments({ tenantId: t.tenantId })).toBe(0);
    expect(await AttendanceAlert.countDocuments({ tenantId: t.tenantId })).toBe(0);
  });

  it('the class list changing after submit shows under "Class list changed", naming who joined', async () => {
    const t = await attendanceSchool();
    await takeAttendance(t, { date: t.yesterday });
    await addStudent(t, { sectionId: t.sections.A, admissionDate: t.start });
    const rows = group(await attentionOf(t), 'ROSTER_CHANGED');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ severity: 'INFO', date: t.yesterday, actions: ['OPEN_REGISTER'] });
    expect(rows[0]!.impact).toMatch(/^Joined: Kid\d+ Learner \(no mark for this day\)\.$/);
  });
});

describe('Corrections', () => {
  it('ATT-LC-02: a correction keeps the original mark, writes a new revision and rebuilds the day', async () => {
    const t = await attendanceSchool();
    const reg = await takeAttendance(t, { agent: t.classTeacher.agent, date: t.yesterday, marks: [{ studentId: t.studentsA[0]!, status: 'ABSENT' }] });
    const asked = await correct(t, t.classTeacher.agent, reg, t.studentsA[0]!, 'PRESENT');
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const pending = asked.body.data as CorrectionDTO;
    // Not the same day, so it waits for someone else.
    expect(pending).toMatchObject({ status: 'PENDING', fromStatus: 'ABSENT', toStatus: 'PRESENT', selfApproved: false, canWithdraw: true, canDecide: false, source: 'REQUEST' });
    expect(await DailySummary.findOne({ tenantId: t.tenantId, studentId: t.studentsA[0], date: t.yesterday }).lean()).toMatchObject({ status: 'ABSENT' });
    expectError(await correct(t, t.agent, reg, t.studentsA[0]!, 'LATE'), 409, 'CORRECTION_PENDING');
    expectError(await t.att('post', `/corrections/${pending.correctionId}/approve`, {}, t.classTeacher.agent), 403, 'FORBIDDEN');

    const done = ok<CorrectionDTO>(await t.att('post', `/corrections/${pending.correctionId}/approve`, { message: 'Checked with the gate register' }));
    expect(done).toMatchObject({ status: 'APPROVED', decisionNote: 'Checked with the gate register', history: [{ revision: 1, status: 'ABSENT', source: 'SUBMIT' }, { revision: 2, status: 'PRESENT', source: 'CORRECTION' }] });
    expect(await AttendanceMark.findOne({ tenantId: t.tenantId, studentId: t.studentsA[0], registerId: reg.registerId }).lean()).toMatchObject({ status: 'PRESENT', revision: 2 });
    expect(await MarkHistory.countDocuments({ tenantId: t.tenantId, studentId: t.studentsA[0] })).toBe(2);
    expect(await DailySummary.findOne({ tenantId: t.tenantId, studentId: t.studentsA[0], date: t.yesterday }).lean()).toMatchObject({ status: 'PRESENT', attended: 1 });
    expect((await AttendanceRegister.findOne({ tenantId: t.tenantId, _id: reg.registerId }).lean())!.counts).toMatchObject({ PRESENT: 3, ABSENT: 0 });
    const audit = await AuditEvent.findOne({ tenantId: t.tenantId, action: 'attendance_correction.approved' }).lean();
    expect(audit!.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'markStatus', from: 'ABSENT', to: 'PRESENT' })]));
    expect((await t.att('get', `/corrections?mine=true`, {}, t.classTeacher.agent)).body.data[0]).toMatchObject({ status: 'APPROVED' });
  });

  it('ATT-LC-03 / ATT-LC-04: a rejection changes nothing; nobody approves their own request; the requester may withdraw', async () => {
    const t = await attendanceSchool();
    const reg = await takeAttendance(t, { date: t.yesterday });
    const mine = ok<CorrectionDTO>(await correct(t, t.agent, reg, t.studentsA[1]!, 'LATE'), 201);
    expect(mine.canDecide).toBe(false);
    const own = await t.att('post', `/corrections/${mine.correctionId}/approve`);
    expectError(own, 403, 'SELF_APPROVAL_BLOCKED');
    const other = await createUserAndLogin(t.tenantId, 'SCHOOL_ADMIN');
    expectError(await t.att('post', `/corrections/${mine.correctionId}/reject`, {}, other.agent), 400, 'VALIDATION_FAILED');
    expect(ok<CorrectionDTO>(await t.att('post', `/corrections/${mine.correctionId}/reject`, { message: 'The gate register says on time' }, other.agent))).toMatchObject({ status: 'REJECTED', decisionNote: 'The gate register says on time' });
    expect(await AttendanceMark.findOne({ tenantId: t.tenantId, studentId: t.studentsA[1], registerId: reg.registerId }).lean()).toMatchObject({ status: 'PRESENT', revision: 1 });
    expect(await MarkHistory.countDocuments({ tenantId: t.tenantId, studentId: t.studentsA[1] })).toBe(1);
    expectError(await t.att('post', `/corrections/${mine.correctionId}/approve`, {}, other.agent), 409, 'REQUEST_DECIDED');

    const again = ok<CorrectionDTO>(await correct(t, t.agent, reg, t.studentsA[1]!, 'LATE'), 201);
    expectError(await t.att('post', `/corrections/${again.correctionId}/withdraw`, {}, other.agent), 404, 'NOT_FOUND');
    expect(ok<CorrectionDTO>(await t.att('post', `/corrections/${again.correctionId}/withdraw`)).status).toBe('WITHDRAWN');
    // A finance Approver gets no attendance approvals.
    const approver = await staffWith(t, ['APPROVER']);
    expectError(await t.att('get', '/corrections', {}, approver.agent), 403, 'FORBIDDEN');
  });

  it('ATT-LC-01: a locked register changes only through a correction; a draft is changed on the register instead', async () => {
    const t = await attendanceSchool();
    const old = await takeAttendance(t, { date: plusDays(t.day, -5) });
    expect((await t.att('get', `/registers/${old.registerId}`)).body.data.status).toBe('LOCKED');
    const c = ok<CorrectionDTO>(await correct(t, t.agent, old, t.studentsA[2]!, 'HALF_DAY'), 201);
    const other = await createUserAndLogin(t.tenantId, 'SCHOOL_ADMIN');
    expect(ok<CorrectionDTO>(await t.att('post', `/corrections/${c.correctionId}/approve`, {}, other.agent)).status).toBe('APPROVED');
    expect((await AttendanceRegister.findOne({ tenantId: t.tenantId, _id: old.registerId }).lean())).toMatchObject({ status: 'LOCKED', counts: { PRESENT: 2, HALF_DAY: 1 } });
    expect(await DailySummary.findOne({ tenantId: t.tenantId, studentId: t.studentsA[2], date: plusDays(t.day, -5) }).lean()).toMatchObject({ status: 'HALF_DAY', attended: 0.5 });

    const draft = ok<RegisterDTO>(await t.att('post', '/registers/resolve', daily(t, t.day), t.classTeacher.agent));
    expectError(await correct(t, t.classTeacher.agent, draft, t.studentsA[0]!, 'ABSENT'), 409, 'REGISTER_NOT_SUBMITTED');
    expectError(await correct(t, t.mathsLogin.agent, old, t.studentsA[0]!, 'ABSENT'), 403, 'NOT_AUTHORIZED');
  });
});

describe('Parent alerts', () => {
  it('ATT-NOT-01: one alert per absent student per day, not one per lesson', async () => {
    const t = await attendanceSchool({ mode: 'PERIOD', timetable: true });
    const absent = [{ studentId: t.studentsA[0]!, status: 'ABSENT' }];
    await takeAttendance(t, { agent: t.mathsLogin.agent, entryId: t.lessons.todayMaths, marks: absent });
    await takeAttendance(t, { agent: t.sciLogin.agent, entryId: t.lessons.todaySci, marks: [...absent, { studentId: t.studentsA[1]!, status: 'LATE' }] });
    expect(await AttendanceAlert.find({ tenantId: t.tenantId }).lean()).toEqual([expect.objectContaining({ studentId: t.studentsA[0], status: 'QUEUED', markStatus: 'ABSENT', sendAfter: '10:30' })]);
    expect(await events(t, 'attendance.alert.queued')).toBe(1);
    expect(group(await attentionOf(t), 'ALERTS')).toEqual([expect.objectContaining({ severity: 'INFO', studentId: t.studentsA[0] })]);
    // An earlier day submitted late is decided, but not sent.
    await takeAttendance(t, { entryId: t.lessons.yesterdayMaths, date: t.yesterday, marks: absent });
    expect(await AttendanceAlert.findOne({ tenantId: t.tenantId, date: t.yesterday }).lean()).toMatchObject({ status: 'SUPPRESSED', reason: 'OLD_DAY' });
    expect(await events(t, 'attendance.alert.queued')).toBe(1);
  });

  it('ATT-NOT-02 / ATT-NOT-04: a draft or missing register sends nothing; a same-day fix of an absence sends one correction', async () => {
    const t = await attendanceSchool();
    const draft = ok<RegisterDTO>(await t.att('post', '/registers/resolve', daily(t, t.day), t.classTeacher.agent));
    ok(await t.att('put', `/registers/${draft.registerId}/draft`, { expectedRevision: draft.revision, exceptions: [{ studentId: t.studentsA[0], status: 'ABSENT' }] }, t.classTeacher.agent));
    expect(await AttendanceAlert.countDocuments({ tenantId: t.tenantId })).toBe(0);

    // The submit opens the same register (now at the draft's revision).
    const reg = await takeAttendance(t, { agent: t.classTeacher.agent, marks: [{ studentId: t.studentsA[0]!, status: 'ABSENT' }] });
    expect(reg.registerId).toBe(draft.registerId);
    expect(await events(t, 'attendance.alert.queued')).toBe(1);
    // Same day, same teacher, rules allow it: approved at once, and the parent hears once that it was a mistake.
    const fixed = ok<CorrectionDTO>(await correct(t, t.classTeacher.agent, reg, t.studentsA[0]!, 'PRESENT'), 201);
    expect(fixed).toMatchObject({ status: 'APPROVED', selfApproved: true });
    expect(await AttendanceAlert.findOne({ tenantId: t.tenantId, studentId: t.studentsA[0] }).lean()).toMatchObject({ status: 'CORRECTED' });
    expect(await events(t, 'attendance.alert.corrected')).toBe(1);
    ok(await correct(t, t.classTeacher.agent, reg, t.studentsA[1]!, 'LATE'), 201);
    expect(await events(t, 'attendance.alert.corrected')).toBe(1);
    expect(await AttendanceAlert.countDocuments({ tenantId: t.tenantId })).toBe(1);
  });
});

describe('Leave', () => {
  it('ATT-LC-05 / ATT-LC-06: a parent asks for leave; No-School Days are skipped; the admin approves some days; overlaps are refused', async () => {
    const t = await attendanceSchool();
    const p = await attendanceParent(t);
    const holiday = plusDays(t.day, 1);
    expect((await t.att('post', '/no-school-days', { ...t.scope, from: holiday, name: 'Gurpurab' })).status).toBe(201);
    const to = plusDays(t.day, 3);
    const preview = ok<{ schoolDays: string[]; skipped: { date: string; reason: string }[] }>(await t.att('get', `/parents/me/children/${p.studentId}/leave-days?fromDate=${t.day}&toDate=${to}`, {}, p.agent));
    expect(preview.schoolDays).toEqual([t.day, plusDays(t.day, 2), to]);
    expect(preview.skipped).toEqual([{ date: holiday, reason: 'No-School Day: Gurpurab.' }]);

    const made = await t.att('post', `/parents/me/children/${p.studentId}/leave`, { fromDate: t.day, toDate: to, category: 'PERSONAL', note: 'Family wedding' }, p.agent);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const leave = made.body.data as LeaveRequestDTO;
    expect(leave).toMatchObject({ status: 'PENDING', requestedDates: preview.schoolDays, canWithdraw: true });
    expectError(await t.att('post', `/parents/me/children/${p.studentId}/leave`, { fromDate: to, toDate: to, category: 'PERSONAL' }, p.agent), 409, 'LEAVE_OVERLAP');
    expect(group(await attentionOf(t), 'LEAVE')).toEqual([expect.objectContaining({ actions: ['REVIEW_LEAVE'], leaveRequestId: leave.leaveRequestId })]);

    expectError(await t.att('post', `/leave/${leave.leaveRequestId}/approve`, { dates: [holiday] }), 400, 'VALIDATION_FAILED');
    const decided = ok<LeaveRequestDTO>(await t.att('post', `/leave/${leave.leaveRequestId}/approve`, { dates: [t.day, to], message: 'Approved except Wednesday' }));
    expect(decided).toMatchObject({ status: 'PARTLY_APPROVED', approvedDates: [t.day, to], reviewMessage: 'Approved except Wednesday' });
    expect(decided.days.map((d) => d.approved)).toEqual([true, false, true]);
    // Approved leave is a hint on the register, never a mark.
    const reg = ok<RegisterDTO>(await t.att('post', '/registers/resolve', daily(t, t.day), t.classTeacher.agent));
    expect(reg.roster.find((r) => r.studentId === p.studentId)!.badges).toContain('ON_LEAVE');
    expect(reg.exceptions).toEqual([]);
    expectError(await t.att('post', `/leave/${leave.leaveRequestId}/reject`, { message: 'No' }), 409, 'REQUEST_DECIDED');
    expect(ok<LeaveRequestDTO[]>(await t.att('get', `/parents/me/children/${p.studentId}/leave`, {}, p.agent))[0]).toMatchObject({ status: 'PARTLY_APPROVED', canWithdraw: false });
  });

  it('ATT-LC-07: approved leave never overwrites a submitted mark; it offers a one-click suggestion that writes a correction', async () => {
    const t = await attendanceSchool();
    const p = await attendanceParent(t);
    await takeAttendance(t, { agent: t.classTeacher.agent, date: t.yesterday, marks: [{ studentId: p.studentId, status: 'ABSENT' }] });
    const leave = ok<LeaveRequestDTO>(await t.att('post', `/parents/me/children/${p.studentId}/leave`, { fromDate: t.yesterday, toDate: t.yesterday, category: 'MEDICAL', note: 'Fever' }, p.agent), 201);
    const approved = ok<LeaveRequestDTO>(await t.att('post', `/leave/${leave.leaveRequestId}/approve`, {}));
    expect(approved.days[0]).toMatchObject({ approved: true, mark: 'ABSENT', suggestion: { toStatus: 'EXCUSED' } });
    expect(await AttendanceMark.findOne({ tenantId: t.tenantId, studentId: p.studentId }).lean()).toMatchObject({ status: 'ABSENT', revision: 1 });
    expect(group(await attentionOf(t), 'LEAVE')).toEqual([expect.objectContaining({ actions: ['APPLY_SUGGESTION', 'REVIEW_LEAVE'], date: t.yesterday, studentId: p.studentId })]);

    const applied = ok<LeaveRequestDTO>(await t.att('post', `/leave/${leave.leaveRequestId}/apply`, { date: t.yesterday }));
    expect(applied.days[0]).toMatchObject({ mark: 'EXCUSED', suggestion: null });
    expect(await AttendanceMark.findOne({ tenantId: t.tenantId, studentId: p.studentId }).lean()).toMatchObject({ status: 'EXCUSED', reason: 'MEDICAL', revision: 2 });
    expect(await Correction.findOne({ tenantId: t.tenantId, studentId: p.studentId }).lean()).toMatchObject({ source: 'LEAVE', status: 'APPROVED', requestedBy: expect.any(String), leaveRequestId: leave.leaveRequestId });
    // Excused is not counted by default: the day leaves the total.
    expect(await DailySummary.findOne({ tenantId: t.tenantId, studentId: p.studentId, date: t.yesterday }).lean()).toMatchObject({ status: 'EXCUSED', eligible: 0 });
    expect(group(await attentionOf(t), 'LEAVE')).toEqual([]);
    expectError(await t.att('post', `/leave/${leave.leaveRequestId}/apply`, { date: t.yesterday }), 400, 'VALIDATION_FAILED');
  });
});

describe('Parents', () => {
  it('ATT-PAR-01 / ATT-PAR-03: today waits for the school, then shows the mark; another child is a 404; staff are refused', async () => {
    const t = await attendanceSchool();
    const p = await attendanceParent(t);
    const before = ok<ParentAttendanceChildDTO[]>(await t.att('get', '/parents/me/children', {}, p.agent));
    expect(before).toEqual([expect.objectContaining({ studentId: p.studentId, classLabel: expect.stringMatching(/-A$/), today: { date: t.day, state: 'NOT_SUBMITTED', status: null, updatedAt: null } })]);
    const empty = ok<ParentAttendanceSummaryDTO>(await t.att('get', `/parents/me/children/${p.studentId}/summary`, {}, p.agent));
    expect(empty.stats).toMatchObject({ percent: null, text: 'No attendance yet' });
    expect(empty.calendar.find((d) => d.date === t.day)!.state).toBe('NOT_SUBMITTED');

    await takeAttendance(t, { agent: t.classTeacher.agent, marks: [{ studentId: p.studentId, status: 'LATE' }] });
    const after = ok<ParentAttendanceSummaryDTO>(await t.att('get', `/parents/me/children/${p.studentId}/summary`, {}, p.agent));
    expect(after.today).toMatchObject({ state: 'RECORDED', status: 'LATE', updatedAt: expect.any(String) });
    expect(after.stats).toMatchObject({ attended: 1, eligible: 1, percent: 100, text: 'Present on 1 of 1 school day' });

    for (const path of [`/parents/me/children/${t.studentsA[0]}/summary`, `/parents/me/children/${t.studentsA[0]}/leave`]) expectError(await t.att('get', path, {}, p.agent), 404, 'NOT_FOUND');
    expectError(await t.att('post', `/parents/me/children/${t.studentsA[0]}/leave`, { fromDate: t.day, toDate: t.day, category: 'OTHER' }, p.agent), 404, 'NOT_FOUND');
    for (const who of [t.agent, t.classTeacher.agent]) expectError(await t.att('get', '/parents/me/children', {}, who), 403, 'FORBIDDEN');
    expectError(await t.att('get', `/operations/attention?${q(t)}`, {}, p.agent), 403, 'FORBIDDEN');
  });

  it('ATT-PAR-02: parents see the reason as a category only, never the note; "Report An Error" becomes a correction request', async () => {
    const t = await attendanceSchool();
    const p = await attendanceParent(t);
    await takeAttendance(t, { agent: t.classTeacher.agent, marks: [{ studentId: p.studentId, status: 'ABSENT', reason: 'MEDICAL', note: 'fever and a cough' }] });
    const res = await t.att('get', `/parents/me/children/${p.studentId}/summary`, {}, p.agent);
    expect(res.body.data.calendar.find((d: { date: string }) => d.date === t.day)).toMatchObject({ state: 'ABSENT', reason: 'MEDICAL' });
    expect(JSON.stringify(res.body)).not.toContain('fever');

    expectError(await t.att('post', `/parents/me/children/${p.studentId}/disputes`, { date: t.yesterday, message: 'Was there' }, p.agent), 400, 'VALIDATION_FAILED');
    const raised = await t.att('post', `/parents/me/children/${p.studentId}/disputes`, { date: t.day, message: 'She was in school, I dropped her at 8:00' }, p.agent);
    expect(raised.status, JSON.stringify(raised.body)).toBe(201);
    expect(raised.body.data).toMatchObject({ status: 'OPEN', mark: 'ABSENT' });
    expectError(await t.att('post', `/parents/me/children/${p.studentId}/disputes`, { date: t.day, message: 'Again' }, p.agent), 409, 'CONFLICT');
    expect(group(await attentionOf(t), 'CORRECTIONS')).toEqual([expect.objectContaining({ actions: ['REVIEW_DISPUTE'], disputeId: raised.body.data.disputeId })]);
    // Accepting makes a correction request in the parent's name, so the admin may approve it.
    const accepted = ok<{ correction: CorrectionDTO }>(await t.att('post', `/disputes/${raised.body.data.disputeId}/accept`, { toStatus: 'PRESENT' }));
    expect(accepted.correction).toMatchObject({ status: 'PENDING', source: 'DISPUTE', canDecide: true });
    expect(ok<CorrectionDTO>(await t.att('post', `/corrections/${accepted.correction.correctionId}/approve`)).status).toBe('APPROVED');
    expect(ok<{ status: string; response: string }[]>(await t.att('get', `/parents/me/children/${p.studentId}/disputes`, {}, p.agent))[0]).toMatchObject({ status: 'ACCEPTED', mark: 'PRESENT' });
  });
});
