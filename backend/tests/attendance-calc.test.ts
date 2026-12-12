import type { AttendanceReportDTO, StudentAttendanceSummaryDTO, StudentTimelineDTO, StatusWeights } from '@shared';
import { describe, expect, it } from 'vitest';
import { attendanceService } from '../src/modules/attendance/attendanceService';
import { dayResult, percentOf, shortageOf, statsText } from '../src/modules/attendance/calc';
import { AuditEvent } from '../src/modules/audit/audit.model';
import { attendanceSchool, expectError, ok, plusDays, staffWith, takeAttendance, useTestDatabase, type AttendanceSchool } from './helpers';

useTestDatabase();

/** Module 9, Part 3: the official numbers, shortage, the student's summary and timeline, and the reports. QA ids from the attendance PRD are in the titles. */

const WEIGHTS: StatusWeights = { PRESENT: 1, ABSENT: 0, LATE: 1, HALF_DAY: 0.5, EXCUSED: null };
const RULE = { line: 75, margin: 5, minDays: 10 };

/** Adds up whole days the way the summaries do: one roll call a day. */
const days = (statuses: string[]) => statuses.map((s) => dayResult([s as never], WEIGHTS)).reduce((n, d) => ({ attended: n.attended + d.attended, eligible: n.eligible + d.eligible }), { attended: 0, eligible: 0 });
const many = (status: string, n: number) => Array<string>(n).fill(status);

const scope = (t: AttendanceSchool) => `locationId=${t.scope.locationId}&academicSessionId=${t.scope.academicSessionId}`;
const report = (t: AttendanceSchool, type: string, query: string, agent = t.agent) => t.att('get', `/reports/${type}?${scope(t)}&${query}`, {}, agent);
const clerkOf = async (t: AttendanceSchool) => {
  const clerk = await staffWith(t, []);
  expect((await t.agent.put(`/api/v1/attendance/access/${clerk.userId}`).send({ bundles: ['ATTENDANCE_CLERK'] })).status).toBe(200);
  return clerk;
};

describe('The official arithmetic', () => {
  it('ATT-CALC-03: 18 present and 2 absent is 90%, "Present on 18 of 20 school days"', () => {
    const r = days([...many('PRESENT', 18), ...many('ABSENT', 2)]);
    expect(r).toEqual({ attended: 18, eligible: 20 });
    expect(percentOf(r.attended, r.eligible)).toBe(90);
    expect(statsText(r.attended, r.eligible, 'DAYS')).toBe('Present on 18 of 20 school days');
    // Late still counts as there.
    expect(percentOf(...Object.values(days([...many('LATE', 18), ...many('ABSENT', 2)])) as [number, number])).toBe(90);
  });

  it('ATT-CALC-04: a half day counts as half (3 present + 1 half day = 87.5%)', () => {
    const r = days([...many('PRESENT', 3), 'HALF_DAY']);
    expect(r).toEqual({ attended: 3.5, eligible: 4 });
    expect(percentOf(r.attended, r.eligible)).toBe(87.5);
    expect(statsText(r.attended, r.eligible, 'DAYS')).toBe('Present on 3.5 of 4 school days');
  });

  it('ATT-CALC-05: an excused day leaves the total (18 of 19 = 94.74%), rounded to two places', () => {
    const r = days([...many('PRESENT', 18), 'ABSENT', 'EXCUSED']);
    expect(r).toEqual({ attended: 18, eligible: 19 });
    expect(percentOf(r.attended, r.eligible)).toBe(94.74);
    expect(percentOf(2, 3)).toBe(66.67);
  });

  it('ATT-CALC-06: nothing counted is N/A, never 0% or 100%', () => {
    expect(percentOf(0, 0)).toBeNull();
    const excused = days(many('EXCUSED', 3));
    expect(excused).toEqual({ attended: 0, eligible: 0 });
    expect(percentOf(excused.attended, excused.eligible)).toBeNull();
    expect(statsText(0, 0, 'LESSONS')).toBe('No attendance yet');
    expect(shortageOf(0, 0, RULE).state).toBe('NOT_ENOUGH_DATA');
  });

  it('a Period day is the lessons held: one of two lessons is a part day', () => {
    expect(dayResult(['PRESENT', 'ABSENT'], WEIGHTS)).toEqual({ status: 'PARTIAL', eligible: 2, attended: 1 });
    expect(dayResult(['ABSENT', 'ABSENT'], WEIGHTS)).toEqual({ status: 'ABSENT', eligible: 2, attended: 0 });
    expect(statsText(1, 1, 'LESSONS')).toBe('Present on 1 of 1 lesson');
  });

  it('shortage comes from the exact share: 74.996% is below a 75% line even though it shows as 75%', () => {
    expect(percentOf(29_998.5, 40_000)).toBe(75);
    expect(shortageOf(29_998.5, 40_000, RULE).state).toBe('AT_RISK');
    expect(shortageOf(15, 20, RULE).state).toBe('APPROACHING');
    expect(shortageOf(16, 20, RULE)).toMatchObject({ state: 'MEETS', line: 75, margin: 5, message: 'At or above the 75% line.' });
    expect(shortageOf(14, 20, RULE).message).toMatch(/warning, not an exam decision/);
    expect(shortageOf(0, 9, RULE).state).toBe('NOT_ENOUGH_DATA');
  });
});

describe('A student’s numbers, summary and timeline', () => {
  it('counts only what is in, says how complete it is, and gives the same numbers to other modules', async () => {
    const t = await attendanceSchool();
    const [a0, a1] = t.studentsA as [string, string];
    await takeAttendance(t, { date: t.yesterday, marks: [{ studentId: a0, status: 'ABSENT', reason: 'MEDICAL', note: 'Fever, seen by a doctor' }] });
    await takeAttendance(t, { date: plusDays(t.day, -2), marks: [{ studentId: a0, status: 'HALF_DAY' }] });
    const range = `from=${plusDays(t.day, -3)}&to=${t.yesterday}`;

    const s = ok<StudentAttendanceSummaryDTO>(await t.att('get', `/students/${a0}/summary?${range}`));
    expect(s).toMatchObject({ studentId: a0, mode: 'DAILY', subjects: [] });
    expect(s.stats).toMatchObject({ unit: 'DAYS', attended: 0.5, eligible: 2, percent: 25, text: 'Present on 0.5 of 2 school days', daysExpected: 3, daysRecorded: 2, complete: false, policyVersions: [1] });
    expect(s.stats.warning).toEqual(expect.any(String));
    expect(s.stats.shortage.state).toBe('NOT_ENOUGH_DATA');
    expect(s.recent[0]).toMatchObject({ date: t.yesterday, state: 'ABSENT', reason: 'MEDICAL' });
    expect(s.recent[2]).toMatchObject({ date: plusDays(t.day, -3), state: 'NOT_SUBMITTED' });
    expect(await attendanceService.getStudentStats(t.ctx, a0, { from: plusDays(t.day, -3), to: t.yesterday })).toEqual(s.stats);
    expect(ok<StudentAttendanceSummaryDTO>(await t.att('get', `/students/${a1}/summary?${range}`)).stats).toMatchObject({ attended: 2, eligible: 2, percent: 100 });

    // The timeline shows every mark; the office sees the medical reason and the note.
    const tl = ok<StudentTimelineDTO>(await t.att('get', `/students/${a0}/timeline?${range}`));
    expect(tl.days.map((d) => d.date)).toEqual([t.yesterday, plusDays(t.day, -2), plusDays(t.day, -3)]);
    expect(tl.days[0]).toMatchObject({ attended: 0, eligible: 1, marks: [{ kind: 'DAILY', status: 'ABSENT', reason: 'MEDICAL', note: 'Fever, seen by a doctor' }] });
    expect(tl.days[2]).toMatchObject({ state: 'NOT_SUBMITTED', attended: null, marks: [] });

    // A clerk without sensitive reasons sees the absence but not why.
    const clerk = await clerkOf(t);
    const seen = ok<StudentTimelineDTO>(await t.att('get', `/students/${a0}/timeline?${range}`, {}, clerk.agent));
    expect(seen.days[0]).toMatchObject({ reason: null, marks: [{ status: 'ABSENT', reason: null, note: null }] });
  });

  it('a teacher sees the students of their own class only; anyone else gets 404', async () => {
    const t = await attendanceSchool();
    expect((await t.att('get', `/students/${t.studentsA[0]}/summary`, {}, t.classTeacher.agent)).status).toBe(200);
    expectError(await t.att('get', `/students/${t.studentsB[0]}/summary`, {}, t.classTeacher.agent), 404, 'NOT_FOUND');
    expectError(await t.att('get', `/students/${t.studentsB[0]}/timeline`, {}, t.classTeacher.agent), 404, 'NOT_FOUND');
    const nobody = await staffWith(t, []);
    expectError(await t.att('get', `/students/${t.studentsA[0]}/summary`, {}, nobody.agent), 403, 'FORBIDDEN');
  });

  it('ATT-SEC-04: another school’s students and campus answer 404', async () => {
    const t = await attendanceSchool();
    const other = await attendanceSchool();
    expectError(await t.att('get', `/students/${other.studentsA[0]}/summary`), 404, 'NOT_FOUND');
    expectError(await t.att('get', `/students/${other.studentsA[0]}/timeline`), 404, 'NOT_FOUND');
    expectError(await t.att('get', `/reports/today?${scope(other)}`), 404, 'NOT_FOUND');
  });
});

describe('Reports', () => {
  it('ATT-CALC-07: a class register with 3 of 5 days in says it is incomplete and marks the gaps', async () => {
    const t = await attendanceSchool();
    const [a0] = t.studentsA as [string];
    for (const back of [1, 2, 3]) await takeAttendance(t, { date: plusDays(t.day, -back), marks: back === 1 ? [{ studentId: a0, status: 'ABSENT' }] : [] });
    const r = ok<AttendanceReportDTO>(await report(t, 'class-register', `sectionOfferingId=${t.sections.A}&from=${plusDays(t.day, -5)}&to=${t.yesterday}`));
    expect(r).toMatchObject({ type: 'class-register', from: plusDays(t.day, -5), to: t.yesterday, rules: ['Version 1 (from 2026-04-01)'] });
    expect(r.incomplete).toMatchObject({ expected: 5, recorded: 3 });
    expect(r.rows).toHaveLength(3);
    const row = r.rows.find((x) => x.attended === '2')!;
    expect(row).toMatchObject({ [`d${t.yesterday}`]: 'A', [`d${plusDays(t.day, -2)}`]: 'P', [`d${plusDays(t.day, -4)}`]: '?', eligible: '3', percent: 66.67 });
    expect(r.columns.map((c) => c.key)).toEqual(['roll', 'name', ...[5, 4, 3, 2, 1].map((b) => `d${plusDays(t.day, -b)}`), 'attended', 'eligible', 'percent']);
    expectError(await report(t, 'class-register', `sectionOfferingId=${t.sections.A}&from=${plusDays(t.day, -40)}&to=${t.yesterday}`), 400, 'VALIDATION_FAILED');
  });

  it('the shortage list puts below-the-line first, then getting close, with the line behind each', async () => {
    const t = await attendanceSchool({ rules: { shortagePercent: 50, approachingMargin: 10, minDaysForShortage: 1 } });
    const [a0, a1] = t.studentsA as [string, string];
    await takeAttendance(t, { date: t.yesterday, marks: [{ studentId: a0, status: 'ABSENT' }, { studentId: a1, status: 'ABSENT' }] });
    await takeAttendance(t, { date: plusDays(t.day, -2), marks: [{ studentId: a0, status: 'ABSENT' }] });
    const r = ok<AttendanceReportDTO>(await report(t, 'shortage', `sectionOfferingId=${t.sections.A}&from=${plusDays(t.day, -2)}&to=${t.yesterday}`));
    expect(r.rows.map((x) => [x.percent, x.state, x.line])).toEqual([[0, 'Below the line', 50], [50, 'Getting close', 50], [100, 'Meets the line', 50]]);
    expect(r.incomplete).toBeNull();
    expect(r.notes[0]).toMatch(/not an exam decision/);
  });

  it('ATT-REP-01: a clerk can read but not download; the admin’s CSV is stamped and audited, and medical reasons stay hidden from the clerk', async () => {
    const t = await attendanceSchool();
    const [a0] = t.studentsA as [string];
    await takeAttendance(t, { date: t.yesterday, marks: [{ studentId: a0, status: 'ABSENT', reason: 'MEDICAL' }] });
    const query = `studentId=${a0}&from=${t.yesterday}&to=${t.yesterday}`;
    const clerk = await clerkOf(t);

    const asClerk = ok<AttendanceReportDTO>(await report(t, 'student-statement', query, clerk.agent));
    expect(asClerk.rows).toEqual([expect.objectContaining({ date: t.yesterday, status: 'Absent', reason: '' })]);
    expectError(await report(t, 'student-statement', `${query}&format=csv`, clerk.agent), 403, 'FORBIDDEN');
    expect(await AuditEvent.countDocuments({ tenantId: t.tenantId, action: 'attendance_report.exported' })).toBe(0);

    expect(ok<AttendanceReportDTO>(await report(t, 'student-statement', query)).rows[0]).toMatchObject({ reason: 'Medical' });
    const csv = await report(t, 'student-statement', `${query}&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    expect(csv.headers['content-disposition']).toContain(`attendance-student-statement-${t.yesterday}.csv`);
    expect(csv.text.charCodeAt(0)).toBe(0xfeff);
    expect(csv.text).toContain('Report,Student statement');
    expect(csv.text).toContain(`Dates,${t.yesterday} to ${t.yesterday}`);
    expect(csv.text).toContain('Attendance rules,Version 1 (from 2026-04-01)');
    expect(csv.text).toMatch(/Generated,\d{4}-\d\d-\d\d \d\d:\d\d \(/);
    expect(csv.text).toContain(`${t.yesterday},`);
    const audit = await AuditEvent.find({ tenantId: t.tenantId, action: 'attendance_report.exported' }).lean();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entityType: 'attendance_report', metadata: { type: 'student-statement', rowCount: 1, filters: { studentId: a0 } } });
  });

  it('every report answers for a campus, and a teacher without reports gets 403', async () => {
    const t = await attendanceSchool();
    await takeAttendance(t, { date: t.yesterday });
    for (const type of ['today', 'missing-submissions', 'shortage', 'leave', 'corrections']) {
      const r = ok<AttendanceReportDTO>(await report(t, type, `from=${t.yesterday}&to=${t.yesterday}`));
      expect(r.type).toBe(type);
      expect(r.rules).toEqual(['Version 1 (from 2026-04-01)']);
    }
    expectError(await report(t, 'student-statement', ''), 400, 'VALIDATION_FAILED');
    expectError(await report(t, 'today', '', t.classTeacher.agent), 403, 'FORBIDDEN');
  });
});
