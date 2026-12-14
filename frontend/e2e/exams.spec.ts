import { expect, test, type Locator, type Page } from '@playwright/test';
import { chooseOption, expectToast, financeBar, login, pageAs, schoolDate, visualPage } from './helpers';

/**
 * Exams (Module 10, Parts 2 and 4). Runs in its own project after the first one (people, students, spaces, timetable, attendance) and before the
 * specs that replace the 2026-27 session and deactivate Mohali. The e2e seed has no exam rules; approver@ holds the Exam Approver job.
 *
 * The admin starts the Exam Rules from the 80/20 starter for Class 8 and sends them for approval, approver@ approves, the admin puts
 * them in use and plans a Half-Yearly for Class 8: confirms the student lists, gives every paper a date and rooms, publishes the date
 * sheet, prints a section's hall tickets and releases them. Part 4: today's Maths paper gets seats and Priya (`faculty@`) on duty; she
 * submits the exam-day register with one 8-A student absent. The admin opens marks entry; Priya enters 8-A Maths (a 0, the absent
 * student's AB, the rest typed, Internal pasted) and submits; the admin sends one mark back, Priya fixes it, approver@ approves. Last, the
 * exam is cancelled (nothing is deleted), so the later specs can still deactivate Mohali and close the year.
 */

/** The school's date n days from today: the first paper is today, so its exam-day register can be taken. */
const isoIn = (n: number) => schoolDate(n);
const START = 0;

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

    const setPaper = async (button: Locator, date: string) => {
      const label = (await button.getAttribute('aria-label'))!;
      await button.click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/^date/i).fill(date);
      await dialog.getByLabel(/^start time/i).fill('09:00');
      await pickRooms(page);
      await dialog.getByRole('button', { name: 'Save Paper' }).click();
      await expect(dialog).toBeHidden();
      // The list reloads: wait until this paper shows its date before looking for the next one.
      await expect(page.getByRole('button', { name: label, exact: true })).toHaveText(/Edit/);
    };
    // Maths Written is today (Part 4 takes its exam-day register); then one paper a day, so no student has two papers at once.
    await setPaper(page.getByRole('button', { name: /^Edit Class 8 · Mathematics · Written/ }), isoIn(START));
    for (let day = 1; ; day++) {
      const next = page.getByRole('button', { name: /^Edit .*/ }).filter({ hasText: 'Set Date' }).first();
      if (!(await next.isVisible())) break;
      await setPaper(next, isoIn(START + day));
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

  // ═════════════════════════════════════════════════════════════ Part 4: exam day, marks entry and review

  let absentName = '';
  let firstName = '';
  let secondName = '';

  test('admin seats today\'s Maths paper and puts Priya on duty; Priya submits the exam-day register with one absent', async ({ page, browser }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto(`${examUrl}?step=rooms`);
    await expect(page.getByRole('tablist', { name: 'Paper times' }).getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Fill Seats' }).click();
    await expect(page.getByTestId('slot-seated')).not.toContainText(/^0 of/);
    const room = page.getByRole('region', { name: /^Room / }).first();
    await chooseOption(room.getByRole('combobox', { name: /^Add an invigilator/ }), 'Priya Sharma');
    await room.getByRole('button', { name: 'Add' }).click();
    await expect(room).toContainText('Priya Sharma');

    const priya = await pageAs(browser, 'faculty@greenfield.demo');
    await priya.goto('/exams/my-marks');
    const duties = priya.getByRole('region', { name: 'Exam duties' });
    await expect(duties).toContainText('Today');
    await duties.getByRole('link', { name: /^Open Exam-Day Register: Class 8 · Mathematics/ }).click();
    const register = priya.getByRole('region', { name: /^Register: / }).first();
    await expect(register).toContainText('Register not submitted');
    // One 8-A student is absent; everyone else stays Present.
    const rows8A = register.getByRole('listitem').filter({ hasText: '8-A' });
    const target = (await rows8A.count()) ? rows8A.first() : register.getByRole('listitem').first();
    absentName = (await target.getAttribute('aria-label'))!;
    await register.getByRole('button', { name: `Absent: ${absentName}` }).click();
    await expect(register.getByTestId('register-counts')).toContainText('Absent 1');
    await register.getByRole('button', { name: 'Submit Register' }).click();
    await priya.getByRole('alertdialog').getByRole('button', { name: 'Submit Register' }).click();
    await expectToast(priya, 'Register submitted: 1 student absent.');
    await expect(priya.getByRole('region', { name: /^Register: / }).first()).toContainText('Submitted by Priya Sharma');
    await priya.context().close();
  });

  test('admin opens marks entry; Priya enters 8-A Maths (a 0, an AB, typed and pasted marks) and submits', async ({ page, browser }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto(`${examUrl}?step=marks`);
    await page.getByRole('button', { name: 'Open Marks Entry' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Open Marks Entry' }).click();
    await expectToast(page, /Marks entry is open: \d+ sheets? made/);
    await expect(page.getByRole('region', { name: 'Marks sheets' })).toContainText('8-A · Mathematics');

    const priya = await pageAs(browser, 'faculty@greenfield.demo');
    await priya.goto('/');
    await expect(priya.getByRole('region', { name: 'Marks due' })).toContainText(/sheets? to fill in/);
    await priya.goto('/exams/my-marks');
    await priya.getByRole('link', { name: 'Enter Marks: Half-Yearly 8-A · Mathematics' }).click();
    const table = priya.getByRole('table', { name: 'Marks: 8-A · Mathematics' });
    await expect(table).toBeVisible();
    const names = await table.locator('tbody tr').evaluateAll((rows) => rows.map((r) => r.getAttribute('aria-label')!));
    const present = names.filter((n) => n !== absentName);
    [firstName, secondName] = present as [string, string];

    // The register said absent: the sheet suggests AB, and the teacher confirms it.
    if (names.includes(absentName)) await table.getByRole('row', { name: absentName }).getByRole('button', { name: /use ab/i }).click();
    else await priya.getByRole('textbox', { name: `Written for ${present.pop()}` }).fill('AB');
    // A zero is a mark; the rest are typed.
    for (const [i, name] of present.entries()) await priya.getByRole('textbox', { name: `Written for ${name}` }).fill(i === 0 ? '0' : String(50 + i));
    await expect(priya.getByRole('status').filter({ hasText: /Saved \d\d:\d\d/ })).toBeVisible();

    // Internal marks come from a spreadsheet.
    await priya.getByRole('button', { name: 'Paste From Spreadsheet' }).click();
    const paste = priya.getByRole('dialog', { name: 'Paste from a spreadsheet' });
    await paste.getByRole('checkbox', { name: 'Written' }).uncheck();
    await paste.getByRole('textbox', { name: /pasted marks/i }).fill(names.map((_, i) => String(12 + (i % 8))).join('\n'));
    await paste.getByRole('button', { name: 'Check Pasted Marks' }).click();
    await expect(paste).toContainText(`${names.length} ready · 0 with problems`);
    await paste.getByRole('button', { name: 'Save Pasted Marks' }).click();
    await expectToast(priya, `${names.length} marks saved.`);
    await expect(priya.getByTestId('progress')).toContainText(' 0 missing');
    await priya.screenshot({ path: 'e2e/screenshots/exams-desktop-marks-sheet.png', fullPage: true });

    // The same sheet on a phone: one student at a time.
    const phone = await visualPage(browser, 'exams', 'phone', 390, 844);
    await login(phone.page, 'faculty@greenfield.demo');
    await phone.page.goto(new URL(priya.url()).pathname);
    await expect(phone.page.getByLabel(`Student 1 of ${names.length}`)).toBeVisible();
    await phone.shot('marks-sheet');
    await phone.noOverflow('marks-sheet');
    await phone.context.close();

    await priya.getByRole('button', { name: 'Submit For Review' }).click();
    await expect(priya.getByRole('region', { name: 'Submitted' })).toContainText(new RegExp(`Submitted \\d\\d:\\d\\d · ${names.length} students?`));
    await priya.context().close();
  });

  test('admin sends one mark back; Priya fixes only that mark; approver@ approves the sheet', async ({ page, browser }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/exams/review');
    await financeBar(page);
    const item = page.getByRole('listitem', { name: '8-A · Mathematics' });
    await expect(item).toContainText('Waiting for review');
    await expect(item).toContainText('1 zero mark');
    await item.getByRole('link', { name: 'Open 8-A · Mathematics' }).click();
    await page.getByRole('checkbox', { name: `Send back Written for ${firstName}` }).check();
    await page.getByRole('button', { name: 'Return Selected' }).click();
    const back = page.getByRole('alertdialog');
    await back.getByRole('textbox', { name: /what should the teacher check/i }).fill('Please check this written mark again.');
    await back.getByRole('button', { name: 'Return Selected' }).click();
    await expectToast(page, /^Sent back to Priya Sharma/);

    const priya = await pageAs(browser, 'faculty@greenfield.demo');
    await priya.goto('/exams/my-marks?tab=returned');
    await priya.getByRole('link', { name: 'Fix Returned Marks: Half-Yearly 8-A · Mathematics' }).click();
    await expect(priya.getByText('“Please check this written mark again.”', { exact: false })).toBeVisible();
    await expect(priya.getByRole('textbox', { name: `Written for ${secondName}` })).toHaveAttribute('readonly');
    await priya.getByRole('textbox', { name: `Written for ${firstName}` }).fill('5');
    await expect(priya.getByRole('status').filter({ hasText: /Saved \d\d:\d\d/ })).toBeVisible();
    await priya.getByRole('button', { name: 'Submit For Review' }).click();
    await expect(priya.getByRole('region', { name: 'Submitted' })).toBeVisible();
    await priya.context().close();

    const approver = await pageAs(browser, 'approver@greenfield.demo');
    await approver.goto('/exams/review');
    await financeBar(approver);
    await approver.getByRole('listitem', { name: '8-A · Mathematics' }).getByRole('link', { name: 'Open 8-A · Mathematics' }).click();
    await approver.getByRole('button', { name: 'Approve' }).click();
    await approver.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
    await expectToast(approver, 'Marks approved.');
    await expect(approver.getByText(/Approved by /).first()).toBeVisible();
    await approver.screenshot({ path: 'e2e/screenshots/exams-desktop-approved-sheet.png', fullPage: true });
    await approver.context().close();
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
