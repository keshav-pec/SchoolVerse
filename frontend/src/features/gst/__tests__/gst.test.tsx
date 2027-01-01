import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Navigate, Route, Routes } from 'react-router';
import { bundlePermissions, type BillPaperDTO, type FeeDocumentDTO, type FeeHeadDTO, type FinanceBundle, type GstAttentionDTO, type GstAttentionItemDTO, type GstFileDTO, type GstMonthSummaryDTO, type GstProfileDTO, type GstPurchaseDTO, type GstPurchaseLineDTO, type GstPurchaseListDTO, type GstRegistrationDTO, type GstReturnBriefDTO, type GstReturnDTO, type GstReturnMonthDTO, type GstReturnsDTO, type GstReturnType, type Gstr1Figures, type Gstr3bFigures, type TaxCodeDTO, type TaxLineDTO } from '@shared';
import { academicSession, classOffering, masterLocation, SESSION_ID, sessionFor } from '@/test/fixtures';
import { API, Ready, mockApi, pickOption, renderWithApp, type Handlers } from '@/test/utils';
import { AccountingPage } from '../../finance/accounting/accounting-page';
import { BillDrawer } from '../../finance/bill-drawer';
import { FinanceLayout } from '../../finance/context';
import { ExpensesPage } from '../../finance/expenses/expenses-page';
import { GstPage } from '../gst-page';
import { gstinProblem } from '../gst-numbers';
import { nextStep } from '../month-overview';
import { arnProblem } from '../return-filing';
import { actionOf } from '../return-state';
import { WhyGst, WhyPurchase } from '../why-gst';

const F = `${API}/finance`;
const G = `${F}/gst`;
const GSTIN = '03AAAAA0000A1ZC';
const CAMPUS_2 = 'e2e2e2e2-0000-4000-8000-000000000002';

const number = (over: Partial<GstRegistrationDTO> = {}): GstRegistrationDTO => ({ registrationId: 'reg1', gstin: GSTIN, stateCode: '03', stateName: 'Punjab', startDate: '2026-04-01', endDate: null, locationIds: [], filing: 'MONTHLY', returnsFrom: null, filingNote: null, inUse: true, active: true, ...over });
const profile = (over: Partial<GstProfileDTO> = {}): GstProfileDTO => ({ registered: 'YES', sells: 'ALSO_TAXABLE', recognised: 'YES', note: null, reviewedOn: '2026-12-01', result: 'ACTIVE', headline: 'GST is set up.', missing: [], notes: [], returnsOn: true, registrations: [number()], ...over });
const notNeeded = profile({ registered: 'NO', sells: 'EXEMPT_ONLY', result: 'NOT_NEEDED', returnsOn: false, registrations: [] });
const fresh = profile({ registered: null, sells: null, recognised: null, reviewedOn: null, result: 'NEEDS_REVIEW', returnsOn: false, registrations: [], missing: [{ key: 'registered', message: 'Say whether the school is registered for GST.' }] });

const code = (over: Partial<TaxCodeDTO> = {}): TaxCodeDTO => ({ taxCodeId: 'edu', code: 'EXEMPT_EDU', name: 'Exempt education', category: 'EXEMPT', rateBps: 0, rates: [{ rateBps: 0, effectiveFrom: null }], hsnSac: '9992', unit: null, reason: 'Notification 12/2017, entry 66', educationExemption: true, note: '', status: 'ACTIVE', inUse: true, ...over });
const gst5 = code({ taxCodeId: 'g5', code: 'GST_5', name: 'GST 5%', category: 'TAXABLE', rateBps: 500, rates: [{ rateBps: 1200, effectiveFrom: null }, { rateBps: 500, effectiveFrom: '2026-07-01' }], hsnSac: '6203', unit: 'Pieces', reason: 'Schedule I', educationExemption: false });
const head = (id: string, name: string, over: Partial<FeeHeadDTO> = {}): FeeHeadDTO => ({ feeHeadId: id, code: id.toUpperCase(), name, category: 'TUITION', incomeAccountId: 'a1', incomeAccountName: 'Fees', taxCodeId: 'edu', taxCodeName: 'Exempt education', priceMode: 'EXCLUSIVE', isRecurring: true, isOptional: false, isRefundableDeposit: false, status: 'ACTIVE', inUse: true, ...over });
const noCode = { taxCodeId: null, taxCodeName: null };

const NOV = '/finance/gst?month=2026-11';
const heads = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
const file: GstFileDTO = { importId: 'f1', gstin: GSTIN, month: '2026-11', source: 'TEMPLATE', note: null, fileName: 'nov.csv', rowCount: 4, uploadedByName: 'Gurpreet Kaur', uploadedAt: '2026-12-15T05:00:00.000Z', state: 'ACTIVE' };
const summary = (over: Partial<GstMonthSummaryDTO> = {}): GstMonthSummaryDTO => ({ registrationId: 'reg1', gstin: GSTIN, month: '2026-11', sales: { withGstPaise: 200_000, exemptPaise: 40_000_000 }, gstOnSales: { ...heads, cgstPaise: 18_000, sgstPaise: 18_000, totalPaise: 36_000 }, credit: { thisMonth: { ...heads, totalPaise: 10_000 }, earlierPaise: 2_000, waitingPaise: 5_000 }, toPay: { ...heads, totalPaise: 24_000 }, file, attention: { mustFix: 0, check: 0, info: 0 }, ...over });
const fix = (id: string, over: Partial<GstAttentionItemDTO> = {}): GstAttentionItemDTO => ({ id, key: 'AMOUNTS_DIFFER', level: 'CHECK', month: '2026-11', title: `Amounts differ: ${id}`, detail: 'Our bill has more.', taxPaise: 9_000, registrationId: null, fix: { label: 'Compare', path: `/finance/gst?tab=purchases&month=2026-11&open=${id}` }, ...over });
const attention = (items: GstAttentionItemDTO[] = []): GstAttentionDTO => ({ month: '2026-11', gstin: GSTIN, total: items.filter((i) => i.level !== 'INFO').length, counts: { mustFix: 0, check: 0, info: 0 }, booksChecked: true, items });

const line = (id: string, over: Partial<GstPurchaseLineDTO> = {}): GstPurchaseLineDTO => ({ lineId: `l-${id}`, sourceType: 'expense', sourceId: `x-${id}`, sourceNumber: `EXP/${id}#1`, date: '2026-11-12', taxableValuePaise: 100_000, rateBps: 1800, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: 0, taxPaise: 18_000, itcStatus: 'ELIGIBLE', claimPaise: 18_000, givenUpPaise: 0, decisionReason: 'For the shop', posted: true, cannotClaim: null, suggestion: null, ...over });
const side = { taxableValuePaise: 100_000, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: 0, taxPaise: 18_000, date: '2026-11-12' };
const theirs = (id: string, over: object = {}): GstPurchaseDTO['government'] => ({ ...side, number: id, documentId: `d-${id}`, type: 'INVOICE', month: '2026-11', creditAllowed: true, creditNote: null, ...over }) as GstPurchaseDTO['government'];
const bought = (id: string, over: Partial<GstPurchaseDTO> = {}, lineOver: Partial<GstPurchaseLineDTO> = {}): GstPurchaseDTO => ({ key: id, month: '2026-11', result: 'MATCHED', needsCheck: false, message: 'In the government file.', vendorGstin: '03BBBBB0000B1Z3', vendorName: 'Punjab Book House', ours: { ...side, number: id, lines: [line(id, lineOver)] }, government: theirs(id), differencePaise: 0, possible: null, decision: null, credit: { ...heads, state: 'READY', totalPaise: 18_000, month: '2026-11' }, ...over });
const waiting = (id: string, over: Partial<GstPurchaseLineDTO> = {}) => bought(id, { needsCheck: true, message: 'Decide whether to claim its GST.', credit: { ...heads, state: 'NOT_DECIDED', totalPaise: 0, month: null } }, { itcStatus: 'NEEDS_REVIEW', claimPaise: 0, decisionReason: null, suggestion: { decision: 'PARTIAL', claimPaise: 4_500, reason: 'If the whole school uses this: a part had GST.' }, ...over });
const differs = bought('B-1', { result: 'DIFFERENT', needsCheck: true, message: 'Our bill has ₹180 GST, the government file has ₹90.', government: theirs('B-1', { taxableValuePaise: 50_000, cgstPaise: 4_500, sgstPaise: 4_500, taxPaise: 9_000 }), differencePaise: 9_000 });
const notOurs = bought('B-2', { result: 'NOT_IN_BOOKS', needsCheck: true, message: 'The vendor reported this bill, but it is not in our books.', ours: null, differencePaise: -18_000, credit: { ...heads, state: 'NOT_CLAIMED', totalPaise: 0, month: null } });
const SHARE = '₹2,000 of the ₹8,000 sold in November 2026 had GST. That is 25%.';
const purchases = (items: GstPurchaseDTO[], over: Partial<GstPurchaseListDTO> = {}): GstPurchaseListDTO => {
  const count = (r: string) => items.filter((b) => b.result === r).length;
  return { registrationId: 'reg1', gstin: GSTIN, month: '2026-11', file, counts: { all: items.length, toCheck: items.filter((b) => b.needsCheck).length, MATCHED: count('MATCHED'), DIFFERENT: count('DIFFERENT'), NOT_IN_FILE: count('NOT_IN_FILE'), NOT_IN_BOOKS: count('NOT_IN_BOOKS'), NO_DETAILS: 0 }, share: { month: '2026-11', taxablePaise: 200_000, allPaise: 800_000, shareBps: 2_500, sum: SHARE }, items, ...over };
};
const noRecords = { month: '2026-11', gstin: GSTIN, total: 0, page: 1, pageSize: 50, totals: { ...heads, taxableValuePaise: 0, taxPaise: 0 }, items: [] };

// ── returns (Part 6)
const taxed = { taxableValuePaise: 200_000, cgstPaise: 18_000, sgstPaise: 18_000, igstPaise: 0, taxPaise: 36_000 };
const PRINT = 'a'.repeat(64);
const gstr1 = (over: Partial<Gstr1Figures> = {}): Gstr1Figures => ({ byRate: [{ rateBps: 1800, ...taxed }], taxable: taxed, exemptPaise: 40_000_000, nilRatedPaise: 0, outOfScopePaise: 0, hsn: [], documents: [{ document: 'Bill', from: 'BL/26-27/000001', to: 'BL/26-27/000024', count: 24 }], earlier: { count: 0, valuePaise: 0, taxPaise: 0 }, ...over });
const gstr3b = (over: Partial<Gstr3bFigures> = {}): Gstr3bFigures => ({
  sales: { taxable: taxed, exemptPaise: 40_000_000, nilRatedPaise: 0, outOfScopePaise: 0 }, salesBroughtForward: heads, owed: { ...heads, cgstPaise: 18_000, sgstPaise: 18_000 }, credit: { broughtForward: heads, fresh: { ...heads, cgstPaise: 6_000, sgstPaise: 6_000 }, takenBack: heads, toUse: { ...heads, cgstPaise: 6_000, sgstPaise: 6_000 } },
  used: [{ credit: 'CGST', tax: 'CGST', paise: 6_000 }, { credit: 'SGST', tax: 'SGST', paise: 6_000 }], takenBackOwed: heads, toPay: { ...heads, cgstPaise: 12_000, sgstPaise: 12_000, totalPaise: 24_000 }, carriedForward: { credit: heads, sales: heads }, earlier: { count: 0, valuePaise: 0, taxPaise: 0 }, ...over,
});
const ret = (type: GstReturnType, over: Partial<GstReturnDTO> = {}): GstReturnDTO => ({
  returnId: null, registrationId: 'reg1', gstin: GSTIN, type, month: '2026-11', status: 'NOT_STARTED', dueDate: type === 'GSTR1' ? '2026-12-11' : '2026-12-20', dueDateReason: null, timing: 'NOT_DUE', nil: false, message: 'Check the numbers, then prepare the return.', gstr1: type === 'GSTR1' ? gstr1() : null, gstr3b: type === 'GSTR3B' ? gstr3b() : null,
  recordCount: 30, fingerprint: PRINT, versionNo: null, prepared: null, approved: null, changed: null, waitsFor: null, problems: [], accepted: [], agreement: [{ side: 'SALES', billsPaise: 36_000, booksPaise: 36_000, returnPaise: 36_000, earlierPaise: 0, agrees: true }], filing: null, payment: null, paid: false, you: { mayApprove: false, mayCheckProof: false }, ...over,
});
const by = { byName: 'Gurpreet Kaur', at: '2026-12-08T05:00:00.000Z' };
const draft: Partial<GstReturnDTO> = { returnId: 'r1', status: 'DRAFT', prepared: { ...by, current: true }, message: 'Waiting for someone other than Gurpreet Kaur to approve it.' };
const approvedReturn: Partial<GstReturnDTO> = { ...draft, status: 'APPROVED', versionNo: 1, approved: { byName: 'Anita Rao', at: '2026-12-09T05:00:00.000Z' }, message: 'Approved, but not filed yet. Download the file and use it on the GST portal.' };
const downloaded: Partial<GstReturnDTO> = { ...approvedReturn, status: 'DOWNLOADED', message: 'The file is downloaded, but the return is not filed yet.' };
const ARN = 'AA031226000123A';
const filing: NonNullable<GstReturnDTO['filing']> = { arn: ARN, filedOn: '2026-12-10', proofName: 'ack.pdf', recordedByName: 'Gurpreet Kaur', recordedAt: '2026-12-10T05:00:00.000Z', confirmedByName: null, confirmedAt: null, portal: null, sentBackReason: null };
const waitingProof: Partial<GstReturnDTO> = { ...approvedReturn, status: 'PROOF_CHECK', timing: 'DONE', filing, message: 'Waiting for a second person to check the acknowledgement.' };
const filedReturn: Partial<GstReturnDTO> = { ...waitingProof, status: 'FILED', filing: { ...filing, confirmedByName: 'Anita Rao', confirmedAt: '2026-12-10T08:00:00.000Z' }, message: 'Filed on 10 Dec 2026.' };
const brief = (over: Partial<GstReturnBriefDTO> = {}): GstReturnBriefDTO => ({ returnId: null, status: 'NOT_STARTED', dueDate: '2026-12-11', timing: 'NOT_DUE', arn: null, versionNo: null, approvedByName: null, confirmedByName: null, ...over });
const FILED = brief({ status: 'FILED', timing: 'DONE', arn: ARN });
const monthRow = (month: string, over: Partial<GstReturnMonthDTO> = {}): GstReturnMonthDTO => ({ month, gstr1: brief(), gstr3b: brief(), toPayPaise: null, paid: false, done: false, ...over });
const history = (months: GstReturnMonthDTO[] = [monthRow('2026-11'), monthRow('2026-10', { gstr1: FILED, gstr3b: { ...FILED, arn: 'AA031126000777B' }, toPayPaise: 24_000, paid: true, done: true })], over: Partial<GstReturnsDTO> = {}): GstReturnsDTO => ({ registrationId: 'reg1', gstin: GSTIN, firstMonth: '2026-04', note: null, months, ...over });

const entity = { legalEntityId: 'e1', name: 'Greenfield Trust', legalForm: 'TRUST', pan: null, gstin: GSTIN, gstRegistered: true, stateCode: '03', stateName: 'Punjab', address: null, currency: 'INR', fyStartMonth: 4, status: 'ACTIVE' };

/** The GST screens inside the Finance layout, for an accountant unless other jobs are given. */
function renderGst(route: string, handlers: Handlers = {}, bundles: FinanceBundle[] = ['ACCOUNTANT']) {
  const s = sessionFor('STAFF');
  const api = mockApi('STAFF', {
    [`GET ${API}/auth/me`]: { data: { ...s, permissions: [...new Set([...s.permissions, ...bundlePermissions(bundles)])] } },
    [`GET ${API}/academic-sessions`]: { data: [academicSession] },
    [`GET ${API}/master/locations`]: { data: [masterLocation, { ...masterLocation, locationId: CAMPUS_2, displayName: 'Delhi Campus', isPrimary: false }] },
    [`GET ${API}/academic-sessions/${SESSION_ID}/class-offerings`]: { data: [classOffering] },
    [`GET ${F}/financial-years`]: { data: [{ financialYearId: 'fy1', code: '2026-27', startDate: '2026-04-01', endDate: '2027-03-31', periods: [] }] },
    [`GET ${F}/legal-entity`]: { data: entity },
    [`GET ${G}/profile`]: { data: profile() },
    [`GET ${F}/tax-codes`]: { data: [code(), gst5] },
    [`GET ${F}/fee-heads`]: { data: [head('h1', 'Tuition Fee')] },
    [`GET ${G}/summary`]: { data: summary() },
    [`GET ${G}/attention`]: { data: attention() },
    [`GET ${G}/purchases`]: { data: purchases([]) },
    [`GET ${G}/records/sales`]: { data: noRecords },
    [`GET ${G}/records/purchases`]: { data: noRecords },
    [`GET ${G}/records/hsn`]: { data: noRecords },
    [`GET ${G}/returns`]: { data: history() },
    [`GET ${G}/returns/GSTR1`]: ({ url }) => ({ data: ret('GSTR1', { month: url.searchParams.get('month')! }) }),
    [`GET ${G}/returns/GSTR3B`]: ({ url }) => ({ data: ret('GSTR3B', { month: url.searchParams.get('month')! }) }),
    [`GET ${F}/tax/payments`]: { data: [] },
    [`GET ${F}/bank-accounts`]: { data: [] },
    [`GET ${F}/cash-accounts`]: { data: [{ cashAccountId: 'c1', label: 'Office cash', glAccountId: 'g', locationIds: [], status: 'ACTIVE' }] },
    ...handlers,
  });
  renderWithApp(
    <Ready>
      <Routes>
        <Route path="/finance" element={<FinanceLayout />}>
          <Route path="gst" element={<GstPage />} />
          <Route path="tax" element={<Navigate to="/finance/gst?tab=records" replace />} />
          <Route path="accounting" element={<AccountingPage />} />
          <Route path="expenses" element={<ExpensesPage />} />
        </Route>
      </Routes>
    </Ready>,
    { route },
  );
  return api;
}

const tabNames = () => within(screen.getByRole('tablist', { name: 'GST sections' })).getAllByRole('tab').map((t) => t.textContent);

describe('GST Overview (GST-UX-01, 02)', () => {
  it('(GST-UX-01) a new school answers three questions; nothing is sent until all three are answered', async () => {
    const user = userEvent.setup();
    let saved = false;
    const mock = renderGst('/finance/gst', { [`GET ${G}/profile`]: () => ({ data: saved ? notNeeded : fresh }), [`PUT ${G}/profile`]: () => { saved = true; return { data: notNeeded }; } });
    const card = await screen.findByRole('region', { name: 'GST questions' });
    expect(await within(card).findByText('Greenfield Trust')).toBeInTheDocument(); // known facts are shown, not asked
    await user.click(within(within(card).getByRole('radiogroup', { name: /registered for gst/i })).getByRole('radio', { name: /it has no gst number/i }));
    await user.click(within(card).getByRole('button', { name: 'Save Answers' }));
    expect(within(card).getByRole('alert')).toHaveTextContent('Still needed: What the school sells, Recognised school.');
    expect(mock.callsTo('/gst/profile', 'PUT')).toHaveLength(0);
    await user.click(within(card).getByRole('radio', { name: /only education/i }));
    await user.click(within(card).getByRole('radio', { name: /state board school/i }));
    await user.click(within(card).getByRole('button', { name: 'Save Answers' }));
    expect(await screen.findByTestId('gst-headline')).toHaveTextContent('GST returns are not needed');
    expect(mock.callsTo('/gst/profile', 'PUT')[0]!.body).toEqual({ registered: 'NO', sells: 'EXEMPT_ONLY', recognised: 'YES' });
  });

  it('(GST-UX-02) a school that doesn’t need GST sees why and when it was reviewed: no due date, no warning, no Records', async () => {
    renderGst('/finance/gst', { [`GET ${G}/profile`]: { data: notNeeded } });
    const card = await screen.findByRole('region', { name: 'GST status' });
    expect(card).toHaveTextContent('not registered for GST, and it sells only exempt education');
    expect(card).toHaveTextContent('Last reviewed on 1 Dec 2026');
    expect(within(card).getByRole('button', { name: 'Review My Answers' })).toBeInTheDocument();
    expect(tabNames()).toEqual(['Overview', 'Settings']);
    expect(document.body.textContent ?? '').not.toMatch(/\bdue\b|overdue|GSTR/i);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('(GST-UX-01) a school with GST set up sees its number and answers under Settings, and five tabs', async () => {
    renderGst('/finance/gst?tab=settings');
    expect(await screen.findByTestId('gst-headline')).toHaveTextContent('GST is set up');
    expect(screen.getByRole('region', { name: 'GST status' })).toHaveTextContent(GSTIN);
    expect(tabNames()).toEqual(['Overview', 'Purchases', 'Returns', 'Records', 'Settings']);
  });

  it('(GST-UX-01) a registered school with no number is asked for the number only', async () => {
    const user = userEvent.setup();
    renderGst('/finance/gst', { [`GET ${G}/profile`]: { data: profile({ result: 'NEEDS_REVIEW', registrations: [], missing: [{ key: 'gst_number', message: 'Add the school’s GST number. No GST number is running today.' }] }) } });
    const card = await screen.findByRole('region', { name: 'GST setup' });
    expect(card).toHaveTextContent('1 left');
    await user.click(within(card).getByRole('button', { name: 'Add GST Number' }));
    expect(await screen.findByRole('dialog', { name: 'Add a GST number' })).toBeInTheDocument();
  });

  it('(GST-UX-01) someone in Finance who doesn’t look after GST is told who does', async () => {
    renderGst('/finance/gst?tab=settings', {}, ['COLLECTOR']);
    expect(await screen.findByText('The accountant looks after GST')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'GST sections' })).toBeNull();
  });
});

describe('GST Settings (GST-UX-03, 04)', () => {
  it('(GST-UX-03) the first GST number asks no campus; a wrong letter is caught before saving', async () => {
    expect(gstinProblem(GSTIN)).toBeNull();
    expect(gstinProblem('03AAAAA0000A1ZD')).toMatch(/one letter or number .* is wrong/i);
    expect(gstinProblem('99AAAAA0000A1ZC')).toMatch(/not a state code/);
    const user = userEvent.setup();
    const mock = renderGst('/finance/gst?tab=settings', { [`GET ${G}/profile`]: { data: profile({ registrations: [] }) }, [`POST ${G}/registrations`]: { status: 201, data: number() } });
    await user.click(await screen.findByRole('button', { name: 'Add GST Number' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/which campuses/i)).toBeNull();
    const box = within(dialog).getByRole('textbox', { name: /^gstin/i });
    await user.type(box, '03aaaaa0000a1zd');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/is wrong/);
    await user.clear(box);
    await user.type(box, '03aaaaa0000a1zc');
    expect(within(dialog).getByText(/State: Punjab/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Add GST Number' }));
    await waitFor(() => expect(mock.callsTo('/registrations', 'POST')[0]!.body).toEqual({ gstin: GSTIN, startDate: '2026-04-01', locationIds: [], filing: 'MONTHLY' }));
  });

  it('(GST-UX-03) a second GST number must say which campuses use it', async () => {
    const user = userEvent.setup();
    const mock = renderGst('/finance/gst?tab=settings', { [`POST ${G}/registrations`]: { status: 201, data: number() } });
    await user.click(await screen.findByRole('button', { name: 'Add GST Number' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /^gstin/i }), GSTIN);
    await user.click(within(dialog).getByRole('button', { name: 'Add GST Number' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Still needed: Campuses.');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Delhi Campus' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add GST Number' }));
    await waitFor(() => expect(mock.callsTo('/registrations', 'POST')[0]!.body).toMatchObject({ locationIds: [CAMPUS_2] }));
  });

  it('(GST-UX-04) several fee types get one code in one save; the suggestion ticks tuition and exam fees, never goods', async () => {
    const user = userEvent.setup();
    const mock = renderGst('/finance/gst?tab=settings', {
      [`GET ${F}/fee-heads`]: { data: [head('h1', 'Tuition Fee', noCode), head('h2', 'Exam Fee', { category: 'EXAM', ...noCode }), head('h3', 'Uniform', { category: 'OTHER', ...noCode }), head('h4', 'Annual Fee', { category: 'ANNUAL' }), head('h5', 'Caution Money', { category: 'DEPOSIT', isRefundableDeposit: true, ...noCode })] },
      [`POST ${F}/fee-heads/tax-code`]: { data: { updated: 2 } },
    });
    const card = await screen.findByRole('region', { name: 'Fee types' });
    expect(await within(card).findByText('3 left')).toBeInTheDocument(); // a deposit has no GST, so it is not a problem
    await user.click(within(card).getByRole('button', { name: 'Use This Suggestion' }));
    expect(within(card).getByRole('checkbox', { name: 'Choose Tuition Fee' })).toBeChecked();
    expect(within(card).getByRole('checkbox', { name: 'Choose Exam Fee' })).toBeChecked();
    expect(within(card).getByRole('checkbox', { name: 'Choose Uniform' })).not.toBeChecked();
    expect(mock.callsTo('/fee-heads/tax-code', 'POST')).toHaveLength(0); // a suggestion saves nothing
    await user.click(within(card).getByRole('button', { name: 'Set Tax Code' }));
    await waitFor(() => expect(mock.callsTo('/fee-heads/tax-code', 'POST')[0]!.body).toEqual({ feeHeadIds: ['h1', 'h2'], taxCodeId: 'edu' }));
    await waitFor(() => expect(within(card).queryByRole('button', { name: 'Set Tax Code' })).toBeNull());
    // the same box sets a taxable code by hand
    await user.click(within(card).getByRole('checkbox', { name: 'Choose Uniform' }));
    await pickOption(user, within(card).getByRole('combobox', { name: /tax code for the 1 ticked/i }), /GST 5%/);
    await user.click(within(card).getByRole('button', { name: 'Set Tax Code' }));
    await waitFor(() => expect(mock.callsTo('/fee-heads/tax-code', 'POST')[1]!.body).toEqual({ feeHeadIds: ['h3'], taxCodeId: 'g5' }));
  });

  it('(GST-UX-04) Change A Rate lists the fee types it changes before it can be saved', async () => {
    const user = userEvent.setup();
    const mock = renderGst('/finance/gst?tab=settings', { [`POST ${G}/tax-codes/g5/rates`]: { data: { taxCodeId: 'g5', rates: [], affected: [{ id: 'h3', label: 'Uniform' }], message: 'ok' } } });
    await user.click(await screen.findByRole('button', { name: 'Change the rate of GST 5%' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /^new rate/i }), '12');
    await user.type(within(dialog).getByLabelText(/^starts on/i), '2027-04-01');
    expect(within(dialog).queryByRole('button', { name: 'Save New Rate' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'See What Changes' }));
    expect(await within(dialog).findByRole('list', { name: 'What uses this tax code' })).toHaveTextContent('Uniform');
    await user.click(within(dialog).getByRole('button', { name: 'Save New Rate' }));
    await waitFor(() => expect(mock.callsTo('/rates', 'POST').map((c) => c.body)).toEqual([{ rateBps: 1200, effectiveFrom: '2027-04-01', preview: true }, { rateBps: 1200, effectiveFrom: '2027-04-01', preview: false }]));
  });
});

describe('Why this GST? and the printed bill (GST-UX-05)', () => {
  const billLine = (over: object) => ({ lineId: 'l1', feeHeadId: 'h1', taxCodeId: 'edu', description: 'Tuition Fee', basePaise: 400_000, discountPaise: 0, taxableValuePaise: 400_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, taxPaise: 0, totalPaise: 400_000, explanation: '', gst: { kind: 'EXEMPT', rateBps: 0, hsnSac: '9992', unit: null, gstin: GSTIN, reason: 'Notification 12/2017, entry 66' }, ...over });
  const uniform = billLine({ lineId: 'l2', feeHeadId: 'h3', taxCodeId: 'g5', description: 'Uniform', basePaise: 100_000, taxableValuePaise: 100_000, cgstPaise: 2_500, sgstPaise: 2_500, taxPaise: 5_000, totalPaise: 105_000, gst: { kind: 'TAXABLE', rateBps: 500, hsnSac: '6203', unit: 'Pieces', gstin: GSTIN, reason: 'Schedule I' } });
  const bill = { documentId: 'd1', number: 'BILL/2026-27/000009', kind: 'BILL', studentId: 's1', studentName: 'Riya Sharma', periodKey: '2026-11', issueDate: '2026-11-05', dueDate: '2026-11-10', status: 'ISSUED', totalPaise: 505_000, paidPaise: 0, creditedPaise: 0, balancePaise: 505_000, overdue: false, parentDocumentId: null, journalId: null, isTaxInvoice: true, heading: 'INVOICE_CUM_BILL_OF_SUPPLY', gstin: GSTIN, lines: [billLine({}), uniform], history: [] } as unknown as FeeDocumentDTO;
  const paper: BillPaperDTO = {
    schoolName: 'Greenfield Trust', schoolAddress: 'Mohali', gstin: GSTIN, heading: 'INVOICE_CUM_BILL_OF_SUPPLY', number: bill.number, against: null, issueDate: '2026-11-05', dueDate: '2026-11-10', studentName: 'Riya Sharma', admissionNumber: 'GPS/1', className: 'VIII-A', stateTax: 'SGST',
    lines: bill.lines.map((l) => ({ description: l.description, hsnSac: l.gst!.hsnSac, unit: l.gst!.unit, basePaise: l.basePaise, discountPaise: 0, taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: 0, taxPaise: l.taxPaise, totalPaise: l.totalPaise, gst: l.taxPaise ? '5%' : 'not charged (education)' })),
    totals: { taxableValuePaise: 500_000, cgstPaise: 2_500, sgstPaise: 2_500, igstPaise: 0, totalPaise: 505_000 }, paidPaise: 0, balancePaise: 505_000,
  };
  const renderBill = () => {
    mockApi('SCHOOL_ADMIN', { [`GET ${F}/fee-documents/d1`]: { data: bill }, [`GET ${F}/fee-documents/d1/paper`]: { data: paper }, [`GET ${F}/tax-codes`]: { data: [code(), gst5] } });
    renderWithApp(
      <Ready>
        <BillDrawer documentId="d1" onClose={() => undefined} />
      </Ready>,
    );
  };

  it('(GST-UX-05) a mixed bill has the right heading, and Why? explains the exempt line and the taxable line', async () => {
    const user = userEvent.setup();
    renderBill();
    const drawer = await screen.findByRole('dialog', { name: `Invoice-cum-Bill of Supply ${bill.number}` });
    expect(drawer).toHaveTextContent(`School’s GSTIN ${GSTIN}`);
    expect(drawer).toHaveTextContent('HSN/SAC 6203 · Pieces');
    await user.click(within(drawer).getByRole('button', { name: 'Why this GST on Tuition Fee?' }));
    expect(await screen.findByTestId('why-sentence')).toHaveTextContent('No GST. This is education by a recognised school.');
    expect(screen.queryByText(/entry 66/)).toBeNull(); // the legal reference is one press away
    await user.click(screen.getByRole('button', { name: 'More Details' }));
    expect(screen.getByText(/entry 66/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'Why this GST on Uniform?' }));
    const why = await screen.findByRole('dialog', { name: 'Why this GST?' });
    expect(await within(why).findByTestId('why-sentence')).toHaveTextContent('5% GST. ₹1,000 + ₹25 CGST + ₹25 SGST.');
    expect(why).toHaveTextContent('1 Jul 2026'); // the day this rate started
    expect(why).toHaveTextContent(GSTIN);
  });

  it('(GST-UX-05) Print Bill prints the paper with its heading, codes and tax split', async () => {
    const user = userEvent.setup();
    let printed = '';
    const print = vi.spyOn(window, 'print').mockImplementation(() => void (printed = document.querySelector('.sv-print')?.textContent ?? ''));
    renderBill();
    await user.click(await screen.findByRole('button', { name: `Print Bill ${bill.number}` }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    for (const text of ['Greenfield Trust', `GSTIN: ${GSTIN}`, 'Invoice-cum-Bill of Supply', '6203 · Pieces', 'GST: not charged (education)', 'GST: 5%', '₹5,050']) expect(printed).toContain(text);
    print.mockRestore();
  });

  it('(GST-UX-05) on a purchase, Why? says whether the GST is claimed or added to the cost', async () => {
    const user = userEvent.setup();
    mockApi('SCHOOL_ADMIN', {});
    const tax: TaxLineDTO = { lineId: 't1', sourceType: 'expense', sourceId: 'x1', sourceNumber: 'EXP/1', date: '2026-11-05', vendorName: 'Sharma Electricals', taxableValuePaise: 100_000, rateBps: 1800, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: 0, taxPaise: 18_000, itcStatus: 'NOT_ELIGIBLE', decisionReason: null, vendorGstin: null, vendorBillNumber: null, gstin: null, claimPaise: 0, givenUpPaise: 0 };
    renderWithApp(
      <Ready>
        <WhyGst about="EXP/1">
          <WhyPurchase lines={[tax]} />
        </WhyGst>
      </Ready>,
    );
    await user.click(await screen.findByRole('button', { name: 'Why this GST on EXP/1?' }));
    expect(await screen.findByTestId('why-sentence')).toHaveTextContent('18% GST. ₹1,000 + ₹90 CGST + ₹90 SGST.');
    expect(screen.getByText(/added to the cost/)).toBeInTheDocument();
  });

  it('(GST-ITC-04) on a purchase, Why? says how much of the GST is claimed and how much was given up', async () => {
    const user = userEvent.setup();
    mockApi('SCHOOL_ADMIN', {});
    const part: TaxLineDTO = { lineId: 't1', sourceType: 'expense', sourceId: 'x1', sourceNumber: 'EXP/1', date: '2026-11-05', vendorName: 'City Stationers', taxableValuePaise: 100_000, rateBps: 1800, cgstPaise: 9_000, sgstPaise: 9_000, igstPaise: 0, taxPaise: 18_000, itcStatus: 'PARTIAL', decisionReason: 'Shared', vendorGstin: null, vendorBillNumber: 'A-1', gstin: GSTIN, claimPaise: 4_000, givenUpPaise: 0 };
    renderWithApp(
      <Ready>
        <WhyGst about="EXP/1">
          <WhyPurchase lines={[part]} />
        </WhyGst>
        <WhyGst about="EXP/2">
          <WhyPurchase lines={[{ ...part, itcStatus: 'ELIGIBLE', claimPaise: 0, givenUpPaise: 18_000 }]} />
        </WhyGst>
      </Ready>,
    );
    await user.click(await screen.findByRole('button', { name: 'Why this GST on EXP/1?' }));
    expect(await screen.findByText('The school claims ₹40 of this GST back. The rest is added to the cost.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'Why this GST on EXP/2?' }));
    expect(await screen.findByText(/then gave up ₹180 of it/)).toBeInTheDocument();
  });
});

describe('purchases with GST (TAX-06)', () => {
  const vendors = [{ vendorId: 'v1', name: 'Sharma Electricals', gstin: null, status: 'ACTIVE', payablePaise: 0 }];
  const spend: Handlers = {
    [`GET ${F}/expense-categories`]: { data: [{ categoryId: 'cat1', name: 'Utilities', status: 'ACTIVE', accountName: 'Utilities' }] },
    [`GET ${F}/vendors`]: { data: vendors },
    [`GET ${F}/expenses`]: { data: { items: [], total: 0, page: 1, pageSize: 25 } },
  };
  const openForm = async (gstin: string | null) => {
    const user = userEvent.setup();
    const mock = renderGst('/finance/expenses', { ...spend, [`POST ${G}/preview`]: { data: { status: 'READY', issue: null, kind: 'TAXABLE', rateBps: 1800, amounts: null, hsnSac: null, unit: null, gstin, stateCode: '03', canClaim: false, reason: '' } } });
    const panel = await screen.findByRole('region', { name: 'Add expense' });
    await user.type(within(panel).getByRole('textbox', { name: /^amount/i }), '500');
    await pickOption(user, within(panel).getByRole('combobox', { name: /^category/i }), /utilities/i);
    await user.click(within(panel).getByRole('radio', { name: /cash/i }));
    await user.click(within(panel).getByRole('checkbox', { name: 'This bill has GST' }));
    return { user, panel, mock };
  };

  it('(TAX-06) a school with no GST number is not asked about claiming: GST is added to the cost', async () => {
    const { panel } = await openForm(null);
    expect(await within(panel).findByText(/GST is added to the cost/)).toBeInTheDocument();
    expect(within(panel).queryByRole('radiogroup', { name: 'ITC choice' })).toBeNull();
    expect(within(panel).getByRole('textbox', { name: /vendor’s bill number/i })).toBeInTheDocument();
  });

  it('(TAX-06) Claim needs a vendor with a GSTIN and the vendor’s bill number, and says so before sending', async () => {
    const { user, panel, mock } = await openForm(GSTIN);
    await user.click(await within(panel).findByRole('radio', { name: /^Claim/ }));
    const save = within(panel).getByRole('button', { name: 'Save Expense' });
    await user.click(save);
    expect(within(panel).getByRole('alert')).toHaveTextContent('Still needed: Vendor, Vendor’s bill number.');
    await pickOption(user, within(panel).getByRole('combobox', { name: /^vendor/i }), /sharma/i);
    await user.type(within(panel).getByRole('textbox', { name: /vendor’s bill number/i }), 'SE/9');
    await user.click(save);
    expect(within(panel).getByRole('alert')).toHaveTextContent('Sharma Electricals has no GSTIN');
    expect(mock.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/finance/expenses'))).toHaveLength(0);
  });
});

describe('the month on Overview (GST-UX-07, 08)', () => {
  it('(GST-UX-07) shows only the problems, worst first; what is done and what is good to know stay out of the count', async () => {
    const user = userEvent.setup();
    const items = [fix('L1', { key: 'CLAIM_NOT_DECIDED', level: 'MUST_FIX', title: 'EXP/1: decide whether to claim its GST', fix: { label: 'Decide', path: '/finance/gst?tab=purchases&month=2026-11&open=L1' } }), fix('B-1'), fix('W1', { key: 'CREDIT_WAITING', level: 'INFO', title: 'Credit still waiting: B-9' })];
    renderGst(NOV, { [`GET ${G}/attention`]: { data: attention(items) } });
    expect(await screen.findByTestId('gst-next-step')).toHaveTextContent('Fix 2 things for November 2026');
    const card = screen.getByRole('region', { name: 'Things to fix' });
    expect(card).toHaveTextContent('2 left');
    expect(within(within(card).getByRole('list', { name: 'Still to fix' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual([expect.stringContaining('Must fix'), expect.stringContaining('Please check')]);
    expect(within(card).getByRole('region', { name: 'Good to know' })).toHaveTextContent('Credit still waiting');
    expect(within(card).queryByRole('list', { name: 'Done' })).toBeNull();
    await user.click(within(card).getByRole('button', { name: /show what is done/i }));
    const done = within(card).getByRole('list', { name: 'Done' });
    expect(done).toHaveTextContent('The government file is in');
    expect(done).not.toHaveTextContent('Purchases agree'); // two of them don't
    const tiles = screen.getByLabelText('The month in numbers');
    for (const text of ['Sales with GST₹2,000', 'Exempt sales: ₹4,00,000', 'GST on sales₹360', 'Credit to use₹120', '₹50 more is waiting', '₹240']) expect(tiles).toHaveTextContent(text);
  });

  it('(GST-UX-08) the next step changes as things are done: upload, then fix, then nothing', () => {
    const link = (to: Record<string, string>) => `/finance/gst?tab=${to.tab}`;
    const step = (over: Partial<Parameters<typeof nextStep>[0]>) => nextStep({ month: '2026-11', today: '2026-12-20', attention: attention([fix('B-1')]), file, canUpload: true, link, ...over });
    expect(step({ file: null })).toMatchObject({ title: 'Upload the November 2026 government file', action: { to: '/finance/gst?tab=purchases' } });
    expect(step({})).toMatchObject({ title: 'Fix 1 thing for November 2026', action: { label: 'Compare' } });
    expect(step({ attention: attention() })).toMatchObject({ tone: 'clean', title: 'Nothing to fix for November 2026.' });
    // the file is not there before the 14th, and is not asked from someone who can't upload it
    expect(step({ file: null, today: '2026-12-10' }).title).toBe('Fix 1 thing for November 2026');
    expect(step({ file: null, today: '2026-12-10', attention: attention() }).title).toBe('Wait for the November 2026 government file');
    expect(step({ file: null, canUpload: false, attention: attention() })).toMatchObject({ tone: 'wait', title: 'The November 2026 government file is not uploaded yet' });
    expect(step({ month: '2026-12', file: null, attention: attention() }).title).toBe('Nothing to fix for December 2026 so far');
  });

  it('(GST-UX-07) someone at one campus of the number sees their own list, and is told why there are no totals', async () => {
    renderGst(NOV, { [`GET ${G}/summary`]: { status: 403, error: { code: 'GST_CAMPUS_ACCESS', message: 'This needs access to every campus of the GST number.' } }, [`GET ${G}/attention`]: { data: attention([fix('B-1')]) } });
    expect(await screen.findByText(/needs access to every campus/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Things to fix' })).toHaveTextContent('Amounts differ: B-1');
    expect(screen.queryByLabelText('The month in numbers')).toBeNull();
  });
});

describe('Purchases (GST-UX-09 to 12)', () => {
  const show = (items: GstPurchaseDTO[], handlers: Handlers = {}, bundles?: FinanceBundle[], route = `${NOV}&tab=purchases`) => renderGst(route, { [`GET ${G}/purchases`]: { data: purchases(items) }, ...handlers }, bundles);

  it('(GST-UX-07) opens on what to check; the rest is behind the filters', async () => {
    const user = userEvent.setup();
    show([differs, notOurs, bought('B-3')]);
    const table = await screen.findByRole('table', { name: 'Purchases' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByRole('button', { name: 'Compare: bill B-1' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Matched (1)' }));
    expect(within(screen.getByRole('table', { name: 'Purchases' })).getByRole('button', { name: 'Open: bill B-3' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Compare: bill B-1' })).toBeNull();
  });

  it('(GST-UX-07) a file with mistakes lists every wrong line; a second file for the month asks before it replaces the first', async () => {
    const user = userEvent.setup();
    let answer: { status: number; error?: object; data?: object } = { status: 400, error: { code: 'GST_FILE_INVALID', message: 'Nothing was saved. Correct 2 lines and upload again.', details: { problems: [{ row: 3, message: 'The date is not right.' }, { row: 7, message: 'The bill number is missing.' }] } } };
    const mock = show([differs], { [`GET ${G}/purchases`]: { data: purchases([differs], { file: null }) }, [`POST ${G}/2b/import`]: () => answer as never });
    const card = await screen.findByRole('region', { name: 'Government file' });
    const send = within(card).getByRole('button', { name: 'Upload Government File' });
    await user.click(send);
    expect(within(card).getByRole('alert')).toHaveTextContent('Still needed: Government file.');
    await user.upload(within(card).getByLabelText(/^government file/i), new File(['a'], 'nov.csv', { type: 'text/csv' }));
    await user.click(send);
    expect(await within(card).findByRole('list', { name: 'Lines to correct' })).toHaveTextContent('Line 7: The bill number is missing.');
    answer = { status: 409, error: { code: 'GST_FILE_EXISTS', message: 'There is already a government file for November 2026. Replace it?' } };
    await user.click(send);
    const ask = await screen.findByRole('alertdialog');
    answer = { status: 201, data: { file, counts: { ...purchases([differs, bought('B-3')]).counts } } };
    await user.click(within(ask).getByRole('button', { name: 'Replace File' }));
    expect(await screen.findByTestId('upload-result')).toHaveTextContent('2 purchases · 1 matched · 1 to check');
    expect(mock.callsTo('/2b/import', 'POST')).toHaveLength(3);
  });

  it('(GST-UX-09) Add The Bill opens the vendor bill form filled in, and offers an unknown vendor as a new one', async () => {
    const user = userEvent.setup();
    let known = false;
    const mock = show([notOurs], {
      [`GET ${F}/vendors`]: () => ({ data: known ? [{ vendorId: 'v2', name: 'Punjab Book House', gstin: '03BBBBB0000B1Z3', status: 'ACTIVE', payablePaise: 0 }] : [] }),
      [`GET ${F}/expense-categories`]: { data: [{ categoryId: 'cat1', name: 'Books', status: 'ACTIVE', accountName: 'Books' }] },
      [`POST ${F}/vendors`]: () => { known = true; return { status: 201, data: { vendorId: 'v2' } }; },
      [`POST ${F}/vendor-bills`]: { status: 201, data: {} },
    });
    await user.click(await screen.findByRole('button', { name: 'Add The Bill: bill B-2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add the missing bill' });
    expect(within(dialog).getByRole('textbox', { name: /^their bill number/i })).toHaveValue('B-2');
    expect(within(dialog).getByLabelText(/^bill date/i)).toHaveValue('2026-11-12');
    expect(within(dialog).getByRole('textbox', { name: /^gst %/i })).toHaveValue('18');
    expect(await within(dialog).findByRole('textbox', { name: /^new vendor’s name/i })).toHaveValue('Punjab Book House');
    await user.click(within(dialog).getByRole('button', { name: 'Add Vendor' }));
    await waitFor(() => expect(within(dialog).queryByRole('region', { name: 'New vendor' })).toBeNull());
    expect(mock.calls.find((c) => c.method === 'POST' && c.path.endsWith('/finance/vendors'))!.body).toEqual({ name: 'Punjab Book House', gstin: '03BBBBB0000B1Z3', stateCode: '03' });
    await user.type(within(dialog).getByRole('textbox', { name: /^what/i }), 'Library books');
    await pickOption(user, within(dialog).getByRole('combobox', { name: /^category/i }), /books/i);
    // a different GST total than the vendor reported is pointed out
    const rate = within(dialog).getByRole('textbox', { name: /^gst %/i });
    await user.clear(rate);
    await user.type(rate, '5');
    expect(within(dialog).getByText(/vendor reported ₹180 GST. This bill has ₹50/)).toBeInTheDocument();
    await user.clear(rate);
    await user.type(rate, '18');
    await user.click(within(dialog).getByRole('button', { name: /^Save Bill of ₹1,180/ }));
    await waitFor(() => expect(mock.callsTo('/vendor-bills', 'POST')[0]!.body).toMatchObject({ vendorId: 'v2', vendorBillNumber: 'B-2', date: '2026-11-12', lines: [{ taxableValuePaise: 100_000, gstRateBps: 1800 }] }));
  });

  it('(GST-UX-10) Claim Part shows the suggested share, how it was worked out, and what it changes in rupees', async () => {
    const user = userEvent.setup();
    const mock = show([waiting('B-5')], { [`POST ${F}/tax/itc-review`]: { data: { decided: 1 } } });
    await user.click(await screen.findByRole('button', { name: 'Decide: bill B-5' }));
    const panel = await screen.findByRole('dialog', { name: 'Punjab Book House' });
    const choice = within(panel).getByRole('radio', { name: /^Claim Part/ });
    expect(choice).toBeChecked(); // a suggestion, not a decision
    expect(choice).toHaveTextContent('₹45 is claimed, ₹135 is added to the cost.');
    expect(within(panel).getByTestId('claim-share')).toHaveTextContent(SHARE);
    expect(mock.callsTo('/itc-review', 'POST')).toHaveLength(0);
    const amount = within(panel).getByRole('textbox', { name: /^amount to claim/i });
    await user.clear(amount);
    await user.type(amount, '200');
    await user.type(within(panel).getByRole('textbox', { name: /^reason/i }), 'Shared with the shop');
    await user.click(within(panel).getByRole('button', { name: 'Save Decision' }));
    expect(within(panel).getAllByRole('alert')[0]).toHaveTextContent('must be less than ₹180');
    await user.clear(amount);
    await user.type(amount, '60');
    await user.click(within(panel).getByRole('button', { name: 'Save Decision' }));
    await waitFor(() => expect(mock.callsTo('/itc-review', 'POST')[0]!.body).toEqual({ lineIds: ['l-B-5'], decision: 'PARTIAL', claimPaise: 6_000, reason: 'Shared with the shop' }));
  });

  it('(GST-UX-10) several purchases are decided at once with one share and one reason; one that can’t be claimed stops Claim', async () => {
    const user = userEvent.setup();
    const mock = show([waiting('B-5'), waiting('B-6'), waiting('B-7', { cannotClaim: 'The number on the vendor’s bill is missing.' })], { [`POST ${F}/tax/itc-review`]: { data: { decided: 2 } } });
    await user.click(await screen.findByRole('checkbox', { name: 'Choose every purchase to decide' }));
    const box = screen.getByRole('region', { name: 'Decide the ticked purchases' });
    await user.type(within(box).getByRole('textbox', { name: /^reason/i }), 'Shared');
    await user.click(within(box).getByRole('button', { name: 'Save Decision' }));
    expect(within(box).getByRole('alert')).toHaveTextContent('EXP/B-7 can’t be claimed.');
    await user.click(screen.getByRole('checkbox', { name: 'Choose bill B-7' }));
    expect(within(box).getByRole('textbox', { name: /^share to claim/i })).toHaveValue('25');
    expect(within(box).getByRole('radio', { name: /^Claim Part/ })).toHaveTextContent('₹90 is claimed, ₹270 is added to the cost.');
    await user.click(within(box).getByRole('button', { name: 'Save Decision' }));
    await waitFor(() => expect(mock.callsTo('/itc-review', 'POST')[0]!.body).toEqual({ lineIds: ['l-B-5', 'l-B-6'], decision: 'PARTIAL', shareBps: 2_500, reason: 'Shared' }));
  });

  it('(GST-UX-10) accepting a difference says how much is added to the cost, and needs a reason', async () => {
    const user = userEvent.setup();
    const mock = show([differs], { [`POST ${G}/matches`]: { status: 201, data: { matchId: 'm1', movedToCostPaise: 9_000 } } });
    await user.click(await screen.findByRole('button', { name: 'Compare: bill B-1' }));
    const panel = await screen.findByRole('dialog', { name: 'Punjab Book House' });
    expect(within(panel).getByRole('row', { name: /total gst/i })).toHaveTextContent('Total GST₹180₹90');
    expect(within(panel).getByRole('region', { name: 'Settle the difference' })).toHaveTextContent('₹90 is added to the cost.');
    await user.click(within(panel).getByRole('button', { name: 'Accept The Difference' }));
    const ask = await screen.findByRole('dialog', { name: 'Accept the difference?' });
    await user.type(within(ask).getByRole('textbox', { name: /^reason/i }), 'Vendor charged less');
    await user.click(within(ask).getByRole('button', { name: 'Accept The Difference' }));
    await waitFor(() => expect(mock.callsTo('/matches', 'POST')[0]!.body).toEqual({ action: 'ACCEPT_DIFFERENCE', documentId: 'd-B-1', reason: 'Vendor charged less' }));
  });

  it('(GST-UX-11) the GST number and month stay when a bill is opened and closed, and when the tab changes', async () => {
    const user = userEvent.setup();
    const two = profile({ registrations: [number({ locationIds: [masterLocation.locationId] }), number({ registrationId: 'reg2', gstin: '07AAAAA0000A1Z4', stateCode: '07', stateName: 'Delhi', locationIds: [CAMPUS_2] })] });
    const mock = show([differs], { [`GET ${G}/profile`]: { data: two } }, undefined, '/finance/gst?tab=purchases&month=2026-10&number=reg2');
    await user.click(await screen.findByRole('button', { name: 'Compare: bill B-1' }));
    await screen.findByRole('dialog', { name: 'Punjab Book House' });
    await user.click(screen.getByRole('button', { name: 'Close panel' }));
    await user.click(screen.getByRole('tab', { name: 'Records' }));
    expect(await screen.findByRole('combobox', { name: 'GST number' })).toHaveTextContent('07AAAAA0000A1Z4');
    expect(screen.getByRole('combobox', { name: 'GST month' })).toHaveTextContent('October 2026');
    await waitFor(() => expect(mock.callsTo('/records/sales', 'GET')).not.toHaveLength(0));
    expect(mock.callsTo('/gst/purchases', 'GET').length).toBeGreaterThan(0);
  });

  it('(GST-UX-12) someone who may not decide sees the bills but no claim or match buttons', async () => {
    const user = userEvent.setup();
    show([waiting('B-5'), differs, notOurs], {}, ['AUDITOR']);
    await user.click(await screen.findByRole('button', { name: 'Open: bill B-5' }));
    const panel = await screen.findByRole('dialog', { name: 'Punjab Book House' });
    expect(panel).toHaveTextContent('The accountant decides this.');
    for (const name of ['Save Decision', 'Accept The Difference', 'Not Ours', 'Give Up This Claim']) expect(within(panel).queryByRole('button', { name })).toBeNull();
    await user.click(within(panel).getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Upload Government File' })).toBeNull();
  });

  it('(GST-UX-11) a link to a bill that is fixed already says so instead of showing nothing', async () => {
    show([bought('B-3')], {}, undefined, `${NOV}&tab=purchases&open=gone`);
    expect(await screen.findByText(/is not on the November 2026 list any more/)).toBeInTheDocument();
    expect(screen.getByTestId('purchases-empty')).toHaveTextContent('Nothing to check for November 2026.');
  });
});

describe('Records (GST-UX-11)', () => {
  it('(GST-UX-11) a purchase opens with its Why?, the month that uses it and the way to the comparison; nothing can be edited', async () => {
    const user = userEvent.setup();
    const record = { ...line('B-3'), number: 'EXP/B-3', description: 'Library books', vendorName: 'Punjab Book House', vendorGstin: '03BBBBB0000B1Z3', billNumber: 'B-3', journalId: 'j1', billKey: 'B-3', billMonth: '2026-12', result: 'MATCHED', creditMonth: '2026-12', gstin: GSTIN, returns: [{ type: 'GSTR3B', month: '2026-12', status: 'FILED' }] };
    renderGst(`${NOV}&tab=records`, { [`GET ${G}/records/purchases`]: { data: { ...noRecords, total: 1, totals: { ...heads, cgstPaise: 9_000, sgstPaise: 9_000, taxableValuePaise: 100_000, taxPaise: 18_000 }, items: [record] } } });
    await user.click(await screen.findByRole('button', { name: 'Purchases' }));
    expect(await screen.findByTestId('records-total')).toHaveTextContent('1 line · Value ₹1,000 · GST ₹180');
    await user.click(screen.getByRole('button', { name: 'Open EXP/B-3' }));
    const panel = await screen.findByRole('dialog', { name: 'EXP/B-3' });
    expect(within(panel).getByTestId('why-sentence')).toHaveTextContent('18% GST. ₹1,000 + ₹90 CGST + ₹90 SGST.');
    expect(panel).toHaveTextContent('The credit is used in December 2026.');
    expect(panel).toHaveTextContent('In GSTR-3B for December 2026, filed.');
    expect(within(panel).getByRole('button', { name: 'See The Entry In The Books' })).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Compare With The Government File' })).toHaveAttribute('href', '/finance/gst?month=2026-12&tab=purchases&open=B-3');
  });
});

describe('Returns (GST-UX-13 to 18)', () => {
  const RETURNS = `${NOV}&tab=returns`;
  const at = (type: GstReturnType, step = '') => `${RETURNS}&return=${type}${step && `&step=${step}`}`;
  const one = (type: GstReturnType, over: Partial<GstReturnDTO>): Handlers => ({ [`GET ${G}/returns/${type}`]: { data: ret(type, over) } });
  const BANK = { [`GET ${F}/bank-accounts`]: { data: [{ bankAccountId: 'b1', label: 'State Bank', accountNumberMasked: '••••1234', status: 'ACTIVE' }] } };
  const change: GstReturnDTO['changed'] = { message: '1 record was added after approval. GST on sales went down by ₹50.', valueChangePaise: -100_000, taxChangePaise: -5_000, total: 1, items: [{ change: 'ADDED', part: 'SALE', document: 'Credit note', number: 'CN/26-27/000003', date: '2026-11-28', description: 'Uniform', valueChangePaise: -100_000, taxChangePaise: -5_000 }] };
  const PREPARER: FinanceBundle[] = ['ACCOUNTANT'];
  const APPROVER: FinanceBundle[] = ['APPROVER'];

  it('(GST-UX-13) each status has its words and one button, for the person who can press it', async () => {
    const cases: [Partial<GstReturnDTO>, FinanceBundle[], string, string][] = [
      [{}, PREPARER, 'Not Started', 'Prepare Return: GSTR-1'],
      [{ problems: [fix('B-1', { level: 'MUST_FIX' })] }, PREPARER, 'Not Started', 'Fix Problems: GSTR-1'],
      [draft, PREPARER, 'Draft', 'Open: GSTR-1'],
      [{ ...draft, you: { mayApprove: true, mayCheckProof: false } }, APPROVER, 'Draft', 'Check And Approve: GSTR-1'],
      [approvedReturn, PREPARER, 'Approved', 'Download File: GSTR-1'],
      [approvedReturn, APPROVER, 'Approved', 'Open: GSTR-1'],
      [downloaded, PREPARER, 'File Downloaded', 'Save Proof: GSTR-1'],
      [waitingProof, PREPARER, 'Waiting for Proof Check', 'Open: GSTR-1'],
      [{ ...waitingProof, you: { mayApprove: false, mayCheckProof: true } }, APPROVER, 'Waiting for Proof Check', 'Check Proof: GSTR-1'],
      [filedReturn, PREPARER, 'Filed', 'Open: GSTR-1'],
    ];
    for (const [over, bundles, status, button] of cases) {
      renderGst(RETURNS, one('GSTR1', over), bundles);
      const card = await screen.findByRole('region', { name: 'GSTR-1' });
      expect(within(card).getByText(status, { selector: 'span' }), button).toBeInTheDocument();
      expect(within(card).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual([button]);
      cleanup();
    }
    expect(actionOf(ret('GSTR3B', filedReturn), true)).toMatchObject({ next: 'PAY', label: 'Record Tax Payment', mine: true });
    expect(actionOf(ret('GSTR3B', { ...filedReturn, paid: true }), true).next).toBeNull();
  });

  it('(GST-UX-13) the month is done only when the server says so; other months are one line each with their ARN', async () => {
    const both = brief({ status: 'FILED', timing: 'DONE', arn: ARN });
    renderGst(RETURNS, { ...one('GSTR1', filedReturn), ...one('GSTR3B', { ...filedReturn, paid: true }), [`GET ${G}/returns`]: { data: history([monthRow('2026-11', { gstr1: both, gstr3b: both, toPayPaise: 24_000, paid: true }), history().months[1]!]) } });
    const month = await screen.findByRole('region', { name: 'Returns for November 2026' });
    expect(within(month).queryByText('Month Done')).toBeNull(); // filed and paid, but the books differ
    expect(month).toHaveTextContent('The GST in the books is not the same as on the bills');
    const october = within(screen.getByRole('region', { name: 'Other months' })).getByRole('listitem');
    expect(october).toHaveTextContent('October 2026');
    expect(october).toHaveTextContent('₹240 paid');
    expect(october).toHaveTextContent('ARN AA031126000777B');
    await userEvent.setup().click(within(october).getByRole('link', { name: 'Open October 2026' }));
    expect(await screen.findByTestId('month-done')).toHaveTextContent('Month Done');
  });

  it('(GST-UX-14) downloading the file says “not filed yet” and never shows Filed', async () => {
    const user = userEvent.setup();
    let taken = false;
    vi.stubGlobal('open', vi.fn());
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    const mock = renderGst(at('GSTR1'), { [`GET ${G}/returns/GSTR1`]: () => ({ data: ret('GSTR1', taken ? downloaded : approvedReturn) }), [`POST ${G}/returns/r1/download`]: () => { taken = true; return { data: {} }; } });
    const card = await screen.findByRole('region', { name: 'File on the GST portal' });
    expect(within(card).getByRole('link', { name: 'Open GST Portal' })).toHaveAttribute('href', 'https://www.gst.gov.in/');
    await user.click(within(card).getByRole('button', { name: 'Download File' }));
    expect(await screen.findByText('File downloaded. Not filed yet.')).toBeInTheDocument();
    expect(mock.callsTo('/returns/r1/download')[0]!.body).toEqual({ format: 'json' });
    expect(screen.queryByText('Filed')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'I Filed It. Save Proof' }));
    expect(await screen.findByRole('region', { name: 'Save proof' })).toBeInTheDocument();
  });

  it('(GST-UX-15) numbers that changed after approval show a banner with what changed, and are sent again', async () => {
    const user = userEvent.setup();
    const mock = renderGst(at('GSTR1'), { ...one('GSTR1', { ...approvedReturn, versionNo: null, prepared: { ...by, current: false }, changed: change }), [`POST ${G}/returns/prepare`]: { data: ret('GSTR1', draft) } });
    const banner = await screen.findByRole('region', { name: 'Numbers changed' });
    expect(banner).toHaveTextContent('1 record was added after approval. GST on sales went down by ₹50.');
    expect(screen.getByText('Numbers Changed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download File' })).toBeNull();
    await user.click(within(banner).getByRole('button', { name: 'See What Changed' }));
    expect(within(banner).getByRole('list', { name: 'What changed' })).toHaveTextContent('Added: Credit note CN/26-27/000003, 28 Nov 2026');
    await user.click(within(screen.getByRole('region', { name: 'Send for approval' })).getByRole('button', { name: 'Send Again For Approval' }));
    await waitFor(() => expect(mock.callsTo('/returns/prepare')).toHaveLength(1));
    expect(mock.callsTo('/returns/prepare')[0]!.body).toEqual({ type: 'GSTR1', month: '2026-11', registrationId: 'reg1' });
  });

  it('(GST-UX-15) once the tax is paid, the approved numbers are filed and nothing is sent again', async () => {
    renderGst(at('GSTR3B'), one('GSTR3B', { ...approvedReturn, changed: change, paid: true, payment: { paidOn: '2026-12-18', cashPaise: 24_000, creditUsedPaise: 12_000, interestPaise: 0, lateFeePaise: 0, challanNumber: 'CPIN1', bankAccountId: 'b1', journalId: 'j1', recordedByName: 'Gurpreet Kaur' } }));
    expect(await screen.findByRole('region', { name: 'Numbers changed' })).toHaveTextContent('File the approved numbers. The change goes into the next return.');
    expect(screen.queryByRole('button', { name: /send again/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Download Number Sheet' })).toBeInTheDocument();
  });

  it('(GST-UX-16) the person who prepared it sees who has to approve, not an Approve button; the approver sends back the numbers they saw', async () => {
    const user = userEvent.setup();
    renderGst(at('GSTR1'), one('GSTR1', draft));
    const waitingCard = await screen.findByRole('region', { name: 'Approve' });
    expect(waitingCard).toHaveTextContent('Prepared by Gurpreet Kaur');
    expect(waitingCard).toHaveTextContent('Someone else has to approve it.');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    cleanup();

    const mock = renderGst(at('GSTR1'), { ...one('GSTR1', { ...draft, accepted: [{ title: 'Amounts differ: B-1', reason: 'The vendor corrects it' }], you: { mayApprove: true, mayCheckProof: false } }), [`POST ${G}/returns/r1/approve`]: { data: ret('GSTR1', approvedReturn) } }, APPROVER);
    const card = await screen.findByRole('region', { name: 'Approve' });
    expect(within(card).getByRole('group', { name: 'GST on sales' })).toHaveTextContent('₹360');
    expect(card).toHaveTextContent('The vendor corrects it');
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(mock.callsTo('/returns/r1/approve')[0]?.body).toEqual({ fingerprint: PRINT }));
  });

  it('(GST-UX-16) a return is not sent while something must be fixed, and things to check need a reason', async () => {
    const user = userEvent.setup();
    renderGst(at('GSTR3B', 'approve'), one('GSTR3B', { problems: [fix('B-1', { level: 'MUST_FIX' })] }));
    const blocked = await screen.findByRole('region', { name: 'Send for approval' });
    expect(blocked).toHaveTextContent('Fix 1 thing first');
    expect(within(blocked).queryByRole('button', { name: 'Send For Approval' })).toBeNull();
    await user.click(within(blocked).getByRole('button', { name: 'See What To Fix' }));
    expect(await screen.findByRole('region', { name: 'Fix problems' })).toHaveTextContent('Amounts differ: B-1');
    cleanup();

    const mock = renderGst(at('GSTR3B', 'approve'), { ...one('GSTR3B', { problems: [fix('B-1')], waitsFor: 'GSTR-1 for November 2026 has to be approved first.' }), [`POST ${G}/returns/prepare`]: { data: ret('GSTR3B', draft) } });
    const card = await screen.findByRole('region', { name: 'Send for approval' });
    expect(card).toHaveTextContent('GSTR-1 for November 2026 has to be approved first.');
    await user.click(within(card).getByRole('button', { name: 'Send For Approval' }));
    expect(within(card).getByRole('alert')).toHaveTextContent('Still needed: Why is it fine to go on?');
    await user.type(within(card).getByLabelText(/^why is it fine/i), 'The vendor corrects it');
    await user.click(within(card).getByRole('button', { name: 'Send For Approval' }));
    await waitFor(() => expect(mock.callsTo('/returns/prepare')[0]?.body).toMatchObject({ type: 'GSTR3B', reason: 'The vendor corrects it' }));
  });

  it('(GST-UX-17) the proof needs a right ARN, a date and a file; other portal amounts need a reason', async () => {
    const user = userEvent.setup();
    expect(arnProblem('AA0312260001', GSTIN)).toContain('This one has 12');
    expect(arnProblem('AA0412260001234', GSTIN)).toBe('This number is for state 04, but the GST number is for state 03.');
    expect(arnProblem('1A031226000123A', GSTIN)).toContain('starts with 2 letters');
    expect(arnProblem(ARN, GSTIN)).toBeNull();

    const mock = renderGst(at('GSTR1'), { ...one('GSTR1', { ...downloaded, filing: { ...filing, sentBackReason: 'This is October’s.' } }), [`POST ${G}/returns/r1/filing`]: { data: ret('GSTR1', waitingProof) } });
    const card = await screen.findByRole('region', { name: 'Save proof' });
    expect(card).toHaveTextContent('This is October’s.');
    const save = within(card).getByRole('button', { name: 'Save Proof' });
    await user.click(save);
    expect(within(card).getByRole('alert')).toHaveTextContent('Still needed: Acknowledgement number, Acknowledgement file.');
    await user.type(within(card).getByLabelText(/^acknowledgement number/i), 'aa04 1226000123a');
    expect(within(card).getByText(/this number is for state 04/i)).toBeInTheDocument();
    await user.clear(within(card).getByLabelText(/^acknowledgement number/i));
    await user.type(within(card).getByLabelText(/^acknowledgement number/i), ARN);
    await user.upload(within(card).getByLabelText(/^acknowledgement file/i), new File(['%PDF'], 'ack.pdf', { type: 'application/pdf' }));
    await user.click(within(card).getByRole('checkbox', { name: /portal shows other tax amounts/i }));
    await user.click(save);
    expect(within(card).getByRole('alert')).toHaveTextContent('Still needed: Why are they different?');
    expect(mock.callsTo('/returns/r1/filing')).toHaveLength(0);
    await user.type(within(card).getByLabelText(/^why are they different/i), 'Rounding');
    await user.click(save);
    await waitFor(() => expect(mock.callsTo('/returns/r1/filing')).toHaveLength(1));
    const form = mock.callsTo('/returns/r1/filing')[0]!.body as FormData;
    expect([form.get('arn'), form.get('cgstPaise'), form.get('igstPaise'), form.get('portalReason'), form.has('filedAsApproved')]).toEqual([ARN, '18000', '0', 'Rounding', false]);
  });

  it('(GST-UX-17) the checker types the number from the proof: the recorded one is not on the screen', async () => {
    const user = userEvent.setup();
    const mock = renderGst(at('GSTR1'), { ...one('GSTR1', { ...waitingProof, you: { mayApprove: false, mayCheckProof: true } }), [`POST ${G}/returns/r1/filing/confirm`]: { status: 400, error: { code: 'VALIDATION_FAILED', message: 'Some fields need your attention.', details: { fields: { arn: 'This is not the number that was recorded.' } } } } }, APPROVER);
    const card = await screen.findByRole('region', { name: 'Check the proof' });
    expect(document.body.textContent).not.toContain(ARN);
    await user.type(within(card).getByLabelText(/^number on the proof/i), 'AA031226000999Z');
    await user.click(within(card).getByRole('button', { name: 'Confirm Filing' }));
    expect(await within(card).findByText('This is not the number that was recorded.')).toBeInTheDocument();
    expect(mock.callsTo('/filing/confirm')[0]!.body).toEqual({ arn: 'AA031226000999Z' });
  });

  it('(GST-UX-18) a nil return says so in plain words and is still sent and filed', async () => {
    const zero = { ...taxed, taxableValuePaise: 0, cgstPaise: 0, sgstPaise: 0, taxPaise: 0 };
    renderGst(at('GSTR1', 'numbers'), one('GSTR1', { nil: true, recordCount: 0, message: 'Nothing to report for November 2026: file a nil return. Prepare it first.', gstr1: gstr1({ byRate: [], taxable: zero, exemptPaise: 0, documents: [] }) }));
    expect(await screen.findByText('Nil return')).toBeInTheDocument();
    expect(screen.getByText(/a nil return still has to be filed/i)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /^Next: Approve and File/ }));
    expect(await screen.findByRole('button', { name: 'Send For Approval' })).toBeInTheDocument();
  });

  it('Check Numbers shows the change from last month, and a number opens the records behind it', async () => {
    const user = userEvent.setup();
    const mock = renderGst(at('GSTR3B', 'numbers'), {
      [`GET ${G}/returns/GSTR3B`]: ({ url }) => ({ data: url.searchParams.get('month') === '2026-10' ? ret('GSTR3B', { month: '2026-10', gstr3b: gstr3b({ toPay: { ...heads, totalPaise: 20_000 } }) }) : ret('GSTR3B') }),
      [`GET ${G}/returns/GSTR3B/lines`]: { data: { type: 'GSTR3B', month: '2026-11', versionNo: null, total: 1, page: 1, pageSize: 25, totals: { ...taxed }, items: [{ recordKey: 'credit:l-9:0', part: 'CREDIT', sourceType: 'expense', sourceId: 'x9', document: 'Purchase', number: 'INV-9', date: '2026-10-29', description: 'City Stationers', kind: 'TAXABLE', rateBps: 1800, hsnSac: null, earlier: true, ...taxed }] } },
    });
    const pay = await screen.findByRole('region', { name: 'To pay' });
    expect(await within(pay).findByText('₹40 more than October 2026')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Credit of this month: ₹120. See the records' }));
    const drawer = await screen.findByRole('dialog', { name: 'Credit of this month' });
    expect(await within(drawer).findByRole('link', { name: 'INV-9' })).toHaveAttribute('href', '/finance/gst?month=2026-10&tab=records&type=purchases&open=l-9');
    expect(drawer).toHaveTextContent('From an earlier month');
    expect(mock.callsTo('/returns/GSTR3B/lines')[0]!.path).toContain('part=CREDIT');
  });

  it('a filed return is read-only; the tax payment is filled in and only asks for the challan number', async () => {
    const user = userEvent.setup();
    const mock = renderGst(at('GSTR3B'), { ...BANK, ...one('GSTR3B', filedReturn), [`POST ${G}/returns/r1/payment`]: { data: ret('GSTR3B', { ...filedReturn, paid: true }) } });
    const filed = await screen.findByRole('region', { name: 'Filing' });
    expect(filed).toHaveTextContent(ARN);
    expect(filed).toHaveTextContent('Anita Rao');
    expect(within(filed).getByRole('button', { name: 'Download Proof Pack' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Return steps' })).toBeNull();
    const card = screen.getByRole('region', { name: 'Tax payment' });
    expect(await within(card).findByText('State Bank')).toBeInTheDocument();
    const pay = within(card).getByRole('button', { name: 'Record Payment Of ₹240' });
    await user.click(pay);
    expect(within(card).getByRole('alert')).toHaveTextContent('Still needed: Challan number.');
    await user.type(within(card).getByLabelText(/^challan number/i), 'CPIN-7');
    await user.click(pay);
    await waitFor(() => expect(mock.callsTo('/returns/r1/payment')[0]?.body).toMatchObject({ bankAccountId: 'b1', challanNumber: 'CPIN-7', interestPaise: 0, lateFeePaise: 0 }));
  });

  it('Overview goes on to the returns once nothing is left to fix, and sends an approver straight to theirs', () => {
    const link = (to: Record<string, string>) => `?${new URLSearchParams(to).toString()}`;
    const ask = (returns: GstReturnDTO[], over: Partial<Parameters<typeof nextStep>[0]> = {}) => nextStep({ month: '2026-11', today: '2026-12-16', attention: attention(), file, canUpload: true, link, returns, ...over });
    const sales = ret('GSTR1', filedReturn);
    expect(ask([ret('GSTR1'), ret('GSTR3B')])).toMatchObject({ title: 'Prepare GSTR-1 for November 2026', action: { to: '?tab=returns&return=GSTR1&step=records' } });
    expect(ask([ret('GSTR1'), ret('GSTR3B')], { today: '2026-12-05', file: null }).title).toBe('Prepare GSTR-1 for November 2026'); // it doesn't need the file
    expect(ask([sales, ret('GSTR3B')], { today: '2026-12-12', file: null }).title).toBe('Wait for the November 2026 government file');
    expect(ask([ret('GSTR1', draft), ret('GSTR3B', { waitsFor: 'GSTR-1 for November 2026 has to be approved first.' })])).toMatchObject({ tone: 'wait', title: 'GSTR-1 for November 2026 is not filed yet' });
    const forApprover = { ...draft, you: { mayApprove: true, mayCheckProof: false } };
    expect(ask([ret('GSTR1', forApprover), ret('GSTR3B')], { canUpload: false, attention: attention([fix('B-1')]) }).title).toBe('Approve GSTR-1 for November 2026');
    expect(ask([sales, ret('GSTR3B', filedReturn)])).toMatchObject({ title: 'Record the tax payment of GSTR-3B for November 2026' });
    expect(ask([sales, ret('GSTR3B', { ...filedReturn, paid: true })], { file: null })).toMatchObject({ tone: 'clean', title: 'November 2026 is done' });
    // things accepted with a reason stay in the list, but the month is done; something that must be fixed still comes first
    const finished = [sales, ret('GSTR3B', { ...filedReturn, paid: true })];
    expect(ask(finished, { attention: attention([fix('B-1')]) })).toMatchObject({ tone: 'clean', title: 'November 2026 is done', text: expect.stringContaining('A change goes into the next return.') as string });
    expect(ask(finished, { attention: attention([fix('B-1', { level: 'MUST_FIX' })]) }).title).toBe('Fix 1 thing for November 2026');
  });

  it('a month without returns says why, and a school that starts mid-year is told how to leave out earlier months', async () => {
    const user = userEvent.setup();
    const late = brief({ timing: 'LATE' });
    const mock = renderGst('/finance/gst?tab=returns&month=2026-03', { [`GET ${G}/returns`]: { data: history([monthRow('2026-05', { gstr1: late }), monthRow('2026-04', { gstr1: late })]) }, [`PATCH ${G}/registrations/reg1`]: { data: number() } });
    expect(await screen.findByRole('region', { name: 'No returns' })).toHaveTextContent('Returns are made here from April 2026.');
    await user.click(screen.getByRole('link', { name: 'Go To GST Settings' }));
    await user.click(await screen.findByRole('button', { name: `Edit ${GSTIN}` }));
    await pickOption(user, screen.getByLabelText(/^first month of returns here/i), 'April 2026');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mock.callsTo('/registrations/reg1')[0]?.body).toMatchObject({ returnsFrom: '2026-04' }));
  });
});

describe('older GST addresses (GST-UX-06)', () => {
  it.each(['/finance/tax', '/finance/accounting?tab=gst&month=2026-10', '/finance/accounting?tab=tax', '/finance/gst?tab=gst'])('(GST-UX-06) %s opens GST Records', async (route) => {
    renderGst(route);
    expect(await screen.findByRole('heading', { name: 'GST', level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: 'Records' })).toHaveAttribute('aria-selected', 'true');
    if (route.includes('month=')) expect(screen.getByRole('combobox', { name: 'GST month' })).toHaveTextContent('October 2026');
  });
});
