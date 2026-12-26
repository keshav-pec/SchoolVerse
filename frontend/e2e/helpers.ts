import { expect, type Browser, type Page } from '@playwright/test';

export const DEMO_PASSWORD = 'Welcome@123';
/** The web app's address, for pages opened in a new browser context. */
export const WEB = 'http://localhost:5190';

/**
 * The demo school's date (`YYYY-MM-DD`), `days` from today. The server's "today" is the date in the school's time zone, which the seed
 * leaves on the default. `toISOString()` gives the UTC date instead: still yesterday until 05:30 in India.
 */
export function schoolDate(days = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now() + days * 86_400_000);
}

export async function login(page: Page, email: string, password = DEMO_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  // Wait for the session to be established before the test navigates elsewhere.
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

/** A new browser context signed in as `email` (a second person in the same test). */
export async function pageAs(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext({ baseURL: WEB })).newPage();
  await login(page, email);
  return page;
}

/** The two screen sizes every visual pass checks. */
export const VIEWPORTS = [
  ['desktop', 1280, 860],
  ['phone', 390, 844],
] as const;

/**
 * A fresh page at one screen size for a visual pass. `shot` saves `e2e/screenshots/<area>-<label>-<name>.png`;
 * `noOverflow` fails the test (softly, so the pass carries on) when the page scrolls sideways.
 */
export async function visualPage(browser: Browser, area: string, label: string, width: number, height: number) {
  const context = await browser.newContext({ viewport: { width, height }, baseURL: WEB });
  const page = await context.newPage();
  const shot = (name: string) => page.screenshot({ path: `e2e/screenshots/${area}-${label}-${name}.png`, fullPage: true });
  const noOverflow = async (name: string) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect.soft(overflow, `${label} ${name} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(1);
  };
  return { context, page, shot, noOverflow };
}

export async function expectToast(page: Page, text: string | RegExp) {
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: text }).first()).toBeVisible();
}

/** Reads the newest message for an address from the dev outbox (the e2e API has no email provider). */
export async function outboxLink(
  page: Page,
  to: string,
  template: 'ACTIVATION' | 'PASSWORD_RESET' = 'ACTIVATION',
): Promise<string> {
  const res = await page.request.get(`/api/v1/dev/outbox?to=${encodeURIComponent(to)}`);
  const items = (await res.json()).data.items as { template: string; link: string }[];
  const message = items.find((m) => m.template === template);
  if (!message) throw new Error(`No ${template} message for ${to} in the dev outbox`);
  return message.link;
}

/**
 * Creates an active employee with an activated login, through the API, so a flow that is about something else can start
 * from "a person who can sign in". The page must already be signed in as the admin.
 */
export async function createPersonWithLogin(
  page: Page,
  input: { first: string; last: string; code: string; email: string; role?: 'FACULTY' | 'STAFF' },
) {
  const get = async <T>(path: string) =>
    (await (await page.request.get(`/api/v1${path}`)).json()).data as T;
  const post = async <T>(path: string, data: object) => {
    const res = await page.request.post(`/api/v1${path}`, { data });
    if (!res.ok()) throw new Error(`POST ${path} failed: ${res.status()} ${await res.text()}`);
    return ((await res.json()).data ?? null) as T;
  };
  const [locations, departments, designations] = await Promise.all([
    get<{ locationId: string; locationCode: string }[]>('/master/locations'),
    get<{ departmentId: string; code: string }[]>('/departments'),
    get<{ designationId: string; code: string }[]>('/designations'),
  ]);
  const employee = await post<{ employeeId: string }>('/employees', {
    legalFirstName: input.first,
    legalLastName: input.last,
    employeeCategory: 'FACULTY',
    employeeCode: input.code,
    joiningDate: '2024-04-01',
    primaryLocationId: (locations.find((l) => l.locationCode === 'CHD') ?? locations[0]!)
      .locationId,
    departmentId: departments.find((d) => d.code === 'ACADEMICS')!.departmentId,
    designationId: designations.find((d) => d.code === 'PGT')!.designationId,
  });
  await post(`/employees/${employee.employeeId}/status`, { to: 'ACTIVE' });
  await post(`/employees/${employee.employeeId}/user-account`, {
    email: input.email,
    role: input.role ?? 'FACULTY',
  });
  const token = new URL(await outboxLink(page, input.email)).searchParams.get('token')!;
  await post('/auth/activate', { token, password: DEMO_PASSWORD });
  return employee.employeeId;
}

/** Opens a themed dropdown (Combobox) and picks the first option whose text matches. */
export async function chooseOption(
  trigger: import('@playwright/test').Locator,
  text: RegExp | string,
) {
  await trigger.click();
  await trigger.page().getByRole('listbox').getByRole('option').filter({ hasText: text }).first().click();
}

/**
 * Finance screens follow the year-and-campus bar. The academics spec (which runs earlier) activates a newer session, so the finance
 * specs pick the seeded 2026-27 year and the Mohali campus once; the choice is remembered on this browser context.
 */
export async function financeBar(page: Page) {
  // Finance goes by financial year (the school year follows it); the other screens go by school year.
  const bar = page.getByRole('group', { name: /^(school|financial) year and campus$/i });
  await expect(bar).toBeVisible();
  await chooseOption(bar.getByRole('combobox', { name: /^(school|financial) year$/i }), /2026-27/);
  await chooseOption(bar.getByRole('combobox', { name: 'Campus' }), /Mohali/);
}
