import { expect, test, type Page } from '@playwright/test';
import { chooseOption, expectToast, financeBar, login, pageAs } from './helpers';

/**
 * Exams (Module 10, Part 2). Runs in its own project after the first one (people, students, spaces, timetable, attendance) and before the
 * specs that replace the 2026-27 session and deactivate Mohali. The e2e seed has no exam rules; approver@ holds the Exam Approver job.
 *
 * The admin starts the Exam Rules from the 80/20 starter for Class 8 and sends them for approval, approver@ approves, the admin puts
 * them in use and plans a Half-Yearly for Class 8: confirms the student lists, gives every paper a date and rooms, publishes the date
 * sheet, prints a section's hall tickets and releases them. Last, the exam is cancelled (nothing is deleted), so the later specs can still
 * deactivate Mohali and close the year.
 */

/** YYYY-MM-DD on this machine, n days from today. */
const isoIn = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('en-CA');
};
const START = 7;

/** Ticks rooms in the paper dialog until they have seats for everyone who sits the paper. */
async function pickRooms(page: Page) {
  const dialog = page.getByRole('dialog');
  const rooms = dialog.getByRole('checkbox');
  await expect(rooms.first()).toBeVisible();
  const count = await rooms.count();
  for (let i = 0; i < count; i++) {
    const hint = (await dialog.getByText(/seats picked for|Pick one or more rooms/).textContent()) ?? '';
    const m = hint.match(/(\d+) seats picked for (\d+)/);
    if (m && Number(m[1]) >= Number(m[2])) return;
    const room = rooms.nth(i);
    if (!(await room.textContent())?.includes('unknown') && !(await room.isChecked())) await room.check();
  }
}

test.describe('exams', () => {
  test.describe.configure({ mode: 'serial' });
  let examUrl = '';

  test('admin starts the Exam Rules from the 80/20 starter; approver@ approves; the admin puts them in use', async ({ page, browser }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/exams/rules');
    await financeBar(page);
    const start = page.getByRole('region', { name: 'Start your Exam Rules' });
    await start.getByRole('radio', { name: /marks \+ internal/i }).check();
    await start.getByRole('button', { name: 'Clear' }).click();
    await start.getByRole('checkbox', { name: 'Class 8', exact: true }).check();
    await start.getByRole('button', { name: 'Use This Starter' }).click();
    await expectToast(page, /draft rules created/i);

    await expect(page.getByTestId('rules-status')).toContainText('Example: check with your board.');
    await expect(page.getByRole('region', { name: /^Rules for/ }).first()).toContainText('Written');
    await page.getByLabel(/^checked by/i).fill('Anita Kapoor (Principal)');
    await page.getByRole('button', { name: /send for approval/i }).click();
    await expectToast(page, 'Sent for approval.');
    await expect(page.getByTestId('rules-status')).toContainText('Waiting for approval');
    await expect(page.getByTestId('rules-status')).not.toContainText('Example: check with your board.');

    // The second person approves.
    const approver = await pageAs(browser, 'approver@greenfield.demo');
    await approver.goto('/exams/rules');
    await financeBar(approver);
    await expect(approver.getByTestId('rules-status')).toContainText('Waiting for approval');
    await approver.getByRole('button', { name: /^approve$/i }).click();
    await expectToast(approver, 'Rules approved.');
    await expect(approver.getByTestId('rules-status')).toContainText('Approved · version 1');
    await approver.context().close();

    await page.reload();
    await page.getByRole('button', { name: 'Put In Use' }).click();
    await expectToast(page, 'Version 1 is now in use.');
    await expect(page.getByTestId('rules-status')).toContainText('In use · version 1');
  });

  test('admin creates a Half-Yearly for Class 8 and confirms the student lists', async ({ page }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/exams');
    await financeBar(page);
    // The toolbar's New Exam (Getting started offers one too while there are no exams).
    await page.getByRole('button', { name: 'New Exam', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New exam' });
    await dialog.getByLabel(/^exam name/i).fill('Half-Yearly');
    await chooseOption(dialog.getByRole('combobox', { name: /^kind of exam/i }), 'Half-Yearly');
    await dialog.getByRole('checkbox', { name: 'Class 8', exact: true }).check();
    await dialog.getByLabel(/^first day/i).fill(isoIn(START));
    await dialog.getByLabel(/^last day/i).fill(isoIn(START + 13));
    await dialog.getByLabel(/^marks due by/i).fill(isoIn(START + 20));
    await dialog.getByRole('button', { name: 'Create Exam' }).click();
    await expectToast(page, /Half-Yearly created with \d+ papers?/);
    await expect(page).toHaveURL(/\/exams\/[0-9a-f-]+\?step=students/);
    examUrl = new URL(page.url()).pathname;

    const sections = page.getByRole('tablist', { name: 'Sections' });
    await expect(sections.getByRole('tab').first()).toBeVisible();
    const all = page.getByRole('button', { name: 'Confirm All Lists' });
    if (await all.isVisible()) {
      await all.click();
      await expectToast(page, /lists? confirmed/);
    } else {
      await page.getByRole('button', { name: 'Confirm List' }).click();
      await expectToast(page, /list confirmed/);
    }
    for (const tab of await sections.getByRole('tab').all()) await expect(tab.getByLabel('Confirmed')).toBeVisible();
  });

  test('admin gives every paper a date and rooms, publishes the date sheet, then prints and releases the hall tickets', async ({ page }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto(`${examUrl}?step=date-sheet`);
    await expect(page.getByTestId('datesheet-status')).toContainText('Not published yet');
    await expect(page.getByRole('button', { name: /publish date sheet/i })).toBeDisabled();

    // One paper a day, so no student has two papers at once.
    for (let day = 0; ; day++) {
      const next = page.getByRole('button', { name: /^Edit .*/ }).filter({ hasText: 'Set Date' }).first();
      if (!(await next.isVisible())) break;
      const label = (await next.getAttribute('aria-label'))!;
      await next.click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/^date/i).fill(isoIn(START + day));
      await dialog.getByLabel(/^start time/i).fill('09:00');
      await pickRooms(page);
      await dialog.getByRole('button', { name: 'Save Paper' }).click();
      await expect(dialog).toBeHidden();
      // The list reloads: wait until this paper shows its date before looking for the next one.
      await expect(page.getByRole('button', { name: label, exact: true })).toHaveText(/Edit/);
      expect(day).toBeLessThan(14);
    }
    await expect(page.getByTestId('datesheet-status')).not.toContainText('to fix');
    await expect(page.getByRole('list', { name: 'Clashes' }).locator('.text-danger')).toHaveCount(0);

    await page.getByRole('button', { name: /publish date sheet/i }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByLabel(/^note/i).fill('First version');
    await confirm.getByRole('button', { name: /publish date sheet/i }).click();
    await expectToast(page, 'Date sheet published as version 1.');
    await expect(page.getByTestId('datesheet-status')).toContainText('Published · version 1');

    // Hall tickets: preview a section, print it, release them.
    await page.getByRole('navigation', { name: 'Planner steps' }).getByRole('button', { name: /hall tickets/i }).click();
    await expect(page.getByTestId('ticket-count')).toContainText(/\d+ hall tickets? for 8-/);
    await expect(page.getByRole('article').first()).toContainText('Half-Yearly');
    await page.evaluate(() => {
      (window as unknown as { printed: number }).printed = 0;
      window.print = () => void ((window as unknown as { printed: number }).printed += 1);
    });
    await page.getByRole('button', { name: 'Print Section' }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    await page.getByRole('button', { name: 'Release Hall Tickets' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Release Hall Tickets' }).click();
    await expectToast(page, 'Hall tickets released.');
    await expect(page.getByText(/^Released /)).toBeVisible();

    // The overview shows it as ready, and so does Home.
    await page.goto('/exams');
    await financeBar(page);
    await expect(page.getByTestId('next-step')).toContainText('Ready for exam day');
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Upcoming exams' })).toContainText('Half-Yearly');
  });

  test('admin cancels the exam with a reason; it stays in the list as Cancelled', async ({ page }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto(`${examUrl}?step=details`);
    await page.getByRole('button', { name: 'Cancel Exam' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel(/^reason/i).fill('Practice run for the e2e tests');
    await dialog.getByRole('button', { name: 'Cancel Exam' }).click();
    await expectToast(page, /exam cancelled/i);
    await page.goto('/exams');
    await financeBar(page);
    await expect(page.getByRole('region', { name: 'All exams' })).toContainText('Cancelled');
  });
});
