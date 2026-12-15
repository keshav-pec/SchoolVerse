import { z } from 'zod';
import {
  EXAM_ABSENT_RULES,
  EXAM_BUNDLES,
  EXAM_INCIDENT_KINDS,
  EXAM_PRESENCE_STATUSES,
  EXAM_QUERY_CATEGORIES,
  EXAM_REPORT_TYPES,
  EXAM_LAYOUT_BLOCKS,
  EXAM_LAYOUT_STARTERS,
  EXAM_PART_KINDS,
  EXAM_ROUNDING_RULES,
  EXAM_STARTERS,
  EXAM_SUPPLEMENTARY_RULES,
  EXAM_TYPES,
  EXAM_WEIGHTINGS,
} from '../exams';
import { clockToMinutes } from '../timetable';
import { uuidSchema } from './common';
import { requiredDateSchema, requiredText } from './fields';

/** Module 10, Part 1 — request bodies and queries. Every body is `.strict()`. Shape only: the rule checks live on the server. */

const twoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
const amount = (label: string, min: number, max: number) =>
  z
    .number({ message: `${label} must be a number.` })
    .min(min, { message: `${label} must be at least ${min}.` })
    .max(max, { message: `${label} must be at most ${max}.` })
    .refine(twoDecimals, { message: `${label} can have at most 2 decimals.` });
const int = (min: number, max: number, label: string) => z.number({ message: `${label} must be a whole number.` }).int({ message: `${label} must be a whole number.` }).min(min, { message: `${label} must be at least ${min}.` }).max(max, { message: `${label} must be at most ${max}.` });
const key = z.string({ message: 'Enter a short code.' }).trim().regex(/^[A-Za-z0-9_-]{1,16}$/, { message: 'Use up to 16 letters, numbers, - or _.' });
const label = (name: string, max = 60) => requiredText(name, max);
const revision = int(1, 1_000_000, 'Revision');
const clock = z
  .string({ message: 'Enter a time like 09:30.' })
  .trim()
  .refine((v) => clockToMinutes(v) !== null, { message: 'Enter a time like 09:30.' });

export const examScopeQuerySchema = z.object({ locationId: uuidSchema, academicSessionId: uuidSchema });
export type ExamScopeQuery = z.output<typeof examScopeQuerySchema>;

export const examAccessSchema = z.object({ bundles: z.array(z.enum(EXAM_BUNDLES)).max(EXAM_BUNDLES.length), locationIds: z.array(uuidSchema).max(50).nullable().optional() }).strict();
export type ExamAccessData = z.output<typeof examAccessSchema>;

// ───────────────────────────────────────────────────────────── rules

const partSchema = z
  .object({
    key,
    name: label('Part name', 40),
    kind: z.enum(EXAM_PART_KINDS, { message: 'Choose what this part holds.' }),
    maxMarks: amount('Max marks', 0.01, 1000).nullable(),
    weight: amount('Weight', 0, 100).nullable(),
    countsInTotal: z.boolean(),
    passMarks: amount('Pass mark', 0, 1000).nullable(),
    needsSitting: z.boolean(),
    levelScaleKey: key.nullable(),
    criteria: z.array(label('Point', 60)).max(12),
    maxLength: int(20, 2000, 'Comment length').nullable(),
  })
  .strict();

const subjectSchema = z
  .object({
    subjectId: uuidSchema,
    weighting: z.enum(EXAM_WEIGHTINGS),
    passPercent: amount('Pass mark', 0, 100).nullable(),
    inTotal: z.boolean(),
    parts: z.array(partSchema).max(8),
  })
  .strict();

const classRulesSchema = z
  .object({
    key,
    classOfferingIds: z.array(uuidSchema).max(20),
    gradeScaleKey: key.nullable(),
    subjects: z.array(subjectSchema).max(40),
    combine: z.array(z.object({ key, label: label('Name', 40), weight: amount('Weight', 0, 100) }).strict()).max(8),
    coScholastic: z.object({ levelScaleKey: key.nullable(), areas: z.array(z.object({ key, name: label('Area', 60) }).strict()).max(20) }).strict(),
  })
  .strict();

export const examRulesContentSchema = z
  .object({
    classes: z.array(classRulesSchema).max(20),
    gradeScales: z.array(z.object({ key, name: label('Scale name'), bands: z.array(z.object({ code: z.string().trim().min(1, { message: 'Enter a grade.' }).max(6, { message: 'Keep the grade under 7 characters.' }), label: z.string().trim().max(40), from: amount('From', 0, 100), to: amount('Up to', 0, 100) }).strict()).min(1, { message: 'Add at least one grade.' }).max(20) }).strict()).max(6),
    levelScales: z.array(z.object({ key, name: label('Scale name'), levels: z.array(z.object({ code: z.string().trim().min(1, { message: 'Enter a level.' }).max(6), label: label('Level name', 40) }).strict()).min(1, { message: 'Add at least one level.' }).max(10) }).strict()).max(6),
    absentRule: z.enum(EXAM_ABSENT_RULES),
    roundingRule: z.enum(EXAM_ROUNDING_RULES),
    displayDecimals: int(0, 2, 'Decimals shown'),
    markDecimals: int(0, 2, 'Decimals in marks'),
    grace: z.object({ allowed: z.boolean(), capPerSubject: amount('Grace cap', 0, 100).nullable() }).strict(),
    supplementary: z.object({ rule: z.enum(EXAM_SUPPLEMENTARY_RULES), capPercent: amount('Cap', 0, 100).nullable() }).strict(),
    checkedBy: z.string().trim().max(80).nullable(),
    checkedOn: requiredDateSchema.nullable(),
  })
  .strict();
export type ExamRulesContentData = z.output<typeof examRulesContentSchema>;

export const createExamRulesSchema = z
  .object({
    locationId: uuidSchema,
    academicSessionId: uuidSchema,
    /** STARTER builds one class group from a starter; COPY copies another version (this session's or the last one's); BLANK starts empty. */
    from: z.enum(['STARTER', 'COPY', 'BLANK']),
    starter: z.enum(EXAM_STARTERS).optional(),
    classOfferingIds: z.array(uuidSchema).max(20).optional(),
    copyFromRulesId: uuidSchema.optional(),
  })
  .strict()
  .refine((b) => b.from !== 'STARTER' || (b.starter && b.classOfferingIds?.length), { message: 'Choose a starter and at least one class.', path: ['starter'] })
  .refine((b) => b.from !== 'COPY' || b.copyFromRulesId, { message: 'Choose the rules to copy.', path: ['copyFromRulesId'] });
export type CreateExamRulesData = z.output<typeof createExamRulesSchema>;

export const saveExamRulesSchema = z.object({ revision, content: examRulesContentSchema }).strict();
export type SaveExamRulesData = z.output<typeof saveExamRulesSchema>;

export const addExamRulesClassesSchema = z.object({ revision, starter: z.enum(EXAM_STARTERS), classOfferingIds: z.array(uuidSchema).min(1, { message: 'Choose at least one class.' }).max(20) }).strict();
export type AddExamRulesClassesData = z.output<typeof addExamRulesClassesSchema>;

export const examRevisionSchema = z.object({ revision }).strict();
export type ExamRevisionData = z.output<typeof examRevisionSchema>;

export const sendBackExamRulesSchema = z.object({ revision, note: requiredText('What needs to change', 500) }).strict();
export type SendBackExamRulesData = z.output<typeof sendBackExamRulesSchema>;

/** A cell for Try It: a mark ("64.5"), AB, EX, LT, a level code, or "" for blank. */
export const simulateExamRulesSchema = z
  .object({
    classOfferingId: uuidSchema,
    subjectId: uuidSchema,
    students: z.array(z.object({ label: label('Name', 40), cells: z.record(z.string(), z.string().max(20)) }).strict()).max(10).optional(),
  })
  .strict();
export type SimulateExamRulesData = z.output<typeof simulateExamRulesSchema>;

// ───────────────────────────────────────────────────────────── report card layouts

const layoutContent = {
  name: label('Layout name'),
  blocks: z.object(Object.fromEntries(EXAM_LAYOUT_BLOCKS.map((b) => [b, z.boolean()])) as Record<(typeof EXAM_LAYOUT_BLOCKS)[number], z.ZodBoolean>).strict(),
  title: z.string().trim().max(80),
  signatures: z.array(z.object({ label: label('Signature title', 40), name: z.string().trim().max(60) }).strict()).max(4),
  footerText: z.string().trim().max(300),
};

export const createExamLayoutSchema = z.object({ locationId: uuidSchema, academicSessionId: uuidSchema, starter: z.enum(EXAM_LAYOUT_STARTERS), name: z.string().trim().max(60).optional() }).strict();
export type CreateExamLayoutData = z.output<typeof createExamLayoutSchema>;

export const saveExamLayoutSchema = z.object({ revision, ...layoutContent }).strict();
export type SaveExamLayoutData = z.output<typeof saveExamLayoutSchema>;

// ───────────────────────────────────────────────────────────── exams

const examFields = {
  name: label('Exam name', 80),
  type: z.enum(EXAM_TYPES, { message: 'Choose the kind of exam.' }),
  termId: uuidSchema.nullable().optional(),
  combineKey: key.nullable().optional(),
  classOfferingIds: z.array(uuidSchema).min(1, { message: 'Choose at least one class.' }).max(20),
  subjectIds: z.array(uuidSchema).min(1, { message: 'Choose at least one subject, or leave it for all.' }).max(40).nullable().optional(),
  startDate: requiredDateSchema,
  endDate: requiredDateSchema,
  marksDueDate: requiredDateSchema,
  layoutId: uuidSchema.nullable().optional(),
  instructions: z.string().trim().max(1000).optional(),
};

const datesInOrder = (b: { startDate?: string; endDate?: string; marksDueDate?: string }) => !b.startDate || !b.endDate || b.endDate >= b.startDate;
const dueAfterEnd = (b: { endDate?: string; marksDueDate?: string }) => !b.endDate || !b.marksDueDate || b.marksDueDate >= b.endDate;

export const createExamSchema = z
  .object({ locationId: uuidSchema, academicSessionId: uuidSchema, ...examFields })
  .strict()
  .refine(datesInOrder, { message: 'The last day is before the first day.', path: ['endDate'] })
  .refine(dueAfterEnd, { message: 'Marks are due on or after the last exam day.', path: ['marksDueDate'] });
export type CreateExamData = z.output<typeof createExamSchema>;

export const updateExamSchema = z
  .object({ revision, ...Object.fromEntries(Object.entries(examFields).map(([k, v]) => [k, v.optional()])) } as { revision: typeof revision } & { [K in keyof typeof examFields]: z.ZodOptional<(typeof examFields)[K]> })
  .strict()
  .refine(datesInOrder, { message: 'The last day is before the first day.', path: ['endDate'] })
  .refine(dueAfterEnd, { message: 'Marks are due on or after the last exam day.', path: ['marksDueDate'] });
export type UpdateExamData = z.output<typeof updateExamSchema>;

export const cancelExamSchema = z.object({ reason: requiredText('Reason', 300) }).strict();
export type CancelExamData = z.output<typeof cancelExamSchema>;

export const listExamsQuerySchema = z.object({ locationId: uuidSchema, academicSessionId: uuidSchema, includeCancelled: z.enum(['true', 'false']).optional() });

// ───────────────────────────────────────────────────────────── student lists

export const examSectionQuerySchema = z.object({ sectionId: uuidSchema });

export const confirmExamListSchema = z.object({ sectionId: uuidSchema, rosterHash: z.string().trim().min(1).max(64) }).strict();
export type ConfirmExamListData = z.output<typeof confirmExamListSchema>;

export const updateExamCandidateSchema = z
  .object({
    notTaking: z.boolean().optional(),
    notTakingReason: z.string().trim().max(300).nullable().optional(),
    extraTimeMinutes: int(0, 180, 'Extra time').optional(),
    extraTimeNote: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .refine((b) => !b.notTaking || Boolean(b.notTakingReason?.trim()), { message: 'Say why the student is not taking this exam.', path: ['notTakingReason'] });
export type UpdateExamCandidateData = z.output<typeof updateExamCandidateSchema>;

// ───────────────────────────────────────────────────────────── date sheet

export const updateExamSittingSchema = z
  .object({
    version: int(1, 1_000_000, 'Version'),
    date: requiredDateSchema.nullable().optional(),
    startTime: clock.nullable().optional(),
    durationMinutes: int(10, 480, 'Duration').optional(),
    roomIds: z.array(uuidSchema).max(10).refine((a) => new Set(a).size === a.length, { message: 'Each room can only be listed once.' }).optional(),
  })
  .strict();
export type UpdateExamSittingData = z.output<typeof updateExamSittingSchema>;

export const publishDateSheetSchema = z.object({ note: z.string().trim().max(300).optional() }).strict();
export type PublishDateSheetData = z.output<typeof publishDateSheetSchema>;

// ───────────────────────────────────────────────────────────── seats and duties

export const examSlotQuerySchema = z.object({ date: requiredDateSchema, startTime: clock });

export const fillSeatsSchema = z.object({ date: requiredDateSchema, startTime: clock, mixClasses: z.boolean().default(false) }).strict();
export type FillSeatsData = z.output<typeof fillSeatsSchema>;

export const pinSeatSchema = z.object({ date: requiredDateSchema, startTime: clock, studentId: uuidSchema, physicalSpaceId: uuidSchema, seatNumber: int(1, 500, 'Seat number') }).strict();
export type PinSeatData = z.output<typeof pinSeatSchema>;

export const createExamDutySchema = z.object({ date: requiredDateSchema, startTime: clock, physicalSpaceId: uuidSchema, employeeId: uuidSchema }).strict();
export type CreateExamDutyData = z.output<typeof createExamDutySchema>;

export const replaceExamDutySchema = z.object({ employeeId: uuidSchema, reason: requiredText('Reason', 300) }).strict();
export type ReplaceExamDutyData = z.output<typeof replaceExamDutySchema>;

// ═════════════════════════════════════════════════════════════ Part 3 — exam day, marks entry and review

const hash = z.string().trim().min(1).max(64);
const partKey = z.string().trim().min(1).max(16);
const cellRef = z.object({ studentId: uuidSchema, partKey }).strict();

export const openMarksSchema = z.object({ revision }).strict();
export type OpenMarksData = z.output<typeof openMarksSchema>;

/**
 * Autosave: the cells that changed, each with the version it was based on (0 = never saved). `value` is what was typed ("64.5", "0",
 * "AB", "EX", "LT", a level code, "A/B" for a rubric, a comment) and is checked on the server; "" clears the cell back to blank.
 */
export const saveExamCellsSchema = z
  .object({
    cells: z
      .array(
        z
          .object({
            studentId: uuidSchema,
            partKey,
            version: int(0, 1_000_000, 'Version'),
            value: z.string().max(2000, { message: 'Use at most 2000 characters.' }),
            /** Why Exempt. */
            reason: z.string().trim().max(300, { message: 'Use at most 300 characters.' }).nullable().optional(),
            /** RUBRIC: point → level code (instead of "A/B" in `value`). */
            rubric: z.record(z.string().max(60), z.string().max(16)).nullable().optional(),
          })
          .strict(),
      )
      .min(1, { message: 'Nothing to save.' })
      .max(600, { message: 'Save at most 600 cells at a time.' }),
  })
  .strict()
  .refine((b) => new Set(b.cells.map((c) => `${c.studentId}|${c.partKey}`)).size === b.cells.length, { message: 'Each cell can only be sent once.', path: ['cells'] });
export type SaveExamCellsData = z.output<typeof saveExamCellsSchema>;

/** Pasted text (tab between cells, a line per student) for the columns chosen, starting at a row of the sheet. Nothing is saved. */
export const pasteExamCellsSchema = z
  .object({
    partKeys: z.array(partKey).min(1).max(12),
    startRow: int(0, 1000, 'Start row').default(0),
    text: z.string().max(100_000, { message: 'Paste at most 100,000 characters at a time.' }),
    rowsHash: hash,
  })
  .strict();
export type PasteExamCellsData = z.output<typeof pasteExamCellsSchema>;

export const submitExamSheetSchema = z.object({ revision: int(1, 1_000_000, 'Revision'), rowsHash: hash }).strict();
export type SubmitExamSheetData = z.output<typeof submitExamSheetSchema>;

/** Send back the whole sheet (no `cells`) or only the chosen cells, with a reason the teacher sees. */
export const returnExamSheetSchema = z.object({ reason: requiredText('Reason', 500), cells: z.array(cellRef).min(1).max(600).optional() }).strict();
export type ReturnExamSheetData = z.output<typeof returnExamSheetSchema>;

export const approveExamSheetSchema = z.object({ revision: int(1, 1_000_000, 'Revision') }).strict();
export type ApproveExamSheetData = z.output<typeof approveExamSheetSchema>;

export const approveSelectedSheetsSchema = z.object({ sheetIds: z.array(uuidSchema).min(1, { message: 'Choose at least one sheet.' }).max(200), dryRun: z.boolean().default(false) }).strict();
export type ApproveSelectedSheetsData = z.output<typeof approveSelectedSheetsSchema>;

export const assignExamSheetSchema = z.object({ employeeId: uuidSchema, reason: requiredText('Reason', 300) }).strict();
export type AssignExamSheetData = z.output<typeof assignExamSheetSchema>;

export const examReviewQuerySchema = z.object({
  locationId: uuidSchema,
  academicSessionId: uuidSchema,
  examId: uuidSchema.optional(),
  status: z.enum(['SUBMITTED', 'RETURNED', 'APPROVED', 'ALL']).default('SUBMITTED'),
});
export type ExamReviewQuery = z.output<typeof examReviewQuerySchema>;

/** The import form's fields next to the file. */
export const importExamCellsFieldsSchema = z.object({ dryRun: z.enum(['true', 'false']).default('true') });

const registerBody = {
  /** null = the students of this paper with no room or seat. */
  roomId: uuidSchema.nullable(),
  version: int(0, 1_000_000, 'Version'),
  entries: z.array(z.object({ studentId: uuidSchema, status: z.enum(EXAM_PRESENCE_STATUSES, { message: 'Choose Present, Absent, Late or Left early.' }) }).strict()).max(500),
  bookletCount: int(0, 2000, 'Booklets').nullable().optional(),
};
export const saveExamRegisterSchema = z.object(registerBody).strict();
export type SaveExamRegisterData = z.output<typeof saveExamRegisterSchema>;
export const submitExamRegisterSchema = z.object({ ...registerBody, rosterHash: hash }).strict();
export type SubmitExamRegisterData = z.output<typeof submitExamRegisterSchema>;

export const createExamIncidentSchema = z
  .object({ roomId: uuidSchema.nullable().optional(), studentId: uuidSchema.nullable().optional(), kind: z.enum(EXAM_INCIDENT_KINDS, { message: 'Choose what happened.' }), note: requiredText('Note', 500) })
  .strict();
export type CreateExamIncidentData = z.output<typeof createExamIncidentSchema>;

// ═════════════════════════════════════════════════════════════ Part 5 — results, report cards, release, corrections and parents

const sectionIds = z.array(uuidSchema).min(1, { message: 'Choose at least one section.' }).max(100);

/** Work out the results of these sections from approved sheets. */
export const calculateResultsSchema = z.object({ sectionIds }).strict();
export type CalculateResultsData = z.output<typeof calculateResultsSchema>;

export const resultsSectionQuerySchema = z.object({ sectionId: uuidSchema });
export const examExplainQuerySchema = z.object({ subjectId: uuidSchema });


/** Grace marks for one student and subject: added to the subject total, never to the raw marks. */
export const proposeGraceSchema = z.object({ studentId: uuidSchema, subjectId: uuidSchema, amount: amount('Grace marks', 0.01, 100), reason: requiredText('Reason', 300) }).strict();
export type ProposeGraceData = z.output<typeof proposeGraceSchema>;

export const examDecideSchema = z.object({ note: z.string().trim().max(300, { message: 'Use at most 300 characters.' }).nullable().optional() }).strict();
export type ExamDecideData = z.output<typeof examDecideSchema>;
export const examRejectSchema = z.object({ note: requiredText('Reason', 300) }).strict();
export type ExamRejectData = z.output<typeof examRejectSchema>;

/** Build report cards for some students of an approved run (default: everyone, e.g. Try Again for the ones that failed). */
export const buildReportCardsSchema = z.object({ studentIds: z.array(uuidSchema).min(1).max(500).optional() }).strict();
export type BuildReportCardsData = z.output<typeof buildReportCardsSchema>;

/** Who to release: whole sections, or chosen students. */
export const releaseScopeSchema = z
  .object({ sectionIds: z.array(uuidSchema).max(100).optional(), studentIds: z.array(uuidSchema).max(1000).optional() })
  .strict()
  .refine((b) => (b.sectionIds?.length ?? 0) + (b.studentIds?.length ?? 0) > 0, { message: 'Choose sections or students to release.', path: ['sectionIds'] });
export type ReleaseScopeData = z.output<typeof releaseScopeSchema>;

export const holdStudentSchema = z.object({ studentId: uuidSchema, reason: requiredText('Reason', 300) }).strict();
export type HoldStudentData = z.output<typeof holdStudentSchema>;

/** A change to an approved (or released) mark: the new value is typed like a marks sheet cell. */
export const requestCorrectionSchema = z
  .object({
    sheetId: uuidSchema,
    studentId: uuidSchema,
    partKey,
    value: z.string().max(2000),
    /** Why Exempt, when the new value is EX. */
    cellReason: z.string().trim().max(300).nullable().optional(),
    reason: requiredText('Reason', 500),
    queryId: uuidSchema.nullable().optional(),
  })
  .strict();
export type RequestCorrectionData = z.output<typeof requestCorrectionSchema>;
/** The same change before it is asked for: what it would do. Nothing is saved. */
export const previewCorrectionSchema = requestCorrectionSchema.omit({ reason: true, queryId: true });
export type PreviewCorrectionData = z.output<typeof previewCorrectionSchema>;

export const correctionListQuerySchema = z.object({ locationId: uuidSchema, academicSessionId: uuidSchema, examId: uuidSchema.optional(), status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'ALL']).default('PENDING') });
export type CorrectionListQuery = z.output<typeof correctionListQuerySchema>;

/** A second attempt for chosen students and subjects of a released exam. */
export const createSupplementarySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    students: z.array(z.object({ studentId: uuidSchema, subjectIds: z.array(uuidSchema).min(1).max(30) }).strict()).min(1, { message: 'Choose at least one student.' }).max(500),
    startDate: requiredDateSchema,
    endDate: requiredDateSchema,
    marksDueDate: requiredDateSchema,
    instructions: z.string().trim().max(1000).optional(),
  })
  .strict();
export type CreateSupplementaryData = z.output<typeof createSupplementarySchema>;

/** A parent asks the school to check a released result. */
export const createExamQuerySchema = z
  .object({ reportCardId: uuidSchema, subjectId: uuidSchema.nullable().optional(), category: z.enum(EXAM_QUERY_CATEGORIES, { message: 'Choose what looks wrong.' }), message: requiredText('Message', 1000) })
  .strict();
export type CreateExamQueryData = z.output<typeof createExamQuerySchema>;

export const examQueryListQuerySchema = z.object({ locationId: uuidSchema, academicSessionId: uuidSchema, status: z.enum(['OPEN', 'UNDER_REVIEW', 'DECIDED', 'CLOSED', 'ACTIVE', 'ALL']).default('ACTIVE') });
export type ExamQueryListQuery = z.output<typeof examQueryListQuerySchema>;

/** No Change (the answer goes to the parent) or Raise Correction (a correction for someone else to approve). */
export const decideExamQuerySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('NO_CHANGE'), answer: requiredText('Answer', 1000) }).strict(),
  z.object({ decision: z.literal('CORRECTION'), answer: z.string().trim().max(1000).optional(), correction: requestCorrectionSchema.omit({ queryId: true }) }).strict(),
]);
export type DecideExamQueryData = z.output<typeof decideExamQuerySchema>;

export const examReportParamsSchema = z.object({ type: z.enum(EXAM_REPORT_TYPES) });
export const examReportQuerySchema = z.object({
  locationId: uuidSchema,
  academicSessionId: uuidSchema,
  examId: uuidSchema.optional(),
  sectionId: uuidSchema.optional(),
  format: z.enum(['json', 'csv']).default('json'),
});
export type ExamReportQuery = z.output<typeof examReportQuerySchema>;
