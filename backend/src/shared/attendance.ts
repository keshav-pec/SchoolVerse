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
] as const;
export type AttendanceEventType = (typeof ATTENDANCE_EVENT_TYPES)[number];
