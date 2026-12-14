import { Schema, model } from 'mongoose';
import {
  EXAM_BUNDLES,
  EXAM_CARD_STATUSES,
  EXAM_DECISION_STATUSES,
  EXAM_INCIDENT_KINDS,
  EXAM_OUTCOMES,
  EXAM_QUERY_CATEGORIES,
  EXAM_QUERY_DECISIONS,
  EXAM_QUERY_STATUSES,
  EXAM_RUN_STATUSES,
  EXAM_LAYOUT_STARTERS,
  EXAM_LAYOUT_STATUSES,
  EXAM_RULES_STATUSES,
  EXAM_STARTERS,
  EXAM_PRESENCE_STATUSES,
  EXAM_SHEET_KINDS,
  EXAM_SHEET_STATUSES,
  EXAM_STATUSES,
  EXAM_TYPES,
  type ExamBundle,
  type ExamCardStatus,
  type ExamCorrectionImpactDTO,
  type ExamDecisionStatus,
  type ExamOutcome,
  type ExamQueryCategory,
  type ExamQueryDecision,
  type ExamQueryStatus,
  type ExamReportCardContent,
  type ExamResultSubjectDTO,
  type ExamRunCountsDTO,
  type ExamRunStatus,
  type ExamIncidentKind,
  type ExamPresenceStatus,
  type ExamSheetKind,
  type ExamSheetStatus,
  type ExamLayoutBlock,
  type ExamLayoutStarter,
  type ExamLayoutStatus,
  type ExamRulesContent,
  type ExamRulesStatus,
  type ExamStarter,
  type ExamStatus,
  type ExamType,
} from '@shared';
import { auditFields, baseSchemaOptions, uuidPrimaryKey, type AuditFields, type BaseDoc } from '../../db/plugins/base';
import { tenantScopePlugin } from '../../db/plugins/tenant-scope';

/**
 * Module 10 collections. Every row carries tenant and school; rules, layouts, exams and lists also carry campus and session. Part 3
 * adds marks sheets, cells, their history, submitted copies, exam-day registers and incidents; Part 5 adds result runs and results,
 * grace marks, report cards, releases, holds, corrections and parents' result queries.
 *
 *   exam_rules                  versioned rules per campus + session; an exam pins the version it started with
 *   exam_report_layouts         versioned report card layouts (versions of one layout share `familyId`)
 *   exams → exam_sittings       one paper per class × subject × part that needs a sitting
 *         → exam_date_sheet_versions   what parents see: a frozen copy at each publish (old versions are kept)
 *         → exam_candidates     the frozen student list (one row per student)
 *         → exam_seats, exam_duties    per time slot (date + start time)
 *         → exam_presence       the exam-day register of a paper in one room (or of its students with no room)
 *         → exam_incidents      private notes from exam day
 *         → exam_mark_sheets    one per section × subject, plus the class teacher's Remarks and Co-scholastic sheets
 *              → exam_marks          one row per student × column, only once someone typed in it (no row = blank, never 0)
 *              → exam_mark_history   every saved change of a cell
 *              → exam_mark_sheet_snapshots   a frozen copy at each submit
 *         → exam_result_runs → exam_results   one calculation per section, one result per student
 *         → exam_grace, exam_corrections      proposed by one person, approved by another
 *         → exam_report_cards  frozen, versioned; `current` = what parents see
 *         → exam_releases, exam_holds         each Release Now, and students held back
 *         → exam_queries        parents' questions about a released result
 */

const ids = {
  ...uuidPrimaryKey,
  tenantId: { type: String, required: true, immutable: true },
  schoolId: { type: String, required: true, immutable: true },
} as const;

interface Scoped extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
}

// ───────────────────────────────────────────────────────────── rules

export interface ExamRulesDoc extends Scoped {
  locationId: string;
  academicSessionId: string;
  status: ExamRulesStatus;
  /** true while DRAFT, PENDING_APPROVAL or APPROVED: one at a time per campus + session. */
  isWorking: boolean;
  /** 0 until approved; 1, 2, 3 … after. */
  versionNumber: number;
  revision: number;
  starter: ExamStarter | null;
  copiedFromRulesId: string | null;
  /** Checked on the server before it is used (see `rules.check.ts`). Never changes once approved. */
  content: ExamRulesContent;
  /** Everyone who saved the content: none of them may approve it. */
  editedBy: string[];
  submittedBy: string | null;
  submittedAt: Date | null;
  approvedBy: string | null;
  approvedAt: Date | null;
  activatedBy: string | null;
  activatedAt: Date | null;
  sentBackNote: string | null;
}

const rulesSchema = new Schema<ExamRulesDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    status: { type: String, enum: EXAM_RULES_STATUSES, required: true },
    isWorking: { type: Boolean, required: true },
    versionNumber: { type: Number, default: 0 },
    revision: { type: Number, default: 1 },
    starter: { type: String, enum: [...EXAM_STARTERS, null], default: null },
    copiedFromRulesId: { type: String, default: null },
    content: { type: Schema.Types.Mixed, required: true },
    editedBy: { type: [String], default: [] },
    submittedBy: { type: String, default: null },
    submittedAt: { type: Date, default: null },
    approvedBy: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    activatedBy: { type: String, default: null },
    activatedAt: { type: Date, default: null },
    sentBackNote: { type: String, default: null, maxlength: 500 },
    ...auditFields,
  },
  { ...baseSchemaOptions('exam_rules'), minimize: false },
);
rulesSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1 }, { unique: true, partialFilterExpression: { isWorking: true }, name: 'one_working_exam_rules' });
rulesSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1 }, { unique: true, partialFilterExpression: { status: 'ACTIVE' }, name: 'one_active_exam_rules' });
rulesSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1, versionNumber: 1 }, { unique: true, partialFilterExpression: { versionNumber: { $gt: 0 } }, name: 'one_exam_rules_version_number' });
rulesSchema.plugin(tenantScopePlugin);
export const ExamRules = model<ExamRulesDoc>('ExamRules', rulesSchema);

// ───────────────────────────────────────────────────────────── report card layouts

export interface ExamLayoutDoc extends Scoped {
  locationId: string;
  academicSessionId: string;
  familyId: string;
  versionNumber: number;
  starter: ExamLayoutStarter;
  status: ExamLayoutStatus;
  revision: number;
  name: string;
  blocks: Record<ExamLayoutBlock, boolean>;
  title: string;
  signatures: { label: string; name: string }[];
  footerText: string;
  editedBy: string[];
  approvedBy: string | null;
  approvedAt: Date | null;
}

const layoutSchema = new Schema<ExamLayoutDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    familyId: { type: String, required: true, immutable: true },
    versionNumber: { type: Number, required: true, immutable: true },
    starter: { type: String, enum: EXAM_LAYOUT_STARTERS, required: true },
    status: { type: String, enum: EXAM_LAYOUT_STATUSES, required: true },
    revision: { type: Number, default: 1 },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    blocks: { type: Schema.Types.Mixed, required: true },
    title: { type: String, default: '', maxlength: 80 },
    signatures: { type: [new Schema({ label: { type: String, required: true }, name: { type: String, default: '' } }, { _id: false })], default: [] },
    footerText: { type: String, default: '', maxlength: 300 },
    editedBy: { type: [String], default: [] },
    approvedBy: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    ...auditFields,
  },
  { ...baseSchemaOptions('exam_report_layouts'), minimize: false },
);
layoutSchema.index({ tenantId: 1, familyId: 1, versionNumber: 1 }, { unique: true, name: 'one_layout_version' });
layoutSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1 });
layoutSchema.plugin(tenantScopePlugin);
export const ExamLayout = model<ExamLayoutDoc>('ExamLayout', layoutSchema);

// ───────────────────────────────────────────────────────────── exams

export interface SectionListState {
  sectionOfferingId: string;
  confirmedAt: Date;
  confirmedBy: string;
  rosterHash: string;
}

export interface ExamDoc extends Scoped {
  locationId: string;
  academicSessionId: string;
  name: string;
  type: ExamType;
  termId: string | null;
  combineKey: string | null;
  classOfferingIds: string[];
  subjectIds: string[] | null;
  startDate: string;
  endDate: string;
  marksDueDate: string;
  /** The rules version the exam started with. It never moves to a newer one. */
  rulesId: string;
  rulesVersion: number;
  layoutId: string | null;
  instructions: string;
  status: ExamStatus;
  cancelReason: string | null;
  cancelledAt: Date | null;
  cancelledBy: string | null;
  revision: number;
  sectionLists: SectionListState[];
  publishedVersion: number | null;
  publishedAt: Date | null;
  /** A paper's date, time or rooms changed after the last publish: parents still see the published version. */
  changedSincePublish: boolean;
  hallTicketsReleasedAt: Date | null;
  hallTicketsReleasedBy: string | null;
  marksOpenedAt: Date | null;
  marksOpenedBy: string | null;
  /** A supplementary exam: the exam it gives a second attempt for, and who takes which subjects (Part 5). */
  supplementaryOfExamId: string | null;
  supplementaryStudents: SupplementaryStudent[];
}

export interface SupplementaryStudent {
  studentId: string;
  subjectIds: string[];
  /** The student's section in the first exam: the supplementary exam has lists, sheets and seats only for these sections. */
  sectionOfferingId: string;
}

const examSchema = new Schema<ExamDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    type: { type: String, enum: EXAM_TYPES, required: true },
    termId: { type: String, default: null },
    combineKey: { type: String, default: null },
    classOfferingIds: { type: [String], default: [] },
    subjectIds: { type: [String], default: null },
    startDate: { type: String, required: true },
    endDate: { type: String, required: true },
    marksDueDate: { type: String, required: true },
    rulesId: { type: String, required: true, immutable: true },
    rulesVersion: { type: Number, required: true, immutable: true },
    layoutId: { type: String, default: null },
    instructions: { type: String, default: '', maxlength: 1000 },
    status: { type: String, enum: EXAM_STATUSES, default: 'DRAFT', required: true },
    cancelReason: { type: String, default: null, maxlength: 300 },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: String, default: null },
    revision: { type: Number, default: 1 },
    sectionLists: { type: [new Schema<SectionListState>({ sectionOfferingId: { type: String, required: true }, confirmedAt: { type: Date, required: true }, confirmedBy: { type: String, required: true }, rosterHash: { type: String, required: true } }, { _id: false })], default: [] },
    publishedVersion: { type: Number, default: null },
    publishedAt: { type: Date, default: null },
    changedSincePublish: { type: Boolean, default: false },
    hallTicketsReleasedAt: { type: Date, default: null },
    hallTicketsReleasedBy: { type: String, default: null },
    marksOpenedAt: { type: Date, default: null },
    marksOpenedBy: { type: String, default: null },
    supplementaryOfExamId: { type: String, default: null, immutable: true },
    supplementaryStudents: { type: [new Schema<SupplementaryStudent>({ studentId: { type: String, required: true }, subjectIds: { type: [String], default: [] }, sectionOfferingId: { type: String, required: true } }, { _id: false })], default: [] },
    ...auditFields,
  },
  baseSchemaOptions('exams'),
);
examSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1, startDate: 1 });
examSchema.index({ tenantId: 1, classOfferingIds: 1 });
examSchema.index({ tenantId: 1, supplementaryOfExamId: 1 });
examSchema.plugin(tenantScopePlugin);
export const Exam = model<ExamDoc>('Exam', examSchema);

// ───────────────────────────────────────────────────────────── papers (date sheet rows)

export interface ExamSittingDoc extends Scoped {
  examId: string;
  locationId: string;
  academicSessionId: string;
  classOfferingId: string;
  subjectId: string;
  subjectOfferingId: string;
  partKey: string;
  date: string | null;
  /** Minutes since midnight, school time. */
  startMin: number | null;
  durationMin: number;
  /** `physicalSpaceId`s only (Module 5). */
  roomIds: string[];
  /** Bumped by every change; a stale save is refused. */
  version: number;
}

const sittingSchema = new Schema<ExamSittingDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    classOfferingId: { type: String, required: true, immutable: true },
    subjectId: { type: String, required: true, immutable: true },
    subjectOfferingId: { type: String, required: true, immutable: true },
    partKey: { type: String, required: true, immutable: true },
    date: { type: String, default: null },
    startMin: { type: Number, default: null },
    durationMin: { type: Number, default: 90 },
    roomIds: { type: [String], default: [] },
    version: { type: Number, default: 1 },
    ...auditFields,
  },
  baseSchemaOptions('exam_sittings'),
);
sittingSchema.index({ tenantId: 1, examId: 1, classOfferingId: 1, subjectId: 1, partKey: 1 }, { unique: true, name: 'one_paper_per_class_subject_part' });
sittingSchema.index({ tenantId: 1, locationId: 1, date: 1 });
sittingSchema.index({ tenantId: 1, roomIds: 1 });
sittingSchema.plugin(tenantScopePlugin);
export const ExamSitting = model<ExamSittingDoc>('ExamSitting', sittingSchema);

export interface DateSheetPaper {
  sittingId: string;
  classOfferingId: string;
  subjectId: string;
  partKey: string;
  date: string;
  startMin: number;
  durationMin: number;
  roomIds: string[];
}

export interface ExamDateSheetVersionDoc extends BaseDoc {
  tenantId: string;
  schoolId: string;
  examId: string;
  versionNumber: number;
  papers: DateSheetPaper[];
  note: string | null;
  publishedAt: Date;
  publishedBy: string;
}

const dateSheetSchema = new Schema<ExamDateSheetVersionDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    versionNumber: { type: Number, required: true, immutable: true },
    papers: { type: [new Schema<DateSheetPaper>({ sittingId: String, classOfferingId: String, subjectId: String, partKey: String, date: String, startMin: Number, durationMin: Number, roomIds: [String] }, { _id: false })], default: [], immutable: true },
    note: { type: String, default: null, maxlength: 300 },
    publishedAt: { type: Date, required: true, immutable: true },
    publishedBy: { type: String, required: true, immutable: true },
  },
  baseSchemaOptions('exam_date_sheet_versions'),
);
dateSheetSchema.index({ tenantId: 1, examId: 1, versionNumber: 1 }, { unique: true, name: 'one_date_sheet_version' });
dateSheetSchema.plugin(tenantScopePlugin);
export const ExamDateSheetVersion = model<ExamDateSheetVersionDoc>('ExamDateSheetVersion', dateSheetSchema);

// ───────────────────────────────────────────────────────────── student lists

export interface CandidateSubject {
  subjectId: string;
  subjectOfferingId: string;
  taking: boolean;
}

export interface ExamCandidateDoc extends Scoped {
  examId: string;
  locationId: string;
  academicSessionId: string;
  classOfferingId: string;
  sectionOfferingId: string;
  studentId: string;
  rollNumber: string | null;
  /** Every subject of the exam for this class: `taking: false` is NA (not studying it), never a zero. */
  subjects: CandidateSubject[];
  notTaking: boolean;
  notTakingReason: string | null;
  extraTimeMinutes: number;
  extraTimeNote: string | null;
  joinedDuring: boolean;
  leftDuring: boolean;
  /** Set when an accepted change took the student off the list. The row stays for the history. */
  removedAt: Date | null;
}

const candidateSchema = new Schema<ExamCandidateDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    classOfferingId: { type: String, required: true },
    sectionOfferingId: { type: String, required: true },
    studentId: { type: String, required: true, immutable: true },
    rollNumber: { type: String, default: null },
    subjects: { type: [new Schema<CandidateSubject>({ subjectId: { type: String, required: true }, subjectOfferingId: { type: String, required: true }, taking: { type: Boolean, required: true } }, { _id: false })], default: [] },
    notTaking: { type: Boolean, default: false },
    notTakingReason: { type: String, default: null, maxlength: 300 },
    extraTimeMinutes: { type: Number, default: 0 },
    extraTimeNote: { type: String, default: null, maxlength: 300 },
    joinedDuring: { type: Boolean, default: false },
    leftDuring: { type: Boolean, default: false },
    removedAt: { type: Date, default: null },
    ...auditFields,
  },
  baseSchemaOptions('exam_candidates'),
);
candidateSchema.index({ tenantId: 1, examId: 1, studentId: 1 }, { unique: true, name: 'one_candidate_per_exam' });
candidateSchema.index({ tenantId: 1, examId: 1, sectionOfferingId: 1 });
candidateSchema.index({ tenantId: 1, studentId: 1 });
candidateSchema.plugin(tenantScopePlugin);
export const ExamCandidate = model<ExamCandidateDoc>('ExamCandidate', candidateSchema);

// ───────────────────────────────────────────────────────────── seats and duties

export interface ExamSeatDoc extends Scoped {
  examId: string;
  /** `<date>|<startMin>`: the papers that start together share rooms and seats. */
  slotKey: string;
  date: string;
  startMin: number;
  sittingId: string;
  studentId: string;
  physicalSpaceId: string;
  seatNumber: number;
  /** A pinned seat stays when the room is filled again. */
  pinned: boolean;
}

const seatSchema = new Schema<ExamSeatDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    slotKey: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    startMin: { type: Number, required: true, immutable: true },
    sittingId: { type: String, required: true },
    studentId: { type: String, required: true, immutable: true },
    physicalSpaceId: { type: String, required: true },
    seatNumber: { type: Number, required: true },
    pinned: { type: Boolean, default: false },
    ...auditFields,
  },
  baseSchemaOptions('exam_seats'),
);
seatSchema.index({ tenantId: 1, examId: 1, slotKey: 1, studentId: 1 }, { unique: true, name: 'one_seat_per_student_slot' });
seatSchema.index({ tenantId: 1, examId: 1, slotKey: 1, physicalSpaceId: 1, seatNumber: 1 }, { unique: true, name: 'one_student_per_seat' });
seatSchema.plugin(tenantScopePlugin);
export const ExamSeat = model<ExamSeatDoc>('ExamSeat', seatSchema);

export interface ExamDutyDoc extends Scoped {
  examId: string;
  locationId: string;
  slotKey: string;
  date: string;
  startMin: number;
  /** The end of the slot in this room, extra time included, worked out when the duty was saved. */
  endMin: number;
  physicalSpaceId: string;
  employeeId: string;
  replacedEmployeeId: string | null;
  replaceReason: string | null;
}

const dutySchema = new Schema<ExamDutyDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    slotKey: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    startMin: { type: Number, required: true },
    endMin: { type: Number, required: true },
    physicalSpaceId: { type: String, required: true, immutable: true },
    employeeId: { type: String, required: true },
    replacedEmployeeId: { type: String, default: null },
    replaceReason: { type: String, default: null, maxlength: 300 },
    ...auditFields,
  },
  baseSchemaOptions('exam_duties'),
);
dutySchema.index({ tenantId: 1, examId: 1, slotKey: 1, physicalSpaceId: 1, employeeId: 1 }, { unique: true, name: 'one_duty_per_person_room_slot' });
dutySchema.index({ tenantId: 1, locationId: 1, date: 1 });
dutySchema.index({ tenantId: 1, employeeId: 1, date: 1 });
dutySchema.plugin(tenantScopePlugin);
export const ExamDuty = model<ExamDutyDoc>('ExamDuty', dutySchema);

// ───────────────────────────────────────────────────────────── job bundles

export interface ExamGrantDoc extends Scoped {
  userId: string;
  bundles: ExamBundle[];
  /** null = every campus the person works at; a list only narrows it. */
  locationIds: string[] | null;
  grantedBy: string;
}

const grantSchema = new Schema<ExamGrantDoc>(
  {
    ...ids,
    userId: { type: String, required: true, immutable: true },
    bundles: { type: [{ type: String, enum: EXAM_BUNDLES }], default: [] },
    locationIds: { type: [String], default: null },
    grantedBy: { type: String, required: true },
    ...auditFields,
  },
  baseSchemaOptions('exam_access_grants'),
);
grantSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
grantSchema.plugin(tenantScopePlugin);
export const ExamGrant = model<ExamGrantDoc>('ExamGrant', grantSchema);

// ───────────────────────────────────────────────────────────── exam-day registers and incidents

export interface PresenceEntry {
  studentId: string;
  status: ExamPresenceStatus;
}

/** One paper in one room (`roomKey` = the room id, or `NONE` for its students with no room or seat). Not submitted = pending, never absent. */
export interface ExamPresenceDoc extends Scoped {
  examId: string;
  locationId: string;
  sittingId: string;
  roomKey: string;
  physicalSpaceId: string | null;
  date: string;
  status: 'DRAFT' | 'SUBMITTED';
  entries: PresenceEntry[];
  bookletCount: number | null;
  rosterHash: string | null;
  version: number;
  submittedAt: Date | null;
  submittedBy: string | null;
  submitKey: string | null;
}

const presenceSchema = new Schema<ExamPresenceDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    sittingId: { type: String, required: true, immutable: true },
    roomKey: { type: String, required: true, immutable: true },
    physicalSpaceId: { type: String, default: null, immutable: true },
    date: { type: String, required: true },
    status: { type: String, enum: ['DRAFT', 'SUBMITTED'], default: 'DRAFT' },
    entries: { type: [new Schema<PresenceEntry>({ studentId: { type: String, required: true }, status: { type: String, enum: EXAM_PRESENCE_STATUSES, required: true } }, { _id: false })], default: [] },
    bookletCount: { type: Number, default: null },
    rosterHash: { type: String, default: null },
    version: { type: Number, default: 1 },
    submittedAt: { type: Date, default: null },
    submittedBy: { type: String, default: null },
    submitKey: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('exam_presence'),
);
presenceSchema.index({ tenantId: 1, sittingId: 1, roomKey: 1 }, { unique: true, name: 'one_register_per_paper_room' });
presenceSchema.index({ tenantId: 1, examId: 1 });
presenceSchema.plugin(tenantScopePlugin);
export const ExamPresence = model<ExamPresenceDoc>('ExamPresence', presenceSchema);

/** A short private note from exam day. It changes nothing by itself. Read with `exam:sensitive:view` only. */
export interface ExamIncidentDoc extends Scoped {
  examId: string;
  locationId: string;
  sittingId: string;
  physicalSpaceId: string | null;
  studentId: string | null;
  kind: ExamIncidentKind;
  note: string;
}

const incidentSchema = new Schema<ExamIncidentDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    sittingId: { type: String, required: true, immutable: true },
    physicalSpaceId: { type: String, default: null, immutable: true },
    studentId: { type: String, default: null, immutable: true },
    kind: { type: String, enum: EXAM_INCIDENT_KINDS, required: true, immutable: true },
    note: { type: String, required: true, maxlength: 500, immutable: true },
    ...auditFields,
  },
  baseSchemaOptions('exam_incidents'),
);
incidentSchema.index({ tenantId: 1, sittingId: 1 });
incidentSchema.plugin(tenantScopePlugin);
export const ExamIncident = model<ExamIncidentDoc>('ExamIncident', incidentSchema);

// ───────────────────────────────────────────────────────────── marks sheets and cells

export interface CellRef {
  studentId: string;
  partKey: string;
}

export interface SheetHandover {
  fromEmployeeId: string | null;
  toEmployeeId: string;
  reason: string;
  at: Date;
  by: string;
}

export interface ExamMarkSheetDoc extends Scoped {
  examId: string;
  locationId: string;
  academicSessionId: string;
  classOfferingId: string;
  sectionOfferingId: string;
  kind: ExamSheetKind;
  /** SUBJECT sheets only. */
  subjectId: string | null;
  subjectOfferingId: string | null;
  /** The teacher who enters it: the subject teacher (or class teacher) from Module 3 when marks entry opened, or who it was handed to. */
  assignedEmployeeId: string | null;
  assignedHow: 'SUBJECT_TEACHER' | 'CLASS_TEACHER' | 'HANDED_OVER' | 'NONE';
  handovers: SheetHandover[];
  status: ExamSheetStatus;
  /** Goes up with every save; Submit and Approve send the one they saw. */
  revision: number;
  /** Everyone who saved a cell: none of them may approve it. */
  editedBy: string[];
  returnReason: string | null;
  /** null with RETURNED = the whole sheet; otherwise only these cells may change. */
  returnedCells: CellRef[] | null;
  returnedAt: Date | null;
  returnedBy: string | null;
  submissionNumber: number;
  submitKey: string | null;
  submittedAt: Date | null;
  submittedBy: string | null;
  submittedRowsHash: string | null;
  submittedStudents: number;
  approvedAt: Date | null;
  approvedBy: string | null;
}

const cellRefSchema = new Schema<CellRef>({ studentId: { type: String, required: true }, partKey: { type: String, required: true } }, { _id: false });

const sheetSchema = new Schema<ExamMarkSheetDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    classOfferingId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    kind: { type: String, enum: EXAM_SHEET_KINDS, required: true, immutable: true },
    subjectId: { type: String, default: null, immutable: true },
    subjectOfferingId: { type: String, default: null, immutable: true },
    assignedEmployeeId: { type: String, default: null },
    assignedHow: { type: String, enum: ['SUBJECT_TEACHER', 'CLASS_TEACHER', 'HANDED_OVER', 'NONE'], default: 'NONE' },
    handovers: { type: [new Schema<SheetHandover>({ fromEmployeeId: { type: String, default: null }, toEmployeeId: { type: String, required: true }, reason: { type: String, required: true, maxlength: 300 }, at: { type: Date, required: true }, by: { type: String, required: true } }, { _id: false })], default: [] },
    status: { type: String, enum: EXAM_SHEET_STATUSES, default: 'OPEN' },
    revision: { type: Number, default: 1 },
    editedBy: { type: [String], default: [] },
    returnReason: { type: String, default: null, maxlength: 500 },
    returnedCells: { type: [cellRefSchema], default: null },
    returnedAt: { type: Date, default: null },
    returnedBy: { type: String, default: null },
    submissionNumber: { type: Number, default: 0 },
    submitKey: { type: String, default: null },
    submittedAt: { type: Date, default: null },
    submittedBy: { type: String, default: null },
    submittedRowsHash: { type: String, default: null },
    submittedStudents: { type: Number, default: 0 },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, default: null },
    ...auditFields,
  },
  { ...baseSchemaOptions('exam_mark_sheets'), minimize: false },
);
sheetSchema.index({ tenantId: 1, examId: 1, sectionOfferingId: 1, kind: 1, subjectId: 1 }, { unique: true, name: 'one_sheet_per_section_subject' });
sheetSchema.index({ tenantId: 1, assignedEmployeeId: 1, status: 1 });
sheetSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1, status: 1 });
sheetSchema.plugin(tenantScopePlugin);
export const ExamMarkSheet = model<ExamMarkSheetDoc>('ExamMarkSheet', sheetSchema);

/** What a saved cell holds. Marks are whole hundredths (64.5 → 6450). */
export interface StoredCell {
  status: 'BLANK' | 'MARKS' | 'AB' | 'EX' | 'LT' | 'LEVEL' | 'TEXT';
  value: number | null;
  code: string | null;
  rubric: Record<string, string> | null;
  text: string | null;
  /** The class teacher's private note (Remarks sheet only). */
  privateText: string | null;
  /** Why Exempt. */
  reason: string | null;
}

export interface ExamMarkDoc extends Scoped, StoredCell {
  examId: string;
  sheetId: string;
  studentId: string;
  partKey: string;
  version: number;
  source: MarkSource;
}

/** CORRECTION: an approved correction changed an approved mark (Part 5). */
export type MarkSource = 'TYPED' | 'PASTE' | 'IMPORT' | 'CORRECTION';
const MARK_SOURCES = ['TYPED', 'PASTE', 'IMPORT', 'CORRECTION'];

const cellFields = {
  status: { type: String, enum: ['BLANK', 'MARKS', 'AB', 'EX', 'LT', 'LEVEL', 'TEXT'], required: true },
  value: { type: Number, default: null },
  code: { type: String, default: null },
  rubric: { type: Schema.Types.Mixed, default: null },
  text: { type: String, default: null, maxlength: 2000 },
  privateText: { type: String, default: null, maxlength: 2000 },
  reason: { type: String, default: null, maxlength: 300 },
} as const;

const markSchema = new Schema<ExamMarkDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    sheetId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    partKey: { type: String, required: true, immutable: true },
    ...cellFields,
    version: { type: Number, default: 1 },
    source: { type: String, enum: MARK_SOURCES, default: 'TYPED' },
    ...auditFields,
  },
  baseSchemaOptions('exam_marks'),
);
markSchema.index({ tenantId: 1, sheetId: 1, studentId: 1, partKey: 1 }, { unique: true, name: 'one_cell' });
markSchema.index({ tenantId: 1, examId: 1, studentId: 1 });
markSchema.plugin(tenantScopePlugin);
export const ExamMark = model<ExamMarkDoc>('ExamMark', markSchema);

export interface ExamMarkHistoryDoc extends BaseDoc, StoredCell {
  tenantId: string;
  schoolId: string;
  examId: string;
  sheetId: string;
  markId: string;
  studentId: string;
  partKey: string;
  version: number;
  source: MarkSource;
  changedBy: string;
  changedAt: Date;
}

const historySchema = new Schema<ExamMarkHistoryDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    sheetId: { type: String, required: true, immutable: true },
    markId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    partKey: { type: String, required: true, immutable: true },
    ...cellFields,
    version: { type: Number, required: true, immutable: true },
    source: { type: String, enum: MARK_SOURCES, required: true, immutable: true },
    changedBy: { type: String, required: true, immutable: true },
    changedAt: { type: Date, required: true, immutable: true },
  },
  baseSchemaOptions('exam_mark_history'),
);
historySchema.index({ tenantId: 1, sheetId: 1, studentId: 1, changedAt: 1 });
historySchema.plugin(tenantScopePlugin);
export const ExamMarkHistory = model<ExamMarkHistoryDoc>('ExamMarkHistory', historySchema);

export interface SnapshotCell extends StoredCell {
  studentId: string;
  partKey: string;
  version: number;
}

/** The sheet exactly as it was submitted. Never changes. */
export interface ExamSheetSnapshotDoc extends BaseDoc {
  tenantId: string;
  schoolId: string;
  examId: string;
  sheetId: string;
  submissionNumber: number;
  rowsHash: string;
  studentIds: string[];
  cells: SnapshotCell[];
  submittedAt: Date;
  submittedBy: string;
}

const snapshotSchema = new Schema<ExamSheetSnapshotDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    sheetId: { type: String, required: true, immutable: true },
    submissionNumber: { type: Number, required: true, immutable: true },
    rowsHash: { type: String, required: true, immutable: true },
    studentIds: { type: [String], default: [], immutable: true },
    cells: { type: Schema.Types.Mixed, default: [], immutable: true },
    submittedAt: { type: Date, required: true, immutable: true },
    submittedBy: { type: String, required: true, immutable: true },
  },
  baseSchemaOptions('exam_mark_sheet_snapshots'),
);
snapshotSchema.index({ tenantId: 1, sheetId: 1, submissionNumber: 1 }, { unique: true, name: 'one_snapshot_per_submit' });
snapshotSchema.plugin(tenantScopePlugin);
export const ExamSheetSnapshot = model<ExamSheetSnapshotDoc>('ExamSheetSnapshot', snapshotSchema);

// ═════════════════════════════════════════════════════════════ Part 5 — results, report cards, release, corrections, queries

/**
 * One calculation of one section's results. `inputHash` is a fingerprint of everything used (approved cells, approved grace, the list,
 * the rules version, supplementary attempts): the same inputs never make a second run, and a different fingerprint now means "out of date".
 */
export interface ExamResultRunDoc extends Scoped {
  examId: string;
  locationId: string;
  academicSessionId: string;
  classOfferingId: string;
  sectionOfferingId: string;
  runNumber: number;
  status: ExamRunStatus;
  inputHash: string;
  rulesId: string;
  rulesVersion: number;
  calculatedAt: Date;
  calculatedBy: string;
  approvedAt: Date | null;
  approvedBy: string | null;
  counts: ExamRunCountsDTO;
  /** Students whose result differs from the run before. */
  changedStudentIds: string[];
  /** Students whose report card matches this run (built now, or unchanged from an earlier card). */
  cardsBuiltFor: string[];
}

const runSchema = new Schema<ExamResultRunDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    classOfferingId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    runNumber: { type: Number, required: true, immutable: true },
    status: { type: String, enum: EXAM_RUN_STATUSES, required: true },
    inputHash: { type: String, required: true, immutable: true },
    rulesId: { type: String, required: true, immutable: true },
    rulesVersion: { type: Number, required: true, immutable: true },
    calculatedAt: { type: Date, required: true, immutable: true },
    calculatedBy: { type: String, required: true, immutable: true },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, default: null },
    counts: { type: Schema.Types.Mixed, required: true },
    changedStudentIds: { type: [String], default: [] },
    cardsBuiltFor: { type: [String], default: [] },
    ...auditFields,
  },
  { ...baseSchemaOptions('exam_result_runs'), minimize: false },
);
runSchema.index({ tenantId: 1, examId: 1, sectionOfferingId: 1, runNumber: 1 }, { unique: true, name: 'one_run_number' });
runSchema.index({ tenantId: 1, examId: 1, sectionOfferingId: 1, status: 1 });
runSchema.plugin(tenantScopePlugin);
export const ExamResultRun = model<ExamResultRunDoc>('ExamResultRun', runSchema);

/** What one subject result keeps: the words and numbers shown, and every step of how it was made. */
export interface StoredSubjectResult extends Omit<ExamResultSubjectDTO, 'subjectName'> {
  /** Exact numbers as fractions "n/d" for the exam total, so nothing is rounded twice. */
  exact: { total: string; outOf: string } | null;
}

export interface ExamResultDoc extends Scoped {
  examId: string;
  runId: string;
  sectionOfferingId: string;
  studentId: string;
  rollNumber: string | null;
  subjects: StoredSubjectResult[];
  total: string | null;
  outOf: string | null;
  percent: string | null;
  /** The exact percent as "n/d" (for the year's outcome). */
  exactPercent: string | null;
  grade: string | null;
  outcome: ExamOutcome;
  reasons: string[];
  /** A fingerprint of this student's result, to tell what changed between runs. */
  resultHash: string;
}

const resultSchema = new Schema<ExamResultDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    runId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    rollNumber: { type: String, default: null, immutable: true },
    subjects: { type: Schema.Types.Mixed, default: [], immutable: true },
    total: { type: String, default: null, immutable: true },
    outOf: { type: String, default: null, immutable: true },
    percent: { type: String, default: null, immutable: true },
    exactPercent: { type: String, default: null, immutable: true },
    grade: { type: String, default: null, immutable: true },
    outcome: { type: String, enum: EXAM_OUTCOMES, required: true, immutable: true },
    reasons: { type: [String], default: [], immutable: true },
    resultHash: { type: String, required: true, immutable: true },
  },
  { ...baseSchemaOptions('exam_results'), minimize: false },
);
resultSchema.index({ tenantId: 1, runId: 1, studentId: 1 }, { unique: true, name: 'one_result_per_run_student' });
resultSchema.index({ tenantId: 1, examId: 1, studentId: 1 });
resultSchema.plugin(tenantScopePlugin);
export const ExamResult = model<ExamResultDoc>('ExamResult', resultSchema);

/** Grace marks: added to a subject total when approved by someone else. The raw marks never change. */
export interface ExamGraceDoc extends Scoped {
  examId: string;
  locationId: string;
  sectionOfferingId: string;
  studentId: string;
  subjectId: string;
  /** Whole hundredths. */
  amount: number;
  reason: string;
  status: ExamDecisionStatus;
  proposedBy: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  note: string | null;
}

const graceSchema = new Schema<ExamGraceDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    subjectId: { type: String, required: true, immutable: true },
    amount: { type: Number, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 300, immutable: true },
    status: { type: String, enum: EXAM_DECISION_STATUSES, default: 'PENDING' },
    proposedBy: { type: String, required: true, immutable: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: null, maxlength: 300 },
    ...auditFields,
  },
  baseSchemaOptions('exam_grace'),
);
graceSchema.index({ tenantId: 1, examId: 1, studentId: 1, subjectId: 1 });
graceSchema.plugin(tenantScopePlugin);
export const ExamGrace = model<ExamGraceDoc>('ExamGrace', graceSchema);

/**
 * A frozen report card. Versions of one student's card for one exam go up 1, 2, 3; `current` marks the one parents see (set only by a
 * release). A new version stays READY, and the older one stays current, until the new one is released.
 */
export interface ExamReportCardDoc extends Scoped {
  examId: string;
  locationId: string;
  academicSessionId: string;
  sectionOfferingId: string;
  studentId: string;
  runId: string;
  resultId: string;
  layoutId: string | null;
  versionNumber: number;
  status: ExamCardStatus;
  current: boolean;
  content: ExamReportCardContent;
  contentHash: string;
  builtAt: Date;
  builtBy: string;
  releasedAt: Date | null;
  releaseId: string | null;
  replacedAt: Date | null;
}

const cardSchema = new Schema<ExamReportCardDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    runId: { type: String, required: true, immutable: true },
    resultId: { type: String, required: true, immutable: true },
    layoutId: { type: String, default: null, immutable: true },
    versionNumber: { type: Number, required: true, immutable: true },
    status: { type: String, enum: EXAM_CARD_STATUSES, default: 'READY' },
    current: { type: Boolean, default: false },
    content: { type: Schema.Types.Mixed, required: true, immutable: true },
    contentHash: { type: String, required: true, immutable: true },
    builtAt: { type: Date, required: true, immutable: true },
    builtBy: { type: String, required: true, immutable: true },
    releasedAt: { type: Date, default: null },
    releaseId: { type: String, default: null },
    replacedAt: { type: Date, default: null },
    ...auditFields,
  },
  { ...baseSchemaOptions('exam_report_cards'), minimize: false },
);
cardSchema.index({ tenantId: 1, examId: 1, studentId: 1, versionNumber: 1 }, { unique: true, name: 'one_card_version' });
cardSchema.index({ tenantId: 1, examId: 1, studentId: 1 }, { unique: true, partialFilterExpression: { current: true }, name: 'one_current_card' });
cardSchema.index({ tenantId: 1, studentId: 1, status: 1 });
cardSchema.plugin(tenantScopePlugin);
export const ExamReportCard = model<ExamReportCardDoc>('ExamReportCard', cardSchema);

/** One press of Release Now. The Idempotency-Key makes a retry the same release. */
export interface ExamReleaseDoc extends Scoped {
  examId: string;
  locationId: string;
  releaseNumber: number;
  idempotencyKey: string;
  sectionIds: string[];
  studentIds: string[];
  cardIds: string[];
  updates: number;
  releasedAt: Date;
  releasedBy: string;
}

const releaseSchema = new Schema<ExamReleaseDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    releaseNumber: { type: Number, required: true, immutable: true },
    idempotencyKey: { type: String, required: true, immutable: true },
    sectionIds: { type: [String], default: [], immutable: true },
    studentIds: { type: [String], default: [], immutable: true },
    cardIds: { type: [String], default: [], immutable: true },
    updates: { type: Number, default: 0, immutable: true },
    releasedAt: { type: Date, required: true, immutable: true },
    releasedBy: { type: String, required: true, immutable: true },
  },
  baseSchemaOptions('exam_releases'),
);
releaseSchema.index({ tenantId: 1, examId: 1, idempotencyKey: 1 }, { unique: true, name: 'one_release_per_key' });
releaseSchema.index({ tenantId: 1, examId: 1, releaseNumber: 1 }, { unique: true, name: 'one_release_number' });
releaseSchema.plugin(tenantScopePlugin);
export const ExamRelease = model<ExamReleaseDoc>('ExamRelease', releaseSchema);

/** A student whose results are held back: the parent sees "Results not yet released". The reason is private. */
export interface ExamHoldDoc extends Scoped {
  examId: string;
  studentId: string;
  sectionOfferingId: string;
  reason: string;
  heldBy: string;
  heldAt: Date;
  liftedAt: Date | null;
  liftedBy: string | null;
}

const holdSchema = new Schema<ExamHoldDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 300, immutable: true },
    heldBy: { type: String, required: true, immutable: true },
    heldAt: { type: Date, required: true, immutable: true },
    liftedAt: { type: Date, default: null },
    liftedBy: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('exam_holds'),
);
holdSchema.index({ tenantId: 1, examId: 1, studentId: 1 }, { unique: true, partialFilterExpression: { liftedAt: null }, name: 'one_live_hold' });
holdSchema.plugin(tenantScopePlugin);
export const ExamHold = model<ExamHoldDoc>('ExamHold', holdSchema);

/** A change to an approved mark. Approved by someone else; the old value stays in the mark's history. */
export interface ExamCorrectionDoc extends Scoped {
  examId: string;
  locationId: string;
  academicSessionId: string;
  sheetId: string;
  sectionOfferingId: string;
  studentId: string;
  partKey: string;
  before: StoredCell;
  /** The mark's version when asked: a mark changed meanwhile makes the correction stale. */
  beforeVersion: number;
  after: StoredCell;
  reason: string;
  status: ExamDecisionStatus;
  impact: ExamCorrectionImpactDTO;
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  note: string | null;
  queryId: string | null;
  runId: string | null;
}

const correctionSchema = new Schema<ExamCorrectionDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    sheetId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    partKey: { type: String, required: true, immutable: true },
    before: { type: Schema.Types.Mixed, required: true, immutable: true },
    beforeVersion: { type: Number, required: true, immutable: true },
    after: { type: Schema.Types.Mixed, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 500, immutable: true },
    status: { type: String, enum: EXAM_DECISION_STATUSES, default: 'PENDING' },
    impact: { type: Schema.Types.Mixed, required: true },
    requestedBy: { type: String, required: true, immutable: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: null, maxlength: 300 },
    queryId: { type: String, default: null },
    runId: { type: String, default: null },
    ...auditFields,
  },
  { ...baseSchemaOptions('exam_corrections'), minimize: false },
);
correctionSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1, status: 1 });
correctionSchema.index({ tenantId: 1, examId: 1, studentId: 1 });
correctionSchema.plugin(tenantScopePlugin);
export const ExamCorrection = model<ExamCorrectionDoc>('ExamCorrection', correctionSchema);

/** A parent's question about a released result. The message is the parent's own words (personal). */
export interface ExamQueryDoc extends Scoped {
  examId: string;
  locationId: string;
  academicSessionId: string;
  studentId: string;
  sectionOfferingId: string;
  reportCardId: string;
  askedByUserId: string;
  subjectId: string | null;
  category: ExamQueryCategory;
  message: string;
  status: ExamQueryStatus;
  decision: ExamQueryDecision | null;
  answer: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  correctionId: string | null;
}

const querySchema = new Schema<ExamQueryDoc>(
  {
    ...ids,
    examId: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    reportCardId: { type: String, required: true, immutable: true },
    askedByUserId: { type: String, required: true, immutable: true },
    subjectId: { type: String, default: null, immutable: true },
    category: { type: String, enum: EXAM_QUERY_CATEGORIES, required: true, immutable: true },
    message: { type: String, required: true, maxlength: 1000, immutable: true },
    status: { type: String, enum: EXAM_QUERY_STATUSES, default: 'OPEN' },
    decision: { type: String, enum: [...EXAM_QUERY_DECISIONS, null], default: null },
    answer: { type: String, default: null, maxlength: 1000 },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    correctionId: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('exam_queries'),
);
querySchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1, status: 1 });
querySchema.index({ tenantId: 1, studentId: 1 });
querySchema.plugin(tenantScopePlugin);
export const ExamQuery = model<ExamQueryDoc>('ExamQuery', querySchema);

/** Every model of the module, for the seed wipe and the data-classification test. */
export const EXAM_MODELS = {
  ExamRules,
  ExamLayout,
  Exam,
  ExamSitting,
  ExamDateSheetVersion,
  ExamCandidate,
  ExamSeat,
  ExamDuty,
  ExamGrant,
  ExamPresence,
  ExamIncident,
  ExamMarkSheet,
  ExamMark,
  ExamMarkHistory,
  ExamSheetSnapshot,
  ExamResultRun,
  ExamResult,
  ExamGrace,
  ExamReportCard,
  ExamRelease,
  ExamHold,
  ExamCorrection,
  ExamQuery,
};
