import { expect, test } from '@playwright/test';
import { chooseOption, expectToast, financeBar, login, pageAs, VIEWPORTS, visualPage } from './helpers';

/**
 * Module 8, Part 2 — GST set up once, then right on every bill: the accountant checks the three answers and gives a new fee type its tax
 * code, a uniform goes on a bill beside tuition, and the printed bill has the heading for a mix of taxable and exempt lines.
 */
test.describe('GST setup and clear bills', () => {
  test.describe.configure({ mode: 'serial' });

  test('(GST-UX-01) the accountant opens GST from the menu, reviews the three answers and saves them', async ({ page }) => {
    await login(page, 'accounts@greenfield.demo');
    await page.goto('/finance');
    await page.getByRole('link', { name: 'GST', exact: true }).click();
    await expect(page).toHaveURL(/\/finance\/gst/);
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

  test('(GST-UX-04) a new fee type with no tax code shows under To check, and the accountant sets it there', async ({ browser }) => {
    const admin = await pageAs(browser, 'admin@greenfield.demo');
    const heads = (await (await admin.request.get('/api/v1/finance/fee-heads')).json()).data as { code: string; incomeAccountId: string }[];
    const made = await admin.request.post('/api/v1/finance/fee-heads', { data: { code: 'HOUSESHIRT', name: 'House T-Shirt', category: 'OTHER', incomeAccountId: heads.find((h) => h.code === 'UNIFORM')!.incomeAccountId } });
    expect(made.ok(), await made.text()).toBe(true);
    await admin.context().close();

    const accounts = await pageAs(browser, 'accounts@greenfield.demo');
    await accounts.goto('/finance/gst');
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

  test('visual pass: GST overview, settings and records on a computer and a phone', async ({ browser }) => {
    test.setTimeout(120_000);
    for (const [label, width, height] of VIEWPORTS) {
      const { context, page, shot, noOverflow } = await visualPage(browser, 'gst', label, width, height);
      await login(page, 'accounts@greenfield.demo');
      for (const tab of ['overview', 'records', 'settings']) {
        await page.goto(`/finance/gst?tab=${tab}`);
        await expect(page.getByRole('tab', { selected: true })).toHaveText(new RegExp(tab, 'i'));
        await page.waitForLoadState('networkidle');
        await noOverflow(tab);
        await shot(tab);
      }
      await context.close();
    }
  });
});
