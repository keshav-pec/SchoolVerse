import { attendanceBundlePermissions, type AttendanceBundle } from '@shared';
import { registerPermissionProvider } from '../../platform/rbac/permission-providers';
import { registerAcademicDependency } from '../academic/dependencies';
import { AttendanceGrant, AttendanceRegister } from './models';

let registered = false;

/**
 * Module 9 on the registries the earlier modules built:
 *   - the Attendance Clerk bundle adds permissions to a Staff or Faculty login (read from the database on every request)
 *   - a section, class or subject with attendance taken cannot be removed from a running session, nor a campus taken out of it
 *   - a session with unfinished attendance drafts cannot be closed until they are submitted or cleared
 */
export function registerAttendanceDependencies() {
  if (registered) return;
  registered = true;

  registerPermissionProvider('attendance', async (user) => {
    if (user.role !== 'STAFF' && user.role !== 'FACULTY') return [];
    const grant = await AttendanceGrant.findOne({ tenantId: user.tenantId, userId: user._id }).select('bundles').lean<{ bundles: AttendanceBundle[] }>();
    return grant ? attendanceBundlePermissions(grant.bundles) : [];
  });

  registerAcademicDependency({
    key: 'attendance.registers',
    label: 'Attendance registers',
    entityTypes: ['academic_session', 'session_location', 'class_offering', 'section_offering', 'subject_offering'],
    message: (n) => `Attendance was taken ${n} time${n === 1 ? '' : 's'} here. Attendance history is kept, so this cannot be removed.`,
    async count({ tenantId, academicSessionId, entityType, entityId, session }) {
      const base = { tenantId, academicSessionId };
      const where: Record<string, unknown> =
        entityType === 'academic_session'
          ? // Closing a session: only unfinished drafts with saved work hold it up.
            { ...base, status: 'DRAFT', draftSavedAt: { $ne: null } }
          : entityType === 'session_location'
            ? { ...base, locationId: entityId, status: { $ne: 'DRAFT' } }
            : entityType === 'class_offering'
              ? { ...base, classOfferingId: entityId, status: { $ne: 'DRAFT' } }
              : entityType === 'section_offering'
                ? { ...base, sectionOfferingIds: entityId, status: { $ne: 'DRAFT' } }
                : { ...base, subjectOfferingId: entityId, status: { $ne: 'DRAFT' } };
      return AttendanceRegister.countDocuments(where).session(session ?? null);
    },
  });
}
