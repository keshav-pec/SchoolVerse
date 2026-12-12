import { createHash } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import type { RosterBadge, RosterStudentDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { StudentEnrollment, StudentSectionAssignment } from '../students/student.models';
import { timetableService } from '../timetable/schedule/effective.service';
import { LeaveRequest, type RosterRow } from './models';
import { sectionFacts, studentNames } from './names';

/**
 * Who is in a register on a date. Worked out live from Module 4: a section placement running on that date inside an enrollment open on
 * that date. A Teaching Group lesson takes the group's members who sit in its sections. A student who joins today is not on earlier days.
 */

export interface RosterEntry extends RosterRow {
  placementFrom: string;
}

const onDate = (date: string) => ({ effectiveFrom: { $lte: date }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: date } }] });

export async function rosterFor(ctx: ServiceContext, target: { sectionOfferingIds: string[]; teachingGroupId: string | null; date: string }, db?: ClientSession): Promise<RosterEntry[]> {
  if (target.sectionOfferingIds.length === 0) return [];
  const placements = await StudentSectionAssignment.find({ tenantId: ctx.tenantId, sectionId: { $in: target.sectionOfferingIds }, cancelledAt: null, ...onDate(target.date) })
    .select('studentId enrollmentId sectionId rollNumber effectiveFrom')
    .session(db ?? null)
    .lean<{ studentId: string; enrollmentId: string; sectionId: string; rollNumber: string | null; effectiveFrom: string }[]>();
  if (placements.length === 0) return [];
  const open = new Set(
    (await StudentEnrollment.find({ tenantId: ctx.tenantId, _id: { $in: placements.map((p) => p.enrollmentId) }, state: { $ne: 'CANCELLED' }, ...onDate(target.date) }).select('_id').session(db ?? null).lean<{ _id: string }[]>()).map((e) => e._id),
  );
  let rows = placements.filter((p) => open.has(p.enrollmentId));
  if (target.teachingGroupId) {
    const members = new Set(await timetableService.getGroupMembers(ctx, target.teachingGroupId));
    rows = rows.filter((p) => members.has(p.studentId));
  }
  const seen = new Set<string>();
  return rows
    .filter((p) => (seen.has(p.studentId) ? false : (seen.add(p.studentId), true)))
    .map((p) => ({ studentId: p.studentId, sectionOfferingId: p.sectionId, rollNumber: p.rollNumber ?? null, placementFrom: p.effectiveFrom }));
}

/** A short fingerprint of who is on the roster. A submit built on another roster is refused (`ROSTER_CHANGED`). */
export const rosterHashOf = (studentIds: string[]) => createHash('sha256').update([...studentIds].sort().join('|')).digest('hex').slice(0, 16);

const byRoll = (a: RosterStudentDTO, b: RosterStudentDTO) => {
  if (a.rollNumber && b.rollNumber) return a.rollNumber.localeCompare(b.rollNumber, 'en', { numeric: true }) || a.fullName.localeCompare(b.fullName);
  if (a.rollNumber || b.rollNumber) return a.rollNumber ? -1 : 1;
  return a.fullName.localeCompare(b.fullName, 'en', { sensitivity: 'base' });
};

/** Students on approved leave on a date (Part 3 fills the requests). */
export async function onLeave(ctx: ServiceContext, studentIds: string[], date: string): Promise<Set<string>> {
  if (studentIds.length === 0) return new Set();
  const rows = await LeaveRequest.find({ tenantId: ctx.tenantId, studentId: { $in: studentIds }, approvedDates: date, status: { $in: ['APPROVED', 'PARTLY_APPROVED'] } }).select('studentId').lean<{ studentId: string }[]>();
  return new Set(rows.map((r) => r.studentId));
}

/** Names, section labels and badges for the screen, ordered by roll number. */
export async function rosterDTO(ctx: ServiceContext, rows: (RosterRow & { placementFrom?: string })[], date: string, sessionStart: string): Promise<RosterStudentDTO[]> {
  const ids = rows.map((r) => r.studentId);
  const [names, sections, leave] = await Promise.all([studentNames(ctx, ids), sectionFacts(ctx, rows.map((r) => r.sectionOfferingId)), onLeave(ctx, ids, date)]);
  return rows
    .map((r): RosterStudentDTO => {
      const badges: RosterBadge[] = [];
      if (r.placementFrom === date && date !== sessionStart) badges.push('NEW_TODAY');
      if (leave.has(r.studentId)) badges.push('ON_LEAVE');
      return { studentId: r.studentId, fullName: names.get(r.studentId) ?? 'Student', rollNumber: r.rollNumber, sectionOfferingId: r.sectionOfferingId, sectionLabel: sections.get(r.sectionOfferingId)?.label ?? '', badges };
    })
    .sort(byRoll);
}
