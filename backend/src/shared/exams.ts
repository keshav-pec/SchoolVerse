import type { Permission } from './permissions';

/**
 * Module 10 — Exams, Marks & Report Cards. Shared words, defaults and DTOs. Exams store ids only: students come from Module 4, classes and
 * subjects from Module 2, teachers from Module 3, rooms from Module 5 and attendance numbers from Module 9. Fees are never read.
 *
 *   Exam Rules          one versioned set per campus + session (`exam_rules`): parts, grade scales, pass marks, how exams add up
 *   Report Card Layout  what a report card shows (`exam_report_layouts`, versioned)
 *   Exam                one exam event (`exams`) with its papers (`exam_sittings`), date sheet versions, seats and duties
 *   Student List        who takes the exam in each section, frozen when confirmed (`exam_candidates`)
 *
 * Numbers in the rules (max marks, weights, pass marks, grade bands) are plain numbers with at most two decimals. The checks and the
 * calculator turn them into whole hundredths, so 99.99 never passes for 100.
 */

// ───────────────────────────────────────────────────────────── job bundles

/** Given to a Staff or Faculty login; never a new role. Read from the database on every request. */
export const EXAM_BUNDLES = ['EXAM_OFFICE', 'EXAM_APPROVER'] as const;
export type ExamBundle = (typeof EXAM_BUNDLES)[number];
export const EXAM_BUNDLE_LABELS: Record<ExamBundle, { label: string; help: string }> = {
  EXAM_OFFICE: { label: 'Exam Office', help: 'Can plan exams: student lists, the date sheet, rooms, seats, duties and hall tickets.' },
  EXAM_APPROVER: { label: 'Exam Approver', help: 'Can approve exam rules, report card layouts, marks and results that someone else prepared.' },
};
export const EXAM_BUNDLE_PERMISSIONS: Record<ExamBundle, readonly Permission[]> = {
  EXAM_OFFICE: ['exam:view', 'exam:plan', 'exam:report:view'],
  EXAM_APPROVER: ['exam:view', 'exam:marks:review', 'exam:result:approve', 'exam:report:view'],
};
export function examBundlePermissions(bundles: readonly ExamBundle[]): Permission[] {
  return [...new Set(bundles.flatMap((b) => EXAM_BUNDLE_PERMISSIONS[b]))];
}

export interface ExamAccessGrantDTO {
  userId: string;
  fullName: string;
  email: string;
  role: string;
  bundles: ExamBundle[];
  locationIds: string[] | null;
}

// ───────────────────────────────────────────────────────────── rules: words

/** What a part of a subject holds. */
export const EXAM_PART_KINDS = ['MARKS', 'GRADE', 'RUBRIC', 'COMMENT'] as const;
export type ExamPartKind = (typeof EXAM_PART_KINDS)[number];
export const EXAM_PART_KIND_LABELS: Record<ExamPartKind, { label: string; help: string }> = {
  MARKS: { label: 'Marks', help: 'A number out of the maximum, e.g. 64 out of 80.' },
  GRADE: { label: 'Grade only', help: 'A level from a list, e.g. A, B or C. No marks.' },
  RUBRIC: { label: 'Rubric', help: 'A level for each point you check, e.g. Reading: Good, Speaking: Very good.' },
  COMMENT: { label: 'Comment', help: 'A short written comment. No marks.' },
};

export const EXAM_RULES_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'RETIRED'] as const;
export type ExamRulesStatus = (typeof EXAM_RULES_STATUSES)[number];
export const EXAM_RULES_STATUS_LABELS: Record<ExamRulesStatus, string> = { DRAFT: 'Draft', PENDING_APPROVAL: 'Waiting for approval', APPROVED: 'Approved', ACTIVE: 'In use', RETIRED: 'Old version' };

export const EXAM_STARTERS = ['MARKS_INTERNAL_80_20', 'THEORY_PRACTICAL_70_30', 'GRADES_ONLY'] as const;
export type ExamStarter = (typeof EXAM_STARTERS)[number];
export const EXAM_STARTER_LABELS: Record<ExamStarter, { label: string; help: string }> = {
  MARKS_INTERNAL_80_20: { label: 'Marks + Internal (80/20)', help: 'A written paper out of 80 and internal marks out of 20. Example: check with your board.' },
  THEORY_PRACTICAL_70_30: { label: 'Theory + Practical (70/30)', help: 'A theory paper out of 70 and a practical out of 30, each with its own pass mark. Example: check with your board.' },
  GRADES_ONLY: { label: 'Grades and comments only', help: 'For the early years: a level and a comment for each subject. No marks, no percentage. Example: check with your board.' },
};
/** Shown on every starter and on rules nobody has checked yet. */
export const BOARD_CHECK_NOTE = 'Example: check with your board.';

export const EXAM_ABSENT_RULES = ['INCOMPLETE', 'ZERO'] as const;
export type ExamAbsentRule = (typeof EXAM_ABSENT_RULES)[number];
export const EXAM_ABSENT_RULE_LABELS: Record<ExamAbsentRule, string> = { INCOMPLETE: 'Result incomplete until the paper is taken', ZERO: 'Count as zero' };

export const EXAM_ROUNDING_RULES = ['DISPLAY_ONLY', 'BEFORE_GRADING'] as const;
export type ExamRoundingRule = (typeof EXAM_ROUNDING_RULES)[number];
export const EXAM_ROUNDING_RULE_LABELS: Record<ExamRoundingRule, string> = { DISPLAY_ONLY: 'Only when showing the number', BEFORE_GRADING: 'Before the grade is chosen' };

export const EXAM_SUPPLEMENTARY_RULES = ['BETTER', 'NEW', 'REPLACE_FAILED_PART'] as const;
export type ExamSupplementaryRule = (typeof EXAM_SUPPLEMENTARY_RULES)[number];
export const EXAM_SUPPLEMENTARY_RULE_LABELS: Record<ExamSupplementaryRule, string> = { BETTER: 'Use the better attempt', NEW: 'Use the new attempt', REPLACE_FAILED_PART: 'Replace only the part that was failed' };

/** RAW: add the marks (64/80 + 18/20 = 82/100). WEIGHTED: each part is worth a share of 100 (18/25 worth 20 + 68/80 worth 80 = 82.4). */
export const EXAM_WEIGHTINGS = ['RAW', 'WEIGHTED'] as const;
export type ExamWeighting = (typeof EXAM_WEIGHTINGS)[number];

// ───────────────────────────────────────────────────────────── rules: content

export interface ExamPartDTO {
  /** Stable within the rules (e.g. `W`, `INT`); marks and papers refer to it. */
  key: string;
  name: string;
  kind: ExamPartKind;
  /** MARKS only. */
  maxMarks: number | null;
  /** WEIGHTED subjects only: this part's share of 100. */
  weight: number | null;
  countsInTotal: boolean;
  /** Optional pass mark for this part alone (MARKS only), in marks. */
  passMarks: number | null;
  /** A written or practical paper on the date sheet. Internal marks and projects need only a due date. */
  needsSitting: boolean;
  /** GRADE and RUBRIC: the level list used. */
  levelScaleKey: string | null;
  /** RUBRIC: the points checked, e.g. Reading, Speaking. */
  criteria: string[];
  /** COMMENT: the longest comment allowed. */
  maxLength: number | null;
}

export interface ExamSubjectRulesDTO {
  /** The subject (Module 2 master id). The same rules work for every class in the group. */
  subjectId: string;
  weighting: ExamWeighting;
  /** The subject's pass mark in percent; null = no pass mark. */
  passPercent: number | null;
  /** Counted in the exam total and percentage. Grade-only subjects never are. */
  inTotal: boolean;
  parts: ExamPartDTO[];
}

export interface ExamGradeBandDTO {
  code: string;
  label: string;
  /** Percent, from and up to (inclusive). A percent between two bands (90.5 between 81–90 and 91–100) takes the lower band. */
  from: number;
  to: number;
}

export interface ExamGradeScaleDTO {
  key: string;
  name: string;
  bands: ExamGradeBandDTO[];
}

export interface ExamLevelDTO {
  code: string;
  label: string;
}

export interface ExamLevelScaleDTO {
  key: string;
  name: string;
  levels: ExamLevelDTO[];
}

/** How exams add up for the year: Term 1 = 40, Term 2 = 60. An exam says which one it counts in. */
export interface ExamCombineDTO {
  key: string;
  label: string;
  weight: number;
}

export interface ExamCoScholasticAreaDTO {
  key: string;
  name: string;
}

/** The rules for one class or a group of classes ("Apply to Classes 6–8"). */
export interface ExamClassRulesDTO {
  key: string;
  classOfferingIds: string[];
  /** Percent bands for subjects with marks; null for grades-only classes. */
  gradeScaleKey: string | null;
  subjects: ExamSubjectRulesDTO[];
  combine: ExamCombineDTO[];
  coScholastic: { levelScaleKey: string | null; areas: ExamCoScholasticAreaDTO[] };
}

export interface ExamRulesContent {
  classes: ExamClassRulesDTO[];
  gradeScales: ExamGradeScaleDTO[];
  levelScales: ExamLevelScaleDTO[];
  absentRule: ExamAbsentRule;
  roundingRule: ExamRoundingRule;
  /** Decimals shown in totals and percentages. */
  displayDecimals: number;
  /** Decimals a teacher may type in a mark (0 = whole marks only). */
  markDecimals: number;
  grace: { allowed: boolean; capPerSubject: number | null };
  supplementary: { rule: ExamSupplementaryRule; capPercent: number | null };
  /** Who checked these rules against the board's, and when. Until filled, the rules say "Example: check with your board". */
  checkedBy: string | null;
  checkedOn: string | null;
}

export const EXAM_RULE_PROBLEM_CODES = [
  'NO_CLASSES',
  'CLASS_TWICE',
  'UNKNOWN_CLASS',
  'NO_SUBJECTS',
  'SUBJECT_TWICE',
  'SUBJECT_NOT_OFFERED',
  'NO_PARTS',
  'PART_KEY_TWICE',
  'MISSING_MAX',
  'PASS_OVER_MAX',
  'PART_WEIGHTS',
  'NO_PERCENT_FOR_GRADES',
  'MISSING_SCALE',
  'COMBINE_WEIGHTS',
  'COMBINE_KEY_TWICE',
  'BAND_START',
  'BAND_END',
  'BAND_ORDER',
  'BAND_GAP',
  'BAND_OVERLAP',
  'GRADE_CODE_TWICE',
  'LEVEL_CODE_TWICE',
  'SCALE_KEY_TWICE',
  'GRACE_CAP',
] as const;
export type ExamRuleProblemCode = (typeof EXAM_RULE_PROBLEM_CODES)[number];

export interface ExamRuleProblemDTO {
  code: ExamRuleProblemCode;
  /** ERROR stops approval; WARNING is shown only. */
  severity: 'ERROR' | 'WARNING';
  /** Where it is, e.g. `classes.0.subjects.2.parts`. */
  path: string;
  message: string;
}

export interface ExamRulesDTO extends ExamRulesContent {
  rulesId: string;
  locationId: string;
  academicSessionId: string;
  status: ExamRulesStatus;
  /** 0 until approved. */
  versionNumber: number;
  revision: number;
  /** The starter it began from, if any. */
  starter: ExamStarter | null;
  /** True until "Checked by" is filled. */
  needsBoardCheck: boolean;
  problems: ExamRuleProblemDTO[];
  /** Names for the screen. */
  classNames: Record<string, string>;
  subjectNames: Record<string, string>;
  submittedBy: string | null;
  submittedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  activatedAt: string | null;
  sentBackNote: string | null;
  updatedAt: string;
}

export interface ExamRulesOverviewDTO {
  locationId: string;
  academicSessionId: string;
  active: ExamRulesDTO | null;
  /** The version being worked on (draft, waiting for approval or approved but not in use yet). */
  working: ExamRulesDTO | null;
  versions: { rulesId: string; versionNumber: number; status: ExamRulesStatus; approvedAt: string | null; activatedAt: string | null }[];
  /** Rules of the last session at this campus, to copy. */
  lastSession: { rulesId: string; sessionName: string } | null;
  /** Classes at this campus in this session, to pick for a starter. */
  classes: { classOfferingId: string; name: string; sequence: number }[];
}

export interface ExamSimulationStepDTO {
  label: string;
  detail: string;
}

export interface ExamSubjectResultDTO {
  /** RESULT = a percentage was worked out; GRADES = grades only; INCOMPLETE = something is missing; NOT_APPLICABLE = not taking it. */
  state: 'RESULT' | 'GRADES' | 'INCOMPLETE' | 'NOT_APPLICABLE';
  /** "82" or "82.4" (out of `outOf`), rounded for showing only. */
  total: string | null;
  outOf: string | null;
  percent: string | null;
  grade: string | null;
  outcome: 'PASS' | 'NOT_MET' | 'INCOMPLETE' | 'NOT_APPLICABLE';
  /** Plain words, e.g. "Theory 30 of 70 is below its pass mark of 35". */
  reasons: string[];
  steps: ExamSimulationStepDTO[];
}

export interface ExamSimulationDTO {
  classOfferingId: string;
  subjectId: string;
  subjectName: string;
  students: { label: string; cells: Record<string, string>; result: ExamSubjectResultDTO }[];
}

// ───────────────────────────────────────────────────────────── report card layouts

export const EXAM_LAYOUT_STARTERS = ['MARKS_REPORT', 'GRADES_ONLY', 'PROGRESS_CARD'] as const;
export type ExamLayoutStarter = (typeof EXAM_LAYOUT_STARTERS)[number];
export const EXAM_LAYOUT_STARTER_LABELS: Record<ExamLayoutStarter, { label: string; help: string }> = {
  MARKS_REPORT: { label: 'Marks report', help: 'Marks, grades and the outcome for each subject.' },
  GRADES_ONLY: { label: 'Grades only', help: 'Grades for each subject, no marks.' },
  PROGRESS_CARD: { label: 'Progress card (early years)', help: 'Levels and comments. No marks, no percentage.' },
};

export const EXAM_LAYOUT_STATUSES = ['DRAFT', 'APPROVED', 'RETIRED'] as const;
export type ExamLayoutStatus = (typeof EXAM_LAYOUT_STATUSES)[number];

export const EXAM_LAYOUT_BLOCKS = ['schoolHeader', 'studentDetails', 'marksTable', 'partColumns', 'gradeKey', 'attendance', 'coScholastic', 'remarks', 'outcome', 'signatures', 'footer'] as const;
export type ExamLayoutBlock = (typeof EXAM_LAYOUT_BLOCKS)[number];
export const EXAM_LAYOUT_BLOCK_LABELS: Record<ExamLayoutBlock, string> = {
  schoolHeader: 'School header',
  studentDetails: 'Student details',
  marksTable: 'Marks table',
  partColumns: 'Show each part (Written, Internal …)',
  gradeKey: 'Grade key',
  attendance: 'Attendance',
  coScholastic: 'Co-scholastic areas',
  remarks: "Class teacher's remarks",
  outcome: 'Outcome (Pass, Not met …)',
  signatures: 'Signatures',
  footer: 'Footer',
};

export interface ExamLayoutContent {
  name: string;
  blocks: Record<ExamLayoutBlock, boolean>;
  title: string;
  /** Text signatures (a picture comes with the report card screens). */
  signatures: { label: string; name: string }[];
  footerText: string;
}

export interface ExamLayoutDTO extends ExamLayoutContent {
  layoutId: string;
  /** Every version of one layout shares this. */
  familyId: string;
  locationId: string;
  academicSessionId: string;
  starter: ExamLayoutStarter;
  status: ExamLayoutStatus;
  versionNumber: number;
  revision: number;
  approvedBy: string | null;
  approvedAt: string | null;
  updatedAt: string;
}

export interface ExamLayoutPreviewDTO {
  layout: ExamLayoutDTO;
  /** A made-up student, so the layout can be looked at before any marks exist. */
  sample: {
    studentName: string;
    classLabel: string;
    rollNumber: string;
    subjects: { name: string; parts: { name: string; marks: string; outOf: string }[]; total: string; grade: string }[];
    attendance: string;
    remarks: string;
    outcome: string;
  };
}

// ───────────────────────────────────────────────────────────── exams

export const EXAM_TYPES = ['UNIT_TEST', 'HALF_YEARLY', 'FINAL', 'PRACTICAL', 'PROJECT', 'CLASSWORK'] as const;
export type ExamType = (typeof EXAM_TYPES)[number];
export const EXAM_TYPE_LABELS: Record<ExamType, string> = { UNIT_TEST: 'Unit Test', HALF_YEARLY: 'Half-Yearly', FINAL: 'Final', PRACTICAL: 'Practical', PROJECT: 'Project', CLASSWORK: 'Classwork' };
/** These exams happen in the classroom: papers need a date but no exam room. */
export const EXAM_TYPES_WITHOUT_ROOMS: ExamType[] = ['CLASSWORK'];

export const EXAM_STATUSES = ['DRAFT', 'PLANNED', 'OPEN', 'RESULTS', 'RELEASED', 'CLOSED', 'CANCELLED'] as const;
export type ExamStatus = (typeof EXAM_STATUSES)[number];
export const EXAM_STATUS_LABELS: Record<ExamStatus, string> = { DRAFT: 'Draft', PLANNED: 'Planned', OPEN: 'Open for marks', RESULTS: 'Results', RELEASED: 'Released', CLOSED: 'Closed', CANCELLED: 'Cancelled' };
/** Dates, papers and lists can still change. */
export const EXAM_PLANNING_STATUSES: ExamStatus[] = ['DRAFT', 'PLANNED'];

export interface ExamSectionListStateDTO {
  sectionOfferingId: string;
  label: string;
  state: 'NOT_CONFIRMED' | 'CONFIRMED';
  confirmedAt: string | null;
}

export interface ExamDTO {
  examId: string;
  locationId: string;
  academicSessionId: string;
  name: string;
  type: ExamType;
  termId: string | null;
  /** Which part of the year's result it counts in (from the rules' "How exams add up"); null = not counted. */
  combineKey: string | null;
  classOfferingIds: string[];
  /** null = every subject in the rules. */
  subjectIds: string[] | null;
  startDate: string;
  endDate: string;
  marksDueDate: string;
  rulesId: string;
  rulesVersion: number;
  layoutId: string | null;
  instructions: string;
  status: ExamStatus;
  cancelReason: string | null;
  revision: number;
  classNames: Record<string, string>;
  sectionLists: ExamSectionListStateDTO[];
  dateSheet: { publishedVersion: number | null; publishedAt: string | null; changedSincePublish: boolean };
  hallTicketsReleasedAt: string | null;
  paperCount: number;
  /** Marks sheets once marks entry is open (Part 3); null before. */
  marks: { openedAt: string; sheets: number; notStarted: number; inProgress: number; submitted: number; returned: number; approved: number } | null;
  updatedAt: string;
}

// ───────────────────────────────────────────────────────────── student lists

export interface ExamStudentSubjectDTO {
  subjectId: string;
  taking: boolean;
  /** Why not: "Not studying this subject". */
  reason: string | null;
}

export interface ExamStudentRowDTO {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  admissionNumber: string | null;
  /** Compared with the confirmed list. */
  change: 'JOINED' | 'LEFT' | 'SUBJECTS_CHANGED' | null;
  joinedDuring: boolean;
  leftDuring: boolean;
  subjects: ExamStudentSubjectDTO[];
  notTaking: boolean;
  notTakingReason: string | null;
  extraTimeMinutes: number;
  /** Private: null without `exam:sensitive:view`. */
  extraTimeNote: string | null;
  /** From Module 9, for review only. It never keeps a student out of an exam. */
  attendance: { percent: number | null; text: string; review: boolean; message: string | null } | null;
}

export interface ExamStudentListDTO {
  examId: string;
  sectionOfferingId: string;
  label: string;
  state: 'NOT_CONFIRMED' | 'CONFIRMED' | 'LIST_CHANGED';
  /** Send back with Confirm or Accept Change, so a list that changed meanwhile is refused. */
  rosterHash: string;
  confirmedAt: string | null;
  subjects: { subjectId: string; name: string }[];
  rows: ExamStudentRowDTO[];
  counts: { students: number; notTaking: number; changed: number; attentionReview: number };
}

// ───────────────────────────────────────────────────────────── date sheet

export interface ExamClashDTO {
  code:
    | 'NO_DATE'
    | 'NO_ROOM'
    | 'OUTSIDE_EXAM_DATES'
    | 'PAPER_NOT_IN_RULES'
    | 'STUDENT_TWO_PAPERS'
    | 'ROOM_DOUBLE_BOOKED'
    | 'ROOM_OVER_CAPACITY'
    | 'ROOM_NOT_AVAILABLE'
    | 'INVIGILATOR_TWO_PLACES'
    | 'MORE_THAN_TWO_A_DAY'
    | 'NOT_A_SCHOOL_DAY'
    | 'ROOM_NO_SEAT_COUNT';
  severity: 'HARD' | 'WARNING';
  /** Plain words: "Riya Kaur (8-A) also has Hindi at 10:00 on 12 Dec". */
  message: string;
  sittingIds: string[];
  studentIds?: string[];
}

export interface ExamSittingDTO {
  sittingId: string;
  classOfferingId: string;
  className: string;
  subjectId: string;
  subjectName: string;
  subjectOfferingId: string;
  partKey: string;
  partName: string;
  maxMarks: number | null;
  date: string | null;
  startTime: string | null;
  durationMinutes: number;
  roomIds: string[];
  roomNames: string[];
  students: number;
  version: number;
  clashes: ExamClashDTO[];
}

export interface ExamDateSheetDTO {
  examId: string;
  sittings: ExamSittingDTO[];
  /** Parts with no paper (Internal, Project): marks are due on the exam's marks due date. */
  noSittingParts: { classOfferingId: string; subjectId: string; partKey: string; partName: string; dueDate: string }[];
  hard: ExamClashDTO[];
  warnings: ExamClashDTO[];
  canPublish: boolean;
  publishedVersion: number | null;
  publishedAt: string | null;
  changedSincePublish: boolean;
}

export interface ExamDateSheetVersionDTO {
  versionNumber: number;
  publishedAt: string;
  publishedBy: string;
  note: string | null;
  papers: { sittingId: string; classOfferingId: string; className: string; subjectName: string; partName: string; date: string; startTime: string; durationMinutes: number; roomNames: string[] }[];
}

// ───────────────────────────────────────────────────────────── rooms, seats and duties

export interface ExamSeatDTO {
  seatId: string;
  seatNumber: number;
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  sectionLabel: string;
  sittingId: string;
  pinned: boolean;
}

export interface ExamRoomDTO {
  physicalSpaceId: string;
  name: string;
  capacity: number | null;
  seats: ExamSeatDTO[];
  duties: { dutyId: string; employeeId: string; fullName: string }[];
}

export interface ExamSlotDTO {
  date: string;
  startTime: string;
  endTime: string;
  sittingIds: string[];
  papers: string[];
  students: number;
  seated: number;
  rooms: ExamRoomDTO[];
  /** Students left without a seat, in words. */
  problems: string[];
}

/** What the Rooms & Duties and Date Sheet screens can pick from: open rooms at the exam's campus and the staff who work there. */
export interface ExamPlanningOptionsDTO {
  rooms: { physicalSpaceId: string; name: string; capacity: number | null }[];
  staff: { employeeId: string; fullName: string; employeeCode: string }[];
}

export interface ExamFillResultDTO {
  slot: ExamSlotDTO;
  seated: number;
  unseated: number;
  message: string;
}

// ───────────────────────────────────────────────────────────── hall tickets

export interface ExamHallTicketDTO {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  admissionNumber: string | null;
  classLabel: string;
  papers: { subjectName: string; partName: string; date: string; startTime: string; endTime: string; room: string | null; seatNumber: number | null }[];
  extraTimeMinutes: number;
}

export interface ExamHallTicketsDTO {
  examId: string;
  examName: string;
  schoolName: string;
  sectionOfferingId: string;
  sectionLabel: string;
  dateSheetVersion: number;
  instructions: string;
  signatureLabel: string;
  releasedAt: string | null;
  tickets: ExamHallTicketDTO[];
}

// ───────────────────────────────────────────────────────────── readiness

export interface ExamReadinessItemDTO {
  key: string;
  ok: boolean;
  severity: 'BLOCKER' | 'WARNING';
  message: string;
  fix: { label: string; to: string } | null;
}

export interface ExamReadinessDTO {
  ready: boolean;
  items: ExamReadinessItemDTO[];
}

// ───────────────────────────────────────────────────────────── events

/** Outbox events: ids only, never marks. Sending messages is Communication's job later. */
export const EXAM_EVENT_TYPES = [
  'exam.rules.activated',
  'exam.created',
  'exam.cancelled',
  'exam.datesheet.published',
  'exam.datesheet.revised',
  'exam.hall_tickets.released',
  'exam.marks.opened',
  'exam.marksheet.submitted',
  'exam.marksheet.returned',
  'exam.marksheet.approved',
  'exam.marksheet.reassigned',
  'exam.register.submitted',
] as const;
export type ExamEventType = (typeof EXAM_EVENT_TYPES)[number];

// ═════════════════════════════════════════════════════════════ Part 3 — exam day, marks entry and review

/**
 * Marks sheets: one per section × subject (columns are the subject's parts), plus the class teacher's Remarks and Co-scholastic sheets
 * when the exam's report card layout shows them. A cell is blank until someone types in it: blank is "not entered", never a zero.
 */
export const EXAM_SHEET_KINDS = ['SUBJECT', 'CO_SCHOLASTIC', 'REMARKS'] as const;
export type ExamSheetKind = (typeof EXAM_SHEET_KINDS)[number];
export const EXAM_SHEET_KIND_LABELS: Record<ExamSheetKind, string> = { SUBJECT: 'Marks', CO_SCHOLASTIC: 'Co-scholastic areas', REMARKS: 'Remarks' };

/** OPEN: being entered. RETURNED: sent back (the whole sheet or chosen cells). APPROVED: frozen; a change is a correction (Part 5). */
export const EXAM_SHEET_STATUSES = ['OPEN', 'SUBMITTED', 'RETURNED', 'APPROVED'] as const;
export type ExamSheetStatus = (typeof EXAM_SHEET_STATUSES)[number];
/** What people see: OPEN splits into "Not started" and "In progress". */
export const EXAM_SHEET_STATES = ['NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'RETURNED', 'APPROVED'] as const;
export type ExamSheetState = (typeof EXAM_SHEET_STATES)[number];
export const EXAM_SHEET_STATE_LABELS: Record<ExamSheetState, string> = { NOT_STARTED: 'Not started', IN_PROGRESS: 'In progress', SUBMITTED: 'Waiting for review', RETURNED: 'Sent back', APPROVED: 'Approved' };

/** What one cell can hold. NA is set by SchoolVerse (the student does not study the subject); nobody types it. */
export const EXAM_CELL_STATUSES = ['BLANK', 'MARKS', 'AB', 'EX', 'LT', 'NA', 'LEVEL', 'TEXT'] as const;
export type ExamCellStatus = (typeof EXAM_CELL_STATUSES)[number];
export const EXAM_CELL_STATUS_LABELS: Record<ExamCellStatus, string> = { BLANK: 'Not entered', MARKS: 'Marks', AB: 'Absent', EX: 'Exempt', LT: 'Will take later', NA: 'Not taking this subject', LEVEL: 'Level', TEXT: 'Comment' };
/** The codes a teacher may type in a cell instead of marks. */
export const EXAM_CELL_CODES = ['AB', 'EX', 'LT'] as const;

export const EXAM_PRESENCE_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'LEFT_EARLY'] as const;
export type ExamPresenceStatus = (typeof EXAM_PRESENCE_STATUSES)[number];
export const EXAM_PRESENCE_LABELS: Record<ExamPresenceStatus | 'PENDING', string> = { PRESENT: 'Present', ABSENT: 'Absent', LATE: 'Late', LEFT_EARLY: 'Left early', PENDING: 'Register not submitted' };

export const EXAM_INCIDENT_KINDS = ['LATE_ARRIVAL', 'ILLNESS', 'LEFT_EARLY', 'MALPRACTICE_SUSPECTED', 'OTHER'] as const;
export type ExamIncidentKind = (typeof EXAM_INCIDENT_KINDS)[number];
export const EXAM_INCIDENT_LABELS: Record<ExamIncidentKind, string> = { LATE_ARRIVAL: 'Came late', ILLNESS: 'Felt ill', LEFT_EARLY: 'Left early', MALPRACTICE_SUSPECTED: 'Copying suspected', OTHER: 'Something else' };

/** Starter phrases for the class teacher's remarks. The teacher can pick one and change it, or type their own. */
export const EXAM_REMARK_PHRASES = [
  'Works hard and takes part in class.',
  'Shows steady progress. Keep it up.',
  'Is polite and helpful to classmates.',
  'Can do better with regular practice at home.',
  'Needs to complete homework on time.',
  'Reads well and speaks with confidence.',
  'Should ask questions when unsure.',
  'Has done very well this term.',
] as const;

export interface ExamCellDTO {
  partKey: string;
  status: ExamCellStatus;
  /** As shown: "64.5", "0", "AB", "A1", "A/B/C" for a rubric, or the comment. "" when blank. */
  text: string;
  /** RUBRIC: point → level code. */
  rubric: Record<string, string> | null;
  /** Why Exempt (private to the school). */
  reason: string | null;
  /** 0 = never saved. Send it back with a change, so two people never overwrite each other silently. */
  version: number;
  /** The exam-day register says Absent while the cell is still blank: the teacher confirms AB. */
  suggestion: 'AB' | null;
  /** Sent back by the reviewer: the teacher may change it. */
  returned: boolean;
  /** Read-only for the caller right now. */
  locked: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface ExamSheetColumnDTO {
  key: string;
  name: string;
  kind: ExamPartKind;
  maxMarks: number | null;
  countsInTotal: boolean;
  /** GRADE, RUBRIC and co-scholastic levels to choose from. */
  levels: ExamLevelDTO[];
  /** RUBRIC: the points checked. A rubric cell is typed as their levels in order, "A/B/C". */
  criteria: string[];
  maxLength: number | null;
  /** Needed before Submit. Comments are optional; so is the private note. */
  required: boolean;
  /** AB, EX and LT may be typed (not in remarks). */
  allowsCodes: boolean;
  /** The class teacher's private note: never on the report card, never shown to parents. */
  private: boolean;
  /** The paper on the date sheet, for exam-day attendance. */
  sittingId: string | null;
  sittingDate: string | null;
}

export interface ExamSheetRowDTO {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  /** Per paper column: the exam-day register. PENDING = not submitted yet (never absent). */
  examDay: Record<string, ExamPresenceStatus | 'PENDING'>;
  cells: Record<string, ExamCellDTO>;
  complete: boolean;
}

export interface ExamSheetCountsDTO {
  students: number;
  /** Cells that need a value before Submit. */
  expected: number;
  entered: number;
  missing: number;
  /** Exempt without a reason, or marks for a student the register says was absent. */
  toCheck: number;
  returned: number;
}

export interface ExamMarkSheetDTO {
  sheetId: string;
  examId: string;
  examName: string;
  examStatus: ExamStatus;
  kind: ExamSheetKind;
  /** "8-A · Mathematics", "8-A · Remarks". */
  title: string;
  classOfferingId: string;
  className: string;
  sectionOfferingId: string;
  sectionLabel: string;
  subjectId: string | null;
  subjectName: string | null;
  dueDate: string;
  status: ExamSheetStatus;
  state: ExamSheetState;
  assignedEmployeeId: string | null;
  assignedName: string | null;
  /** The caller may type in it now; otherwise `whyLocked` says why in words. */
  canEdit: boolean;
  whyLocked: string | null;
  /** The caller may return or approve it now. */
  canReview: boolean;
  markDecimals: number;
  columns: ExamSheetColumnDTO[];
  rows: ExamSheetRowDTO[];
  /** Students of the section with no row: not taking this exam, or not studying this subject (NA, never 0). */
  leftOut: { studentId: string; fullName: string; rollNumber: string | null; why: string }[];
  counts: ExamSheetCountsDTO;
  /** Send back with Submit, paste and import: a sheet whose list changed meanwhile is refused. */
  rowsHash: string;
  /** Goes up with every save. Submit sends the last one seen, so nothing unsaved is submitted. */
  revision: number;
  returnReason: string | null;
  returnedAt: string | null;
  returnedBy: string | null;
  submissionNumber: number;
  submittedAt: string | null;
  submittedBy: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  /** The student list changed after the last submit. */
  listChangedSinceSubmit: boolean;
  canSubmit: boolean;
  /** Why Submit is off, in words. */
  submitBlockers: string[];
}

export interface ExamSheetSummaryDTO {
  sheetId: string;
  examId: string;
  examName: string;
  examType: ExamType;
  kind: ExamSheetKind;
  title: string;
  sectionOfferingId: string;
  sectionLabel: string;
  subjectName: string | null;
  /** "Written /80, Internal /20". */
  parts: string;
  dueDate: string;
  overdue: boolean;
  status: ExamSheetStatus;
  state: ExamSheetState;
  assignedEmployeeId: string | null;
  assignedName: string | null;
  counts: ExamSheetCountsDTO;
  nextAction: 'ENTER' | 'CONTINUE' | 'FIX_RETURNED' | 'WAITING' | 'DONE' | 'NO_TEACHER';
  submittedAt: string | null;
  returnReason: string | null;
}

export interface ExamCellSaveResultDTO {
  revision: number;
  savedAt: string;
  cells: { studentId: string; cell: ExamCellDTO }[];
  counts: ExamSheetCountsDTO;
}

/** One change to a cell, for the student side panel on a marks sheet. */
export interface ExamCellHistoryDTO {
  partKey: string;
  partName: string;
  status: ExamCellStatus;
  text: string;
  reason: string | null;
  source: 'TYPED' | 'PASTE' | 'IMPORT';
  changedAt: string;
  changedBy: string;
}

/** `EXAM_CELL_CONFLICT` details: what the caller tried and what is there now. */
export interface ExamCellConflictDTO {
  studentId: string;
  partKey: string;
  yours: string;
  theirs: ExamCellDTO;
}

export interface ExamPastePreviewDTO {
  rows: {
    /** 1 = the first pasted line. */
    line: number;
    studentId: string | null;
    fullName: string | null;
    rollNumber: string | null;
    cells: { partKey: string; input: string; ok: boolean; text: string; change: boolean; error: string | null }[];
    error: string | null;
  }[];
  /** Ready to send to `PATCH …/cells`: only good, changed cells. A row with an error sends nothing. */
  toSave: { studentId: string; partKey: string; version: number; value: string }[];
  counts: { lines: number; rowsOk: number; rowsWithErrors: number; cellsToSave: number; extraLines: number };
}

export interface ExamImportResultDTO {
  dryRun: boolean;
  rows: number;
  rowsOk: number;
  /** Cells saved (or that would be saved). Empty cells in the file leave the sheet as it is. */
  cellsSaved: number;
  errors: { line: number; fullName: string | null; message: string }[];
  revision: number;
}

export interface ExamSubmitReceiptDTO {
  sheetId: string;
  submissionNumber: number;
  submittedAt: string;
  submittedBy: string;
  students: number;
  /** "Submitted 14:02 · 38 students". */
  text: string;
  replayed: boolean;
  /** The teacher's next sheet to do, if any. */
  next: { sheetId: string; title: string } | null;
}

export interface ExamReviewFlagDTO {
  code: 'ZEROS' | 'ABSENT' | 'EXEMPT' | 'LATER' | 'LOW_AVERAGE' | 'HIGH_AVERAGE' | 'MARKS_FOR_ABSENT' | 'LIST_CHANGED';
  /** INFO is worth a look; CHECK needs a decision. Neither stops approval except LIST_CHANGED. */
  severity: 'INFO' | 'CHECK';
  message: string;
}

export interface ExamReviewItemDTO extends ExamSheetSummaryDTO {
  submittedBy: string | null;
  className: string;
  /** "64.5%" over the parts in the total; null for sheets without marks. */
  average: string | null;
  flags: ExamReviewFlagDTO[];
  /** The caller entered marks on it, so someone else approves it. */
  ownWork: boolean;
}

export interface ExamApproveSelectedDTO {
  dryRun: boolean;
  approved: { sheetId: string; title: string }[];
  skipped: { sheetId: string; title: string; reason: string }[];
  /** "12 approved, 2 skipped: still has blanks". */
  message: string;
}

// ───────────────────────────────────────────────────────────── exam-day register

export interface ExamIncidentDTO {
  incidentId: string;
  studentId: string | null;
  fullName: string | null;
  kind: ExamIncidentKind;
  note: string;
  createdAt: string;
  createdBy: string;
}

export interface ExamRegisterDTO {
  examId: string;
  sittingId: string;
  /** null = students with no room or seat for this paper. */
  roomId: string | null;
  roomName: string;
  state: 'PENDING' | 'SUBMITTED';
  version: number;
  bookletCount: number | null;
  rosterHash: string;
  rows: { studentId: string; fullName: string; rollNumber: string | null; sectionLabel: string; seatNumber: number | null; status: ExamPresenceStatus | null; extraTimeMinutes: number }[];
  counts: { students: number; present: number; absent: number; late: number; leftEarly: number };
  submittedAt: string | null;
  submittedBy: string | null;
  /** Private: null without `exam:sensitive:view`. */
  incidents: ExamIncidentDTO[] | null;
  incidentCount: number;
}

export interface ExamSittingRegistersDTO {
  examId: string;
  examName: string;
  sittingId: string;
  /** "Class VIII · Mathematics · Written". */
  paper: string;
  date: string;
  startTime: string;
  endTime: string;
  /** Not before the day of the paper. */
  canMark: boolean;
  whyNot: string | null;
  registers: ExamRegisterDTO[];
}

export interface ExamDutySummaryDTO {
  examId: string;
  examName: string;
  date: string;
  startTime: string;
  endTime: string;
  roomId: string;
  roomName: string;
  today: boolean;
  papers: { sittingId: string; label: string; state: 'PENDING' | 'SUBMITTED' }[];
}

export interface ExamInboxDTO {
  sheets: ExamSheetSummaryDTO[];
  duties: ExamDutySummaryDTO[];
  counts: { toDo: number; returned: number; waiting: number; done: number };
}
