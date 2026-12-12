import type { ClientSession } from 'mongoose';
import type { AcceptDisputeData, AttendanceReason, AttendanceStatus, CorrectionDTO, CorrectionSource, CreateCorrectionData, DisputeDTO, ListCorrectionsQuery } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { afterCorrection, officialKind } from './alerts';
import { attendanceScope, clockOf, emitAttendanceEvent, inScope, recordAttendanceAudit, requireSchool, type SchoolClock } from './context';
import { AttendanceMark, AttendanceRegister, Correction, DailySummary, Dispute, MarkHistory, type AttendanceMarkDoc, type AttendanceRegisterDoc, type CorrectionDoc, type DisputeDoc } from './models';
import { registerLabels, sectionFacts, studentNames, userNames } from './names';
import { loadPolicy, loadRegister, lockIfDue, targetOf } from './register.service';
import { rebuildDays } from './summary';
import { authorityFor } from './target';

/**
 * Corrections: the only way a submitted mark changes. The old mark stays in `attendance_mark_history`; approving writes a new revision of
 * the mark, updates the register's counts, rebuilds the student's Day Summary and, if the parent was told "Absent", writes one correction
 * event, all in one transaction. A rejection changes nothing.
 *
 *   request   a teacher of the class (or the office) asks; `attendance:correction:request`
 *   approve   someone else with `attendance:correction:approve`. The teacher who submitted may fix their own register the same day
 *             without a second person when the rules allow it ("same-day self-correction").
 *   withdraw  the requester, while it waits
 *
 * Approved leave and a parent's "Report An Error" also end up here (source LEAVE / DISPUTE), with the parent as the requester, so the
 * person who approves is never the person who asked.
 */

/** Present never carries a reason. */
export const reasonFor = (to: AttendanceStatus, reason: AttendanceReason | null | undefined) => (to === 'PRESENT' ? null : (reason ?? null));

// ───────────────────────────────────────────────────────────── DTOs

async function toDTOs(ctx: ServiceContext, docs: CorrectionDoc[], options: { history?: boolean } = {}): Promise<CorrectionDTO[]> {
  if (docs.length === 0) return [];
  const registers = await AttendanceRegister.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(docs.map((d) => d.registerId))] } }).lean<AttendanceRegisterDoc[]>();
  const regOf = new Map(registers.map((r) => [r._id, r]));
  const [labels, students, users] = await Promise.all([registerLabels(ctx, registers), studentNames(ctx, docs.map((d) => d.studentId)), userNames(ctx, docs.flatMap((d) => [d.requestedBy, d.decidedBy ?? '']))]);
  const history = options.history ? await MarkHistory.find({ tenantId: ctx.tenantId, markId: { $in: docs.map((d) => d.markId) } }).sort({ revision: 1 }).lean() : [];
  const historyUsers = await userNames(ctx, history.map((h) => h.changedBy));
  const approver = can(ctx, 'attendance:correction:approve');
  const person = (userId: string) => ({ userId, employeeId: null, fullName: users.get(userId) ?? 'Someone' });
  return docs.map((d) => {
    const reg = regOf.get(d.registerId);
    return {
      correctionId: d._id,
      registerId: d.registerId,
      kind: reg?.kind ?? 'DAILY',
      date: d.date,
      locationId: d.locationId,
      classLabel: labels.get(d.registerId)?.classLabel ?? '',
      subjectName: labels.get(d.registerId)?.subjectName ?? null,
      studentId: d.studentId,
      studentName: students.get(d.studentId) ?? 'Student',
      fromStatus: d.fromStatus,
      toStatus: d.toStatus,
      toReason: d.toReason,
      note: d.note,
      status: d.status,
      source: d.source ?? 'REQUEST',
      leaveRequestId: d.leaveRequestId ?? null,
      disputeId: d.disputeId ?? null,
      requestedBy: person(d.requestedBy),
      requestedAt: d.createdAt.toISOString(),
      decidedBy: d.decidedBy ? person(d.decidedBy) : null,
      decidedAt: d.decidedAt?.toISOString() ?? null,
      decisionNote: d.decisionNote,
      selfApproved: d.selfApproved ?? false,
      canDecide: d.status === 'PENDING' && approver && d.requestedBy !== ctx.userId,
      canWithdraw: d.status === 'PENDING' && d.requestedBy === ctx.userId,
      history: history.filter((h) => h.markId === d.markId).map((h) => ({ revision: h.revision, status: h.status, reason: h.reason, source: h.source, changedBy: historyUsers.get(h.changedBy) ?? 'Someone', changedAt: h.changedAt.toISOString() })),
    };
  });
}

async function loadCorrection(ctx: ServiceContext, id: string, db?: ClientSession): Promise<CorrectionDoc> {
  const doc = await Correction.findOne({ _id: id, tenantId: ctx.tenantId }).session(db ?? null).lean<CorrectionDoc>();
  if (!doc) throw AppError.notFound('Correction not found.');
  return doc;
}

/** Approvers see their campuses; anyone else sees only what they asked for. Everything else is a 404. */
async function assertCanSee(ctx: ServiceContext, doc: CorrectionDoc, clock: SchoolClock) {
  if (doc.requestedBy === ctx.userId) return;
  if (can(ctx, 'attendance:correction:approve') && inScope(await attendanceScope(ctx, clock.today), doc.locationId)) return;
  throw AppError.notFound('Correction not found.');
}

// ───────────────────────────────────────────────────────────── applying a correction (inside a transaction)

/** Writes the new revision of the mark and everything that follows from it. The caller has checked who may do it. */
export async function applyCorrection(ctx: ServiceContext, db: ClientSession, correction: CorrectionDoc, clock: SchoolClock, decision: { note: string | null; selfApproved: boolean }) {
  const mark = await AttendanceMark.findOne({ _id: correction.markId, tenantId: ctx.tenantId }).session(db).lean<AttendanceMarkDoc>();
  if (!mark) throw AppError.notFound('Mark not found.');
  if (mark.status !== correction.fromStatus) throw new AppError('MARK_CHANGED');
  const reg = await loadRegister(ctx, correction.registerId, db);
  const policy = await loadPolicy(ctx, reg.policyId);
  const now = new Date();
  const revision = mark.revision + 1;
  await AttendanceMark.updateOne({ _id: mark._id, tenantId: ctx.tenantId, revision: mark.revision }, { $set: { status: correction.toStatus, reason: correction.toReason, note: null, revision, markedBy: ctx.userId, markedAt: now, updatedBy: ctx.userId } }, { session: db });
  await MarkHistory.create(
    [{ tenantId: ctx.tenantId, schoolId: mark.schoolId, markId: mark._id, registerId: reg._id, studentId: mark.studentId, date: mark.date, revision, status: correction.toStatus, reason: correction.toReason, note: null, source: 'CORRECTION', correctionId: correction._id, changedBy: ctx.userId, changedAt: now }],
    { session: db },
  );
  if (reg.counts && correction.fromStatus !== correction.toStatus) {
    await AttendanceRegister.updateOne({ _id: reg._id, tenantId: ctx.tenantId }, { $inc: { [`counts.${correction.fromStatus}`]: -1, [`counts.${correction.toStatus}`]: 1 } }, { session: db });
  }
  const res = await Correction.updateOne(
    { _id: correction._id, tenantId: ctx.tenantId, status: 'PENDING' },
    { $set: { status: 'APPROVED', decidedBy: ctx.userId, decidedAt: now, decisionNote: decision.note, selfApproved: decision.selfApproved, updatedBy: ctx.userId } },
    { session: db },
  );
  if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
  const before = await DailySummary.findOne({ tenantId: ctx.tenantId, studentId: mark.studentId, date: mark.date }).session(db).select('status attended eligible').lean();
  await rebuildDays(ctx, mark.schoolId, [mark.studentId], mark.date, db);
  const after = await DailySummary.findOne({ tenantId: ctx.tenantId, studentId: mark.studentId, date: mark.date }).session(db).select('status attended eligible').lean();
  await recordAttendanceAudit(ctx, db, {
    entityType: 'attendance_correction',
    entityId: correction._id,
    action: 'attendance_correction.approved',
    locationId: correction.locationId,
    changes: [
      { field: 'markStatus', from: correction.fromStatus, to: correction.toStatus },
      { field: 'dayStatus', from: before?.status ?? null, to: after?.status ?? null },
    ],
    metadata: { registerId: reg._id, studentId: mark.studentId, date: mark.date, markRevision: revision, source: correction.source, selfApproved: decision.selfApproved },
  });
  await emitAttendanceEvent(db, ctx.tenantId, 'attendance.correction.approved', { correctionId: correction._id, registerId: reg._id, studentId: mark.studentId, date: mark.date, from: correction.fromStatus, to: correction.toStatus });
  await afterCorrection(ctx, db, { schoolId: mark.schoolId, registerId: reg._id, kind: reg.kind, date: mark.date, locationId: reg.locationId, studentId: mark.studentId, from: correction.fromStatus, to: correction.toStatus, policy, clock });
}

/** Makes a correction row (PENDING) inside the caller's transaction. One open request per mark. */
export async function insertCorrection(
  ctx: ServiceContext,
  db: ClientSession,
  input: { schoolId: string; reg: AttendanceRegisterDoc; mark: AttendanceMarkDoc; toStatus: AttendanceStatus; toReason: AttendanceReason | null; note: string; source: CorrectionSource; requestedBy: string; leaveRequestId?: string | null; disputeId?: string | null },
): Promise<CorrectionDoc> {
  if (await Correction.exists({ tenantId: ctx.tenantId, markId: input.mark._id, status: 'PENDING' }).session(db)) throw new AppError('CORRECTION_PENDING');
  const [doc] = await Correction.create(
    [
      {
        tenantId: ctx.tenantId, schoolId: input.schoolId, locationId: input.reg.locationId, registerId: input.reg._id, markId: input.mark._id, studentId: input.mark.studentId, date: input.mark.date,
        fromStatus: input.mark.status, toStatus: input.toStatus, toReason: input.toReason, note: input.note, status: 'PENDING', source: input.source, leaveRequestId: input.leaveRequestId ?? null,
        disputeId: input.disputeId ?? null, requestedBy: input.requestedBy, createdBy: ctx.userId, updatedBy: ctx.userId,
      },
    ],
    { session: db },
  );
  const correction = doc!.toObject() as CorrectionDoc;
  await recordAttendanceAudit(ctx, db, {
    entityType: 'attendance_correction', entityId: correction._id, action: 'attendance_correction.requested', locationId: input.reg.locationId,
    changes: [{ field: 'markStatus', from: input.mark.status, to: input.toStatus }], metadata: { registerId: input.reg._id, studentId: input.mark.studentId, date: input.mark.date, source: input.source },
  });
  await emitAttendanceEvent(db, ctx.tenantId, 'attendance.correction.requested', { correctionId: correction._id, registerId: input.reg._id, studentId: input.mark.studentId, date: input.mark.date });
  return correction;
}

// ───────────────────────────────────────────────────────────── request, decide, withdraw

export async function requestCorrection(ctx: ServiceContext, data: CreateCorrectionData): Promise<CorrectionDTO> {
  const clock = await clockOf(ctx);
  const scope = await attendanceScope(ctx, clock.today);
  let reg = await loadRegister(ctx, data.registerId);
  const target = await targetOf(ctx, reg, { allowCancelled: reg.status !== 'DRAFT' });
  await authorityFor(ctx, scope, target);
  if (reg.status === 'DRAFT') throw new AppError('REGISTER_NOT_SUBMITTED');
  const policy = await loadPolicy(ctx, reg.policyId);
  reg = await lockIfDue(ctx, reg, policy, clock.today);
  const mark = await AttendanceMark.findOne({ tenantId: ctx.tenantId, registerId: reg._id, studentId: data.studentId }).lean<AttendanceMarkDoc>();
  if (!mark) throw AppError.notFound('This student has no mark on this register.');
  const toReason = reasonFor(data.toStatus, data.toReason);
  if (mark.status === data.toStatus && (mark.reason ?? null) === toReason) throw AppError.validation({ toStatus: 'This is already the mark. Choose a different one.' });
  // The teacher who submitted may fix their own register on the same day, before it locks, when the rules allow it.
  const self = policy.sameDaySelfCorrection && reg.submittedBy === ctx.userId && reg.date === clock.today && reg.status === 'SUBMITTED';
  const school = await requireSchool(ctx);
  const id = await withTransaction(async (db) => {
    const correction = await insertCorrection(ctx, db, { schoolId: school._id, reg, mark, toStatus: data.toStatus, toReason, note: data.note, source: 'REQUEST', requestedBy: ctx.userId });
    if (self) await applyCorrection(ctx, db, correction, clock, { note: 'Fixed the same day by the teacher who submitted.', selfApproved: true });
    return correction._id;
  });
  return getCorrection(ctx, id);
}

export async function approveCorrection(ctx: ServiceContext, id: string, message: string | null | undefined): Promise<CorrectionDTO> {
  const clock = await clockOf(ctx);
  const doc = await loadCorrection(ctx, id);
  await assertCanSee(ctx, doc, clock);
  if (!can(ctx, 'attendance:correction:approve')) throw new AppError('FORBIDDEN', undefined, { required: ['attendance:correction:approve'] });
  if (doc.status !== 'PENDING') throw new AppError('REQUEST_DECIDED');
  if (doc.requestedBy === ctx.userId) throw new AppError('SELF_APPROVAL_BLOCKED', 'Someone else has to approve a correction you asked for.');
  await withTransaction(async (db) => applyCorrection(ctx, db, await loadCorrection(ctx, id, db), clock, { note: message?.trim() || null, selfApproved: false }));
  return getCorrection(ctx, id);
}

export async function rejectCorrection(ctx: ServiceContext, id: string, message: string): Promise<CorrectionDTO> {
  const clock = await clockOf(ctx);
  const doc = await loadCorrection(ctx, id);
  await assertCanSee(ctx, doc, clock);
  if (!can(ctx, 'attendance:correction:approve')) throw new AppError('FORBIDDEN', undefined, { required: ['attendance:correction:approve'] });
  if (doc.status !== 'PENDING') throw new AppError('REQUEST_DECIDED');
  if (doc.requestedBy === ctx.userId) throw new AppError('SELF_APPROVAL_BLOCKED', 'Someone else has to decide a correction you asked for. You can withdraw it.');
  await withTransaction(async (db) => {
    const res = await Correction.updateOne({ _id: id, tenantId: ctx.tenantId, status: 'PENDING' }, { $set: { status: 'REJECTED', decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: message, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_correction', entityId: id, action: 'attendance_correction.rejected', locationId: doc.locationId, changes: [{ field: 'status', from: 'PENDING', to: 'REJECTED' }], metadata: { registerId: doc.registerId, studentId: doc.studentId, date: doc.date } });
    await emitAttendanceEvent(db, ctx.tenantId, 'attendance.correction.rejected', { correctionId: id, registerId: doc.registerId, studentId: doc.studentId, date: doc.date });
  });
  return getCorrection(ctx, id);
}

export async function withdrawCorrection(ctx: ServiceContext, id: string): Promise<CorrectionDTO> {
  const doc = await loadCorrection(ctx, id);
  if (doc.requestedBy !== ctx.userId) throw AppError.notFound('Correction not found.');
  if (doc.status !== 'PENDING') throw new AppError('REQUEST_DECIDED');
  await withTransaction(async (db) => {
    const res = await Correction.updateOne({ _id: id, tenantId: ctx.tenantId, status: 'PENDING' }, { $set: { status: 'WITHDRAWN', decidedAt: new Date(), updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_correction', entityId: id, action: 'attendance_correction.withdrawn', locationId: doc.locationId, changes: [{ field: 'status', from: 'PENDING', to: 'WITHDRAWN' }] });
  });
  return getCorrection(ctx, id);
}

export async function getCorrection(ctx: ServiceContext, id: string): Promise<CorrectionDTO> {
  const doc = await loadCorrection(ctx, id);
  await assertCanSee(ctx, doc, await clockOf(ctx));
  return (await toDTOs(ctx, [doc], { history: true }))[0]!;
}

/** Approvers see the requests at their campuses; everyone else (or `mine=true`) sees their own. Newest first, at most 200. */
export async function listCorrections(ctx: ServiceContext, query: ListCorrectionsQuery): Promise<CorrectionDTO[]> {
  const clock = await clockOf(ctx);
  const own = query.mine === 'true' || !can(ctx, 'attendance:correction:approve');
  const scope = await attendanceScope(ctx, clock.today);
  const where: Record<string, unknown> = { tenantId: ctx.tenantId };
  if (own) where.requestedBy = ctx.userId;
  else if (query.locationId) where.locationId = query.locationId;
  else if (!scope.all) where.locationId = { $in: scope.locationIds };
  if (query.status) where.status = query.status;
  if (query.registerId) where.registerId = query.registerId;
  if (query.studentId) where.studentId = query.studentId;
  const docs = await Correction.find(where).sort({ createdAt: -1 }).limit(200).lean<CorrectionDoc[]>();
  return toDTOs(ctx, own ? docs : docs.filter((d) => inScope(scope, d.locationId)));
}

// ───────────────────────────────────────────────────────────── a parent's "Report An Error", on the school's side

export async function disputeDTOs(ctx: ServiceContext, docs: DisputeDoc[]): Promise<DisputeDTO[]> {
  if (docs.length === 0) return [];
  const names = await studentNames(ctx, docs.map((d) => d.studentId));
  const summaries = await DailySummary.find({ tenantId: ctx.tenantId, $or: docs.map((d) => ({ studentId: d.studentId, date: d.date })) }).select('studentId date status sectionOfferingId').lean<{ studentId: string; date: string; status: DisputeDTO['mark']; sectionOfferingId: string }[]>();
  const facts = await sectionFacts(ctx, summaries.map((s) => s.sectionOfferingId));
  return docs.map((d) => {
    const day = summaries.find((s) => s.studentId === d.studentId && s.date === d.date);
    return {
      disputeId: d._id, studentId: d.studentId, studentName: names.get(d.studentId) ?? 'Student', classLabel: day ? (facts.get(day.sectionOfferingId)?.label ?? null) : null, date: d.date, message: d.message,
      status: d.status, mark: day?.status ?? null, response: d.response, correctionId: d.correctionId, createdAt: d.createdAt.toISOString(), decidedAt: d.decidedAt?.toISOString() ?? null,
    };
  });
}

async function loadDispute(ctx: ServiceContext, id: string, clock: SchoolClock): Promise<DisputeDoc> {
  const doc = await Dispute.findOne({ _id: id, tenantId: ctx.tenantId }).lean<DisputeDoc>();
  if (!doc || !inScope(await attendanceScope(ctx, clock.today), doc.locationId)) throw AppError.notFound('Request not found.');
  return doc;
}

export async function listDisputes(ctx: ServiceContext, query: { locationId?: string; status?: DisputeDoc['status'] }): Promise<DisputeDTO[]> {
  const scope = await attendanceScope(ctx, (await clockOf(ctx)).today);
  const docs = await Dispute.find({ tenantId: ctx.tenantId, ...(query.locationId ? { locationId: query.locationId } : scope.all ? {} : { locationId: { $in: scope.locationIds } }), ...(query.status ? { status: query.status } : {}) })
    .sort({ createdAt: -1 })
    .limit(200)
    .lean<DisputeDoc[]>();
  return disputeDTOs(ctx, docs.filter((d) => inScope(scope, d.locationId)));
}

/**
 * Accepting a parent's request turns it into a correction request (the parent is the requester), which an approver then decides. The mark
 * itself never changes here. With several lessons on the day, the register must be named.
 */
export async function acceptDispute(ctx: ServiceContext, id: string, data: AcceptDisputeData): Promise<{ dispute: DisputeDTO; correction: CorrectionDTO }> {
  const clock = await clockOf(ctx);
  const doc = await loadDispute(ctx, id, clock);
  if (doc.status !== 'OPEN') throw new AppError('REQUEST_DECIDED');
  const summary = await DailySummary.findOne({ tenantId: ctx.tenantId, studentId: doc.studentId, date: doc.date }).lean<{ registerIds: string[] }>();
  const registerId = data.registerId ?? (summary?.registerIds.length === 1 ? summary.registerIds[0] : undefined);
  if (!registerId) throw AppError.validation({ registerId: 'Choose which register to correct.' });
  const reg = await loadRegister(ctx, registerId);
  const mark = await AttendanceMark.findOne({ tenantId: ctx.tenantId, registerId, studentId: doc.studentId, date: doc.date }).lean<AttendanceMarkDoc>();
  if (!mark) throw AppError.validation({ registerId: 'This student has no mark on that register.' });
  const policy = await loadPolicy(ctx, reg.policyId);
  if (reg.kind !== officialKind(policy.mode)) throw AppError.validation({ registerId: 'Choose the register that counts for the day.' });
  const toReason = reasonFor(data.toStatus, data.toReason);
  if (mark.status === data.toStatus && (mark.reason ?? null) === toReason) throw AppError.validation({ toStatus: 'This is already the mark. Choose a different one, or decline the request.' });
  const school = await requireSchool(ctx);
  const correctionId = await withTransaction(async (db) => {
    const correction = await insertCorrection(ctx, db, { schoolId: school._id, reg, mark, toStatus: data.toStatus, toReason, note: data.note?.trim() || `Parent asked: ${doc.message}`.slice(0, 300), source: 'DISPUTE', requestedBy: doc.requestedByUserId, disputeId: doc._id });
    const res = await Dispute.updateOne({ _id: id, tenantId: ctx.tenantId, status: 'OPEN' }, { $set: { status: 'ACCEPTED', decidedBy: ctx.userId, decidedAt: new Date(), correctionId: correction._id, response: 'The school is checking this day.', updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_dispute', entityId: id, action: 'attendance_dispute.accepted', locationId: doc.locationId, changes: [{ field: 'status', from: 'OPEN', to: 'ACCEPTED' }], metadata: { correctionId: correction._id } });
    return correction._id;
  });
  const fresh = (await Dispute.findOne({ _id: id, tenantId: ctx.tenantId }).lean<DisputeDoc>())!;
  return { dispute: (await disputeDTOs(ctx, [fresh]))[0]!, correction: await getCorrection(ctx, correctionId) };
}

export async function declineDispute(ctx: ServiceContext, id: string, message: string): Promise<DisputeDTO> {
  const clock = await clockOf(ctx);
  const doc = await loadDispute(ctx, id, clock);
  if (doc.status !== 'OPEN') throw new AppError('REQUEST_DECIDED');
  await withTransaction(async (db) => {
    const res = await Dispute.updateOne({ _id: id, tenantId: ctx.tenantId, status: 'OPEN' }, { $set: { status: 'DECLINED', decidedBy: ctx.userId, decidedAt: new Date(), response: message, updatedBy: ctx.userId } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('REQUEST_DECIDED');
    await recordAttendanceAudit(ctx, db, { entityType: 'attendance_dispute', entityId: id, action: 'attendance_dispute.declined', locationId: doc.locationId, changes: [{ field: 'status', from: 'OPEN', to: 'DECLINED' }] });
  });
  return (await disputeDTOs(ctx, [(await Dispute.findOne({ _id: id, tenantId: ctx.tenantId }).lean<DisputeDoc>())!]))[0]!;
}
