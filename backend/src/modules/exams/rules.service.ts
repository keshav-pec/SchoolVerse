import type { ClientSession } from 'mongoose';
import {
  type AddExamRulesClassesData,
  type CreateExamRulesData,
  type ExamRevisionData,
  type ExamRulesContent,
  type ExamRulesDTO,
  type ExamRulesOverviewDTO,
  type ExamSimulationDTO,
  type ExamSubjectRulesDTO,
  type SaveExamRulesData,
  type SendBackExamRulesData,
  type SimulateExamRulesData,
} from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { ClassOffering, SubjectOffering } from '../academic/offering.model';
import { AcademicSession } from '../academic/session.model';
import { marksText, parseCell, subjectResult, hundredths, type Cell } from './calc';
import { assertCampus, assertNotMaker, assertSessionOpen, campusAndSession, emitExamEvent, loadSession, recordExamAudit, requireSchool, subjectNames } from './context';
import { ExamRules, type ExamRulesDoc } from './models';
import { checkRules, hasErrors, type RulesFacts } from './rules.check';
import { baseContent, nextGroupKey, starterGroup, withStarterGroup } from './starters';

/** Exam Rules: one versioned set per campus + session. Draft → waiting for approval → approved (by someone else) → in use. */

// ───────────────────────────────────────────────────────────── what the campus has

export async function rulesFacts(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<RulesFacts & { classOrder: Map<string, number>; classIdOf: Map<string, string> }> {
  const classes = await ClassOffering.find({ tenantId: ctx.tenantId, sessionId: academicSessionId, locationId, status: 'ACTIVE' }).select('displayName sequenceOrder classId').lean<{ _id: string; displayName: string; sequenceOrder: number; classId: string }[]>();
  const offerings = classes.length
    ? await SubjectOffering.find({ tenantId: ctx.tenantId, classOfferingId: { $in: classes.map((c) => c._id) }, status: 'ACTIVE' }).select('classOfferingId subjectId').lean<{ classOfferingId: string; subjectId: string }[]>()
    : [];
  const subjectsOfClass = new Map<string, Set<string>>(classes.map((c) => [c._id, new Set<string>()]));
  for (const o of offerings) subjectsOfClass.get(o.classOfferingId)?.add(o.subjectId);
  return {
    classIds: new Set(classes.map((c) => c._id)),
    subjectsOfClass,
    classNames: new Map(classes.map((c) => [c._id, c.displayName])),
    subjectNames: await subjectNames(ctx, offerings.map((o) => o.subjectId)),
    classOrder: new Map(classes.map((c) => [c._id, c.sequenceOrder])),
    classIdOf: new Map(classes.map((c) => [c._id, c.classId])),
  };
}

export async function rulesDTO(ctx: ServiceContext, doc: ExamRulesDoc, known?: RulesFacts): Promise<ExamRulesDTO> {
  const facts = known ?? (await rulesFacts(ctx, doc.locationId, doc.academicSessionId));
  const content = doc.content;
  const subjectIds = content.classes.flatMap((g) => g.subjects.map((s) => s.subjectId));
  const missingNames = subjectIds.filter((id) => !facts.subjectNames.has(id));
  const extra = missingNames.length ? await subjectNames(ctx, missingNames) : new Map<string, string>();
  return {
    rulesId: doc._id,
    locationId: doc.locationId,
    academicSessionId: doc.academicSessionId,
    status: doc.status,
    versionNumber: doc.versionNumber,
    revision: doc.revision,
    starter: doc.starter,
    ...content,
    needsBoardCheck: !content.checkedBy,
    problems: checkRules(content, facts),
    classNames: Object.fromEntries(content.classes.flatMap((g) => g.classOfferingIds).map((id) => [id, facts.classNames.get(id) ?? 'Class not found'])),
    subjectNames: Object.fromEntries(subjectIds.map((id) => [id, facts.subjectNames.get(id) ?? extra.get(id) ?? 'Subject not found'])),
    submittedBy: doc.submittedBy,
    submittedAt: doc.submittedAt?.toISOString() ?? null,
    approvedBy: doc.approvedBy,
    approvedAt: doc.approvedAt?.toISOString() ?? null,
    activatedAt: doc.activatedAt?.toISOString() ?? null,
    sentBackNote: doc.sentBackNote,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export async function loadRules(ctx: ServiceContext, rulesId: string, db?: ClientSession): Promise<ExamRulesDoc> {
  const doc = await ExamRules.findOne({ _id: rulesId, tenantId: ctx.tenantId }).session(db ?? null).lean<ExamRulesDoc>();
  if (!doc) throw AppError.notFound('Exam Rules not found.');
  await assertCampus(ctx, doc.locationId, 'exam_rules', rulesId, 'Exam Rules not found.');
  return doc;
}

/** The rules in use at a campus this session, or null. */
export function activeRules(ctx: ServiceContext, locationId: string, academicSessionId: string, db?: ClientSession) {
  return ExamRules.findOne({ tenantId: ctx.tenantId, locationId, academicSessionId, status: 'ACTIVE' }).session(db ?? null).lean<ExamRulesDoc>();
}

/** The last session at this campus that has rules to copy. */
async function lastSessionRules(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<{ doc: ExamRulesDoc; sessionName: string } | null> {
  const current = await loadSession(ctx, academicSessionId);
  const earlier = await AcademicSession.find({ tenantId: ctx.tenantId, 'locations.locationId': locationId, startDate: { $lt: current.startDate } }).sort({ startDate: -1 }).select('name').lean<{ _id: string; name: string }[]>();
  for (const s of earlier) {
    const doc = (await activeRules(ctx, locationId, s._id)) ?? (await ExamRules.findOne({ tenantId: ctx.tenantId, locationId, academicSessionId: s._id, versionNumber: { $gt: 0 } }).sort({ versionNumber: -1 }).lean<ExamRulesDoc>());
    if (doc) return { doc, sessionName: s.name };
  }
  return null;
}

export async function rulesOverview(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<ExamRulesOverviewDTO> {
  await campusAndSession(ctx, locationId, academicSessionId);
  const facts = await rulesFacts(ctx, locationId, academicSessionId);
  const docs = await ExamRules.find({ tenantId: ctx.tenantId, locationId, academicSessionId }).lean<ExamRulesDoc[]>();
  const active = docs.find((d) => d.status === 'ACTIVE') ?? null;
  const working = docs.find((d) => d.isWorking) ?? null;
  const last = await lastSessionRules(ctx, locationId, academicSessionId);
  return {
    locationId,
    academicSessionId,
    active: active ? await rulesDTO(ctx, active, facts) : null,
    working: working ? await rulesDTO(ctx, working, facts) : null,
    versions: docs
      .filter((d) => d.versionNumber > 0)
      .sort((a, b) => b.versionNumber - a.versionNumber)
      .map((d) => ({ rulesId: d._id, versionNumber: d.versionNumber, status: d.status, approvedAt: d.approvedAt?.toISOString() ?? null, activatedAt: d.activatedAt?.toISOString() ?? null })),
    lastSession: last ? { rulesId: last.doc._id, sessionName: last.sessionName } : null,
    classes: [...facts.classIds].map((id) => ({ classOfferingId: id, name: facts.classNames.get(id)!, sequence: facts.classOrder.get(id) ?? 0 })).sort((a, b) => a.sequence - b.sequence),
  };
}

export async function getRules(ctx: ServiceContext, rulesId: string): Promise<ExamRulesDTO> {
  return rulesDTO(ctx, await loadRules(ctx, rulesId));
}

// ───────────────────────────────────────────────────────────── create and edit

/** The subjects taught in these classes, by name. */
function subjectsForClasses(facts: RulesFacts, classOfferingIds: string[]): string[] {
  const ids = new Set(classOfferingIds.flatMap((id) => [...(facts.subjectsOfClass.get(id) ?? [])]));
  return [...ids].sort((a, b) => (facts.subjectNames.get(a) ?? '').localeCompare(facts.subjectNames.get(b) ?? ''));
}

function assertClassesFree(content: ExamRulesContent, facts: RulesFacts, classOfferingIds: string[]) {
  for (const id of classOfferingIds) {
    if (!facts.classIds.has(id)) throw AppError.validation({ classOfferingIds: 'One of these classes is not taught at this campus in this session.' });
    if (content.classes.some((g) => g.classOfferingIds.includes(id))) throw AppError.validation({ classOfferingIds: `${facts.classNames.get(id)} already has rules here. Change that group instead.` });
  }
}

/**
 * Copies another version's rules: this session's (to change rules in use) or the last session's (classes are matched by class, so
 * Class VIII stays Class VIII). Only rules are copied: never exams, students or marks.
 */
async function copiedContent(ctx: ServiceContext, sourceId: string, locationId: string, facts: Awaited<ReturnType<typeof rulesFacts>>): Promise<ExamRulesContent> {
  const source = await loadRules(ctx, sourceId);
  if (source.locationId !== locationId) throw AppError.validation({ copyFromRulesId: 'Copy rules from this campus.' });
  const content = structuredClone(source.content);
  const oldClasses = await ClassOffering.find({ tenantId: ctx.tenantId, _id: { $in: content.classes.flatMap((g) => g.classOfferingIds) } }).select('classId').lean<{ _id: string; classId: string }[]>();
  const masterOf = new Map(oldClasses.map((c) => [c._id, c.classId]));
  const hereByMaster = new Map([...facts.classIdOf].map(([offeringId, classId]) => [classId, offeringId]));
  content.classes = content.classes
    .map((g) => ({ ...g, classOfferingIds: [...new Set(g.classOfferingIds.map((id) => (facts.classIds.has(id) ? id : hereByMaster.get(masterOf.get(id) ?? ''))).filter((id): id is string => Boolean(id)))] }))
    .filter((g) => g.classOfferingIds.length > 0);
  content.checkedBy = source.content.checkedBy;
  content.checkedOn = source.content.checkedOn;
  return content;
}

export async function createRules(ctx: ServiceContext, data: CreateExamRulesData): Promise<ExamRulesDTO> {
  const { session } = await campusAndSession(ctx, data.locationId, data.academicSessionId);
  assertSessionOpen(session);
  const facts = await rulesFacts(ctx, data.locationId, data.academicSessionId);
  let content = baseContent();
  if (data.from === 'STARTER') {
    assertClassesFree(content, facts, data.classOfferingIds!);
    content = withStarterGroup(content, starterGroup(data.starter!, 'G1', data.classOfferingIds!, subjectsForClasses(facts, data.classOfferingIds!)));
  } else if (data.from === 'COPY') content = await copiedContent(ctx, data.copyFromRulesId!, data.locationId, facts);
  const school = await requireSchool(ctx);
  const id = await withTransaction(async (db) => {
    if (await ExamRules.exists({ tenantId: ctx.tenantId, locationId: data.locationId, academicSessionId: data.academicSessionId, isWorking: true }).session(db)) throw new AppError('EXAM_RULES_DRAFT_EXISTS');
    const [doc] = await ExamRules.create(
      [{ tenantId: ctx.tenantId, schoolId: school._id, locationId: data.locationId, academicSessionId: data.academicSessionId, status: 'DRAFT', isWorking: true, starter: data.from === 'STARTER' ? data.starter : null, copiedFromRulesId: data.from === 'COPY' ? data.copyFromRulesId : null, content, editedBy: [ctx.userId], createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    await recordExamAudit(ctx, db, { entityType: 'exam_rules', entityId: doc!._id, action: 'exam_rules.draft_created', locationId: data.locationId, metadata: { from: data.from, starter: data.starter ?? null, copiedFromRulesId: data.copyFromRulesId ?? null } });
    return doc!._id;
  });
  return getRules(ctx, id);
}

async function editable(ctx: ServiceContext, rulesId: string, revision: number) {
  const doc = await loadRules(ctx, rulesId);
  if (doc.status !== 'DRAFT') throw new AppError('EXAM_RULES_NOT_EDITABLE', doc.status === 'PENDING_APPROVAL' ? 'These rules are waiting for approval. Ask the approver to send them back to change them.' : undefined);
  if (doc.revision !== revision) throw new AppError('STALE_VERSION', undefined, { revision: doc.revision });
  assertSessionOpen(await loadSession(ctx, doc.academicSessionId));
  return doc;
}

async function writeContent(ctx: ServiceContext, doc: ExamRulesDoc, content: ExamRulesContent, action: string) {
  await withTransaction(async (db) => {
    const res = await ExamRules.updateOne(
      { _id: doc._id, tenantId: ctx.tenantId, status: 'DRAFT', revision: doc.revision },
      { $set: { content, updatedBy: ctx.userId }, $inc: { revision: 1 }, $addToSet: { editedBy: ctx.userId } },
      { session: db },
    );
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    const changed = (Object.keys(content) as (keyof ExamRulesContent)[]).filter((k) => JSON.stringify(doc.content[k]) !== JSON.stringify(content[k]));
    await recordExamAudit(ctx, db, { entityType: 'exam_rules', entityId: doc._id, action, locationId: doc.locationId, changes: changed.map((k) => ({ field: k, from: doc.content[k] as never, to: content[k] as never })) });
  });
}

/** Saves the draft as typed. Problems are listed on the rules, and stop "Send For Approval" until fixed. */
export async function saveRules(ctx: ServiceContext, rulesId: string, data: SaveExamRulesData): Promise<ExamRulesDTO> {
  const doc = await editable(ctx, rulesId, data.revision);
  await writeContent(ctx, doc, data.content as ExamRulesContent, 'exam_rules.draft_saved');
  return getRules(ctx, rulesId);
}

/** "Apply to other classes": adds a group from a starter to the draft. */
export async function addClasses(ctx: ServiceContext, rulesId: string, data: AddExamRulesClassesData): Promise<ExamRulesDTO> {
  const doc = await editable(ctx, rulesId, data.revision);
  const facts = await rulesFacts(ctx, doc.locationId, doc.academicSessionId);
  assertClassesFree(doc.content, facts, data.classOfferingIds);
  const content = withStarterGroup(doc.content, starterGroup(data.starter, nextGroupKey(doc.content), data.classOfferingIds, subjectsForClasses(facts, data.classOfferingIds)));
  await writeContent(ctx, doc, content, 'exam_rules.classes_added');
  return getRules(ctx, rulesId);
}

/** Throws away a draft nobody has approved. */
export async function discardRules(ctx: ServiceContext, rulesId: string): Promise<void> {
  const doc = await loadRules(ctx, rulesId);
  if (doc.status !== 'DRAFT') throw new AppError('EXAM_RULES_NOT_EDITABLE', 'Only a draft can be thrown away.');
  await withTransaction(async (db) => {
    await ExamRules.deleteOne({ _id: doc._id, tenantId: ctx.tenantId, status: 'DRAFT' }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam_rules', entityId: doc._id, action: 'exam_rules.draft_discarded', locationId: doc.locationId });
  });
}

// ───────────────────────────────────────────────────────────── approval

export async function submitRules(ctx: ServiceContext, rulesId: string, data: ExamRevisionData): Promise<ExamRulesDTO> {
  const doc = await editable(ctx, rulesId, data.revision);
  const problems = checkRules(doc.content, await rulesFacts(ctx, doc.locationId, doc.academicSessionId));
  if (hasErrors(problems)) throw new AppError('EXAM_RULES_INVALID', `The Exam Rules have ${problems.filter((p) => p.severity === 'ERROR').length} problem(s). Fix them before sending them for approval.`, { problems });
  await withTransaction(async (db) => {
    const res = await ExamRules.updateOne({ _id: doc._id, tenantId: ctx.tenantId, status: 'DRAFT', revision: doc.revision }, { $set: { status: 'PENDING_APPROVAL', submittedBy: ctx.userId, submittedAt: new Date(), sentBackNote: null, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    await recordExamAudit(ctx, db, { entityType: 'exam_rules', entityId: doc._id, action: 'exam_rules.submitted', locationId: doc.locationId });
  });
  return getRules(ctx, rulesId);
}

async function pending(ctx: ServiceContext, rulesId: string, revision: number) {
  const doc = await loadRules(ctx, rulesId);
  if (doc.status !== 'PENDING_APPROVAL') throw new AppError('EXAM_RULES_NOT_EDITABLE', 'These rules are not waiting for approval.');
  if (doc.revision !== revision) throw new AppError('STALE_VERSION', undefined, { revision: doc.revision });
  return doc;
}

/** Someone other than the people who prepared the rules approves them. They get a version number and can then be put in use. */
export async function approveRules(ctx: ServiceContext, rulesId: string, data: ExamRevisionData): Promise<ExamRulesDTO> {
  const doc = await pending(ctx, rulesId, data.revision);
  assertNotMaker(ctx, [doc.submittedBy, ...doc.editedBy]);
  const problems = checkRules(doc.content, await rulesFacts(ctx, doc.locationId, doc.academicSessionId));
  if (hasErrors(problems)) throw new AppError('EXAM_RULES_INVALID', undefined, { problems });
  await withTransaction(async (db) => {
    const latest = await ExamRules.findOne({ tenantId: ctx.tenantId, locationId: doc.locationId, academicSessionId: doc.academicSessionId, versionNumber: { $gt: 0 } }).sort({ versionNumber: -1 }).session(db).lean<ExamRulesDoc>();
    const versionNumber = (latest?.versionNumber ?? 0) + 1;
    const res = await ExamRules.updateOne({ _id: doc._id, tenantId: ctx.tenantId, status: 'PENDING_APPROVAL', revision: doc.revision }, { $set: { status: 'APPROVED', versionNumber, approvedBy: ctx.userId, approvedAt: new Date(), updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    await recordExamAudit(ctx, db, { entityType: 'exam_rules', entityId: doc._id, action: 'exam_rules.approved', locationId: doc.locationId, metadata: { versionNumber } });
  });
  return getRules(ctx, rulesId);
}

export async function sendBackRules(ctx: ServiceContext, rulesId: string, data: SendBackExamRulesData): Promise<ExamRulesDTO> {
  const doc = await pending(ctx, rulesId, data.revision);
  await withTransaction(async (db) => {
    const res = await ExamRules.updateOne({ _id: doc._id, tenantId: ctx.tenantId, status: 'PENDING_APPROVAL', revision: doc.revision }, { $set: { status: 'DRAFT', sentBackNote: data.note, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    await recordExamAudit(ctx, db, { entityType: 'exam_rules', entityId: doc._id, action: 'exam_rules.sent_back', locationId: doc.locationId, metadata: { note: data.note } });
  });
  return getRules(ctx, rulesId);
}

/** Puts approved rules in use. The rules in use before stay as an old version: exams that started with them keep them. */
export async function activateRules(ctx: ServiceContext, rulesId: string, data: ExamRevisionData): Promise<ExamRulesDTO> {
  const doc = await loadRules(ctx, rulesId);
  if (doc.status !== 'APPROVED') throw new AppError('EXAM_RULES_NOT_EDITABLE', 'Only approved rules can be put in use.');
  if (doc.revision !== data.revision) throw new AppError('STALE_VERSION', undefined, { revision: doc.revision });
  assertSessionOpen(await loadSession(ctx, doc.academicSessionId));
  await withTransaction(async (db) => {
    const previous = await activeRules(ctx, doc.locationId, doc.academicSessionId, db);
    if (previous) await ExamRules.updateOne({ _id: previous._id, tenantId: ctx.tenantId }, { $set: { status: 'RETIRED', updatedBy: ctx.userId } }, { session: db });
    const res = await ExamRules.updateOne({ _id: doc._id, tenantId: ctx.tenantId, status: 'APPROVED', revision: doc.revision }, { $set: { status: 'ACTIVE', isWorking: false, activatedBy: ctx.userId, activatedAt: new Date(), updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    if (res.modifiedCount !== 1) throw new AppError('STALE_VERSION');
    await recordExamAudit(ctx, db, { entityType: 'exam_rules', entityId: doc._id, action: 'exam_rules.activated', locationId: doc.locationId, metadata: { versionNumber: doc.versionNumber, previousRulesId: previous?._id ?? null } });
    await emitExamEvent(db, ctx.tenantId, 'exam.rules.activated', { rulesId: doc._id, locationId: doc.locationId, academicSessionId: doc.academicSessionId, versionNumber: doc.versionNumber });
  });
  return getRules(ctx, rulesId);
}

// ───────────────────────────────────────────────────────────── Try It

/** The rules for one class and subject, with the grade scale the class uses. */
export function subjectRulesFor(content: ExamRulesContent, classOfferingId: string, subjectId: string) {
  const group = content.classes.find((g) => g.classOfferingIds.includes(classOfferingId));
  const subject = group?.subjects.find((s) => s.subjectId === subjectId);
  if (!group || !subject) return null;
  return { group, subject, scale: content.gradeScales.find((s) => s.key === group.gradeScaleKey) ?? null };
}

/** Five sample students that show every case: scored, a zero, a blank, an absence and an exemption. */
function sampleStudents(subject: ExamSubjectRulesDTO, content: ExamRulesContent): { label: string; cells: Record<string, string> }[] {
  const firstLevel = (key: string | null) => content.levelScales.find((s) => s.key === key)?.levels[0]?.code ?? 'A';
  const scored = (pct: number) => Object.fromEntries(subject.parts.map((p) => [p.key, p.kind === 'MARKS' ? marksText(Math.round((hundredths(p.maxMarks ?? 0) * pct) / 100)) : p.kind === 'COMMENT' ? 'Works hard' : firstLevel(p.levelScaleKey)]));
  const first = subject.parts.find((p) => p.kind === 'MARKS' && p.needsSitting) ?? subject.parts[0];
  const withFirst = (value: string) => ({ ...scored(75), ...(first ? { [first.key]: value } : {}) });
  return [
    { label: 'Scored', cells: scored(75) },
    { label: 'Zero', cells: Object.fromEntries(subject.parts.map((p) => [p.key, p.kind === 'MARKS' ? '0' : firstLevel(p.levelScaleKey)])) },
    { label: 'Blank', cells: withFirst('') },
    { label: 'Absent', cells: withFirst('AB') },
    { label: 'Exempt', cells: withFirst('EX') },
  ];
}

export async function simulateRules(ctx: ServiceContext, rulesId: string, data: SimulateExamRulesData): Promise<ExamSimulationDTO> {
  const doc = await loadRules(ctx, rulesId);
  const found = subjectRulesFor(doc.content, data.classOfferingId, data.subjectId);
  if (!found) throw AppError.validation({ subjectId: 'This subject has no rules for this class yet.' });
  const students = data.students ?? sampleStudents(found.subject, doc.content);
  const names = await subjectNames(ctx, [data.subjectId]);
  return {
    classOfferingId: data.classOfferingId,
    subjectId: data.subjectId,
    subjectName: names.get(data.subjectId) ?? 'Subject',
    students: students.map((s) => {
      const cells: Record<string, Cell> = Object.fromEntries(found.subject.parts.map((p) => [p.key, parseCell(p, s.cells[p.key])]));
      return { label: s.label, cells: s.cells, result: subjectResult(found.subject, doc.content, found.scale, cells) };
    }),
  };
}
