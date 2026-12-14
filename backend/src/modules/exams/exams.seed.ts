import {
  calculateResultsSchema,
  confirmExamListSchema,
  createExamDutySchema,
  createExamLayoutSchema,
  createExamRulesSchema,
  createExamSchema,
  DEFAULT_SCHOOL_DAYS,
  examBundlePermissions,
  fillSeatsSchema,
  permissionsFor,
  publishDateSheetSchema,
  saveExamCellsSchema,
  saveExamRulesSchema,
  updateExamSittingSchema,
} from '@shared';
import { addDays } from '../../core/dates';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { ClassMaster } from '../academic/reference.model';
import { ClassOffering } from '../academic/offering.model';
import { AcademicSession } from '../academic/session.model';
import { Subject } from '../academic/subject.model';
import { spaceService } from '../spaces/spaceService';
import { Employee } from '../staff/employee.model';
import { weekdayOf } from '../timetable/engine/effective';
import { timetableService } from '../timetable/schedule/effective.service';
import { setAccess } from './access.service';
import { confirmList, getStudentList } from './candidates.service';
import { sectionsOf, todayAtSchool } from './context';
import { getDateSheet, publishDateSheet, updateSitting } from './datesheet.service';
import { createExam, getExam } from './exam.service';
import { releaseHallTickets } from './hallticket.service';
import { approveLayout, createLayout } from './layout.service';
import { examSheets, getSheet, openMarks, saveCells, submitSheet } from './marks.service';
import { buildCards, release } from './reportcard.service';
import { approveRun, calculate } from './results.service';
import { approveSheet } from './review.service';
import { activateRules, approveRules, createRules, saveRules, submitRules } from './rules.service';
import { addDuty, fillSeats } from './seating.service';

/**
 * Greenfield's exams at Mohali for the clean demo, through the real services, with nothing left to fix:
 *   - approver@ holds the Exam Approver bundle (both seed paths, so later tests and screens have a second person to approve)
 *   - Exam Rules for Classes VI to VIII from the 80/20 starter, checked by the Principal, approved by approver@ and in use
 *   - the "Marks report" report card layout, approved by approver@
 *   - "Unit Test 1" for Class VIII (Mathematics) a week ago, finished: every marks sheet typed, submitted and approved by approver@, the
 *     results worked out and approved, report cards made and released (parent@ sees Arjun's), nothing waiting
 *   - "Unit Test 2" for Class VIII (Mathematics) a week or more from today on a school day: student lists confirmed, one paper at
 *     09:00 in the three Home Classrooms, the date sheet published, seats filled, Priya, Harpreet and Rajiv on duty, hall tickets released
 */
export async function seedExamsDemo(ctx: ServiceContext, input: { mohaliId: string; userIdsByEmail: Record<string, string> }, opts: { clean: boolean }): Promise<{ classes: number; students: number; date: string; released: number } | null> {
  const fail = (message: string) => new Error(`Exams demo seed: ${message}`);
  const approverId = input.userIdsByEmail['approver@greenfield.demo'];
  if (!approverId) throw fail('there is no approver@ login.');
  await setAccess(ctx, approverId, { bundles: ['EXAM_APPROVER'] });
  if (!opts.clean) return null;

  const approver: ServiceContext = { ...ctx, userId: approverId, role: 'STAFF', permissions: [...new Set([...permissionsFor('STAFF'), ...examBundlePermissions(['EXAM_APPROVER'])])] };
  const session = await AcademicSession.findOne({ tenantId: ctx.tenantId, status: 'ACTIVE' }).lean<{ _id: string }>();
  if (!session) throw fail('there is no active session.');
  const scope = { locationId: input.mohaliId, academicSessionId: session._id };

  const masters = await ClassMaster.find({ canonicalCode: { $in: ['G06', 'G07', 'G08'] } }).lean<{ _id: string; canonicalCode: string }[]>();
  const offerings = await ClassOffering.find({ tenantId: ctx.tenantId, sessionId: session._id, locationId: input.mohaliId, status: 'ACTIVE', classId: { $in: masters.map((m) => m._id) } }).lean<{ _id: string; classId: string }[]>();
  const offeringOf = (code: string) => offerings.find((o) => o.classId === masters.find((m) => m.canonicalCode === code)?._id)?._id;
  const classIds = ['G06', 'G07', 'G08'].map(offeringOf);
  if (classIds.some((id) => !id)) throw fail('Classes VI to VIII are not all offered at Mohali.');
  const class8 = classIds[2]!;

  // Exam Rules: made by the admin, checked against the board by the Principal, approved by approver@, put in use by the admin.
  const draft = await createRules(ctx, createExamRulesSchema.parse({ ...scope, from: 'STARTER', starter: 'MARKS_INTERNAL_80_20', classOfferingIds: classIds }));
  const { rulesId } = draft;
  const content = { classes: draft.classes, gradeScales: draft.gradeScales, levelScales: draft.levelScales, absentRule: draft.absentRule, roundingRule: draft.roundingRule, displayDecimals: draft.displayDecimals, markDecimals: draft.markDecimals, grace: draft.grace, supplementary: draft.supplementary, checkedBy: 'Anita Kapoor (Principal)', checkedOn: '2026-04-06' };
  const checked = await saveRules(ctx, rulesId, saveExamRulesSchema.parse({ revision: draft.revision, content }));
  if (checked.problems.length) throw fail(`the starter rules have problems: ${checked.problems.map((p) => p.message).join(' ')}`);
  const sent = await submitRules(ctx, rulesId, { revision: checked.revision });
  const approved = await approveRules(approver, rulesId, { revision: sent.revision });
  await activateRules(ctx, rulesId, { revision: approved.revision });

  const layout = await createLayout(ctx, createExamLayoutSchema.parse({ ...scope, starter: 'MARKS_REPORT' }));
  await approveLayout(approver, layout.layoutId, { revision: layout.revision });

  const today = await todayAtSchool(ctx);
  const schoolDays = (await timetableService.getSchoolDays(ctx, input.mohaliId, session._id)) ?? DEFAULT_SCHOOL_DAYS;
  const maths = (await Subject.findOne({ tenantId: ctx.tenantId, subjectCode: 'MATH' }).lean<{ _id: string }>())?._id;
  if (!maths) throw fail('Mathematics is missing.');
  const sections = await sectionsOf(ctx, [class8]);
  const homeRooms = async (day: string) => {
    const rooms: string[] = [];
    for (const section of sections) {
      const home = await spaceService.getHomeClassroom(ctx, section.sectionOfferingId, day);
      if (!home.homeClassroom) throw fail(`${section.label} has no Home Classroom.`);
      rooms.push(home.homeClassroom.room.spaceId);
    }
    return rooms;
  };
  const confirmLists = async (examId: string) => {
    let n = 0;
    for (const section of sections) {
      const list = await getStudentList(ctx, examId, section.sectionOfferingId);
      await confirmList(ctx, examId, confirmExamListSchema.parse({ sectionId: section.sectionOfferingId, rosterHash: list.rosterHash }));
      n += list.rows.length;
    }
    return n;
  };
  /** Gives the exam's only paper its date, time and rooms, and publishes the date sheet. */
  const placeAndPublish = async (examId: string, day: string, rooms: string[]) => {
    const sheet = await getDateSheet(ctx, examId);
    if (sheet.sittings.length !== 1) throw fail(`expected one paper, found ${sheet.sittings.length}.`);
    const paper = sheet.sittings[0]!;
    const placed = await updateSitting(ctx, examId, paper.sittingId, updateExamSittingSchema.parse({ version: paper.version, date: day, startTime: '09:00', durationMinutes: 60, roomIds: rooms }));
    if (!placed.canPublish || placed.warnings.length) throw fail(`the date sheet is not clean: ${[...placed.hard, ...placed.warnings].map((c) => c.message).join(' ')}`);
    await publishDateSheet(ctx, examId, publishDateSheetSchema.parse({}));
  };

  // Unit Test 1: the last school day a week or more ago, marked, approved and released.
  let past = addDays(today, -7);
  while (!schoolDays.includes(weekdayOf(past))) past = addDays(past, -1);
  const first = await createExam(ctx, createExamSchema.parse({ ...scope, name: 'Unit Test 1', type: 'UNIT_TEST', classOfferingIds: [class8], subjectIds: [maths], startDate: past, endDate: past, marksDueDate: addDays(past, 3), layoutId: layout.layoutId, instructions: 'Bring your own pens and geometry box.' }));
  await confirmLists(first.examId);
  await placeAndPublish(first.examId, past, await homeRooms(past));
  const opened = await getExam(ctx, first.examId);
  await openMarks(ctx, first.examId, { revision: opened.revision });
  const REMARKS = ['Works hard and takes part in class.', 'Careful with steps; keep practising word problems.', 'Asks good questions and helps classmates.', 'Neat work. Revise tables regularly.'];
  for (const summary of await examSheets(ctx, first.examId)) {
    const sheet = await getSheet(ctx, summary.sheetId);
    const cells = sheet.rows.flatMap((row, i) => {
      const values: [string, string][] =
        summary.kind === 'SUBJECT' ? [['W', String(52 + ((i * 7) % 26))], ['INT', String(13 + ((i * 3) % 7))]]
        : summary.kind === 'REMARKS' ? [['REMARK', REMARKS[i % REMARKS.length]!]]
        : sheet.columns.map((c, j) => [c.key, (i + j) % 3 === 0 ? 'B' : 'A'] as [string, string]);
      return values.map(([partKey, value]) => ({ studentId: row.studentId, partKey, value, version: 0 }));
    });
    if (cells.length) await saveCells(ctx, summary.sheetId, saveExamCellsSchema.parse({ cells }));
    const typed = await getSheet(ctx, summary.sheetId);
    await submitSheet(ctx, summary.sheetId, { revision: typed.revision, rowsHash: typed.rowsHash }, `seed-submit-${summary.sheetId}`);
    const sent = await getSheet(approver, summary.sheetId);
    await approveSheet(approver, summary.sheetId, { revision: sent.revision });
  }
  const runs = await calculate(ctx, first.examId, calculateResultsSchema.parse({ sectionIds: sections.map((s) => s.sectionOfferingId) }));
  for (const run of runs) {
    await approveRun(approver, run.runId);
    const built = await buildCards(ctx, run.runId, {});
    if (built.failed.length) throw fail(`report cards failed: ${built.failed.map((f) => f.message).join(' ')}`);
  }
  const released = await release(ctx, first.examId, { sectionIds: sections.map((s) => s.sectionOfferingId) }, `seed-release-${first.examId}`);
  if (released.examStatus !== 'RELEASED') throw fail(`Unit Test 1 is ${released.examStatus}, not released.`);

  // Unit Test 2: the first school day a week or more from today.
  let date = addDays(today, 7);
  while (!schoolDays.includes(weekdayOf(date))) date = addDays(date, 1);
  const exam = await createExam(ctx, createExamSchema.parse({ ...scope, name: 'Unit Test 2', type: 'UNIT_TEST', classOfferingIds: [class8], subjectIds: [maths], startDate: date, endDate: date, marksDueDate: addDays(date, 7), layoutId: layout.layoutId, instructions: 'Bring your own pens and geometry box. Reach the room 10 minutes early.' }));

  const students = await confirmLists(exam.examId);
  const rooms = await homeRooms(date);
  await placeAndPublish(exam.examId, date, rooms);

  const slot = { date, startTime: '09:00' };
  await fillSeats(ctx, exam.examId, fillSeatsSchema.parse(slot));
  const codes = ['FAC-001', 'FAC-002', 'FAC-004'];
  const invigilators = await Employee.find({ tenantId: ctx.tenantId, employeeCode: { $in: codes } }).lean<{ _id: string; employeeCode: string }[]>();
  for (const [i, roomId] of rooms.entries()) {
    const employee = invigilators.find((e) => e.employeeCode === codes[i % codes.length]);
    if (!employee) throw fail(`${codes[i % codes.length]} is missing.`);
    await addDuty(ctx, exam.examId, createExamDutySchema.parse({ ...slot, physicalSpaceId: roomId, employeeId: employee._id }));
  }
  await releaseHallTickets(ctx, exam.examId);
  return { classes: classIds.length, students, date, released: released.students };
}
