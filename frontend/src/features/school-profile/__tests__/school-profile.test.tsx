import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { location, school, SCHOOL_ID } from '@/test/fixtures';
import { API, mockApi, renderWithApp } from '@/test/utils';
import { AppShell } from '@/layouts/app-shell';
import { RequireAuth, RequireSetupAccess } from '@/routes/guards';
import { SchoolProfilePage } from '../school-profile-page';

const OTHER_ID = '33333333-3333-4333-8333-333333333333';
const base = {
  [`GET ${API}/schools/current`]: { data: school },
  [`GET ${API}/schools/${SCHOOL_ID}/identifiers`]: { data: [] },
  [`GET ${API}/schools/${SCHOOL_ID}/locations`]: { data: { items: [location()], page: 1, pageSize: 100, total: 1 } },
};

describe('School Profile page', () => {
  it('shows the unsaved-changes bar and saves only the fields that changed', async () => {
    const api = mockApi('SCHOOL_ADMIN', {
      ...base,
      [`PATCH ${API}/schools/${SCHOOL_ID}`]: { data: { ...school, displayName: 'Greenfield Senior School' } },
    });
    const user = userEvent.setup();
    renderWithApp(<SchoolProfilePage />, { route: '/school-setup/profile' });

    const name = await screen.findByLabelText(/^school name/i);
    expect(screen.queryByRole('region', { name: /unsaved changes/i })).not.toBeInTheDocument();

    await user.clear(name);
    await user.type(name, 'Greenfield Senior School');
    expect(await screen.findByRole('region', { name: /unsaved changes/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(api.callsTo(`/schools/${SCHOOL_ID}`, 'PATCH')).toHaveLength(1));
    expect(api.callsTo(`/schools/${SCHOOL_ID}`, 'PATCH')[0]!.body).toEqual({ displayName: 'Greenfield Senior School' });
    await waitFor(() => expect(screen.queryByRole('region', { name: /unsaved changes/i })).not.toBeInTheDocument());
  });

  it('the school days are day buttons saved with the rest of the form, and at least one day is needed', async () => {
    const api = mockApi('SCHOOL_ADMIN', { ...base, [`PATCH ${API}/schools/${SCHOOL_ID}`]: { data: { ...school, defaultSchoolDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'] } } });
    const user = userEvent.setup();
    renderWithApp(<SchoolProfilePage />, { route: '/school-setup/profile' });
    const days = await screen.findByRole('group', { name: 'School days' });
    const day = (name: string) => within(days).getByRole('button', { name });
    expect(day('Sat')).toHaveAttribute('aria-pressed', 'true');
    expect(day('Sun')).toHaveAttribute('aria-pressed', 'false');
    for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) await user.click(day(d));
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText(/at least one school day/i)).toBeInTheDocument();
    expect(api.callsTo(`/schools/${SCHOOL_ID}`, 'PATCH')).toHaveLength(0);
    for (const d of ['Fri', 'Mon', 'Tue', 'Wed', 'Thu']) await user.click(day(d));
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(api.callsTo(`/schools/${SCHOOL_ID}`, 'PATCH')).toHaveLength(1));
    expect(api.callsTo(`/schools/${SCHOOL_ID}`, 'PATCH')[0]!.body).toEqual({ defaultSchoolDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'] });
  });

  it('a campus can have its own school days, and a day that still has lessons is refused with the reason', async () => {
    const other = location({ locationId: OTHER_ID, displayName: 'Delhi Campus', locationCode: 'DEL', isPrimary: false });
    const refused = 'Delhi Campus has 3 lessons on Saturday in its timetable. Take them out first.';
    let ok = false;
    const api = mockApi('SCHOOL_ADMIN', {
      ...base,
      [`GET ${API}/schools/${SCHOOL_ID}/locations`]: { data: { items: [location(), other], page: 1, pageSize: 100, total: 2 } },
      [`PATCH ${API}/locations/${OTHER_ID}`]: () => (ok ? { data: { ...other, schoolDaysOverride: ['MON', 'TUE', 'WED', 'THU', 'FRI'] } } : { status: 409, error: { code: 'OPERATING_DAY_IN_USE', message: refused } }),
    });
    const user = userEvent.setup();
    renderWithApp(<SchoolProfilePage />, { route: '/school-setup/profile' });
    const list = await screen.findByRole('list', { name: 'Days for each campus' });
    expect(within(list).getAllByText(/Same as the school/)).toHaveLength(2);
    await user.click(within(list).getByRole('button', { name: 'Change school days for Delhi Campus' }));
    const dialog = await screen.findByRole('dialog', { name: 'School days for Delhi Campus' });
    expect(within(dialog).getByText('(Mon to Sat)')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: /same as the school/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Sat' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save School Days' }));
    expect(await within(dialog).findByText(refused)).toBeInTheDocument();
    ok = true;
    await user.click(within(dialog).getByRole('button', { name: 'Save School Days' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.callsTo(`/locations/${OTHER_ID}`, 'PATCH').at(-1)!.body).toEqual({ schoolDaysOverride: ['MON', 'TUE', 'WED', 'THU', 'FRI'] });
  });

  it('puts server field errors on the matching input', async () => {
    mockApi('SCHOOL_ADMIN', {
      ...base,
      [`PATCH ${API}/schools/${SCHOOL_ID}`]: { status: 409, error: { code: 'SCHOOL_CODE_TAKEN', message: 'This School code is already taken', details: { fields: { schoolCode: 'This School code is already taken' } } } },
    });
    const user = userEvent.setup();
    renderWithApp(<SchoolProfilePage />, { route: '/school-setup/profile' });

    const code = await screen.findByLabelText(/^school code/i);
    await user.clear(code);
    await user.type(code, 'taken');
    await user.click(await screen.findByRole('button', { name: /save changes/i }));

    expect(await screen.findByText('This School code is already taken')).toBeInTheDocument();
    expect(code).toHaveAttribute('aria-invalid', 'true');
  });

  it('keeps School Setup for admins: Faculty and Staff are sent to the restricted page', async () => {
    for (const role of ['FACULTY', 'STAFF'] as const) {
      mockApi(role, base);
      const { unmount } = renderWithApp(
        <Routes>
          <Route path="/school-setup" element={<RequireSetupAccess />}>
            <Route path="profile" element={<SchoolProfilePage />} />
          </Route>
          <Route path="/restricted" element={<p>Restricted page</p>} />
        </Routes>,
        { route: '/school-setup/profile' },
      );
      expect(await screen.findByText('Restricted page')).toBeInTheDocument();
      expect(screen.queryByLabelText(/^school name/i)).not.toBeInTheDocument();
      unmount();
    }
  });

  it('offers to create the profile when the workspace has none yet', async () => {
    mockApi('SCHOOL_ADMIN', { [`GET ${API}/schools/current`]: { data: null } });
    renderWithApp(<SchoolProfilePage />, { route: '/school-setup/profile' });
    expect(await screen.findByRole('button', { name: /create school profile/i })).toBeInTheDocument();
  });

  it('shows the school logo on the sidebar card, and updates it as soon as the logo changes', async () => {
    const LOGO = '/uploads/t1/school-logos/new.png';
    mockApi('SCHOOL_ADMIN', {
      ...base,
      [`GET ${API}/schools/current`]: { data: { ...school, logoUrl: '/uploads/t1/school-logos/old.png' } },
      [`GET ${API}/schools/current/branding`]: { data: { displayName: school.displayName, logoUrl: '/uploads/t1/school-logos/old.png' } },
      [`GET ${API}/profile-change-requests`]: { data: [] },
      [`POST ${API}/schools/${SCHOOL_ID}/logo`]: { data: { ...school, logoUrl: LOGO } },
    });
    const user = userEvent.setup();
    renderWithApp(
      <Routes>
        <Route element={<RequireAuth />}>
          <Route element={<AppShell />}>
            <Route path="/school-setup/profile" element={<SchoolProfilePage />} />
          </Route>
        </Route>
      </Routes>,
      { route: '/school-setup/profile' },
    );

    // The sidebar card's image is the one labelled with the workspace name.
    const sidebarLogo = () => screen.findByRole('img', { name: 'Greenfield logo' });
    expect(await sidebarLogo()).toHaveAttribute('src', '/uploads/t1/school-logos/old.png');

    await user.upload(await screen.findByLabelText(/choose logo file/i), new File([new Uint8Array([137, 80, 78, 71])], 'logo.png', { type: 'image/png' }));
    await waitFor(async () => expect(await sidebarLogo()).toHaveAttribute('src', LOGO));
  });
});
