import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import { EMPLOYEE_CATEGORY_LABELS, ROLE_LABELS, type ProfileChangeRequestDTO, type StaffImportDTO, type StaffImportRowDTO } from '@shared';
import { MyProfilePage } from '@/features/me/my-profile-page';
import { RequireAuth, RequirePeopleAdmin } from '@/routes/guards';
import { EMPLOYEE_ID, employeeProfile, restrictedProfile, selfProfile } from '@/test/fixtures';
import { API, Ready, mockApi, pickOption, renderWithApp, type Handlers } from '@/test/utils';
import { AddEmployeeDrawer } from '../add-employee-drawer';
import { ColleaguesPage } from '../colleagues-page';
import { EmployeePage } from '../employee-page';
import { StaffImportPage } from '../import-page';
import { StaffImportsPage } from '../imports-page';
import { PeoplePage } from '../people-page';
import { AcademicTab } from '../tabs/academic-tab';
import { AccountTab } from '../tabs/account-tab';
import { PersonalTab } from '../tabs/personal-tab';

const forbidden = {
  status: 403,
  error: { code: 'STEP_UP_REQUIRED', message: 'Confirm your password to continue.' },
};

describe('IDs & Bank tab (SEC-02)', () => {
  it('shows masked values, Show asks for the password, shows the value, and masks it again after the timer', async () => {
    let stepped = false;
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}/restricted`]: { data: restrictedProfile },
      [`POST ${API}/auth/step-up`]: () => {
        stepped = true;
        return { data: { stepUpAt: new Date().toISOString(), validForSeconds: 300 } };
      },
      // The server refuses until a recent step-up exists, exactly like the real route.
      [`POST ${API}/employees/${EMPLOYEE_ID}/restricted/reveal`]: () =>
        stepped
          ? { data: { field: 'BANK_ACCOUNT_NUMBER', value: '000000005678', hideAfterSeconds: 1 } }
          : forbidden,
    });
    renderWithApp(
      <Ready>
        <PersonalTab employee={employeeProfile()} />
      </Ready>,
    );

    // Masked by default: nothing real is on the page.
    expect(await screen.findByText('•••• 5678')).toBeInTheDocument();
    expect(screen.getByText('••/••/1988')).toBeInTheDocument();
    expect(screen.getByText('XXXX XXXX 000X')).toBeInTheDocument();
    expect(screen.queryByText('000000005678')).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /show account number/i }));

    // The step-up dialog opens; a wrong flow can be cancelled, a right one reveals.
    const dialog = await screen.findByRole('dialog', { name: /confirm your password/i });
    await user.type(within(dialog).getByLabelText(/^password/i), 'Welcome@123');
    await user.click(within(dialog).getByRole('button', { name: /^confirm$/i }));

    expect(await screen.findByText('000000005678')).toBeInTheDocument();
    expect(screen.queryByText('•••• 5678')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /hide account number/i })).toBeInTheDocument();

    // After the time the server named, it is masked again without any click.
    await waitFor(() => expect(screen.queryByText('000000005678')).not.toBeInTheDocument(), {
      timeout: 3000,
    });
    expect(screen.getByText('•••• 5678')).toBeInTheDocument();
  });

  it('cancelling the password dialog reveals nothing and shows no error', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}/restricted`]: { data: restrictedProfile },
      [`POST ${API}/employees/${EMPLOYEE_ID}/restricted/reveal`]: forbidden,
    });
    renderWithApp(
      <Ready>
        <PersonalTab employee={employeeProfile()} />
      </Ready>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /show date of birth/i }));
    const dialog = await screen.findByRole('dialog', { name: /confirm your password/i });
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('••/••/1988')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Login tab (IAM-01)', () => {
  it('has no password input anywhere, and says that a job title grants no access', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}/user-account`]: {
        data: { account: null, defaultEmail: 'priya@greenfield.demo' },
      },
    });
    const { container } = renderWithApp(
      <Ready>
        <AccountTab employee={employeeProfile()} />
      </Ready>,
    );
    expect(await screen.findByRole('button', { name: /create login/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/sign-in email/i)).toHaveValue('priya@greenfield.demo');
    expect(screen.getByLabelText(/^role/i)).toBeInTheDocument();
    expect(screen.getAllByText(/job title doesn’t give any access/i).length).toBeGreaterThan(0);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
  });

  it('sends the chosen role and email only, and never a password', async () => {
    const api = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}/user-account`]: {
        data: { account: null, defaultEmail: 'priya@greenfield.demo' },
      },
      [`POST ${API}/employees/${EMPLOYEE_ID}/user-account`]: {
        status: 201,
        data: {
          userId: 'u9',
          email: 'priya@greenfield.demo',
          role: 'STAFF',
          status: 'PENDING_ACTIVATION',
        },
      },
    });
    renderWithApp(
      <Ready>
        <AccountTab employee={employeeProfile()} />
      </Ready>,
    );
    const user = userEvent.setup();
    await pickOption(user, await screen.findByLabelText(/^role/i), ROLE_LABELS.STAFF);
    await user.click(screen.getByRole('button', { name: /create login/i }));
    await waitFor(() => expect(api.callsTo('/user-account', 'POST')).toHaveLength(1));
    expect(api.callsTo('/user-account', 'POST')[0]!.body).toEqual({
      email: 'priya@greenfield.demo',
      role: 'STAFF',
    });
  });

  it('an active login offers suspend, change role and disable, with a last sign-in and still no password input', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}/user-account`]: {
        data: {
          account: {
            userId: 'u9',
            tenantId: 't1',
            email: 'priya@greenfield.demo',
            fullName: 'Priya Sharma',
            role: 'FACULTY',
            status: 'ACTIVE',
            personId: 'p1',
            lastLoginAt: '2026-11-10T09:00:00.000Z',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          defaultEmail: null,
        },
      },
    });
    const { container } = renderWithApp(
      <Ready>
        <AccountTab employee={employeeProfile()} />
      </Ready>,
    );
    expect(await screen.findByRole('button', { name: /suspend login/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /change role/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /disable login/i })).toBeInTheDocument();
    expect(screen.getByText('priya@greenfield.demo')).toBeInTheDocument();
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });
});

/** The employee code check: FAC-001 is taken, the next free teaching code is FAC-008. */
const codeCheck = ({ url }: { url: URL }) => {
  const code = url.searchParams.get('code')?.trim().toUpperCase() ?? null;
  if (!code) return { data: { code: null, valid: false, available: false, message: null, suggestion: url.searchParams.get('category') === 'FACULTY' ? 'FAC-008' : 'STF-003' } };
  const taken = code === 'FAC-001';
  return { data: { code, valid: true, available: !taken, message: taken ? 'This employee code is already in use.' : null, suggestion: taken ? 'FAC-008' : null } };
};

/** Opens the Add Employee drawer with empty lists; `handlers` replace or add answers. */
async function openAddEmployee(handlers: Handlers = {}) {
  const api = mockApi('SCHOOL_ADMIN', {
    [`GET ${API}/master/locations`]: { data: [] },
    [`GET ${API}/departments`]: { data: [] },
    [`GET ${API}/designations`]: { data: [] },
    [`GET ${API}/employees`]: { data: { items: [], page: 1, pageSize: 100, total: 0 } },
    [`GET ${API}/employees/code-availability`]: codeCheck,
    ...handlers,
  });
  renderWithApp(
    <Ready>
      <AddEmployeeDrawer open onOpenChange={vi.fn()} />
    </Ready>,
  );
  const user = userEvent.setup();
  const drawer = await screen.findByRole('dialog', { name: /add employee/i });
  return { api, user, drawer };
}

describe('Add employee drawer (FSM-01)', () => {
  it('picking a category fills in the next free code, and a taken code offers the next free one', async () => {
    const { user, drawer } = await openAddEmployee();
    const code = within(drawer).getByLabelText(/^employee code/i);

    await pickOption(user, within(drawer).getByLabelText(/^category/i), EMPLOYEE_CATEGORY_LABELS.FACULTY);
    await waitFor(() => expect(code).toHaveValue('FAC-008'));
    expect(await within(drawer).findByText(/suggested for you and free to use/i)).toBeInTheDocument();

    // Typing a code someone already has offers the free one instead.
    await user.clear(code);
    await user.type(code, 'fac-001');
    expect(await within(drawer).findByText(/someone already has this code/i)).toBeInTheDocument();
    await user.click(within(drawer).getByRole('button', { name: 'Use FAC-008' }));
    expect(code).toHaveValue('FAC-008');
  });

  it('when there are no departments or designations, offers to add the suggested lists in one click', async () => {
    let departments: { departmentId: string; code: string; name: string; status: string }[] = [];
    const { api, user, drawer } = await openAddEmployee({
      [`GET ${API}/departments`]: () => ({ data: departments }),
      [`GET ${API}/designations`]: { data: [{ designationId: 'g1', code: 'PGT', name: 'PGT', status: 'ACTIVE' }] },
      [`POST ${API}/departments/suggested`]: () => {
        departments = [{ departmentId: 'd1', code: 'ACADEMICS', name: 'Academics', status: 'ACTIVE' }];
        return { status: 201, data: { created: departments, skipped: 0 } };
      },
    });
    await user.type(within(drawer).getByLabelText(/^first name/i), 'Priya');
    await user.type(within(drawer).getByLabelText(/^last name/i), 'Sharma');
    await pickOption(user, within(drawer).getByLabelText(/^category/i), EMPLOYEE_CATEGORY_LABELS.FACULTY);
    await waitFor(() => expect(within(drawer).getByLabelText(/^employee code/i)).toHaveValue('FAC-008'));
    await user.click(within(drawer).getByRole('button', { name: /^next/i }));

    expect(await within(drawer).findByText(/your school has no departments yet/i)).toBeInTheDocument();
    expect(within(drawer).queryByText(/your school has no designations yet/i)).not.toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: /set up your own list/i })).toHaveAttribute('href', '/people/settings');
    await user.click(within(drawer).getByRole('button', { name: /add suggested departments/i }));
    await waitFor(() => expect(api.callsTo('/departments/suggested', 'POST')).toHaveLength(1));
    await waitFor(() => expect(within(drawer).queryByText(/your school has no departments yet/i)).not.toBeInTheDocument());
  });

  it('shows field errors on the first step and does not move on until they are fixed', async () => {
    const { user, drawer } = await openAddEmployee();
    // Joining date starts as today, so it isn't one of the errors.
    expect(within(drawer).getByLabelText(/^joining date/i)).toHaveValue(new Date().toLocaleDateString('en-CA'));
    await user.click(within(drawer).getByRole('button', { name: /^next/i }));

    expect(await within(drawer).findByText('First name is required.')).toBeInTheDocument();
    expect(within(drawer).getByText('Last name is required.')).toBeInTheDocument();
    expect(within(drawer).getByText('Choose Teaching staff or Non-teaching staff.')).toBeInTheDocument();
    expect(within(drawer).getByText('Employee code is required.')).toBeInTheDocument();
    // Still on step 1: the placement fields have not appeared.
    expect(within(drawer).queryByLabelText(/primary location/i)).not.toBeInTheDocument();

    // A code in the wrong shape is caught as well.
    await user.type(within(drawer).getByLabelText(/first name/i), 'Priya');
    await user.type(within(drawer).getByLabelText(/last name/i), 'Sharma');
    await pickOption(user, within(drawer).getByLabelText(/^category/i), EMPLOYEE_CATEGORY_LABELS.FACULTY);
    await user.clear(within(drawer).getByLabelText(/^employee code/i));
    await user.type(within(drawer).getByLabelText(/^employee code/i), 'bad code!');
    await user.click(within(drawer).getByRole('button', { name: /^next/i }));
    expect(
      await within(drawer).findByText(/Use up to 20 letters, numbers, hyphens or slashes/),
    ).toBeInTheDocument();
  });
});

describe('Self-service profile (FSM-06, FSM-07)', () => {
  it('Request change for bank details asks for the password, then shows the request as pending', async () => {
    let stepped = false;
    let created: ProfileChangeRequestDTO | null = null;
    const api = mockApi('FACULTY', {
      [`GET ${API}/me/profile`]: () => ({
        data: selfProfile({ pendingRequests: created ? [created] : [] }),
      }),
      [`GET ${API}/me/profile-change-requests`]: () => ({ data: created ? [created] : [] }),
      [`GET ${API}/me/documents`]: { data: [] },
      [`POST ${API}/auth/step-up`]: () => {
        stepped = true;
        return { data: { stepUpAt: new Date().toISOString(), validForSeconds: 300 } };
      },
      [`POST ${API}/me/profile-change-requests`]: ({ body }) => {
        if (!stepped) return forbidden;
        created = {
          changeRequestId: 'r1',
          employeeId: EMPLOYEE_ID,
          employeeCode: 'FAC-001',
          employeeName: 'Priya Sharma',
          fieldCategory: 'BANK_DETAILS',
          status: 'PENDING',
          currentDisplay: 'Demo Bank •••• 5678 · TEST0000001',
          proposedDisplay: 'Other Bank •••• 7777 · TEST0000002',
          reason: (body as { reason?: string }).reason ?? null,
          requestedAt: '2026-11-16T09:00:00.000Z',
          decidedAt: null,
          decidedByName: null,
          decisionNote: null,
        };
        return { status: 201, data: created };
      },
    });
    renderWithApp(
      <Ready>
        <MyProfilePage />
      </Ready>,
    );
    const user = userEvent.setup();
    // Masked values only; nothing real.
    expect(await screen.findByText('XXXX XXXX 000X')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /request change: bank details/i }));

    const form = await screen.findByRole('alertdialog');
    await user.clear(within(form).getByLabelText(/account number/i));
    await user.type(within(form).getByLabelText(/account number/i), '000000007777');
    await user.type(within(form).getByLabelText(/ifsc code/i), 'TEST0000002');
    await user.type(within(form).getByLabelText(/bank name/i), 'Other Bank');
    await user.click(within(form).getByRole('button', { name: /send request/i }));

    // The server asks for step-up; the dialog appears; the request is retried once.
    const stepUp = await screen.findByRole('dialog', { name: /confirm your password/i });
    await user.type(within(stepUp).getByLabelText(/^password/i), 'Welcome@123');
    await user.click(within(stepUp).getByRole('button', { name: /^confirm$/i }));

    const list = await screen.findByRole('list', { name: /your change requests/i });
    expect(within(list).getByText('Pending')).toBeInTheDocument();
    expect(within(list).getByText(/Other Bank •••• 7777/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /request change: bank details/i })).toBeDisabled();
    expect(api.callsTo('/me/profile-change-requests', 'POST')).toHaveLength(2); // refused once, then accepted
    // The raw account number never appears in the page afterwards.
    expect(document.body.textContent).not.toContain('000000007777');
  });
});

describe('Faculty sees no admin controls (RBAC)', () => {
  it('the colleague directory has no Add, Export or admin links', async () => {
    mockApi('FACULTY', {
      [`GET ${API}/employees`]: {
        data: {
          items: [
            {
              ...employeeProfile({
                fullName: 'Rohan Gill',
                displayName: 'Rohan Gill',
                employeeCode: 'STF-001',
              }),
              personal: undefined,
            },
          ],
          page: 1,
          pageSize: 12,
          total: 1,
        },
      },
    });
    renderWithApp(
      <Ready>
        <ColleaguesPage />
      </Ready>,
    );
    expect(await screen.findByText('Rohan Gill')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add employee/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /rohan gill/i })).not.toBeInTheDocument(); // cards, not links to full records
  });

  it('an administrators-only people URL is Not Found for Faculty and the restricted page for Parents', async () => {
    const routes = (
      <Routes>
        <Route element={<RequireAuth />}>
          <Route path="/people" element={<RequirePeopleAdmin />}>
            <Route index element={<p>Directory for admins</p>} />
            <Route path=":employeeId" element={<p>Employee record</p>} />
          </Route>
          <Route path="/restricted" element={<p>Administrators only</p>} />
        </Route>
        <Route path="/login" element={<p>Sign in</p>} />
      </Routes>
    );

    mockApi('FACULTY', {});
    const faculty = renderWithApp(routes, { route: `/people/${EMPLOYEE_ID}` });
    expect(
      await screen.findByRole('heading', { name: /lost in the schoolverse/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Employee record')).not.toBeInTheDocument();
    faculty.unmount();

    mockApi('PARENT', {});
    renderWithApp(routes, { route: '/people' });
    expect(await screen.findByText('Administrators only')).toBeInTheDocument();
    vi.unstubAllGlobals();

    mockApi('SCHOOL_ADMIN', {});
    renderWithApp(routes, { route: '/people' });
    expect(await screen.findByText('Directory for admins')).toBeInTheDocument();
  });
});

describe('List and Grid views', () => {
  afterEach(() => localStorage.clear());

  it('Faculty & Staff starts as the full list; Grid shows a photo card per person that opens their record, and the choice is remembered', async () => {
    const user = userEvent.setup();
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees`]: { data: { items: [employeeProfile()], page: 1, pageSize: 20, total: 1 } },
      [`GET ${API}/departments`]: { data: [] },
      [`GET ${API}/designations`]: { data: [] },
      [`GET ${API}/master/locations`]: { data: [] },
    });
    const first = renderWithApp(<Ready><PeoplePage /></Ready>, { route: '/people' });
    const table = await screen.findByRole('table', { name: 'Faculty and staff' });
    expect(within(table).getByRole('columnheader', { name: 'Department' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Grid' }));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = within(screen.getByRole('list', { name: 'Faculty and staff' })).getByRole('listitem');
    expect(within(card).getByRole('link', { name: 'Priya Sharma' })).toHaveAttribute('href', `/people/${EMPLOYEE_ID}`);
    expect(card).toHaveTextContent(/FAC-001 · PGT/);
    expect(card).toHaveTextContent('Academics');
    expect(card).toHaveTextContent('Mohali Campus');
    // The status is an icon right after the name; the word is its name and hover hint.
    expect(within(card).getByRole('img', { name: /active/i })).toHaveAttribute('title', expect.stringMatching(/active/i));
    first.unmount();

    renderWithApp(<Ready><PeoplePage /></Ready>, { route: '/people' });
    expect(await screen.findByRole('list', { name: 'Faculty and staff' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Grid' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('Colleagues starts as photo cards; List shows every field in columns, and neither view links to full records', async () => {
    const user = userEvent.setup();
    mockApi('FACULTY', {
      [`GET ${API}/employees`]: { data: { items: [{ ...employeeProfile({ fullName: 'Rohan Gill', displayName: 'Rohan Gill', officialPhone: '+919876543210' }), personal: undefined }], page: 1, pageSize: 12, total: 1 } },
    });
    renderWithApp(<Ready><ColleaguesPage /></Ready>);
    const card = within(await screen.findByRole('list', { name: 'Colleagues' })).getByRole('listitem');
    expect(card).toHaveTextContent('Rohan Gill');
    expect(within(card).getByRole('link', { name: 'priya@greenfield.demo' })).toHaveAttribute('href', 'mailto:priya@greenfield.demo');
    expect(screen.getByRole('button', { name: 'Grid' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'List' }));
    const table = screen.getByRole('table', { name: 'Colleagues' });
    for (const name of ['Name', 'Department', 'Email', 'Phone', 'Location']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /rohan gill/i })).toHaveTextContent('Mohali Campus');
    expect(screen.queryByRole('link', { name: /rohan gill/i })).not.toBeInTheDocument();
  });
});

describe('Classes & Subjects tab (FSM-04)', () => {
  const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const CLASS = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const MOH = employeeProfile().primaryLocation!.locationId;
  const session = { academicSessionId: SESSION, name: '2026-27', status: 'ACTIVE', isCurrent: true, startDate: '2026-04-01', endDate: '2027-03-31', locations: [{ locationId: MOH, locationName: 'Mohali Campus' }] };
  const offering = (id: string, extra: object) => ({ classOfferingId: CLASS, status: 'ACTIVE', ...extra, [id.startsWith('s') ? 'sectionOfferingId' : 'subjectOfferingId']: id });

  it('with no published session, says why and links to Academic Setup', async () => {
    mockApi('SCHOOL_ADMIN', { [`GET ${API}/academic-sessions`]: { data: [{ ...session, status: 'DRAFT', isCurrent: false }] } });
    renderWithApp(
      <Ready>
        <AcademicTab employee={employeeProfile()} />
      </Ready>,
    );
    expect(await screen.findByText('No published session yet')).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: /about classes & subjects/i })).toHaveTextContent('Required');
    expect(screen.getByRole('link', { name: /go to academic setup/i })).toHaveAttribute('href', '/academics');
  });

  it('two subjects for two sections is one save of four assignments', async () => {
    const api = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions`]: { data: [session] },
      [`GET ${API}/employees/${EMPLOYEE_ID}/academic-assignments`]: { data: [] },
      [`GET ${API}/academic-sessions/${SESSION}/class-offerings`]: { data: [{ classOfferingId: CLASS, locationId: MOH, displayName: 'Class 8', status: 'ACTIVE' }] },
      [`GET ${API}/class-offerings/${CLASS}/sections`]: { data: [offering('sA', { displayName: '8-A' }), offering('sB', { displayName: '8-B' })] },
      [`GET ${API}/class-offerings/${CLASS}/subjects`]: { data: [offering('jM', { subjectName: 'Mathematics' }), offering('jS', { subjectName: 'Science' })] },
      [`POST ${API}/employees/${EMPLOYEE_ID}/academic-assignments`]: ({ body }) => ({ status: 201, data: (body as { items: unknown[] }).items }),
    });
    renderWithApp(
      <Ready>
        <AcademicTab employee={employeeProfile()} />
      </Ready>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /assign classes/i }));
    const drawer = await screen.findByRole('dialog', { name: /assign classes/i });
    // The role is chosen from cards, and the chosen one is explained in plain words underneath.
    expect(within(drawer).getByRole('radio', { name: /subject teacher/i })).toBeChecked();
    expect(within(drawer).getByText(/maths for 8-a and 8-b/i)).toBeInTheDocument();
    await user.click(within(drawer).getByText('Class teacher'));
    expect(within(drawer).getByText(/in charge of a section/i)).toBeInTheDocument();
    await user.click(within(drawer).getByText('Subject teacher'));
    expect(within(drawer).getByRole('radio', { name: /subject teacher/i })).toBeChecked();
    // Before a class is picked, the last step says what to do instead of being missing.
    expect(within(drawer).getByText(/choose a class first/i)).toBeInTheDocument();
    await pickOption(user, within(drawer).getByLabelText(/^class\W*$/i), 'Class 8');
    const sections = await within(drawer).findByRole('group', { name: /sections/i });
    await user.click(within(sections).getByRole('button', { name: 'Select All' }));
    expect(within(sections).getByText('2 of 2 picked')).toBeInTheDocument();
    const subjects = within(drawer).getByRole('group', { name: /subjects/i });
    await user.click(within(subjects).getByRole('button', { name: 'Select All' }));
    expect(within(drawer).getByText(/Mathematics, Science for 8-A, 8-B/)).toBeInTheDocument();
    // Dates are tucked away: the whole session is the default.
    expect(within(drawer).queryByLabelText(/starts on/i)).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole('button', { name: 'Assign 4' }));

    await waitFor(() => expect(api.callsTo('/academic-assignments', 'POST')).toHaveLength(1));
    expect(api.callsTo('/academic-assignments', 'POST')[0]!.body).toEqual({
      items: [
        { assignmentType: 'SUBJECT_FACULTY', sectionId: 'sA', subjectOfferingId: 'jM' },
        { assignmentType: 'SUBJECT_FACULTY', sectionId: 'sA', subjectOfferingId: 'jS' },
        { assignmentType: 'SUBJECT_FACULTY', sectionId: 'sB', subjectOfferingId: 'jM' },
        { assignmentType: 'SUBJECT_FACULTY', sectionId: 'sB', subjectOfferingId: 'jS' },
      ],
    });
  });

  it('a head of department picks subjects for one class, not sections; co-class teacher is not offered', async () => {
    const api = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions`]: { data: [session] },
      [`GET ${API}/employees/${EMPLOYEE_ID}/academic-assignments`]: { data: [] },
      [`GET ${API}/academic-sessions/${SESSION}/class-offerings`]: { data: [{ classOfferingId: CLASS, locationId: MOH, displayName: 'Class 8', status: 'ACTIVE' }, { classOfferingId: 'c9', locationId: 'another-campus', displayName: 'Class 9', status: 'ACTIVE' }] },
      [`GET ${API}/class-offerings/${CLASS}/sections`]: { data: [offering('sA', { displayName: '8-A' })] },
      [`GET ${API}/class-offerings/${CLASS}/subjects`]: { data: [offering('jM', { subjectName: 'Mathematics' }), offering('jS', { subjectName: 'Science' })] },
      [`POST ${API}/employees/${EMPLOYEE_ID}/academic-assignments`]: ({ body }) => ({ status: 201, data: (body as { items: unknown[] }).items }),
    });
    renderWithApp(
      <Ready>
        <AcademicTab employee={employeeProfile()} />
      </Ready>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /assign classes/i }));
    const dialog = await screen.findByRole('dialog', { name: /assign classes/i });
    expect(within(dialog).getAllByRole('radio').map((r) => r.getAttribute('value'))).toEqual(['SUBJECT_FACULTY', 'CLASS_TEACHER', 'HOD', 'COORDINATOR']);
    expect(within(dialog).queryByText(/co-class teacher/i)).not.toBeInTheDocument();
    // No location to pick: the classes come from the campus they work at, which the heading names.
    expect(within(dialog).queryByLabelText(/^location/i)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Mohali Campus/)).toBeInTheDocument();
    // Only classes at the campus they work at are offered.
    await user.click(within(dialog).getByLabelText(/^class\W*$/i));
    expect(await screen.findByRole('option', { name: /Class 8/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Class 9/ })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(within(dialog).getByText('Head of department'));
    expect(within(dialog).getByText(/choose a class first\. its subjects show here/i)).toBeInTheDocument();
    await pickOption(user, within(dialog).getByLabelText(/^class\W*$/i), 'Class 8');
    const subjects = await within(dialog).findByRole('group', { name: /subjects/i });
    expect(within(dialog).queryByRole('group', { name: /sections/i })).not.toBeInTheDocument();
    // Saving with no subject says what is missing.
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    expect(await within(dialog).findByText('Choose at least one subject.')).toBeInTheDocument();
    await user.click(within(subjects).getByRole('button', { name: 'Select All' }));
    expect(within(dialog).getByText(/Head of department for Mathematics, Science in Class 8/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Assign 2' }));

    await waitFor(() => expect(api.callsTo('/academic-assignments', 'POST')).toHaveLength(1));
    expect(api.callsTo('/academic-assignments', 'POST')[0]!.body).toEqual({
      items: [
        { assignmentType: 'HOD', classOfferingId: CLASS, subjectOfferingId: 'jM' },
        { assignmentType: 'HOD', classOfferingId: CLASS, subjectOfferingId: 'jS' },
      ],
    });
  });

  it('numbers the rows and sorts them by class, then section, then subject', async () => {
    const a = (id: string, schoolClassName: string, sectionName: string | null, subjectName: string | null) => ({
      academicAssignmentId: id, employeeId: EMPLOYEE_ID, academicSessionId: SESSION, locationId: MOH, locationCode: 'MOH',
      schoolClassName, sectionCode: sectionName, sectionName, subjectName, assignmentType: 'SUBJECT_FACULTY',
      effectiveFrom: '2026-04-01', effectiveTo: null, status: 'ACTIVE',
    });
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions`]: { data: [session] },
      [`GET ${API}/employees/${EMPLOYEE_ID}/academic-assignments`]: {
        data: [
          a('1', 'Class 10', 'A', 'Maths'),
          a('2', 'Class 2', 'B', 'Maths'),
          a('3', 'Class 2', 'A', 'Science'),
          a('4', 'Class 2', 'A', 'English'),
          a('5', 'LKG', 'A', 'Rhymes'),
        ],
      },
    });
    renderWithApp(
      <Ready>
        <AcademicTab employee={employeeProfile()} />
      </Ready>,
    );
    const table = await screen.findByRole('table', { name: /classes and subjects/i });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell').slice(0, 3).map((c) => c.textContent))).toEqual([
      ['1', 'LKG · A', 'Rhymes'],
      ['2', 'Class 2 · A', 'English'],
      ['3', 'Class 2 · A', 'Science'],
      ['4', 'Class 2 · B', 'Maths'],
      ['5', 'Class 10 · A', 'Maths'],
    ]);
  });
});

describe('Employee record tabs', () => {
  it('Employment details sit on Overview, old ?tab=employment links land there, and tabs use plain names', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}`]: { data: employeeProfile() },
      [`GET ${API}/employees/${EMPLOYEE_ID}/location-assignments`]: { data: [] },
    });
    renderWithApp(
      <Ready>
        <Routes>
          <Route path="/people/:employeeId" element={<EmployeePage />} />
        </Routes>
      </Ready>,
      { route: `/people/${EMPLOYEE_ID}?tab=employment` },
    );
    expect(await screen.findByRole('tab', { name: /overview/i, selected: true })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Work details' })).toBeInTheDocument();
    expect(screen.getByText('Reports to')).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab').map((t) => t.textContent?.trim());
    expect(tabs).toEqual(['Overview', 'Classes & Subjects', 'Contact', 'IDs & Bank', 'Documents', 'Login', 'History']);
    expect(screen.getByRole('button', { name: 'What the statuses mean' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /record exit/i })).toBeInTheDocument();
  });

  it('shows the maximum workload for teaching staff only, and saves it from Edit work details', async () => {
    const api = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}`]: { data: employeeProfile({ maxWorkloadHours: 24 }) },
      [`GET ${API}/employees/${EMPLOYEE_ID}/location-assignments`]: { data: [] },
      [`GET ${API}/departments`]: { data: [] },
      [`GET ${API}/designations`]: { data: [] },
      [`PATCH ${API}/employees/${EMPLOYEE_ID}`]: ({ body }) => ({ data: employeeProfile(body as object) }),
    });
    renderWithApp(
      <Ready>
        <Routes>
          <Route path="/people/:employeeId" element={<EmployeePage />} />
        </Routes>
      </Ready>,
      { route: `/people/${EMPLOYEE_ID}` },
    );
    expect(await screen.findByText('24 hours a week')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^edit$/i }));
    const field = await screen.findByLabelText(/maximum workload/i);
    expect(field).toHaveValue(24);
    await user.clear(field);
    await user.type(field, '18');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(api.callsTo(`/employees/${EMPLOYEE_ID}`, 'PATCH')).toHaveLength(1));
    expect(api.callsTo(`/employees/${EMPLOYEE_ID}`, 'PATCH')[0]!.body).toEqual({ maxWorkloadHours: '18' });
  });

  it('hides the workload for non-teaching staff', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/employees/${EMPLOYEE_ID}`]: { data: employeeProfile({ employeeCategory: 'NON_TEACHING_STAFF' }) },
      [`GET ${API}/employees/${EMPLOYEE_ID}/location-assignments`]: { data: [] },
    });
    renderWithApp(
      <Ready>
        <Routes>
          <Route path="/people/:employeeId" element={<EmployeePage />} />
        </Routes>
      </Ready>,
      { route: `/people/${EMPLOYEE_ID}` },
    );
    expect(await screen.findByRole('heading', { name: 'Work details' })).toBeInTheDocument();
    expect(screen.queryByText('Maximum workload')).not.toBeInTheDocument();
  });
});

describe('Importing staff (FSI)', () => {
  const master = (name: string, status = 'ACTIVE') => ({ departmentId: name, designationId: name, code: name.toUpperCase(), name, status });
  const lists: Handlers = {
    [`GET ${API}/departments`]: { data: [master('Academics'), master('Old Wing', 'INACTIVE')] },
    [`GET ${API}/designations`]: { data: [master('PGT'), master('Clerk')] },
    [`GET ${API}/master/locations`]: { data: [{ locationId: 'l2', displayName: 'City Campus', locationCode: 'CTY', isPrimary: false }, { locationId: 'l1', displayName: 'Main Campus', locationCode: 'MAIN', isPrimary: true }] },
  };
  const summary = { total: 3, ready: 1, needsAttention: 2, imported: 0, skipped: 0, excluded: 0, message: '3 rows: 1 ready, 2 need attention' };
  const imp = (overrides: Partial<StaffImportDTO> = {}): StaffImportDTO => ({
    importId: 'imp1', fileName: 'staff.csv', mode: 'EXISTING_STAFF', status: 'VALIDATED', locationId: 'l1', headers: ['Name', 'DOJ', 'Dept'], ignoredHeaders: [],
    mapping: { firstName: 'Name', joiningDate: 'DOJ' }, missingRequired: [], summary, createdAt: '2026-12-17T10:00:00.000Z', ...overrides,
  });
  const row: StaffImportRowDTO = {
    rowId: 'r2', rowNumber: 2, status: 'NEEDS_ATTENTION', employeeId: null,
    values: { firstName: 'Amit Roy', employeeCategory: 'Teaching', joiningDate: '31/02/2020', departmentName: 'Sports', designationName: 'PGT' },
    source: { Name: 'Amit Roy', DOJ: '31/02/2020', Dept: 'Sports' },
    issues: [{ code: 'JOINING_DATE_INVALID', level: 'ERROR', field: 'joiningDate', message: '“31/02/2020” is not a date we can read.', suggestedFix: 'Write the day first.' }],
  };
  const openImport = (handlers: Handlers) => {
    const api = mockApi('SCHOOL_ADMIN', { ...lists, ...handlers });
    renderWithApp(
      <Routes>
        <Route path="/people/imports/:importId" element={<StaffImportPage />} />
      </Routes>,
      { route: '/people/imports/imp1' },
    );
    return api;
  };
  const review = (handlers: Handlers = {}) =>
    openImport({
      [`GET ${API}/employees/imports/imp1`]: { data: imp() },
      [`POST ${API}/employees/imports/imp1/validate`]: { data: imp() },
      [`GET ${API}/employees/imports/imp1/rows`]: { data: { items: [row], page: 1, pageSize: 25, total: 1 } },
      [`GET ${API}/employees/imports/imp1/issues`]: {
        data: {
          summary,
          groups: [
            {
              code: 'DEPARTMENT_UNKNOWN', level: 'ERROR', title: 'Department is missing or not on your list', suggestedFix: 'Choose one from your list.', count: 3, rowNumbers: [2, 3, 4], ignorable: false,
              values: [{ field: 'departmentName', value: 'Acadmics', count: 2, suggestion: 'Academics' }, { field: 'departmentName', value: 'Sports', count: 1, suggestion: null }],
            },
          ],
        },
      },
      ...handlers,
    });

  it('FSI-UI-1: the upload page offers the sample file and a popup with the school’s own values, ready to copy', async () => {
    mockApi('SCHOOL_ADMIN', { ...lists, [`GET ${API}/employees/imports`]: { data: [] } });
    renderWithApp(<StaffImportsPage />);
    const user = userEvent.setup();
    expect(screen.getByRole('link', { name: /download sample file/i })).toHaveAttribute('href', '/api/v1/employees/imports/template.csv');
    // The main campus is picked already.
    await waitFor(() => expect(screen.getByLabelText(/^location/i)).toHaveTextContent('Main Campus'));
    await user.click(screen.getByRole('button', { name: /upload and match columns/i }));
    expect(await screen.findByText('Choose the CSV file to upload.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /see allowed values/i }));
    const popup = await screen.findByRole('dialog', { name: /allowed values/i });
    const departments = within(popup).getByRole('region', { name: 'Department' });
    expect(within(departments).getByText('Academics')).toBeInTheDocument();
    expect(within(departments).queryByText('Old Wing')).not.toBeInTheDocument(); // inactive ones cannot be used
    expect(within(popup).getByRole('region', { name: 'Category' })).toHaveTextContent('Non-teaching staff');
    await user.click(within(popup).getByRole('button', { name: /copy the designation list/i }));
    expect(await navigator.clipboard.readText()).toBe('PGT\nClerk');
    await user.click(within(popup).getByRole('button', { name: 'Copy Main Campus' }));
    expect(await navigator.clipboard.readText()).toBe('Main Campus');
  });

  it('FSI-UI-2: a school with no departments yet is told first and can add the common ones there', async () => {
    const api = mockApi('SCHOOL_ADMIN', {
      ...lists,
      [`GET ${API}/departments`]: { data: [] },
      [`GET ${API}/employees/imports`]: { data: [] },
      [`POST ${API}/departments/suggested`]: { data: { created: [master('Academics')], skipped: 0 } },
    });
    renderWithApp(<StaffImportsPage />);
    expect(await screen.findByText('You have no departments yet')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /add suggested departments/i }));
    await waitFor(() => expect(api.callsTo('/departments/suggested', 'POST')).toHaveLength(1));
  });

  it('FSI-UI-3: the matching step says what happens to missing columns and which private columns were not saved', async () => {
    const api = openImport({
      [`GET ${API}/employees/imports/imp1`]: { data: imp({ status: 'MAPPED', ignoredHeaders: ['PAN No', 'Salary'] }) },
      [`POST ${API}/employees/imports/imp1/map`]: { status: 400, error: { code: 'VALIDATION_FAILED', message: '“Name” is chosen for both First name and Last name.' } },
    });
    expect(await screen.findByText(/we did not read or save: PAN No, Salary/i)).toBeInTheDocument();
    expect(screen.getAllByText(/you can set it for everyone in the next step/i)).toHaveLength(3);
    const user = userEvent.setup();
    await pickOption(user, screen.getByLabelText('File column for Department'), 'Dept');
    await user.click(screen.getByRole('button', { name: /check the file/i }));
    expect(api.callsTo('/map', 'POST')[0]!.body).toMatchObject({ mapping: { firstName: 'Name', departmentName: 'Dept' } });
    expect(await screen.findByText(/is chosen for both/i)).toBeInTheDocument();
  });

  it('FSI-UI-4: the likely value is picked already, and a value that is really new can be added to the list', async () => {
    const api = review({ [`POST ${API}/employees/imports/imp1/bulk-fix`]: { data: { matched: 2, changed: 2 } }, [`POST ${API}/departments`]: { data: master('Sports') } });
    const user = userEvent.setup();
    const guess = await screen.findByLabelText('New department for “Acadmics”');
    expect(guess).toHaveTextContent('Academics');
    const line = (text: string) => within(screen.getByText(text).closest('li')!);
    expect(line('Department “Sports”').getByRole('button', { name: 'Change All' })).toBeDisabled();
    await user.click(line('Department “Acadmics”').getByRole('button', { name: 'Change All' }));
    await user.click(await screen.findByRole('button', { name: 'Change Rows' }));
    await waitFor(() => expect(api.callsTo('/bulk-fix', 'POST')[0]?.body).toEqual({ field: 'departmentName', from: 'Acadmics', to: 'Academics' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    const before = api.callsTo('/validate', 'POST').length;
    await user.click(line('Department “Sports”').getByRole('button', { name: /add as new department/i }));
    await user.click(await screen.findByRole('button', { name: 'Add Department' }));
    await waitFor(() => expect(api.callsTo('/departments', 'POST')[0]?.body).toEqual({ name: 'Sports', code: 'SPORTS' }));
    await waitFor(() => expect(api.callsTo('/validate', 'POST').length).toBe(before + 1));
  });

  it('FSI-UI-5: Fix Row puts the field with the problem first and says what is wrong; importing shows the numbers and where to go next', async () => {
    let done = false;
    const after = { ...summary, ready: 0, imported: 1, message: '3 rows: 0 ready, 2 need attention, 1 imported' };
    const api = review({
      [`PATCH ${API}/employees/imports/imp1/rows/r2`]: { data: row },
      [`GET ${API}/employees/imports/imp1`]: () => ({ data: done ? imp({ status: 'COMMITTED', summary: after }) : imp() }),
      [`GET ${API}/employees/imports/imp1/issues`]: () => ({ data: { summary: done ? after : summary, groups: [] } }),
      [`GET ${API}/employees/imports/imp1/preview`]: { data: { total: 3, eligible: 1, excluded: 0, needsAttention: 2, imported: 0, correctedRows: 0, codesToMake: 1, mode: 'EXISTING_STAFF', byCategory: [{ name: 'Teaching staff', count: 1 }], byLocation: [{ name: 'Main Campus', count: 1 }] } },
      [`POST ${API}/employees/imports/imp1/commit`]: () => {
        done = true;
        return { data: { imported: 1, skipped: 0, failed: 0, remaining: 0, summary: after } };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Fix Row' }));
    const dialog = await screen.findByRole('alertdialog', { name: /fix row 2/i });
    const date = within(dialog).getByLabelText(/^joining date/i);
    expect(within(dialog).getAllByRole('textbox')[0]).toBe(date);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/is not a date we can read/i);
    // The full name sits in one cell, so an empty Last name is fine. It is needed again when only one word is left.
    expect(within(dialog).getByLabelText(/^last name/i)).not.toBeRequired();
    await user.type(within(dialog).getByLabelText(/^first name/i), '{Backspace}{Backspace}{Backspace}{Backspace}');
    expect(within(dialog).getByLabelText(/^last name/i)).toBeRequired();
    await user.type(within(dialog).getByLabelText(/^first name/i), ' Roy');
    await user.clear(date);
    await user.type(date, '29/02/2020');
    await user.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.callsTo('/rows/r2', 'PATCH')[0]?.body).toEqual({ values: { joiningDate: '29/02/2020' } }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /import ready rows/i }));
    const preview = await screen.findByTestId('import-preview');
    expect(preview).toHaveTextContent('Main Campus: 1');
    expect(preview).toHaveTextContent(/codes we will make\s*1/i);
    await user.click(screen.getByRole('button', { name: 'Import 1 Person' }));
    expect(await screen.findByText(/1 person is now in Faculty & Staff/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /go to faculty & staff/i })).toHaveAttribute('href', '/people');
  });
});
