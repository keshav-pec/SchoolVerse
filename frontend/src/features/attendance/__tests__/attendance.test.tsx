import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import { Toaster } from 'sonner';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  type AttendancePolicyDTO,
  type AttendanceRulesDTO,
  type AttendanceTodayDTO,
  type RegisterDTO,
  type Role,
  type RosterStudentDTO,
  type TodayItemDTO,
} from '@shared';
import { LOCATION_ID, SECTION_A_ID, SESSION_ID, academicSession, masterLocation } from '@/test/fixtures';
import { API, Ready, mockApi, pickOption, renderWithApp, type Handlers } from '@/test/utils';
import { AttendanceRegisterPage } from '../register-page';
import { AttendanceSetupPage } from '../setup-page';
import { AttendanceTodayPage } from '../today-page';

const REG_ID = 'a9a9a9a9-0000-4000-8000-000000000001';
const TODAY = '2026-12-12';

const student = (studentId: string, fullName: string, rollNumber: string, badges: RosterStudentDTO['badges'] = []): RosterStudentDTO => ({ studentId, fullName, rollNumber, sectionOfferingId: SECTION_A_ID, sectionLabel: '8-A', badges });
const ROSTER = [student('s1', 'Arjun Kaur', '1'), student('s2', 'Kabir Singh', '2', ['NEW_TODAY']), student('s3', 'Riya Malhotra', '3', ['ON_LEAVE'])];

function register(over: Partial<RegisterDTO> = {}): RegisterDTO {
  const roster = over.roster ?? ROSTER;
  return {
    registerId: REG_ID,
    kind: 'DAILY',
    date: TODAY,
    locationId: LOCATION_ID,
    academicSessionId: SESSION_ID,
    classOfferingId: 'c1',
    classLabel: '8-A',
    sectionOfferingIds: [SECTION_A_ID],
    timetableEntryId: null,
    teachingGroupId: null,
    subjectOfferingId: null,
    subjectName: null,
    periodName: null,
    start: null,
    end: null,
    policyId: 'p1',
    mode: 'DAILY',
    status: 'DRAFT',
    revision: 1,
    rosterHash: 'h1',
    roster,
    exceptions: [],
    counts: { PRESENT: roster.length, ABSENT: 0, LATE: 0, HALF_DAY: 0, EXCUSED: 0, total: roster.length },
    draftSavedAt: null,
    submittedAt: null,
    submittedBy: null,
    markedFor: null,
    onBehalfReason: null,
    scheduledTeachers: [{ userId: 'u1', employeeId: 'e1', fullName: 'Priya Sharma' }],
    lockedAt: null,
    locksOn: '2026-12-14',
    canEdit: true,
    readOnlyReason: null,
    ...over,
  };
}

const submittedRegister = (over: Partial<RegisterDTO> = {}) =>
  register({ status: 'SUBMITTED', revision: 2, submittedAt: '2026-12-12T04:04:00.000Z', submittedBy: { userId: 'u1', employeeId: 'e1', fullName: 'Priya Sharma' }, canEdit: false, ...over });

const submitResult = (reg: RegisterDTO) => ({ data: { register: reg, counts: reg.counts, submittedAt: reg.submittedAt, submittedBy: reg.submittedBy, replayed: false } });

function renderAttendance(route: string, handlers: Handlers, role: Role = 'FACULTY') {
  const api = mockApi(role, {
    [`GET ${API}/academic-sessions`]: { data: [academicSession] },
    [`GET ${API}/master/locations`]: { data: [masterLocation] },
    ...handlers,
  });
  renderWithApp(
    <Ready>
      <Toaster />
      <Routes>
        <Route path="/attendance/today" element={<AttendanceTodayPage />} />
        <Route path="/attendance/registers/:registerId" element={<AttendanceRegisterPage />} />
        <Route path="/attendance/setup" element={<AttendanceSetupPage />} />
      </Routes>
    </Ready>,
    { route },
  );
  return api;
}

/** The Idempotency-Key header of every submit call, in order. */
function submitKeys(): string[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).includes('/submit'))
    .map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']!);
}

const presentButton = (name: string) => screen.getByRole('button', { name: `Present: ${name}` });
const dialog = () => screen.getByRole('dialog');

describe('Attendance register (Module 9, Part 2)', () => {
  it('everyone starts as Present and nothing is sent until Submit (ATT-UX-01)', async () => {
    const user = userEvent.setup();
    const api = renderAttendance(`/attendance/registers/${REG_ID}`, {
      [`GET ${API}/attendance/registers/${REG_ID}`]: { data: register() },
      [`POST ${API}/attendance/registers/${REG_ID}/submit`]: submitResult(submittedRegister()),
    });
    expect(await screen.findByTestId('register-note')).toHaveTextContent('All 3 are shown as Present. Mark the exceptions, then Submit.');
    for (const s of ROSTER) expect(presentButton(s.fullName)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('count-PRESENT')).toHaveTextContent('3');
    expect(screen.getByText('New today')).toBeInTheDocument();
    expect(screen.getByText('On approved leave')).toBeInTheDocument();
    expect(screen.getByTestId('save-state')).toHaveTextContent('Nothing is official until you press Submit Attendance.');

    // Nothing was saved or sent just by looking.
    expect(api.callsTo('/draft')).toHaveLength(0);
    expect(api.callsTo('/submit')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Submit Attendance' }));
    expect(within(dialog()).getByLabelText('Counts to submit')).toHaveTextContent('Present3');
    await user.click(within(dialog()).getByRole('button', { name: 'Submit Attendance' }));

    await waitFor(() => expect(api.callsTo('/submit', 'POST')).toHaveLength(1));
    expect(api.callsTo('/submit')[0]!.body).toEqual({ expectedRevision: 1, rosterHash: 'h1', marks: [] });
    expect(submitKeys()[0]).toBeTruthy();
    expect(await screen.findByText(/^Submitted \d\d:\d\d · 3 of 3 marked$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Present: Arjun Kaur' })).not.toBeInTheDocument();
  });

  it('marking one student Absent updates the counts and saves only that exception (ATT-FAC-05)', async () => {
    const user = userEvent.setup();
    const api = renderAttendance(`/attendance/registers/${REG_ID}`, {
      [`GET ${API}/attendance/registers/${REG_ID}`]: { data: register() },
      [`PUT ${API}/attendance/registers/${REG_ID}/draft`]: { data: register({ revision: 2, draftSavedAt: '2026-12-12T04:01:00.000Z', exceptions: [{ studentId: 's2', status: 'ABSENT', reason: null, note: null }] }) },
    });
    await user.click(await screen.findByRole('button', { name: 'Absent: Kabir Singh' }));
    expect(screen.getByRole('button', { name: 'Absent: Kabir Singh' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('count-PRESENT')).toHaveTextContent('2');
    expect(screen.getByTestId('count-ABSENT')).toHaveTextContent('1');

    // Half-day sits in the small menu.
    await user.click(screen.getByRole('button', { name: 'More for Riya Malhotra' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Half-day' }));
    expect(screen.getByTestId('count-HALF_DAY')).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: 'More for Riya Malhotra' })).toHaveTextContent('Half-day');

    await waitFor(() => expect(api.callsTo('/draft', 'PUT').length).toBeGreaterThan(0), { timeout: 3000 });
    expect(api.callsTo('/draft', 'PUT').at(-1)!.body).toEqual({
      expectedRevision: 1,
      exceptions: [
        { studentId: 's2', status: 'ABSENT', reason: null, note: null },
        { studentId: 's3', status: 'HALF_DAY', reason: null, note: null },
      ],
    });
    expect(await screen.findByTestId('save-state')).toHaveTextContent(/^Saved \d\d:\d\d$/);
    expect(api.callsTo('/submit')).toHaveLength(0);
  });

  it('a submit that loses its answer can be retried, and the retry sends the same key (ATT-FAC-06)', async () => {
    const user = userEvent.setup();
    let calls = 0;
    const api = renderAttendance(`/attendance/registers/${REG_ID}`, {
      [`GET ${API}/attendance/registers/${REG_ID}`]: { data: register() },
      [`POST ${API}/attendance/registers/${REG_ID}/submit`]: () => {
        calls += 1;
        if (calls === 1) throw new Error('offline');
        return submitResult(submittedRegister());
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Submit Attendance' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Submit Attendance' }));
    expect(await within(dialog()).findByText('Not sent yet')).toBeInTheDocument();
    expect(within(dialog()).getByText(/your marks are safe on this screen/i)).toBeInTheDocument();
    // Nothing on screen says "submitted" until the server says so.
    expect(screen.queryByText(/^Submitted \d\d:\d\d/)).not.toBeInTheDocument();

    await user.click(within(dialog()).getByRole('button', { name: 'Retry Submit' }));
    expect(await screen.findByText(/^Submitted \d\d:\d\d · 3 of 3 marked$/)).toBeInTheDocument();
    expect(api.callsTo('/submit', 'POST')).toHaveLength(2);
    const [first, second] = submitKeys();
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });

  it('a stale roster names who joined and refreshes without losing marks (ATT-FAC-07)', async () => {
    const user = userEvent.setup();
    let reads = 0;
    renderAttendance(`/attendance/registers/${REG_ID}`, {
      [`GET ${API}/attendance/registers/${REG_ID}`]: () => {
        reads += 1;
        return { data: reads === 1 ? register() : register({ revision: 2, rosterHash: 'h2', roster: [...ROSTER, student('s4', 'Zoya Khan', '4')] }) };
      },
      [`PUT ${API}/attendance/registers/${REG_ID}/draft`]: { data: register({ revision: 2, draftSavedAt: '2026-12-12T04:01:00.000Z' }) },
      [`POST ${API}/attendance/registers/${REG_ID}/submit`]: {
        status: 409,
        error: { code: 'ROSTER_CHANGED', message: 'The class list changed while you were marking.', details: { added: [{ studentId: 's4', fullName: 'Zoya Khan' }], removed: [], rosterHash: 'h2' } },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Absent: Arjun Kaur' }));
    await user.click(screen.getByRole('button', { name: 'Submit Attendance' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Submit Attendance' }));

    expect(await screen.findByText('The class list changed while you were marking')).toBeInTheDocument();
    expect(screen.getByText('Joined: Zoya Khan.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh Roster' }));

    expect(await screen.findByRole('button', { name: 'Present: Zoya Khan' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('The class list changed while you were marking')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Absent: Arjun Kaur' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('register-note')).toHaveTextContent('All 4 are shown as Present.');
  });

  it('someone else submitted first: their register is shown read-only with who and when (ATT-FAC-07)', async () => {
    const user = userEvent.setup();
    const winner = submittedRegister({
      submittedBy: { userId: 'u2', employeeId: 'e2', fullName: 'Meena Gupta' },
      exceptions: [{ studentId: 's3', status: 'ABSENT', reason: null, note: null }],
      counts: { PRESENT: 2, ABSENT: 1, LATE: 0, HALF_DAY: 0, EXCUSED: 0, total: 3 },
    });
    renderAttendance(`/attendance/registers/${REG_ID}`, {
      [`GET ${API}/attendance/registers/${REG_ID}`]: { data: register() },
      [`POST ${API}/attendance/registers/${REG_ID}/submit`]: { status: 409, error: { code: 'ALREADY_SUBMITTED', message: 'Attendance for 8-A was already submitted by Meena Gupta at 09:20.', details: { register: winner } } },
    });
    await user.click(await screen.findByRole('button', { name: 'Submit Attendance' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Submit Attendance' }));

    expect(await screen.findByText('Attendance for 8-A was already submitted by Meena Gupta at 09:20.')).toBeInTheDocument();
    expect(screen.getByText(/Marked by Meena Gupta/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Present: Arjun Kaur' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit Attendance' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('listitem', { name: 'Riya Malhotra' })).getByText('Absent')).toBeInTheDocument();
    expect(screen.getByTestId('count-ABSENT')).toHaveTextContent('1');
  });
});

// ───────────────────────────────────────────────────────────── Today

const item = (over: Partial<TodayItemDTO> = {}): TodayItemDTO => ({
  kind: 'DAILY',
  date: TODAY,
  target: { kind: 'DAILY', date: TODAY, sectionOfferingId: SECTION_A_ID, timetableEntryId: null },
  registerId: null,
  locationId: LOCATION_ID,
  academicSessionId: SESSION_ID,
  classLabel: '8-A',
  subjectName: null,
  periodName: null,
  start: null,
  end: null,
  startMin: null,
  studentCount: 3,
  state: 'READY',
  reason: null,
  isSubstitute: false,
  isDelegated: false,
  submittedAt: null,
  ...over,
});
const today = (over: Partial<AttendanceTodayDTO> = {}): AttendanceTodayDTO => ({ date: TODAY, now: `${TODAY}T03:30:00.000Z`, current: null, items: [], overdue: [], notices: [], ...over });

describe('Attendance Today (Module 9, Part 2)', () => {
  it('says plainly when there is no class to mark, and when the timetable is missing (ATT-UX-02)', async () => {
    renderAttendance('/attendance/today', { [`GET ${API}/attendance/me/today`]: { data: today({ notices: [{ code: 'NOTHING_TO_MARK', message: 'You have no classes to mark on this day.' }] }) } });
    expect(await screen.findByRole('heading', { name: 'Nothing to mark today' })).toBeInTheDocument();
  });

  it('asks the teacher to get the timetable published when lessons need it (ATT-UX-02)', async () => {
    renderAttendance('/attendance/today', {
      [`GET ${API}/attendance/me/today`]: { data: today({ notices: [{ code: 'NO_TIMETABLE', message: 'There is no published timetable for your campus yet. Ask your admin to publish the timetable.' }] }) },
    });
    expect(await screen.findByText('No timetable yet')).toBeInTheDocument();
    expect(screen.getByText(/ask your admin to publish the timetable/i)).toBeInTheDocument();
    // A teacher cannot publish, so there is no button to a page they can't use.
    expect(screen.queryByRole('link', { name: 'Go To Timetable' })).not.toBeInTheDocument();
  });

  it('shows the class to do now as a big card and opens its register in one tap (ATT-UX-02)', async () => {
    const user = userEvent.setup();
    const now = item();
    const done = item({ kind: 'PERIOD', classLabel: '8-B', subjectName: 'Mathematics', periodName: 'Period 1', start: '08:00', end: '08:40', target: { kind: 'PERIOD', date: TODAY, sectionOfferingId: null, timetableEntryId: 't1' }, state: 'SUBMITTED', registerId: 'r2', submittedAt: `${TODAY}T02:50:00.000Z`, isSubstitute: true });
    const api = renderAttendance('/attendance/today', {
      [`GET ${API}/attendance/me/today`]: { data: today({ current: now, items: [now, done] }) },
      [`POST ${API}/attendance/registers/resolve`]: { data: register() },
      [`GET ${API}/attendance/registers/${REG_ID}`]: { data: register() },
    });
    const card = await screen.findByRole('region', { name: 'Next class to mark' });
    expect(card).toHaveTextContent('8-A · Roll call');
    expect(card).toHaveTextContent('3 students');
    const doneList = screen.getByRole('region', { name: 'Done' });
    expect(doneList).toHaveTextContent('8-B · Mathematics · Period 1');
    expect(within(doneList).getByText('Substitute')).toBeInTheDocument();
    expect(within(doneList).getByRole('button', { name: 'View Register' })).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: 'Take Attendance' }));
    expect(await screen.findByTestId('register-note')).toHaveTextContent('All 3 are shown as Present.');
    expect(api.callsTo('/registers/resolve', 'POST')[0]!.body).toEqual({ kind: 'DAILY', date: TODAY, sectionOfferingId: SECTION_A_ID });
  });
});

// ───────────────────────────────────────────────────────────── Setup

const policy = (over: Partial<AttendancePolicyDTO> = {}): AttendancePolicyDTO => ({
  ...DEFAULT_ATTENDANCE_SETTINGS,
  policyId: 'p1',
  locationId: LOCATION_ID,
  academicSessionId: SESSION_ID,
  status: 'DRAFT',
  versionNumber: 0,
  effectiveFrom: null,
  effectiveTo: null,
  revision: 1,
  publishedAt: null,
  publishedBy: null,
  updatedAt: '2026-12-12T00:00:00.000Z',
  ...over,
});
const rules = (over: Partial<AttendanceRulesDTO> = {}): AttendanceRulesDTO => ({
  locationId: LOCATION_ID,
  academicSessionId: SESSION_ID,
  current: null,
  draft: null,
  versions: [],
  defaultSchoolDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
  sessionStart: '2026-04-01',
  sessionEnd: '2027-03-31',
  ...over,
});

function renderSetup(extra: Handlers = {}) {
  return renderAttendance(
    '/attendance/setup',
    {
      [`GET ${API}/attendance/policies`]: { data: rules() },
      [`GET ${API}/attendance/readiness`]: {
        data: {
          locationId: LOCATION_ID,
          academicSessionId: SESSION_ID,
          ready: false,
          items: [
            { key: 'RULES', ok: false, severity: 'BLOCKER', title: 'Attendance Rules', message: 'Choose how you take attendance below, then press Publish Rules.', fix: null },
            { key: 'CLASS_TEACHERS', ok: false, severity: 'WARNING', title: 'Class teachers', message: '2 sections have no class teacher.', fix: { label: 'Go To People', href: '/people' } },
          ],
        },
      },
      [`GET ${API}/attendance/no-school-days`]: { data: [] },
      [`GET ${API}/academic-sessions/${SESSION_ID}/class-offerings`]: { data: [] },
      ...extra,
    },
    'SCHOOL_ADMIN',
  );
}

describe('Attendance Setup (Module 9, Part 2)', () => {
  it('checks the answers before saving and the Sample Day follows the choices (ATT-CFG-03)', async () => {
    const user = userEvent.setup();
    const api = renderSetup({ [`PUT ${API}/attendance/policies/draft`]: { data: policy() } });

    expect(await screen.findByRole('heading', { name: /attendance needs 1 more step/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go To People' })).toHaveAttribute('href', '/people');
    expect(screen.getByTestId('rules-status')).toHaveTextContent('Not published yet');

    const shortage = screen.getByLabelText(/^warn below this %/i);
    await user.clear(shortage);
    await user.type(shortage, '0');
    await user.click(screen.getByRole('button', { name: 'Save Draft' }));
    expect(await screen.findByText('Shortage line must be at least 1.')).toBeInTheDocument();
    expect(api.callsTo('/policies/draft')).toHaveLength(0);

    // Sample Day: Late counts as a full day by default; make it half a day.
    expect(screen.getByTestId('sample-day')).toHaveTextContent('Aman was Late: counts as a full day.');
    await pickOption(user, screen.getByRole('combobox', { name: 'Late counts as' }), /Half a day/);
    expect(screen.getByTestId('sample-day')).toHaveTextContent('Aman was Late: counts as half a day.');
    expect(screen.getByTestId('sample-day')).toHaveTextContent('Riya was on a school trip (Excused): is not counted');
    expect(screen.getByTestId('sample-day')).toHaveTextContent('8-B was never submitted: A class nobody submitted shows as “Not submitted”.');

    await user.clear(shortage);
    await user.type(shortage, '80');
    await user.click(screen.getByRole('radio', { name: /every lesson/i }));
    await user.click(screen.getByRole('button', { name: 'Save Draft' }));
    await waitFor(() => expect(api.callsTo('/policies/draft', 'PUT')).toHaveLength(1));
    const body = api.callsTo('/policies/draft')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ locationId: LOCATION_ID, academicSessionId: SESSION_ID, mode: 'PERIOD', shortagePercent: 80, schoolDays: [], weights: { PRESENT: 1, ABSENT: 0, LATE: 0.5, HALF_DAY: 0.5, EXCUSED: null } });
    expect(body).not.toHaveProperty('revision');
  });

  it('own school days need at least one day, and Publish asks for a start date (ATT-CFG-03)', async () => {
    const user = userEvent.setup();
    const api = renderSetup({
      [`PUT ${API}/attendance/policies/draft`]: { data: policy({ revision: 1 }) },
      [`POST ${API}/attendance/policies/p1/publish`]: { data: policy({ status: 'PUBLISHED', versionNumber: 1, effectiveFrom: '2026-04-01' }) },
    });
    await user.click(await screen.findByRole('checkbox', { name: /same days as the timetable/i }));
    for (const d of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']) await user.click(screen.getByRole('checkbox', { name: d }));
    await user.click(screen.getByRole('button', { name: 'Save Draft' }));
    expect(await screen.findByText('Pick at least one day.')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Sunday' }));

    await user.click(screen.getByRole('button', { name: 'Publish Rules' }));
    const start = within(dialog()).getByLabelText(/^start date/i);
    expect(start).toHaveAttribute('min', '2026-04-01');
    await user.clear(start);
    await user.type(start, '2026-04-01');
    await user.click(within(dialog()).getByRole('button', { name: 'Publish Rules' }));

    await waitFor(() => expect(api.callsTo('/publish', 'POST')).toHaveLength(1));
    expect(api.callsTo('/policies/draft')[0]!.body).toMatchObject({ schoolDays: ['SUN'] });
    expect(api.callsTo('/publish')[0]!.body).toEqual({ effectiveFrom: '2026-04-01', revision: 1 });
    expect(await screen.findByText(/attendance rules published\. version 1 starts on/i)).toBeInTheDocument();
  });
});
