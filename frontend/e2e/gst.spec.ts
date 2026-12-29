import { expect, test } from '@playwright/test';
import { chooseOption, expectToast, financeBar, login, pageAs, schoolDate, VIEWPORTS, visualPage } from './helpers';

/**
 * Module 8, Parts 2 and 4 — GST set up once, then right on every bill: the accountant checks the three answers and gives a new fee type its tax
 * code, a uniform goes on a bill beside tuition, and the printed bill has the heading for a mix of taxable and exempt lines.
 * Then last month's purchases: upload the government file, settle one of each result, and nothing is left to fix.
 */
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
    const [y, m] = schoolDate().split('-').map(Number) as [number, number];
    const month = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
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
    await expect(page.getByTestId('gst-next-step')).toHaveText(/^Nothing to fix for /);
    await expect(page.getByRole('region', { name: 'Things to fix' })).toContainText('All set');

    // Records are read-only: a sale opens its bill, and the bill offers the correction
    await page.getByRole('tab', { name: 'Records' }).click();
    await page.getByRole('group', { name: 'Records' }).getByRole('button', { name: 'Purchases' }).click();
    await expect(page.getByRole('table', { name: 'Records' })).toContainText('PBH/470');
  });

  test('visual pass: GST overview, purchases, records and settings on a computer and a phone', async ({ browser }) => {
    test.setTimeout(120_000);
    for (const [label, width, height] of VIEWPORTS) {
      const { context, page, shot, noOverflow } = await visualPage(browser, 'gst', label, width, height);
      await login(page, 'accounts@greenfield.demo');
      for (const tab of ['overview', 'purchases', 'records', 'settings']) {
        await page.goto(`/finance/gst?tab=${tab}${tab === 'purchases' ? '&show=all' : ''}`);
        await expect(page.getByRole('tab', { selected: true })).toHaveText(new RegExp(tab, 'i'));
        await page.waitForLoadState('networkidle');
        await noOverflow(tab);
        await shot(tab);
      }
      await context.close();
    }
  });
});
