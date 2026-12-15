import { expect, test, type Locator, type Page } from '@playwright/test';
import { chooseOption, expectToast, financeBar, login, pageAs, schoolDate, visualPage, VIEWPORTS } from './helpers';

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
 *
 * Part 6 uses a second, one-subject exam made through the API up to approved marks: the results are worked out, approved and released, the
 * parent reads the report card and asks about Maths, and the corrected card is released. It ends fully released, which blocks nothing later.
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

// ═════════════════════════════════════════════════════════════ Part 6: results, report cards, the parent and a correction

const EXAM_NAME = 'Maths Test';

/** A "Maths Test" for Class 8, today, with every marks sheet entered by the admin and approved by approver@. Returns its id and Arjun's section. */
async function approvedExam(admin: Page, approver: Page) {
  const call = async <T>(page: Page, method: 'get' | 'post' | 'patch', path: string, data?: object): Promise<T> => {
    const res = await page.request[method](`/api/v1${path}`, data ? { data, headers: { 'Idempotency-Key': `e2e-${path}` } } : undefined);
    if (!res.ok()) throw new Error(`${method.toUpperCase()} ${path} failed: ${res.status()} ${await res.text()}`);
    return (await res.json()).data as T;
  };
  const session = (await call<{ academicSessionId: string; name: string }[]>(admin, 'get', '/academic-sessions')).find((x) => x.name.includes('2026-27'))!;
  const campus = (await call<{ locationId: string; displayName: string }[]>(admin, 'get', '/master/locations')).find((x) => x.displayName.includes('Mohali'))!;
  const scope = { locationId: campus.locationId, academicSessionId: session.academicSessionId };
  const { active } = await call<{ active: { classNames: Record<string, string>; subjectNames: Record<string, string> } }>(admin, 'get', `/exams/rules?locationId=${scope.locationId}&academicSessionId=${scope.academicSessionId}`);
  const maths = Object.entries(active.subjectNames).find(([, name]) => name.startsWith('Math'))![0];

  const layout = await call<{ layoutId: string; revision: number }>(admin, 'post', '/exams/layouts', { ...scope, starter: 'MARKS_REPORT' });
  await call(approver, 'post', `/exams/layouts/${layout.layoutId}/approve`, { revision: layout.revision });
  const day = isoIn(0);
  const exam = await call<{ examId: string; sectionLists: { sectionOfferingId: string; label: string }[] }>(admin, 'post', '/exams', { ...scope, name: EXAM_NAME, type: 'UNIT_TEST', classOfferingIds: Object.keys(active.classNames), subjectIds: [maths], startDate: day, endDate: day, marksDueDate: day, layoutId: layout.layoutId });
  let students = 0;
  for (const s of exam.sectionLists) {
    const list = await call<{ rosterHash: string; rows: unknown[] }>(admin, 'get', `/exams/${exam.examId}/students?sectionId=${s.sectionOfferingId}`);
    await call(admin, 'post', `/exams/${exam.examId}/students/confirm`, { sectionId: s.sectionOfferingId, rosterHash: list.rosterHash });
    students += list.rows.length;
  }
  const paper = (await call<{ sittings: { sittingId: string; version: number }[] }>(admin, 'get', `/exams/${exam.examId}/date-sheet`)).sittings[0]!;
  const roomIds: string[] = [];
  let seats = 0;
  for (const room of (await call<{ rooms: { physicalSpaceId: string; capacity: number | null }[] }>(admin, 'get', `/exams/${exam.examId}/options`)).rooms) {
    if (seats >= students) break;
    if (!room.capacity) continue;
    roomIds.push(room.physicalSpaceId);
    seats += room.capacity;
  }
  await call(admin, 'patch', `/exams/${exam.examId}/papers/${paper.sittingId}`, { version: paper.version, date: day, startTime: '14:00', durationMinutes: 60, roomIds });
  await call(admin, 'post', `/exams/${exam.examId}/date-sheet/publish`, {});
  await call(admin, 'post', `/exams/${exam.examId}/hall-tickets/release`, {});
  const { revision } = await call<{ revision: number }>(admin, 'get', `/exams/${exam.examId}`);
  await call(admin, 'post', `/exams/${exam.examId}/open-marks`, { revision });
  for (const { sheetId } of await call<{ sheetId: string }[]>(admin, 'get', `/exams/${exam.examId}/mark-sheets`)) {
    type Sheet = { kind: string; revision: number; rowsHash: string; columns: { key: string }[]; rows: { studentId: string; fullName: string }[] };
    const sheet = await call<Sheet>(admin, 'get', `/exams/mark-sheets/${sheetId}`);
    const value = (col: string, name: string) => (sheet.kind === 'REMARKS' ? 'Works well in class.' : sheet.kind !== 'SUBJECT' ? 'A' : col === 'W' ? (name.startsWith('Arjun') ? '50' : '60') : '15');
    const cells = sheet.rows.flatMap((r) => sheet.columns.map((c) => ({ studentId: r.studentId, partKey: c.key, value: value(c.key, r.fullName), version: 0 })));
    if (cells.length) await call(admin, 'patch', `/exams/mark-sheets/${sheetId}/cells`, { cells });
    const typed = await call<Sheet>(admin, 'get', `/exams/mark-sheets/${sheetId}`);
    await call(admin, 'post', `/exams/mark-sheets/${sheetId}/submit`, { revision: typed.revision, rowsHash: typed.rowsHash });
    await call(approver, 'post', `/exams/mark-sheets/${sheetId}/approve`, { revision: (await call<Sheet>(approver, 'get', `/exams/mark-sheets/${sheetId}`)).revision });
  }
  return exam.examId;
}

test.describe('exam results', () => {
  test.describe.configure({ mode: 'serial' });
  let examId = '';

  test('the admin works out the results; approver@ approves them; the admin releases 8-A', async ({ page, browser }) => {
    await login(page, 'admin@greenfield.demo');
    const approver = await pageAs(browser, 'approver@greenfield.demo');
    examId = await approvedExam(page, approver);

    await page.goto('/exams/results');
    await financeBar(page);
    await page.getByRole('link', { name: `Open results of ${EXAM_NAME}` }).click();
    const next = page.getByRole('region', { name: 'Next step' });
    await next.getByRole('button', { name: 'Calculate Results' }).click();
    await expectToast(page, /^Results worked out for 8-A/);
    // Whoever calculated never approves their own results.
    await expect(next.getByRole('button', { name: 'Approve Results' })).toHaveCount(0);

    await approver.goto(`/exams/${examId}/results`);
    await approver.getByRole('button', { name: 'Approve Results' }).click();
    await approver.getByRole('alertdialog').getByRole('button', { name: 'Approve Results' }).click();
    await expectToast(approver, /^Results approved for 8-A/);
    await approver.context().close();

    await page.reload();
    await next.getByRole('button', { name: 'Make Report Cards' }).click();
    await expectToast(page, /\d+ report cards made\./);
    await next.getByRole('button', { name: 'Release Report Cards' }).click();
    const dialog = page.getByRole('dialog', { name: /^Release report cards/ });
    await dialog.getByRole('button', { name: 'Clear' }).click();
    await dialog.getByRole('checkbox', { name: '8-A' }).check();
    await expect(dialog.getByTestId('release-summary')).toContainText(/^\d+ ready, 0 on hold, 0 blocked/);
    await dialog.getByRole('button', { name: 'Release Now' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('tablist', { name: 'Sections' }).getByRole('tab', { name: /^8-A/ })).toContainText('Released');

    // Why is Arjun's Maths what it is?
    await page.goto(`/exams/${examId}/results`);
    await page.getByRole('tablist', { name: 'Sections' }).getByRole('tab', { name: /^8-A/ }).click();
    await page.getByRole('button', { name: /^Mathematics of Arjun .*65 \/ 100/ }).click();
    const panel = page.getByRole('dialog', { name: /^Arjun/ });
    await expect(panel.getByRole('list', { name: 'Steps' }).getByRole('listitem').first()).toBeVisible();
    await expect(panel).toContainText('Exam Rules version 1.');
  });

  test('the parent reads and downloads the report card, then asks about Maths', async ({ page }) => {
    await login(page, 'parent@greenfield.demo');
    await page.goto('/parent/exams');
    await page.getByRole('tab', { name: /Arjun/ }).click();
    const exam = page.getByRole('region', { name: EXAM_NAME });
    await expect(exam.getByRole('button', { name: 'Hall Ticket' })).toBeVisible();
    await exam.getByRole('button', { name: `View the report card of ${EXAM_NAME}` }).click();
    await expect(page.getByRole('article', { name: /^Report card: Arjun/ })).toContainText('65 / 100');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Report Card' }).click();
    expect((await download).suggestedFilename()).toMatch(/^report-card-Arjun.*-v1\.pdf$/);

    await page.getByRole('button', { name: 'Ask About This Result' }).click();
    const ask = page.getByRole('dialog', { name: 'Ask about this result' });
    await chooseOption(ask.getByRole('combobox', { name: /^Subject/ }), 'Mathematics');
    await chooseOption(ask.getByRole('combobox', { name: /^What looks wrong/ }), 'Marks added up wrongly');
    await ask.getByLabel(/^Your message/).fill('Page 3 of the Maths paper was not added.');
    await ask.getByRole('button', { name: 'Send To School' }).click();
    await expectToast(page, /^Sent\./);
    await page.getByRole('main').getByRole('link', { name: 'Exams' }).click();
    await expect(page.getByRole('region', { name: 'My questions' })).toContainText('Sent');
  });

  test('the office raises a correction; approver@ approves it; the update is released and the parent sees it', async ({ page, browser }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/exams/queries');
    await financeBar(page);
    await page.getByRole('button', { name: /^Open the question about Arjun/ }).click();
    const question = page.getByRole('dialog', { name: /^Arjun/ });
    await expect(question).toContainText('Page 3 of the Maths paper was not added.');
    await expect(question.getByRole('article', { name: /^Report card: Arjun/ })).toBeVisible();
    await page.screenshot({ path: 'e2e/screenshots/exams-desktop-question.png' });
    await question.getByRole('button', { name: 'Raise Correction' }).click();
    const fix = page.getByRole('dialog', { name: /^Correct a mark of Arjun/ });
    await chooseOption(fix.getByRole('combobox', { name: /^Which mark/ }), 'Written');
    await fix.getByLabel(/^Right mark/).fill('56');
    await fix.getByLabel(/^Why is it wrong/).fill('Page 3 adds 6 marks');
    await fix.getByRole('button', { name: 'See What Changes' }).click();
    await expect(fix.getByRole('region', { name: 'What will change' })).toContainText('65');
    await page.screenshot({ path: 'e2e/screenshots/exams-desktop-correction.png' });
    await fix.getByRole('button', { name: 'Send For Approval' }).click();
    await expectToast(page, /^Correction sent\./);

    const approver = await pageAs(browser, 'approver@greenfield.demo');
    await approver.goto('/exams/corrections');
    await financeBar(approver);
    await approver.getByRole('button', { name: /^Approve the correction for Arjun/ }).click();
    await expectToast(approver, /^Correction approved\./);
    await approver.context().close();

    // Until the update is released the parent still reads the first card.
    const parent = await pageAs(browser, 'parent@greenfield.demo');
    await parent.goto('/parent/exams');
    await parent.getByRole('tab', { name: /Arjun/ }).click();
    const exam = parent.getByRole('region', { name: EXAM_NAME });
    await expect(exam).toContainText('Released');
    await expect(exam).not.toContainText('Updated on');

    // Everything that is ready goes out: the update for 8-A and the other sections.
    await page.goto(`/exams/${examId}/results`);
    await page.getByRole('button', { name: 'Release Report Cards' }).click();
    const dialog = page.getByRole('dialog', { name: /^Release report cards/ });
    await expect(dialog.getByTestId('release-summary')).toContainText('0 blocked');
    await dialog.getByRole('button', { name: 'Release Now' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('results-next')).toContainText('Every report card is released or on hold.');

    await parent.reload();
    await expect(exam).toContainText('Updated on');
    await expect(exam.getByRole('list', { name: 'Older report cards' })).toContainText('Replaced by a newer version.');
    await expect(parent.getByRole('region', { name: 'My questions' })).toContainText('Mark corrected');
    await exam.getByRole('button', { name: `View the report card of ${EXAM_NAME}` }).click();
    await expect(parent.getByRole('article', { name: /^Report card: Arjun/ })).toContainText('71 / 100');
    await parent.context().close();
  });

  for (const [label, width, height] of VIEWPORTS) {
    test(`visual pass at ${label} size`, async ({ browser }) => {
      const { context, page, shot, noOverflow } = await visualPage(browser, 'exams', label, width, height);
      await login(page, 'admin@greenfield.demo');
      await page.goto('/exams');
      await financeBar(page);
      const look = async (name: string, path: string, ready: Locator) => {
        await page.goto(path);
        await expect(ready.first()).toBeVisible();
        await shot(name);
        await noOverflow(name);
      };
      await look('overview', '/exams', page.getByTestId('next-step'));
      await look('results-list', '/exams/results', page.getByRole('region', { name: 'Exams with marks' }));
      await look('results', `/exams/${examId}/results`, page.getByRole('table', { name: /^Results of 8-A/ }));
      await page.getByRole('button', { name: /^Mathematics of Arjun/ }).click();
      await expect(page.getByRole('dialog', { name: /^Arjun/ }).getByRole('list', { name: 'Steps', exact: true }).getByRole('listitem').first()).toBeVisible();
      await page.screenshot({ path: `e2e/screenshots/exams-${label}-explain.png` });
      await look('report-cards', `/exams/${examId}/results?tab=cards`, page.getByRole('button', { name: /^View the report card of Arjun/ }));
      await page.getByRole('button', { name: /^View the report card of Arjun/ }).click();
      await expect(page.getByRole('article', { name: /^Report card: Arjun/ })).toBeVisible();
      await page.screenshot({ path: `e2e/screenshots/exams-${label}-report-card.png` });
      await look('corrections', '/exams/corrections?status=APPROVED', page.getByRole('region', { name: /^Correction for Arjun/ }));
      await look('questions', '/exams/queries?status=DECIDED', page.getByRole('region', { name: 'Questions' }));
      for (const type of ['marks-progress', 'tabulation', 'result-analysis']) await look(`report-${type}`, `/exams/reports?type=${type}`, page.getByRole('button', { name: 'Download CSV' }));
      await context.close();

      const family = await visualPage(browser, 'exams-parent', label, width, height);
      await login(family.page, 'parent@greenfield.demo');
      await family.page.goto('/parent/exams');
      await family.page.getByRole('tab', { name: /Arjun/ }).click();
      const exam = family.page.getByRole('region', { name: EXAM_NAME });
      await expect(exam).toBeVisible();
      await family.shot('exams');
      await family.noOverflow('parent exams');
      await exam.getByRole('button', { name: `View the report card of ${EXAM_NAME}` }).click();
      await expect(family.page.getByRole('article', { name: /^Report card: Arjun/ })).toBeVisible();
      await family.shot('report-card');
      await family.noOverflow('parent report card');
      await family.context.close();
    });
  }
});
