import { describe, expect, it } from 'vitest';
import {
  FINANCE_BUNDLE_PERMISSIONS, GST_DATA_CLASSIFICATION, gstinCheckOk, type AddGstRateDTO, type AdjustmentResultDTO, type BillPaperDTO, type BillingRunDTO, type BillingValidationDTO, type ExpenseDTO, type FeeDocumentDTO, type FeeHeadDTO, type FeePlanDTO,
  type GstDeterminationDTO, type GstProfileDTO, type GstRegistrationDTO, type ParentStudentFeesDTO, type ReportDTO, type TaxCodeDTO, type VendorBillDTO,
} from '@shared';
import { TaxLine } from '../src/modules/finance/accounting/models';
import { FinanceAudit, JournalLine } from '../src/modules/finance/core/models';
import { headingOf } from '../src/modules/finance/fees/documents';
import { FeeDocument, FeeDocumentLine } from '../src/modules/finance/fees/models';
import { GstProfile, GstRateVersion, GstRegistration } from '../src/modules/gst/models';
import {
  activatedParent, API, billOf, collect, created, DEMO_GSTIN, enrolled, expectClassified, expectError, finalise, getOk, gstAnswers, gstSchool, issueMonth, key, money, newRun, nextPhone, ok, openShift, patch, payrollSchool, post, seededSchool, staffWith, today, trial, useTestDatabase, withKey, worker,
  type GstSchool,
} from './helpers';

useTestDatabase();

const CHD_GSTIN = '04AAAAA0000A1ZA';
const APRIL = '2026-04';

/** What GST a sale or a purchase would have. */
const ask = async (t: GstSchool, body: Record<string, unknown>) => ok<GstDeterminationDTO>(await post(t, '/gst/preview', { date: '2026-11-05', locationId: t.moh.locationId, amountPaise: money(1000), ...body }));
const profile = (t: { agent: GstSchool['agent'] }) => getOk<GstProfileDTO>(t, '/gst/profile');
const document = (t: GstSchool, id: string) => getOk<FeeDocumentDTO>(t, `/fee-documents/${id}`);
const setRate = (t: GstSchool, body: Record<string, unknown>) => post(t, `/gst/tax-codes/${t.taxCodes.GST_5!.taxCodeId}/rates`, body);

/** A student whose own plan is ₹5,000 exempt tuition a month and a ₹1,000 uniform in April. */
async function mixedStudent(t: GstSchool, over: Record<string, unknown> = {}) {
  const kid = await enrolled(t, '2026-04-01', over);
  const line = (feeHeadId: string, rupees: number, frequency: string) => ({ feeHeadId, amountPaise: money(rupees), frequency, dueDay: 10 });
  const plan = await created<FeePlanDTO>(await post(t, '/fee-plans', { name: 'Tuition and uniform', sessionId: t.sessionId, appliesTo: { locationIds: [t.moh.locationId], classIds: [], studentType: 'ALL', studentId: kid.studentId }, autoAssign: false, items: [line(t.heads.tuition.feeHeadId, 5000, 'MONTHLY'), line(t.heads.uniform.feeHeadId, 1000, 'ONE_TIME')] }));
  await post(t, `/fee-plan-versions/${plan.latestVersion!.versionId}/publish`).expect(200);
  await patch(t, `/students/${kid.studentId}/assignment`, { planVersionId: plan.latestVersion!.versionId, reason: 'Buys the uniform here' }).expect(200);
  return kid;
}
async function mixedBill(t: GstSchool, over: Record<string, unknown> = {}) {
  const kid = await mixedStudent(t, over);
  await issueMonth(t, APRIL, '2026-04-05');
  return { kid, bill: await document(t, (await billOf(t, kid.studentId, APRIL)).documentId) };
}
const debit = (t: GstSchool, documentId: string, rupees = 1000) => post(t, `/fee-documents/${documentId}/adjustments`, { type: 'DEBIT_NOTE', reason: 'Another uniform', lines: [{ feeHeadId: t.heads.uniform.feeHeadId, description: 'Uniform', amountPaise: money(rupees) }] });

describe('GST Setup: the answers and what they lead to', () => {
  it('(GST-SET-01) a school that is not registered and sells only exempt education needs no returns, and its bills are plain fee bills', async () => {
    const t = await gstSchool({ gst: false });
    await patch(t, `/fee-heads/${t.heads.uniform.feeHeadId}`, { status: 'INACTIVE' }).expect(200);
    const saved = ok<GstProfileDTO>(await gstAnswers(t, { registered: 'NO', sells: 'EXEMPT_ONLY', reviewedOn: '2026-06-01' }));
    expect(saved).toMatchObject({ result: 'NOT_NEEDED', returnsOn: false, missing: [], notes: [], registrations: [], reviewedOn: '2026-06-01' });
    const kid = await enrolled(t);
    await issueMonth(t);
    expect(await billOf(t, kid.studentId)).toMatchObject({ heading: 'FEE_BILL', gstin: null, number: 'BL/26-27/000001' });
    const ready = await getOk<{ items: { key: string; status: string }[] }>(t, '/readiness');
    expect(ready.items.find((i) => i.key === 'tax_profile')!.status).toBe('NOT_NEEDED');
    expect(await FinanceAudit.countDocuments({ tenantId: t.tenantId, action: 'gst_profile.changed' })).toBe(1);
  });

  it('(GST-SET-02) "Not sure" and an empty answer are never shown as fine, and never stop exempt bills', async () => {
    const t = await gstSchool({ gst: false });
    expect(await profile(t)).toMatchObject({ result: 'NEEDS_REVIEW', headline: 'GST setup is not done yet.', registered: null, returnsOn: false });
    for (const over of [{ registered: 'NOT_SURE' }, { registered: 'NO', sells: 'NOT_SURE' }, { registered: 'NO', sells: 'EXEMPT_ONLY', recognised: 'NOT_SURE' }]) {
      const saved = ok<GstProfileDTO>(await gstAnswers(t, over));
      expect(saved.result, JSON.stringify(over)).toBe('NEEDS_REVIEW');
      expect(saved.missing.length).toBeGreaterThan(0);
    }
    // registered but no number; or taxable things with no registration: also not fine
    expect(ok<GstProfileDTO>(await gstAnswers(t)).missing.map((m) => m.key)).toEqual(['gst_number']);
    expect(ok<GstProfileDTO>(await gstAnswers(t, { registered: 'NO' })).missing.map((m) => m.key)).toEqual(['taxable_unregistered']);
    // the uniform has GST, so "only exempt education" does not add up
    expect(ok<GstProfileDTO>(await gstAnswers(t, { registered: 'NO', sells: 'EXEMPT_ONLY' })).missing).toEqual([{ key: 'taxable_fees', message: expect.stringContaining('Uniform') }]);
    await gstAnswers(t, { recognised: 'NOT_SURE' }).expect(200);
    const exempt = await ask(t, { taxCodeId: t.taxCodes.EXEMPT_EDU!.taxCodeId });
    expect(exempt).toMatchObject({ status: 'NEEDS_REVIEW', issue: 'SCHOOL_NOT_CONFIRMED', kind: 'EXEMPT', amounts: { taxPaise: 0, totalPaise: money(1000) } });
    const kid = await enrolled(t);
    await issueMonth(t);
    expect((await billOf(t, kid.studentId)).totalPaise).toBe(money(4000));
    expectError(await gstAnswers(t, { registered: undefined }), 400, 'VALIDATION_FAILED');
  });

  it('(GST-SET-02) a thing with no tax code is not known, never 0%', async () => {
    const t = await gstSchool();
    expect(await ask(t, { taxCodeId: null })).toMatchObject({ status: 'NEEDS_REVIEW', issue: 'TAX_CODE_MISSING', amounts: null, rateBps: null });
  });

  it('(GST-SET-03) a wrong state, a bad last character and two numbers on one campus are refused', async () => {
    const t = await gstSchool({ gst: false });
    const add = (body: Record<string, unknown>) => post(t, '/gst/registrations', { startDate: '2026-04-01', ...body });
    expect(gstinCheckOk('27AAPFU0939F1ZV')).toBe(true);
    expect(expectError(await add({ gstin: '03AAAAA0000A1Z5' }), 400, 'VALIDATION_FAILED').details.fields.gstin).toMatch(/typing mistake/);
    expectError(await add({ gstin: '03AAAAA0000' }), 400, 'VALIDATION_FAILED');
    expect(expectError(await add({ gstin: '06AAAAA0000A1Z6' }), 400, 'VALIDATION_FAILED').details.fields.gstin).toMatch(/06 \(Haryana\).*Punjab/);
    expect(expectError(await add({ gstin: DEMO_GSTIN, stateCode: '04' }), 400, 'VALIDATION_FAILED').details.fields.gstin).toMatch(/03 \(Punjab\).*Chandigarh/);
    expect(expectError(await add({ gstin: DEMO_GSTIN, locationIds: [t.chd.locationId] }), 400, 'VALIDATION_FAILED').details.fields.locationIds).toMatch(/Chandigarh/);

    const first = await created<GstRegistrationDTO>(await add({ gstin: DEMO_GSTIN }));
    expect(first).toMatchObject({ stateName: 'Punjab', locationIds: [], active: true, inUse: false, filing: 'MONTHLY', filingNote: null });
    expect((await profile(t)).registered).toBe('YES'); // adding a number answers the first question
    expectError(await add({ gstin: '03CCCCC0000C1ZU' }), 409, 'GST_NUMBER_OVERLAP'); // it would also cover every campus
    const own = await created<GstRegistrationDTO>(await add({ gstin: '03CCCCC0000C1ZU', locationIds: [t.moh.locationId] }));
    expectError(await add({ gstin: '03BBBBB0000B1Z3', locationIds: [t.moh.locationId] }), 409, 'GST_NUMBER_OVERLAP');
    expect(await ask(t, { taxCodeId: t.taxCodes.GST_5!.taxCodeId })).toMatchObject({ gstin: '03CCCCC0000C1ZU' }); // its own number wins over the one for every campus
    // after the first number ends, the campus can have another
    await post(t, `/gst/registrations/${own.registrationId}/end`, { endDate: '2026-09-30' }).expect(200);
    await add({ gstin: '03BBBBB0000B1Z3', startDate: '2026-10-01', locationIds: [t.moh.locationId] }).expect(201);
    const q = await created<GstRegistrationDTO>(await add({ gstin: CHD_GSTIN, locationIds: [t.chd.locationId], filing: 'QUARTERLY' }));
    expect(q.filingNote).toMatch(/not supported yet/);
  });

  it('(GST-SET-04) a fee with GST and no GST number is stopped, with a way to fix it; a school that is not recognised can\'t use the education exemption', async () => {
    const t = await gstSchool({ gst: false });
    const kid = await mixedStudent(t);
    const run = await created<BillingRunDTO>(await post(t, '/billing-runs', { sessionId: t.sessionId, locationId: t.moh.locationId, periodKey: APRIL, issueDate: '2026-04-05' }));
    const check = async () => ok<BillingValidationDTO>(await post(t, `/billing-runs/${run.runId}/validate`));
    expect((await check()).byReason).toEqual([{ reasonCode: 'GST_NUMBER_MISSING', count: 1 }]);
    const rows = await getOk<{ items: { fixHint: string; reasonText: string }[] }>(t, `/billing-runs/${run.runId}/rows`);
    expect(rows.items[0]).toMatchObject({ fixHint: 'Add GST Number', reasonText: expect.stringContaining('Add the GST number, or change the tax code.') });
    await issueMonth(t, '2026-05', '2026-05-05'); // May has only exempt tuition, so it bills
    const may = await billOf(t, kid.studentId, '2026-05');
    expectError(await debit(t, may.documentId), 409, 'GST_NUMBER_MISSING');
    await post(t, '/gst/registrations', { gstin: DEMO_GSTIN, startDate: '2026-04-01' }).expect(201);
    expect((await check()).run.counts).toMatchObject({ ready: 1, needsAttention: 0 });
    await gstAnswers(t, { recognised: 'NO' }).expect(200);
    expect((await check()).byReason).toEqual([{ reasonCode: 'GST_EXEMPTION_NOT_ALLOWED', count: 1 }]);
    // another kind of exemption is not the education one
    const other = await created<TaxCodeDTO>(await post(t, '/tax-codes', { code: 'EXEMPT_OTHER', name: 'Exempt – other', category: 'EXEMPT', educationExemption: false }));
    expect((await ask(t, { taxCodeId: other.taxCodeId })).status).toBe('READY');
  });

  it('(GST-SET-05) a campus in another state uses its own GST number, its own tax name and its own bill numbers', async () => {
    const t = await gstSchool();
    expect((await profile(t)).notes.join(' ')).toContain('Chandigarh'); // one number for two states is worth asking about
    await post(t, '/gst/registrations', { gstin: CHD_GSTIN, startDate: '2026-04-01', locationIds: [t.chd.locationId] }).expect(201);
    expect((await profile(t)).notes).toEqual([]);
    expect(await ask(t, { taxCodeId: t.taxCodes.GST_5!.taxCodeId, locationId: t.chd.locationId })).toMatchObject({ gstin: CHD_GSTIN, stateCode: '04', reason: expect.stringContaining('UTGST'), amounts: { cgstPaise: money(25), sgstPaise: money(25), igstPaise: 0 } });
    expect(await ask(t, { taxCodeId: t.taxCodes.GST_5!.taxCodeId })).toMatchObject({ gstin: DEMO_GSTIN, reason: expect.stringContaining('SGST') });
    const kid = await enrolled(t);
    await issueMonth(t);
    const bill = await billOf(t, kid.studentId);
    const first = await created<AdjustmentResultDTO>(await debit(t, bill.documentId));
    await FeeDocument.collection.updateOne({ _id: bill.documentId as never }, { $set: { locationId: t.chd.locationId } }); // the same bill, as if made at Chandigarh
    const second = await created<AdjustmentResultDTO>(await debit(t, bill.documentId));
    expect([first.newDocumentNumber, second.newDocumentNumber]).toEqual([expect.stringMatching(/^DN\/\d\d-\d\d\/000001$/), expect.stringMatching(/^DN2\/\d\d-\d\d\/000001$/)]);
    expect(second.newDocumentNumber.length).toBeLessThanOrEqual(16);
    expect((await document(t, second.newDocumentId)).gstin).toBe(CHD_GSTIN);
  });

  it('a GST number on a bill can\'t be changed or ended before that bill, and the older tax screen writes the same number', async () => {
    const t = await gstSchool({ gst: false });
    await patch(t, '/tax-profile', { gstRegistered: true, gstin: DEMO_GSTIN }).expect(200);
    const [number] = await getOk<GstRegistrationDTO[]>(t, '/gst/registrations');
    expect(number).toMatchObject({ gstin: DEMO_GSTIN, startDate: '2026-04-01' });
    const kid = await enrolled(t);
    await issueMonth(t);
    expect(await billOf(t, kid.studentId)).toMatchObject({ gstin: DEMO_GSTIN, heading: 'BILL_OF_SUPPLY' });
    expectError(await patch(t, `/gst/registrations/${number!.registrationId}`, { gstin: '03CCCCC0000C1ZU' }), 409, 'FINANCE_RECORD_LOCKED');
    expectError(await patch(t, `/gst/registrations/${number!.registrationId}`, { startDate: '2026-12-01' }), 400, 'VALIDATION_FAILED');
    expectError(await post(t, `/gst/registrations/${number!.registrationId}/end`, { endDate: '2026-10-31' }), 400, 'VALIDATION_FAILED');
    expect(expectError(await gstAnswers(t, { registered: 'NO' }), 400, 'VALIDATION_FAILED').details.fields.registered).toMatch(/End that number first/);
    expect((await patch(t, '/tax-profile', { gstRegistered: false, gstin: null }).expect(200)).body.data).toMatchObject({ gstRegistered: false, gstin: null });
    expect((await profile(t)).registered).toBe('NO');
  });
});

describe('the sums', () => {
  it('(GST-CALC-01) a bill of ₹5,000 exempt tuition and a ₹1,000 uniform at 5% has ₹25 + ₹25 of GST, and keeps the exempt ₹5,000', async () => {
    const t = await gstSchool();
    const { bill } = await mixedBill(t);
    expect(bill).toMatchObject({ totalPaise: money(6050), heading: 'INVOICE_CUM_BILL_OF_SUPPLY', gstin: DEMO_GSTIN });
    const [tuition, uniform] = ['Tuition Fee', 'Uniform'].map((name) => bill.lines.find((l) => l.description.startsWith(name))!);
    expect(tuition).toMatchObject({ taxPaise: 0, taxableValuePaise: money(5000), gst: { kind: 'EXEMPT', hsnSac: '9992', gstin: DEMO_GSTIN, reason: expect.stringContaining('recognised school') } });
    expect(uniform).toMatchObject({ cgstPaise: money(25), sgstPaise: money(25), igstPaise: 0, totalPaise: money(1050), gst: { kind: 'TAXABLE', rateBps: 500, hsnSac: '6203', unit: 'Sets' } });
    const exempt = await getOk<ReportDTO>(t, `/tax/reports/exempt-and-nil-summary?month=${APRIL}`);
    expect(exempt.totals!.taxablePaise).toBe(money(5000));
    const pdf = await t.agent.get(`${API}/finance/fee-documents/${bill.documentId}/pdf`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    const text = (pdf.body as Buffer).toString('latin1');
    for (const part of ['INVOICE-CUM-BILL OF SUPPLY', DEMO_GSTIN, 'HSN/SAC 6203', 'Total:']) expect(text).toContain(part);
  });

  it('(GST-CALC-02) a price with tax inside, a discount taken off first, and an odd paisa all add up', async () => {
    const t = await gstSchool();
    const taxCodeId = t.taxCodes.GST_5!.taxCodeId;
    expect((await ask(t, { taxCodeId, amountPaise: money(1050), priceMode: 'INCLUSIVE' })).amounts).toMatchObject({ taxableValuePaise: money(1000), taxPaise: money(50), totalPaise: money(1050) });
    // ₹10.10 at 5% is 50.5 paise of GST, rounded to 51: the odd paisa goes to CGST
    expect((await ask(t, { taxCodeId, amountPaise: 1010 })).amounts).toMatchObject({ taxPaise: 51, cgstPaise: 26, sgstPaise: 25, totalPaise: 1061 });
    // Finance hands over the price after the discount, so GST is on ₹900
    await post(t, '/concession-policies', { name: 'Uniform help', type: 'MERIT', valueType: 'PERCENT', value: 1000, feeHeadIds: [t.heads.uniform.feeHeadId], stackMode: 'HIGHEST_WINS', needsApproval: false }).expect(201);
    const kid = await mixedStudent(t);
    const policy = (await getOk<{ policyId: string }[]>(t, '/concession-policies'))[0]!;
    await post(t, '/concessions/award', { studentId: kid.studentId, policyId: policy.policyId, reason: 'Help with the uniform' }).expect(201);
    await issueMonth(t, APRIL, '2026-04-05');
    const uniform = (await document(t, (await billOf(t, kid.studentId, APRIL)).documentId)).lines.find((l) => l.description === 'Uniform')!;
    expect(uniform).toMatchObject({ basePaise: money(1000), discountPaise: money(100), taxableValuePaise: money(900), taxPaise: money(45), totalPaise: money(945) });
  });

  it('(GST-CALC-03) paying part of a bill adds no GST record', async () => {
    const t = await gstSchool();
    const { kid, bill } = await mixedBill(t);
    const month = `/tax/reports/outward-summary?month=${APRIL}`;
    const before = { lines: await FeeDocumentLine.countDocuments({ tenantId: t.tenantId }), totals: (await getOk<ReportDTO>(t, month)).totals };
    await openShift(t.cashier);
    await collect(t, { method: 'CASH', amountPaise: money(2000), allocations: [{ studentId: kid.studentId, documentId: bill.documentId, amountPaise: money(2000) }] });
    expect({ lines: await FeeDocumentLine.countDocuments({ tenantId: t.tenantId }), totals: (await getOk<ReportDTO>(t, month)).totals }).toEqual(before);
    expect(await TaxLine.countDocuments({ tenantId: t.tenantId })).toBe(0);
  });

  it('(GST-PAY-01) finalising payroll adds no GST record', async () => {
    const t = await payrollSchool();
    const a = await worker(t, 30000, { days: { lop: 0 } });
    const run = await newRun(t, [a.employeeId]);
    expect((await finalise(t, run.runId)).state).toBe('FINALIZED');
    expect(await TaxLine.countDocuments({ tenantId: t.tenantId })).toBe(0);
    expect(await FeeDocumentLine.countDocuments({ tenantId: t.tenantId })).toBe(0);
    const gst = Object.values(t.accounts).filter((acc) => /CGST|SGST|IGST/.test(acc.name)).map((acc) => acc.accountId);
    expect(gst.length).toBeGreaterThanOrEqual(6);
    expect(await JournalLine.countDocuments({ tenantId: t.tenantId, accountId: { $in: gst } })).toBe(0);
  });

  it('the paper is named by what is on it, and a deposit never changes the name', () => {
    const line = (gstKind: 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'OUT_OF_SCOPE' | null, over = {}) => ({ gstKind, gstin: DEMO_GSTIN, isDeposit: false, ...over });
    expect(headingOf('BILL', [line('TAXABLE')])).toBe('TAX_INVOICE');
    expect(headingOf('BILL', [line('EXEMPT'), line('OUT_OF_SCOPE', { isDeposit: true })])).toBe('BILL_OF_SUPPLY');
    expect(headingOf('LATE_FEE', [line('NIL_RATED'), line('TAXABLE')])).toBe('INVOICE_CUM_BILL_OF_SUPPLY');
    expect(headingOf('BILL', [line('OUT_OF_SCOPE', { isDeposit: true })])).toBe('FEE_BILL');
    expect(headingOf('BILL', [line('EXEMPT', { gstin: null })])).toBe('FEE_BILL');
    expect(headingOf('DEBIT_NOTE', [line('TAXABLE')])).toBe('DEBIT_NOTE');
  });
});

describe('the paper and the fee types (Part 2)', () => {
  it('(GST-UX-04) one save sets a tax code on several fee types: all of them or none, never on a deposit, and only by someone who manages tax', async () => {
    const t = await gstSchool();
    const { tuition, annual, deposit } = t.heads;
    const exempt = t.taxCodes.EXEMPT_EDU!.taxCodeId;
    const five = t.taxCodes.GST_5!.taxCodeId;
    const set = (feeHeadIds: string[], taxCodeId: string, who: { agent: GstSchool['agent'] } = t) => post(who, '/fee-heads/tax-code', { feeHeadIds, taxCodeId });
    const codeOf = async () => Object.fromEntries((await getOk<FeeHeadDTO[]>(t, '/fee-heads')).map((h) => [h.feeHeadId, h.taxCodeId]));
    expectError(await set([tuition.feeHeadId, deposit.feeHeadId], five), 400, 'VALIDATION_FAILED');
    expectError(await set([tuition.feeHeadId, '00000000-0000-4000-8000-000000000000'], five), 404, 'NOT_FOUND');
    expect((await codeOf())[tuition.feeHeadId]).toBe(exempt); // nothing was half saved
    expect(ok(await set([tuition.feeHeadId, annual.feeHeadId], five, t.accountant))).toEqual({ updated: 2 });
    expect(await codeOf()).toMatchObject({ [tuition.feeHeadId]: five, [annual.feeHeadId]: five });
    expect(await FinanceAudit.countDocuments({ tenantId: t.tenantId, action: 'fee_head.updated', entityId: { $in: [tuition.feeHeadId, annual.feeHeadId] } })).toBe(2);
    expect(ok(await set([tuition.feeHeadId], five))).toEqual({ updated: 0 });
    expectError(await set([tuition.feeHeadId], exempt, t.cashier), 403, 'FORBIDDEN');
    const other = await seededSchool('other-school');
    expectError(await set([tuition.feeHeadId], exempt, other), 404, 'NOT_FOUND');
  });

  it('(GST-UX-05) the office and the parent get the same bill to print, with the GST in plain words; another family gets 404', async () => {
    const t = await gstSchool();
    const guardian = (email: string) => ({ guardian: { legalFirstName: 'Priya', legalLastName: 'Sharma', phone: nextPhone(), email, relationshipType: 'Mother' } });
    const { kid, bill } = await mixedBill(t, guardian('mixed.parent@example.com'));
    const paper = await getOk<BillPaperDTO>(t.cashier, `/fee-documents/${bill.documentId}/paper`);
    expect(paper).toMatchObject({ heading: 'INVOICE_CUM_BILL_OF_SUPPLY', gstin: DEMO_GSTIN, number: bill.number, stateTax: 'SGST', against: null, totals: { taxableValuePaise: money(6000), cgstPaise: money(25), sgstPaise: money(25), igstPaise: 0, totalPaise: money(6050) } });
    expect(paper.lines.map((l) => [l.hsnSac, l.gst])).toEqual([['9992', 'not charged (education)'], ['6203', '5%']]);
    const note = await created<AdjustmentResultDTO>(await debit(t, bill.documentId));
    expect(await getOk<BillPaperDTO>(t, `/fee-documents/${note.newDocumentId}/paper`)).toMatchObject({ heading: 'DEBIT_NOTE', against: { number: bill.number, date: bill.issueDate } });

    const parent = await activatedParent(t, kid.studentId, 'mixed.parent@example.com');
    const url = (id: string) => `${API}/parent/fees/bills/${id}/paper`;
    expect(ok(await parent.agent.get(url(bill.documentId)))).toEqual(paper);
    const fees = ok<ParentStudentFeesDTO>(await parent.agent.get(`${API}/parent/fees/students/${kid.studentId}`));
    expect(fees.bills.find((b) => b.documentId === bill.documentId)).toMatchObject({ heading: 'INVOICE_CUM_BILL_OF_SUPPLY', gstin: DEMO_GSTIN, lines: [{ gst: 'not charged (education)' }, { gst: '5%' }] });

    const stranger = await enrolled(t, '2026-04-01', guardian('other.parent@example.com'));
    const theirs = await activatedParent(t, stranger.studentId, 'other.parent@example.com');
    expectError(await theirs.agent.get(url(bill.documentId)), 404, 'NOT_FOUND');
    expect((await t.agent.get(url(bill.documentId))).status).toBe(403); // the parent route is for parents only
  });
});

describe('rates and codes that change', () => {
  it('(GST-RATE-01) a new rate from a date: the old bill keeps its rate, a new paper uses the new one, and a checked run must be checked again', async () => {
    const t = await gstSchool();
    const { bill } = await mixedBill(t);
    const looked = ok<AddGstRateDTO>(await setRate(t, { rateBps: 1800, effectiveFrom: '2026-06-01', preview: true }));
    expect(looked).toMatchObject({ affected: [{ label: 'Uniform' }], rates: [{ rateBps: 500, effectiveFrom: null }, { rateBps: 1800, effectiveFrom: '2026-06-01' }] });
    expect(await GstRateVersion.countDocuments({ tenantId: t.tenantId })).toBe(0); // a look changes nothing
    ok(await setRate(t, { rateBps: 1800, effectiveFrom: '2026-06-01' }));
    expectError(await setRate(t, { rateBps: 1200, effectiveFrom: '2026-06-01' }), 409, 'CONFLICT');
    expectError(await setRate(t, { rateBps: 1800, effectiveFrom: '2026-07-01' }), 400, 'VALIDATION_FAILED'); // no change on that day
    expectError(await post(t, `/gst/tax-codes/${t.taxCodes.EXEMPT_EDU!.taxCodeId}/rates`, { rateBps: 500, effectiveFrom: '2026-06-01' }), 400, 'VALIDATION_FAILED');

    const taxCodeId = t.taxCodes.GST_5!.taxCodeId;
    expect((await ask(t, { taxCodeId, date: '2026-05-31' })).rateBps).toBe(500);
    expect((await ask(t, { taxCodeId, date: '2026-06-01' })).rateBps).toBe(1800);
    expect(await document(t, bill.documentId)).toEqual(bill);
    const note = await document(t, (await created<AdjustmentResultDTO>(await debit(t, bill.documentId))).newDocumentId);
    expect(note.lines[0]).toMatchObject({ taxPaise: money(180), gst: { rateBps: 1800 } });
    expect((await getOk<TaxCodeDTO[]>(t, '/tax-codes')).find((c) => c.taxCodeId === taxCodeId)!.rateBps).toBe(1800);
  });

  it('(GST-RATE-01) a billing run checked before the rate changed is not issued until it is checked again', async () => {
    const t = await gstSchool();
    const kid = await mixedStudent(t);
    const run = await created<BillingRunDTO>(await post(t, '/billing-runs', { sessionId: t.sessionId, locationId: t.moh.locationId, periodKey: APRIL, issueDate: '2026-04-05' }));
    const check = async () => ok<BillingValidationDTO>(await post(t, `/billing-runs/${run.runId}/validate`)).run;
    const issue = (r: BillingRunDTO) => withKey(t.agent, `/billing-runs/${run.runId}/commit`, key(), { confirmedReadyCount: r.counts.ready, confirmedTotalPaise: r.totalPaise });
    const old = await check();
    ok(await setRate(t, { rateBps: 1800, effectiveFrom: '2026-04-01' }));
    expectError(await issue(old), 409, 'PREVIEW_CHANGED');
    expect(await FeeDocument.countDocuments({ tenantId: t.tenantId })).toBe(0);
    ok(await issue(await check()));
    expect((await billOf(t, kid.studentId, APRIL)).totalPaise).toBe(money(5000 + 1180));
  });

  it('(GST-RATE-02) changing an HSN code does not change an old record, and a credit note copies the line it reduces', async () => {
    const t = await gstSchool();
    const { bill } = await mixedBill(t);
    const uniform = bill.lines.find((l) => l.description === 'Uniform')!;
    await patch(t, `/tax-codes/${t.taxCodes.GST_5!.taxCodeId}`, { hsnSac: '6109', unit: 'Pieces' }).expect(200);
    ok(await setRate(t, { rateBps: 1800, effectiveFrom: '2026-06-01' }));
    expect((await document(t, bill.documentId)).lines.find((l) => l.lineId === uniform.lineId)!.gst).toEqual(uniform.gst);
    const credit = await created<AdjustmentResultDTO>(await post(t, `/fee-documents/${bill.documentId}/adjustments`, { type: 'CREDIT_NOTE', reason: 'Half returned', lines: [{ lineId: uniform.lineId, amountPaise: money(525) }] }));
    const note = await document(t, credit.newDocumentId);
    expect(note).toMatchObject({ heading: 'CREDIT_NOTE', gstin: DEMO_GSTIN });
    expect(note.lines[0]).toMatchObject({ taxPaise: money(25), gst: uniform.gst });
    const hsn = await getOk<ReportDTO>(t, `/tax/reports/hsn-summary?month=${APRIL}`);
    expect(hsn.rows.map((r) => r.hsn)).toEqual(['6203']);
    expectError(await patch(t, `/tax-codes/${t.taxCodes.EXEMPT_EDU!.taxCodeId}`, { unit: 'Sets' }), 400, 'VALIDATION_FAILED'); // a service has no unit
  });
});

describe('purchases', () => {
  const buy = (t: GstSchool, over: Record<string, unknown> = {}) => post(t, '/expenses', { categoryId: t.categoryId, taxableValuePaise: money(10000), gstRateBps: 1800, date: today(), description: 'Printer', locationId: t.moh.locationId, paymentMode: 'BANK', bankAccountId: t.bank.bankAccountId, ...over });
  const cost = async (t: GstSchool) => (await trial(t)).rows.find((r) => r.name === 'Supplies')?.debitPaise ?? 0;

  it('(GST-ITC-01) a school with no GST number books ₹10,000 + ₹1,800 as ₹11,800 of cost, and nobody is asked about claiming', async () => {
    const t = await gstSchool({ gst: false });
    for (const itcStatus of ['ELIGIBLE', undefined]) {
      const e = await created<ExpenseDTO>(await buy(t, { itcStatus }));
      expect(e).toMatchObject({ state: 'POSTED', waitingForItc: false, totalPaise: money(11800) });
      expect(e.taxLines[0]).toMatchObject({ itcStatus: 'NOT_ELIGIBLE', gstin: null, decisionReason: expect.stringContaining('added to the cost') });
    }
    expect(await cost(t)).toBe(money(23600));
  });

  it('a claim needs a vendor with a GST number and the number on its bill, and both are saved with the school\'s own number', async () => {
    const t = await gstSchool();
    expectError(await buy(t, { itcStatus: 'ELIGIBLE' }), 422, 'ITC_DETAILS_MISSING');
    expectError(await buy(t, { itcStatus: 'ELIGIBLE', vendorId: t.vendorId }), 422, 'ITC_DETAILS_MISSING');
    const e = await created<ExpenseDTO>(await buy(t, { itcStatus: 'ELIGIBLE', vendorId: t.vendorId, vendorBillNumber: 'CS/118' }));
    expect(e).toMatchObject({ state: 'POSTED', vendorBillNumber: 'CS/118' });
    expect(e.taxLines[0]).toMatchObject({ itcStatus: 'ELIGIBLE', vendorGstin: '03CCCCC0000C1ZU', vendorBillNumber: 'CS/118', gstin: DEMO_GSTIN });
    expect(await cost(t)).toBe(money(10000));
    // decided later: the same rule holds
    const waiting = await created<ExpenseDTO>(await buy(t));
    expect(waiting.waitingForItc).toBe(true);
    expectError(await post(t, '/tax/itc-review', { lineIds: [waiting.taxLines[0]!.lineId], decision: 'ELIGIBLE', reason: 'Office use' }), 422, 'ITC_DETAILS_MISSING');
    ok(await post(t, '/tax/itc-review', { lineIds: [waiting.taxLines[0]!.lineId], decision: 'NOT_ELIGIBLE', reason: 'No bill number' }));
    const bill = await created<VendorBillDTO>(await post(t, '/vendor-bills', { vendorId: t.vendorId, vendorBillNumber: 'CS/119', date: today(), dueDate: today(), locationId: t.moh.locationId, lines: [{ description: 'Paper', categoryId: t.categoryId, taxableValuePaise: money(100), gstRateBps: 1800, itcStatus: 'ELIGIBLE' }] }));
    expect(bill.taxLines[0]).toMatchObject({ vendorBillNumber: 'CS/119', gstin: DEMO_GSTIN, itcStatus: 'ELIGIBLE' });
  });

  it('a purchase compares the vendor\'s state with the state of the campus\'s own GST number', async () => {
    const t = await gstSchool();
    await post(t, '/gst/registrations', { gstin: CHD_GSTIN, startDate: '2026-04-01', locationIds: [t.chd.locationId] }).expect(201);
    const purchase = { source: 'PURCHASE', rateBps: 1800, otherGstin: '03CCCCC0000C1ZU' };
    expect(await ask(t, purchase)).toMatchObject({ canClaim: true, amounts: { cgstPaise: money(90), sgstPaise: money(90), igstPaise: 0 } });
    expect(await ask(t, { ...purchase, locationId: t.chd.locationId })).toMatchObject({ canClaim: true, amounts: { cgstPaise: 0, sgstPaise: 0, igstPaise: money(180) } });
    expect(await ask(t, { source: 'PURCHASE', rateBps: 1800 })).toMatchObject({ status: 'NEEDS_REVIEW', issue: 'OTHER_STATE_UNKNOWN', canClaim: false });
  });
});

describe('who may see and change it', () => {
  it('(GST-SEC-01) another school gets 404, and each finance job can do only its part', async () => {
    const t = await gstSchool();
    const [number] = await getOk<GstRegistrationDTO[]>(t, '/gst/registrations');
    const other = await seededSchool('other-school');
    expect(await getOk<GstRegistrationDTO[]>(other, '/gst/registrations')).toEqual([]);
    expectError(await patch(other, `/gst/registrations/${number!.registrationId}`, { filing: 'QUARTERLY' }), 404, 'NOT_FOUND');
    expectError(await post(other, `/gst/registrations/${number!.registrationId}/end`, { endDate: '2026-12-31' }), 404, 'NOT_FOUND');
    expectError(await post(other, `/gst/tax-codes/${t.taxCodes.GST_5!.taxCodeId}/rates`, { rateBps: 1800, effectiveFrom: '2026-06-01' }), 404, 'NOT_FOUND');
    expectError(await post(other, '/gst/preview', { date: '2026-11-05', locationId: t.moh.locationId, taxCodeId: null, amountPaise: 100 }), 404, 'NOT_FOUND');
    expectError(await post(other, '/gst/registrations', { gstin: DEMO_GSTIN, startDate: '2026-04-01', locationIds: [t.moh.locationId] }), 404, 'NOT_FOUND');

    const auditor = await staffWith(t, ['AUDITOR']);
    expect((await profile(auditor)).result).toBe('ACTIVE');
    expectError(await gstAnswers(auditor), 403, 'FORBIDDEN');
    expectError(await t.cashier.agent.get(`${API}/finance/gst/profile`), 403, 'FORBIDDEN');
    ok(await post(t.cashier, '/gst/preview', { date: '2026-11-05', locationId: t.moh.locationId, taxCodeId: t.taxCodes.GST_5!.taxCodeId, amountPaise: 100 })); // the Why? panel is for everyone in Finance
    ok(await gstAnswers(t.accountant));
    expect(FINANCE_BUNDLE_PERMISSIONS.ACCOUNTANT).toEqual(expect.arrayContaining(['finance:gst:view', 'finance:gst:prepare']));
    expect(FINANCE_BUNDLE_PERMISSIONS.ACCOUNTANT).not.toContain('finance:gst:approve');
    expect(FINANCE_BUNDLE_PERMISSIONS.APPROVER).toEqual(expect.arrayContaining(['finance:gst:view', 'finance:gst:approve']));
  });

  it('every stored field of the GST collections has a data class', () => {
    expectClassified(GST_DATA_CLASSIFICATION, { gst_profile: GstProfile, gst_registration: GstRegistration, gst_rate_version: GstRateVersion });
  });
});
