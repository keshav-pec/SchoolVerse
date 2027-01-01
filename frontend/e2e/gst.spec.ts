import { expect, test, type Browser, type Page } from '@playwright/test';
import { chooseOption, DEMO_PASSWORD, expectToast, financeBar, login, pageAs, schoolDate, VIEWPORTS, visualPage, WEB } from './helpers';

/**
 * Module 8, Parts 2 and 4 — GST set up once, then right on every bill: the accountant checks the three answers and gives a new fee type its tax
 * code, a uniform goes on a bill beside tuition, and the printed bill has the heading for a mix of taxable and exempt lines.
 * Then last month's purchases: upload the government file, settle one of each result, and nothing is left to fix.
 *
 * Part 6 — the returns: a second person checks a proof, changed numbers are approved again, and last month goes from "Send For Approval" to
 * "Month Done". And the other kind of school: one that sells only education answers three questions, bills, and never sees a return.
 */

type ReturnType = 'GSTR1' | 'GSTR3B';
interface OneReturn { returnId: string; status: string; fingerprint: string; problems: { level: string }[]; paid: boolean; filing: { arn: string } | null; gstr3b: { toPay: { totalPaise: number } } | null }
interface MonthRow { month: string; done: boolean; gstr1: { status: string }; gstr3b: { status: string } }
const RETURNS = '/api/v1/finance/gst/returns';
const PROOF = { name: 'acknowledgement.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n') };
const returnUrl = (type: ReturnType, month: string, step = '') => `/finance/gst?tab=returns&month=${month}&return=${type}${step && `&step=${step}`}`;
/** Last month at the school. */
const lastMonth = () => {
  const [y, m] = schoolDate().split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
};
/** A made-up acknowledgement number for Punjab, different for every return. */
const arnOf = (type: ReturnType, month: string) => `AA03${schoolDate().slice(5, 7)}${schoolDate().slice(2, 4)}${type === 'GSTR1' ? '71' : '73'}${month.slice(5)}E2E`;

const read = async <T,>(page: Page, path: string) => {
  const res = await page.request.get(path);
  expect(res.ok(), `GET ${path}: ${await res.text()}`).toBe(true);
  return (await res.json()).data as T;
};
const send = async <T,>(page: Page, path: string, data: object, headers?: Record<string, string>) => {
  const res = await page.request.post(path, { data, headers });
  expect(res.ok(), `POST ${path}: ${await res.text()}`).toBe(true);
  return (await res.json()).data as T;
};
const oneReturn = (page: Page, type: ReturnType, month: string) => read<OneReturn>(page, `${RETURNS}/${type}?month=${month}`);

/** Files a return through the API, for the months that are not what the test is about. */
async function fileByApi(office: Page, checker: Page, type: ReturnType, month: string) {
  let r = await oneReturn(office, type, month);
  if (['NOT_STARTED', 'DRAFT', 'APPROVED'].includes(r.status)) {
    r = await send<OneReturn>(office, `${RETURNS}/prepare`, { type, month, ...(r.problems.some((p) => p.level === 'CHECK') ? { reason: 'Checked by the office.' } : {}) });
    await send(checker, `${RETURNS}/${r.returnId}/approve`, { fingerprint: r.fingerprint });
    const filed = await office.request.post(`${RETURNS}/${r.returnId}/filing`, { multipart: { file: PROOF, arn: arnOf(type, month), filedOn: schoolDate() } });
    expect(filed.ok(), await filed.text()).toBe(true);
  }
  if ((await oneReturn(office, type, month)).status !== 'FILED') await send(checker, `${RETURNS}/${r.returnId}/filing/confirm`, { arn: (await oneReturn(office, type, month)).filing!.arn });
}

/** The way people do it: one person sends, the other approves; one files and saves the proof, the other confirms it. */
async function fileInBrowser(office: Page, checker: Page, type: ReturnType, month: string, atApproval?: () => Promise<void>) {
  const name = type === 'GSTR1' ? 'GSTR-1' : 'GSTR-3B';
  await office.goto(returnUrl(type, month, 'approve'));
  const card = office.getByRole('region', { name: 'Send for approval' });
  await expect(card.getByRole('button', { name: /^Send (Again )?For Approval$/ })).toBeVisible();
  const reason = card.getByLabel(/^why is it fine/i);
  if (await reason.count()) await reason.fill('The vendor will correct it next month.');
  await card.getByRole('button', { name: /^Send (Again )?For Approval$/ }).click();
  await expectToast(office, 'Sent for approval.');
  await expect(office.getByRole('region', { name: 'Approve' })).toContainText('Someone else has to approve it.');
  await expect(office.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

  await checker.goto(returnUrl(type, month));
  await expect(checker.getByRole('region', { name: 'Approve' })).toContainText('Are these numbers right?');
  await atApproval?.();
  await checker.getByRole('button', { name: 'Approve', exact: true }).click();
  await expectToast(checker, new RegExp(`^${name} for .* approved\\.$`));

  await office.goto(returnUrl(type, month));
  const file = office.getByRole('region', { name: 'File on the GST portal' });
  const [download] = await Promise.all([office.waitForEvent('download'), file.getByRole('button', { name: type === 'GSTR1' ? 'Download File' : 'Download Number Sheet' }).click()]);
  expect(download.suggestedFilename()).toContain(month);
  await expect(file).toContainText('File downloaded. Not filed yet.');
  await expect(office.getByRole('region', { name: 'Return', exact: true })).not.toContainText(/filed on/i);
  await file.getByRole('button', { name: 'I Filed It. Save Proof' }).click();
  const proof = office.getByRole('region', { name: 'Save proof' });
  await proof.getByLabel(/^acknowledgement number/i).fill(arnOf(type, month));
  await proof.getByLabel(/^acknowledgement file/i).setInputFiles(PROOF);
  await proof.getByRole('button', { name: 'Save Proof' }).click();
  await expect(office.getByRole('region', { name: 'Proof', exact: true })).toContainText('Waiting for someone to check the proof');

  await checker.goto(returnUrl(type, month));
  await checker.getByLabel(/^number on the proof/i).fill(arnOf(type, month));
  await checker.getByRole('button', { name: 'Confirm Filing' }).click();
  await expect(checker.getByRole('region', { name: 'Filing' })).toContainText(arnOf(type, month));
}

/** A ₹20,000 tablet with 18% GST on a bill of last month, so that month has tax to pay after its credit. Nobody else in Class 5 at Mohali has a plan. */
async function sellTablet(browser: Browser, month: string) {
  const admin = await pageAs(browser, 'admin@greenfield.demo');
  type Row = Record<string, string>;
  const sessions = await read<Row[]>(admin, '/api/v1/academic-sessions');
  const sessionId = sessions.find((s) => s.code === '2026-27')!.academicSessionId!;
  const locationId = (await read<Row[]>(admin, '/api/v1/master/locations')).find((l) => l.locationCode === 'MOH')!.locationId!;
  const classId = (await read<Row[]>(admin, '/api/v1/classes')).find((c) => c.canonicalCode === 'G05')!.classId!;
  const { studentId } = (await read<{ items: Row[] }>(admin, `/api/v1/students?academicSessionId=${sessionId}&locationId=${locationId}&q=Yash`)).items[0]!;
  const incomeAccountId = (await read<Row[]>(admin, '/api/v1/finance/fee-heads')).find((h) => h.code === 'UNIFORM')!.incomeAccountId;
  const { taxCodeId } = await send<Row>(admin, '/api/v1/finance/tax-codes', { code: 'TABLET_18', name: 'Tablets, GST 18%', category: 'TAXABLE', rateBps: 1800, hsnSac: '8471', unit: 'Pieces', reason: 'Example rate' });
  const { feeHeadId } = await send<Row>(admin, '/api/v1/finance/fee-heads', { code: 'TABLET', name: 'Study Tablet', category: 'OTHER', incomeAccountId, taxCodeId });
  const plan = await send<{ latestVersion: { versionId: string } }>(admin, '/api/v1/finance/fee-plans', { name: 'Study tablet', sessionId, appliesTo: { locationIds: [locationId], classIds: [], studentType: 'ALL', studentId }, autoAssign: false, items: [{ feeHeadId, amountPaise: 2_000_000, frequency: 'ONE_TIME', dueDay: 10 }] });
  const planVersionId = plan.latestVersion.versionId;
  await send(admin, `/api/v1/finance/fee-plan-versions/${planVersionId}/publish`, {});
  await send(admin, '/api/v1/finance/fee-plan-assignments/bulk', { sessionId, locationId, items: [{ studentId, planVersionId }] });
  // a one-time fee is billed with the first month of the school year
  const run = await send<Row>(admin, '/api/v1/finance/billing-runs', { sessionId, locationId, classIds: [classId], periodKey: '2026-04', issueDate: `${month}-20` });
  const checked = await send<{ run: { counts: { ready: number }; totalPaise: number } }>(admin, `/api/v1/finance/billing-runs/${run.runId}/validate`, {});
  expect(checked.run).toMatchObject({ counts: { ready: 1 }, totalPaise: 2_360_000 });
  await send(admin, `/api/v1/finance/billing-runs/${run.runId}/commit`, { confirmedReadyCount: 1, confirmedTotalPaise: checked.run.totalPaise }, { 'Idempotency-Key': 'gst-story-tablet' });
  await admin.context().close();
}

/** The tax of a filed GSTR-3B: everything is filled in but the bank and the challan number. A month that owes nothing asks for nothing. */
async function payInBrowser(office: Page, month: string) {
  await office.goto(returnUrl('GSTR3B', month));
  if ((await oneReturn(office, 'GSTR3B', month)).paid) {
    await expect(office.getByRole('region', { name: 'Filing' })).toBeVisible();
    await expect(office.getByRole('region', { name: 'Tax payment' }).getByRole('button', { name: /^Record Payment/ })).toHaveCount(0);
    return;
  }
  const card = office.getByRole('region', { name: 'Tax payment' });
  await chooseOption(card.getByLabel(/^paid from/i), /State Bank/);
  await card.getByLabel(/^challan number/i).fill(`CPIN-E2E-${month}`);
  await card.getByRole('button', { name: /^Record Payment Of ₹/ }).click();
  await expect(card).toContainText(`challan CPIN-E2E-${month}`);
}
test.describe('GST setup and clear bills', () => {
  test.describe.configure({ mode: 'serial' });

  test('(GST-UX-01) the accountant opens GST from the menu, reviews the three answers and saves them', async ({ page }) => {
    await login(page, 'accounts@greenfield.demo');
    await page.goto('/finance');
    await page.getByRole('link', { name: 'GST', exact: true }).click();
    await expect(page).toHaveURL(/\/finance\/gst/);
    await expect(page.getByTestId('gst-next-step')).toBeVisible();
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByTestId('gst-headline')).toHaveText('GST is set up');
    await page.getByRole('button', { name: 'Review My Answers' }).click();
    const card = page.getByRole('region', { name: 'GST questions' });
    await expect(card.getByRole('radio', { name: /we sell uniforms/i })).toBeChecked();
    await card.getByLabel('Note').fill('Checked with the accountant.');
    await card.getByRole('button', { name: 'Save Answers' }).click();
    await expectToast(page, 'Answers saved.');
    await expect(page.getByRole('region', { name: 'GST status' })).toContainText('Checked with the accountant.');
    // the old address still works
    await page.goto('/finance/tax');
    await expect(page.getByRole('tab', { name: 'Records' })).toHaveAttribute('aria-selected', 'true');
  });

  test('(GST-UX-04) a new fee type with no tax code is on the list of things to fix, and its button leads to where it is set', async ({ browser }) => {
    const admin = await pageAs(browser, 'admin@greenfield.demo');
    const heads = (await (await admin.request.get('/api/v1/finance/fee-heads')).json()).data as { code: string; incomeAccountId: string }[];
    const made = await admin.request.post('/api/v1/finance/fee-heads', { data: { code: 'HOUSESHIRT', name: 'House T-Shirt', category: 'OTHER', incomeAccountId: heads.find((h) => h.code === 'UNIFORM')!.incomeAccountId } });
    expect(made.ok(), await made.text()).toBe(true);
    await admin.context().close();

    const accounts = await pageAs(browser, 'accounts@greenfield.demo');
    await accounts.goto('/finance/gst');
    await accounts.getByRole('link', { name: /^Add A Tax Code: House T-Shirt/ }).click();
    const card = accounts.getByRole('region', { name: 'Fee types' });
    await card.getByRole('checkbox', { name: 'Choose House T-Shirt' }).check();
    await chooseOption(card.getByLabel(/^tax code for the 1 ticked/i), /Uniforms/);
    await card.getByRole('button', { name: 'Set Tax Code' }).click();
    await expectToast(accounts, 'Tax code set for 1 fee type.');
    await expect(accounts.getByRole('checkbox', { name: 'Choose House T-Shirt' })).toHaveCount(0);
    await accounts.context().close();
  });

  test('(GST-UX-05) tuition and a uniform on one bill print as "Invoice-cum-Bill of Supply", and Why? explains both', async ({ page }) => {
    await login(page, 'admin@greenfield.demo');
    await page.goto('/finance/fees?tab=optional');
    await financeBar(page);
    await chooseOption(page.getByRole('combobox', { name: /^fee\W*$/i }), /uniform/i);
    await page.getByRole('list', { name: 'Students who can pay this fee' }).getByRole('checkbox', { name: 'Arjun Kaur' }).first().check();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expectToast(page, /saved for 1 student/i);

    // a one-time fee is billed with the first month of the school year
    await page.goto('/finance/fees?tab=billing');
    await chooseOption(page.getByLabel('Month'), /april 2026/i);
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await page.getByRole('region', { name: 'Check result' }).getByRole('button', { name: /^Issue .* Bills?$/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: /^Issue Bills?$/ }).click();
    await expect(page.getByText(/issued \d+ bills? for ₹/i)).toBeVisible();

    await page.goto('/finance/fees?tab=accounts');
    await page.getByRole('textbox', { name: 'Search students' }).fill('Arjun');
    await page.getByRole('link', { name: 'Arjun Kaur' }).click();
    const studentId = page.url().split('/').pop()!.split('?')[0]!;
    const docs = (await (await page.request.get(`/api/v1/finance/fee-documents?studentId=${studentId}&pageSize=100`)).json()).data.items as { number: string; heading: string }[];
    const mixed = docs.find((d) => d.heading === 'INVOICE_CUM_BILL_OF_SUPPLY');
    expect(mixed, JSON.stringify(docs)).toBeTruthy();
    await page.getByRole('list', { name: 'Bills' }).getByRole('listitem').filter({ hasText: mixed!.number }).getByRole('button').first().click();

    const drawer = page.getByRole('dialog', { name: `Invoice-cum-Bill of Supply ${mixed!.number}` });
    await expect(drawer).toContainText('School’s GSTIN 03AAAAA0000A1ZC');
    await drawer.getByRole('button', { name: 'Why this GST on Uniform?' }).click();
    const why = page.getByRole('dialog', { name: 'Why this GST?' });
    await expect(why.getByTestId('why-sentence')).toHaveText('5% GST. ₹1,500 + ₹37.50 CGST + ₹37.50 SGST.');
    await page.keyboard.press('Escape');
    await expect(why).toHaveCount(0);

    await page.evaluate(() => {
      window.print = () => {
        const area = document.querySelector('.sv-print');
        Object.assign(window, { printed: area?.textContent ?? '', printedHtml: area?.outerHTML ?? '' });
      };
    });
    await drawer.getByRole('button', { name: /^Print Bill/ }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { printed?: string }).printed ?? '')).toContain('Invoice-cum-Bill of Supply');
    const printed = await page.evaluate(() => (window as unknown as { printed: string }).printed);
    for (const text of ['GSTIN: 03AAAAA0000A1ZC', '6203 · Sets', 'GST: not charged (education)', 'GST: 5%']) expect(printed).toContain(text);
    // a picture of the paper itself, for the visual pass
    await page.evaluate(() => void (document.body.innerHTML = (window as unknown as { printedHtml: string }).printedHtml));
    await page.emulateMedia({ media: 'print' });
    await page.screenshot({ path: 'e2e/screenshots/gst-printed-bill.png' });
  });

  test('(GST-UX-07, 08, 09) the accountant uploads last month’s file, settles one of each result, and nothing is left to fix', async ({ page }) => {
    test.setTimeout(120_000);
    const month = lastMonth();
    const day = (n: number) => `${month}-${n}`;
    const row = (gstin: string, name: string, bill: string, date: string, rupees: number) => [gstin, name, bill, date, rupees, (rupees * 9) / 100, (rupees * 9) / 100, 0, 'Invoice', 'Yes'].join(',');
    const sharma = (bill: string, n: number, rupees: number) => row('03ABCDE1234F1ZA', 'Sharma Electricals', bill, day(n), rupees);
    const books = (bill: string, n: number, rupees: number) => row('03BBBBB0000B1Z3', 'Punjab Book House', bill, day(n), rupees);
    // the same bills as the seeded file, except that the missing one is ₹1,000
    const csv = ['School GSTIN,03AAAAA0000A1ZC', `Month,${month}`, 'Vendor GSTIN,Vendor name,Bill number,Bill date,Taxable value,CGST,SGST,IGST,Type,Credit allowed', sharma('SE/2026/101', 10, 4000), books('PBH/456', 14, 6000), sharma('SE/2026/102', 12, 2000), sharma('SE/2026/140', 20, 1200), books('PBH/470', 22, 1000)].join('\r\n');

    await login(page, 'accounts@greenfield.demo');
    await page.goto('/finance/gst?tab=purchases');
    await financeBar(page);
    const file = page.getByRole('region', { name: 'Government file' });
    const [template] = await Promise.all([page.waitForEvent('download'), file.getByRole('button', { name: 'Replace File' }).click().then(() => file.getByRole('button', { name: 'Download Template' }).click())]);
    expect(template.suggestedFilename()).toContain(month);
    await file.getByLabel(/^government file/i).setInputFiles({ name: `gstr-2b-${month}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await file.getByRole('button', { name: 'Upload Government File' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Replace File' }).click();
    await expect(page.getByTestId('upload-result')).toHaveText('7 purchases · 2 matched · 3 to check');
    await page.screenshot({ path: 'e2e/screenshots/gst-purchases-to-check.png', fullPage: true });

    // amounts differ: the claim comes down to what the vendor reported
    await page.getByRole('button', { name: 'Compare: bill SE/2026/102' }).click();
    const panel = page.getByRole('dialog', { name: 'Sharma Electricals' });
    await expect(panel.getByRole('region', { name: 'Settle the difference' })).toContainText('₹90 is added to the cost');
    await page.screenshot({ path: 'e2e/screenshots/gst-purchase-panel.png' });
    await panel.getByRole('button', { name: 'Accept The Difference' }).click();
    const reason = page.getByRole('dialog', { name: 'Accept the difference?' });
    await reason.getByLabel(/^reason/i).fill('The vendor charged less than our entry.');
    await reason.getByRole('button', { name: 'Accept The Difference' }).click();
    await expectToast(page, '₹90 was added to the cost');

    // a possible match: two digits the other way round
    await page.getByRole('button', { name: 'Check The Match: bill SE/2026/140' }).click();
    await panel.getByRole('button', { name: 'Same Bill' }).click();
    await expect(panel).toHaveCount(0);

    // a bill we don't have: the form opens filled in, then its GST is decided
    await page.getByRole('button', { name: 'Add The Bill: bill PBH/470' }).click();
    const form = page.getByRole('dialog', { name: 'Add the missing bill' });
    await expect(form.getByLabel(/^their bill number/i)).toHaveValue('PBH/470');
    await expect(form.getByLabel(/^vendor/i)).toHaveText(/Punjab Book House/);
    await form.getByLabel(/^what/i).fill('Story books');
    await chooseOption(form.getByLabel(/^category/i), /supplies/i);
    await form.getByRole('button', { name: /^Save Bill of ₹1,180/ }).click();
    await expect(form).toHaveCount(0);
    await page.getByRole('button', { name: 'Decide: bill PBH/470' }).click();
    const book = page.getByRole('dialog', { name: 'Punjab Book House' });
    await book.getByRole('radio', { name: /^Don’t Claim/ }).click();
    await book.getByLabel(/^reason/i).fill('For the library, so for exempt teaching.');
    await book.getByRole('button', { name: 'Save Decision' }).click();
    await expect(page.getByTestId('purchases-empty')).toContainText('Nothing to check for');

    // the month and its list agree, once every fee type has a tax code
    await page.goto('/finance/gst?tab=settings');
    await expect(page.getByRole('region', { name: 'Fee types' })).toBeVisible();
    const sports = page.getByRole('checkbox', { name: 'Choose Sports Fee' });
    await page.waitForLoadState('networkidle');
    if (await sports.count()) {
      await sports.check();
      await chooseOption(page.getByLabel(/^tax code for the 1 ticked/i), /educational service/i);
      await page.getByRole('button', { name: 'Set Tax Code' }).click();
      await expectToast(page, 'Tax code set for 1 fee type.');
    }
    await page.getByRole('tab', { name: 'Overview' }).click();
    await expect(page.getByTestId('gst-next-step')).toHaveText(/GSTR-1 for /); // nothing left to fix, so the returns are next
    await expect(page.getByRole('region', { name: 'Things to fix' })).toContainText('All set');

    // Records are read-only: a sale opens its bill, and the bill offers the correction
    await page.getByRole('tab', { name: 'Records' }).click();
    await page.getByRole('group', { name: 'Records' }).getByRole('button', { name: 'Purchases' }).click();
    await expect(page.getByRole('table', { name: 'Records' })).toContainText('PBH/470');
  });

  test('visual pass: GST overview, purchases, returns, records and settings on a computer and a phone', async ({ browser }) => {
    test.setTimeout(180_000);
    for (const [label, width, height] of VIEWPORTS) {
      const { context, page, shot, noOverflow } = await visualPage(browser, 'gst', label, width, height);
      await login(page, 'accounts@greenfield.demo');
      for (const tab of ['overview', 'purchases', 'returns', 'records', 'settings']) {
        await page.goto(`/finance/gst?tab=${tab}${tab === 'purchases' ? '&show=all' : ''}`);
        await expect(page.getByRole('tab', { selected: true })).toHaveText(new RegExp(tab, 'i'));
        await page.waitForLoadState('networkidle');
        await noOverflow(tab);
        await shot(tab);
      }
      for (const step of ['records', 'fix', 'numbers', 'approve', 'proof']) {
        await page.goto(returnUrl('GSTR3B', lastMonth(), step));
        await expect(page.getByRole('navigation', { name: 'Return steps' })).toBeVisible();
        await page.waitForLoadState('networkidle');
        await noOverflow(`return ${step}`);
        await shot(`return-${step}`);
      }
      await context.close();
    }
  });

  test('(GST-UX-14, 15, 16, 17) returns: a proof is checked, changed numbers are approved again, and last month is filed, paid and done', async ({ browser }) => {
    test.setTimeout(240_000);
    const month = lastMonth();
    await sellTablet(browser, month);
    const accounts = await pageAs(browser, 'accounts@greenfield.demo');
    const phone = await visualPage(browser, 'gst', 'phone', 390, 844); // the approver does it all on a phone
    const approver = phone.page;
    for (const page of [accounts, approver]) page.setDefaultTimeout(15_000); // a missing button fails here, not when the whole story runs out of time
    await login(approver, 'approver@greenfield.demo');
    await accounts.goto('/finance/gst?tab=returns');
    await financeBar(accounts);
    const before = (await read<{ months: MonthRow[] }>(accounts, RETURNS)).months.filter((m) => m.month < month && !m.done).reverse();

    // ── the seeded GSTR-3B that waits for a second person: a wrong number is refused, the right one files it, then the tax is recorded
    const waiting = before.find((m) => m.gstr3b.status === 'PROOF_CHECK')!;
    const { arn } = (await oneReturn(accounts, 'GSTR3B', waiting.month)).filing!;
    await approver.goto('/finance');
    await approver.getByLabel('To do').getByRole('link', { name: /Check Proof/ }).first().click();
    const check = approver.getByRole('region', { name: 'Check the proof' });
    await expect(check).toBeVisible();
    await check.getByLabel(/^number on the proof/i).fill('AA031226999999X');
    await check.getByRole('button', { name: 'Confirm Filing' }).click();
    await expect(check.getByText(/not the (same )?number/i)).toBeVisible();
    await phone.shot('check-proof');
    await check.getByLabel(/^number on the proof/i).fill(arn);
    await check.getByRole('button', { name: 'Confirm Filing' }).click();
    await expect(approver.getByRole('region', { name: 'Filing' })).toContainText(arn);
    await payInBrowser(accounts, waiting.month);

    // ── the seeded GSTR-1 whose numbers changed after it was approved
    const changed = before.find((m) => m.month > waiting.month)!.month;
    await accounts.goto(returnUrl('GSTR1', changed));
    const banner = accounts.getByRole('region', { name: 'Numbers changed' });
    await banner.getByRole('button', { name: 'See What Changed' }).click();
    await expect(banner.getByRole('list', { name: 'What changed' }).getByRole('listitem').first()).toContainText(/Added|Changed|Removed/);
    await accounts.screenshot({ path: 'e2e/screenshots/gst-numbers-changed.png', fullPage: true });
    await fileInBrowser(accounts, approver, 'GSTR1', changed);

    // the other months before last month, through the API
    for (const m of before.filter((b) => b.month > waiting.month)) {
      for (const type of ['GSTR1', 'GSTR3B'] as const) await fileByApi(accounts, approver, type, m.month);
      await payInBrowser(accounts, m.month);
    }

    // ── last month, from the first button to "Month Done"
    await accounts.goto('/finance/gst?tab=returns');
    await expect(accounts.getByTestId('month-done')).toHaveCount(0);
    await fileInBrowser(accounts, approver, 'GSTR1', month, async () => {
      await phone.noOverflow('approve');
      await phone.shot('approve');
    });
    await fileInBrowser(accounts, approver, 'GSTR3B', month);
    const filed = accounts.getByRole('region', { name: 'Filing' });
    expect((await oneReturn(accounts, 'GSTR3B', month)).gstr3b!.toPay.totalPaise).toBeGreaterThan(0);
    await payInBrowser(accounts, month);
    const [pack] = await Promise.all([accounts.waitForEvent('download'), filed.getByRole('button', { name: 'Download Proof Pack' }).click()]);
    expect(pack.suggestedFilename()).toMatch(/\.zip$/);
    await accounts.screenshot({ path: 'e2e/screenshots/gst-return-filed.png', fullPage: true });

    await accounts.getByRole('link', { name: 'Returns', exact: true }).click();
    await expect(accounts.getByTestId('month-done')).toHaveText(/Month Done/);
    await accounts.screenshot({ path: 'e2e/screenshots/gst-month-done.png', fullPage: true });
    await accounts.getByRole('tab', { name: 'Overview' }).click();
    await expect(accounts.getByTestId('gst-next-step')).toHaveText(/ is done$/);
    await accounts.goto('/finance');
    await expect(accounts.getByLabel('To do')).toBeVisible();
    await expect(accounts.getByLabel('To do')).not.toContainText(/GSTR-/);
    await accounts.context().close();
    await phone.context.close();
  });

});

/** Its own school, so it doesn't depend on anything above. */
test.describe('GST for a school that sells only education', () => {
  test('a school that sells only education answers three questions, bills, and has no returns', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: WEB });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const get = <T,>(path: string) => read<T>(page, `/api/v1${path}`);
    const post = <T,>(path: string, data: object = {}, headers?: Record<string, string>) => send<T>(page, `/api/v1${path}`, data, headers);
    type Row = Record<string, string>;

    // a new school with one class and one student, through the API
    await post('/auth/signup', { workspaceName: 'Hillview School', fullName: 'Meera Nair', email: 'admin@hillview.demo', password: DEMO_PASSWORD });
    const { schoolId } = await post<Row>('/schools', { schoolCode: 'HVS', legalName: 'Hillview Education Trust', displayName: 'Hillview School', primaryEmail: 'office@hillview.demo', primaryPhone: '+91 98760 11000' });
    const { locationId } = await post<Row>(`/schools/${schoolId}/locations`, { displayName: 'Ludhiana Campus', locationCode: 'LDH', locationType: 'MAIN_CAMPUS', intent: 'ACTIVE', phone: '+91 98760 11001', email: 'ldh@hillview.demo', address: { line1: 'Model Town', city: 'Ludhiana', state: 'Punjab', postalCode: '141002', country: 'IN' } });
    await post(`/schools/${schoolId}/setup/complete`);
    const boardId = (await get<Row[]>('/boards')).find((b) => b.boardCode === 'CBSE')!.boardId!;
    const [rule] = await get<Row[]>(`/boards/${boardId}/rule-versions`);
    const classId = (await get<Row[]>('/classes')).find((c) => c.canonicalCode === 'G06')!.classId!;
    const { academicSessionId: sessionId } = await post<Row>('/academic-sessions', { name: 'Academic Year 2026-27', code: '2026-27', startDate: '2026-04-01', endDate: '2027-03-31', locations: [{ locationId, boardId, boardRuleVersionId: rule!.boardRuleVersionId ?? rule!.ruleVersionId }] });
    const { classOfferingId } = (await post<Row[]>(`/academic-sessions/${sessionId}/class-offerings`, { locationId, classIds: [classId] }))[0]!;
    const { sectionOfferingId: sectionId } = (await post<Row[]>(`/class-offerings/${classOfferingId}/sections`, { codes: ['A'] }))[0]!;
    const { subjectId } = await post<Row>('/subjects', { subjectCode: 'MATH', name: 'Mathematics', category: 'MATHEMATICS' });
    await post(`/class-offerings/${classOfferingId}/subjects`, { subjectIds: [subjectId], offeringType: 'MANDATORY' });
    await post(`/academic-sessions/${sessionId}/terms`, { name: 'Term 1', code: 'T1', startDate: '2026-04-01', endDate: '2026-09-30' });
    for (const action of ['publish', 'activate']) await post(`/academic-sessions/${sessionId}/${action}`);
    await post('/finance/setup/standard');
    await post('/finance/financial-years', { code: '2026-27' });
    const incomeAccountId = (await get<Row[]>('/finance/chart-of-accounts')).find((a) => a.code === '4100')!.accountId;
    const taxCodeId = (await get<Row[]>('/finance/tax-codes')).find((c) => c.code === 'EXEMPT_EDU')!.taxCodeId;
    const { feeHeadId } = await post<Row>('/finance/fee-heads', { code: 'TUITION', name: 'Tuition Fee', category: 'TUITION', incomeAccountId, taxCodeId, isRecurring: true });
    const plan = await post<{ latestVersion: { versionId: string } }>('/finance/fee-plans', { name: 'Class VI', sessionId, appliesTo: { locationIds: [locationId], classIds: [classId], studentType: 'ALL' }, autoAssign: true, items: [{ feeHeadId, amountPaise: 400_000, frequency: 'MONTHLY', dueDay: 10 }] });
    await post(`/finance/fee-plan-versions/${plan.latestVersion.versionId}/publish`);
    await post('/students', { legalFirstName: 'Asha', legalLastName: 'Verma', locationId, classOfferingId, sectionId, guardian: { legalFirstName: 'Rita', legalLastName: 'Verma', phone: '+91 98760 11002', relationshipType: 'Mother' } });

    // three answers, and GST is finished
    await page.goto('/finance/gst');
    const card = page.getByRole('region', { name: 'GST questions' });
    await card.getByRole('radiogroup', { name: /registered for gst/i }).getByRole('radio', { name: /^No\b/ }).click();
    await card.getByRole('radio', { name: /only education/i }).click();
    await card.getByRole('radiogroup', { name: /recognised school/i }).getByRole('radio', { name: /^Yes\b/ }).click();
    await card.getByRole('button', { name: 'Save Answers' }).click();
    await expect(page.getByTestId('gst-headline')).toHaveText('GST returns are not needed');

    // a bill, then still no returns and no reminder
    const run = await post<Row>('/finance/billing-runs', { sessionId, locationId, periodKey: schoolDate().slice(0, 7), issueDate: schoolDate() });
    const checked = await post<{ run: { counts: { ready: number }; totalPaise: number } }>(`/finance/billing-runs/${run.runId}/validate`);
    await post(`/finance/billing-runs/${run.runId}/commit`, { confirmedReadyCount: checked.run.counts.ready, confirmedTotalPaise: checked.run.totalPaise }, { 'Idempotency-Key': 'hillview-first-bill' });
    const [bill] = (await get<{ items: { heading: string; totalPaise: number }[] }>('/finance/fee-documents?kind=BILL')).items;
    expect(bill).toMatchObject({ totalPaise: 400_000 });
    expect(bill!.heading).not.toMatch(/INVOICE/);
    await page.goto('/finance/gst?tab=returns');
    await expect(page.getByTestId('gst-headline')).toHaveText('GST returns are not needed');
    await expect(page.getByRole('tab')).toHaveText(['Overview', 'Settings']);
    await page.screenshot({ path: 'e2e/screenshots/gst-not-needed.png', fullPage: true });
    await page.goto('/finance');
    await expect(page.getByLabel('To do')).toBeVisible();
    await expect(page.getByLabel('To do')).not.toContainText(/GSTR|GST return/i);
    await context.close();
  });
});
