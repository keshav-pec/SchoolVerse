import type { ExamCardStatus, ExamClashDTO, ExamDecisionStatus, ExamOutcome, ExamQueryDTO, ExamQueryStatus, ExamReviewFlagDTO, ExamSheetState, ExamStatus, ExamStudentRowDTO } from '@shared';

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

  // Part 4: marks entry, exam day and review
  myMarksIntro: 'Your marks sheets and exam duties. Type marks like in a spreadsheet: they save by themselves. Press Submit For Review when a sheet is done.',
  sheetIntro: 'Type the marks and move with Tab, Enter or the arrow keys. They save by themselves. A blank cell is “Not entered”, never a zero.',
  codesHelp: 'Instead of marks you can type AB (absent), EX (exempt: give a reason) or LT (will take the paper later).',
  remarksIntro: 'One remark for each student. Pick a phrase and change it, or write your own. The private note is never shown to parents or on the report card.',
  registerIntro: 'Everyone starts as Present. Tap Absent, Late or Left Early only for the few who were not. A register that is not submitted shows as “Pending”, never as absent.',
  registerPrivacy: 'Exam-day attendance is only for this exam. It never changes the school attendance.',
  incidentHelp: 'A short private note, e.g. “came 20 minutes late” or “felt ill and left”. It changes nothing by itself.',
  reviewIntro: 'Marks sheets waiting for you. Open one to check it, then approve it or send back only the marks that look wrong.',
  reviewSheetHelp: 'Tick the marks that look wrong and press Return Selected, or press Approve if the sheet is right. Things worth a look are written under each mark.',
  marksStepIntro: 'When the papers are written, open marks entry. Each teacher then finds their own sheets in My Marks.',
  openMarksWarning: 'After this, dates, rooms, seats and duties cannot change. Teachers can start typing marks.',
  pasteHelp: 'Copy the marks from your spreadsheet, one line per student in the same order as this sheet, and paste them below. Nothing is saved until you press Save Pasted Marks.',
  csvHelp: 'Download the template, fill in the marks and upload it. Students are matched by their id, not by their place in the list. Empty cells change nothing.',
  exemptReason: 'Exempt leaves this part out of the total. Say why, e.g. “Medical certificate”. Only school staff see the reason.',
  handOverHelp: 'Give this sheet to another teacher, e.g. when the subject teacher is on leave. The old teacher can no longer open it.',

  // Part 6: results, report cards, release, corrections, questions and reports
  resultsListIntro: 'Pick an exam to work out its results, approve them and send report cards to parents.',
  resultsIntro: 'Follow the steps from left to right. The blue button always does the next step. Parents see nothing until you release.',
  attentionHelp: 'What still stops these results, who can fix it, and a button that opens the right place.',
  tableHelp: 'Click a name to see the student. Click a result to see how it was worked out.',
  explainHelp: 'Each step from the approved marks to the grade, in order.',
  supplementaryResults: 'A supplementary exam has no results of its own. Once its marks are approved, work out the first exam again: the Exam Rules choose which attempt counts.',
  cardsHelp: 'A report card is a fixed copy of the approved result. If a mark changes later, a new version is made and the old one is kept.',
  releaseHelp: 'Parents of the chosen students can open the report card straight away. Students on hold are left out.',
  holdHelp: 'The parent sees “Results not yet released” and is never told why. The reason is only for school staff.',
  graceHelpTab: 'A few extra marks for one subject, if your Exam Rules allow it. A second person approves them. The typed marks never change.',
  graceNotAllowed: 'The Exam Rules of this exam do not allow grace marks.',
  correctionsIntro: 'Changes to marks that were already approved. A second person approves each one. The old report card stays with parents until you release the new one.',
  correctionHelp: 'Type the right mark and say why. You see what will change before you send it. Someone else approves it.',
  queriesIntro: 'Questions from parents about a released report card. Check the marks, then answer, or ask for a correction.',
  reportsIntro: 'Lists and numbers for your files and meetings. “Draft” means some marks or results are not approved yet.',
  noExport: 'Ask the School Admin if you need the file: your login can read reports but not download them.',
  supplementaryHelpDialog: 'A second chance for some students. It gets its own student list, date sheet and marks. Both results are kept.',
} as const;

/** Marks sheet states, as words and a badge colour. */
export const SHEET_STATE_TONES: Record<ExamSheetState, 'neutral' | 'brand' | 'success' | 'warning' | 'sun'> = {
  NOT_STARTED: 'neutral',
  IN_PROGRESS: 'brand',
  SUBMITTED: 'sun',
  RETURNED: 'warning',
  APPROVED: 'success',
};

/** What parents read. Never a code, a reason for a hold or another child's name. */
export const PARENT_EXAM_COPY = {
  intro: 'See exam dates, hall tickets and report cards here. Something looks wrong in a result? Press Ask About This Result.',
  notReleased: 'Results not yet released',
  notReleasedHelp: 'The report card will show here when the school releases it.',
  askHelp: 'The school checks the result and answers here. For example “Page 3 of the Maths paper was not added”.',
} as const;

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'sun';
export const OUTCOME_TONES: Record<ExamOutcome, Tone> = { PASS: 'success', NOT_MET: 'danger', INCOMPLETE: 'warning', NOT_APPLICABLE: 'neutral', NEEDS_REVIEW: 'warning', WITHHELD: 'neutral' };
export const DECISION_TONES: Record<ExamDecisionStatus, Tone> = { PENDING: 'sun', APPROVED: 'success', REJECTED: 'neutral' };
export const CARD_TONES: Record<ExamCardStatus, Tone> = { READY: 'sun', RELEASED: 'success', REPLACED: 'neutral' };
export const QUERY_TONES: Record<ExamQueryStatus, Tone> = { OPEN: 'sun', UNDER_REVIEW: 'brand', DECIDED: 'success', CLOSED: 'neutral' };
/** The answer in a few words, the same for the office and the parent. */
export const QUERY_DECISION_WORDS: Record<NonNullable<ExamQueryDTO['decision']>, string> = { NO_CHANGE: 'Result is right, no change', CORRECTED: 'Mark corrected', NOT_CORRECTED: 'Checked, no change' };

export const REVIEW_FLAG_TONES: Record<ExamReviewFlagDTO['severity'], 'neutral' | 'warning'> = { INFO: 'neutral', CHECK: 'warning' };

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
  { key: 'marks', label: 'Marks' },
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
