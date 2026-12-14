/**
 * Seeds two isolated demo tenants with one user per role, a School Master each, and the
 * PRD §19 standard location dataset (Mohali MOH primary/active, Chandigarh CHD active,
 * Panchkula PKL draft) for Greenfield. Greenfield's setup is completed; Riverside's is left mid-wizard.
 * Idempotent: re-running removes the previous demo data for these tenants first.
 *
 * Two flavours:
 *  - `npm run seed` loads the **clean** demo: a school that is running smoothly, so the admin sees almost no alerts. Panchkula is
 *    archived, every section has a Home Classroom, every student has a fee plan and their documents, payments are checked, and the
 *    finished months are closed.
 *  - `seedDemo()` with no options (the backend tests and the Playwright e2e server) keeps the deliberate exceptions they check:
 *    drafts, a pending change request, a leaver, plan clashes, unmatched bank lines and so on.
 *
 *   npm run seed
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createIdentifierSchema, createLocationSchema, createSchoolSchema, permissionsFor, type Role } from '@shared';
import { env } from '../config/env';
import { connectDatabase, disconnectDatabase } from '../db/connection';
import { AuditEvent } from '../modules/audit/audit.model';
import { seedAcademicDemo } from '../modules/academic/academic.seed';
import { seedReferenceData, seedStarterSubjects } from '../modules/academic/reference.seed';
import { AcademicAssignment, LocationAssignment, Responsibility } from '../modules/staff/assignment.models';
import { Employee } from '../modules/staff/employee.model';
import { Department, Designation } from '../modules/staff/master.model';
import { Person } from '../modules/staff/person.model';
import { seedStaffDemo } from '../modules/staff/staff.seed';
import { seedFinanceDemo, wipeFinanceTenant } from '../modules/finance/finance.seed';
import { seedSpacesDemo } from '../modules/spaces/spaces.seed';
import { seedTimetableDemo } from '../modules/timetable/timetable.seed';
import { seedAttendanceDemo } from '../modules/attendance/attendance.seed';
import * as attendanceModels from '../modules/attendance/models';
import { seedExamsDemo } from '../modules/exams/exams.seed';
import { EXAM_MODELS } from '../modules/exams/models';
import { Building, Floor, OutboxEvent, PhysicalSpace, SpaceAvailabilityBlock, SpaceChangeLog, SpaceImport, SpaceImportRow, SpaceType } from '../modules/spaces/space.models';
import { seedStudentsDemo } from '../modules/students/students.seed';
import { seedStudentLifecycleDemo } from '../modules/students/students.lifecycle.seed';
import { StudentChangeRequest, StudentCounter, StudentDocument, StudentExport, StudentImport, StudentImportRow, StudentTransferCertificate } from '../modules/students/records.models';
import {
  AdmissionNumberSettings,
  Student,
  StudentAdmission,
  StudentEnrollment,
  StudentExternalId,
  StudentGuardianLink,
  StudentSectionAssignment,
  StudentSubjectEnrollment,
  StudentTransferEvent,
} from '../modules/students/student.models';
import { AccountToken } from '../platform/identity/account-token.model';
import { DevOutbox } from '../platform/identity/notifier';
import { privateStorage } from '../platform/identity/private-storage';
import { RestrictedPersonData } from '../platform/identity/restricted-data.model';
import { SecurityEvent } from '../platform/identity/security-event.model';
import { EmployeeDocument, ProfileChangeRequest, StaffExport } from '../modules/staff/identity.models';
import { LocationReference } from '../modules/dependencies/simulated-references';
import { ClassOffering, SectionOffering, SubjectOffering } from '../modules/academic/offering.model';
import { AcademicProgramme, SubjectChoiceConstraint, SubjectChoiceGroup } from '../modules/academic/rules.model';
import { BoardRuleVersion, EducationBoard } from '../modules/academic/reference.model';
import { AcademicSession, AcademicTerm } from '../modules/academic/session.model';
import { BoardSubjectDefinition, Subject } from '../modules/academic/subject.model';
import { Location } from '../modules/locations/location.model';
import { changeLocationStatus, createLocation } from '../modules/locations/location.service';
import { SchoolIdentifier } from '../modules/school/school-identifier.model';
import { School } from '../modules/school/school.model';
import { createIdentifier, createSchool } from '../modules/school/school.service';
import { completeSetup, saveSetupProgress } from '../modules/setup/setup.service';
import type { ServiceContext } from '../platform/rbac/tenant-context';
import { hashPassword } from '../platform/auth/password';
import { Session } from '../platform/auth/session.model';
import { UserLocationAccess } from '../platform/rbac/user-location-access.model';
import { Tenant } from '../platform/tenants/tenant.model';
import { User } from '../platform/users/user.model';

export const DEMO_PASSWORD = 'Welcome@123';

interface DemoTenant {
  slug: string;
  name: string;
  users: { email: string; fullName: string; role: Role }[];
  school: Record<string, unknown>;
  identifiers?: Record<string, unknown>[];
  /** `true` = first-time setup already finished; otherwise the admin is sent to the wizard (resuming at `resumeStep`). */
  setupComplete: boolean;
  resumeStep?: number;
  locations: Record<string, unknown>[];
}

const DEMO_TENANTS: DemoTenant[] = [
  {
    slug: 'greenfield-public-school',
    name: 'Greenfield Public School',
    school: {
      schoolCode: 'GPS',
      legalName: 'Greenfield Educational Society',
      displayName: 'Greenfield Public School',
      shortName: 'GPS',
      primaryEmail: 'office@greenfield.demo',
      primaryPhone: '+91 98140 11000',
      websiteUrl: 'greenfield.demo',
    },
    setupComplete: true,
    identifiers: [
      { identifierType: 'Affiliation Number', identifierValue: '1630457', issuingAuthority: 'CBSE', issueDate: '2012-04-01' },
      { identifierType: 'UDISE+ Code', identifierValue: '03200101203', issuingAuthority: 'Ministry of Education' },
    ],
    // PRD §19 standard seed dataset.
    locations: [
      {
        displayName: 'Mohali Campus',
        locationCode: 'MOH',
        locationType: 'MAIN_CAMPUS',
        intent: 'ACTIVE',
        openingDate: '2012-04-01',
        phone: '+91 98140 11001',
        email: 'mohali@greenfield.demo',
        address: { line1: 'Plot 12, Sector 70', city: 'Mohali', district: 'SAS Nagar', state: 'Punjab', postalCode: '160071', country: 'IN' },
        latitude: 30.7046,
        longitude: 76.7179,
      },
      {
        displayName: 'Chandigarh Campus',
        locationCode: 'CHD',
        locationType: 'BRANCH_CAMPUS',
        intent: 'ACTIVE',
        openingDate: '2018-04-01',
        phone: '+91 98140 11002',
        email: 'chandigarh@greenfield.demo',
        address: { line1: 'SCO 45, Sector 17-C', city: 'Chandigarh', state: 'Chandigarh', postalCode: '160017', country: 'IN' },
      },
      {
        displayName: 'Panchkula Campus',
        locationCode: 'PKL',
        locationType: 'BRANCH_CAMPUS',
        intent: 'DRAFT',
        address: { city: 'Panchkula', state: 'Haryana', country: 'IN' },
        notes: 'Opening planned for the 2027-28 session.',
      },
    ],
    users: [
      { email: 'admin@greenfield.demo', fullName: 'Aarav Mehta', role: 'SCHOOL_ADMIN' },
      { email: 'faculty@greenfield.demo', fullName: 'Priya Sharma', role: 'FACULTY' },
      { email: 'staff@greenfield.demo', fullName: 'Rohan Gill', role: 'STAFF' },
      { email: 'parent@greenfield.demo', fullName: 'Simran Kaur', role: 'PARENT' },
      // Finance job bundles (Module 7): Staff logins, not new roles.
      { email: 'accounts@greenfield.demo', fullName: 'Gurpreet Kaur', role: 'STAFF' },
      { email: 'approver@greenfield.demo', fullName: 'Anita Kapoor', role: 'STAFF' },
    ],
  },
  {
    slug: 'riverside-academy',
    name: 'Riverside Academy',
    // Left mid-setup on purpose: signing in as this admin shows the wizard resuming at the Review step.
    setupComplete: false,
    resumeStep: 5,
    users: [{ email: 'admin@riverside.demo', fullName: 'Meera Iyer', role: 'SCHOOL_ADMIN' }],
    school: {
      schoolCode: 'RVA',
      legalName: 'Riverside Academy Trust',
      displayName: 'Riverside Academy',
      primaryEmail: 'hello@riverside.demo',
      primaryPhone: '+91 98450 22000',
    },
    locations: [
      {
        displayName: 'Bengaluru Campus',
        locationCode: 'MOH', // same code as Greenfield on purpose: codes are unique per school, not globally
        locationType: 'MAIN_CAMPUS',
        intent: 'ACTIVE',
        phone: '+91 98450 22001',
        address: { line1: '14 Lake View Road', city: 'Bengaluru', state: 'Karnataka', postalCode: '560001', country: 'IN' },
      },
    ],
  },
];

async function wipeTenant(tenantId: string) {
  // Private files first, while the rows that name them still exist.
  const [documents, exports, studentDocuments, studentExports] = await Promise.all([
    EmployeeDocument.find({ tenantId }).select('objectKey').lean(),
    StaffExport.find({ tenantId }).select('objectKey').lean(),
    StudentDocument.find({ tenantId }).select('objectKey').lean(),
    StudentExport.find({ tenantId }).select('objectKey').lean(),
  ]);
  await Promise.all([...documents, ...exports, ...studentDocuments, ...studentExports].map((row) => privateStorage.remove(row.objectKey)));
  // Audit events are append-only through Mongoose, so remove demo rows via the raw collection.
  await AuditEvent.collection.deleteMany({ tenantId });
  await wipeFinanceTenant(tenantId);
  await Promise.all([
    School.deleteMany({ tenantId }),
    SchoolIdentifier.deleteMany({ tenantId }),
    Location.deleteMany({ tenantId }),
    LocationReference.deleteMany({ tenantId }),
    User.deleteMany({ tenantId }),
    Session.deleteMany({ tenantId }),
    UserLocationAccess.deleteMany({ tenantId }),
    // Academic structure (Module 2)
    AcademicSession.deleteMany({ tenantId }),
    AcademicTerm.deleteMany({ tenantId }),
    ClassOffering.deleteMany({ tenantId }),
    SectionOffering.deleteMany({ tenantId }),
    SubjectOffering.deleteMany({ tenantId }),
    SubjectChoiceGroup.deleteMany({ tenantId }),
    SubjectChoiceConstraint.deleteMany({ tenantId }),
    AcademicProgramme.deleteMany({ tenantId }),
    Subject.deleteMany({ tenantId }),
    BoardSubjectDefinition.deleteMany({ tenantId }),
    EducationBoard.deleteMany({ tenantId }),
    BoardRuleVersion.deleteMany({ tenantId }),
    // Faculty & Staff (Module 3)
    Person.deleteMany({ tenantId }),
    Employee.deleteMany({ tenantId }),
    Department.deleteMany({ tenantId }),
    Designation.deleteMany({ tenantId }),
    LocationAssignment.deleteMany({ tenantId }),
    AcademicAssignment.deleteMany({ tenantId }),
    Responsibility.deleteMany({ tenantId }),
    SecurityEvent.deleteMany({ tenantId }),
    RestrictedPersonData.deleteMany({ tenantId }),
    EmployeeDocument.deleteMany({ tenantId }),
    ProfileChangeRequest.deleteMany({ tenantId }),
    StaffExport.deleteMany({ tenantId }),
    // Students and parents (Module 4)
    Student.deleteMany({ tenantId }),
    StudentAdmission.deleteMany({ tenantId }),
    AdmissionNumberSettings.deleteMany({ tenantId }),
    StudentExternalId.deleteMany({ tenantId }),
    StudentGuardianLink.deleteMany({ tenantId }),
    StudentEnrollment.deleteMany({ tenantId }),
    StudentSectionAssignment.deleteMany({ tenantId }),
    StudentSubjectEnrollment.deleteMany({ tenantId }),
    StudentTransferEvent.deleteMany({ tenantId }),
    StudentDocument.deleteMany({ tenantId }),
    StudentChangeRequest.deleteMany({ tenantId }),
    StudentTransferCertificate.deleteMany({ tenantId }),
    StudentImport.deleteMany({ tenantId }),
    StudentImportRow.deleteMany({ tenantId }),
    StudentExport.deleteMany({ tenantId }),
    StudentCounter.deleteMany({ tenantId }),
    // Buildings, floors and rooms (Module 5)
    Building.deleteMany({ tenantId }),
    Floor.deleteMany({ tenantId }),
    SpaceType.deleteMany({ tenantId }),
    PhysicalSpace.deleteMany({ tenantId }),
    SpaceAvailabilityBlock.deleteMany({ tenantId }),
    SpaceImport.deleteMany({ tenantId }),
    SpaceImportRow.deleteMany({ tenantId }),
    SpaceChangeLog.deleteMany({ tenantId }),
    // Student attendance (Module 9)
    attendanceModels.AttendancePolicy.deleteMany({ tenantId }),
    attendanceModels.NoSchoolDay.deleteMany({ tenantId }),
    attendanceModels.AttendanceRegister.deleteMany({ tenantId }),
    attendanceModels.AttendanceMark.deleteMany({ tenantId }),
    attendanceModels.MarkHistory.deleteMany({ tenantId }),
    attendanceModels.Correction.deleteMany({ tenantId }),
    attendanceModels.LeaveRequest.deleteMany({ tenantId }),
    attendanceModels.DailySummary.deleteMany({ tenantId }),
    attendanceModels.Delegation.deleteMany({ tenantId }),
    attendanceModels.AttendanceGrant.deleteMany({ tenantId }),
    attendanceModels.NotHeld.deleteMany({ tenantId }),
    attendanceModels.Reminder.deleteMany({ tenantId }),
    attendanceModels.AttendanceAlert.deleteMany({ tenantId }),
    attendanceModels.Dispute.deleteMany({ tenantId }),
    // Exams (Module 10)
    ...Object.values(EXAM_MODELS).map((m) => m.collection.deleteMany({ tenantId })),
    OutboxEvent.deleteMany({ tenantId }),
    AccountToken.deleteMany({ tenantId }),
    DevOutbox.deleteMany({ tenantId }),
  ]);
  await Tenant.deleteOne({ _id: tenantId });
}

/**
 * Loads the demo tenants into whatever database is currently connected. `clean: true` leaves out the deliberate exceptions (see the
 * header), so the demo looks like a school with nothing left to fix.
 */
export async function seedDemo({ quiet = false, clean = false }: { quiet?: boolean; clean?: boolean } = {}) {
  const log = quiet ? () => undefined : console.log;
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  await seedReferenceData(); // system boards, rule versions and the class master

  for (const def of DEMO_TENANTS) {
    const previous = await Tenant.findOne({ slug: def.slug }).lean();
    if (previous) await wipeTenant(previous._id);

    const tenantId = randomUUID();
    const adminId = randomUUID();
    await Tenant.create({ _id: tenantId, name: def.name, slug: def.slug, createdBy: adminId });
    const userIdsByEmail: Record<string, string> = {};
    for (const u of def.users) {
      const id = u.role === 'SCHOOL_ADMIN' ? adminId : randomUUID();
      userIdsByEmail[u.email] = id;
      await User.create({ _id: id, tenantId, ...u, passwordHash, createdBy: adminId, updatedBy: adminId });
    }

    // Go through the domain services so seeded data follows every rule and has an audit trail.
    const ctx: ServiceContext = {
      tenantId,
      userId: adminId,
      role: 'SCHOOL_ADMIN',
      permissions: permissionsFor('SCHOOL_ADMIN'),
      requestId: null,
    };
    const school = await createSchool(ctx, createSchoolSchema.parse(def.school));
    for (const identifier of def.identifiers ?? []) await createIdentifier(ctx, school._id, createIdentifierSchema.parse(identifier));
    const created: Awaited<ReturnType<typeof createLocation>>[] = [];
    for (const loc of def.locations) created.push(await createLocation(ctx, school._id, createLocationSchema.parse(loc)));
    // Clean: Panchkula never opened, so it is archived (an unfinished draft address would hold the setup checklist back).
    if (clean) {
      for (const [i, l] of created.entries()) if (l.status === 'DRAFT') created[i] = await changeLocationStatus(ctx, l._id, 'archive');
    }
    if (def.setupComplete) {
      await completeSetup(ctx, school._id);
      await seedStarterSubjects(ctx);
      const byCode = (code: string) => created.find((l) => l.locationCode === code)!._id;
      if (def.slug === 'greenfield-public-school') {
        const academic = await seedAcademicDemo(ctx, { mohaliId: byCode('MOH'), chandigarhId: byCode('CHD') });
        log('    📚 Academic session 2026-27 (active) and 2027-28 (cloned, then published for promotion)');
        const staff = await seedStaffDemo(ctx, { mohaliId: byCode('MOH'), chandigarhId: byCode('CHD'), userIdsByEmail }, { clean });
        log(`    🧑‍🏫 ${staff.employees} employees across Mohali and Chandigarh (faculty and staff demo logins are linked to people)`);
        const students = await seedStudentsDemo(ctx, { mohaliId: byCode('MOH'), chandigarhId: byCode('CHD') }, { clean });
        log(clean
          ? `    🎒 ${students.students} students in 2026-27, all placed, with subjects chosen and documents on file (siblings, a student with three guardians, a mid-year section change)`
          : `    🎒 ${students.students} students in 2026-27 (siblings, a student with three guardians, a mid-year section change, drafts, a pending subject choice)`);
        await seedStudentLifecycleDemo(ctx, { students: students.created, nextSessionId: academic.nextSessionId }, { clean });
        const campus = await seedSpacesDemo(ctx, { mohaliId: byCode('MOH'), chandigarhId: byCode('CHD') }, { clean });
        const finance = await seedFinanceDemo(ctx, { mohaliId: byCode('MOH'), chandigarhId: byCode('CHD'), userIdsByEmail }, { clean });
        if (clean) {
          log(`    💰 Finance: standard chart, FY 2026-27, State Bank ••••1234, a fee plan for every class, October and November billed, payments checked and matched, salaries for everyone, finished months closed; accounts@ is the Accountant, approver@ the Approver`);
          log(`    🏫 Campus: ${campus.rooms} rooms and spaces at Mohali and Chandigarh, and every section has a Home Classroom (carried forward to 2027-28)`);
          log('    👪 Parent portal: parent@greenfield.demo has two children');
          const timetable = await seedTimetableDemo(ctx, { mohaliId: byCode('MOH') });
          log(`    📅 Timetable: Class VIII (${timetable.sections} sections, ${timetable.periodsPerSection} periods a week each) built by Smart Draft and published from today, with nothing left to fix; the rest of the school is not on the timetable yet`);
          const attendance = await seedAttendanceDemo(ctx, { mohaliId: byCode('MOH'), userIdsByEmail });
          log(`    ✅ Attendance: Daily rules at Mohali, ${attendance.registers} roll calls over ${attendance.days} school days (today included, ${attendance.absences} absences), one correction from Priya and one leave request from parent@ waiting for the admin`);
          const exams = await seedExamsDemo(ctx, { mohaliId: byCode('MOH'), userIdsByEmail }, { clean });
          log(`    📝 Exams: rules for Classes VI–VIII (80/20 starter, approved by approver@ and in use), the Marks report card layout, Unit Test 1 (Class VIII Mathematics, last week) marked, approved and released with ${exams!.released} report cards (parent@ sees Arjun's), and Unit Test 2 (${exams!.date}) with ${exams!.students} students seated, invigilators on duty and hall tickets out`);
        } else {
          log(`    💰 Finance: standard chart, FY 2026-27, State Bank ••••1234, Class VIII plan for ${finance.students} students, a sibling concession, a late-fee rule; accounts@ is the Accountant, approver@ the Approver`);
          log(`    🏫 Mohali campus: Main Academic Block with ${campus.rooms} rooms and spaces (a small room, a large room, one with no seat count)`);
          log('    👪 Parent portal: parent@greenfield.demo has two children; one pending invitation; one removed access; one student leaving; one Transfer Certificate waiting for dues');
          await seedExamsDemo(ctx, { mohaliId: byCode('MOH'), userIdsByEmail }, { clean });
          log('    📝 Exams: approver@ is the Exam Approver; no Exam Rules yet');
        }
      }
    }
    else if (def.resumeStep) await saveSetupProgress(ctx, school._id, def.resumeStep);

    log(`✔ ${def.name} — setup ${def.setupComplete ? 'completed' : `in progress (step ${def.resumeStep ?? 1})`}`);
    for (const u of def.users) log(`    ${u.role.padEnd(13)} ${u.email}`);
    for (const l of created) {
      log(`    📍 ${l.locationCode.padEnd(4)} ${l.displayName} — ${l.status}${l.isPrimary ? ' · Primary' : ''}`);
    }
  }

  log(`\nAll demo accounts use the password: ${DEMO_PASSWORD}\n`);
}

async function main() {
  await connectDatabase(env.MONGODB_URI);
  await seedDemo({ clean: true });
  await disconnectDatabase();
}

// Run only when executed directly (`npm run seed`), not when imported by the e2e server.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async (err) => {
    console.error('Seed failed:', err);
    await disconnectDatabase().catch(() => undefined);
    process.exit(1);
  });
}
