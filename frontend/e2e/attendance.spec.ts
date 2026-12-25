import { expect, test } from '@playwright/test';
import { chooseOption, expectToast, financeBar, login, pageAs, visualPage } from './helpers';

/**
 * Student attendance (Module 9, Parts 2 and 4). Runs in the first project, on the fresh seed: Mohali, 2026-27, and Priya
 * (`faculty@`) as class teacher of VIII-A. The admin publishes Daily rules (every day of the week, so the run works on any day,
 * and no same-day self-fix, so Priya's correction needs the admin), then Priya marks Arjun absent on a phone and submits. Part 4:
 * Arjun's parent (`parent@`) sees it and asks for three days of leave, the admin approves two, Priya asks for a correction, the
 * admin approves it, and the statement and shortage list show the new numbers.
 */

/** YYYY-MM-DD on this machine, n days from today. */
const isoIn = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('en-CA');
};
test.describe('attendance', () => {
  test.describe.configure({ mode: 'serial' });

  test('admin sets up and publishes the attendance rules', async ({ page }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/attendance/setup');
    await financeBar(page);
    await expect(page.getByTestId('rules-status')).toContainText('Not published yet');
    await expect(page.getByRole('region', { name: 'Before you start' })).toContainText('Attendance Rules');

    await page.getByRole('radio', { name: /once a day/i }).first().check();
    // Every day of the week, so the teacher has a roll call whatever day this runs.
    await page.getByRole('checkbox', { name: /same days as in school setup/i }).uncheck();
    const sunday = page.getByRole('checkbox', { name: 'Sunday' });
    if (!(await sunday.isChecked())) await sunday.check();
    await expect(page.getByTestId('sample-day')).toContainText('8-B was never submitted');
    // A teacher's fix must go to the admin, so the correction step below has someone to approve it.
    await page.getByRole('button', { name: /more options/i }).click();
    await page.getByRole('checkbox', { name: /fix their own register on the same day/i }).uncheck();

    await page.getByRole('button', { name: 'Publish Rules' }).click();
    const dialog = page.getByRole('dialog', { name: 'Publish these rules' });
    await expect(dialog.getByLabel(/^start date/i)).not.toHaveValue('');
    await dialog.getByRole('button', { name: 'Publish Rules' }).click();
    await expectToast(page, /attendance rules published/i);
    await expect(page.getByTestId('rules-status')).toContainText('Published · version 1');
  });

  test('a teacher marks Arjun absent on a phone and submits; the register shows as submitted', async ({ browser }) => {
    const { context, page, shot, noOverflow } = await visualPage(browser, 'attendance', 'phone', 390, 844);
    await login(page, 'faculty@greenfield.demo');

    // The home page offers the next class to mark.
    const next = page.getByRole('region', { name: 'Next class to mark' });
    await expect(next).toContainText(/students/);
    await next.getByRole('button', { name: /take attendance|continue/i }).click();

    await expect(page.getByTestId('register-note')).toContainText(/All \d+ are shown as Present/);
    await expect(page.getByTestId('count-ABSENT')).toHaveText('0');
    await shot('register');
    await noOverflow('register');

    await page.getByRole('button', { name: /^Absent: Arjun/ }).click();
    await expect(page.getByTestId('count-ABSENT')).toHaveText('1');
    await expect(page.getByTestId('save-state')).toContainText(/Saved \d\d:\d\d/);

    await page.getByRole('button', { name: 'Submit Attendance' }).click();
    const confirm = page.getByRole('dialog');
    await expect(confirm.getByLabel('Counts to submit')).toContainText('Absent1');
    await confirm.getByRole('button', { name: 'Submit Attendance' }).click();
    await expect(page.getByText(/^Submitted \d\d:\d\d · (\d+) of \1 marked$/)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Absent: / })).toHaveCount(0);
    await shot('submitted');
    await noOverflow('submitted');

    // Today lists 8-A as done, with View Register. (8-B and 8-C have no class teacher in the seed, so Priya, who teaches
    // them, takes their roll call too: they are still to do.)
    await page.goto('/attendance/today');
    const done = page.getByRole('region', { name: 'Done' });
    await expect(done.getByRole('listitem').filter({ hasText: '8-A · Roll call' })).toContainText(/Submitted \d\d:\d\d/);
    await expect(done.getByRole('button', { name: 'View Register' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Next class to mark' })).not.toContainText('8-A');
    await noOverflow('today');
    await context.close();
  });

  test('the parent sees the absence and asks for three days of leave', async ({ browser }) => {
    const { context, page, shot, noOverflow } = await visualPage(browser, 'attendance', 'phone', 390, 844);
    await login(page, 'parent@greenfield.demo');
    await page.getByRole('navigation', { name: 'Parent portal' }).getByRole('link', { name: 'Attendance' }).click();
    const arjun = page.getByRole('tab', { name: /Arjun/ });
    if (await arjun.count()) await arjun.click();
    await expect(page.getByTestId('parent-today')).toContainText(/Absent\s*updated \d\d:\d\d/);
    await expect(page.getByTestId('attendance-percent')).toHaveText('0%');
    await shot('parent');
    await noOverflow('parent');

    await page.getByRole('button', { name: 'Request Leave' }).click();
    const dialog = page.getByRole('dialog', { name: /request leave for arjun/i });
    await dialog.getByLabel(/^first day/i).fill(isoIn(1));
    await dialog.getByLabel(/^last day/i).fill(isoIn(3));
    await expect(dialog.getByTestId('leave-covers')).toContainText('Covers 3 school days.');
    await chooseOption(dialog.getByRole('combobox', { name: /^why/i }), 'Personal');
    await dialog.getByLabel(/note for the school/i).fill('Family wedding');
    await dialog.getByRole('button', { name: 'Send Request' }).click();
    await expectToast(page, /leave requested/i);
    await expect(page.getByRole('region', { name: 'My leave requests' })).toContainText('Waiting for the school');
    await context.close();
  });

  test('the admin approves two of the three days', async ({ page }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/attendance/leave');
    const row = page.getByRole('listitem').filter({ hasText: 'Arjun' }).filter({ hasText: '3 school days' });
    await row.getByRole('button', { name: 'Choose Days' }).click();
    const panel = page.getByRole('dialog', { name: /arjun.*leave/i });
    await expect(panel.getByRole('checkbox')).toHaveCount(3);
    await panel.getByRole('checkbox').last().uncheck();
    await panel.getByRole('button', { name: 'Approve Selected Days (2)' }).click();
    await expectToast(page, 'Approved 2 of 3 days.');
    await expect(row).toContainText('Some days approved');
  });

  test('the teacher asks for a correction and the admin approves it', async ({ browser }) => {
    const teacher = await pageAs(browser, 'faculty@greenfield.demo');
    await teacher.goto('/attendance/today');
    await teacher.getByRole('region', { name: 'Done' }).getByRole('listitem').filter({ hasText: '8-A · Roll call' }).getByRole('button', { name: 'View Register' }).click();
    await teacher.getByRole('button', { name: /request correction for arjun/i }).click();
    const ask = teacher.getByRole('dialog', { name: 'Request a correction' });
    await expect(ask.getByTestId('current-mark')).toContainText('Absent');
    await chooseOption(ask.getByRole('combobox', { name: /^right mark/i }), 'Present');
    await ask.getByLabel(/^why/i).fill('Came in at 9:20 with a note from the gate');
    await ask.getByRole('button', { name: 'Send Request' }).click();
    await expectToast(teacher, /correction requested/i);
    await expect(teacher.getByRole('region', { name: 'Correction requests' })).toContainText('Waiting for approval');
    await teacher.context().close();

    const { context, page, shot, noOverflow } = await visualPage(browser, 'attendance', 'desktop', 1280, 860);
    await login(page, 'admin@greenfield.demo');
    // Today is for teachers: the admin lands on the Attendance Log, opened on today.
    await page.goto('/attendance/today');
    await expect(page).toHaveURL(/\/attendance\/log$/);
    await expect(page.getByRole('list', { name: 'Registers' }).getByRole('listitem').filter({ hasText: '8-A · Roll call' })).toContainText('Submitted');
    await shot('log');
    await noOverflow('log');
    await page.goto('/attendance/operations');
    const corrections = page.getByRole('region', { name: /^Corrections/ });
    await corrections.getByRole('button', { name: /Change Absent to Present/ }).click();
    const panel = page.getByRole('dialog', { name: /Change Absent to Present/ });
    await expect(panel.getByLabel('Old and new mark')).toContainText('Absent');
    await shot('operations-panel');
    await panel.getByRole('button', { name: 'Approve' }).click();
    await expectToast(page, /correction approved/i);
    await noOverflow('operations');
    await context.close();
  });

  test('the student statement and the shortage list show the new numbers', async ({ browser }) => {
    for (const [label, width, height] of [['desktop', 1280, 860], ['phone', 390, 844]] as const) {
      const { context, page, shot, noOverflow } = await visualPage(browser, 'attendance', label, width, height);
      await login(page, 'admin@greenfield.demo');
      await page.goto('/students');
      await page.getByRole('textbox', { name: 'Search students' }).fill('Arjun');
      await page.getByRole('link', { name: 'Arjun Kaur' }).first().click();
      const panel = page.getByRole('region', { name: 'Attendance' });
      await expect(panel.getByTestId('attendance-percent')).toHaveText('100%');
      await expect(panel).toContainText('Present on 1 of 1 school day');
      await panel.getByRole('button', { name: 'Open Statement' }).click();
      await expect(page.getByRole('dialog', { name: /attendance statement: arjun/i }).getByRole('list', { name: 'Days' })).toContainText('Present');
      await shot('statement');
      await page.keyboard.press('Escape');

      await page.goto('/attendance/reports?type=shortage');
      const table = page.getByRole('region', { name: 'Shortage list' });
      const arjun = table.getByRole('row').filter({ hasText: 'Arjun Kaur' });
      await expect(arjun).toContainText('100');
      await expect(arjun).toContainText('Not enough days yet');
      await expect(page.getByRole('button', { name: 'Download CSV' })).toBeVisible();
      await shot('shortage');
      await noOverflow('shortage');
      await context.close();
    }
  });

  test('holidays have their own page', async ({ page }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/attendance/holidays');
    await expect(page.getByRole('heading', { name: 'Holidays' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Holidays' })).toContainText('Holiday list');
    await page.goto('/attendance/setup');
    await expect(page.getByRole('link', { name: 'Add it under Holidays' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add Holiday' })).toHaveCount(0);
  });

  test('a teacher cannot open the attendance setup', async ({ page }) => {
    await login(page, 'faculty@greenfield.demo');
    await page.goto('/attendance/setup');
    await expect(page).toHaveURL(/\/restricted$/);
  });
});
