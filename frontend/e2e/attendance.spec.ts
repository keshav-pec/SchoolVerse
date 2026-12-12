import { expect, test } from '@playwright/test';
import { expectToast, financeBar, login, visualPage } from './helpers';

/**
 * Student attendance (Module 9, Part 2). Runs in the first project, on the fresh seed: Mohali, 2026-27, and Priya
 * (`faculty@`) as class teacher of VIII-A. The admin publishes Daily rules (every day of the week, so the run works on any day),
 * then Priya marks one student absent on a phone-sized screen and submits.
 */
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
    await page.getByRole('checkbox', { name: /same days as the timetable/i }).uncheck();
    const sunday = page.getByRole('checkbox', { name: 'Sunday' });
    if (!(await sunday.isChecked())) await sunday.check();
    await expect(page.getByTestId('sample-day')).toContainText('8-B was never submitted');

    await page.getByRole('button', { name: 'Publish Rules' }).click();
    const dialog = page.getByRole('dialog', { name: 'Publish these rules' });
    await expect(dialog.getByLabel(/^start date/i)).not.toHaveValue('');
    await dialog.getByRole('button', { name: 'Publish Rules' }).click();
    await expectToast(page, /attendance rules published/i);
    await expect(page.getByTestId('rules-status')).toContainText('Published · version 1');
  });

  test('a teacher marks one student absent on a phone and submits; the register shows as submitted', async ({ browser }) => {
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

    await page.getByRole('button', { name: /^Absent: / }).first().click();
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

  test('a teacher cannot open the attendance setup', async ({ page }) => {
    await login(page, 'faculty@greenfield.demo');
    await page.goto('/attendance/setup');
    await expect(page).toHaveURL(/\/restricted$/);
  });
});
