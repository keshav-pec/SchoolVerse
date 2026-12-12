import { z } from 'zod';
import { ATTENDANCE_BUNDLES, ATTENDANCE_MODES, ATTENDANCE_REASONS, ATTENDANCE_REPORT_TYPES, ATTENDANCE_STATUSES, CORRECTION_STATES, DISPUTE_STATES, LEAVE_PARTS, LEAVE_REQUEST_STATES, REGISTER_KINDS } from '../attendance';
import { clockToMinutes, WEEKDAYS } from '../timetable';
import { uuidSchema } from './common';
import { optionalText, requiredDateSchema, requiredText } from './fields';

/** Module 9, Part 1 — request bodies and queries. Every body is `.strict()`. */

const clock = z
  .string({ message: 'Enter a time like 09:30.' })
  .trim()
  .refine((v) => clockToMinutes(v) !== null, { message: 'Enter a time like 09:30.' });
const int = (min: number, max: number, label: string) => z.number({ message: `${label} must be a whole number.` }).int({ message: `${label} must be a whole number.` }).min(min, { message: `${label} must be at least ${min}.` }).max(max, { message: `${label} must be at most ${max}.` });
const percent = (label: string) => z.number({ message: `${label} must be a number.` }).min(1, { message: `${label} must be at least 1.` }).max(100, { message: `${label} must be at most 100.` });
const weight = z.number({ message: 'Use a number from 0 to 1.' }).min(0, { message: 'Use a number from 0 to 1.' }).max(1, { message: 'Use a number from 0 to 1.' }).nullable();

export const attendanceScopeQuerySchema = z.object({ locationId: uuidSchema, academicSessionId: uuidSchema });

export const attendanceSettingsSchema = z
  .object({
    mode: z.enum(ATTENDANCE_MODES, { message: 'Choose how you take attendance.' }),
    schoolDays: z.array(z.enum(WEEKDAYS)).max(7).refine((a) => new Set(a).size === a.length, { message: 'Each day can only be listed once.' }),
    submitBy: clock,
    backDays: int(0, 14, 'Days back'),
    lockAfterDays: int(0, 60, 'Lock after'),
    weights: z
      .object({ PRESENT: weight, ABSENT: weight, LATE: weight, HALF_DAY: weight, EXCUSED: weight })
      .strict()
      .refine((w) => w.PRESENT === 1, { message: 'Present always counts as 1.', path: ['PRESENT'] })
      .refine((w) => w.ABSENT === 0, { message: 'Absent always counts as 0.', path: ['ABSENT'] }),
    shortagePercent: percent('Shortage line'),
    approachingMargin: z.number({ message: 'Use a number from 0 to 20.' }).min(0, { message: 'Use a number from 0 to 20.' }).max(20, { message: 'Use a number from 0 to 20.' }),
    minDaysForShortage: int(0, 60, 'Minimum days'),
    classShortage: z
      .array(z.object({ classOfferingId: uuidSchema, percent: percent('Class shortage line') }).strict())
      .max(60)
      .refine((a) => new Set(a.map((c) => c.classOfferingId)).size === a.length, { message: 'Each class can only be listed once.' }),
    sameDaySelfCorrection: z.boolean(),
    parentAlerts: z.object({ enabled: z.boolean(), sendAfter: clock, includeLate: z.boolean() }).strict(),
  })
  .strict();

/** Saves the editable draft of a campus's rules. `revision` is the draft's revision the screen was built from (omit for a new draft). */
export const saveAttendanceDraftSchema = attendanceSettingsSchema.extend({ locationId: uuidSchema, academicSessionId: uuidSchema, revision: int(1, 1_000_000, 'Revision').optional() }).strict();
export type SaveAttendanceDraftData = z.output<typeof saveAttendanceDraftSchema>;

export const publishAttendancePolicySchema = z.object({ effectiveFrom: requiredDateSchema, revision: int(1, 1_000_000, 'Revision') }).strict();
export type PublishAttendancePolicyData = z.output<typeof publishAttendancePolicySchema>;

export const addNoSchoolDaysSchema = z
  .object({ locationId: uuidSchema, academicSessionId: uuidSchema, from: requiredDateSchema, to: requiredDateSchema.optional(), name: requiredText('Name', 80) })
  .strict()
  .refine((b) => !b.to || b.to >= b.from, { message: 'The last day is before the first day.', path: ['to'] });
export type AddNoSchoolDaysData = z.output<typeof addNoSchoolDaysSchema>;

export const attendanceAccessSchema = z.object({ bundles: z.array(z.enum(ATTENDANCE_BUNDLES)).max(ATTENDANCE_BUNDLES.length), locationIds: z.array(uuidSchema).max(50).nullable().optional() }).strict();
export type AttendanceAccessData = z.output<typeof attendanceAccessSchema>;

// ───────────────────────────────────────────────────────────── registers

export const todayQuerySchema = z.object({ date: requiredDateSchema.optional() });

export const resolveRegisterSchema = z
  .object({
    kind: z.enum(REGISTER_KINDS),
    date: requiredDateSchema,
    sectionOfferingId: uuidSchema.optional(),
    timetableEntryId: uuidSchema.optional(),
  })
  .strict()
  .refine((b) => (b.kind === 'DAILY' ? Boolean(b.sectionOfferingId) && !b.timetableEntryId : Boolean(b.timetableEntryId) && !b.sectionOfferingId), { message: 'Choose a section for a daily register, or a lesson for a period register.', path: ['kind'] });
export type ResolveRegisterData = z.output<typeof resolveRegisterSchema>;

const markSchema = z
  .object({
    studentId: uuidSchema,
    status: z.enum(ATTENDANCE_STATUSES, { message: 'Choose a status.' }),
    reason: z.enum(ATTENDANCE_REASONS).nullable().optional(),
    note: z.string().trim().max(200, { message: 'Keep the note under 200 characters.' }).nullable().optional(),
  })
  .strict();
const marksSchema = z
  .array(markSchema)
  .max(500)
  .refine((a) => new Set(a.map((m) => m.studentId)).size === a.length, { message: 'A student is listed twice.' });

export const saveRegisterDraftSchema = z.object({ expectedRevision: int(1, 1_000_000, 'Revision'), exceptions: marksSchema }).strict();
export type SaveRegisterDraftData = z.output<typeof saveRegisterDraftSchema>;

export const submitRegisterSchema = z
  .object({
    expectedRevision: int(1, 1_000_000, 'Revision'),
    rosterHash: z.string().trim().min(1).max(80),
    /** Only the exceptions: everyone else on the roster is Present. */
    marks: marksSchema,
    /** Needed when an admin or clerk marks after the back-date limit. */
    reason: z.string().trim().max(300).optional(),
  })
  .strict();
export type SubmitRegisterData = z.output<typeof submitRegisterSchema>;

export const createDelegationSchema = z
  .object({
    kind: z.enum(REGISTER_KINDS),
    date: requiredDateSchema,
    sectionOfferingId: uuidSchema.optional(),
    timetableEntryId: uuidSchema.optional(),
    toEmployeeId: uuidSchema,
    reason: requiredText('Reason', 200),
  })
  .strict()
  .refine((b) => (b.kind === 'DAILY' ? Boolean(b.sectionOfferingId) && !b.timetableEntryId : Boolean(b.timetableEntryId) && !b.sectionOfferingId), { message: 'Choose a section for a daily register, or a lesson for a period register.', path: ['kind'] });
export type CreateDelegationData = z.output<typeof createDelegationSchema>;

export const listDelegationsQuerySchema = z.object({ date: requiredDateSchema.optional(), locationId: uuidSchema.optional() });

// ═════════════════════════════════════════════════════════════ Part 3: operations, corrections, leave, parents and reports

const targetSchema = z
  .object({ kind: z.enum(REGISTER_KINDS), date: requiredDateSchema, sectionOfferingId: uuidSchema.nullable().optional(), timetableEntryId: uuidSchema.nullable().optional() })
  .strict()
  .refine((b) => (b.kind === 'DAILY' ? Boolean(b.sectionOfferingId) && !b.timetableEntryId : Boolean(b.timetableEntryId) && !b.sectionOfferingId), { message: 'Choose a section for a daily register, or a lesson for a period register.', path: ['kind'] });
export type RegisterTargetData = z.output<typeof targetSchema>;

/** Campus + session + one day (default today). */
export const operationsQuerySchema = z.object({ locationId: uuidSchema, academicSessionId: uuidSchema, date: requiredDateSchema.optional() });
export type OperationsQuery = z.output<typeof operationsQuerySchema>;

export const sendRemindersSchema = z.object({ items: z.array(targetSchema).min(1, { message: 'Choose at least one class.' }).max(100, { message: 'Send at most 100 reminders at a time.' }) }).strict();
export type SendRemindersData = z.output<typeof sendRemindersSchema>;

export const markNotHeldSchema = z.object({ target: targetSchema, reason: requiredText('Reason', 200) }).strict();
export type MarkNotHeldData = z.output<typeof markNotHeldSchema>;

// ───────────────────────────────────────────────────────────── corrections

export const createCorrectionSchema = z
  .object({
    registerId: uuidSchema,
    studentId: uuidSchema,
    toStatus: z.enum(ATTENDANCE_STATUSES, { message: 'Choose the right mark.' }),
    toReason: z.enum(ATTENDANCE_REASONS).nullable().optional(),
    note: requiredText('Why', 300),
  })
  .strict();
export type CreateCorrectionData = z.output<typeof createCorrectionSchema>;

export const attendanceDecideSchema = z.object({ message: optionalText(300) }).strict();
export const attendanceRejectSchema = z.object({ message: requiredText('Message', 300) }).strict();

export const listCorrectionsQuerySchema = z.object({
  locationId: uuidSchema.optional(),
  status: z.enum(CORRECTION_STATES).optional(),
  registerId: uuidSchema.optional(),
  studentId: uuidSchema.optional(),
  mine: z.enum(['true', 'false']).optional(),
});
export type ListCorrectionsQuery = z.output<typeof listCorrectionsQuerySchema>;

// ───────────────────────────────────────────────────────────── leave

export const leaveDaysQuerySchema = z
  .object({ fromDate: requiredDateSchema, toDate: requiredDateSchema })
  .refine((b) => b.toDate >= b.fromDate, { message: 'The last day is before the first day.', path: ['toDate'] });

export const createLeaveSchema = z
  .object({
    fromDate: requiredDateSchema,
    toDate: requiredDateSchema,
    dayPart: z.enum(LEAVE_PARTS).default('FULL'),
    category: z.enum(ATTENDANCE_REASONS, { message: 'Choose why.' }),
    note: optionalText(300),
  })
  .strict()
  .refine((b) => b.toDate >= b.fromDate, { message: 'The last day is before the first day.', path: ['toDate'] })
  .refine((b) => b.dayPart === 'FULL' || b.fromDate === b.toDate, { message: 'Half-day leave is for one day only.', path: ['dayPart'] });
export type CreateLeaveData = z.output<typeof createLeaveSchema>;

export const approveLeaveSchema = z.object({ dates: z.array(requiredDateSchema).min(1, { message: 'Tick at least one day.' }).max(31).optional(), message: optionalText(300) }).strict();
export type ApproveLeaveData = z.output<typeof approveLeaveSchema>;

export const leaveDateSchema = z.object({ date: requiredDateSchema }).strict();

export const listLeaveQuerySchema = z.object({ locationId: uuidSchema.optional(), status: z.enum(LEAVE_REQUEST_STATES).optional(), from: requiredDateSchema.optional(), to: requiredDateSchema.optional() });
export type ListLeaveQuery = z.output<typeof listLeaveQuerySchema>;

// ───────────────────────────────────────────────────────────── parents and disputes

export const parentMonthQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Use a month like 2026-11.' }).optional() });

export const createDisputeSchema = z.object({ date: requiredDateSchema, message: requiredText('Message', 300) }).strict();
export type CreateDisputeData = z.output<typeof createDisputeSchema>;

export const acceptDisputeSchema = z
  .object({ registerId: uuidSchema.optional(), toStatus: z.enum(ATTENDANCE_STATUSES, { message: 'Choose the right mark.' }), toReason: z.enum(ATTENDANCE_REASONS).nullable().optional(), note: optionalText(300) })
  .strict();
export type AcceptDisputeData = z.output<typeof acceptDisputeSchema>;

export const listDisputesQuerySchema = z.object({ locationId: uuidSchema.optional(), status: z.enum(DISPUTE_STATES).optional() });

// ───────────────────────────────────────────────────────────── students and reports

export const studentAttendanceQuerySchema = z.object({ academicSessionId: uuidSchema.optional(), from: requiredDateSchema.optional(), to: requiredDateSchema.optional() });
export type StudentAttendanceQuery = z.output<typeof studentAttendanceQuerySchema>;

export const attendanceReportParamsSchema = z.object({ type: z.enum(ATTENDANCE_REPORT_TYPES) });
export const attendanceReportQuerySchema = z
  .object({
    locationId: uuidSchema,
    academicSessionId: uuidSchema,
    from: requiredDateSchema.optional(),
    to: requiredDateSchema.optional(),
    classOfferingId: uuidSchema.optional(),
    sectionOfferingId: uuidSchema.optional(),
    employeeId: uuidSchema.optional(),
    studentId: uuidSchema.optional(),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .refine((q) => !q.from || !q.to || q.to >= q.from, { message: 'The last day is before the first day.', path: ['to'] });
export type AttendanceReportQuery = z.output<typeof attendanceReportQuerySchema>;
