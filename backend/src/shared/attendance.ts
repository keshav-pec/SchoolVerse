import type { Permission } from './permissions';
import type { Weekday } from './timetable';

/**
 * Module 9 — Student Attendance. Shared words, defaults and DTOs. Attendance stores ids only: students come from Module 4, teachers
 * and lessons from Modules 3 and 6.
 *
 *   Attendance Rules  one versioned set per campus + session (`attendance_policy_versions`)
 *   Register          one class's attendance for one day (DAILY) or one lesson (PERIOD)
 *   Mark              one student's status in a submitted register (+ its history)
 *   Day Summary       one student's official result for one day
 */

export const ATTENDANCE_MODES = ['DAILY', 'PERIOD', 'HYBRID'] as const;
export type AttendanceMode = (typeof ATTENDANCE_MODES)[number];
export const ATTENDANCE_MODE_LABELS: Record<AttendanceMode, { label: string; help: string }> = {
  DAILY: { label: 'Once a day', help: 'The class teacher takes one roll call each morning. Example: 8-A at 9:00.' },
  PERIOD: { label: 'Every lesson', help: 'Each subject teacher marks their own lesson. Example: Maths in 8-A, Period 2.' },
  HYBRID: { label: 'Once a day + lessons', help: 'The morning roll call is the official one. Lessons add subject detail only.' },
};

export const ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'EXCUSED'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];
export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = { PRESENT: 'Present', ABSENT: 'Absent', LATE: 'Late', HALF_DAY: 'Half-day', EXCUSED: 'Excused' };

/** A Day Summary also knows "part of the day" (Period mode: present in some lessons, absent in others). */
export const DAY_STATUSES = [...ATTENDANCE_STATUSES, 'PARTIAL'] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];

export const ATTENDANCE_REASONS = ['MEDICAL', 'PERSONAL', 'SCHOOL_ACTIVITY', 'TRANSPORT', 'OTHER'] as const;
export type AttendanceReason = (typeof ATTENDANCE_REASONS)[number];
export const ATTENDANCE_REASON_LABELS: Record<AttendanceReason, string> = { MEDICAL: 'Medical', PERSONAL: 'Personal', SCHOOL_ACTIVITY: 'School activity', TRANSPORT: 'Transport', OTHER: 'Other' };

export const REGISTER_KINDS = ['DAILY', 'PERIOD'] as const;
export type RegisterKind = (typeof REGISTER_KINDS)[number];

/** Stored. "Missing", "Pending" and "Exempt" are worked out from dates, never stored. */
export const REGISTER_STATUSES = ['DRAFT', 'SUBMITTED', 'LOCKED'] as const;
export type RegisterStatus = (typeof REGISTER_STATUSES)[number];

export const POLICY_STATUSES = ['DRAFT', 'PUBLISHED'] as const;
export type PolicyStatus = (typeof POLICY_STATUSES)[number];

/** How much a status counts towards "attended". `null` = not counted at all (the day leaves the total). */
export type StatusWeights = Record<AttendanceStatus, number | null>;

export interface ParentAlertSettings {
  enabled: boolean;
  /** An absence submitted after this time (school time zone) queues a message. */
  sendAfter: string;
  includeLate: boolean;
}

export interface ClassShortageDTO {
  classOfferingId: string;
  percent: number;
}

/** Everything a school can choose. Defaults below; nothing is hard-coded as a board rule. */
export interface AttendanceSettings {
  mode: AttendanceMode;
  /** Days attendance is taken. Empty = the timetable plan's school days, else Monday to Saturday. */
  schoolDays: Weekday[];
  /** The daily roll call should be in by this time (school time zone). After it, a register is Overdue. */
  submitBy: string;
  /** How many days back a teacher may still mark (0 = today only). */
  backDays: number;
  /** A submitted register locks this many days after its date. After that, only a correction changes it. */
  lockAfterDays: number;
  weights: StatusWeights;
  shortagePercent: number;
  /** "Approaching" starts this many points above the shortage line. */
  approachingMargin: number;
  /** Below this many eligible days the shortage state is "Not enough data". */
  minDaysForShortage: number;
  /** Only the shortage % can differ per class. */
  classShortage: ClassShortageDTO[];
  /** The teacher who submitted may correct their own register on the same day without approval. */
  sameDaySelfCorrection: boolean;
  parentAlerts: ParentAlertSettings;
}

export const DEFAULT_STATUS_WEIGHTS: StatusWeights = { PRESENT: 1, LATE: 1, HALF_DAY: 0.5, ABSENT: 0, EXCUSED: null };

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  mode: 'DAILY',
  schoolDays: [],
  submitBy: '10:00',
  backDays: 1,
  lockAfterDays: 2,
  weights: DEFAULT_STATUS_WEIGHTS,
  shortagePercent: 75,
  approachingMargin: 5,
  minDaysForShortage: 10,
  classShortage: [],
  sameDaySelfCorrection: true,
  parentAlerts: { enabled: true, sendAfter: '10:30', includeLate: false },
};

/** When no school days are set and the campus has no timetable plan. */
export const DEFAULT_SCHOOL_DAYS: Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

// ───────────────────────────────────────────────────────────── job bundle

/** Office staff who take attendance for anyone. Given to a Staff or Faculty login; never a new role. */
export const ATTENDANCE_BUNDLES = ['ATTENDANCE_CLERK'] as const;
export type AttendanceBundle = (typeof ATTENDANCE_BUNDLES)[number];
export const ATTENDANCE_BUNDLE_LABELS: Record<AttendanceBundle, { label: string; help: string }> = {
  ATTENDANCE_CLERK: { label: 'Attendance Clerk', help: 'Can take attendance for any class at their campus, ask for corrections, review leave and see reports.' },
};
export const ATTENDANCE_BUNDLE_PERMISSIONS: Record<AttendanceBundle, readonly Permission[]> = {
  ATTENDANCE_CLERK: ['attendance:view', 'attendance:mark', 'attendance:mark_any', 'attendance:correction:request', 'attendance:leave:review', 'attendance:report:view'],
};
export function attendanceBundlePermissions(bundles: readonly AttendanceBundle[]): Permission[] {
  return [...new Set(bundles.flatMap((b) => ATTENDANCE_BUNDLE_PERMISSIONS[b]))];
}

export interface AttendanceAccessGrantDTO {
  userId: string;
  fullName: string;
  email: string;
  role: string;
  bundles: AttendanceBundle[];
  locationIds: string[] | null;
}

// ───────────────────────────────────────────────────────────── rules

export interface AttendancePolicyDTO extends AttendanceSettings {
  policyId: string;
  locationId: string;
  academicSessionId: string;
  status: PolicyStatus;
  versionNumber: number;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  revision: number;
  publishedAt: string | null;
  publishedBy: string | null;
  updatedAt: string;
}

export interface AttendanceRulesDTO {
  locationId: string;
  academicSessionId: string;
  /** The rules in force today (or the next ones, before the first start date). */
  current: AttendancePolicyDTO | null;
  draft: AttendancePolicyDTO | null;
  versions: AttendancePolicyDTO[];
  /** The days attendance is taken when the rules leave them empty. */
  defaultSchoolDays: Weekday[];
  sessionStart: string;
  sessionEnd: string;
}

export const ATTENDANCE_READINESS_KEYS = ['SESSION', 'RULES', 'TIMETABLE', 'CLASS_TEACHERS', 'STUDENTS'] as const;
export type AttendanceReadinessKey = (typeof ATTENDANCE_READINESS_KEYS)[number];

export interface AttendanceReadinessItemDTO {
  key: AttendanceReadinessKey;
  ok: boolean;
  /** A blocker stops attendance; a warning only needs a look. */
  severity: 'BLOCKER' | 'WARNING';
  title: string;
  message: string;
  fix: { label: string; href: string } | null;
}

export interface AttendanceReadinessDTO {
  locationId: string;
  academicSessionId: string;
  ready: boolean;
  items: AttendanceReadinessItemDTO[];
}

export interface NoSchoolDayDTO {
  noSchoolDayId: string;
  locationId: string;
  academicSessionId: string;
  date: string;
  name: string;
  createdAt: string;
}

export interface AddNoSchoolDaysResultDTO {
  added: NoSchoolDayDTO[];
  /** Dates already marked as No-School Days. */
  skipped: string[];
}

// ───────────────────────────────────────────────────────────── registers

export const ROSTER_BADGES = ['NEW_TODAY', 'ON_LEAVE'] as const;
export type RosterBadge = (typeof ROSTER_BADGES)[number];

export interface RosterStudentDTO {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  sectionOfferingId: string;
  sectionLabel: string;
  badges: RosterBadge[];
}

export interface RegisterMarkDTO {
  studentId: string;
  status: AttendanceStatus;
  reason: AttendanceReason | null;
  /** Free text. Hidden as null when the caller may not see sensitive reasons. */
  note: string | null;
}

export interface RegisterCountsDTO {
  PRESENT: number;
  ABSENT: number;
  LATE: number;
  HALF_DAY: number;
  EXCUSED: number;
  total: number;
}

export interface PersonRefDTO {
  userId: string | null;
  employeeId: string | null;
  fullName: string;
}

export interface RegisterDTO {
  registerId: string;
  kind: RegisterKind;
  date: string;
  locationId: string;
  academicSessionId: string;
  classOfferingId: string;
  /** "8-A" or "8-A, 8-B" for a combined lesson, or the Teaching Group's name. */
  classLabel: string;
  sectionOfferingIds: string[];
  timetableEntryId: string | null;
  teachingGroupId: string | null;
  subjectOfferingId: string | null;
  subjectName: string | null;
  periodName: string | null;
  start: string | null;
  end: string | null;
  policyId: string;
  mode: AttendanceMode;
  status: RegisterStatus;
  revision: number;
  rosterHash: string;
  roster: RosterStudentDTO[];
  /** DRAFT: the saved exceptions (everyone else is shown as Present). SUBMITTED: every mark that is not Present. */
  exceptions: RegisterMarkDTO[];
  counts: RegisterCountsDTO;
  draftSavedAt: string | null;
  submittedAt: string | null;
  submittedBy: PersonRefDTO | null;
  /** Set when someone marked for the class's own teacher: "Marked by Meena for Ravi". */
  markedFor: PersonRefDTO | null;
  onBehalfReason: string | null;
  /** The teachers the timetable named before any one-day change. */
  scheduledTeachers: PersonRefDTO[];
  lockedAt: string | null;
  /** When the register locks (only a correction changes it after that). */
  locksOn: string;
  /** What the caller may do now, with a plain reason when not. */
  canEdit: boolean;
  readOnlyReason: string | null;
}

export interface SubmitResultDTO {
  register: RegisterDTO;
  counts: RegisterCountsDTO;
  submittedAt: string;
  submittedBy: PersonRefDTO;
  /** True when this was a retry of a submit that had already worked. */
  replayed: boolean;
}

export interface RosterChangeDTO {
  added: { studentId: string; fullName: string }[];
  removed: { studentId: string; fullName: string }[];
  rosterHash: string;
}

// ───────────────────────────────────────────────────────────── a teacher's day

export const TODAY_STATES = ['UP_NEXT', 'READY', 'DRAFT', 'SUBMITTED', 'OVERDUE', 'NOT_MARKABLE'] as const;
export type TodayState = (typeof TODAY_STATES)[number];

export interface TodayItemDTO {
  kind: RegisterKind;
  date: string;
  /** What to send to `POST /attendance/registers/resolve`. */
  target: { kind: RegisterKind; date: string; sectionOfferingId: string | null; timetableEntryId: string | null };
  registerId: string | null;
  locationId: string;
  academicSessionId: string;
  classLabel: string;
  subjectName: string | null;
  periodName: string | null;
  start: string | null;
  end: string | null;
  startMin: number | null;
  studentCount: number;
  state: TodayState;
  /** Why it cannot be marked, or why it is overdue. */
  reason: string | null;
  isSubstitute: boolean;
  isDelegated: boolean;
  submittedAt: string | null;
}

export interface TodayNoticeDTO {
  code: 'NOT_A_TEACHER' | 'NO_RULES' | 'NO_TIMETABLE' | 'NOT_A_SCHOOL_DAY' | 'NOTHING_TO_MARK';
  message: string;
}

export interface AttendanceTodayDTO {
  date: string;
  now: string;
  /** The first item still to do today, if any. */
  current: TodayItemDTO | null;
  items: TodayItemDTO[];
  /** Earlier days (inside the back-date limit) that still have no submitted register. */
  overdue: TodayItemDTO[];
  notices: TodayNoticeDTO[];
}

// ───────────────────────────────────────────────────────────── delegations

export interface DelegationDTO {
  delegationId: string;
  kind: RegisterKind;
  date: string;
  locationId: string;
  sectionOfferingId: string | null;
  timetableEntryId: string | null;
  classLabel: string;
  toEmployeeId: string;
  toName: string;
  reason: string;
  createdBy: string;
  createdAt: string;
}

// ───────────────────────────────────────────────────────────── for other modules

export interface DayStatusDTO {
  studentId: string;
  date: string;
  /** NOT_SUBMITTED is "missing": never an absence. NO_SCHOOL is a No-School Day or a day the school does not open. */
  state: 'RECORDED' | 'NOT_SUBMITTED' | 'NO_SCHOOL' | 'NOT_ENROLLED';
  status: DayStatus | null;
  /** Attended share of the day (0..1), or null when the day does not count. */
  attended: number | null;
  policyId: string | null;
}

export const ATTENDANCE_EVENT_TYPES = [
  'attendance.policy.published',
  'attendance.register.submitted',
  'attendance.no_school_day.added',
  'attendance.no_school_day.removed',
  'attendance.delegation.created',
  'attendance.delegation.revoked',
  'attendance.reminder.requested',
  'attendance.register.not_held',
  'attendance.correction.requested',
  'attendance.correction.approved',
  'attendance.correction.rejected',
  'attendance.leave.requested',
  'attendance.leave.decided',
  'attendance.dispute.raised',
  'attendance.alert.queued',
  'attendance.alert.corrected',
] as const;

// ═════════════════════════════════════════════════════════════ Part 3: operations, corrections, leave, numbers and reports

export interface RegisterTargetDTO {
  kind: RegisterKind;
  date: string;
  sectionOfferingId: string | null;
  timetableEntryId: string | null;
}

// ───────────────────────────────────────────────────────────── expected registers

/** Worked out, never stored: submitted, still on time, late (Missing), or not needed (lesson cancelled or closed as not held). */
export const EXPECTED_STATES = ['SUBMITTED', 'PENDING', 'MISSING', 'EXEMPT'] as const;
export type ExpectedState = (typeof EXPECTED_STATES)[number];
export const EXPECTED_STATE_LABELS: Record<ExpectedState, string> = { SUBMITTED: 'Submitted', PENDING: 'Not due yet', MISSING: 'Not submitted', EXEMPT: 'Not needed' };

export interface ExpectedRegisterDTO {
  /** The register key: one class per day, or one lesson per day. */
  key: string;
  kind: RegisterKind;
  date: string;
  target: RegisterTargetDTO;
  registerId: string | null;
  classOfferingId: string;
  sectionOfferingIds: string[];
  classLabel: string;
  subjectName: string | null;
  periodName: string | null;
  start: string | null;
  end: string | null;
  /** The class teacher, or the lesson's teachers that day (substitutes included). */
  teachers: { employeeId: string; fullName: string }[];
  studentCount: number;
  state: ExpectedState;
  /** "10:00" for a roll call, the lesson's end for a lesson. */
  dueBy: string;
  exemptReason: string | null;
  /** The not-held record, so it can be undone. */
  notHeldId: string | null;
  submittedAt: string | null;
  submittedBy: string | null;
  counts: RegisterCountsDTO | null;
  remindedAt: string | null;
}

export interface RegisterPulseDTO {
  expected: number;
  submitted: number;
  /** Not submitted yet, but still on time. */
  pending: number;
  missing: number;
  exempt: number;
}

export interface ExpectedRegistersDTO {
  locationId: string;
  academicSessionId: string;
  date: string;
  /** Null when no rules are in force on the date. */
  mode: AttendanceMode | null;
  schoolDay: { ok: boolean; reason: string | null };
  pulse: RegisterPulseDTO;
  rows: ExpectedRegisterDTO[];
}

// ───────────────────────────────────────────────────────────── Needs Attention

export const ATTENDANCE_ATTENTION_GROUPS = ['MISSING', 'CORRECTIONS', 'LEAVE', 'ROSTER_CHANGED', 'ALERTS', 'UNUSUAL'] as const;
export type AttendanceAttentionGroup = (typeof ATTENDANCE_ATTENTION_GROUPS)[number];
export const ATTENDANCE_ATTENTION_LABELS: Record<AttendanceAttentionGroup, { title: string; help: string }> = {
  MISSING: { title: 'Not submitted', help: 'Classes whose attendance should be in by now. Nobody is counted absent for these days.' },
  CORRECTIONS: { title: 'Corrections', help: 'Requests to change a submitted mark, and days a parent asked the school to check.' },
  LEAVE: { title: 'Leave', help: 'Leave requests from parents, and absences on approved leave days that can be changed to Excused.' },
  ROSTER_CHANGED: { title: 'Class list changed', help: 'A student joined or left after the attendance was submitted. New students have no mark for that day.' },
  ALERTS: { title: 'Messages to parents', help: 'Absences that parents will be told about. Check the mark if something looks wrong.' },
  UNUSUAL: { title: 'Unusual', help: 'Many more absences than usual in a class. For information only.' },
};

export const ATTENDANCE_ATTENTION_ACTIONS = ['SEND_REMINDER', 'LET_SOMEONE_ELSE_MARK', 'OPEN_REGISTER', 'MARK_NOT_HELD', 'REVIEW_CORRECTION', 'REVIEW_DISPUTE', 'REVIEW_LEAVE', 'APPLY_SUGGESTION'] as const;
export type AttendanceAttentionAction = (typeof ATTENDANCE_ATTENTION_ACTIONS)[number];

export interface AttendanceAttentionRowDTO {
  /** Stable for the same problem, so a screen can keep its place. */
  id: string;
  group: AttendanceAttentionGroup;
  /** ACTION needs someone to act; INFO is for a look only. */
  severity: 'ACTION' | 'INFO';
  cause: string;
  classLabel: string | null;
  date: string;
  /** Teachers, the requester or the parent. */
  who: string | null;
  /** Whole days since the date (or since the request). */
  ageDays: number;
  impact: string;
  /** The first is the main one. */
  actions: AttendanceAttentionAction[];
  registerId: string | null;
  target: RegisterTargetDTO | null;
  correctionId: string | null;
  leaveRequestId: string | null;
  disputeId: string | null;
  studentId: string | null;
  studentName: string | null;
}

export interface AttendanceAttentionGroupDTO {
  group: AttendanceAttentionGroup;
  title: string;
  help: string;
  count: number;
  rows: AttendanceAttentionRowDTO[];
}

export interface AttendanceAttentionDTO {
  locationId: string;
  academicSessionId: string;
  date: string;
  /** The first day looked at for Missing registers. */
  from: string;
  pulse: RegisterPulseDTO & { corrections: number; leave: number; alerts: number };
  groups: AttendanceAttentionGroupDTO[];
}

/** A bulk call answers item by item: "12 done, 2 skipped: …". */
export interface AttendanceBulkItemDTO {
  key: string;
  ok: boolean;
  reason: string | null;
}
export interface AttendanceBulkResultDTO {
  done: number;
  skipped: number;
  message: string;
  items: AttendanceBulkItemDTO[];
}

export interface NotHeldDTO {
  notHeldId: string;
  key: string;
  date: string;
  reason: string;
  createdAt: string;
}

// ───────────────────────────────────────────────────────────── corrections

export const CORRECTION_STATES = ['PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export type CorrectionState = (typeof CORRECTION_STATES)[number];
/** Where a correction came from: a teacher or office request, an approved leave, or a parent's "Report An Error". */
export const CORRECTION_SOURCES = ['REQUEST', 'LEAVE', 'DISPUTE'] as const;
export type CorrectionSource = (typeof CORRECTION_SOURCES)[number];

export interface MarkHistoryRowDTO {
  revision: number;
  status: AttendanceStatus;
  reason: AttendanceReason | null;
  source: 'SUBMIT' | 'CORRECTION';
  changedBy: string;
  changedAt: string;
}

export interface CorrectionDTO {
  correctionId: string;
  registerId: string;
  kind: RegisterKind;
  date: string;
  locationId: string;
  classLabel: string;
  subjectName: string | null;
  studentId: string;
  studentName: string;
  fromStatus: AttendanceStatus;
  toStatus: AttendanceStatus;
  toReason: AttendanceReason | null;
  note: string;
  status: CorrectionState;
  source: CorrectionSource;
  leaveRequestId: string | null;
  disputeId: string | null;
  requestedBy: PersonRefDTO;
  requestedAt: string;
  decidedBy: PersonRefDTO | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** The teacher who submitted fixed it the same day, and the rules allow that. */
  selfApproved: boolean;
  canDecide: boolean;
  canWithdraw: boolean;
  /** Every version of the mark, oldest first (detail only). */
  history: MarkHistoryRowDTO[];
}

// ───────────────────────────────────────────────────────────── leave

export const LEAVE_REQUEST_STATES = ['PENDING', 'APPROVED', 'PARTLY_APPROVED', 'REJECTED', 'WITHDRAWN'] as const;
export type LeaveRequestState = (typeof LEAVE_REQUEST_STATES)[number];
export const LEAVE_PARTS = ['FULL', 'FIRST_HALF', 'SECOND_HALF'] as const;
export type LeavePart = (typeof LEAVE_PARTS)[number];
export const LEAVE_PART_LABELS: Record<LeavePart, string> = { FULL: 'Full day', FIRST_HALF: 'First half', SECOND_HALF: 'Second half' };

export interface LeaveDayDTO {
  date: string;
  /** null while the request waits. */
  approved: boolean | null;
  /** The official mark already submitted for the day, if any. */
  mark: AttendanceStatus | null;
  /** Approved leave on a day already marked Absent: one click changes it (never done silently). */
  suggestion: { toStatus: AttendanceStatus; registerIds: string[] } | null;
}

export interface LeaveRequestDTO {
  leaveRequestId: string;
  studentId: string;
  studentName: string;
  classLabel: string | null;
  locationId: string;
  academicSessionId: string;
  fromDate: string;
  toDate: string;
  dayPart: LeavePart;
  category: AttendanceReason;
  /** Hidden as null from staff who may not see sensitive reasons. */
  note: string | null;
  status: LeaveRequestState;
  days: LeaveDayDTO[];
  requestedDates: string[];
  approvedDates: string[];
  requestedBy: string;
  requestedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewMessage: string | null;
  canWithdraw: boolean;
}

/** What a leave request would cover, before it is sent. */
export interface LeaveDaysDTO {
  fromDate: string;
  toDate: string;
  schoolDays: string[];
  skipped: { date: string; reason: string }[];
}

// ───────────────────────────────────────────────────────────── numbers

export const SHORTAGE_STATES = ['MEETS', 'APPROACHING', 'AT_RISK', 'NOT_ENOUGH_DATA'] as const;
export type ShortageState = (typeof SHORTAGE_STATES)[number];
export const SHORTAGE_LABELS: Record<ShortageState, string> = { MEETS: 'Meets the line', APPROACHING: 'Getting close', AT_RISK: 'Below the line', NOT_ENOUGH_DATA: 'Not enough days yet' };

export interface ShortageDTO {
  state: ShortageState;
  /** The % the class must stay at or above. */
  line: number;
  margin: number;
  minDays: number;
  /** A warning only. Exam decisions are made by people. */
  message: string;
}

export interface AttendanceStatsDTO {
  from: string;
  to: string;
  /** DAYS for daily and hybrid; LESSONS when every lesson is marked. */
  unit: 'DAYS' | 'LESSONS';
  attended: number;
  eligible: number;
  /** null = N/A (nothing counts yet). Never 0 or 100 by default. */
  percent: number | null;
  /** "Present on 18 of 20 school days" */
  text: string;
  /** School days the student should have attendance for, and how many of them are in. */
  daysExpected: number;
  daysRecorded: number;
  complete: boolean;
  warning: string | null;
  policyVersions: number[];
  shortage: ShortageDTO;
}

export interface SubjectStatsDTO {
  subjectOfferingId: string;
  subjectName: string;
  attended: number;
  eligible: number;
  percent: number | null;
}

/** One day for a calendar or a timeline. */
export const CALENDAR_STATES = [...DAY_STATUSES, 'NOT_SUBMITTED', 'NO_SCHOOL', 'NOT_ENROLLED', 'FUTURE'] as const;
export type CalendarState = (typeof CALENDAR_STATES)[number];

export interface CalendarDayDTO {
  date: string;
  state: CalendarState;
  /** The category only (never a free-text note). */
  reason: AttendanceReason | null;
  onLeave: boolean;
}

export interface TimelineMarkDTO {
  registerId: string;
  kind: RegisterKind;
  subjectName: string | null;
  periodName: string | null;
  status: AttendanceStatus;
  reason: AttendanceReason | null;
  note: string | null;
  revision: number;
}

export interface TimelineDayDTO extends CalendarDayDTO {
  attended: number | null;
  eligible: number | null;
  marks: TimelineMarkDTO[];
}

export interface StudentAttendanceSummaryDTO {
  studentId: string;
  studentName: string;
  classLabel: string | null;
  locationId: string | null;
  academicSessionId: string | null;
  mode: AttendanceMode | null;
  stats: AttendanceStatsDTO;
  /** Per subject, from the lessons (Period and Hybrid). */
  subjects: SubjectStatsDTO[];
  /** The last ten school days, newest first. */
  recent: CalendarDayDTO[];
}

export interface StudentTimelineDTO {
  studentId: string;
  from: string;
  to: string;
  days: TimelineDayDTO[];
}

// ───────────────────────────────────────────────────────────── parents

export interface ParentDayDTO {
  date: string;
  /** RECORDED, or NOT_SUBMITTED = "Waiting for school to submit" (never an absence). */
  state: DayStatusDTO['state'];
  status: DayStatus | null;
  /** When the school last submitted or corrected it. */
  updatedAt: string | null;
}

export interface ParentAttendanceChildDTO {
  studentId: string;
  studentName: string;
  classLabel: string | null;
  today: ParentDayDTO;
}

export const DISPUTE_STATES = ['OPEN', 'ACCEPTED', 'DECLINED'] as const;
export type DisputeState = (typeof DISPUTE_STATES)[number];

export interface DisputeDTO {
  disputeId: string;
  studentId: string;
  studentName: string;
  classLabel: string | null;
  date: string;
  message: string;
  status: DisputeState;
  /** The mark the school has for the day. */
  mark: DayStatus | null;
  response: string | null;
  correctionId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface ParentAttendanceSummaryDTO {
  studentId: string;
  studentName: string;
  classLabel: string | null;
  today: ParentDayDTO;
  month: string;
  calendar: CalendarDayDTO[];
  stats: AttendanceStatsDTO;
  pendingLeave: number;
}

// ───────────────────────────────────────────────────────────── reports

export const ATTENDANCE_REPORT_TYPES = ['today', 'student-statement', 'class-register', 'missing-submissions', 'shortage', 'leave', 'corrections'] as const;
export type AttendanceReportType = (typeof ATTENDANCE_REPORT_TYPES)[number];
export const ATTENDANCE_REPORT_LABELS: Record<AttendanceReportType, { title: string; help: string }> = {
  today: { title: 'Today', help: 'Every class that should take attendance on a day, and where it stands.' },
  'student-statement': { title: 'Student statement', help: 'One student, day by day, with the totals.' },
  'class-register': { title: 'Class register', help: 'One section for up to a month: a column for each day.' },
  'missing-submissions': { title: 'Submissions by teacher', help: 'How many registers each teacher sent on time, late or not at all.' },
  shortage: { title: 'Shortage list', help: 'Students below or close to the attendance line, with the numbers behind it.' },
  leave: { title: 'Leave', help: 'Leave requests in the dates chosen.' },
  corrections: { title: 'Corrections log', help: 'Every change to a submitted mark: who asked, who decided, and the old and new mark.' },
};

export interface AttendanceReportColumnDTO {
  key: string;
  label: string;
}

export interface AttendanceReportDTO {
  type: AttendanceReportType;
  title: string;
  generatedAt: string;
  timeZone: string;
  from: string;
  to: string;
  /** "Version 1 (from 2026-04-01)" for each set of rules used. */
  rules: string[];
  columns: AttendanceReportColumnDTO[];
  rows: Record<string, string | number | null>[];
  /** Set when some registers are not in: the numbers count only what is in. */
  incomplete: { expected: number; recorded: number; message: string } | null;
  notes: string[];
}
export type AttendanceEventType = (typeof ATTENDANCE_EVENT_TYPES)[number];
