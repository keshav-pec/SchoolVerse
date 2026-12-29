import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Navigate, Route, Routes } from 'react-router';
import { bundlePermissions, type BillPaperDTO, type FeeDocumentDTO, type FeeHeadDTO, type FinanceBundle, type GstProfileDTO, type GstRegistrationDTO, type TaxCodeDTO, type TaxLineDTO } from '@shared';
import { academicSession, classOffering, masterLocation, SESSION_ID, sessionFor } from '@/test/fixtures';
import { API, Ready, mockApi, pickOption, renderWithApp, type Handlers } from '@/test/utils';
import { AccountingPage } from '../../finance/accounting/accounting-page';
import { BillDrawer } from '../../finance/bill-drawer';
import { FinanceLayout } from '../../finance/context';
import { ExpensesPage } from '../../finance/expenses/expenses-page';
import { GstPage } from '../gst-page';
import { gstinProblem } from '../gst-numbers';
import { WhyGst, WhyPurchase } from '../why-gst';

const F = `${API}/finance`;
const G = `${F}/gst`;
const GSTIN = '03AAAAA0000A1ZC';
const CAMPUS_2 = 'e2e2e2e2-0000-4000-8000-000000000002';

const number = (over: Partial<GstRegistrationDTO> = {}): GstRegistrationDTO => ({ registrationId: 'reg1', gstin: GSTIN, stateCode: '03', stateName: 'Punjab', startDate: '2026-04-01', endDate: null, locationIds: [], filing: 'MONTHLY', filingNote: null, inUse: true, active: true, ...over });
const profile = (over: Partial<GstProfileDTO> = {}): GstProfileDTO => ({ registered: 'YES', sells: 'ALSO_TAXABLE', recognised: 'YES', note: null, reviewedOn: '2026-12-01', result: 'ACTIVE', headline: 'GST is set up.', missing: [], notes: [], returnsOn: true, registrations: [number()], ...over });
const notNeeded = profile({ registered: 'NO', sells: 'EXEMPT_ONLY', result: 'NOT_NEEDED', returnsOn: false, registrations: [] });
const fresh = profile({ registered: null, sells: null, recognised: null, reviewedOn: null, result: 'NEEDS_REVIEW', returnsOn: false, registrations: [], missing: [{ key: 'registered', message: 'Say whether the school is registered for GST.' }] });

const code = (over: Partial<TaxCodeDTO> = {}): TaxCodeDTO => ({ taxCodeId: 'edu', code: 'EXEMPT_EDU', name: 'Exempt education', category: 'EXEMPT', rateBps: 0, rates: [{ rateBps: 0, effectiveFrom: null }], hsnSac: '9992', unit: null, reason: 'Notification 12/2017, entry 66', educationExemption: true, note: '', status: 'ACTIVE', inUse: true, ...over });
const gst5 = code({ taxCodeId: 'g5', code: 'GST_5', name: 'GST 5%', category: 'TAXABLE', rateBps: 500, rates: [{ rateBps: 1200, effectiveFrom: null }, { rateBps: 500, effectiveFrom: '2026-07-01' }], hsnSac: '6203', unit: 'Pieces', reason: 'Schedule I', educationExemption: false });
const head = (id: string, name: string, over: Partial<FeeHeadDTO> = {}): FeeHeadDTO => ({ feeHeadId: id, code: id.toUpperCase(), name, category: 'TUITION', incomeAccountId: 'a1', incomeAccountName: 'Fees', taxCodeId: 'edu', taxCodeName: 'Exempt education', priceMode: 'EXCLUSIVE', isRecurring: true, isOptional: false, isRefundableDeposit: false, status: 'ACTIVE', inUse: true, ...over });
const noCode = { taxCodeId: null, taxCodeName: null };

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
    [`GET ${F}/tax/review-queue`]: { data: { groups: [] } },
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

  it('(GST-UX-01) a school with GST set up sees its number and three tabs, and a school with gaps sees what is left with a button for each', async () => {
    renderGst('/finance/gst');
    expect(await screen.findByTestId('gst-headline')).toHaveTextContent('GST is set up');
    expect(screen.getByRole('region', { name: 'GST status' })).toHaveTextContent(GSTIN);
    expect(tabNames()).toEqual(['Overview', 'Records', 'Settings']);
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
  const line = (over: object) => ({ lineId: 'l1', feeHeadId: 'h1', taxCodeId: 'edu', description: 'Tuition Fee', basePaise: 400_000, discountPaise: 0, taxableValuePaise: 400_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, taxPaise: 0, totalPaise: 400_000, explanation: '', gst: { kind: 'EXEMPT', rateBps: 0, hsnSac: '9992', unit: null, gstin: GSTIN, reason: 'Notification 12/2017, entry 66' }, ...over });
  const uniform = line({ lineId: 'l2', feeHeadId: 'h3', taxCodeId: 'g5', description: 'Uniform', basePaise: 100_000, taxableValuePaise: 100_000, cgstPaise: 2_500, sgstPaise: 2_500, taxPaise: 5_000, totalPaise: 105_000, gst: { kind: 'TAXABLE', rateBps: 500, hsnSac: '6203', unit: 'Pieces', gstin: GSTIN, reason: 'Schedule I' } });
  const bill = { documentId: 'd1', number: 'BILL/2026-27/000009', kind: 'BILL', studentId: 's1', studentName: 'Riya Sharma', periodKey: '2026-11', issueDate: '2026-11-05', dueDate: '2026-11-10', status: 'ISSUED', totalPaise: 505_000, paidPaise: 0, creditedPaise: 0, balancePaise: 505_000, overdue: false, parentDocumentId: null, journalId: null, isTaxInvoice: true, heading: 'INVOICE_CUM_BILL_OF_SUPPLY', gstin: GSTIN, lines: [line({}), uniform], history: [] } as unknown as FeeDocumentDTO;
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

describe('older GST addresses (GST-UX-06)', () => {
  it.each(['/finance/tax', '/finance/accounting?tab=gst&month=2026-10', '/finance/accounting?tab=tax', '/finance/gst?tab=gst'])('(GST-UX-06) %s opens GST Records', async (route) => {
    renderGst(route);
    expect(await screen.findByRole('heading', { name: 'GST', level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole('tab', { name: 'Records' })).toHaveAttribute('aria-selected', 'true');
    if (route.includes('month=')) expect(screen.getByRole('combobox', { name: 'GST month' })).toHaveTextContent('October 2026');
  });
});
