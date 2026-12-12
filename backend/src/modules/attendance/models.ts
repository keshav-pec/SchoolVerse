import { Schema, model } from 'mongoose';
import {
  ATTENDANCE_BUNDLES,
  ATTENDANCE_MODES,
  ATTENDANCE_REASONS,
  ATTENDANCE_STATUSES,
  CORRECTION_SOURCES,
  CORRECTION_STATES,
  DAY_STATUSES,
  DISPUTE_STATES,
  LEAVE_PARTS,
  LEAVE_REQUEST_STATES,
  POLICY_STATUSES,
  REGISTER_KINDS,
  REGISTER_STATUSES,
  WEEKDAYS,
  type AttendanceBundle,
  type AttendanceMode,
  type AttendanceReason,
  type AttendanceStatus,
  type ClassShortageDTO,
  type CorrectionSource,
  type CorrectionState,
  type DayStatus,
  type DisputeState,
  type LeavePart,
  type LeaveRequestState,
  type ParentAlertSettings,
  type PolicyStatus,
  type RegisterKind,
  type RegisterStatus,
  type StatusWeights,
  type Weekday,
} from '@shared';
import { auditFields, baseSchemaOptions, uuidPrimaryKey, type AuditFields, type BaseDoc } from '../../db/plugins/base';
import { tenantScopePlugin } from '../../db/plugins/tenant-scope';

/**
 * Module 9 collections. Every row carries tenant and school; registers, marks and summaries also carry campus and session.
 *
 *   attendance_policy_versions → the rules a register used (`policyId`)
 *   attendance_registers (one per class + day, or lesson + day) → attendance_marks (+ attendance_mark_history)
 *   attendance_daily_summaries  one official result per student per day, rebuilt from submitted registers only
 *
 * A draft register keeps only its exceptions; marks are written once, at Submit, in one transaction. Marks never change in place:
 * a correction (Part 3) writes a new revision and keeps the old one in the history.
 */

const ids = {
  ...uuidPrimaryKey,
  tenantId: { type: String, required: true, immutable: true },
  schoolId: { type: String, required: true, immutable: true },
} as const;

// ───────────────────────────────────────────────────────────── rules

export interface AttendancePolicyDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  academicSessionId: string;
  status: PolicyStatus;
  /** 0 for the draft; 1, 2, 3 … once published. */
  versionNumber: number;
  effectiveFrom: string | null;
  /** The day before the next version starts. */
  effectiveTo: string | null;
  /** Bumped by every draft save; a stale save is refused. */
  revision: number;
  mode: AttendanceMode;
  schoolDays: Weekday[];
  submitBy: string;
  backDays: number;
  lockAfterDays: number;
  weights: StatusWeights;
  shortagePercent: number;
  approachingMargin: number;
  minDaysForShortage: number;
  classShortage: ClassShortageDTO[];
  sameDaySelfCorrection: boolean;
  parentAlerts: ParentAlertSettings;
  publishedAt: Date | null;
  publishedBy: string | null;
}

const weightsSchema = new Schema<StatusWeights>(
  Object.fromEntries(ATTENDANCE_STATUSES.map((s) => [s, { type: Number, default: null }])) as Record<AttendanceStatus, { type: NumberConstructor; default: null }>,
  { _id: false },
);

const policySchema = new Schema<AttendancePolicyDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    status: { type: String, enum: POLICY_STATUSES, required: true },
    versionNumber: { type: Number, default: 0 },
    effectiveFrom: { type: String, default: null },
    effectiveTo: { type: String, default: null },
    revision: { type: Number, default: 1 },
    mode: { type: String, enum: ATTENDANCE_MODES, required: true },
    schoolDays: { type: [{ type: String, enum: WEEKDAYS }], default: [] },
    submitBy: { type: String, required: true },
    backDays: { type: Number, required: true },
    lockAfterDays: { type: Number, required: true },
    weights: { type: weightsSchema, required: true },
    shortagePercent: { type: Number, required: true },
    approachingMargin: { type: Number, required: true },
    minDaysForShortage: { type: Number, required: true },
    classShortage: { type: [new Schema<ClassShortageDTO>({ classOfferingId: { type: String, required: true }, percent: { type: Number, required: true } }, { _id: false })], default: [] },
    sameDaySelfCorrection: { type: Boolean, default: true },
    parentAlerts: { type: new Schema<ParentAlertSettings>({ enabled: { type: Boolean, default: true }, sendAfter: { type: String, required: true }, includeLate: { type: Boolean, default: false } }, { _id: false }), required: true },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('attendance_policy_versions'),
);
// One draft per campus + session, and version numbers never repeat.
policySchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1 }, { unique: true, partialFilterExpression: { status: 'DRAFT' }, name: 'one_attendance_draft' });
policySchema.index({ tenantId: 1, locationId: 1, academicSessionId: 1, versionNumber: 1 }, { unique: true, partialFilterExpression: { status: 'PUBLISHED' }, name: 'one_attendance_version_number' });
policySchema.plugin(tenantScopePlugin);
export const AttendancePolicy = model<AttendancePolicyDoc>('AttendancePolicy', policySchema);

// ───────────────────────────────────────────────────────────── No-School Days

export interface NoSchoolDayDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  academicSessionId: string;
  date: string;
  name: string;
}

const noSchoolDaySchema = new Schema<NoSchoolDayDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    ...auditFields,
  },
  baseSchemaOptions('attendance_no_school_days'),
);
noSchoolDaySchema.index({ tenantId: 1, locationId: 1, date: 1 }, { unique: true });
noSchoolDaySchema.plugin(tenantScopePlugin);
export const NoSchoolDay = model<NoSchoolDayDoc>('AttendanceNoSchoolDay', noSchoolDaySchema);

// ───────────────────────────────────────────────────────────── registers

export interface MarkInput {
  studentId: string;
  status: AttendanceStatus;
  reason: AttendanceReason | null;
  note: string | null;
}

export interface RosterRow {
  studentId: string;
  sectionOfferingId: string;
  rollNumber: string | null;
}

export interface RegisterCounts {
  PRESENT: number;
  ABSENT: number;
  LATE: number;
  HALF_DAY: number;
  EXCUSED: number;
  total: number;
}

export interface AttendanceRegisterDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  academicSessionId: string;
  /** `D|<section>|<date>` or `P|<lesson>|<date>`: one register per class per day, or per lesson per day. */
  registerKey: string;
  kind: RegisterKind;
  date: string;
  classOfferingId: string;
  sectionOfferingIds: string[];
  timetableEntryId: string | null;
  teachingGroupId: string | null;
  subjectOfferingId: string | null;
  periodId: string | null;
  startMin: number | null;
  endMin: number | null;
  /** The teachers the published timetable named, before any one-day change (kept for the audit trail). */
  scheduledTeacherIds: string[];
  policyId: string;
  mode: AttendanceMode;
  status: RegisterStatus;
  revision: number;
  /** DRAFT only: the exceptions saved so far. Never counted, never sent, never in a report. */
  exceptions: MarkInput[];
  draftSavedAt: Date | null;
  draftSavedBy: string | null;
  rosterHash: string | null;
  rosterSnapshot: RosterRow[];
  /** DRAFT only: the last few rosters shown to someone, by hash, so a stale submit can say who was added or removed. */
  shownRosters: { hash: string; studentIds: string[] }[];
  counts: RegisterCounts | null;
  submittedAt: Date | null;
  submittedBy: string | null;
  submittedByEmployeeId: string | null;
  /** The class's own teacher when someone else marked for them. */
  markedForEmployeeId: string | null;
  onBehalfReason: string | null;
  /** The Idempotency-Key of the submit that worked: a retry with the same key gets the same answer. */
  submitKey: string | null;
  lockedAt: Date | null;
}

const markInputSchema = new Schema<MarkInput>(
  {
    studentId: { type: String, required: true },
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    reason: { type: String, enum: [...ATTENDANCE_REASONS, null], default: null },
    note: { type: String, default: null, maxlength: 200 },
  },
  { _id: false },
);

const registerSchema = new Schema<AttendanceRegisterDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    registerKey: { type: String, required: true, immutable: true },
    kind: { type: String, enum: REGISTER_KINDS, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    classOfferingId: { type: String, required: true },
    sectionOfferingIds: { type: [String], default: [] },
    timetableEntryId: { type: String, default: null },
    teachingGroupId: { type: String, default: null },
    subjectOfferingId: { type: String, default: null },
    periodId: { type: String, default: null },
    startMin: { type: Number, default: null },
    endMin: { type: Number, default: null },
    scheduledTeacherIds: { type: [String], default: [] },
    policyId: { type: String, required: true },
    mode: { type: String, enum: ATTENDANCE_MODES, required: true },
    status: { type: String, enum: REGISTER_STATUSES, default: 'DRAFT', required: true },
    revision: { type: Number, default: 1 },
    exceptions: { type: [markInputSchema], default: [] },
    draftSavedAt: { type: Date, default: null },
    draftSavedBy: { type: String, default: null },
    rosterHash: { type: String, default: null },
    rosterSnapshot: { type: [new Schema<RosterRow>({ studentId: { type: String, required: true }, sectionOfferingId: { type: String, required: true }, rollNumber: { type: String, default: null } }, { _id: false })], default: [] },
    shownRosters: { type: [new Schema({ hash: { type: String, required: true }, studentIds: { type: [String], default: [] } }, { _id: false })], default: [] },
    counts: { type: new Schema<RegisterCounts>(Object.fromEntries([...ATTENDANCE_STATUSES, 'total'].map((k) => [k, { type: Number, default: 0 }])), { _id: false }), default: null },
    submittedAt: { type: Date, default: null },
    submittedBy: { type: String, default: null },
    submittedByEmployeeId: { type: String, default: null },
    markedForEmployeeId: { type: String, default: null },
    onBehalfReason: { type: String, default: null, maxlength: 300 },
    submitKey: { type: String, default: null },
    lockedAt: { type: Date, default: null },
    ...auditFields,
  },
  baseSchemaOptions('attendance_registers'),
);
registerSchema.index({ tenantId: 1, registerKey: 1 }, { unique: true, name: 'one_register_per_class_day' });
registerSchema.index({ tenantId: 1, locationId: 1, date: 1 });
registerSchema.index({ tenantId: 1, sectionOfferingIds: 1, date: 1 });
registerSchema.index({ tenantId: 1, academicSessionId: 1, status: 1 });
registerSchema.plugin(tenantScopePlugin);
export const AttendanceRegister = model<AttendanceRegisterDoc>('AttendanceRegister', registerSchema);

// ───────────────────────────────────────────────────────────── marks

export interface AttendanceMarkDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  registerId: string;
  kind: RegisterKind;
  date: string;
  locationId: string;
  academicSessionId: string;
  studentId: string;
  sectionOfferingId: string;
  subjectOfferingId: string | null;
  status: AttendanceStatus;
  reason: AttendanceReason | null;
  note: string | null;
  /** 1 at submit; a correction adds one. The old value stays in `attendance_mark_history`. */
  revision: number;
  markedBy: string;
  markedAt: Date;
}

const markSchema = new Schema<AttendanceMarkDoc>(
  {
    ...ids,
    registerId: { type: String, required: true, immutable: true },
    kind: { type: String, enum: REGISTER_KINDS, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, required: true, immutable: true },
    subjectOfferingId: { type: String, default: null },
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    reason: { type: String, enum: [...ATTENDANCE_REASONS, null], default: null },
    note: { type: String, default: null, maxlength: 200 },
    revision: { type: Number, default: 1 },
    markedBy: { type: String, required: true },
    markedAt: { type: Date, required: true },
    ...auditFields,
  },
  baseSchemaOptions('attendance_marks'),
);
markSchema.index({ tenantId: 1, registerId: 1, studentId: 1 }, { unique: true, name: 'one_mark_per_student_register' });
markSchema.index({ tenantId: 1, studentId: 1, date: 1 });
markSchema.plugin(tenantScopePlugin);
export const AttendanceMark = model<AttendanceMarkDoc>('AttendanceMark', markSchema);

export const MARK_SOURCES = ['SUBMIT', 'CORRECTION'] as const;
export type MarkSource = (typeof MARK_SOURCES)[number];

export interface MarkHistoryDoc extends BaseDoc {
  tenantId: string;
  schoolId: string;
  markId: string;
  registerId: string;
  studentId: string;
  date: string;
  revision: number;
  status: AttendanceStatus;
  reason: AttendanceReason | null;
  note: string | null;
  source: MarkSource;
  correctionId: string | null;
  changedBy: string;
  changedAt: Date;
}

const markHistorySchema = new Schema<MarkHistoryDoc>(
  {
    ...ids,
    markId: { type: String, required: true, immutable: true },
    registerId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    revision: { type: Number, required: true, immutable: true },
    status: { type: String, enum: ATTENDANCE_STATUSES, required: true, immutable: true },
    reason: { type: String, enum: [...ATTENDANCE_REASONS, null], default: null, immutable: true },
    note: { type: String, default: null, immutable: true },
    source: { type: String, enum: MARK_SOURCES, required: true, immutable: true },
    correctionId: { type: String, default: null, immutable: true },
    changedBy: { type: String, required: true, immutable: true },
    changedAt: { type: Date, required: true, immutable: true },
  },
  baseSchemaOptions('attendance_mark_history'),
);
markHistorySchema.index({ tenantId: 1, markId: 1, revision: 1 }, { unique: true });
markHistorySchema.index({ tenantId: 1, studentId: 1, date: 1 });
markHistorySchema.plugin(tenantScopePlugin);
export const MarkHistory = model<MarkHistoryDoc>('AttendanceMarkHistory', markHistorySchema);

// ───────────────────────────────────────────────────────────── corrections and leave

export type CorrectionStatus = CorrectionState;

export interface CorrectionDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  registerId: string;
  markId: string;
  studentId: string;
  date: string;
  fromStatus: AttendanceStatus;
  toStatus: AttendanceStatus;
  toReason: AttendanceReason | null;
  note: string;
  status: CorrectionStatus;
  source: CorrectionSource;
  leaveRequestId: string | null;
  disputeId: string | null;
  /** The teacher who submitted fixed it the same day (the rules allow it): no second person needed. */
  selfApproved: boolean;
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
}

const correctionSchema = new Schema<CorrectionDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    registerId: { type: String, required: true, immutable: true },
    markId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    fromStatus: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    toStatus: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    toReason: { type: String, enum: [...ATTENDANCE_REASONS, null], default: null },
    note: { type: String, required: true, maxlength: 300 },
    status: { type: String, enum: CORRECTION_STATES, default: 'PENDING', required: true },
    source: { type: String, enum: CORRECTION_SOURCES, default: 'REQUEST', required: true },
    leaveRequestId: { type: String, default: null },
    disputeId: { type: String, default: null },
    selfApproved: { type: Boolean, default: false },
    requestedBy: { type: String, required: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, default: null, maxlength: 300 },
    ...auditFields,
  },
  baseSchemaOptions('attendance_corrections'),
);
// One open request per mark.
correctionSchema.index({ tenantId: 1, markId: 1 }, { unique: true, partialFilterExpression: { status: 'PENDING' }, name: 'one_pending_correction_per_mark' });
correctionSchema.index({ tenantId: 1, locationId: 1, status: 1 });
correctionSchema.index({ tenantId: 1, studentId: 1, date: 1 });
correctionSchema.plugin(tenantScopePlugin);
export const Correction = model<CorrectionDoc>('AttendanceCorrection', correctionSchema);

export type LeaveStatus = LeaveRequestState;
export type LeaveDayPart = LeavePart;

export interface LeaveRequestDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  academicSessionId: string;
  studentId: string;
  fromDate: string;
  toDate: string;
  dayPart: LeaveDayPart;
  category: AttendanceReason;
  note: string | null;
  status: LeaveStatus;
  /** The school days the request covers, and the ones approved. */
  requestedDates: string[];
  approvedDates: string[];
  /** Approved days already marked Absent where the reviewer chose to keep the mark: no suggestion for them any more. */
  dismissedDates: string[];
  requestedByUserId: string;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewMessage: string | null;
}

const leaveSchema = new Schema<LeaveRequestDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    fromDate: { type: String, required: true },
    toDate: { type: String, required: true },
    dayPart: { type: String, enum: LEAVE_PARTS, default: 'FULL', required: true },
    category: { type: String, enum: ATTENDANCE_REASONS, required: true },
    note: { type: String, default: null, maxlength: 300 },
    status: { type: String, enum: LEAVE_REQUEST_STATES, default: 'PENDING', required: true },
    requestedDates: { type: [String], default: [] },
    approvedDates: { type: [String], default: [] },
    dismissedDates: { type: [String], default: [] },
    requestedByUserId: { type: String, required: true },
    reviewedBy: { type: String, default: null },
    reviewedAt: { type: Date, default: null },
    reviewMessage: { type: String, default: null, maxlength: 300 },
    ...auditFields,
  },
  baseSchemaOptions('attendance_leave_requests'),
);
leaveSchema.index({ tenantId: 1, studentId: 1, status: 1 });
leaveSchema.index({ tenantId: 1, approvedDates: 1 });
leaveSchema.index({ tenantId: 1, locationId: 1, status: 1 });
leaveSchema.plugin(tenantScopePlugin);
export const LeaveRequest = model<LeaveRequestDoc>('AttendanceLeaveRequest', leaveSchema);

// ───────────────────────────────────────────────────────────── the official result

export interface DailySummaryDoc extends BaseDoc {
  tenantId: string;
  schoolId: string;
  studentId: string;
  date: string;
  locationId: string;
  academicSessionId: string;
  classOfferingId: string;
  sectionOfferingId: string;
  mode: AttendanceMode;
  status: DayStatus;
  /** How much the day counts (0 when it is not counted, e.g. Excused by default). Period mode: lessons held. */
  eligible: number;
  /** The attended share, by the rules' weights. */
  attended: number;
  registerIds: string[];
  policyId: string;
}

const summarySchema = new Schema<DailySummaryDoc>(
  {
    ...ids,
    studentId: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    locationId: { type: String, required: true },
    academicSessionId: { type: String, required: true },
    classOfferingId: { type: String, required: true },
    sectionOfferingId: { type: String, required: true },
    mode: { type: String, enum: ATTENDANCE_MODES, required: true },
    status: { type: String, enum: DAY_STATUSES, required: true },
    eligible: { type: Number, required: true },
    attended: { type: Number, required: true },
    registerIds: { type: [String], default: [] },
    policyId: { type: String, required: true },
  },
  baseSchemaOptions('attendance_daily_summaries'),
);
summarySchema.index({ tenantId: 1, studentId: 1, date: 1 }, { unique: true, name: 'one_summary_per_student_day' });
summarySchema.index({ tenantId: 1, sectionOfferingId: 1, date: 1 });
summarySchema.plugin(tenantScopePlugin);
export const DailySummary = model<DailySummaryDoc>('AttendanceDailySummary', summarySchema);

// ───────────────────────────────────────────────────────────── delegations and access

export interface DelegationDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  kind: RegisterKind;
  date: string;
  registerKey: string;
  sectionOfferingId: string | null;
  timetableEntryId: string | null;
  toEmployeeId: string;
  reason: string;
  revokedAt: Date | null;
  revokedBy: string | null;
}

const delegationSchema = new Schema<DelegationDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    kind: { type: String, enum: REGISTER_KINDS, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    registerKey: { type: String, required: true, immutable: true },
    sectionOfferingId: { type: String, default: null, immutable: true },
    timetableEntryId: { type: String, default: null, immutable: true },
    toEmployeeId: { type: String, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 200 },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('attendance_delegations'),
);
delegationSchema.index({ tenantId: 1, registerKey: 1, toEmployeeId: 1 }, { unique: true, partialFilterExpression: { revokedAt: { $type: 'null' } }, name: 'one_live_delegation' });
delegationSchema.index({ tenantId: 1, toEmployeeId: 1, date: 1 });
delegationSchema.plugin(tenantScopePlugin);
export const Delegation = model<DelegationDoc>('AttendanceDelegation', delegationSchema);

export interface AttendanceGrantDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  userId: string;
  bundles: AttendanceBundle[];
  locationIds: string[] | null;
  grantedBy: string;
}

const grantSchema = new Schema<AttendanceGrantDoc>(
  {
    ...ids,
    userId: { type: String, required: true, immutable: true },
    bundles: { type: [{ type: String, enum: ATTENDANCE_BUNDLES }], default: [] },
    locationIds: { type: [String], default: null },
    grantedBy: { type: String, required: true },
    ...auditFields,
  },
  baseSchemaOptions('attendance_access_grants'),
);
grantSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
grantSchema.plugin(tenantScopePlugin);
export const AttendanceGrant = model<AttendanceGrantDoc>('AttendanceGrant', grantSchema);

// ───────────────────────────────────────────────────────────── operations (Part 3)

/** "This lesson was never held": the admin closes an expected register, so it is not Missing. Undoing it sets `revokedAt`. */
export interface NotHeldDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  academicSessionId: string;
  registerKey: string;
  kind: RegisterKind;
  date: string;
  reason: string;
  revokedAt: Date | null;
  revokedBy: string | null;
}

const notHeldSchema = new Schema<NotHeldDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    registerKey: { type: String, required: true, immutable: true },
    kind: { type: String, enum: REGISTER_KINDS, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 200 },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('attendance_not_held'),
);
notHeldSchema.index({ tenantId: 1, registerKey: 1 }, { unique: true, partialFilterExpression: { revokedAt: { $type: 'null' } }, name: 'one_live_not_held' });
notHeldSchema.index({ tenantId: 1, locationId: 1, date: 1 });
notHeldSchema.plugin(tenantScopePlugin);
export const NotHeld = model<NotHeldDoc>('AttendanceNotHeld', notHeldSchema);

/** One reminder per register per day. Sending it is Communication's job (an outbox event). */
export interface ReminderDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  registerKey: string;
  /** The register's date. */
  date: string;
  /** The day the reminder was sent (school time). */
  sentOn: string;
  toEmployeeIds: string[];
  sentBy: string;
}

const reminderSchema = new Schema<ReminderDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    registerKey: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    sentOn: { type: String, required: true, immutable: true },
    toEmployeeIds: { type: [String], default: [] },
    sentBy: { type: String, required: true },
    ...auditFields,
  },
  baseSchemaOptions('attendance_reminders'),
);
reminderSchema.index({ tenantId: 1, registerKey: 1, sentOn: 1 }, { unique: true, name: 'one_reminder_per_register_day' });
reminderSchema.plugin(tenantScopePlugin);
export const Reminder = model<ReminderDoc>('AttendanceReminder', reminderSchema);

export const ALERT_STATES = ['QUEUED', 'SUPPRESSED', 'CORRECTED'] as const;
export type AlertState = (typeof ALERT_STATES)[number];
/** Why no message goes: the rules turned alerts off, or the register was for an earlier day. */
export const ALERT_SUPPRESS_REASONS = ['ALERTS_OFF', 'OLD_DAY'] as const;
export type AlertSuppressReason = (typeof ALERT_SUPPRESS_REASONS)[number];

/**
 * The decision to tell a parent about an absence: one per student per day (never one per lesson). Only a submitted absence (or a late,
 * when the rules say so) makes one. Communication sends it from `sendAfter` on the day; a correction later writes one correction event.
 */
export interface AlertDoc extends BaseDoc {
  tenantId: string;
  schoolId: string;
  locationId: string;
  studentId: string;
  date: string;
  registerId: string;
  markStatus: AttendanceStatus;
  status: AlertState;
  reason: AlertSuppressReason | null;
  sendAfter: string;
  correctedAt: Date | null;
}

const alertSchema = new Schema<AlertDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    registerId: { type: String, required: true },
    markStatus: { type: String, enum: ATTENDANCE_STATUSES, required: true },
    status: { type: String, enum: ALERT_STATES, required: true },
    reason: { type: String, enum: [...ALERT_SUPPRESS_REASONS, null], default: null },
    sendAfter: { type: String, required: true },
    correctedAt: { type: Date, default: null },
  },
  baseSchemaOptions('attendance_alerts'),
);
alertSchema.index({ tenantId: 1, studentId: 1, date: 1 }, { unique: true, name: 'one_alert_per_student_day' });
alertSchema.index({ tenantId: 1, locationId: 1, date: 1 });
alertSchema.plugin(tenantScopePlugin);
export const AttendanceAlert = model<AlertDoc>('AttendanceAlert', alertSchema);

/** A parent's "Report An Error" for one day. It never changes a mark; accepted, it becomes a correction request. */
export interface DisputeDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  locationId: string;
  academicSessionId: string;
  studentId: string;
  date: string;
  message: string;
  status: DisputeState;
  requestedByUserId: string;
  response: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  correctionId: string | null;
}

const disputeSchema = new Schema<DisputeDoc>(
  {
    ...ids,
    locationId: { type: String, required: true, immutable: true },
    academicSessionId: { type: String, required: true, immutable: true },
    studentId: { type: String, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    message: { type: String, required: true, maxlength: 300 },
    status: { type: String, enum: DISPUTE_STATES, default: 'OPEN', required: true },
    requestedByUserId: { type: String, required: true },
    response: { type: String, default: null, maxlength: 300 },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    correctionId: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('attendance_disputes'),
);
disputeSchema.index({ tenantId: 1, studentId: 1, date: 1 }, { unique: true, partialFilterExpression: { status: 'OPEN' }, name: 'one_open_dispute_per_day' });
disputeSchema.index({ tenantId: 1, locationId: 1, status: 1 });
disputeSchema.plugin(tenantScopePlugin);
export const Dispute = model<DisputeDoc>('AttendanceDispute', disputeSchema);
