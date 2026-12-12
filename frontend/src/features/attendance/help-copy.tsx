import type { AttendanceMode, AttendanceStatus, RosterBadge, TodayState } from '@shared';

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
  schoolDaysHelp: 'Days the school is open. Attendance is only taken on these days, minus the No-School Days below.',
  noSchoolDaysHelp: 'Holidays and closures. Nobody is marked on these days, and they never count as absent.',
  weightsHelp: 'How much each mark counts when we work out a student’s attendance %. Present is always a full day and Absent is always nothing.',
  deadlineHelp: 'After this time the class shows as Overdue for the teacher. A missing register is never counted as absent.',
  alertsHelp: 'Messages are only queued for now. Sending them comes with the Communication module.',
  shortageHelp: 'Students below this line are flagged so you can talk to the family. It is a warning only, never an exam decision.',
  sampleDayHelp: 'What these rules mean for a few students on one day.',
  missingIsNotAbsent: 'A class nobody submitted shows as “Not submitted”. Nobody in it is marked absent, and no message goes to parents.',
};
