import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import type { AttendanceStatsDTO, ParentAttendanceSummaryDTO, ParentChildDTO, ParentDayDTO, ParentStudentSummaryDTO } from '@shared';
import { RequireParent } from '@/routes/guards';
import { classSection } from '@/test/fixtures';
import { API, Ready, mockApi, pickOption, renderWithApp, type Handler, type MockResponse } from '@/test/utils';
import { ParentLayout } from '../parent-layout';
import { ParentAttendancePage } from '../parent-attendance-page';
import { ParentChildRedirect, ParentDocumentsPage, ParentHomePage } from '../parent-pages';
import { ParentRequestsPage } from '../parent-requests-page';
import { ParentSubjectChoicePage } from '../subject-choice';

beforeEach(() => sessionStorage.clear());

const RIYA = 'aaaaaaaa-0000-4000-8000-000000000001';
const ARJUN = 'aaaaaaaa-0000-4000-8000-000000000002';
const STRANGER = 'aaaaaaaa-0000-4000-8000-000000000099';

const kid = (studentId: string, name: string, code: string): ParentChildDTO => ({ studentId, fullName: name, displayName: name, admissionNumber: `GPS/2026/${code}`, classSection: classSection(code === '00001' ? 'A' : 'B'), status: 'ACTIVE', relationshipType: 'Mother', canSeeAcademics: true, canSeeFees: false, subjectChoicePending: false });
const summary = (studentId: string, name: string): ParentStudentSummaryDTO => ({ studentId, fullName: name, displayName: name, admissionNumber: 'GPS/2026/00001', classSection: classSection('A'), rollNumber: '17', hasPhoto: false, subjects: [{ subjectOfferingId: 'm', subjectName: 'Maths', isMandatory: true }], primaryGuardianName: 'Simran Kaur', campusName: 'Mohali Campus' });

function portal(route: string, extra: Record<string, MockResponse | Handler> = {}, kids = [kid(RIYA, 'Riya Sharma', '00001'), kid(ARJUN, 'Arjun Sharma', '00002')]) {
  const api = mockApi('PARENT', {
    [`GET ${API}/parent/children`]: { data: { children: kids } },
    [`GET ${API}/parent/children/${RIYA}`]: { data: summary(RIYA, 'Riya Sharma') },
    [`GET ${API}/parent/children/${ARJUN}`]: { data: summary(ARJUN, 'Arjun Sharma') },
    [`GET ${API}/parent/children/${RIYA}/documents`]: { data: [] },
    [`GET ${API}/parent/children/${ARJUN}/documents`]: { data: [] },
    [`GET ${API}/parent/children/${STRANGER}`]: { status: 404, error: { code: 'NOT_FOUND', message: 'Not found.' } },
    [`GET ${API}/parent/children/${STRANGER}/documents`]: { status: 404, error: { code: 'NOT_FOUND', message: 'Not found.' } },
    [`GET ${API}/parent/change-requests`]: { data: [] },
    ...extra,
  });
  renderWithApp(
    <Ready>
      <Routes>
        <Route path="/parent" element={<RequireParent />}>
          <Route element={<ParentLayout />}>
            <Route index element={<ParentHomePage />} />
            <Route path="children/:studentId" element={<ParentChildRedirect />} />
            <Route path="documents" element={<ParentDocumentsPage />} />
            <Route path="requests" element={<ParentRequestsPage />} />
            <Route path="subjects" element={<ParentSubjectChoicePage />} />
            <Route path="attendance" element={<ParentAttendancePage />} />
          </Route>
        </Route>
      </Routes>
    </Ready>,
    { route },
  );
  return api;
}

describe('Parent subject choice', () => {
  const choice = (pending: boolean) => ({
    studentId: RIYA,
    className: 'Class VIII',
    startsOn: '2027-04-01',
    pending,
    canEdit: true,
    fixedSubjects: ['Maths'],
    groups: [
      {
        choiceGroupId: 'g1',
        name: 'Second language',
        summary: 'Choose 1 of Hindi, Punjabi',
        min: 1,
        max: 1,
        options: [
          { subjectOfferingId: 'hin', subjectName: 'Hindi' },
          { subjectOfferingId: 'pun', subjectName: 'Punjabi' },
        ],
        pickedIds: [],
        satisfied: false,
      },
    ],
  });

  it('Home alerts the parent about a child with a choice to make, and only that child (SCH-PSC-02)', async () => {
    portal('/parent', {}, [{ ...kid(RIYA, 'Riya Sharma', '00001'), subjectChoicePending: true }, kid(ARJUN, 'Arjun Sharma', '00002')]);
    const alerts = await screen.findByRole('list', { name: /choices waiting/i });
    expect(within(alerts).getAllByRole('alert')).toHaveLength(1);
    expect(alerts).toHaveTextContent('Choose subjects for Riya Sharma');
    expect(within(alerts).getByRole('link', { name: 'Choose Subjects' })).toHaveAttribute('href', `/parent/subjects?child=${RIYA}`);
  });

  it('Home shows no alert when every choice is made (SCH-PSC-03)', async () => {
    portal('/parent');
    await screen.findByLabelText('Selected child');
    expect(screen.queryByRole('list', { name: /choices waiting/i })).not.toBeInTheDocument();
  });

  it('the choice page saves the pick, with the always-taken subjects left alone (SCH-PSC-04)', async () => {
    const api = portal(`/parent/subjects?child=${RIYA}`, {
      [`GET ${API}/parent/children/${RIYA}/subject-choice`]: { data: choice(true) },
      [`PUT ${API}/parent/children/${RIYA}/subject-choice`]: { data: choice(false) },
    });
    const user = userEvent.setup();
    expect(await screen.findByRole('heading', { name: /choose subjects for riya sharma/i })).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save Subjects' });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: 'Punjabi' }));
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(api.calls.some((c) => c.method === 'PUT' && JSON.stringify(c.body) === JSON.stringify({ subjectOfferingIds: ['pun'] }))).toBe(true));
  });
});

describe('Parent portal (Module 4, Part 4)', () => {
  it('Home has a hero greeting and no quick links; the switcher shows both children and switching changes the card', async () => {
    portal('/parent');
    expect(await screen.findByRole('heading', { level: 1, name: /good (morning|afternoon|evening)/i })).toBeInTheDocument();
    const card = await screen.findByLabelText('Selected child');
    expect(within(card).getByRole('heading', { name: 'Riya Sharma' })).toBeInTheDocument();
    expect(card).toHaveTextContent('VIII-A');
    const switcher = screen.getByRole('tablist', { name: 'Choose a child' });
    expect(within(switcher).getAllByRole('tab')).toHaveLength(2);
    expect(within(switcher).getByRole('tab', { name: /riya sharma/i })).toHaveAttribute('aria-selected', 'true');

    expect(screen.queryByRole('region', { name: /what you can do/i })).not.toBeInTheDocument();

    await userEvent.setup().click(within(switcher).getByRole('tab', { name: /arjun sharma/i }));
    expect(await within(await screen.findByLabelText('Selected child')).findByRole('heading', { name: 'Arjun Sharma' })).toBeInTheDocument();
    expect(within(switcher).getByRole('tab', { name: /arjun sharma/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('Home shows the child’s class, roll number and subjects, without primary parent or documents', async () => {
    portal('/parent');
    const card = await screen.findByLabelText('Selected child');
    expect(within(card).getByLabelText('Class and section')).toHaveTextContent('VIII-A');
    expect(within(card).getByLabelText('Roll number')).toHaveTextContent('17');
    expect(within(card).getByLabelText('Subjects')).toHaveTextContent('Maths');
    expect(within(card).queryByLabelText('Primary parent')).not.toBeInTheDocument();
    expect(within(card).queryByLabelText('Documents from the school')).not.toBeInTheDocument();
  });

  it('the old My Child address opens Home on that child', async () => {
    portal(`/parent/children/${ARJUN}`);
    expect(await within(await screen.findByLabelText('Selected child')).findByRole('heading', { name: 'Arjun Sharma' })).toBeInTheDocument();
  });

  it('shows no admin controls: only the five portal links, no sidebar, no edit buttons', async () => {
    portal('/parent');
    await screen.findByLabelText('Selected child');
    const nav = screen.getByRole('navigation', { name: 'Parent portal' });
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Home', 'Attendance', 'Timetable', 'Documents', 'Requests']);
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    for (const name of [/add student/i, /edit/i, /remove access/i, /change section/i, /delete/i]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('the portal nav is outside the blurred header, so the phone bar can pin to the bottom of the screen', async () => {
    portal('/parent');
    await screen.findByLabelText('Selected child');
    // backdrop-filter on an ancestor turns `fixed` into "fixed to that ancestor", which is what hid the bar before.
    const nav = screen.getByRole('navigation', { name: 'Parent portal' });
    expect(within(screen.getByRole('banner')).queryByRole('navigation', { name: 'Parent portal' })).not.toBeInTheDocument();
    expect(nav.closest('aside')?.className).toMatch(/(^|\s)fixed(\s|$)/);
  });

  it('shows the logo the school set, even though parents cannot open the school profile', async () => {
    const api = portal('/parent', { [`GET ${API}/schools/current/branding`]: { data: { displayName: 'Greenfield Public School', logoUrl: '/uploads/t1/school-logos/logo.png' } } });
    await screen.findByLabelText('Selected child');
    const logos = await screen.findAllByRole('img', { name: /logo/i });
    expect(logos.length).toBeGreaterThan(0);
    for (const img of logos) expect(img).toHaveAttribute('src', '/uploads/t1/school-logos/logo.png');
    expect(api.callsTo('/schools/current', 'GET').every((c) => c.path.endsWith('/branding'))).toBe(true);
  });

  it('has the same top bar as the other portals: a breadcrumb and the account menu', async () => {
    portal('/parent/documents');
    await screen.findByRole('heading', { name: 'Documents' });
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs).toHaveTextContent('Documents');
    expect(within(screen.getByRole('banner')).getByRole('button', { name: /open account menu/i })).toBeInTheDocument();
  });

  it('another family’s child is "Not found"; a child whose access was removed during the visit says so', async () => {
    portal(`/parent/children/${STRANGER}`);
    expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument();
    vi.unstubAllGlobals();

    // Arjun was shown earlier in this visit; now the school has removed access to him.
    sessionStorage.setItem('sv.parent.seen', JSON.stringify([RIYA, ARJUN]));
    portal(`/parent/children/${ARJUN}`, { [`GET ${API}/parent/children/${ARJUN}`]: { status: 404, error: { code: 'NOT_FOUND', message: 'Not found.' } }, [`GET ${API}/parent/children/${ARJUN}/documents`]: { status: 404, error: { code: 'NOT_FOUND', message: 'Not found.' } } }, [kid(RIYA, 'Riya Sharma', '00001')]);
    expect(await screen.findByRole('heading', { name: /you no longer have access to this child/i })).toBeInTheDocument();
  });

  it('with no linked children it says to contact the school', async () => {
    portal('/parent', {}, []);
    expect(await screen.findByText(/no children are linked to this login/i)).toBeInTheDocument();
  });

  it('"Ask for a change" sends the field, the new value and the reason for the chosen child', async () => {
    const api = portal('/parent/requests', { [`POST ${API}/parent/children/${RIYA}/change-requests`]: { status: 201, data: {} } });
    const form = await screen.findByRole('form', { name: /ask for a change/i });
    const user = userEvent.setup();
    await user.click(within(form).getByRole('radio', { name: /date of birth/i }));
    await user.type(within(form).getByLabelText(/^correct date of birth/i), '2014-06-11');
    await user.type(within(form).getByLabelText(/^why\?/i), 'Typo on the form');
    await user.click(within(form).getByRole('button', { name: /send request/i }));
    await waitFor(() => expect(api.callsTo('/change-requests', 'POST')).toHaveLength(1));
    expect(api.callsTo('/change-requests', 'POST')[0]!.body).toEqual({ field: 'DATE_OF_BIRTH', value: { dateOfBirth: '2014-06-11' }, reason: 'Typo on the form' });
  });

  it('staff and admins are shown Not Found at /parent', async () => {
    mockApi('SCHOOL_ADMIN', {});
    renderWithApp(
      <Ready>
        <Routes>
          <Route path="/parent" element={<RequireParent />}>
            <Route index element={<p>Portal</p>} />
          </Route>
        </Routes>
      </Ready>,
      { route: '/parent' },
    );
    expect(await screen.findByRole('heading', { name: /lost in the schoolverse/i })).toBeInTheDocument();
    expect(screen.queryByText('Portal')).not.toBeInTheDocument();
  });
});

// ───────────────────────────────────────────────────────────── attendance (Module 9, Part 4)

describe('Parent attendance tab', () => {
  const stats = (over: Partial<AttendanceStatsDTO> = {}): AttendanceStatsDTO => ({
    from: '2026-12-01',
    to: '2026-12-12',
    unit: 'DAYS',
    attended: 18,
    eligible: 20,
    percent: 90,
    text: 'Present on 18 of 20 school days',
    daysExpected: 20,
    daysRecorded: 20,
    complete: true,
    warning: null,
    policyVersions: [1],
    shortage: { state: 'MEETS', line: 75, margin: 5, minDays: 10, message: 'Above the 75% line.' },
    ...over,
  });
  const att = (studentId: string, name: string, today: ParentDayDTO, st = stats()): ParentAttendanceSummaryDTO => ({
    studentId,
    studentName: name,
    classLabel: name.startsWith('Riya') ? '6-A' : '8-A',
    today,
    month: '2026-12',
    calendar: [
      { date: '2026-12-10', state: 'PRESENT', reason: null, onLeave: false },
      { date: '2026-12-11', state: 'ABSENT', reason: null, onLeave: false },
    ],
    stats: st,
    pendingLeave: 0,
  });
  const waiting: ParentDayDTO = { date: '2026-12-12', state: 'NOT_SUBMITTED', status: null, updatedAt: null };
  const present: ParentDayDTO = { date: '2026-12-12', state: 'RECORDED', status: 'PRESENT', updatedAt: '2026-12-12T04:04:00.000Z' };
  const reads = (id: string) => ({ [`GET ${API}/attendance/parents/me/children/${id}/leave`]: { data: [] }, [`GET ${API}/attendance/parents/me/children/${id}/disputes`]: { data: [] } });

  it('before the school submits, today reads “Waiting for school to submit”, never absent (ATT-PAR-04)', async () => {
    portal(`/parent/attendance?child=${RIYA}`, { ...reads(RIYA), [`GET ${API}/attendance/parents/me/children/${RIYA}/summary`]: { data: att(RIYA, 'Riya Sharma', waiting) } });
    expect(await screen.findByTestId('parent-today')).toHaveTextContent('Waiting for school to submit');
    expect(screen.getByTestId('parent-today')).not.toHaveTextContent(/absent/i);
    expect(screen.getByTestId('attendance-percent')).toHaveTextContent('90%');
    expect(screen.getByText('Present on 18 of 20 school days')).toBeInTheDocument();
    // The calendar says each day in words, not colour only.
    expect(screen.getByLabelText(/^Fri 11: Absent$/)).toBeInTheDocument();
  });

  it('shows Present with the time, and N/A (not 0% or 100%) when no days count yet (ATT-PAR-05)', async () => {
    portal(`/parent/attendance?child=${RIYA}`, {
      ...reads(RIYA),
      [`GET ${API}/attendance/parents/me/children/${RIYA}/summary`]: { data: att(RIYA, 'Riya Sharma', present, stats({ attended: 0, eligible: 0, percent: null, text: 'No school days counted yet' })) },
    });
    expect(await screen.findByTestId('parent-today')).toHaveTextContent(/Present\s*updated \d\d:\d\d/);
    expect(screen.getByTestId('attendance-percent')).toHaveTextContent('N/A');
    expect(screen.getByText('No school days counted yet, so there is no percentage.')).toBeInTheDocument();
  });

  it('switching child shows only that child, with no leftovers from the other (ATT-PAR-06)', async () => {
    const user = userEvent.setup();
    const api = portal(`/parent/attendance?child=${RIYA}`, {
      ...reads(RIYA),
      ...reads(ARJUN),
      [`GET ${API}/attendance/parents/me/children/${RIYA}/summary`]: { data: att(RIYA, 'Riya Sharma', present) },
      [`GET ${API}/attendance/parents/me/children/${ARJUN}/summary`]: { data: att(ARJUN, 'Arjun Sharma', waiting, stats({ percent: 75, text: 'Present on 15 of 20 school days' })) },
    });
    expect(await screen.findByText('Riya Sharma · 6-A')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Arjun Sharma/ }));
    expect(await screen.findByText('Arjun Sharma · 8-A')).toBeInTheDocument();
    expect(screen.queryByText('Riya Sharma · 6-A')).not.toBeInTheDocument();
    expect(screen.getByTestId('parent-today')).toHaveTextContent('Waiting for school to submit');
    expect(screen.getByTestId('attendance-percent')).toHaveTextContent('75%');
    // Only the two children's own reads were made.
    expect(api.calls.filter((c) => c.path.startsWith(`${API}/attendance/`)).every((c) => c.path.includes(RIYA) || c.path.includes(ARJUN))).toBe(true);
  });

  it('the leave form shows how many school days it covers before sending (ATT-PAR-07)', async () => {
    const user = userEvent.setup();
    const api = portal(`/parent/attendance?child=${RIYA}`, {
      ...reads(RIYA),
      [`GET ${API}/attendance/parents/me/children/${RIYA}/summary`]: { data: att(RIYA, 'Riya Sharma', present) },
      [`GET ${API}/attendance/parents/me/children/${RIYA}/leave-days`]: ({ url }) => {
        const from = url.searchParams.get('fromDate')!;
        const to = url.searchParams.get('toDate')!;
        return from === to ? { data: { fromDate: from, toDate: to, schoolDays: [from], skipped: [] } } : { data: { fromDate: from, toDate: to, schoolDays: ['2026-12-14', '2026-12-15', '2026-12-17'], skipped: [{ date: '2026-12-16', reason: 'No-School Day' }] } };
      },
      [`POST ${API}/attendance/parents/me/children/${RIYA}/leave`]: { status: 201, data: {} },
    });
    await user.click(await screen.findByRole('button', { name: 'Request Leave' }));
    const dlg = await screen.findByRole('dialog', { name: 'Request leave for Riya Sharma' });
    expect(await within(dlg).findByTestId('leave-covers')).toHaveTextContent('Covers 1 school day.');
    fireEvent.change(within(dlg).getByLabelText(/^first day/i), { target: { value: '2026-12-14' } });
    fireEvent.change(within(dlg).getByLabelText(/^last day/i), { target: { value: '2026-12-17' } });
    await waitFor(() => expect(within(dlg).getByTestId('leave-covers')).toHaveTextContent('Covers 3 school days.'));
    expect(within(dlg).getByTestId('leave-covers')).toHaveTextContent('Left out: Wed 16 (No-School Day)');
    // Half a day is only offered for one day.
    expect(within(dlg).queryByRole('combobox', { name: /full or half day/i })).not.toBeInTheDocument();
    await pickOption(user, within(dlg).getByRole('combobox', { name: /^why/i }), 'Personal');
    await user.click(within(dlg).getByRole('button', { name: 'Send Request' }));
    await waitFor(() => expect(api.callsTo('/leave', 'POST')).toHaveLength(1));
    expect(api.callsTo('/leave', 'POST')[0]!.body).toEqual({ fromDate: '2026-12-14', toDate: '2026-12-17', dayPart: 'FULL', category: 'PERSONAL' });
  });
});
