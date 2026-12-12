import { ATTENDANCE_DATA_CLASSIFICATION, type AttendanceReadinessDTO, type AttendanceTodayDTO, type RegisterDTO, type SubmitResultDTO } from '@shared';
import { describe, expect, it } from 'vitest';
import { attendanceService } from '../src/modules/attendance/attendanceService';
import { AttendanceAlert, AttendanceGrant, AttendanceMark, AttendancePolicy, AttendanceRegister, Correction, DailySummary, Delegation, Dispute, LeaveRequest, MarkHistory, NoSchoolDay, NotHeld, Reminder } from '../src/modules/attendance/models';
import { AuditEvent } from '../src/modules/audit/audit.model';
import { OutboxEvent } from '../src/modules/spaces/space.models';
import { addActiveEmployee, addStudent, attendanceRules, attendanceSchool, createUserAndLogin, expectClassified, expectError, loginAs, plusDays, staffWith, useTestDatabase, type Agent, type AttendanceSchool } from './helpers';

useTestDatabase();

/** Module 9, Part 1 — Attendance Rules, registers, drafts and a safe Submit. QA ids from the attendance PRD are in the titles. */

let keySeq = 0;
const newKey = () => `att-${Date.now()}-${(keySeq += 1)}`;

const resolveDaily = (t: AttendanceSchool, agent: Agent, date = t.day, section: 'A' | 'B' = 'A') => t.att('post', '/registers/resolve', { kind: 'DAILY', date, sectionOfferingId: t.sections[section] }, agent);
const resolvePeriod = (t: AttendanceSchool, agent: Agent, entryId: string, date = t.day) => t.att('post', '/registers/resolve', { kind: 'PERIOD', date, timetableEntryId: entryId }, agent);

async function opened(res: { status: number; body: { data: RegisterDTO } }) {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
}

const submit = (t: AttendanceSchool, agent: Agent, reg: RegisterDTO, marks: { studentId: string; status: string; reason?: string }[] = [], key = newKey(), extra: Record<string, unknown> = {}) =>
  t.att('post', `/registers/${reg.registerId}/submit`, { expectedRevision: reg.revision, rosterHash: reg.rosterHash, marks, ...extra }, agent, { 'Idempotency-Key': key });

const ctxOf = (t: AttendanceSchool) => t.ctx;

describe('Attendance Rules and readiness', () => {
  it('publishes versions by start date: the old one ends the day before and a register keeps the rules it used', async () => {
    const t = await attendanceSchool();
    const first = (await opened(await resolveDaily(t, t.classTeacher.agent))).policyId;
    expect(first).toBe(t.policy.policyId);

    const backdated = await t.att('put', '/policies/draft', { ...t.scope, ...attendanceRules({ backDays: 2 }) });
    expect(backdated.status).toBe(200);
    const stale = await t.att('post', `/policies/${backdated.body.data.policyId}/publish`, { effectiveFrom: t.yesterday, revision: backdated.body.data.revision });
    expectError(stale, 400, 'VALIDATION_FAILED');
    const tomorrow = plusDays(t.day, 1);
    expect((await t.att('post', `/policies/${backdated.body.data.policyId}/publish`, { effectiveFrom: tomorrow, revision: backdated.body.data.revision + 5 })).body.error.code).toBe('REVISION_CONFLICT');
    expect((await t.att('post', `/policies/${backdated.body.data.policyId}/publish`, { effectiveFrom: tomorrow, revision: backdated.body.data.revision })).status).toBe(200);

    const rules = (await t.att('get', `/policies?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`)).body.data;
    expect(rules.versions.map((v: { versionNumber: number; effectiveTo: string | null }) => [v.versionNumber, v.effectiveTo])).toEqual([[2, null], [1, t.day]]);
    expect(rules.current.versionNumber).toBe(1);
    expect(rules.draft).toBeNull();
    expect((await AttendanceRegister.findOne({ tenantId: t.tenantId, registerKey: `D|${t.sections.A}|${t.day}` }).lean())!.policyId).toBe(first);
  });

  it('readiness names what is missing with a fix link; a teacher cannot change the rules', async () => {
    const t = await attendanceSchool({ mode: 'PERIOD' });
    const ready = (await t.att('get', `/readiness?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`)).body.data as AttendanceReadinessDTO;
    const item = (key: string) => ready.items.find((i) => i.key === key)!;
    expect(item('RULES').ok).toBe(true);
    expect(item('TIMETABLE')).toMatchObject({ ok: false, severity: 'BLOCKER', fix: { label: 'Go To Timetable' } });
    expect(item('CLASS_TEACHERS')).toMatchObject({ ok: false, severity: 'WARNING' });
    expect(item('CLASS_TEACHERS').message).toContain('2 sections have no class teacher');
    expect(ready.ready).toBe(false);
    expectError(await t.att('put', '/policies/draft', { ...t.scope, ...attendanceRules() }, t.classTeacher.agent), 403, 'FORBIDDEN');
  });

  it('No-School Days: a range is added once, and a day with submitted attendance is refused with the count', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    expect((await submit(t, t.classTeacher.agent, reg)).status).toBe(200);
    const refused = await t.att('post', '/no-school-days', { ...t.scope, from: t.yesterday, to: t.day, name: 'Storm' });
    expectError(refused, 409, 'NO_SCHOOL_DAY_HAS_REGISTERS');
    expect(refused.body.error.details).toMatchObject({ count: 1, dates: [t.day] });
    const tomorrow = plusDays(t.day, 1);
    const added = await t.att('post', '/no-school-days', { ...t.scope, from: tomorrow, to: plusDays(tomorrow, 2), name: 'Diwali' });
    expect(added.status).toBe(201);
    expect(added.body.data.added).toHaveLength(3);
    const again = await t.att('post', '/no-school-days', { ...t.scope, from: tomorrow, name: 'Diwali' });
    expect(again.body.data).toMatchObject({ added: [], skipped: [tomorrow] });
    expect((await t.att('delete', `/no-school-days/${added.body.data.added[0].noSchoolDayId}`)).status).toBe(204);
    expect(await NoSchoolDay.countDocuments({ tenantId: t.tenantId })).toBe(2);
  });
});

describe('Registers: open, draft and submit', () => {
  it('ATT-FAC-01: an all-present submit makes one register, a mark for everyone and nothing else', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    expect(reg).toMatchObject({ kind: 'DAILY', status: 'DRAFT', classLabel: expect.stringMatching(/-A$/), revision: 1, exceptions: [] });
    expect(reg.roster.map((r) => r.studentId).sort()).toEqual([...t.studentsA].sort());
    expect(reg.counts).toMatchObject({ PRESENT: 3, total: 3 });

    const res = await submit(t, t.classTeacher.agent, reg);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const done = res.body.data as SubmitResultDTO;
    expect(done).toMatchObject({ replayed: false, counts: { PRESENT: 3, ABSENT: 0, total: 3 }, submittedBy: { employeeId: t.classTeacher.employee.employeeId }, register: { status: 'SUBMITTED', markedFor: null } });
    expect(await AttendanceRegister.countDocuments({ tenantId: t.tenantId })).toBe(1);
    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId, status: 'PRESENT' })).toBe(3);
    expect(await MarkHistory.countDocuments({ tenantId: t.tenantId, source: 'SUBMIT', revision: 1 })).toBe(3);
    expect(await DailySummary.countDocuments({ tenantId: t.tenantId, status: 'PRESENT', eligible: 1, attended: 1 })).toBe(3);
    expect(await AuditEvent.countDocuments({ tenantId: t.tenantId, action: 'attendance_register.submitted' })).toBe(1);
    expect(await OutboxEvent.countDocuments({ tenantId: t.tenantId, type: 'attendance.register.submitted' })).toBe(1);
  });

  it('ATT-FAC-02: a retry with the same key makes no second register; another device gets ALREADY_SUBMITTED with the first one', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    const key = newKey();
    const absent = [{ studentId: t.studentsA[0]!, status: 'ABSENT', reason: 'MEDICAL' }];
    expect((await submit(t, t.classTeacher.agent, reg, absent, key)).status).toBe(200);
    const retry = await submit(t, t.classTeacher.agent, reg, absent, key);
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ replayed: true, counts: { PRESENT: 2, ABSENT: 1 } });
    const other = await submit(t, t.agent, reg, [], newKey());
    expectError(other, 409, 'ALREADY_SUBMITTED');
    expect(other.body.error.message).toMatch(/already submitted by .* at \d\d:\d\d/);
    expect(other.body.error.details.register).toMatchObject({ registerId: reg.registerId, counts: { ABSENT: 1 } });
    expect((await t.att('post', `/registers/${reg.registerId}/submit`, { expectedRevision: 1, rosterHash: reg.rosterHash, marks: [] }, t.classTeacher.agent)).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId })).toBe(3);
    // A second resolve returns the same register, never a new one.
    expect((await opened(await resolveDaily(t, t.classTeacher.agent))).registerId).toBe(reg.registerId);
  });

  it('ATT-SEC-01: two submits at once: one wins, the other gets the winner’s register', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    const [a, b] = await Promise.all([submit(t, t.classTeacher.agent, reg, [{ studentId: t.studentsA[1]!, status: 'LATE' }]), submit(t, t.agent, reg, [])]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.error.code).toBe('ALREADY_SUBMITTED');
    expect(await AttendanceRegister.countDocuments({ tenantId: t.tenantId, status: 'SUBMITTED' })).toBe(1);
    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId })).toBe(3);
    expect(await AuditEvent.countDocuments({ tenantId: t.tenantId, action: 'attendance_register.submitted' })).toBe(1);
  });

  it('ATT-FAC-03: a draft is not official: it saves exceptions only, changes no summary and is safe to repeat', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    const exceptions = [{ studentId: t.studentsA[0]!, status: 'ABSENT' }, { studentId: t.studentsA[1]!, status: 'PRESENT' }];
    const saved = await t.att('put', `/registers/${reg.registerId}/draft`, { expectedRevision: 1, exceptions }, t.classTeacher.agent);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data).toMatchObject({ revision: 2, status: 'DRAFT', exceptions: [{ studentId: t.studentsA[0], status: 'ABSENT' }], counts: { PRESENT: 2, ABSENT: 1 } });
    expect(saved.body.data.draftSavedAt).toBeTruthy();
    // The same save again (a network retry) is harmless; a different one from a stale screen is refused.
    expect((await t.att('put', `/registers/${reg.registerId}/draft`, { expectedRevision: 1, exceptions }, t.classTeacher.agent)).status).toBe(200);
    expectError(await t.att('put', `/registers/${reg.registerId}/draft`, { expectedRevision: 1, exceptions: [] }, t.classTeacher.agent), 409, 'REVISION_CONFLICT');
    expectError(await submit(t, t.classTeacher.agent, reg), 409, 'REVISION_CONFLICT');

    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId })).toBe(0);
    expect(await DailySummary.countDocuments({ tenantId: t.tenantId })).toBe(0);
    expect(await attendanceService.getDayStatus(ctxOf(t), t.studentsA[0]!, t.day)).toMatchObject({ state: 'NOT_SUBMITTED', status: null });
    expect((await opened(await resolveDaily(t, t.classTeacher.agent))).exceptions).toHaveLength(1);
  });

  it('ATT-OPS-01: a missing register is "Not submitted", never an absence', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    expect((await submit(t, t.classTeacher.agent, reg, [{ studentId: t.studentsA[2]!, status: 'ABSENT' }])).status).toBe(200);
    const ctx = ctxOf(t);
    expect(await attendanceService.getDayStatus(ctx, t.studentsA[2]!, t.day)).toMatchObject({ state: 'RECORDED', status: 'ABSENT', attended: 0 });
    // 8-B was never submitted: its students are not absent and have no summary.
    expect(await attendanceService.getDayStatus(ctx, t.studentsB[0]!, t.day)).toMatchObject({ state: 'NOT_SUBMITTED', status: null, attended: null });
    expect(await DailySummary.countDocuments({ tenantId: t.tenantId, studentId: { $in: t.studentsB } })).toBe(0);
    expect((await attendanceService.getStudentSummary(ctx, t.studentsB[0]!, t.start, t.day)).percent).toBeNull();
  });

  it('ATT-CALC-01: a student who joins today is on today’s roster (marked New today) and not on earlier days', async () => {
    const t = await attendanceSchool();
    const newcomer = (await addStudent(t, { sectionId: t.sections.A })).student.studentId;
    const before = await opened(await resolveDaily(t, t.classTeacher.agent, t.yesterday));
    expect(before.roster.map((r) => r.studentId)).not.toContain(newcomer);
    const now = await opened(await resolveDaily(t, t.classTeacher.agent));
    expect(now.roster.find((r) => r.studentId === newcomer)?.badges).toEqual(['NEW_TODAY']);
    expect(now.counts.total).toBe(4);
  });

  it('ATT-FAC-04: a submit built on an old roster is refused and names who was added', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    const added = await addStudent(t, { sectionId: t.sections.A });
    const stale = await submit(t, t.classTeacher.agent, reg);
    expectError(stale, 409, 'ROSTER_CHANGED');
    expect(stale.body.error.details.added).toEqual([{ studentId: added.student.studentId, fullName: expect.stringContaining('Learner') }]);
    expect(stale.body.error.details.removed).toEqual([]);
    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId })).toBe(0);
    const fresh = await opened(await resolveDaily(t, t.classTeacher.agent));
    expect(fresh.rosterHash).toBe(stale.body.error.details.rosterHash);
    expect((await submit(t, t.classTeacher.agent, fresh)).body.data.counts.total).toBe(4);
  });
});

describe('When and who', () => {
  it('ATT-CFG-01: a No-School Day or a closed weekday refuses attendance, even for a register opened earlier', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    expect((await t.att('post', '/no-school-days', { ...t.scope, from: t.day, name: 'Sports Day' })).status).toBe(201);
    const refused = await submit(t, t.classTeacher.agent, reg);
    expectError(refused, 422, 'NOT_A_SCHOOL_DAY');
    expect(refused.body.error.message).toContain('Sports Day');
    expectError(await resolveDaily(t, t.agent, t.day, 'B'), 422, 'NOT_A_SCHOOL_DAY');
    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId })).toBe(0);

    const t2 = await attendanceSchool({ rules: { schoolDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].filter((d) => d !== (['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const)[new Date(`${t.day}T00:00:00Z`).getUTCDay()]) } });
    expect((await resolveDaily(t2, t2.classTeacher.agent)).body.error.message).toContain('closed on this day of the week');
  });

  it('ATT-CFG-02: teachers mark up to the back-date limit; later needs the admin and a reason; the future is refused', async () => {
    const t = await attendanceSchool();
    expect((await submit(t, t.classTeacher.agent, await opened(await resolveDaily(t, t.classTeacher.agent, t.yesterday)))).status).toBe(200);
    const twoDaysAgo = plusDays(t.day, -2);
    expectError(await resolveDaily(t, t.classTeacher.agent, twoDaysAgo), 409, 'CUT_OFF_PASSED');
    expectError(await resolveDaily(t, t.classTeacher.agent, plusDays(t.day, 1)), 422, 'DATE_IN_FUTURE');

    const old = await opened(await resolveDaily(t, t.agent, twoDaysAgo));
    expect(old.canEdit).toBe(true);
    const noReason = await submit(t, t.agent, old);
    expectError(noReason, 400, 'VALIDATION_FAILED');
    expect(noReason.body.error.details.fields.reason).toMatch(/Say why/);
    const late = await submit(t, t.agent, old, [], newKey(), { reason: 'Paper register typed in' });
    expect(late.status, JSON.stringify(late.body)).toBe(200);
    expect(late.body.data.register).toMatchObject({ onBehalfReason: 'Paper register typed in', markedFor: { employeeId: t.classTeacher.employee.employeeId } });
  });

  it('ATT-LC-01: a register locks after the lock-after days and then refuses every edit', async () => {
    const t = await attendanceSchool();
    const old = await opened(await resolveDaily(t, t.agent, plusDays(t.day, -5)));
    expect((await submit(t, t.agent, old, [], newKey(), { reason: 'Late entry' })).status).toBe(200);
    const read = (await t.att('get', `/registers/${old.registerId}`)).body.data as RegisterDTO;
    expect(read).toMatchObject({ status: 'LOCKED', canEdit: false, readOnlyReason: expect.stringContaining('correction') });
    expectError(await t.att('put', `/registers/${old.registerId}/draft`, { expectedRevision: read.revision, exceptions: [] }), 409, 'REGISTER_LOCKED');
    expectError(await submit(t, t.agent, read, [], newKey(), { reason: 'Again' }), 409, 'ALREADY_SUBMITTED');
    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId })).toBe(3);
  });

  it('ATT-SEC-02: a teacher of another class gets 403; a section with no class teacher may be marked by its own teachers', async () => {
    const t = await attendanceSchool();
    const denied = await resolveDaily(t, t.mathsLogin.agent);
    expectError(denied, 403, 'NOT_AUTHORIZED');
    expect(denied.body.error.message).toContain('not the class teacher');
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    expectError(await submit(t, t.mathsLogin.agent, reg), 403, 'NOT_AUTHORIZED');
    expectError(await t.att('get', `/registers/${reg.registerId}`, {}, t.mathsLogin.agent), 403, 'NOT_AUTHORIZED');
    // 8-B has no class teacher, so its Maths teacher may take the roll call.
    expect((await submit(t, t.mathsLogin.agent, await opened(await resolveDaily(t, t.mathsLogin.agent, t.day, 'B')))).status).toBe(200);
  });

  it('ATT-SEC-03: another campus or another school is a 404', async () => {
    const t = await attendanceSchool();
    const reg = await opened(await resolveDaily(t, t.classTeacher.agent));
    const elsewhere = await loginAs(t, 'FACULTY', await addActiveEmployee(t, { primaryLocationId: t.chd.locationId }));
    expectError(await resolveDaily(t, elsewhere.agent), 404, 'NOT_FOUND');
    expectError(await t.att('get', `/registers/${reg.registerId}`, {}, elsewhere.agent), 404, 'NOT_FOUND');
    const other = await attendanceSchool();
    expectError(await t.att('post', '/registers/resolve', { kind: 'DAILY', date: t.day, sectionOfferingId: t.sections.A }, other.agent), 404, 'NOT_FOUND');
    expectError(await submit(t, other.agent, reg), 404, 'NOT_FOUND');
    expectError(await t.att('get', `/policies?locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`, {}, other.agent), 404, 'NOT_FOUND');
    expect(await AttendanceMark.countDocuments({ tenantId: other.tenantId })).toBe(0);
  });

  it('an admin can let another teacher mark a class for a day; the register says who marked for whom', async () => {
    const t = await attendanceSchool();
    const made = await t.att('post', '/delegations', { kind: 'DAILY', date: t.day, sectionOfferingId: t.sections.A, toEmployeeId: t.maths.employeeId, reason: 'Class teacher on leave' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const today = (await t.att('get', '/me/today', {}, t.mathsLogin.agent)).body.data as AttendanceTodayDTO;
    expect(today.items.find((i) => i.classLabel.endsWith('-A'))).toMatchObject({ isDelegated: true, studentCount: 3 });
    const done = await submit(t, t.mathsLogin.agent, await opened(await resolveDaily(t, t.mathsLogin.agent)));
    expect(done.body.data.register).toMatchObject({ submittedBy: { employeeId: t.maths.employeeId }, markedFor: { employeeId: t.classTeacher.employee.employeeId } });
    expect((await t.att('delete', `/delegations/${made.body.data.delegationId}`)).status).toBe(204);
    expect(await Delegation.countDocuments({ tenantId: t.tenantId, revokedAt: null })).toBe(0);
  });

  it('the Attendance Clerk bundle marks any class at the campus, and stops at once when it is taken away', async () => {
    const t = await attendanceSchool();
    const clerk = await staffWith(t, []);
    expectError(await resolveDaily(t, clerk.agent), 403, 'FORBIDDEN');
    expect((await t.agent.put(`/api/v1/attendance/access/${clerk.userId}`).send({ bundles: ['ATTENDANCE_CLERK'] })).status).toBe(200);
    expect((await submit(t, clerk.agent, await opened(await resolveDaily(t, clerk.agent)))).status).toBe(200);
    expect((await t.agent.put(`/api/v1/attendance/access/${clerk.userId}`).send({ bundles: [] })).status).toBe(200);
    expectError(await resolveDaily(t, clerk.agent, t.day, 'B'), 403, 'FORBIDDEN');
    expect(await AttendanceGrant.countDocuments({ tenantId: t.tenantId })).toBe(0);
  });
});

describe('A teacher’s day and the timetable', () => {
  it('Today lists the roll call of the teacher’s own section and follows it to Submitted', async () => {
    const t = await attendanceSchool();
    const read = async (agent: Agent) => (await t.att('get', '/me/today', {}, agent)).body.data as AttendanceTodayDTO;
    const before = await read(t.classTeacher.agent);
    expect(before.items).toHaveLength(1);
    expect(before.items[0]).toMatchObject({ kind: 'DAILY', studentCount: 3, state: expect.stringMatching(/READY|OVERDUE/) });
    expect(before.current?.target).toEqual({ kind: 'DAILY', date: t.day, sectionOfferingId: t.sections.A, timetableEntryId: null });
    expect(before.overdue.map((o) => o.date)).toEqual([t.yesterday]);
    await submit(t, t.classTeacher.agent, await opened(await resolveDaily(t, t.classTeacher.agent)));
    const after = await read(t.classTeacher.agent);
    expect(after.items[0]).toMatchObject({ state: 'SUBMITTED' });
    // The Maths teacher is the class teacher of nothing; 8-B and 8-C have none, so theirs are on the list.
    expect((await read(t.mathsLogin.agent)).items.map((i) => i.classLabel.slice(-1)).sort()).toEqual(['B', 'C']);
    const nobody = await createUserAndLogin(t.tenantId, 'FACULTY');
    expect((await read(nobody.agent)).notices.map((n) => n.code)).toEqual(['NOT_A_TEACHER']);
  });

  it('ATT-TT-01: a cancelled lesson makes no register and leaves the teacher’s list', async () => {
    const t = await attendanceSchool({ mode: 'PERIOD', timetable: true });
    const before = (await t.att('get', '/me/today', {}, t.sciLogin.agent)).body.data as AttendanceTodayDTO;
    expect(before.items.map((i) => i.subjectName)).toEqual(['Science']);
    const cancel = await t.agent.post('/api/v1/timetable-overrides').send({ type: 'CLASS_CANCELLED', entryId: t.lessons.todaySci, date: t.day, reason: 'Science fair' });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(201);
    const refused = await resolvePeriod(t, t.sciLogin.agent, t.lessons.todaySci!);
    expectError(refused, 409, 'OCCURRENCE_CANCELLED');
    expect(refused.body.error.message).toContain('Science fair');
    expect(await AttendanceRegister.countDocuments({ tenantId: t.tenantId })).toBe(0);
    const after = (await t.att('get', '/me/today', {}, t.sciLogin.agent)).body.data as AttendanceTodayDTO;
    expect(after.items).toEqual([]);
    expectError(await resolveDaily(t, t.classTeacher.agent), 409, 'WRONG_ATTENDANCE_MODE');
  });

  it('ATT-TT-02: that day’s substitute may mark the lesson; the timetable’s own teacher is kept in the audit and cannot mark', async () => {
    const t = await attendanceSchool({ mode: 'PERIOD', timetable: true });
    const sub = await t.agent.post('/api/v1/timetable-overrides').send({ type: 'SUBSTITUTE_FACULTY', entryId: t.lessons.todayMaths, date: t.day, substituteEmployeeId: t.classTeacher.employee.employeeId });
    expect(sub.status, JSON.stringify(sub.body)).toBe(201);
    const today = (await t.att('get', '/me/today', {}, t.classTeacher.agent)).body.data as AttendanceTodayDTO;
    expect(today.items).toEqual([expect.objectContaining({ kind: 'PERIOD', subjectName: 'Mathematics', isSubstitute: true, studentCount: 3 })]);
    expectError(await resolvePeriod(t, t.mathsLogin.agent, t.lessons.todayMaths!), 403, 'NOT_AUTHORIZED');
    const reg = await opened(await resolvePeriod(t, t.classTeacher.agent, t.lessons.todayMaths!));
    expect(reg.scheduledTeachers.map((p) => p.employeeId)).toEqual([t.maths.employeeId]);
    const done = await submit(t, t.classTeacher.agent, reg, [{ studentId: t.studentsA[0]!, status: 'ABSENT' }]);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data.register.markedFor).toBeNull();
    const audit = await AuditEvent.findOne({ tenantId: t.tenantId, action: 'attendance_register.submitted' }).lean();
    expect(audit!.metadata).toMatchObject({ scheduledTeacherIds: [t.maths.employeeId], currentTeacherIds: [t.classTeacher.employee.employeeId], authority: 'LESSON_TEACHER' });
    // Period mode: the day is the lessons held.
    expect(await attendanceService.getDayStatus(ctxOf(t), t.studentsA[0]!, t.day)).toMatchObject({ state: 'RECORDED', status: 'ABSENT' });
  });

  it('ATT-CALC-02: Hybrid: lesson marks never change the daily result', async () => {
    const t = await attendanceSchool({ mode: 'HYBRID', timetable: true });
    const ctx = ctxOf(t);
    expect((await submit(t, t.mathsLogin.agent, await opened(await resolvePeriod(t, t.mathsLogin.agent, t.lessons.todayMaths!)), [{ studentId: t.studentsA[0]!, status: 'ABSENT' }])).status).toBe(200);
    // Only a lesson so far: the day is still not submitted.
    expect(await attendanceService.getDayStatus(ctx, t.studentsA[0]!, t.day)).toMatchObject({ state: 'NOT_SUBMITTED' });
    expect((await submit(t, t.classTeacher.agent, await opened(await resolveDaily(t, t.classTeacher.agent)))).status).toBe(200);
    expect(await attendanceService.getDayStatus(ctx, t.studentsA[0]!, t.day)).toMatchObject({ state: 'RECORDED', status: 'PRESENT', attended: 1 });
    expect((await submit(t, t.sciLogin.agent, await opened(await resolvePeriod(t, t.sciLogin.agent, t.lessons.todaySci!)), [{ studentId: t.studentsA[0]!, status: 'ABSENT' }])).status).toBe(200);
    expect(await DailySummary.findOne({ tenantId: t.tenantId, studentId: t.studentsA[0] }).lean()).toMatchObject({ mode: 'HYBRID', status: 'PRESENT', eligible: 1, attended: 1 });
    expect(await AttendanceMark.countDocuments({ tenantId: t.tenantId, studentId: t.studentsA[0], kind: 'PERIOD', status: 'ABSENT' })).toBe(2);
  });
});

describe('Attendance data', () => {
  it('SEC-ATT-01: every stored field of the attendance collections has a data class; reasons and notes are personal', () => {
    expectClassified(ATTENDANCE_DATA_CLASSIFICATION, {
      attendance_policy_version: AttendancePolicy, attendance_no_school_day: NoSchoolDay, attendance_register: AttendanceRegister, attendance_mark: AttendanceMark, attendance_mark_history: MarkHistory,
      attendance_correction: Correction, attendance_leave_request: LeaveRequest, attendance_daily_summary: DailySummary, attendance_delegation: Delegation, attendance_access_grant: AttendanceGrant,
      attendance_not_held: NotHeld, attendance_reminder: Reminder, attendance_alert: AttendanceAlert, attendance_dispute: Dispute,
    });
    expect(ATTENDANCE_DATA_CLASSIFICATION.attendance_mark.note).toBe('PERSONAL');
    expect(ATTENDANCE_DATA_CLASSIFICATION.attendance_mark.reason).toBe('PERSONAL');
  });
});
