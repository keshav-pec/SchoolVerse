import { randomUUID } from 'node:crypto';
import {
  ATTENDANCE_REASON_LABELS,
  ATTENDANCE_REPORT_LABELS,
  ATTENDANCE_STATUS_LABELS,
  EXPECTED_STATE_LABELS,
  LEAVE_PART_LABELS,
  SHORTAGE_LABELS,
  type AttendanceReason,
  type AttendanceReportDTO,
  type AttendanceReportQuery,
  type AttendanceReportType,
  type CalendarState,
} from '@shared';
import { addDays, daysBetween } from '../../core/dates';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { toCsv } from '../../platform/identity/csv';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { SectionOffering } from '../academic/offering.model';
import { amount, percentOf, SHORTAGE_ORDER } from './calc';
import { assertCampus, assertSessionHasCampus, attendanceScope, clockOf, recordAttendanceAudit, type SchoolClock } from './context';
import { campusCalendar, datesFrom, expectedRows, placedOn, placementsIn, withState, type CampusCalendar, type ExpectedWithState } from './expected';
import { AttendanceRegister, Correction, DailySummary, LeaveRequest, type AttendanceRegisterDoc, type CorrectionDoc, type DailySummaryDoc, type LeaveRequestDoc } from './models';
import { employeeNames, registerLabels, sectionFacts, studentNames, userNames } from './names';
import { calendarDays, statsForStudents } from './stats.service';

/**
 * Attendance reports. Each names the dates, the time zone, the rules versions behind it and, when registers are missing, says the data is
 * incomplete (the numbers count only what is in). CSV needs `attendance:report:export`, is audited and carries the same stamp. Medical
 * reasons and free-text notes are blank without `attendance:sensitive_reason:view`.
 */

type Row = Record<string, string | number | null>;
interface Built {
  from: string;
  to: string;
  columns: { key: string; label: string }[];
  rows: Row[];
  incomplete: AttendanceReportDTO['incomplete'];
  notes: string[];
}

const col = (key: string, label: string) => ({ key, label });
const STATE_LABEL: Partial<Record<CalendarState, string>> = { ...ATTENDANCE_STATUS_LABELS, PARTIAL: 'Part of the day', NOT_SUBMITTED: 'Not submitted', NO_SCHOOL: 'No school', NOT_ENROLLED: 'Not in the class', FUTURE: '' };
const CODE: Partial<Record<CalendarState, string>> = { PRESENT: 'P', ABSENT: 'A', LATE: 'L', HALF_DAY: 'H', EXCUSED: 'E', PARTIAL: 'Pt', NOT_SUBMITTED: '?', NO_SCHOOL: '-', NOT_ENROLLED: '', FUTURE: '' };
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function incompleteOf(expected: number, recorded: number, unit = 'register'): AttendanceReportDTO['incomplete'] {
  if (recorded >= expected) return null;
  const missing = expected - recorded;
  return { expected, recorded, message: `Incomplete: ${recorded} of ${expected} ${unit}s are in (${missing} missing). The numbers count only what is in.` };
}

const localOf = (d: Date, clock: SchoolClock) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: clock.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute), time: `${p.hour}:${p.minute}` };
};

function reasonText(ctx: ServiceContext, reason: AttendanceReason | null | undefined) {
  if (!reason) return '';
  if (reason === 'MEDICAL' && !can(ctx, 'attendance:sensitive_reason:view')) return '';
  return ATTENDANCE_REASON_LABELS[reason];
}

async function classSections(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery): Promise<string[] | undefined> {
  if (q.sectionOfferingId) return [q.sectionOfferingId];
  if (!q.classOfferingId) return undefined;
  return (await SectionOffering.find({ tenantId: ctx.tenantId, sessionId: cal.academicSessionId, locationId: cal.locationId, classOfferingId: q.classOfferingId }).select('_id').lean<{ _id: string }[]>()).map((s) => s._id);
}

// ───────────────────────────────────────────────────────────── each report

async function todayReport(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock): Promise<Built> {
  const date = q.to ?? q.from ?? clock.today;
  let rows = await withState(ctx, await expectedRows(ctx, cal, date, date, { sectionIds: await classSections(ctx, cal, q) }), clock);
  if (q.employeeId) rows = rows.filter((r) => r.teacherIds.includes(q.employeeId!));
  const teachers = await employeeNames(ctx, rows.flatMap((r) => r.teacherIds));
  const counted = rows.filter((r) => r.state !== 'EXEMPT');
  return {
    from: date,
    to: date,
    columns: [col('class', 'Class'), col('subject', 'Lesson'), col('teacher', 'Teacher'), col('state', 'Status'), col('submittedAt', 'Submitted at'), col('present', 'Present'), col('absent', 'Absent'), col('late', 'Late'), col('halfDay', 'Half-day'), col('excused', 'Excused')],
    rows: rows.map((r) => ({
      class: r.classLabel, subject: r.kind === 'DAILY' ? 'Roll call' : [r.subjectName, r.periodName].filter(Boolean).join(', '), teacher: r.teacherIds.map((id) => teachers.get(id) ?? 'Unknown').join(', '),
      state: r.state === 'EXEMPT' ? `Not needed (${r.exemptReason ?? ''})` : EXPECTED_STATE_LABELS[r.state], submittedAt: r.register?.submittedAt ? localOf(r.register.submittedAt, clock).time : '',
      present: r.register?.counts?.PRESENT ?? null, absent: r.register?.counts?.ABSENT ?? null, late: r.register?.counts?.LATE ?? null, halfDay: r.register?.counts?.HALF_DAY ?? null, excused: r.register?.counts?.EXCUSED ?? null,
    })),
    incomplete: incompleteOf(counted.length, counted.filter((r) => r.state === 'SUBMITTED').length),
    notes: [],
  };
}

async function studentStatement(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock): Promise<Built> {
  if (!q.studentId) throw AppError.validation({ studentId: 'Choose a student.' });
  const from = q.from ?? cal.session.startDate;
  const to = [q.to ?? clock.today, clock.today, cal.session.endDate].sort()[0]!;
  const spans = await placementsIn(ctx, { studentIds: [q.studentId] }, from, to);
  if (!spans.some((p) => p.locationId === cal.locationId && p.academicSessionId === cal.academicSessionId)) throw AppError.notFound('Student not found.');
  const stats = (await statsForStudents(ctx, cal, [q.studentId], from, to, clock.today)).get(q.studentId)!.stats;
  const days = (await calendarDays(ctx, cal, q.studentId, datesFrom(stats.from, stats.to), clock.today)).filter((d) => d.state !== 'NO_SCHOOL' && d.state !== 'NOT_ENROLLED' && d.state !== 'FUTURE');
  const corrected = new Set(await Correction.distinct('date', { tenantId: ctx.tenantId, studentId: q.studentId, status: 'APPROVED', date: { $gte: stats.from, $lte: stats.to } }));
  const name = (await studentNames(ctx, [q.studentId])).get(q.studentId) ?? 'Student';
  return {
    from: stats.from,
    to: stats.to,
    columns: [col('date', 'Date'), col('day', 'Day'), col('status', 'Attendance'), col('reason', 'Reason'), col('onLeave', 'Approved leave'), col('corrected', 'Corrected')],
    rows: days.map((d) => ({ date: d.date, day: WEEKDAY[new Date(`${d.date}T00:00:00Z`).getUTCDay()]!, status: STATE_LABEL[d.state] ?? d.state, reason: reasonText(ctx, d.reason), onLeave: d.onLeave ? 'Yes' : '', corrected: corrected.has(d.date) ? 'Yes' : '' })),
    incomplete: incompleteOf(stats.daysExpected, stats.daysRecorded, 'school day'),
    notes: [`${name}: ${stats.text}${stats.percent === null ? ' (N/A)' : ` · ${stats.percent}%`}.`, `${SHORTAGE_LABELS[stats.shortage.state]}: ${stats.shortage.message}`],
  };
}

async function classRegister(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock): Promise<Built> {
  if (!q.sectionOfferingId) throw AppError.validation({ sectionOfferingId: 'Choose a section.' });
  const facts = (await sectionFacts(ctx, [q.sectionOfferingId])).get(q.sectionOfferingId);
  if (!facts || facts.locationId !== cal.locationId || facts.sessionId !== cal.academicSessionId) throw AppError.notFound('Section not found.');
  const to = [q.to ?? clock.today, clock.today, cal.session.endDate].sort()[0]!;
  const from = q.from ?? `${to.slice(0, 7)}-01`;
  if (daysBetween(from, to) > 30) throw AppError.validation({ to: 'Choose at most 31 days for a class register.' });
  const dates = datesFrom(from, to).filter((d) => cal.day(d).ok);
  const spans = (await placementsIn(ctx, { sectionIds: [q.sectionOfferingId] }, from, to)).filter((p) => dates.some((d) => placedOn(p, d)));
  const studentIds = [...new Set(spans.map((p) => p.studentId))];
  const [names, summaries, expected] = await Promise.all([
    studentNames(ctx, studentIds),
    DailySummary.find({ tenantId: ctx.tenantId, studentId: { $in: studentIds }, date: { $gte: from, $lte: to } }).lean<DailySummaryDoc[]>(),
    withState(ctx, await expectedRows(ctx, cal, from, to, { sectionIds: [q.sectionOfferingId] }), clock),
  ]);
  const roll = new Map(spans.map((p) => [p.studentId, p.rollNumber]));
  const rows = studentIds
    .map((id) => {
      const mine = summaries.filter((s) => s.studentId === id);
      const attended = mine.reduce((n, s) => n + s.attended, 0);
      const eligible = mine.reduce((n, s) => n + s.eligible, 0);
      const row: Row = { roll: roll.get(id) ?? '', name: names.get(id) ?? 'Student' };
      for (const d of dates) {
        const s = mine.find((x) => x.date === d);
        const placed = spans.some((p) => p.studentId === id && placedOn(p, d));
        row[`d${d}`] = s ? (CODE[s.status] ?? '') : !placed ? '' : d > clock.today ? '' : '?';
      }
      return { ...row, attended: amount(attended), eligible: amount(eligible), percent: percentOf(attended, eligible) ?? 'N/A' } as Row;
    })
    .sort((a, b) => String(a.roll).localeCompare(String(b.roll), 'en', { numeric: true }) || String(a.name).localeCompare(String(b.name)));
  const counted = expected.filter((r) => r.state !== 'EXEMPT' && r.state !== 'PENDING');
  return {
    from,
    to,
    columns: [col('roll', 'Roll'), col('name', 'Student'), ...dates.map((d) => col(`d${d}`, d.slice(8))), col('attended', 'Attended'), col('eligible', 'Counted'), col('percent', '%')],
    rows,
    incomplete: incompleteOf(counted.length, counted.filter((r) => r.state === 'SUBMITTED').length),
    notes: [`${facts.label}. P Present · A Absent · L Late · H Half-day · E Excused · Pt Part of the day · ? Not submitted.`],
  };
}

async function submissionsReport(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock): Promise<Built> {
  const to = [q.to ?? clock.today, clock.today].sort()[0]!;
  const from = q.from ?? addDays(to, -29);
  if (daysBetween(from, to) > 92) throw AppError.validation({ from: 'Choose at most 93 days.' });
  const rows = (await withState(ctx, await expectedRows(ctx, cal, from, to, { sectionIds: await classSections(ctx, cal, q) }), clock)).filter((r) => r.state === 'SUBMITTED' || r.state === 'MISSING');
  const byTeacher = new Map<string, { expected: number; onTime: number; late: number; missing: number }>();
  const lateOf = (r: ExpectedWithState) => {
    const at = r.register?.submittedAt ? localOf(r.register.submittedAt, clock) : null;
    return !!at && (at.date > r.date || (at.date === r.date && at.min > r.dueMin));
  };
  for (const r of rows) {
    for (const id of r.teacherIds.length > 0 ? r.teacherIds : ['']) {
      if (q.employeeId && id !== q.employeeId) continue;
      const t = byTeacher.get(id) ?? { expected: 0, onTime: 0, late: 0, missing: 0 };
      t.expected += 1;
      if (r.state === 'MISSING') t.missing += 1;
      else if (lateOf(r)) t.late += 1;
      else t.onTime += 1;
      byTeacher.set(id, t);
    }
  }
  const names = await employeeNames(ctx, [...byTeacher.keys()].filter(Boolean));
  return {
    from,
    to,
    columns: [col('teacher', 'Teacher'), col('expected', 'Registers due'), col('onTime', 'On time'), col('late', 'Late'), col('missing', 'Not submitted'), col('onTimePercent', 'On time %')],
    rows: [...byTeacher.entries()]
      .map(([id, t]) => ({ teacher: id ? (names.get(id) ?? 'Unknown') : 'No teacher named', ...t, onTimePercent: t.expected ? Math.round((t.onTime / t.expected) * 1000) / 10 : 'N/A' }))
      .sort((a, b) => b.missing - a.missing || b.late - a.late || String(a.teacher).localeCompare(String(b.teacher))),
    incomplete: null,
    notes: ['Late means after the roll call time, or after the lesson ended. Cancelled lessons and classes closed as not held are left out.'],
  };
}

async function shortageReport(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock): Promise<Built> {
  const from = q.from ?? cal.session.startDate;
  const to = [q.to ?? clock.today, clock.today, cal.session.endDate].sort()[0]!;
  const sectionIds = (await classSections(ctx, cal, q)) ?? (await SectionOffering.find({ tenantId: ctx.tenantId, sessionId: cal.academicSessionId, locationId: cal.locationId }).select('_id').lean<{ _id: string }[]>()).map((s) => s._id);
  const spans = await placementsIn(ctx, { sectionIds }, to, to);
  const studentIds = [...new Set(spans.filter((p) => placedOn(p, to)).map((p) => p.studentId))];
  const [stats, names, facts] = await Promise.all([statsForStudents(ctx, cal, studentIds, from, to, clock.today), studentNames(ctx, studentIds), sectionFacts(ctx, sectionIds)]);
  const sectionOf = new Map(spans.map((p) => [p.studentId, p.sectionId]));
  const rows = studentIds
    .map((id) => ({ id, s: stats.get(id)!.stats }))
    .sort((a, b) => SHORTAGE_ORDER[a.s.shortage.state] - SHORTAGE_ORDER[b.s.shortage.state] || (a.s.percent ?? 101) - (b.s.percent ?? 101) || (names.get(a.id) ?? '').localeCompare(names.get(b.id) ?? ''))
    .map(({ id, s }) => ({
      student: names.get(id) ?? 'Student', class: facts.get(sectionOf.get(id) ?? '')?.label ?? '', attended: amount(s.attended), counted: amount(s.eligible), percent: s.percent ?? 'N/A', line: s.shortage.line,
      state: SHORTAGE_LABELS[s.shortage.state], daysIn: `${s.daysRecorded} of ${s.daysExpected}`,
    }));
  const all = [...stats.values()].map((x) => x.stats);
  return {
    from,
    to,
    columns: [col('student', 'Student'), col('class', 'Class'), col('attended', 'Attended'), col('counted', 'Counted'), col('percent', '%'), col('line', 'Line %'), col('state', 'Shortage'), col('daysIn', 'Days in')],
    rows,
    incomplete: incompleteOf(all.reduce((n, s) => n + s.daysExpected, 0), all.reduce((n, s) => n + s.daysRecorded, 0), 'student-day'),
    notes: ['A warning to look at, not an exam decision. Below the line and getting close come first.'],
  };
}

async function leaveReport(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock): Promise<Built> {
  const from = q.from ?? addDays(clock.today, -30);
  const to = q.to ?? addDays(clock.today, 30);
  const docs = await LeaveRequest.find({ tenantId: ctx.tenantId, locationId: cal.locationId, academicSessionId: cal.academicSessionId, toDate: { $gte: from }, fromDate: { $lte: to }, ...(q.studentId ? { studentId: q.studentId } : {}) }).sort({ fromDate: 1 }).lean<LeaveRequestDoc[]>();
  const [names, users] = await Promise.all([studentNames(ctx, docs.map((d) => d.studentId)), userNames(ctx, docs.map((d) => d.reviewedBy ?? ''))]);
  const sensitive = can(ctx, 'attendance:sensitive_reason:view');
  return {
    from,
    to,
    columns: [col('student', 'Student'), col('from', 'From'), col('to', 'To'), col('part', 'Part'), col('days', 'School days'), col('approved', 'Approved days'), col('category', 'Reason'), col('note', 'Note'), col('status', 'Status'), col('reviewedBy', 'Decided by')],
    rows: docs.map((d) => ({
      student: names.get(d.studentId) ?? 'Student', from: d.fromDate, to: d.toDate, part: LEAVE_PART_LABELS[d.dayPart], days: d.requestedDates.length, approved: d.approvedDates.length, category: reasonText(ctx, d.category), note: sensitive ? (d.note ?? '') : '',
      status: d.status.replace('_', ' ').toLowerCase(), reviewedBy: d.reviewedBy ? (users.get(d.reviewedBy) ?? '') : '',
    })),
    incomplete: null,
    notes: [],
  };
}

async function correctionsReport(ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock): Promise<Built> {
  const to = q.to ?? clock.today;
  const from = q.from ?? addDays(to, -30);
  const docs = await Correction.find({ tenantId: ctx.tenantId, locationId: cal.locationId, date: { $gte: from, $lte: to }, ...(q.studentId ? { studentId: q.studentId } : {}) }).sort({ date: 1, createdAt: 1 }).lean<CorrectionDoc[]>();
  const registers = await AttendanceRegister.find({ tenantId: ctx.tenantId, _id: { $in: docs.map((d) => d.registerId) }, academicSessionId: cal.academicSessionId }).lean<AttendanceRegisterDoc[]>();
  const inSession = new Set(registers.map((r) => r._id));
  const [labels, names, users] = await Promise.all([registerLabels(ctx, registers), studentNames(ctx, docs.map((d) => d.studentId)), userNames(ctx, docs.flatMap((d) => [d.requestedBy, d.decidedBy ?? '']))]);
  const sensitive = can(ctx, 'attendance:sensitive_reason:view');
  return {
    from,
    to,
    columns: [col('date', 'Date'), col('class', 'Class'), col('student', 'Student'), col('from', 'Was'), col('to', 'Now'), col('status', 'Status'), col('source', 'Came from'), col('requestedBy', 'Asked by'), col('decidedBy', 'Decided by'), col('decidedAt', 'Decided at'), col('note', 'Why')],
    rows: docs
      .filter((d) => inSession.has(d.registerId))
      .map((d) => ({
        date: d.date, class: [labels.get(d.registerId)?.classLabel, labels.get(d.registerId)?.subjectName].filter(Boolean).join(' · '), student: names.get(d.studentId) ?? 'Student', from: ATTENDANCE_STATUS_LABELS[d.fromStatus], to: ATTENDANCE_STATUS_LABELS[d.toStatus],
        status: d.status.toLowerCase(), source: d.source === 'LEAVE' ? 'Approved leave' : d.source === 'DISPUTE' ? 'Parent request' : d.selfApproved ? 'Same-day fix' : 'Request', requestedBy: users.get(d.requestedBy) ?? '', decidedBy: d.decidedBy ? (users.get(d.decidedBy) ?? '') : '',
        decidedAt: d.decidedAt ? `${localOf(d.decidedAt, clock).date} ${localOf(d.decidedAt, clock).time}` : '', note: sensitive ? d.note : '',
      })),
    incomplete: null,
    notes: [],
  };
}

const BUILDERS: Record<AttendanceReportType, (ctx: ServiceContext, cal: CampusCalendar, q: AttendanceReportQuery, clock: SchoolClock) => Promise<Built>> = {
  today: todayReport,
  'student-statement': studentStatement,
  'class-register': classRegister,
  'missing-submissions': submissionsReport,
  shortage: shortageReport,
  leave: leaveReport,
  corrections: correctionsReport,
};

// ───────────────────────────────────────────────────────────── the report and its CSV

function rulesText(cal: CampusCalendar, from: string, to: string): string[] {
  return cal.policies.filter((p) => (p.effectiveFrom ?? '') <= to && (!p.effectiveTo || p.effectiveTo >= from)).map((p) => `Version ${p.versionNumber} (from ${p.effectiveFrom}${p.effectiveTo ? ` to ${p.effectiveTo}` : ''})`);
}

export async function attendanceReport(ctx: ServiceContext, type: AttendanceReportType, q: AttendanceReportQuery): Promise<{ report: AttendanceReportDTO; csv: string | null; fileName: string }> {
  const clock = await clockOf(ctx);
  await assertCampus(ctx, await attendanceScope(ctx, clock.today), q.locationId, 'attendance_report', q.locationId, 'Campus not found.');
  const cal = await campusCalendar(ctx, q.locationId, q.academicSessionId);
  assertSessionHasCampus(cal.session, q.locationId);
  if (q.format === 'csv' && !can(ctx, 'attendance:report:export')) throw new AppError('FORBIDDEN', 'You can see this report but not download it. Ask your admin.', { required: ['attendance:report:export'] });
  const built = await BUILDERS[type](ctx, cal, q, clock);
  const report: AttendanceReportDTO = {
    type, title: ATTENDANCE_REPORT_LABELS[type].title, generatedAt: clock.now.toISOString(), timeZone: clock.timeZone, from: built.from, to: built.to, rules: rulesText(cal, built.from, built.to),
    columns: built.columns, rows: built.rows, incomplete: built.incomplete, notes: built.notes,
  };
  if (q.format !== 'csv') return { report, csv: null, fileName: '' };
  const stamp = [
    ['Report', report.title],
    ['Dates', `${report.from} to ${report.to}`],
    ['Generated', `${localOf(clock.now, clock).date} ${localOf(clock.now, clock).time} (${clock.timeZone})`],
    ['Attendance rules', report.rules.join('; ') || 'None published'],
    ...(report.incomplete ? [['Warning', report.incomplete.message]] : []),
    ...report.notes.map((n) => ['Note', n]),
    [],
  ];
  const csv = `\uFEFF${toCsv(['Attendance report', ''], stamp)}${toCsv(report.columns.map((c) => c.label), report.rows.map((r) => report.columns.map((c) => r[c.key] ?? '')))}`;
  await withTransaction((db) =>
    recordAttendanceAudit(ctx, db, {
      entityType: 'attendance_report', entityId: randomUUID(), action: 'attendance_report.exported', locationId: q.locationId,
      metadata: { type, rowCount: report.rows.length, from: report.from, to: report.to, filters: { academicSessionId: q.academicSessionId, classOfferingId: q.classOfferingId ?? null, sectionOfferingId: q.sectionOfferingId ?? null, employeeId: q.employeeId ?? null, studentId: q.studentId ?? null } },
    }),
  );
  return { report, csv, fileName: `attendance-${type}-${report.to}.csv` };
}
