import { type GstAttentionDTO, type GstPurchaseListDTO, GstReturnDTO, GstReturnsDTO, type AcademicContextDTO, type AcademicSessionDTO, type AttendanceAttentionDTO, type EmployeeDirectoryDTO, type EmployeeHistoryDTO, type EmployeeProfileDTO, type ExamDTO, type ExamReadinessDTO, type ExamResultsReadinessDTO, type ExpectedRegistersDTO, type FacultyAssignmentDTO, type FinanceAttentionDTO, type FinanceReadinessDTO, type GuardianLinkDTO, type MasterLocationDTO, type PaginatedDTO, type ParentChildrenDTO, permissionsFor, type SpaceAttentionDTO, type StudentAcademicContextDTO, type StudentAttentionDTO, type StudentCompletenessDTO, type TrialBalanceDTO, type ValidationResultDTO, type FeeHeadDTO, type GstProfileDTO } from '@shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SKIP_TENANT_SCOPE } from '../src/db/plugins/tenant-scope';
import { AcademicSession } from '../src/modules/academic/session.model';
import { AccountingPeriod } from '../src/modules/finance/core/models';
import { FeeDocument } from '../src/modules/finance/fees/models';
import { Location } from '../src/modules/locations/location.model';
import { PhysicalSpace } from '../src/modules/spaces/space.models';
import { Employee } from '../src/modules/staff/employee.model';
import { EmployeeDocument, ProfileChangeRequest } from '../src/modules/staff/identity.models';
import { Person } from '../src/modules/staff/person.model';
import { StudentTransferCertificate } from '../src/modules/students/records.models';
import { Student, StudentEnrollment, StudentGuardianLink, StudentSectionAssignment, StudentSubjectEnrollment, StudentTransferEvent } from '../src/modules/students/student.models';
import { EntrySection, TimetableEntry, TimetablePlan, TimetableVersion } from '../src/modules/timetable/models';
import { planReadiness } from '../src/modules/timetable/readiness.service';
import { getAttention } from '../src/modules/timetable/schedule/attention.service';
import { validateVersion } from '../src/modules/timetable/schedule/publish.service';
import { DevOutbox } from '../src/platform/identity/notifier';
import { privateStorage } from '../src/platform/identity/private-storage';
import { readValue } from '../src/platform/identity/restricted-data';
import { RestrictedPersonData } from '../src/platform/identity/restricted-data.model';
import { Tenant } from '../src/platform/tenants/tenant.model';
import { User } from '../src/platform/users/user.model';
import { DEMO_PASSWORD } from '../src/scripts/seed';
import { useSeededDatabase, API, app, expectError, get, today } from './helpers';

/**
 * The demo data. The seed is slow, so each block loads it once and its tests only read it:
 * `seedDemo()` is what the tests and the e2e server load (with deliberate exceptions), `seedDemo({ clean: true })` is `npm run seed`.
 */
/** A demo login, signed in. */
async function demoLogin(email: string) {
  const agent = request.agent(app);
  await agent.post(`${API}/auth/login`).send({ email, password: DEMO_PASSWORD }).expect(200);
  return agent;
}

describe('the demo seed (tests and e2e)', () => {
  useSeededDatabase();

  it('seeds Greenfield with an ACTIVE 2026-27 session, a cloned 2027-28 (published for promotion), and a full academic context', async () => {
    const admin = await demoLogin('admin@greenfield.demo');

    const sessions = (await admin.get(`${API}/academic-sessions`).expect(200)).body.data as AcademicSessionDTO[];
    expect(sessions.map((s) => `${s.code}:${s.status}`)).toEqual(['2027-28:PUBLISHED', '2026-27:ACTIVE']); // Module 4 Part 3 publishes the clone so promotion can be tried
    const active = sessions.find((s) => s.status === 'ACTIVE')!;
    const next = sessions.find((s) => s.status === 'PUBLISHED')!;
    expect(active.locations.map((l) => `${l.locationCode}:${l.boardCode}`)).toEqual(['MOH:CBSE', 'CHD:STATE_TEST']);
    expect(next.previousSessionId).toBe(active.academicSessionId);

    const [moh, chd] = active.locations.map((l) => l.locationId) as [string, string];
    const classes = (await admin.get(`${API}/classes`).expect(200)).body.data as { classId: string; canonicalCode: string }[];
    const classId = (code: string) => classes.find((g) => g.canonicalCode === code)!.classId;
    const context = async (locationId: string, extra: Record<string, string> = {}) =>
      (await admin.get(`${API}/academic-context`).query({ academicSessionId: active.academicSessionId, locationId, ...extra }).expect(200)).body.data;

    expect((await context(moh)).classes).toHaveLength(14); // Nursery–XII
    expect((await context(chd)).classes).toHaveLength(10); // Nursery–VIII
    for (const location of [moh, chd]) expect((await context(location, { classId: classId('G08') })).sections.map((s: { sectionCode: string }) => s.sectionCode)).toEqual(['A', 'B', 'C']);

    const g6 = (await context(moh, { classId: classId('G06') })) as AcademicContextDTO;
    // Mandatory subjects never sit in a choice group, so there is no "Core" group.
    expect(g6.choiceGroups.map((g) => `${g.name}: ${g.summary}`)).toEqual([
      'Language 1: Choose 1 of Punjabi, Hindi, Urdu',
      'Language 2: Take all of English',
    ]);
    const g11 = (await context(moh, { classId: classId('G11') })) as AcademicContextDTO;
    expect(g11.programmes.map((p) => p.name).sort()).toEqual(['Commerce', 'Flexible Combination', 'Humanities', 'Science']);
    expect(g11.subjectOfferings.find((s) => s.subjectCode === 'PHY')?.boardSubjectCode).toBe('042');
    expect(g11.terms.map((t) => t.code)).toEqual(['T1', 'T2']);

    // The seed passes its own validation, and the cloned draft is a clean plan too.
    expect(((await admin.post(`${API}/academic-sessions/${active.academicSessionId}/validate`).expect(200)).body.data as ValidationResultDTO).summary.errors).toBe(0);
    expect(((await admin.post(`${API}/academic-sessions/${next.academicSessionId}/validate`).expect(200)).body.data as ValidationResultDTO).summary.errors).toBe(0);

    // Riverside has no academic data, and cannot see Greenfield's.
    const riverside = await demoLogin('admin@riverside.demo');
    expect((await riverside.get(`${API}/academic-sessions`).expect(200)).body.data).toEqual([]);
    expectError(await riverside.get(`${API}/academic-sessions/${active.academicSessionId}`), 404, 'NOT_FOUND');
  }, 120_000);

  it('seeds people across Mohali and Chandigarh with the cases the module is about, and links only the two demo logins', async () => {
    const admin = await demoLogin('admin@greenfield.demo');

    const everyone = await get<PaginatedDTO<EmployeeDirectoryDTO>>(admin, '/employees?pageSize=100');
    expect(everyone.total).toBe(10); // one more has exited
    expect(new Set(everyone.items.flatMap((e) => e.locations.map((l) => l.locationCode)))).toEqual(new Set(['MOH', 'CHD']));
    const exited = await get<PaginatedDTO<EmployeeDirectoryDTO>>(admin, '/employees?status=EXITED');
    expect(exited.items.map((e) => e.employeeCode)).toEqual(['FAC-005']);
    const byCode = (code: string) => everyone.items.find((e) => e.employeeCode === code)!;

    // faculty@: Maths in VIII-A/B/C and class teacher of VIII-A.
    const priya = await get<FacultyAssignmentDTO[]>(admin, `/employees/${byCode('FAC-001').employeeId}/academic-assignments`);
    expect(priya.filter((a) => a.assignmentType === 'SUBJECT_FACULTY').map((a) => `${a.subjectName} ${a.sectionCode}`).sort()).toEqual(['Mathematics A', 'Mathematics B', 'Mathematics C']);
    expect(priya.find((a) => a.assignmentType === 'CLASS_TEACHER')).toMatchObject({ sectionCode: 'A', sessionCode: '2026-27', status: 'ACTIVE' });

    // A faculty member who moved from Chandigarh to Mohali keeps the history.
    const moved = await get<EmployeeHistoryDTO>(admin, `/employees/${byCode('FAC-002').employeeId}/history`);
    expect(moved.locationAssignments.map((l) => `${l.locationCode}:${l.status}`).sort()).toEqual(['CHD:COMPLETED', 'MOH:ACTIVE']);

    // staff@ is the Transport In-charge; the lab assistant has no login at all.
    expect((await get<{ responsibilityType: string }[]>(admin, `/employees/${byCode('STF-001').employeeId}/responsibilities`)).map((r) => r.responsibilityType)).toEqual(['Transport In-charge']);
    const lab = byCode('STF-002');
    const adminUser = await User.findOne({ email: 'admin@greenfield.demo' }).setOptions(SKIP_TENANT_SCOPE).lean();
    expect(adminUser?.personId ?? null).toBeNull();
    expect(await User.countDocuments({ tenantId: adminUser!.tenantId, personId: (await get<EmployeeProfileDTO>(admin, `/employees/${lab.employeeId}`)).personId })).toBe(0);
    // The two demo logins, the Accountant login (Module 7, linked to Gurpreet Kaur), the Approver login (Module 7 Part 4, linked to the
    // Principal so the Approver reaches the Mohali payroll), plus Neha's login that is still waiting to be activated (Part 2), plus the
    // three parent logins that Module 4 Part 3 links to a person (Simran Kaur, activated; Farah Khan, invited; Meena Malhotra, invited then removed).
    expect(await User.countDocuments({ tenantId: adminUser!.tenantId, personId: { $ne: null } })).toBe(8);
    expect(await User.countDocuments({ tenantId: adminUser!.tenantId, personId: { $ne: null }, role: { $ne: 'PARENT' } })).toBe(5);

    // The faculty login lands in the colleague directory for Mohali only, with directory fields.
    const faculty = await demoLogin('faculty@greenfield.demo');
    const colleagues = await get<PaginatedDTO<EmployeeDirectoryDTO>>(faculty, '/employees?pageSize=100');
    expect(colleagues.items.length).toBeGreaterThan(3);
    expect(colleagues.items.every((e) => e.locations.some((l) => l.locationCode === 'MOH'))).toBe(true);
    expect(colleagues.items.some((e) => e.employeeCode === 'FAC-003')).toBe(false); // Neha works at Chandigarh only
    expectError(await faculty.get(`${API}/employees/${byCode('FAC-003').employeeId}`), 404, 'NOT_FOUND');
    expect(JSON.stringify(colleagues)).not.toMatch(/dateOfBirth|1988-03-14|personal/);

    // Only .demo addresses, and no restricted data to find.
    const emails = JSON.stringify(await get(admin, '/employees?pageSize=100')).match(/[\w.+-]+@[\w.-]+/g) ?? [];
    expect(emails.length).toBeGreaterThan(0);
    expect(emails.every((e) => e.endsWith('.demo'))).toBe(true);
  }, 120_000);

  it('contains only .demo emails and TEST or zero-pattern identifiers; demo logins work with no MFA step', async () => {
    const users = await User.find({}).setOptions(SKIP_TENANT_SCOPE).lean();
    expect(users.length).toBeGreaterThan(5);
    expect(users.every((u) => u.email.endsWith('.demo'))).toBe(true);

    const people = await Person.find({}).setOptions(SKIP_TENANT_SCOPE).lean();
    for (const p of people) for (const email of [p.primaryEmail, p.personalEmail]) if (email) expect(email).toMatch(/\.demo$/);
    for (const e of await Employee.find({}).setOptions(SKIP_TENANT_SCOPE).lean()) if (e.officialEmail) expect(e.officialEmail).toMatch(/\.demo$/);

    const restricted = await RestrictedPersonData.find({}).setOptions(SKIP_TENANT_SCOPE).lean();
    expect(restricted.length).toBeGreaterThanOrEqual(6);
    for (const r of restricted) {
      const personDob = people.find((p) => p._id === r.personId)?.dateOfBirth ?? null;
      for (const g of r.governmentIds) expect(readValue(r.personId, r, personDob, g.type)).toMatch(/^(TEST[A-Z0-9]*|0+)$/);
      expect(readValue(r.personId, r, personDob, 'BANK_ACCOUNT_NUMBER')).toMatch(/^0{8}\d{4}$/);
      expect(r.bank?.ifsc).toMatch(/^TEST/);
    }
    for (const mail of await DevOutbox.find({}).setOptions(SKIP_TENANT_SCOPE).lean()) expect(mail.to).toMatch(/\.demo$/);

    // The demo staff: Neha's login is waiting for activation, the lab assistant has none, Priya has a pending request,
    // and every faculty member has a PDF.
    const neha = users.find((u) => u.email === 'neha.bansal@greenfield.demo')!;
    expect(neha.status).toBe('PENDING_ACTIVATION');
    expect(await DevOutbox.countDocuments({ to: 'neha.bansal@greenfield.demo', template: 'ACTIVATION' }).setOptions(SKIP_TENANT_SCOPE)).toBe(1);
    const tenantId = neha.tenantId;
    expect(await ProfileChangeRequest.countDocuments({ tenantId, status: 'PENDING', fieldCategory: 'LEGAL_NAME' })).toBe(1);
    const docs = await EmployeeDocument.find({ tenantId }).lean();
    expect(docs).toHaveLength(4);
    for (const d of docs) expect((await privateStorage.read(d.objectKey))?.toString('latin1', 0, 5)).toBe('%PDF-');

    // Demo logins keep working with a plain password, and the admin sees all of this masked.
    const login = async (email: string) => {
      const agent = request.agent(app);
      const res = await agent.post(`${API}/auth/login`).send({ email, password: DEMO_PASSWORD });
      expect(res.status, email).toBe(200);
      expect(res.body.data.user.status).toBe('ACTIVE');
      return agent;
    };
    const admin = await login('admin@greenfield.demo');
    await login('faculty@greenfield.demo');
    await login('staff@greenfield.demo');
    expectError(await request(app).post(`${API}/auth/login`).send({ email: 'neha.bansal@greenfield.demo', password: DEMO_PASSWORD }), 401, 'INVALID_CREDENTIALS');
    expect(((await admin.get(`${API}/profile-change-requests`).query({ status: 'PENDING' }).expect(200)).body.data as unknown[]).length).toBe(1);
  });

  it('loads about forty synthetic students with the cases the module is about', async () => {
    const tenant = (await Tenant.findOne({ slug: 'greenfield-public-school' }).lean())!;
    const tenantId = tenant._id;
    const admin = await demoLogin('admin@greenfield.demo');

    const all = await get<{ items: { studentId: string; fullName: string; status: string; classSection: { label: string } | null; admissionNumber: string | null }[]; total: number }>(admin, '/students?pageSize=100');
    expect(all.total).toBeGreaterThanOrEqual(40);
    expect(all.total).toBeLessThanOrEqual(55);
    const named = (name: string) => all.items.find((i) => i.fullName === name)!;

    // Siblings under one parent person.
    const riyaLinks = await StudentGuardianLink.find({ tenantId, studentId: named('Riya Kaur').studentId }).lean();
    const arjunLinks = await StudentGuardianLink.find({ tenantId, studentId: named('Arjun Kaur').studentId }).lean();
    expect(riyaLinks[0]!.guardianPersonId).toBe(arjunLinks[0]!.guardianPersonId);
    expect(named('Riya Kaur').classSection?.label).toMatch(/-A$/);

    // Three guardians: primary mother, father, an emergency-only grandmother with no access.
    const aarav = await get<GuardianLinkDTO[]>(admin, `/students/${named('Aarav Malhotra').studentId}/guardians`);
    expect(aarav.map((g) => [g.relationshipType, g.isPrimary, g.isEmergencyContact, g.canSeeAcademics, g.portalEnabled])).toEqual([
      ['Mother', true, false, true, false],
      ['Father', false, false, true, false],
      ['Grandmother', false, true, false, false],
    ]);

    // A section change in the middle of the year keeps both placements.
    expect(await StudentSectionAssignment.countDocuments({ tenantId, studentId: named('Kabir Singh').studentId })).toBe(2);
    expect(await StudentTransferEvent.countDocuments({ tenantId, studentId: named('Kabir Singh').studentId })).toBe(1);
    expect((await get<StudentAcademicContextDTO>(admin, `/students/${named('Kabir Singh').studentId}/academic-context?date=2026-08-15`)).classSection?.label).toMatch(/-A$/);
    expect((await get<StudentAcademicContextDTO>(admin, `/students/${named('Kabir Singh').studentId}/academic-context?date=2026-09-02`)).classSection?.label).toMatch(/-B$/);

    // Drafts, and one pending subject choice.
    expect(named('Tara Mehra').status).toBe('DRAFT');
    expect(named('Ishaan Gill')).toMatchObject({ status: 'ADMISSION_PENDING', classSection: expect.objectContaining({ label: expect.not.stringMatching(/-[A-Z]$/) }) });
    const zoya = await get<StudentCompletenessDTO>(admin, `/students/${named('Zoya Khan').studentId}/completeness`);
    expect(zoya.missing.map((m) => m.item)).toEqual(['SUBJECT_CHOICE']);
    expect((await get<StudentCompletenessDTO>(admin, `/students/${named('Aarav Malhotra').studentId}/completeness`)).complete).toBe(true);

    // Required subjects were added: "5 required subjects" in Class VI.
    const zoyaEnrollment = (await StudentEnrollment.findOne({ tenantId, studentId: named('Zoya Khan').studentId }).lean())!;
    expect(await StudentSubjectEnrollment.countDocuments({ tenantId, enrollmentId: zoyaEnrollment._id, source: 'AUTO_MANDATORY' })).toBe(5);

    // Original numbers were kept, and new admissions got automatic ones.
    expect(named('Arjun Kaur').admissionNumber).toBe('GPS/2019/00018');
    expect(all.items.filter((i) => /^GPS\/2026\/\d{5}$/.test(i.admissionNumber ?? '')).length).toBeGreaterThan(3);
    expect(new Set(all.items.map((i) => i.admissionNumber).filter(Boolean)).size).toBe(all.items.filter((i) => i.admissionNumber).length);

    // The teacher of VIII-A (Priya) sees her section's students only.
    const teacher = await demoLogin('faculty@greenfield.demo');
    const mine = await get<{ items: { classSection: { label: string } }[] }>(teacher, '/students?pageSize=100');
    expect(mine.items.length).toBeGreaterThan(5);
    expect(new Set(mine.items.map((i) => i.classSection.label.replace(/^.*-/, '')))).toEqual(new Set(['A', 'B', 'C']));

    // Synthetic only: every student and parent email ends in .demo and every phone is a zero-style number.
    const people = await Person.find({ tenantId, _id: { $in: [...(await Student.distinct('personId', { tenantId })), ...(await StudentGuardianLink.distinct('guardianPersonId', { tenantId }))] } }).lean();
    expect(people.length).toBeGreaterThan(60);
    for (const p of people) {
      for (const email of [p.primaryEmail, p.personalEmail]) if (email) expect(email, `${p.legalFirstName} email`).toMatch(/\.demo$/);
      for (const phone of [p.primaryPhone, p.personalPhone]) if (phone) expect(phone, `${p.legalFirstName} phone`).toMatch(/^\+919000\d{6}$/);
    }
  }, 120_000);

  it('QA S9: the demo seed has only .demo emails and zero-style numbers, and sets up the parent portal cases', async () => {
    const tenant = await Tenant.findOne({ slug: 'greenfield-public-school' }).lean();
    const tenantId = tenant!._id;
    const studentPeople = await Student.find({ tenantId }).select('personId').lean();
    const guardians = await StudentGuardianLink.find({ tenantId }).select('guardianPersonId').lean();
    const people = await Person.find({ tenantId, _id: { $in: [...studentPeople.map((s) => s.personId), ...guardians.map((g) => g.guardianPersonId)] } }).lean();
    expect(people.length).toBeGreaterThan(40);
    for (const p of people) {
      if (p.primaryEmail) expect(p.primaryEmail, 'email').toMatch(/\.demo$/);
      if (p.primaryPhone) expect(p.primaryPhone, 'phone').toMatch(/^\+9190000\d{5}$/);
    }
    const parentUsers = await User.find({ tenantId, role: 'PARENT' }).lean();
    expect(parentUsers.every((u) => u.email.endsWith('.demo'))).toBe(true);

    // Simran has an activated login and two children.
    const simran = parentUsers.find((u) => u.email === 'parent@greenfield.demo')!;
    expect(simran).toMatchObject({ status: 'ACTIVE' });
    expect(simran.personId).toBeTruthy();
    const login = await demoLogin('parent@greenfield.demo');
    expect((await get<ParentChildrenDTO>(login, '/parent/children')).children.map((c) => c.fullName).sort()).toEqual(['Arjun Kaur', 'Riya Kaur']);
    // One pending invitation, one removed access.
    expect(parentUsers.filter((u) => u.status === 'PENDING_ACTIVATION')).toHaveLength(2);
    expect(await StudentGuardianLink.countDocuments({ tenantId, portalRevokedAt: { $ne: null } })).toBe(1);
    // One student is leaving, one certificate waits for dues, and 2027-28 can take promotions.
    expect(await Student.countDocuments({ tenantId, status: 'WITHDRAWAL_INITIATED' })).toBe(1);
    expect(await StudentTransferCertificate.countDocuments({ tenantId, status: 'PENDING_CLEARANCE' })).toBe(1);
    expect(await AcademicSession.countDocuments({ tenantId, code: '2027-28', status: 'PUBLISHED' })).toBe(1);
  }, 60_000);

  it('demo seed: last month\'s purchases show every result next to the government file (GST-2B-01)', async () => {
    const accounts = await demoLogin('accounts@greenfield.demo');
    const page = await get<GstPurchaseListDTO>(accounts, '/finance/gst/purchases');
    expect(page.counts).toEqual({ MATCHED: 2, DIFFERENT: 1, NOT_IN_FILE: 2, NOT_IN_BOOKS: 2, NO_DETAILS: 0, all: 7, toCheck: 3 });
    expect(page.items.filter((i) => i.possible).map((i) => [i.government!.number, i.possible!.billNumber])).toEqual([['SE/2026/140', 'SE/2026/104']]);
    const todo = await get<GstAttentionDTO>(accounts, '/finance/gst/attention');
    expect(todo.items.filter((i) => i.level === 'CHECK').map((i) => i.key).sort()).toEqual(['AMOUNTS_DIFFER', 'NOT_IN_BOOKS', 'POSSIBLE_MATCH']);
    expect(todo.items.filter((i) => i.key === 'BOOKS_DIFFER')).toEqual([]);
  });

  it('demo seed: one GST return has changed numbers and one waits for its proof check (GST-RET-07)', async () => {
    const approver = await demoLogin('approver@greenfield.demo');
    const { months } = await get<GstReturnsDTO>(approver, '/finance/gst/returns');
    const at = (month: string) => { const m = months.find((x) => x.month === month)!; return [m.gstr1.status, m.gstr3b.status, m.done]; };
    expect(['2026-08', '2026-09', '2026-10'].map(at)).toEqual([['FILED', 'FILED', true], ['FILED', 'PROOF_CHECK', false], ['APPROVED', 'NOT_STARTED', false]]);
    expect((await get<GstReturnDTO>(approver, '/finance/gst/returns/GSTR1?month=2026-10')).changed).toMatchObject({ message: expect.stringContaining('added after approval') as string });
  });

  it('demo seed: Mohali gets its Main Academic Block, outdoor spaces and the exception rooms', async () => {
    const rooms = await PhysicalSpace.find({}).setOptions({ skipTenantScope: true }).lean();
    const byCode = Object.fromEntries(rooms.map((r) => [r.spaceCode, r]));
    expect(rooms).toHaveLength(17);
    expect(byCode['110']).toMatchObject({ academicCapacity: 30 });
    expect(byCode['109']).toMatchObject({ academicCapacity: 60 });
    expect(byCode['PLAY']!.buildingId).toBeNull();
    expect(byCode['ACT']!.academicCapacity).toBeNull();
  });
});

describe('the clean demo (npm run seed)', () => {
  useSeededDatabase({ clean: true });

  it('loads a school with nothing left to fix: no alerts for students, rooms or finance, books balanced, months closed', async () => {
    const admin = await demoLogin('admin@greenfield.demo');
    const ids = Object.fromEntries((await get<MasterLocationDTO[]>(admin, '/master/locations')).map((l) => [l.locationCode, l.locationId]));

    // Panchkula never opened, so it is archived rather than left as a draft.
    expect(await Location.countDocuments({ status: 'DRAFT' }).setOptions(SKIP_TENANT_SCOPE)).toBe(0);
    expect(await get<unknown[]>(admin, '/profile-change-requests?status=PENDING')).toHaveLength(0);

    const students = await get<StudentAttentionDTO>(admin, '/students/attention');
    expect(students.groups.filter((g) => g.items.length).map((g) => `${g.key}: ${g.items[0]!.message}`)).toEqual([]);
    for (const code of ['MOH', 'CHD']) {
      const rooms = await get<SpaceAttentionDTO>(admin, `/spaces/attention?locationId=${ids[code]}`);
      expect(rooms.groups.filter((g) => g.count).map((g) => `${code} ${g.group}: ${g.rows[0]?.title}`)).toEqual([]);
    }

    const finance = await get<FinanceAttentionDTO>(admin, '/finance/attention');
    expect(finance.groups.filter((g) => g.count).map((g) => `${g.key}: ${g.items[0]?.label}`)).toEqual([]);
    const readiness = await get<FinanceReadinessDTO>(admin, '/finance/readiness');
    expect(readiness.ready, readiness.headline).toBe(readiness.total);
    expect((await get<TrialBalanceDTO>(admin, '/finance/trial-balance')).balanced).toBe(true);
    const open = await AccountingPeriod.find({ state: 'OPEN', endDate: { $lt: today() } }).setOptions(SKIP_TENANT_SCOPE).lean();
    expect(open.map((p) => p.code)).toEqual([]);
    // Two months of fees billed for every class, bank lines all matched, and only a little left to collect.
    const overview = await get<{ unreconciledBankLines: number; outstandingPaise: number; attentionTotal: number }>(admin, '/finance/overview');
    expect(overview).toMatchObject({ unreconciledBankLines: 0, attentionTotal: 0 });
    expect(overview.outstandingPaise).toBeLessThan(20_000_00);

    // GST is set up and active, every fee type has its code, and recent bills mix exempt and taxable lines under the right heading.
    expect(await get<GstProfileDTO>(admin, '/finance/gst/profile')).toMatchObject({ result: 'ACTIVE', missing: [], returnsOn: true });
    expect((await get<FeeHeadDTO[]>(admin, '/finance/fee-heads')).filter((h) => !h.taxCodeId && !h.isRefundableDeposit).map((h) => h.name)).toEqual([]);
    // Last month's purchases are all in the government file, uploaded by the accountant, who works at both campuses of the GST number.
    const accounts = await demoLogin('accounts@greenfield.demo');
    const purchases = await get<GstPurchaseListDTO>(accounts, '/finance/gst/purchases');
    expect(purchases).toMatchObject({ file: { uploadedByName: 'Gurpreet Kaur' }, counts: { MATCHED: 2, all: 2, toCheck: 0 } });
    expect(purchases.items.map((i) => i.credit.state).sort()).toEqual(['NOT_CLAIMED', 'READY']);
    expect((await get<GstAttentionDTO>(accounts, '/finance/gst/attention')).total).toBe(0);
    // Every earlier month's GST returns are filed and paid. Last month's two are ready for approver@, who prepared neither, and are not late.
    const approver = await demoLogin('approver@greenfield.demo');
    const [last, ...before] = (await get<GstReturnsDTO>(approver, '/finance/gst/returns')).months;
    expect(before.filter((m) => !m.done).map((m) => m.month)).toEqual([]);
    expect(before.length === 0 || before[0]!.toPayPaise! > 0).toBe(true);
    expect([last!.gstr1.status, last!.gstr3b.status]).toEqual(['DRAFT', 'DRAFT']);
    expect([last!.gstr1.timing, last!.gstr3b.timing]).not.toContain('LATE');
    expect(await get<GstReturnDTO>(approver, `/finance/gst/returns/GSTR1?month=${last!.month}`)).toMatchObject({ problems: [], waitsFor: null, prepared: { byName: 'Gurpreet Kaur', current: true }, agreement: [{ agrees: true }] });
    const headings = await FeeDocument.find({ kind: 'BILL' }).setOptions(SKIP_TENANT_SCOPE).distinct('heading');
    expect(headings.sort()).toEqual(['BILL_OF_SUPPLY', 'INVOICE_CUM_BILL_OF_SUPPLY']);

    // Attendance at Mohali: every roll call is in, today's too, with no alerts; only Priya's correction and Arjun's leave wait for the admin.
    const session = (await get<{ academicSessionId: string; status: string }[]>(admin, '/academic-sessions')).find((x) => x.status === 'ACTIVE')!;
    const scope = `locationId=${ids.MOH}&academicSessionId=${session.academicSessionId}`;
    const attendance = await get<AttendanceAttentionDTO>(admin, `/attendance/operations/attention?${scope}`);
    expect(attendance.groups.filter((g) => g.count).map((g) => `${g.group}: ${g.count}`)).toEqual(['CORRECTIONS: 1', 'LEAVE: 1']);
    expect(attendance.pulse).toMatchObject({ missing: 0, pending: 0, alerts: 0 });
    expect((await get<ExpectedRegistersDTO>(admin, `/attendance/registers/expected?${scope}`)).rows.every((r) => r.state === 'SUBMITTED')).toBe(true);

    // Exams at Mohali: rules in use, Unit Test 1 released with nothing waiting, Unit Test 2 planned with nothing left to fix.
    const examsReady = await get<ExamReadinessDTO>(admin, `/exams/readiness?${scope}`);
    expect(examsReady.items.filter((i) => !i.ok).map((i) => i.message)).toEqual([]);
    const exams = await get<ExamDTO[]>(admin, `/exams?${scope}`);
    expect(exams.map((e) => `${e.name}: ${e.status}`)).toEqual(['Unit Test 1: RELEASED', 'Unit Test 2: PLANNED']);
    const results = await get<ExamResultsReadinessDTO>(admin, `/exams/${exams[0]!.examId}/results/readiness`);
    expect(results).toMatchObject({ step: 'DONE', rows: [], counts: { blocked: 0, held: 0 } });
    expect(results.counts.released).toBe(results.counts.students);
    const unitTest = await get<ExamReadinessDTO>(admin, `/exams/${exams[1]!.examId}/readiness`);
    expect(unitTest.items.filter((i) => !i.ok).map((i) => i.message)).toEqual([]);
  }, 180_000);

  it('QA TT-63: the clean demo has Class VIII built by Smart Draft and published, with zero clashes, zero warnings, nothing unplaced, zero Needs Attention and a ready plan', async () => {
    const tenant = (await Tenant.findOne({ slug: 'greenfield-public-school' }).lean())!;
    const admin = (await User.findOne({ tenantId: tenant._id, role: 'SCHOOL_ADMIN' }).lean())!;
    const ctx = { tenantId: tenant._id, userId: admin._id, role: 'SCHOOL_ADMIN' as const, permissions: permissionsFor('SCHOOL_ADMIN'), requestId: null };
    const plan = (await TimetablePlan.findOne({ tenantId: tenant._id }).lean())!;
    const versions = await TimetableVersion.find({ tenantId: tenant._id, planId: plan._id }).lean();
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ status: 'PUBLISHED', publishedWarningCount: 0, publishedUnplacedCount: 0 });
    const check = await validateVersion(ctx, versions[0]!._id);
    expect(check).toMatchObject({ clashCount: 0, warningCount: 0, unplacedCount: 0, entryCount: 57, canPublish: true, needsAcknowledge: false });
    expect((await getAttention(ctx, versions[0]!._id)).total).toBe(0);
    const readiness = await planReadiness(ctx, plan._id);
    expect({ needsActions: readiness.needsActions, ready: readiness.ready }).toEqual({ needsActions: 0, ready: true });
    expect(await TimetableEntry.countDocuments({ tenantId: tenant._id })).toBe(57);
    // Every class starts at Period 1 every day, with no empty period before the last lesson, and no day is two lessons longer than another.
    const entries = await TimetableEntry.find({ tenantId: tenant._id }).lean();
    const places = await EntrySection.find({ tenantId: tenant._id }).lean();
    const starts = [...new Set(entries.map((e) => e.startMin))].sort((a, b) => a - b);
    for (const section of new Set(places.map((x) => x.sectionOfferingId))) {
      const days = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((d) => places.filter((x) => x.sectionOfferingId === section && x.weekday === d).map((x) => starts.indexOf(entries.find((e) => e._id === x.entryId)!.startMin)).sort((a, b) => a - b));
      for (const day of days) expect(day).toEqual(day.map((_, i) => i));
      expect(Math.max(...days.map((d) => d.length)) - Math.min(...days.map((d) => d.length))).toBeLessThanOrEqual(1);
    }
  }, 120_000);
});
