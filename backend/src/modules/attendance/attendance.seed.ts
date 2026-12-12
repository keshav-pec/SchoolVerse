import { createCorrectionSchema, createLeaveSchema, DEFAULT_ATTENDANCE_SETTINGS, permissionsFor, publishAttendancePolicySchema, saveAttendanceDraftSchema, submitRegisterSchema, type AttendanceReason } from '@shared';
import { randomUUID } from 'node:crypto';
import { addDays } from '../../core/dates';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { AcademicSession } from '../academic/session.model';
import { clockOf } from './context';
import { requestCorrection } from './correction.service';
import { campusCalendar, expectedRows } from './expected';
import { createLeave } from './leave.service';
import { AttendanceRegister } from './models';
import { studentNames } from './names';
import { publishPolicy, saveDraft } from './policy.service';
import { lockDueRegisters, resolveRegister, submitRegister } from './register.service';

/**
 * Greenfield's attendance at Mohali for the clean demo, through the real services: Daily attendance rules from three weeks ago, and a
 * submitted roll call for every Mohali section with students on every school day since, today included, so nothing is Missing.
 *
 * A few students were away now and then (never more than one per section a day, and nobody more than once), so the numbers look real
 * but nobody is near the shortage line and no day is unusual. Past absences send no parent alert (alerts are for the same day only),
 * and today everyone is present, so there are no alerts.
 *
 * Two things wait for the admin, as a real office would have: Priya Sharma asks to correct one of her VIII-A marks, and Simran Kaur
 * (parent@greenfield.demo) asks for two days of leave for Arjun.
 */

const REASONS: AttendanceReason[] = ['MEDICAL', 'PERSONAL', 'TRANSPORT'];
const BACK_DAYS = 20;

/** A local school time on a date, as an instant. */
function instantAt(date: string, time: string, timeZone: string): Date {
  const guess = new Date(`${date}T${time}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess).map((p) => [p.type, p.value]));
  const shownAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(guess.getTime() - (shownAsUtc - guess.getTime()));
}

export async function seedAttendanceDemo(ctx: ServiceContext, input: { mohaliId: string; userIdsByEmail: Record<string, string> }): Promise<{ registers: number; days: number; absences: number }> {
  const fail = (message: string) => new Error(`Attendance demo seed: ${message}`);
  const session = await AcademicSession.findOne({ tenantId: ctx.tenantId, status: 'ACTIVE' }).lean<{ _id: string; startDate: string }>();
  if (!session) throw fail('there is no active session.');
  const clock = await clockOf(ctx);
  const from = [addDays(clock.today, -BACK_DAYS), session.startDate].sort().at(-1)!;

  const draft = await saveDraft(ctx, saveAttendanceDraftSchema.parse({ locationId: input.mohaliId, academicSessionId: session._id, ...DEFAULT_ATTENDANCE_SETTINGS, mode: 'DAILY' }));
  await publishPolicy(ctx, draft.policyId, publishAttendancePolicySchema.parse({ effectiveFrom: from, revision: draft.revision }));

  const cal = await campusCalendar(ctx, input.mohaliId, session._id);
  const rows = (await expectedRows(ctx, cal, from, clock.today)).sort((a, b) => a.date.localeCompare(b.date) || a.classLabel.localeCompare(b.classLabel));
  if (rows.length === 0) throw fail('Mohali has no sections with students.');
  const dates = [...new Set(rows.map((r) => r.date))];
  const lastPast = dates.filter((d) => d < clock.today).at(-1);
  const sections = [...new Set(rows.map((r) => r.classLabel))];
  const viiiA = rows.find((r) => r.date === lastPast && r.classLabel === '8-A');
  if (!lastPast || !viiiA) throw fail('8-A has no register before today.');
  const names = await studentNames(ctx, viiiA.studentIds);
  const arjun = viiiA.studentIds.find((id) => names.get(id)?.startsWith('Arjun'));
  // The student Priya marked absent by mistake on the last school day (not Arjun, whose leave is separate).
  const mistaken = [...viiiA.studentIds].sort().find((id) => id !== arjun);
  if (!arjun || !mistaken) throw fail('Arjun Kaur is not in VIII-A.');

  const awayOnce = new Set<string>([mistaken]);
  let absences = 0;
  for (const row of rows) {
    const day = dates.indexOf(row.date);
    const section = sections.indexOf(row.classLabel);
    const marks: { studentId: string; status: 'ABSENT'; reason: AttendanceReason }[] = [];
    if (row === viiiA) marks.push({ studentId: mistaken, status: 'ABSENT', reason: 'PERSONAL' });
    else if (row.date < clock.today && (day + section) % 3 === 0) {
      const pool = [...row.studentIds].sort().filter((id) => !awayOnce.has(id) && id !== arjun);
      const away = pool[(day * 7 + section) % Math.max(pool.length, 1)];
      if (away) {
        awayOnce.add(away);
        marks.push({ studentId: away, status: 'ABSENT', reason: REASONS[(day + section) % REASONS.length]! });
      }
    }
    absences += marks.length;
    const reg = await resolveRegister(ctx, row.target as Parameters<typeof resolveRegister>[1]);
    await submitRegister(ctx, reg.registerId, submitRegisterSchema.parse({ expectedRevision: reg.revision, rosterHash: reg.rosterHash, marks, reason: 'Copied from the paper register.' }), randomUUID());
    // Past days were taken in the morning, before the 10:00 due time.
    if (row.date < clock.today) await AttendanceRegister.updateOne({ tenantId: ctx.tenantId, _id: reg.registerId }, { $set: { submittedAt: instantAt(row.date, `09:${String(5 + section * 4).padStart(2, '0')}`, clock.timeZone) } });
  }
  await lockDueRegisters(ctx);

  // Priya asks to fix her mark; another person approves it.
  const priyaCtx: ServiceContext = { tenantId: ctx.tenantId, userId: input.userIdsByEmail['faculty@greenfield.demo']!, role: 'FACULTY', permissions: permissionsFor('FACULTY'), requestId: null };
  const register = (await AttendanceRegister.findOne({ tenantId: ctx.tenantId, registerKey: viiiA.key }).lean<{ _id: string }>())!;
  await requestCorrection(priyaCtx, createCorrectionSchema.parse({ registerId: register._id, studentId: mistaken, toStatus: 'PRESENT', note: 'She came in after assembly. I marked her absent by mistake.' }));

  // Simran asks for the next two school days off for Arjun.
  const ahead = [];
  for (let d = addDays(clock.today, 1); ahead.length < 2 && d <= addDays(clock.today, 14); d = addDays(d, 1)) if (cal.day(d).ok) ahead.push(d);
  if (ahead.length < 2) throw fail('there are not two school days in the next two weeks.');
  const parentCtx: ServiceContext = { tenantId: ctx.tenantId, userId: input.userIdsByEmail['parent@greenfield.demo']!, role: 'PARENT', permissions: permissionsFor('PARENT'), requestId: null };
  await createLeave(parentCtx, arjun, createLeaveSchema.parse({ fromDate: ahead[0], toDate: ahead[1], category: 'PERSONAL', note: 'Family wedding in Ludhiana.' }));

  return { registers: rows.length, days: dates.length, absences };
}
