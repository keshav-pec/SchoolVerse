import {
  ATTENDANCE_ATTENTION_GROUPS,
  ATTENDANCE_ATTENTION_LABELS,
  ATTENDANCE_STATUS_LABELS,
  type AttendanceAttentionAction,
  type AttendanceAttentionDTO,
  type AttendanceAttentionGroup,
  type AttendanceAttentionRowDTO,
  type AttendanceBulkResultDTO,
  type ExpectedRegisterDTO,
  type ExpectedRegistersDTO,
  type MarkNotHeldData,
  type NotHeldDTO,
  type OperationsQuery,
  type RegisterPulseDTO,
  type RegisterTargetData,
  type SendRemindersData,
} from '@shared';
import { addDays, daysBetween } from '../../core/dates';
import { AppError } from '../../core/errors';
import { duplicateKeyFields } from '../../db/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { officialKind } from './alerts';
import { assertCampus, assertSessionHasCampus, attendanceScope, clockOf, emitAttendanceEvent, inScope, recordAttendanceAudit, requireSchool, type SchoolClock } from './context';
import { campusCalendar, expectedRows, withState, type CampusCalendar, type ExpectedWithState } from './expected';
import { leaveSuggestions } from './leave.service';
import { AttendanceAlert, AttendanceRegister, Correction, Dispute, LeaveRequest, NotHeld, Reminder, type AlertDoc, type AttendanceRegisterDoc, type CorrectionDoc, type DisputeDoc, type LeaveRequestDoc, type NotHeldDoc } from './models';
import { employeeNames, registerLabels, studentNames, userNames } from './names';
import { dailyTarget, ownersOf, periodTarget, type RegisterTarget } from './target';

/**
 * The admin's workspace: what is expected today (the pulse and "All Registers"), what needs attention (Missing, Corrections, Leave, Class
 * list changed, Messages to parents, Unusual) with the next action for each, and the actions themselves: one reminder per register per
 * day, and "this lesson was never held". Bulk calls answer item by item. Nothing here edits a mark.
 */

/** How far back Missing registers are looked for. */
const LOOK_BACK_DAYS = 13;

async function campus(ctx: ServiceContext, locationId: string, academicSessionId: string) {
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  await assertCampus(ctx, scope, locationId, 'attendance_operations', locationId, 'Campus not found.');
  const cal = await campusCalendar(ctx, locationId, academicSessionId);
  assertSessionHasCampus(cal.session, locationId);
  return { clock, scope, cal };
}

async function toExpectedDTOs(ctx: ServiceContext, rows: ExpectedWithState[]): Promise<ExpectedRegisterDTO[]> {
  const [teachers, submitters] = await Promise.all([employeeNames(ctx, rows.flatMap((r) => r.teacherIds)), userNames(ctx, rows.map((r) => r.register?.submittedBy ?? ''))]);
  return rows.map((r) => ({
    key: r.key,
    kind: r.kind,
    date: r.date,
    target: r.target,
    registerId: r.register?._id ?? null,
    classOfferingId: r.classOfferingId,
    sectionOfferingIds: r.sectionOfferingIds,
    classLabel: r.classLabel,
    subjectName: r.subjectName,
    periodName: r.periodName,
    start: r.start,
    end: r.end,
    teachers: r.teacherIds.map((id) => ({ employeeId: id, fullName: teachers.get(id) ?? 'Unknown' })),
    studentCount: r.register && r.register.status !== 'DRAFT' ? r.register.rosterSnapshot.length : r.studentIds.length,
    state: r.state,
    dueBy: r.dueBy,
    exemptReason: r.exemptReason,
    notHeldId: r.notHeld?._id ?? null,
    submittedAt: r.register?.submittedAt?.toISOString() ?? null,
    submittedBy: r.register?.submittedBy ? (submitters.get(r.register.submittedBy) ?? 'Someone') : null,
    counts: r.register?.counts ? { ...r.register.counts } : null,
    remindedAt: r.reminder ? r.reminder.createdAt.toISOString() : null,
  }));
}

function pulseOf(rows: ExpectedWithState[]): RegisterPulseDTO {
  const count = (s: ExpectedWithState['state']) => rows.filter((r) => r.state === s).length;
  return { expected: rows.length, submitted: count('SUBMITTED'), pending: count('PENDING'), missing: count('MISSING'), exempt: count('EXEMPT') };
}

/** Every register expected at a campus on one day, and where each stands (the pulse numbers and the "All Registers" tab). */
export async function expectedRegisters(ctx: ServiceContext, query: OperationsQuery): Promise<ExpectedRegistersDTO> {
  const { clock, cal } = await campus(ctx, query.locationId, query.academicSessionId);
  const date = query.date ?? clock.today;
  const rows = await withState(ctx, await expectedRows(ctx, cal, date, date), clock);
  rows.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'DAILY' ? -1 : 1) || (a.start ?? '').localeCompare(b.start ?? '') || a.classLabel.localeCompare(b.classLabel, 'en', { numeric: true }));
  const day = cal.day(date);
  return { locationId: query.locationId, academicSessionId: query.academicSessionId, date, mode: cal.policyOn(date)?.mode ?? null, schoolDay: { ok: day.ok, reason: day.reason }, pulse: pulseOf(rows), rows: await toExpectedDTOs(ctx, rows) };
}

// ───────────────────────────────────────────────────────────── Needs Attention

const blank = (group: AttendanceAttentionGroup, id: string, date: string, today: string): AttendanceAttentionRowDTO => ({
  id, group, severity: 'ACTION', cause: '', classLabel: null, date, who: null, ageDays: Math.max(0, daysBetween(date, today)), impact: '', actions: [],
  registerId: null, target: null, correctionId: null, leaveRequestId: null, disputeId: null, studentId: null, studentName: null,
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function missingRows(rows: ExpectedWithState[], teachers: Map<string, string>, clock: SchoolClock): AttendanceAttentionRowDTO[] {
  return rows
    .filter((r) => r.state === 'MISSING')
    .map((r) => {
      const teacherCanStill = daysBetween(r.date, clock.today) <= r.policy.backDays;
      const actions: AttendanceAttentionAction[] = [];
      if (teacherCanStill && !r.reminder && r.teacherIds.length > 0) actions.push('SEND_REMINDER');
      if (r.date >= clock.today) actions.push('LET_SOMEONE_ELSE_MARK');
      actions.push('OPEN_REGISTER', 'MARK_NOT_HELD');
      const row = blank('MISSING', `missing|${r.key}`, r.date, clock.today);
      return {
        ...row,
        cause: r.kind === 'DAILY' ? `Roll call not submitted (due by ${r.dueBy})` : `${r.subjectName ?? 'Lesson'}${r.periodName ? `, ${r.periodName}` : ''} not marked (ended ${r.dueBy})`,
        classLabel: r.classLabel,
        who: r.teacherIds.length > 0 ? r.teacherIds.map((id) => teachers.get(id) ?? 'Unknown').join(', ') : 'No teacher named',
        impact: `${plural(r.studentIds.length, 'student')} with no attendance for this day. Nobody is counted absent.${r.reminder ? ` Reminder sent today.` : ''}${teacherCanStill ? '' : ' Too late for the teacher to mark: open the register to mark it with a reason.'}`,
        actions,
        registerId: r.register?._id ?? null,
        target: r.target,
      };
    });
}

async function rosterChangedRows(ctx: ServiceContext, rows: ExpectedWithState[], clock: SchoolClock): Promise<AttendanceAttentionRowDTO[]> {
  const changed = rows.flatMap((r) => {
    if (r.state !== 'SUBMITTED' || !r.register) return [];
    const snap = new Set(r.register.rosterSnapshot.map((x) => x.studentId));
    const now = new Set(r.studentIds);
    const added = [...now].filter((id) => !snap.has(id));
    const removed = [...snap].filter((id) => !now.has(id));
    return added.length + removed.length > 0 ? [{ r, added, removed }] : [];
  });
  const names = await studentNames(ctx, changed.flatMap((c) => [...c.added, ...c.removed]));
  const list = (ids: string[]) => ids.map((id) => names.get(id) ?? 'Student').join(', ');
  return changed.map(({ r, added, removed }) => ({
    ...blank('ROSTER_CHANGED', `roster|${r.key}`, r.date, clock.today),
    severity: 'INFO' as const,
    cause: 'The class list changed after attendance was submitted',
    classLabel: r.classLabel,
    impact: [added.length ? `Joined: ${list(added)} (no mark for this day).` : '', removed.length ? `Left: ${list(removed)} (their mark stays in the history).` : ''].filter(Boolean).join(' '),
    actions: ['OPEN_REGISTER'],
    registerId: r.register!._id,
    target: r.target,
  }));
}

/** A class with far more absences than its own recent days: at least 3 absent, a third of the class, and twice its usual share. */
async function unusualRows(ctx: ServiceContext, rows: ExpectedWithState[], date: string, clock: SchoolClock): Promise<AttendanceAttentionRowDTO[]> {
  const out: AttendanceAttentionRowDTO[] = [];
  for (const r of rows) {
    if (r.date !== date || r.state !== 'SUBMITTED' || !r.register?.counts || r.kind !== officialKind(r.policy.mode)) continue;
    const { ABSENT, total } = r.register.counts;
    if (ABSENT < 3 || total === 0 || ABSENT / total < 1 / 3) continue;
    const before = await AttendanceRegister.find({ tenantId: ctx.tenantId, kind: r.kind, sectionOfferingIds: r.sectionOfferingIds[0], status: { $ne: 'DRAFT' }, date: { $lt: date }, ...(r.kind === 'PERIOD' ? { timetableEntryId: r.target.timetableEntryId } : {}) })
      .sort({ date: -1 })
      .limit(10)
      .select('counts')
      .lean<Pick<AttendanceRegisterDoc, 'counts'>[]>();
    const shares = before.filter((b) => b.counts && b.counts.total > 0).map((b) => b.counts!.ABSENT / b.counts!.total);
    const usual = shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 0;
    if (shares.length < 3 || ABSENT / total < usual * 2) continue;
    out.push({
      ...blank('UNUSUAL', `unusual|${r.key}`, r.date, clock.today),
      severity: 'INFO',
      cause: 'More absences than usual',
      classLabel: r.classLabel,
      impact: `${ABSENT} of ${total} absent. Usually about ${Math.round(usual * total)}. For information only.`,
      actions: ['OPEN_REGISTER'],
      registerId: r.register._id,
      target: r.target,
    });
  }
  return out;
}

export async function attention(ctx: ServiceContext, query: OperationsQuery): Promise<AttendanceAttentionDTO> {
  const { clock, cal } = await campus(ctx, query.locationId, query.academicSessionId);
  const date = query.date ?? clock.today;
  const firstRules = cal.policies[0]?.effectiveFrom ?? date;
  const from = [addDays(date, -LOOK_BACK_DAYS), firstRules, cal.session.startDate].sort().at(-1)!;
  const rows = from > date ? [] : await withState(ctx, await expectedRows(ctx, cal, from, date), clock);
  const teachers = await employeeNames(ctx, rows.flatMap((r) => r.teacherIds));
  const where = { tenantId: ctx.tenantId, locationId: query.locationId };

  const [corrections, disputes, leave, suggestions, alerts] = await Promise.all([
    Correction.find({ ...where, status: 'PENDING' }).sort({ createdAt: 1 }).limit(200).lean<CorrectionDoc[]>(),
    Dispute.find({ ...where, academicSessionId: query.academicSessionId, status: 'OPEN' }).sort({ createdAt: 1 }).limit(200).lean<DisputeDoc[]>(),
    LeaveRequest.find({ ...where, academicSessionId: query.academicSessionId, status: 'PENDING' }).sort({ fromDate: 1 }).limit(200).lean<LeaveRequestDoc[]>(),
    leaveSuggestions(ctx, query.locationId, query.academicSessionId),
    AttendanceAlert.find({ ...where, date, status: 'QUEUED' }).lean<AlertDoc[]>(),
  ]);
  const registers = await AttendanceRegister.find({ tenantId: ctx.tenantId, _id: { $in: [...corrections.map((c) => c.registerId), ...alerts.map((a) => a.registerId)] } }).lean<AttendanceRegisterDoc[]>();
  const [labels, students, users] = await Promise.all([
    registerLabels(ctx, registers),
    studentNames(ctx, [...corrections, ...disputes, ...leave, ...alerts].map((x) => x.studentId)),
    userNames(ctx, [...corrections.map((c) => c.requestedBy), ...disputes.map((d) => d.requestedByUserId), ...leave.map((l) => l.requestedByUserId)]),
  ]);
  const ageFrom = (d: Date) => Math.max(0, daysBetween(new Intl.DateTimeFormat('en-CA', { timeZone: clock.timeZone }).format(d), clock.today));

  const groups: Record<AttendanceAttentionGroup, AttendanceAttentionRowDTO[]> = { MISSING: [], CORRECTIONS: [], LEAVE: [], ROSTER_CHANGED: [], ALERTS: [], UNUSUAL: [] };
  groups.MISSING = missingRows(rows, teachers, clock).sort((a, b) => b.date.localeCompare(a.date) || (a.classLabel ?? '').localeCompare(b.classLabel ?? '', 'en', { numeric: true }));
  groups.ROSTER_CHANGED = await rosterChangedRows(ctx, rows, clock);
  groups.UNUSUAL = await unusualRows(ctx, rows, date, clock);
  groups.CORRECTIONS = [
    ...corrections.map((c) => ({
      ...blank('CORRECTIONS', `correction|${c._id}`, c.date, clock.today),
      cause: `Change ${ATTENDANCE_STATUS_LABELS[c.fromStatus]} to ${ATTENDANCE_STATUS_LABELS[c.toStatus]}`,
      classLabel: labels.get(c.registerId)?.classLabel ?? null,
      who: users.get(c.requestedBy) ?? 'Someone',
      ageDays: ageFrom(c.createdAt),
      impact: `${students.get(c.studentId) ?? 'Student'} on ${c.date}. Waiting for someone to approve or reject.`,
      actions: ['REVIEW_CORRECTION' as const],
      registerId: c.registerId,
      correctionId: c._id,
      studentId: c.studentId,
      studentName: students.get(c.studentId) ?? null,
    })),
    ...disputes.map((d) => ({
      ...blank('CORRECTIONS', `dispute|${d._id}`, d.date, clock.today),
      cause: 'A parent asked the school to check a day',
      who: users.get(d.requestedByUserId) ?? 'Parent',
      ageDays: ageFrom(d.createdAt),
      impact: `${students.get(d.studentId) ?? 'Student'} on ${d.date}: "${d.message}"`,
      actions: ['REVIEW_DISPUTE' as const],
      disputeId: d._id,
      studentId: d.studentId,
      studentName: students.get(d.studentId) ?? null,
    })),
  ];
  groups.LEAVE = [
    ...leave.map((l) => ({
      ...blank('LEAVE', `leave|${l._id}`, l.fromDate, clock.today),
      cause: `Leave request: ${plural(l.requestedDates.length, 'school day')}`,
      who: users.get(l.requestedByUserId) ?? 'Parent',
      ageDays: ageFrom(l.createdAt),
      impact: `${students.get(l.studentId) ?? 'Student'}, ${l.fromDate}${l.toDate !== l.fromDate ? ` to ${l.toDate}` : ''}.`,
      actions: ['REVIEW_LEAVE' as const],
      leaveRequestId: l._id,
      studentId: l.studentId,
      studentName: students.get(l.studentId) ?? null,
    })),
    ...suggestions.flatMap((l) =>
      l.days
        .filter((d) => d.suggestion)
        .map((d) => ({
          ...blank('LEAVE', `suggestion|${l.leaveRequestId}|${d.date}`, d.date, clock.today),
          cause: `Absent on an approved leave day: change to ${ATTENDANCE_STATUS_LABELS[d.suggestion!.toStatus]}?`,
          classLabel: l.classLabel,
          who: l.requestedBy,
          impact: `${l.studentName} on ${d.date}. The mark is not changed until someone presses Apply.`,
          actions: ['APPLY_SUGGESTION' as const, 'REVIEW_LEAVE' as const],
          registerId: d.suggestion!.registerIds[0] ?? null,
          leaveRequestId: l.leaveRequestId,
          studentId: l.studentId,
          studentName: l.studentName,
        })),
    ),
  ];
  groups.ALERTS = alerts.map((a) => ({
    ...blank('ALERTS', `alert|${a._id}`, a.date, clock.today),
    severity: 'INFO' as const,
    cause: `Parents will be told: ${ATTENDANCE_STATUS_LABELS[a.markStatus]}`,
    classLabel: labels.get(a.registerId)?.classLabel ?? null,
    impact: `${students.get(a.studentId) ?? 'Student'}. Sent from ${a.sendAfter}. A correction tells them once more.`,
    actions: ['OPEN_REGISTER' as const],
    registerId: a.registerId,
    studentId: a.studentId,
    studentName: students.get(a.studentId) ?? null,
  }));

  const today = rows.filter((r) => r.date === date);
  return {
    locationId: query.locationId,
    academicSessionId: query.academicSessionId,
    date,
    from,
    pulse: { ...pulseOf(today), corrections: groups.CORRECTIONS.length, leave: groups.LEAVE.length, alerts: groups.ALERTS.length },
    groups: ATTENDANCE_ATTENTION_GROUPS.map((g) => ({ group: g, ...ATTENDANCE_ATTENTION_LABELS[g], count: groups[g].length, rows: groups[g] })),
  };
}

// ───────────────────────────────────────────────────────────── actions

const keyOf = (t: RegisterTargetData) => `${t.kind === 'DAILY' ? 'D' : 'P'}|${t.sectionOfferingId ?? t.timetableEntryId}|${t.date}`;

/** The target as it runs on that day; a cancelled lesson or a missing section answers with plain words instead of throwing. */
async function targetFor(ctx: ServiceContext, t: RegisterTargetData): Promise<{ target: RegisterTarget } | { skip: string }> {
  try {
    return { target: t.kind === 'DAILY' ? await dailyTarget(ctx, t.sectionOfferingId!, t.date) : await periodTarget(ctx, t.timetableEntryId!, t.date) };
  } catch (err) {
    if (err instanceof AppError && err.code === 'OCCURRENCE_CANCELLED') return { skip: 'The lesson is cancelled, so there is nothing to mark.' };
    if (err instanceof AppError && err.code === 'NOT_FOUND') return { skip: 'Not found.' };
    throw err;
  }
}

const calendars = () => {
  const cache = new Map<string, Promise<CampusCalendar>>();
  return (ctx: ServiceContext, t: RegisterTarget) => {
    const key = `${t.locationId}|${t.academicSessionId}`;
    if (!cache.has(key)) cache.set(key, campusCalendar(ctx, t.locationId, t.academicSessionId));
    return cache.get(key)!;
  };
};

/**
 * Reminds the teachers of each chosen register (an outbox event; Communication sends it). One reminder per register per day. Skipped,
 * with the reason: already submitted, cancelled or closed as not held, no school, not come yet, too late for the teacher, no teacher, or
 * already reminded today.
 */
export async function sendReminders(ctx: ServiceContext, data: SendRemindersData): Promise<AttendanceBulkResultDTO> {
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  const school = await requireSchool(ctx);
  const calOf = calendars();
  const items: AttendanceBulkResultDTO['items'] = [];
  for (const item of data.items) {
    const key = keyOf(item);
    const skip = (reason: string) => items.push({ key, ok: false, reason });
    const found = await targetFor(ctx, item);
    if ('skip' in found) {
      skip(found.skip);
      continue;
    }
    const t = found.target;
    if (!inScope(scope, t.locationId)) {
      skip('Not found.');
      continue;
    }
    const cal = await calOf(ctx, t);
    const day = cal.day(t.date);
    if (t.date > clock.today) skip('This day has not come yet.');
    else if (!day.ok || !day.policy) skip(day.reason ?? 'No attendance rules for this day.');
    else if (await AttendanceRegister.exists({ tenantId: ctx.tenantId, registerKey: t.registerKey, status: { $ne: 'DRAFT' } })) skip('Already submitted.');
    else if (await NotHeld.exists({ tenantId: ctx.tenantId, registerKey: t.registerKey, revokedAt: null })) skip('Closed as not held.');
    else if (daysBetween(t.date, clock.today) > day.policy.backDays) skip('Too late for the teacher to mark. Open the register instead.');
    else if (await Reminder.exists({ tenantId: ctx.tenantId, registerKey: t.registerKey, sentOn: clock.today })) skip('Already reminded today.');
    else {
      const teachers = await ownersOf(ctx, t);
      if (teachers.length === 0) {
        skip('No teacher is named for this class. Use Let Someone Else Mark.');
        continue;
      }
      try {
        await withTransaction(async (db) => {
          const [doc] = await Reminder.create([{ tenantId: ctx.tenantId, schoolId: school._id, locationId: t.locationId, registerKey: t.registerKey, date: t.date, sentOn: clock.today, toEmployeeIds: teachers, sentBy: ctx.userId, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
          await recordAttendanceAudit(ctx, db, { entityType: 'attendance_register', entityId: doc!._id, action: 'attendance_register.reminder_sent', locationId: t.locationId, metadata: { registerKey: t.registerKey, date: t.date, toEmployeeIds: teachers } });
          await emitAttendanceEvent(db, ctx.tenantId, 'attendance.reminder.requested', { registerKey: t.registerKey, date: t.date, classLabel: t.classLabel, toEmployeeIds: teachers });
        });
        items.push({ key, ok: true, reason: null });
      } catch (err) {
        if (!duplicateKeyFields(err)) throw err;
        skip('Already reminded today.');
      }
    }
  }
  const done = items.filter((i) => i.ok).length;
  const skipped = items.length - done;
  const reasons = [...new Set(items.filter((i) => !i.ok).map((i) => i.reason))];
  return { done, skipped, message: `${done} sent, ${skipped} skipped${skipped ? `: ${reasons.join(' ')}` : '.'}`, items };
}

const notHeldDTO = (d: NotHeldDoc): NotHeldDTO => ({ notHeldId: d._id, key: d.registerKey, date: d.date, reason: d.reason, createdAt: d.createdAt.toISOString() });

/** "This class or lesson was never held": it stops being Missing. Refused when attendance is already in (use a correction). */
export async function markNotHeld(ctx: ServiceContext, data: MarkNotHeldData): Promise<NotHeldDTO> {
  const clock = await clockOf(ctx);
  const found = await targetFor(ctx, data.target);
  if ('skip' in found) throw new AppError(found.skip === 'Not found.' ? 'NOT_FOUND' : 'CONFLICT', found.skip === 'Not found.' ? undefined : 'The timetable already cancelled this lesson. There is nothing to close.');
  const t = found.target;
  await assertCampus(ctx, await attendanceScope(ctx, clock.today), t.locationId, 'attendance_register', t.registerKey);
  if (t.date > clock.today) throw new AppError('DATE_IN_FUTURE');
  const day = (await campusCalendar(ctx, t.locationId, t.academicSessionId)).day(t.date);
  if (!day.ok) throw new AppError('NOT_A_SCHOOL_DAY', day.reason ?? undefined);
  if (await AttendanceRegister.exists({ tenantId: ctx.tenantId, registerKey: t.registerKey, status: { $ne: 'DRAFT' } })) throw new AppError('ALREADY_SUBMITTED', 'Attendance for this class is already submitted. Use a correction to change a mark.');
  const school = await requireSchool(ctx);
  try {
    const id = await withTransaction(async (db) => {
      const [doc] = await NotHeld.create([{ tenantId: ctx.tenantId, schoolId: school._id, locationId: t.locationId, academicSessionId: t.academicSessionId, registerKey: t.registerKey, kind: t.kind, date: t.date, reason: data.reason, createdBy: ctx.userId, updatedBy: ctx.userId }], { session: db });
      await recordAttendanceAudit(ctx, db, { entityType: 'attendance_register', entityId: doc!._id, action: 'attendance_register.not_held', locationId: t.locationId, metadata: { registerKey: t.registerKey, date: t.date, reason: data.reason } });
      await emitAttendanceEvent(db, ctx.tenantId, 'attendance.register.not_held', { registerKey: t.registerKey, date: t.date, locationId: t.locationId });
      return doc!._id;
    });
    return notHeldDTO((await NotHeld.findOne({ _id: id, tenantId: ctx.tenantId }).lean<NotHeldDoc>())!);
  } catch (err) {
    if (duplicateKeyFields(err)) throw new AppError('CONFLICT', 'This class is already closed as not held.');
    throw err;
  }
}

export async function undoNotHeld(ctx: ServiceContext, id: string): Promise<void> {
  const doc = await NotHeld.findOne({ _id: id, tenantId: ctx.tenantId, revokedAt: null }).lean<NotHeldDoc>();
  if (!doc) throw AppError.notFound('Not found.');
  await assertCampus(ctx, await attendanceScope(ctx, (await clockOf(ctx)).today), doc.locationId, 'attendance_register', doc.registerKey);
  await withTransaction(async (db) => {
    await NotHeld.updateOne({ _id: id, tenantId: ctx.tenantId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: ctx.userId, updatedBy: ctx.userId } }, { session: db });
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_register', entityId: id, action: 'attendance_register.not_held_undone', locationId: doc.locationId, metadata: { registerKey: doc.registerKey, date: doc.date } });
  });
}
