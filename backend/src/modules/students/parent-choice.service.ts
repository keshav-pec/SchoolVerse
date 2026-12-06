import type { ParentChoiceGroupDTO, ParentSubjectChoiceDTO } from '@shared';
import { AppError } from '../../core/errors';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { todayFor } from '../staff/status';
import { hydrateStudents } from './directory';
import { loadStudent } from './guards';
import { assertParentCanAccess, assertParentRole } from './parent-access';
import { EXITED_STUDENT_STATUSES } from '@shared';
import { checkCurrentSelection, liveSubjectRows, loadClassRules, saveSelection, undecidedGroups } from './subject.service';

/**
 * A parent picks the child's subjects where the class has a choice (Hindi or Punjabi, an optional subject), ahead of the year.
 * The same Module 2 rules as the office use: the parent only ever chooses inside the class's choice groups; always-taken subjects
 * and anything else the child already has stay as they are.
 */

async function load(ctx: ServiceContext, studentId: string) {
  assertParentRole(ctx);
  await assertParentCanAccess(ctx, studentId, 'ACADEMICS');
  const student = await loadStudent(ctx, studentId);
  const today = await todayFor(ctx);
  const h = await hydrateStudents(ctx, [student], { today });
  const placement = h.placements.get(studentId);
  const enrollment = placement?.enrollment && placement.enrollment.state === 'OPEN' ? placement.enrollment : null;
  return { student, today, enrollment, className: placement?.enrollment ? h.classes.get(placement.enrollment.classOfferingId)?.displayName ?? null : null };
}

/** Does this child still have a choice to make? Cheap enough for the child switcher. */
export async function hasPendingChoice(ctx: ServiceContext, enrollment: Parameters<typeof checkCurrentSelection>[1], today: string): Promise<boolean> {
  return undecidedGroups(await checkCurrentSelection(ctx, enrollment, today)).length > 0;
}

export async function getChoice(ctx: ServiceContext, studentId: string): Promise<ParentSubjectChoiceDTO> {
  const { student, today, enrollment, className } = await load(ctx, studentId);
  const empty: ParentSubjectChoiceDTO = { studentId, className, startsOn: null, pending: false, canEdit: false, groups: [], fixedSubjects: [] };
  if (!enrollment) return empty;

  const [rules, live, selection] = await Promise.all([loadClassRules(ctx, enrollment.classOfferingId), liveSubjectRows(ctx, enrollment._id, today), checkCurrentSelection(ctx, enrollment, today)]);
  const liveIds = new Set(live.map((r) => r.subjectOfferingId));
  const checkOf = new Map(selection.groups.map((g) => [g.choiceGroupId, g]));
  const groups: ParentChoiceGroupDTO[] = rules.check.groups
    .filter((g) => g.active && g.ruleType !== 'REQUIRED_ALL')
    .map((g) => {
      const status = checkOf.get(g.id);
      const activeIds = new Set(rules.check.offerings.filter((o) => o.active).map((o) => o.id));
      const ids = g.subjectOfferingIds.filter((id) => activeIds.has(id));
      return {
        choiceGroupId: g.id,
        name: g.name,
        summary: status?.summary ?? g.name,
        min: g.min,
        max: g.max,
        options: ids.map((id) => ({ subjectOfferingId: id, subjectName: rules.subjectName.get(id) ?? 'Subject' })),
        pickedIds: ids.filter((id) => liveIds.has(id)),
        satisfied: status?.satisfied ?? false,
      };
    })
    .filter((g) => g.options.length > 0);
  const inGroup = new Set(groups.flatMap((g) => g.options.map((o) => o.subjectOfferingId)));
  const pending = undecidedGroups(selection).length > 0;
  const writable = !EXITED_STUDENT_STATUSES.includes(student.status);
  return {
    studentId,
    className,
    startsOn: enrollment.effectiveFrom,
    pending,
    canEdit: writable && groups.length > 0 && (pending || enrollment.effectiveFrom > today),
    groups,
    fixedSubjects: rules.check.offerings.filter((o) => o.active && !inGroup.has(o.id) && (liveIds.has(o.id) || selection.mandatoryOfferingIds.includes(o.id))).map((o) => o.name),
  };
}

export async function saveChoice(ctx: ServiceContext, studentId: string, subjectOfferingIds: string[]): Promise<ParentSubjectChoiceDTO> {
  const current = await getChoice(ctx, studentId);
  if (!current.canEdit) throw new AppError('FORBIDDEN', 'The choice is closed. Please ask the school to change it.');
  const { today, enrollment } = await load(ctx, studentId);
  const choiceIds = new Set(current.groups.flatMap((g) => g.options.map((o) => o.subjectOfferingId)));
  const picks = [...new Set(subjectOfferingIds)];
  const stray = picks.filter((id) => !choiceIds.has(id));
  if (stray.length > 0) throw AppError.validation({ subjectOfferingIds: 'Choose only from the subjects shown.' });
  // Everything outside the choices stays as it is; only the choices change.
  const live = await liveSubjectRows(ctx, enrollment!._id, today);
  const keep = live.map((r) => r.subjectOfferingId).filter((id) => !choiceIds.has(id));
  await saveSelection(ctx, enrollment!._id, [...keep, ...picks], 'PARENT_SELECTED');
  return getChoice(ctx, studentId);
}
