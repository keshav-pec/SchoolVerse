import { Schema, model } from 'mongoose';
import {
  EXAM_BUNDLES,
  EXAM_LAYOUT_STARTERS,
  EXAM_LAYOUT_STATUSES,
  EXAM_RULES_STATUSES,
  EXAM_STARTERS,
  EXAM_STATUSES,
  EXAM_TYPES,
  type ExamBundle,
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
 * Module 10 collections (Part 1: setup and planning). Every row carries tenant and school; rules, layouts, exams and lists also carry
 * campus and session. Marks, results, report cards, releases and corrections come with Parts 3 and 5.
 *
 *   exam_rules                  versioned rules per campus + session; an exam pins the version it started with
 *   exam_report_layouts         versioned report card layouts (versions of one layout share `familyId`)
 *   exams → exam_sittings       one paper per class × subject × part that needs a sitting
 *         → exam_date_sheet_versions   what parents see: a frozen copy at each publish (old versions are kept)
 *         → exam_candidates     the frozen student list (one row per student)
 *         → exam_seats, exam_duties    per time slot (date + start time)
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
    ...auditFields,
  },
  baseSchemaOptions('exams'),
);
examSchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1, startDate: 1 });
examSchema.index({ tenantId: 1, classOfferingIds: 1 });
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

/** Every model of the module, for the seed wipe and the data-classification test. */
export const EXAM_MODELS = { ExamRules, ExamLayout, Exam, ExamSitting, ExamDateSheetVersion, ExamCandidate, ExamSeat, ExamDuty, ExamGrant };
