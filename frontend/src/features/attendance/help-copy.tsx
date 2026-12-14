import type { AttendanceAttentionAction, AttendanceMode, AttendanceStatus, CalendarState, CorrectionState, LeaveRequestState, RosterBadge, ShortageState, TodayState } from '@shared';

/**
 * Module 9 wording in one place, so the same idea reads the same on Setup, Today and the register. Short sentences, everyday words,
 * an example where it helps. Stored values (DAILY, ABSENT …) never change; only these labels do.
 */

export const MODE_CARDS: Record<AttendanceMode, { title: string; text: string; example: string }> = {
  DAILY: { title: 'Once a day', text: 'The class teacher takes one roll call in the morning.', example: 'Example: 8-A at 9:00.' },
  PERIOD: { title: 'Every lesson', text: 'Each subject teacher marks their own lesson. Needs a published timetable.', example: 'Example: Maths in 8-A, Period 2.' },
  HYBRID: { title: 'Once a day + lessons', text: 'The morning roll call is the official one. Lessons add subject detail only.', example: 'Example: 8-A at 9:00, then each lesson.' },
};

/** What each status can count as. Present is always 1 and Absent always 0. */
export const WEIGHT_CHOICES: { value: string; label: string; hint: string }[] = [
  { value: '1', label: 'A full day', hint: '1' },
  { value: '0.5', label: 'Half a day', hint: '0.5' },
  { value: '0', label: 'Nothing (like absent)', hint: '0' },
  { value: 'null', label: 'Not counted', hint: 'Day left out' },
];

export const STATUS_HELP: Record<AttendanceStatus, string> = {
  PRESENT: 'In class. Always counts as a full day.',
  ABSENT: 'Not in school. Always counts as nothing.',
  LATE: 'Came after the roll call.',
  HALF_DAY: 'Was in school for part of the day.',
  EXCUSED: 'Away with permission, for example a school trip or approved leave.',
};

export const BADGE_LABELS: Record<RosterBadge, { label: string; help: string }> = {
  NEW_TODAY: { label: 'New today', help: 'Joined this class today.' },
  ON_LEAVE: { label: 'On approved leave', help: 'A parent’s leave request was approved for this day. Mark them Excused if they are away.' },
};

export const TODAY_STATE_LABELS: Record<TodayState, string> = {
  UP_NEXT: 'Up next',
  READY: 'Ready',
  DRAFT: 'Started',
  SUBMITTED: 'Submitted',
  OVERDUE: 'Overdue',
  NOT_MARKABLE: 'Nothing to mark',
};

export const COPY = {
  setupIntro: 'Choose how your teachers take attendance at this campus. Teachers can start once you press Publish Rules.',
  todayIntro: 'Your classes for today. Everyone starts as Present: mark only the students who are not, then press Submit.',
  registerNote: (n: number) => `All ${n} are shown as Present. Mark the exceptions, then Submit.`,
  draftNotOfficial: 'Nothing is official until you press Submit Attendance.',
  schoolDaysHelp: 'Days the school is open. Attendance is only taken on these days, minus your holidays.',
  holidaysIntro: 'Add the days the school is closed, such as Diwali break. Nobody is marked on these days, and they never count as absent.',
  weightsHelp: 'How much each mark counts when we work out a student’s attendance %. Present is always a full day and Absent is always nothing.',
  deadlineHelp: 'After this time the class shows as Overdue for the teacher. A missing register is never counted as absent.',
  alertsHelp: 'Messages are only queued for now. Sending them comes with the Communication module.',
  shortageHelp: 'Students below this line are flagged so you can talk to the family. It is a warning only, never an exam decision.',
  sampleDayHelp: 'What these rules mean for a few students on one day.',
  missingIsNotAbsent: 'A class nobody submitted shows as “Not submitted”. Nobody in it is marked absent, and no message goes to parents.',
};

// ═════════════════════════════════════════════════════════════ Part 4: operations, corrections, leave, parents, reports


/** Each day state in a word, a one-letter code for small calendars, and a colour (never the colour alone). */
export const DAY_STATE: Record<CalendarState, { label: string; code: string; tone: 'success' | 'danger' | 'warning' | 'lavender' | 'brand' | 'neutral' | 'sun' }> = {
  PRESENT: { label: 'Present', code: 'P', tone: 'success' },
  ABSENT: { label: 'Absent', code: 'A', tone: 'danger' },
  LATE: { label: 'Late', code: 'L', tone: 'warning' },
  HALF_DAY: { label: 'Half-day', code: 'H', tone: 'lavender' },
  EXCUSED: { label: 'Excused', code: 'E', tone: 'brand' },
  PARTIAL: { label: 'Part of the day', code: 'Pt', tone: 'lavender' },
  NOT_SUBMITTED: { label: 'Waiting for school', code: '?', tone: 'sun' },
  NO_SCHOOL: { label: 'No school', code: '–', tone: 'neutral' },
  NOT_ENROLLED: { label: 'Not in the class yet', code: '', tone: 'neutral' },
  FUTURE: { label: 'Coming up', code: '', tone: 'neutral' },
};

export const SHORTAGE_TONE: Record<ShortageState, 'success' | 'warning' | 'danger' | 'neutral'> = { MEETS: 'success', APPROACHING: 'warning', AT_RISK: 'danger', NOT_ENOUGH_DATA: 'neutral' };

export const CORRECTION_STATE: Record<CorrectionState, { label: string; tone: 'sun' | 'success' | 'danger' | 'neutral' }> = {
  PENDING: { label: 'Waiting for approval', tone: 'sun' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Not approved', tone: 'danger' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'neutral' },
};

export const LEAVE_STATE: Record<LeaveRequestState, { label: string; tone: 'sun' | 'success' | 'danger' | 'neutral' | 'brand' }> = {
  PENDING: { label: 'Waiting for the school', tone: 'sun' },
  APPROVED: { label: 'Approved', tone: 'success' },
  PARTLY_APPROVED: { label: 'Some days approved', tone: 'brand' },
  REJECTED: { label: 'Not approved', tone: 'danger' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'neutral' },
};

/** Button words for each next step the server offers on a Needs Attention row. */
export const ACTION_LABELS: Record<AttendanceAttentionAction, string> = {
  SEND_REMINDER: 'Send Reminder',
  LET_SOMEONE_ELSE_MARK: 'Let Someone Else Mark',
  OPEN_REGISTER: 'Open Register',
  MARK_NOT_HELD: 'Mark As Not Held',
  REVIEW_CORRECTION: 'Review',
  REVIEW_DISPUTE: 'Review',
  REVIEW_LEAVE: 'Review Leave',
  APPLY_SUGGESTION: 'Change To Excused',
};

export const OPS_COPY = {
  intro: 'Only what needs you: classes not submitted yet, changes waiting for approval and unusual days. Click a row to see why and fix it. Leave from parents is under Leave Requests.',
  logIntro: 'Every class that should take attendance, and where it stands. It opens on today; pick another day to look back.',
  allClear: 'Nothing needs you right now. Every class due so far is in, and no changes are waiting for approval.',
  notHeldHelp: 'Use this when a lesson did not happen (a trip, an exam). Nobody is marked, and it never counts as absent.',
  delegateHelp: 'The teacher you choose can take this class’s attendance for this day only. The register will say who marked it for whom.',
};

export const CORRECTION_COPY = {
  requestHelp: 'A submitted mark never changes in place. Ask for a correction: someone else approves it, and the old mark stays in the history.',
  selfFix: 'You submitted this today, so your fix is applied straight away.',
  pending: 'Waiting for the School Admin to approve.',
};

export const LEAVE_COPY = {
  intro: 'Leave requests from parents. Approving never changes a mark: on future days the student shows as “On approved leave” for the teacher.',
  suggestionsHelp: 'The student was marked Absent on a day that now has approved leave. Change it to Excused with one click, or keep the mark.',
  partHelp: 'Untick the days you do not approve. Only the ticked days are approved.',
};

export const PARENT_COPY = {
  intro: 'See your child’s attendance, ask for leave, and tell the school if a day looks wrong.',
  waiting: 'Waiting for school to submit',
  waitingHelp: 'The teacher has not sent today’s attendance yet. This is not an absence.',
  na: 'No school days counted yet, so there is no percentage.',
  leaveHelp: 'Holidays and closed days are left out on their own. Leave is for up to 31 days.',
  disputeHelp: 'Tell the school if a day looks wrong. The school checks it; the mark only changes if they agree.',
};

export const REPORTS_COPY = {
  intro: 'Pick a report and the dates. Each one says which attendance rules it used and warns when some classes are not in yet.',
  noExport: 'You can see this report but not download it. Ask your School Admin for export access.',
};

export const STUDENT_PANEL_COPY = {
  help: 'Worked out from submitted attendance only. Days before the student joined and holidays are left out. The shortage line is a warning, never an exam decision.',
};
