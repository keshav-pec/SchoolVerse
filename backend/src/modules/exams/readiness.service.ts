import { EXAM_TYPES_WITHOUT_ROOMS, type ExamReadinessDTO, type ExamReadinessItemDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { employeeService } from '../staff/employee-contract';
import { slotKeyOf } from './clash';
import { campusAndSession } from './context';
import { dateSheetFor } from './datesheet.service';
import { ExamDuty, ExamGrant, ExamLayout, ExamRules, ExamSeat, type ExamRulesDoc } from './models';
import { examPlan, listHash, liveList, loadExam } from './plan';
import { checkRules, hasErrors } from './rules.check';
import { rulesFacts } from './rules.service';

/** What is still missing, in words, each with a link to fix it. BLOCKERs stop the next step; WARNINGs are worth a look. */

const item = (key: string, ok: boolean, severity: 'BLOCKER' | 'WARNING', message: string, fix: { label: string; to: string } | null): ExamReadinessItemDTO => ({ key, ok, severity, message, fix: ok ? null : fix });
const done = (items: ExamReadinessItemDTO[]): ExamReadinessDTO => ({ ready: items.every((i) => i.ok || i.severity === 'WARNING'), items });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Before any exam: rules in use, a layout, and a second person who can approve. */
export async function campusReadiness(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<ExamReadinessDTO> {
  await campusAndSession(ctx, locationId, academicSessionId);
  const rules = await ExamRules.find({ tenantId: ctx.tenantId, locationId, academicSessionId, status: { $in: ['ACTIVE', 'PENDING_APPROVAL', 'APPROVED'] } }).lean<ExamRulesDoc[]>();
  const active = rules.find((r) => r.status === 'ACTIVE') ?? null;
  const waiting = rules.find((r) => r.status !== 'ACTIVE') ?? null;
  const facts = await rulesFacts(ctx, locationId, academicSessionId);
  const items: ExamReadinessItemDTO[] = [];
  items.push(
    item('RULES', Boolean(active), 'BLOCKER', active ? `Exam Rules version ${active.versionNumber} is in use.` : waiting?.status === 'PENDING_APPROVAL' ? 'The Exam Rules are waiting for approval.' : waiting?.status === 'APPROVED' ? 'The Exam Rules are approved. Put them in use.' : 'No Exam Rules are in use yet. Pick a starter and send it for approval.', { label: 'Go To Exam Rules', to: '/exams/rules' }),
  );
  if (active) {
    const problems = checkRules(active.content, facts);
    const noParts = problems.filter((p) => p.code === 'NO_PARTS');
    items.push(item('RULES_PROBLEMS', !hasErrors(problems), 'BLOCKER', hasErrors(problems) ? (noParts.length ? `${plural(noParts.length, 'subject')} in the Exam Rules ${noParts.length === 1 ? 'has' : 'have'} no parts.` : problems.find((p) => p.severity === 'ERROR')!.message) : 'Every subject in the rules has its parts.', { label: 'Fix Exam Rules', to: '/exams/rules' }));
    items.push(item('RULES_CHECKED', Boolean(active.content.checkedBy), 'WARNING', active.content.checkedBy ? `Checked by ${active.content.checkedBy}.` : 'The rules in use are an example. Check them with your board and fill in Checked By.', { label: 'Go To Exam Rules', to: '/exams/rules' }));
    const covered = active.content.classes.flatMap((g) => g.classOfferingIds.map((id) => ({ id, group: g })));
    const missing = covered.flatMap(({ id, group }) => [...(facts.subjectsOfClass.get(id) ?? [])].filter((s) => !group.subjects.some((x) => x.subjectId === s)).map((s) => `${facts.classNames.get(id)} ${facts.subjectNames.get(s)}`));
    items.push(item('SUBJECTS', missing.length === 0, 'WARNING', missing.length === 0 ? 'Every subject of these classes has exam rules.' : `${plural(missing.length, 'subject')} taught here ${missing.length === 1 ? 'has' : 'have'} no exam rules: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ' …' : ''}.`, { label: 'Go To Exam Rules', to: '/exams/rules' }));
  }
  const layouts = await ExamLayout.countDocuments({ tenantId: ctx.tenantId, locationId, academicSessionId, status: 'APPROVED' });
  items.push(item('LAYOUT', layouts > 0, 'BLOCKER', layouts > 0 ? `${plural(layouts, 'report card layout')} approved.` : 'No report card layout is approved yet.', { label: 'Go To Report Card Layout', to: '/exams/rules?tab=layout' }));
  const approvers = await approverCount(ctx, locationId);
  items.push(item('APPROVER', approvers >= 2, 'BLOCKER', approvers >= 2 ? `${approvers} people can approve exam work.` : 'Only one person can approve exam work, and nobody may approve their own. Give someone the Exam Approver job.', { label: 'Go To Exam Access', to: '/exams/access' }));
  return done(items);
}

/** School Admins plus Exam Approvers who reach this campus. */
async function approverCount(ctx: ServiceContext, locationId: string): Promise<number> {
  const admins = await User.find({ tenantId: ctx.tenantId, role: 'SCHOOL_ADMIN', status: 'ACTIVE' }).select('_id').lean<{ _id: string }[]>();
  const grants = await ExamGrant.find({ tenantId: ctx.tenantId, bundles: 'EXAM_APPROVER' }).select('userId locationIds').lean<{ userId: string; locationIds: string[] | null }[]>();
  const active = new Set((await User.find({ tenantId: ctx.tenantId, _id: { $in: grants.map((g) => g.userId) }, status: 'ACTIVE' }).select('_id').lean<{ _id: string }[]>()).map((u) => u._id));
  return new Set([...admins.map((a) => a._id), ...grants.filter((g) => active.has(g.userId) && (!g.locationIds || g.locationIds.includes(locationId))).map((g) => g.userId)]).size;
}

/** One exam: student lists, the date sheet, rooms, seats, duties and hall tickets. Rooms are not needed for classwork. */
export async function examReadiness(ctx: ServiceContext, examId: string): Promise<ExamReadinessDTO> {
  const exam = await loadExam(ctx, examId);
  const plan = await examPlan(ctx, exam);
  const step = (s: string) => ({ label: 'Fix', to: `/exams/${examId}?step=${s}` });
  const items: ExamReadinessItemDTO[] = [];
  const needsRooms = !EXAM_TYPES_WITHOUT_ROOMS.includes(exam.type);

  items.push(item('LAYOUT', Boolean(exam.layoutId), 'WARNING', exam.layoutId ? 'A report card layout is chosen.' : 'No report card layout is chosen yet. It is needed before results.', { label: 'Choose Layout', to: `/exams/${examId}?step=details` }));

  const confirmed = new Map(exam.sectionLists.map((l) => [l.sectionOfferingId, l]));
  const open = plan.sections.filter((s) => !confirmed.has(s.sectionOfferingId));
  items.push(item('STUDENT_LISTS', open.length === 0, 'BLOCKER', open.length === 0 ? 'Every student list is confirmed.' : `${plural(open.length, 'section')} still ${open.length === 1 ? 'needs' : 'need'} the student list confirmed: ${open.map((s) => s.label).join(', ')}.`, step('students')));
  const changed: string[] = [];
  for (const s of plan.sections.filter((x) => confirmed.has(x.sectionOfferingId))) if (listHash(await liveList(ctx, exam, plan, s)) !== confirmed.get(s.sectionOfferingId)!.rosterHash) changed.push(s.label);
  if (changed.length) items.push(item('LIST_CHANGED', false, 'WARNING', `The student list changed in ${changed.join(', ')}. Check it and press Accept Change.`, step('students')));

  const sheet = await dateSheetFor(ctx, exam);
  const noDate = sheet.sittings.filter((s) => !s.date || !s.startTime);
  const noRoom = needsRooms ? sheet.sittings.filter((s) => s.roomIds.length === 0) : [];
  items.push(item('PAPERS_DATES', noDate.length === 0 && sheet.sittings.length > 0, 'BLOCKER', sheet.sittings.length === 0 ? 'This exam has no papers. Check its subjects and the Exam Rules.' : noDate.length === 0 ? 'Every paper has a date and time.' : `${plural(noDate.length, 'paper')} ${noDate.length === 1 ? 'has' : 'have'} no date yet.`, step('date-sheet')));
  if (needsRooms) items.push(item('PAPERS_ROOMS', noRoom.length === 0, 'BLOCKER', noRoom.length === 0 ? 'Every paper has a room.' : `${plural(noRoom.length, 'paper')} ${noRoom.length === 1 ? 'has' : 'have'} no room yet.`, step('date-sheet')));
  const clashes = sheet.hard.filter((c) => c.code !== 'NO_DATE' && c.code !== 'NO_ROOM');
  items.push(item('CLASHES', clashes.length === 0, 'BLOCKER', clashes.length === 0 ? 'No clashes on the date sheet.' : `${plural(clashes.length, 'clash', 'clashes')} on the date sheet. ${clashes[0]!.message}`, step('date-sheet')));
  items.push(item('DATE_SHEET', exam.publishedVersion !== null && !exam.changedSincePublish, exam.publishedVersion === null ? 'BLOCKER' : 'WARNING', exam.publishedVersion === null ? 'The date sheet is not published yet.' : exam.changedSincePublish ? 'The date sheet changed since it was published. Publish it again so parents see the new dates.' : `Date sheet version ${exam.publishedVersion} is published.`, step('date-sheet')));

  // Every section × subject needs someone to enter marks (Module 3's subject teacher).
  const noTeacher: string[] = [];
  for (const s of plan.sections) {
    const teachers = await employeeService.listFacultyForSection(ctx, s.sectionOfferingId, { onDate: exam.startDate });
    for (const subject of plan.classes.get(s.classOfferingId)?.subjects ?? []) if (!teachers.some((t) => t.assignmentType === 'SUBJECT_FACULTY' && t.subjectOfferingId === subject.subjectOfferingId)) noTeacher.push(`${s.label} ${subject.name}`);
  }
  items.push(item('SUBJECT_TEACHERS', noTeacher.length === 0, 'WARNING', noTeacher.length === 0 ? 'Every subject has a subject teacher to enter marks.' : `${plural(noTeacher.length, 'class subject')} ${noTeacher.length === 1 ? 'has' : 'have'} no subject teacher to enter marks: ${noTeacher.slice(0, 4).join(', ')}${noTeacher.length > 4 ? ' …' : ''}.`, { label: 'Go To People', to: '/people' }));

  if (needsRooms && sheet.sittings.length && noDate.length === 0 && noRoom.length === 0) {
    const slots = new Map<string, typeof sheet.sittings>();
    for (const s of sheet.sittings) {
      const key = slotKeyOf(s.date!, Number(s.startTime!.slice(0, 2)) * 60 + Number(s.startTime!.slice(3)));
      (slots.get(key) ?? slots.set(key, []).get(key)!).push(s);
    }
    const [seats, duties] = await Promise.all([ExamSeat.find({ tenantId: ctx.tenantId, examId }).select('slotKey').lean<{ slotKey: string }[]>(), ExamDuty.find({ tenantId: ctx.tenantId, examId }).select('slotKey physicalSpaceId').lean<{ slotKey: string; physicalSpaceId: string }[]>()]);
    let unseated = 0;
    let unwatched = 0;
    for (const [key, group] of slots) {
      // A student sits one paper per slot, so the students of a slot are the sum of its papers.
      unseated += Math.max(0, group.reduce((n, s) => n + s.students, 0) - seats.filter((x) => x.slotKey === key).length);
      unwatched += new Set(group.flatMap((s) => s.roomIds)).size - new Set(duties.filter((d) => d.slotKey === key).map((d) => d.physicalSpaceId)).size;
    }
    items.push(item('SEATING', unseated === 0, 'WARNING', unseated === 0 ? 'Every student has a seat.' : `${plural(unseated, 'student')} ${unseated === 1 ? 'has' : 'have'} no seat yet.`, step('rooms')));
    items.push(item('DUTIES', unwatched <= 0, 'WARNING', unwatched <= 0 ? 'Every room has an invigilator.' : `${plural(unwatched, 'room')} ${unwatched === 1 ? 'has' : 'have'} no invigilator yet.`, step('rooms')));
  }
  if (exam.publishedVersion !== null) items.push(item('HALL_TICKETS', Boolean(exam.hallTicketsReleasedAt), 'WARNING', exam.hallTicketsReleasedAt ? 'Hall tickets are released to parents.' : 'Hall tickets are not released to parents yet.', step('hall-tickets')));
  return done(items);
}
