import type { ExamClashDTO, ExamStatus, ExamStudentRowDTO } from '@shared';

/**
 * Module 10 wording in one place, so the same idea reads the same on the Overview, Exam Rules and the exam planner. Short sentences,
 * everyday words, an example where it helps. Stored values (DRAFT, MARKS …) never change; only these labels do.
 */

export const COPY = {
  overviewIntro: 'Plan your exams here: the rules, the date sheet, rooms and hall tickets. The list below shows what is still missing.',
  rulesIntro: 'How your school marks and grades this year: the parts of each subject, the grades, pass marks and how exams add up. Set them once; a second person approves them.',
  layoutIntro: 'What a report card shows and in what order. Tick blocks on or off and look at the sample. A second person approves it.',
  plannerIntro: 'Go through the steps from left to right. You can come back to any step.',
  accessIntro: 'Give exam work to staff and teachers. The School Admin can already do everything.',
  boardCheck: 'These rules are an example. Check them with your board, then fill in Checked by.',
  starterHelp: 'Start from an example and change what your school does differently. You can add more classes later.',
  copyHelp: 'Brings last year’s rules for the same classes. Exams, students and marks are never copied.',
  zeroVsBlank: '0 is a mark: the student scored zero. A blank cell means “Not entered” and keeps the result incomplete until someone fills it.',
  tryItHelp: 'Sample students run through these rules, so you can see what each case gives before any real marks exist.',
  approverHelp: 'A second person must approve the rules. The person who made the changes cannot approve them.',
  weightingRaw: 'Add the marks (64/80 + 18/20 = 82/100).',
  weightingWeighted: 'Each part is worth a share of 100 (shares must add up to exactly 100).',
  combineHelp: 'How each exam counts in the year’s result. Example: Term 1 = 40 and Term 2 = 60. The weights must add up to exactly 100.',
  absentHelp: 'What “AB” (absent) does to a result.',
  exemptHelp: 'Exempt (“EX”) always leaves the part out: the total shrinks, and the report card says so.',
  roundingHelp: 'Marks are added up exactly. Choose when the number is rounded.',
  graceHelp: 'Extra marks a second person can approve, up to a limit for each subject.',
  supplementaryHelp: 'Which attempt counts when a student takes a supplementary exam. The first attempt is always kept.',
  coScholasticHelp: 'Areas such as Art, Sports or Work habits, marked with a level, not a number.',
  studentsHelp: 'Who sits each paper. A student who does not study a subject shows as NA, never 0. Confirm each section’s list once it looks right.',
  attendanceFlag: 'Low attendance is shown for review only. It never keeps a student out of an exam.',
  extraTimeHelp: 'Extra minutes for a student who needs them. The note is private: only people allowed to see private notes can read it.',
  dateSheetHelp: 'Give each paper a date, a start time and a room. Clashes are shown in words beside the paper. Publish when there are no red clashes.',
  roomsHelp: 'Papers that start at the same time share their rooms. Fill seats by roll number, then put an invigilator in each room.',
  hallTicketsHelp: 'Hall tickets come from the published date sheet. Parents see them only after you press Release Hall Tickets.',
  noRulesYet: 'Exams use the Exam Rules in use. Set them up first.',
} as const;

export const EXAM_STATUS_TONES: Record<ExamStatus, 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'sun'> = {
  DRAFT: 'sun',
  PLANNED: 'brand',
  OPEN: 'brand',
  RESULTS: 'brand',
  RELEASED: 'success',
  CLOSED: 'neutral',
  CANCELLED: 'danger',
};

export const CHANGE_LABELS: Record<NonNullable<ExamStudentRowDTO['change']>, string> = {
  JOINED: 'Joined after the list was confirmed',
  LEFT: 'Left after the list was confirmed',
  SUBJECTS_CHANGED: 'Subjects changed',
};

/** The planner's steps, in order (`?step=`). */
export const PLANNER_STEPS = [
  { key: 'details', label: 'Details' },
  { key: 'students', label: 'Students' },
  { key: 'date-sheet', label: 'Date Sheet' },
  { key: 'rooms', label: 'Rooms & Duties' },
  { key: 'hall-tickets', label: 'Hall Tickets' },
] as const;
export type PlannerStep = (typeof PLANNER_STEPS)[number]['key'];

/** Short names for the clash kinds, used as a label before the sentence. */
export const CLASH_TITLES: Record<ExamClashDTO['code'], string> = {
  NO_DATE: 'No date',
  NO_ROOM: 'No room',
  OUTSIDE_EXAM_DATES: 'Outside the exam dates',
  PAPER_NOT_IN_RULES: 'No longer in the exam',
  STUDENT_TWO_PAPERS: 'Student clash',
  ROOM_DOUBLE_BOOKED: 'Room used twice',
  ROOM_OVER_CAPACITY: 'Room too small',
  ROOM_NOT_AVAILABLE: 'Room not available',
  INVIGILATOR_TWO_PLACES: 'Invigilator clash',
  MORE_THAN_TWO_A_DAY: 'Busy day',
  NOT_A_SCHOOL_DAY: 'Not a school day',
  ROOM_NO_SEAT_COUNT: 'Seats unknown',
};
