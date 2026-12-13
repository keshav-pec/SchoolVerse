import type { ClientSession } from 'mongoose';
import { examBundlePermissions, type ExamBundle, type ExamStatus } from '@shared';
import { registerPermissionProvider } from '../../platform/rbac/permission-providers';
import { registerAcademicDependency } from '../academic/dependencies';
import { registerLocationDependency } from '../dependencies/registry';
import { registerSpaceDependency } from '../spaces/dependencies';
import { Exam, ExamCandidate, ExamGrant, ExamSitting } from './models';

let registered = false;

/** An exam still being planned or marked. Released, closed and cancelled exams are history. */
const UNFINISHED: ExamStatus[] = ['DRAFT', 'PLANNED', 'OPEN', 'RESULTS'];
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

async function liveExamIds(tenantId: string, where: Record<string, unknown>, session?: ClientSession) {
  const rows = await Exam.find({ tenantId, ...where, status: { $ne: 'CANCELLED' } }).select('_id').session(session ?? null).lean<{ _id: string }[]>();
  return rows.map((r) => r._id);
}

/**
 * Module 10 on the registries the earlier modules built:
 *   - the Exam Office and Exam Approver bundles add permissions to a Staff or Faculty login (read from the database on every request)
 *   - a campus with unfinished exams cannot be archived, and any exam at all locks its code
 *   - a session with unfinished exams cannot be closed; a campus, class, section or subject used by an exam cannot be removed from it
 *   - a room used by an exam paper shows up in the room's dependency list
 */
export function registerExamDependencies() {
  if (registered) return;
  registered = true;

  registerPermissionProvider('exams', async (user) => {
    if (user.role !== 'STAFF' && user.role !== 'FACULTY') return [];
    const grant = await ExamGrant.findOne({ tenantId: user.tenantId, userId: user._id }).select('bundles').lean<{ bundles: ExamBundle[] }>();
    return grant ? examBundlePermissions(grant.bundles) : [];
  });

  registerLocationDependency({
    key: 'exams',
    label: 'Exams',
    message: (n) => `${n} ${plural(n, 'exam is', 'exams are')} still being planned or marked at this location. Finish or cancel ${plural(n, 'it', 'them')} first.`,
    countActive: ({ tenantId, locationId, session }) => Exam.countDocuments({ tenantId, locationId, status: { $in: UNFINISHED } }).session(session ?? null),
    countAny: ({ tenantId, locationId, session }) => Exam.countDocuments({ tenantId, locationId }).session(session ?? null),
  });

  registerAcademicDependency({
    key: 'exams',
    label: 'Exams',
    entityTypes: ['academic_session', 'session_location', 'class_offering', 'section_offering', 'subject_offering'],
    message: (n) => `${n} ${plural(n, 'exam uses', 'exams use')} this. Finish or cancel ${plural(n, 'it', 'them')} first.`,
    async count({ tenantId, academicSessionId, entityType, entityId, session }) {
      const base = { tenantId, academicSessionId };
      if (entityType === 'academic_session') return Exam.countDocuments({ ...base, status: { $in: UNFINISHED } }).session(session ?? null);
      if (entityType === 'session_location') return Exam.countDocuments({ ...base, locationId: entityId, status: { $ne: 'CANCELLED' } }).session(session ?? null);
      if (entityType === 'class_offering') return Exam.countDocuments({ ...base, classOfferingIds: entityId, status: { $ne: 'CANCELLED' } }).session(session ?? null);
      const examIds = await liveExamIds(tenantId, { academicSessionId }, session);
      if (examIds.length === 0) return 0;
      if (entityType === 'section_offering') return (await ExamCandidate.distinct('examId', { tenantId, examId: { $in: examIds }, sectionOfferingId: entityId }).session(session ?? null)).length;
      return (await ExamSitting.distinct('examId', { tenantId, examId: { $in: examIds }, subjectOfferingId: entityId }).session(session ?? null)).length;
    },
  });

  registerSpaceDependency({
    key: 'exams.papers',
    kind: 'EXAM',
    async find({ tenantId, physicalSpaceId, session }) {
      const sittings = await ExamSitting.find({ tenantId, roomIds: physicalSpaceId }).select('examId').session(session ?? null).lean<{ examId: string }[]>();
      if (sittings.length === 0) return [];
      const exams = await Exam.find({ tenantId, _id: { $in: [...new Set(sittings.map((s) => s.examId))] }, status: { $in: UNFINISHED } }).select('name').session(session ?? null).lean<{ _id: string; name: string }[]>();
      return exams.map((e) => ({ kind: 'EXAM' as const, label: `Exam papers of ${e.name} are planned in this room.`, count: sittings.filter((s) => s.examId === e._id).length }));
    },
    async hasHistory({ tenantId, physicalSpaceId, session }) {
      return Boolean(await ExamSitting.exists({ tenantId, roomIds: physicalSpaceId }).session(session ?? null));
    },
  });
}
