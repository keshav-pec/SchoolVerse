import { describe, expect, it } from 'vitest';
import type { AdjustmentResultDTO, ExpenseDTO, FinanceAttentionDTO, Gstr1Figures, Gstr3bFigures, GstHeads, GstMonthSummaryDTO, GstPaymentDTO, GstPurchaseListDTO, GstRecordsDTO, GstRegistrationDTO, GstReturnDTO, GstReturnLinesDTO, GstReturnsDTO, GstReturnType, GstSaleRecordDTO } from '@shared';
import { privateStorage } from '../src/platform/identity/private-storage';
import { withTransaction } from '../src/db/transaction';
import { financeCtx } from '../src/modules/finance/core/context';
import { ReconciliationMatch } from '../src/modules/finance/banking/models';
import { FinanceAudit, JournalEntry, JournalLine } from '../src/modules/finance/core/models';
import { postJournal } from '../src/modules/finance/core/posting';
import { FeeDocument } from '../src/modules/finance/fees/models';
import { GstReportedRecord, GstReturn, GstReturnLine, GstReturnVersion } from '../src/modules/gst/models';
import { setOffSteps } from '../src/modules/gst/tax';
import { API, billOf, created, DEMO_GSTIN, expectError, getOk, gstSchool, mixedStudent, money, ok, patch, PDF, post, put, returnSchool, staffWith, trial, useTestDatabase, type Agent, type GstSchool, type ReturnSchool } from './helpers';

useTestDatabase();

const APR = '2026-04';
const MAY = '2026-05';
type Caller = { agent: Agent };
const VENDOR = '03CCCCC0000C1ZU';
const paid = (c = 0, s = c, i = 0): GstHeads => ({ cgstPaise: money(c), sgstPaise: money(s), igstPaise: money(i) });

const see = (t: Caller, type: GstReturnType, month = APR, extra = '') => getOk<GstReturnDTO>(t, `/gst/returns/${type}?month=${month}${extra}`);
const lines = (t: Caller, type: GstReturnType, month = APR, extra = '') => getOk<GstReturnLinesDTO>(t, `/gst/returns/${type}/lines?month=${month}&pageSize=100${extra}`);
const history = (t: Caller, extra = '') => getOk<GstReturnsDTO>(t, `/gst/returns${extra}`);
const monthOf = async (t: Caller, month = APR) => (await history(t)).months.find((m) => m.month === month)!;
const prepare = (t: Caller, type: GstReturnType, month = APR, over: Record<string, unknown> = {}) => post(t, '/gst/returns/prepare', { type, month, ...over });
const approve = (t: Caller, r: GstReturnDTO) => post(t, `/gst/returns/${r.returnId}/approve`, { fingerprint: r.fingerprint });
const download = (t: Caller, r: GstReturnDTO, format = 'json') => post(t, `/gst/returns/${r.returnId}/download`, { format });
let arnCounter = 0;
const newArn = (state = '03') => `AA${state}0526${String((arnCounter += 1)).padStart(6, '0')}Z`;
const file = (t: Caller, r: GstReturnDTO, over: Record<string, string> = {}, body: Buffer | null = PDF) => {
  const req = t.agent.post(`${API}/finance/gst/returns/${r.returnId}/filing`);
  for (const [k, v] of Object.entries({ arn: newArn(), filedOn: r.dueDate, ...over })) void req.field(k, v);
  return body ? req.attach('file', body, 'ack.pdf') : req;
};
const confirm = (t: Caller, r: GstReturnDTO, arn = r.filing!.arn) => post(t, `/gst/returns/${r.returnId}/filing/confirm`, { arn });
const payTax = (t: Caller, r: GstReturnDTO, over: Record<string, unknown> = {}) => post(t, `/gst/returns/${r.returnId}/payment`, { paidOn: '2026-05-19', challanNumber: 'CPIN-1', ...over });

/** Prepared by the admin and approved by the second person. */
async function approved(t: ReturnSchool, type: GstReturnType, month = APR, over: Record<string, unknown> = {}): Promise<GstReturnDTO> {
  return ok<GstReturnDTO>(await approve(t.checker, ok<GstReturnDTO>(await prepare(t, type, month, over))));
}
async function filed(t: ReturnSchool, type: GstReturnType, month = APR, over: Record<string, unknown> = {}): Promise<GstReturnDTO> {
  return ok<GstReturnDTO>(await confirm(t.checker, ok<GstReturnDTO>(await file(t, await approved(t, type, month, over)))));
}
/** Another child with the same bill as the first, dated in April. The money for it is entered now. */
const lateBill = async (t: ReturnSchool, issueDate = '2026-04-20') => {
  const kid = await mixedStudent(t);
  const run = await created<{ runId: string }>(await post(t, '/billing-runs', { sessionId: t.sessionId, locationId: t.moh.locationId, periodKey: APR, issueDate }));
  const checked = ok<{ run: { counts: { ready: number }; totalPaise: number } }>(await post(t, `/billing-runs/${run.runId}/validate`));
  await t.agent.post(`${API}/finance/billing-runs/${run.runId}/commit`).set('Idempotency-Key', `late-${kid.studentId}`).send({ confirmedReadyCount: checked.run.counts.ready, confirmedTotalPaise: checked.run.totalPaise }).expect(200);
  return billOf(t, kid.studentId, APR);
};
/** Half the uniform came back. Credit notes are dated today, so the date is put back by hand, in the books too. */
async function creditNote(t: ReturnSchool, date: string, rupees = 525) {
  const uniform = t.bill.lines.find((l) => l.description.includes('Uniform'))!;
  const { newDocumentId } = created<AdjustmentResultDTO>(await post(t, `/fee-documents/${t.bill.documentId}/adjustments`, { type: 'CREDIT_NOTE', reason: 'Half returned', lines: [{ lineId: uniform.lineId, amountPaise: money(rupees) }] }));
  const doc = (await FeeDocument.findOne({ _id: newDocumentId, tenantId: t.tenantId }).lean<{ journalId: string; number: string }>())!;
  await FeeDocument.collection.updateOne({ _id: newDocumentId as never }, { $set: { issueDate: date } });
  await JournalEntry.collection.updateOne({ _id: doc.journalId as never }, { $set: { accountingDate: date } });
  await JournalLine.collection.updateMany({ journalId: doc.journalId }, { $set: { accountingDate: date } });
  return doc.number;
}
const buy = async (t: GstSchool, over: Record<string, unknown> = {}) =>
  created<ExpenseDTO>(await post(t, '/expenses', { categoryId: t.categoryId, taxableValuePaise: money(100), gstRateBps: 1800, date: '2026-04-10', description: 'Thread', vendorId: t.vendorId, vendorBillNumber: 'INV-1', locationId: t.moh.locationId, paymentMode: 'BANK', bankAccountId: t.bank.bankAccountId, itcStatus: 'ELIGIBLE', ...over }));
const upload = (t: Caller, month: string, rows: [number: string, date: string, value: number, cgst: number][]) =>
  t.agent.post(`${API}/finance/gst/2b/import`).field('month', month).attach('file', Buffer.from([`School GSTIN,${DEMO_GSTIN}`, `Month,${month}`, 'Vendor GSTIN,Vendor name,Bill number,Bill date,Taxable value,CGST,SGST,IGST,Type,Credit allowed', ...rows.map(([number, date, value, cgst]) => [VENDOR, 'City Stationers', number, date, value, cgst, cgst, '', '', ''].join(','))].join('\r\n')), '2b.csv').expect(201);
const net = async (t: GstSchool, name: string) => (await trial(t)).rows.filter((r) => r.name === name).reduce((s, r) => s + r.debitPaise - r.creditPaise, 0);
/** An entry typed straight into the books on a GST account. */
const byHand = async (t: GstSchool, paise: number) => {
  const f = await financeCtx({ tenantId: t.tenantId, userId: 'someone', role: 'SCHOOL_ADMIN' } as never);
  const id = (name: string) => Object.values(t.accounts).find((a) => a.name === name)!.accountId;
  return (await withTransaction((db) => postJournal(f, db, { eventType: 'manual', sourceKey: `hand:${paise}`, accountingDate: '2026-04-12', memo: 'By hand', lines: [{ accountId: id('General Expenses'), debitPaise: paise }, { accountId: id('Output CGST'), creditPaise: paise }] }))).journal.number;
};

// ───────────────────────────────────────────────────────────── the numbers

describe('the numbers of a return', () => {
  it('(GST-RET-01) GSTR-1 and GSTR-3B equal the bills, the purchases and the books to the paisa', async () => {
    const t = await returnSchool();
    const number = await creditNote(t, '2026-04-25');
    await buy(t);
    await buy(t, { vendorBillNumber: 'INV-2', taxableValuePaise: 33333 });
    await upload(t, APR, [['INV-1', '10/04/2026', 100, 9]]); // the second bill waits
    const r = await see(t, 'GSTR1');
    expect(r).toMatchObject({ status: 'NOT_STARTED', returnId: null, gstin: DEMO_GSTIN, dueDate: '2026-05-11', timing: 'LATE', nil: false, versionNo: null, recordCount: 3, problems: [], waitsFor: null });
    const n = r.gstr1!;
    expect(n.taxable).toEqual({ taxableValuePaise: money(500), cgstPaise: money(12.5), sgstPaise: money(12.5), igstPaise: 0, taxPaise: money(25) }); // ₹1,000 billed, ₹500 returned
    expect(n.byRate).toEqual([{ rateBps: 500, ...n.taxable }]);
    expect(n).toMatchObject({ exemptPaise: money(5000), nilRatedPaise: 0, outOfScopePaise: 0, earlier: { count: 0, taxPaise: 0 } });
    expect(n.hsn.find((h) => h.hsnSac === '6203')).toMatchObject({ unit: 'Sets', rateBps: 500, taxableValuePaise: money(500), taxPaise: money(25) });
    expect(n.documents).toEqual([{ document: 'Bill', from: t.bill.number, to: t.bill.number, count: 1 }, { document: 'Credit note', from: number, to: number, count: 1 }]);
    expect(r.agreement).toEqual([{ side: 'SALES', billsPaise: money(25), booksPaise: money(25), returnPaise: money(25), earlierPaise: 0, agrees: true }]);

    const b = await see(t, 'GSTR3B');
    expect(b).toMatchObject({ dueDate: '2026-05-20', waitsFor: 'GSTR-1 for April 2026 has to be approved first.' });
    expect(b.gstr3b).toMatchObject({ owed: paid(12.5), credit: { fresh: paid(9), takenBack: paid(0), toUse: paid(9) }, used: [{ credit: 'CGST', tax: 'CGST', paise: money(9) }, { credit: 'SGST', tax: 'SGST', paise: money(9) }], toPay: { ...paid(3.5), totalPaise: money(7) }, carriedForward: { credit: paid(0), sales: paid(0) } });
    expect(b.agreement).toMatchObject([{ side: 'SALES', agrees: true }, { side: 'CREDIT', billsPaise: money(18) + 6000, booksPaise: money(18) + 6000, returnPaise: money(18), agrees: true }]);

    // Every total is the sum of its records, and the month's totals on the Overview are the same numbers.
    const all = await lines(t, 'GSTR3B');
    expect(all.items.map((l) => [l.part, l.taxPaise])).toEqual(expect.arrayContaining([['SALE', money(50)], ['SALE', -money(25)], ['CREDIT', money(18)]]));
    expect((await lines(t, 'GSTR3B', APR, '&part=SALE&kind=TAXABLE')).totals.taxPaise).toBe(money(25));
    const sales = (await getOk<GstRecordsDTO<GstSaleRecordDTO>>(t, `/gst/records/sales?month=${APR}`)).totals;
    expect(sales).toEqual((await lines(t, 'GSTR1')).totals);
    expect((await getOk<GstMonthSummaryDTO>(t, `/gst/summary?month=${APR}`)).toPay.totalPaise).toBe(money(7));
  });

  it('(GST-RET-02) a registered school with no sales still files a nil return', async () => {
    const t = await returnSchool();
    await filed(t, 'GSTR1');
    const b = await filed(t, 'GSTR3B');
    ok(await payTax(t, b, { bankAccountId: t.bank.bankAccountId }));
    expect(await see(t, 'GSTR1', MAY)).toMatchObject({ nil: true, recordCount: 0, message: 'Nothing to report for May 2026: file a nil return. Prepare it first.' });
    expect(await filed(t, 'GSTR1', MAY)).toMatchObject({ status: 'FILED', nil: true });
    expect(await filed(t, 'GSTR3B', MAY)).toMatchObject({ status: 'FILED', nil: true, gstr3b: { toPay: { totalPaise: 0 } }, payment: null });
    expect(await monthOf(t, MAY)).toMatchObject({ toPayPaise: 0, paid: true, done: true });
  });

  it('(GST-RET-03) a school with no GST number has no returns, and a number has them only for the months it was running', async () => {
    const none = await gstSchool({ gst: false });
    expectError(await none.agent.get(`${API}/finance/gst/returns`), 409, 'GST_NUMBER_MISSING');
    expectError(await prepare(none, 'GSTR1'), 409, 'GST_NUMBER_MISSING');

    const t = await returnSchool();
    const h = await history(t);
    expect(h).toMatchObject({ firstMonth: APR, note: null });
    expect(h.months.at(-1)).toMatchObject({ month: APR, gstr1: { status: 'NOT_STARTED', timing: 'LATE' }, toPayPaise: null, done: false });
    const refused = async (month: string, words: RegExp) => expect((expectError(await prepare(t, 'GSTR1', month), 409, 'GST_RETURN_NOT_DUE') as unknown as { message: string }).message).toMatch(words);
    await refused('2026-03', /from April 2026/);
    await refused('2099-01', /has not ended yet/);
    // A school that starts here in the middle of a year says so, and its earlier months were filed elsewhere.
    await patch(t, `/gst/registrations/${h.registrationId}`, { returnsFrom: MAY }).expect(200);
    expect((await history(t)).firstMonth).toBe(MAY);
    await refused(APR, /from May 2026/);
    expect((await see(t, 'GSTR1', MAY)).waitsFor).toBeNull();
    await filed(t, 'GSTR1', MAY);
    expectError(await patch(t, `/gst/registrations/${h.registrationId}`, { returnsFrom: APR }), 409, 'GST_RETURN_LOCKED');

    const q = await returnSchool();
    const row = (await getOk<GstRegistrationDTO[]>(q, '/gst/registrations'))[0]!;
    await patch(q, `/gst/registrations/${row.registrationId}`, { filing: 'QUARTERLY' }).expect(200);
    expect(await history(q)).toMatchObject({ months: [], note: expect.stringContaining('quarterly') as string });
    expectError(await prepare(q, 'GSTR1'), 409, 'GST_RETURN_NOT_DUE');
    expect((await getOk<GstMonthSummaryDTO>(q, `/gst/summary?month=${APR}`)).toPay.totalPaise).toBe(money(50)); // its month totals still work
  });

  it('(GST-RET-08) two GST numbers of one school never mix', async () => {
    const t = await returnSchool();
    await post(t, '/gst/registrations', { gstin: '04AAAAA0000A1ZA', startDate: '2026-04-01', locationIds: [t.chd.locationId] }).expect(201);
    const [punjab, chandigarh] = await getOk<GstRegistrationDTO[]>(t, '/gst/registrations');
    expectError(await t.agent.get(`${API}/finance/gst/returns`), 400, 'VALIDATION_FAILED'); // which one?
    const at = (r: GstRegistrationDTO | undefined) => `&registrationId=${r!.registrationId}`;
    expect((await see(t, 'GSTR1', APR, at(punjab))).gstr1!.taxable.taxPaise).toBe(money(50));
    const other = await see(t, 'GSTR1', APR, at(chandigarh));
    expect(other).toMatchObject({ nil: true, recordCount: 0, gstr1: { documents: [] } });
    ok(await approve(t.checker, ok<GstReturnDTO>(await prepare(t, 'GSTR1', APR, { registrationId: chandigarh!.registrationId }))));
    expect((await see(t, 'GSTR1', APR, at(punjab))).status).toBe('NOT_STARTED');
    expect(await GstReturn.countDocuments({ tenantId: t.tenantId })).toBe(1);
  });
});

// ───────────────────────────────────────────────────────────── preparing and approving

describe('preparing and approving', () => {
  it('(GST-RET-04) something that must be fixed stops the approval, and an entry made by hand is named', async () => {
    const t = await returnSchool();
    const entry = await byHand(t, 700);
    const r = ok<GstReturnDTO>(await prepare(t, 'GSTR1'));
    expect(r.problems).toMatchObject([{ key: 'BOOKS_DIFFER', level: 'MUST_FIX', detail: expect.stringContaining(`Made by hand on a GST account: ${entry}`) as string }]);
    expect(r.agreement[0]).toMatchObject({ billsPaise: money(50), booksPaise: money(57), agrees: false });
    const error = expectError(await approve(t.checker, r), 409, 'GST_RETURN_BLOCKED') as unknown as { message: string };
    expect(error.message).toBe('Fix this first: GST on bills is not the GST in the books.');
    expect(await GstReturnVersion.countDocuments({ tenantId: t.tenantId })).toBe(0);
    await byHand(t, 1); // any other difference is stopped too
    expect((await see(t, 'GSTR1')).status).toBe('DRAFT');
  });

  it('(GST-RET-04) things to check are accepted with a reason, which stays with the approved version', async () => {
    const t = await returnSchool();
    await upload(t, APR, [['UNKNOWN-9', '11/04/2026', 200, 18]]);
    await approved(t, 'GSTR1');
    const why = expectError(await prepare(t, 'GSTR3B'), 400, 'VALIDATION_FAILED');
    expect(why.details).toMatchObject({ fields: { reason: expect.stringContaining('Not in our books') as string } });
    const draft = ok<GstReturnDTO>(await prepare(t, 'GSTR3B', APR, { reason: 'Asked the vendor, the bill comes next week' }));
    expect(draft.accepted).toMatchObject([{ reason: 'Asked the vendor, the bill comes next week' }]);
    // One more thing turns up after it was prepared: it was never accepted, so it stops the approval.
    await upload2(t);
    expectError(await approve(t.checker, draft), 409, 'GST_RETURN_BLOCKED');
    const documentId = (await getOk<GstPurchaseListDTO>(t, `/gst/purchases?month=${APR}&q=UNKNOWN-10`)).items[0]!.government!.documentId;
    ok(await post(t, '/gst/matches', { action: 'NOT_OURS', documentId, reason: 'Sent to another school' }));
    const again = ok<GstReturnDTO>(await approve(t.checker, ok<GstReturnDTO>(await prepare(t, 'GSTR3B', APR, { reason: 'Still asking' }))));
    expect(again.accepted.map((a) => a.reason)).toEqual(['Still asking', 'Sent to another school']);
    expect((await see(t, 'GSTR3B')).accepted).toHaveLength(2);
  });
  const upload2 = (t: Caller) => t.agent.post(`${API}/finance/gst/2b/import`).field('month', APR).field('replace', 'true').attach('file', Buffer.from([`School GSTIN,${DEMO_GSTIN}`, `Month,${APR}`, 'Vendor GSTIN,Vendor name,Bill number,Bill date,Taxable value,CGST,SGST,IGST,Type,Credit allowed', `${VENDOR},City Stationers,UNKNOWN-9,11/04/2026,200,18,18,,,`, `${VENDOR},City Stationers,UNKNOWN-10,12/04/2026,100,9,9,,,`].join('\r\n')), '2b.csv').expect(201);

  it('(GST-RET-05) the person who prepared a return cannot approve it, and nobody approves numbers they did not see', async () => {
    const t = await returnSchool();
    const r = ok<GstReturnDTO>(await prepare(t, 'GSTR1'));
    expect(r).toMatchObject({ status: 'DRAFT', prepared: { current: true }, message: expect.stringContaining('Waiting for someone other than') as string });
    expectError(await approve(t, r), 403, 'SELF_APPROVAL_BLOCKED');
    expectError(await post(t.checker, `/gst/returns/${r.returnId}/approve`, { fingerprint: 'a'.repeat(64) }), 409, 'PREVIEW_CHANGED');
    await prepare(t.checker, 'GSTR1').expect(403); // an approver can't prepare
    await approve(t.accountant, r).expect(403); // and an accountant can't approve
    const done = ok<GstReturnDTO>(await approve(t.checker, r));
    expect(done).toMatchObject({ status: 'APPROVED', versionNo: 1, changed: null, problems: [], waitsFor: null, message: 'Approved, but not filed yet. Download the file and use it on the GST portal.' });
    expect(done.fingerprint).toBe(r.fingerprint);
    expect(ok<GstReturnDTO>(await prepare(t, 'GSTR1')).status).toBe('APPROVED'); // the same numbers: nothing to do again
    const sale = (await getOk<GstRecordsDTO<GstSaleRecordDTO>>(t, `/gst/records/sales?month=${APR}`)).items[0]!;
    expect(sale.returns).toEqual([{ type: 'GSTR1', month: APR, status: 'APPROVED' }]);
  });

  it('(GST-RET-06) two people approve at the same moment: one version, and both see it', async () => {
    const t = await returnSchool();
    const r = ok<GstReturnDTO>(await prepare(t, 'GSTR1'));
    const both = await Promise.all([approve(t.checker, r), approve(t.checker, r), approve(t.checker, r)]);
    for (const res of both) expect(ok<GstReturnDTO>(res)).toMatchObject({ status: 'APPROVED', versionNo: 1, fingerprint: r.fingerprint });
    expect(await GstReturnVersion.countDocuments({ tenantId: t.tenantId })).toBe(1);
    expect(await GstReturnLine.countDocuments({ tenantId: t.tenantId })).toBe(r.recordCount);
    expect(await FinanceAudit.countDocuments({ tenantId: t.tenantId, action: 'gst_return.approved' })).toBe(1);
    // The database itself keeps one return for a month, and one record in one return.
    const row = (await GstReturn.findOne({ tenantId: t.tenantId }).lean())!;
    await expect(GstReturn.collection.insertOne({ ...row, _id: 'twin' as never, arn: null } as never)).rejects.toThrow(/duplicate key/);
    const held = (await GstReportedRecord.findOne({ tenantId: t.tenantId }).lean())!;
    await expect(GstReportedRecord.collection.insertOne({ ...held, _id: 'twin' as never } as never)).rejects.toThrow(/duplicate key/);
  });

  it('(GST-RET-07) a back-dated bill after the approval needs a new version, and the difference is listed', async () => {
    const t = await returnSchool();
    const first = await approved(t, 'GSTR1');
    const late = await lateBill(t);
    const now = await see(t, 'GSTR1');
    expect(now).toMatchObject({ status: 'APPROVED', versionNo: null, changed: { message: '2 records were added after approval. Sales went up by ₹6,000. GST on sales went up by ₹50.', valueChangePaise: money(6000), taxChangePaise: money(50), total: 2 } });
    expect(now.changed!.items.every((i) => i.change === 'ADDED' && i.number === late.number)).toBe(true);
    expect(now.message).toMatch(/^Numbers changed since approval/);
    expectError(await download(t, first), 409, 'GST_RETURN_CHANGED');
    expectError(await file(t, first), 409, 'GST_RETURN_CHANGED');
    expectError(await approve(t.checker, now), 409, 'GST_RETURN_STATE'); // it has to be prepared again first
    const second = await approved(t, 'GSTR1');
    expect(second).toMatchObject({ versionNo: 2, gstr1: { taxable: { taxPaise: money(100) } }, changed: null });
    const versions = await GstReturnVersion.find({ tenantId: t.tenantId }).sort({ versionNo: 1 }).lean<{ fingerprint: string; figures: Gstr1Figures }[]>();
    expect(versions.map((v) => v.figures.taxable.taxPaise)).toEqual([money(50), money(100)]); // the first one still says what was approved
    expect(versions[0]!.fingerprint).toBe(first.fingerprint);
  });
});

// ───────────────────────────────────────────────────────────── filing

describe('filing', () => {
  it('(GST-FILE-01) downloading the file never makes a return Filed', async () => {
    const t = await returnSchool();
    const draft = ok<GstReturnDTO>(await prepare(t, 'GSTR1'));
    expectError(await download(t, draft), 409, 'GST_RETURN_STATE');
    const r = ok<GstReturnDTO>(await approve(t.checker, draft));
    const res = await download(t, r);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="gstr1-${DEMO_GSTIN}-${APR}.json"`);
    expect(JSON.parse(res.text)).toMatchObject({
      gstin: DEMO_GSTIN, fp: '042026', b2cs: [{ sply_ty: 'INTRA', rt: 5, typ: 'OE', pos: '03', txval: 1000, iamt: 0, camt: 25, samt: 25, csamt: 0 }], nil: { inv: [{ sply_ty: 'INTRAB2C', expt_amt: 5000, nil_amt: 0, ngsup_amt: 0 }] },
      hsn: { hsn_b2c: expect.arrayContaining([{ num: expect.any(Number) as number, hsn_sc: '6203', uqc: 'SET', qty: 1, rt: 5, txval: 1000, iamt: 0, camt: 25, samt: 25, csamt: 0 }]) as unknown }, doc_issue: { doc_det: [{ doc_num: 1, docs: [{ num: 1, from: t.bill.number, to: t.bill.number, totnum: 1, cancel: 0, net_issue: 1 }] }] },
    });
    expect((await download(t, r, 'csv')).text).toContain('6203');
    expect(await see(t, 'GSTR1')).toMatchObject({ status: 'DOWNLOADED', timing: 'LATE', filing: null, message: expect.stringContaining('not filed yet') as string });
    expect((await monthOf(t)).gstr1).toMatchObject({ status: 'DOWNLOADED', arn: null });
    expectError(await confirm(t.checker, r, 'AA030526000001Z'), 409, 'GST_RETURN_STATE'); // there is no way around the proof
  });

  it('(GST-FILE-02) a missing or wrong acknowledgement is refused, and only a second person makes it Filed', async () => {
    const t = await returnSchool();
    const r = await approved(t, 'GSTR1');
    const refused = async (field: string, over: Record<string, string>, body: Buffer | null = PDF) => expect(expectError(await file(t, r, over, body), 400, 'VALIDATION_FAILED').details).toMatchObject({ fields: { [field]: expect.any(String) as string } });
    await refused('arn', { arn: '' });
    await refused('arn', { arn: 'AA0305260001' });
    await refused('arn', { arn: newArn('07') }); // another state
    await refused('file', {}, null);
    await refused('file', {}, Buffer.from('<html>not a proof</html>'));
    await refused('filedOn', { filedOn: '2026-04-28' });
    await refused('filedOn', { filedOn: '2099-01-01' });
    expect((await see(t, 'GSTR1')).status).toBe('APPROVED');

    const waiting = ok<GstReturnDTO>(await file(t, r));
    expect(waiting).toMatchObject({ status: 'PROOF_CHECK', timing: 'DONE', filing: { proofName: 'ack.pdf', confirmedByName: null } });
    expect(JSON.stringify(waiting)).not.toContain('proofKey');
    expectError(await confirm(t, waiting), 403, 'SELF_APPROVAL_BLOCKED');
    expectError(await confirm(t.checker, waiting, 'AA030526999999Z'), 400, 'VALIDATION_FAILED');
    expect((await t.checker.agent.get(`${API}/finance/gst/returns/${r.returnId}/proof`)).headers['content-type']).toBe('application/pdf');
    const back = ok<GstReturnDTO>(await post(t.checker, `/gst/returns/${r.returnId}/filing/send-back`, { reason: 'The photo is not readable.' }));
    expect(back).toMatchObject({ status: 'DOWNLOADED', filing: { sentBackReason: 'The photo is not readable.' }, message: expect.stringContaining('not readable') as string });
    const arn = newArn();
    const done = ok<GstReturnDTO>(await confirm(t.checker, ok<GstReturnDTO>(await file(t, r, { arn }))));
    expect(done).toMatchObject({ status: 'FILED', filing: { arn, confirmedByName: expect.any(String) as string, sentBackReason: null }, message: 'Filed on 11 May 2026.' });
    expect((await GstReturn.findOne({ tenantId: t.tenantId }).select('+proofKey').lean<{ proofKey: string }>())!.proofKey).toBeTruthy();

    await refusedArn(t, arn);
  });
  /** One acknowledgement can't stand for two returns. */
  const refusedArn = async (t: ReturnSchool, arn: string) => {
    const b = await approved(t, 'GSTR3B');
    expect(expectError(await file(t, b, { arn }), 400, 'VALIDATION_FAILED').details).toMatchObject({ fields: { arn: expect.stringContaining('already used') as string } });
  };

  it('(GST-FILE-03) other numbers on the portal are kept beside ours with a reason, and the approved version stays', async () => {
    const t = await returnSchool();
    await filed(t, 'GSTR1');
    const r = await approved(t, 'GSTR3B');
    const portal = { cgstPaise: '2600', sgstPaise: '2600', igstPaise: '0' };
    expectError(await file(t, r, portal), 400, 'VALIDATION_FAILED'); // why?
    const done = ok<GstReturnDTO>(await confirm(t.checker, ok<GstReturnDTO>(await file(t, r, { ...portal, portalReason: 'The portal rounds up' }))));
    expect(done).toMatchObject({ status: 'FILED', versionNo: 1, gstr3b: { toPay: { totalPaise: money(50) } }, filing: { portal: { totalPaise: 5200, differencePaise: 200, reason: 'The portal rounds up' } } });
    expect((await GstReturnVersion.findOne({ tenantId: t.tenantId, type: 'GSTR3B' }).lean<{ figures: Gstr3bFigures }>())!.figures.toPay.totalPaise).toBe(money(50));
    expect((await monthOf(t)).toPayPaise).toBe(5200); // what is really owed there
    expect(ok<GstReturnDTO>(await payTax(t, done, { bankAccountId: t.bank.bankAccountId })).payment).toMatchObject({ cashPaise: 5200 });
  });

  it('(GST-FILE-04) after filing nothing changes it, and a late credit note is in the next return exactly once', async () => {
    const t = await returnSchool();
    const sales = await filed(t, 'GSTR1');
    const b = await filed(t, 'GSTR3B');
    ok(await payTax(t, b, { bankAccountId: t.bank.bankAccountId }));
    for (const r of [sales, b]) {
      expectError(await prepare(t, r.type), 409, 'GST_RETURN_LOCKED');
      expectError(await approve(t.checker, { ...r, fingerprint: 'b'.repeat(64) }), 409, 'GST_RETURN_LOCKED');
      expectError(await file(t, r), 409, 'GST_RETURN_LOCKED');
      expectError(await post(t.checker, `/gst/returns/${r.returnId}/filing/send-back`, { reason: 'x' }), 409, 'GST_RETURN_STATE');
      expectError(await put(t, '/gst/returns/due-date', { type: r.type, month: APR, dueDate: '2026-06-01', reason: 'x' }), 409, 'GST_RETURN_LOCKED');
    }
    await expect(GstReturnVersion.updateOne({ tenantId: t.tenantId }, { $set: { recordCount: 0 } })).rejects.toThrow();
    await expect(GstReturnLine.deleteMany({ tenantId: t.tenantId })).rejects.toThrow();

    const number = await creditNote(t, '2026-04-28');
    expect(await see(t, 'GSTR1')).toMatchObject({ status: 'FILED', gstr1: { taxable: { taxPaise: money(50) } }, fingerprint: sales.fingerprint });
    const next = await see(t, 'GSTR1', MAY);
    expect(next.gstr1).toMatchObject({ taxable: { taxableValuePaise: -money(500), taxPaise: -money(25) }, earlier: { count: 1, taxPaise: -money(25) }, documents: [{ document: 'Credit note', from: number }] });
    expect((await lines(t, 'GSTR1', MAY)).items).toMatchObject([{ number, earlier: true }]);
    expect((await see(t, 'GSTR1', '2026-06')).recordCount).toBe(0);
    // More was given back than sold: nothing to pay, and the rest lowers the month after.
    expect((await see(t, 'GSTR3B', MAY)).gstr3b).toMatchObject({ owed: paid(0), toPay: { totalPaise: 0 }, carriedForward: { sales: { cgstPaise: -money(12.5) } } });
    expect((await see(t, 'GSTR3B', '2026-06')).gstr3b!.salesBroughtForward).toEqual(paid(-12.5));
    await filed(t, 'GSTR1', MAY);
    expect((await see(t, 'GSTR1', '2026-06')).recordCount).toBe(0);
    const held = (await getOk<GstRecordsDTO<GstSaleRecordDTO>>(t, `/gst/records/sales?month=${APR}`)).items.find((i) => i.number === number)!;
    expect(held.returns).toEqual([{ type: 'GSTR1', month: MAY, status: 'FILED' }]);
  });

  it('(GST-FILE-04) numbers that were already filed when a bill was added are recorded as they were approved', async () => {
    const t = await returnSchool();
    const r = await approved(t, 'GSTR1');
    const late = await lateBill(t);
    const done = ok<GstReturnDTO>(await file(t, r, { filedAsApproved: 'true' }));
    expect(done).toMatchObject({ status: 'PROOF_CHECK', versionNo: 1, gstr1: { taxable: { taxPaise: money(50) } }, changed: null });
    expect((await see(t, 'GSTR3B')).gstr3b!.sales.taxable.taxPaise).toBe(money(50)); // GSTR-3B follows the filed GSTR-1
    expect((await lines(t, 'GSTR1', MAY)).items.map((l) => l.number)).toEqual([late.number, late.number]);
  });

  it('returns are filed in order, and one month can get a later due date', async () => {
    const t = await returnSchool();
    expect((await see(t, 'GSTR1', MAY)).waitsFor).toBe('GSTR-1 for April 2026 has to be filed first.');
    expectError(await approve(t.checker, ok<GstReturnDTO>(await prepare(t, 'GSTR1', MAY))), 409, 'GST_RETURN_ORDER');
    const b = ok<GstReturnDTO>(await prepare(t, 'GSTR3B'));
    expectError(await approve(t.checker, b), 409, 'GST_RETURN_ORDER');
    const due = (body: Record<string, unknown>) => put(t, '/gst/returns/due-date', { type: 'GSTR3B', month: APR, reason: 'More time was given', ...body });
    expectError(await due({ dueDate: '2026-04-20' }), 400, 'VALIDATION_FAILED');
    expect(ok<GstReturnDTO>(await due({ dueDate: '2099-05-25' }))).toMatchObject({ dueDate: '2099-05-25', dueDateReason: 'More time was given', timing: 'NOT_DUE', status: 'DRAFT' });
    expect(ok<GstReturnDTO>(await due({ dueDate: null }))).toMatchObject({ dueDate: '2026-05-20', dueDateReason: null, timing: 'LATE' });
  });

  it('says who may act as the second person, and reminds only them: a late return, a waiting proof, tax not recorded (GST-UX-13)', async () => {
    const t = await returnSchool();
    const reminders = async (who: Caller) => ((await getOk<FinanceAttentionDTO>(who, '/attention')).groups.find((g) => g.key === 'TAX')?.items ?? []).filter((i) => i.fix!.path.includes('tab=returns')).map((i) => [i.label.split('.')[0], i.fix!.label, i.fix!.path]);
    const late = (name: string) => [`${name} for April 2026 is late`, 'Open Return', `/finance/gst?tab=returns&month=2026-04&return=${name.replace('-', '')}`];
    expect(await reminders(t)).toEqual([late('GSTR-1')]); // one line for the next return, however many are late
    const draft = ok<GstReturnDTO>(await prepare(t, 'GSTR1'));
    expect(draft.you).toEqual({ mayApprove: false, mayCheckProof: false });
    expect((await see(t.checker, 'GSTR1')).you).toEqual({ mayApprove: true, mayCheckProof: false });
    await file(t, ok<GstReturnDTO>(await approve(t.checker, draft)));
    expect((await see(t.checker, 'GSTR1')).you).toEqual({ mayApprove: false, mayCheckProof: true });
    expect((await see(t, 'GSTR1')).you.mayCheckProof).toBe(false);
    expect(await reminders(t.checker)).toEqual([['GSTR-1 for April 2026 was filed', 'Check Proof', '/finance/gst?tab=returns&month=2026-04&return=GSTR1&step=proof'], late('GSTR-3B')]);
    expect(await reminders(t)).toEqual([late('GSTR-3B')]); // not to the person who recorded it
    const b = await filed(t, 'GSTR3B');
    expect(b.paid).toBe(false);
    expect((await reminders(t))[0]).toEqual(['GSTR-3B for April 2026 is filed, but its tax of ₹50 is not recorded as paid', 'Record Tax Payment', '/finance/gst?tab=returns&month=2026-04&return=GSTR3B&step=proof']);
    expect(ok<GstReturnDTO>(await payTax(t, b, { bankAccountId: t.bank.bankAccountId })).paid).toBe(true);
    ok(await put(t, '/gst/returns/due-date', { type: 'GSTR1', month: MAY, dueDate: '2099-06-11', reason: 'More time was given' }));
    expect(await reminders(t)).toEqual([]); // the next return is not due yet
  });

  it('the proof pack has the numbers, the records and the proof', async () => {
    const t = await returnSchool();
    const r = await approved(t, 'GSTR1');
    expectError(await t.agent.get(`${API}/finance/gst/returns/${r.returnId}/pack`), 409, 'GST_RETURN_STATE');
    ok(await confirm(t.checker, ok<GstReturnDTO>(await file(t, r))));
    const res = await t.agent.get(`${API}/finance/gst/returns/${r.returnId}/pack`).buffer(true).parse((stream, done) => { const parts: Buffer[] = []; stream.on('data', (c: Buffer) => parts.push(c)); stream.on('end', () => done(null, Buffer.concat(parts))); });
    expect(res.headers['content-type']).toBe('application/zip');
    const text = (res.body as Buffer).toString('latin1');
    expect(text.startsWith('PK')).toBe(true);
    for (const name of ['summary.csv', 'numbers.csv', 'records.csv', 'accepted.csv', 'portal-file.json', 'acknowledgement.pdf']) expect(text).toContain(name);
    await t.checker.agent.get(`${API}/finance/gst/returns/${r.returnId}/pack`).expect(403); // downloads need the export right
  });

  it('a proof file that is gone from storage can\'t be confirmed', async () => {
    const t = await returnSchool();
    const waiting = ok<GstReturnDTO>(await file(t, await approved(t, 'GSTR1')));
    await privateStorage.remove((await GstReturn.findOne({ tenantId: t.tenantId }).select('+proofKey').lean<{ proofKey: string }>())!.proofKey);
    expectError(await confirm(t.checker, waiting), 404, 'NOT_FOUND');
    expect((await see(t, 'GSTR1')).status).toBe('PROOF_CHECK');
  });
});

// ───────────────────────────────────────────────────────────── paying

describe('paying the tax', () => {
  it('(GST-PAY-02) credit is used in the legal order', () => {
    const run = (owed: GstHeads, credit: GstHeads) => { const r = setOffSteps(owed, credit); return { used: r.used.map((u) => `${u.credit}>${u.tax} ${u.paise / 100}`), toPay: r.toPay, left: r.left }; };
    expect(run(paid(50, 50, 40), paid(0, 0, 100))).toEqual({ used: ['IGST>IGST 40', 'IGST>CGST 50', 'IGST>SGST 10'], toPay: paid(0, 40), left: paid(0) }); // IGST credit first, on all three
    expect(run(paid(100), paid(30, 60))).toEqual({ used: ['CGST>CGST 30', 'SGST>SGST 60'], toPay: paid(70, 40), left: paid(0) });
    expect(run(paid(0, 80), paid(100, 0))).toEqual({ used: [], toPay: paid(0, 80), left: paid(100, 0) }); // CGST credit never pays SGST
    expect(run(paid(10, 10, 60), paid(40, 40))).toEqual({ used: ['CGST>CGST 10', 'SGST>SGST 10', 'CGST>IGST 30', 'SGST>IGST 30'], toPay: paid(0), left: paid(0) });
    expect(run(paid(20), paid(50, 50, 0))).toEqual({ used: ['CGST>CGST 20', 'SGST>SGST 20'], toPay: paid(0), left: paid(30) }); // the rest is kept
  });

  it('(GST-PAY-03) the payment posts once, balances, empties the GST accounts, and the month is done only after it', async () => {
    const t = await returnSchool();
    await buy(t);
    await upload(t, APR, [['INV-1', '10/04/2026', 100, 9]]);
    await filed(t, 'GSTR1');
    const r = await filed(t, 'GSTR3B');
    expect(r.message).toContain('₹32 is not recorded as paid yet');
    expect(await monthOf(t)).toMatchObject({ toPayPaise: money(32), paid: false, done: false, gstr1: { status: 'FILED' }, gstr3b: { status: 'FILED' } });
    const bank = { bankAccountId: t.bank.bankAccountId };
    expectError(await payTax(t, r), 400, 'VALIDATION_FAILED'); // from which bank?
    expectError(await payTax(t, r, { ...bank, challanNumber: '' }), 400, 'VALIDATION_FAILED');
    expectError(await post(t, '/tax/payments', { month: APR, kind: 'PAY_LIABILITY', head: 'CGST', amountPaise: 100, ...bank }), 409, 'GST_RETURN_STATE'); // not by hand as well
    const twice = await Promise.all([payTax(t, r, { ...bank, interestPaise: 300, lateFeePaise: 2000 }), payTax(t, r, { ...bank, interestPaise: 300, lateFeePaise: 2000 })]);
    expect(twice.map((x) => x.status).sort()).toEqual([200, 409]);
    const done = ok<GstReturnDTO>(twice.find((x) => x.status === 200)!);
    expect(done.payment).toMatchObject({ paidOn: '2026-05-19', cashPaise: money(32), creditUsedPaise: money(18), interestPaise: 300, lateFeePaise: 2000, challanNumber: 'CPIN-1' });
    for (const name of ['Output CGST', 'Output SGST', 'Input CGST', 'Input SGST']) expect(await net(t, name), name).toBe(0);
    expect(await net(t, 'General Expenses')).toBe(2300);
    expect((await trial(t)).balanced).toBe(true);
    expect(await JournalEntry.countDocuments({ tenantId: t.tenantId, eventType: 'gst.paid' })).toBe(1);
    const rows = await getOk<GstPaymentDTO[]>(t, `/tax/payments?month=${APR}`);
    expect(rows.map((p) => [p.kind, p.creditHead, p.head, p.amountPaise].join(' ')).sort()).toEqual([`INTEREST   300`, `LATE_FEE   2000`, `PAY_LIABILITY  CGST ${money(16)}`, `PAY_LIABILITY  SGST ${money(16)}`, `USE_ITC CGST CGST ${money(9)}`, `USE_ITC SGST SGST ${money(9)}`]);
    expect(await monthOf(t)).toMatchObject({ paid: true, done: true });
    expect((await see(t, 'GSTR1')).agreement[0]!.agrees).toBe(true); // paying does not disturb the check

    // One line on the bank statement for the whole challan: Bank Matching finds it.
    const csv = 'Date,Narration,Chq/Ref No,Withdrawal Amt,Deposit Amt\r\n19/05/2026,GST PAYMENT,CPIN-1,55.00,';
    created(await t.agent.post(`${API}/finance/bank-accounts/${t.bank.bankAccountId}/statements`).attach('file', Buffer.from(csv), 'may.csv'));
    ok(await post(t, '/reconciliation/auto-match', { bankAccountId: t.bank.bankAccountId }));
    const matched = await ReconciliationMatch.findOne({ tenantId: t.tenantId }).lean();
    expect(matched).toMatchObject({ linesPaise: 5500, targetsPaise: 5500, targets: [{ type: 'gst_payment', id: done.payment!.journalId }] });
  });

  it('(GST-PAY-03) tax paid before filing locks the numbers, and a claim taken back later is paid in money', async () => {
    const t = await returnSchool();
    const e = await buy(t);
    await upload(t, APR, [['INV-1', '10/04/2026', 100, 9]]);
    await filed(t, 'GSTR1');
    const r = await approved(t, 'GSTR3B');
    ok(await payTax(t, r, { bankAccountId: t.bank.bankAccountId }));
    ok(await post(t, '/gst/purchases/give-up', { lineIds: [e.taxLines[0]!.lineId], reason: 'Used for teaching after all' }));
    const now = await see(t, 'GSTR3B');
    // The approved numbers are still the ones to file, so they are the ones shown and downloaded.
    expect(now).toMatchObject({ status: 'APPROVED', message: expect.stringContaining('already paid') as string, changed: { total: 1 }, versionNo: 1, fingerprint: r.fingerprint, paid: true });
    expectError(await prepare(t, 'GSTR3B'), 409, 'GST_RETURN_LOCKED');
    expect((await download(t, r, 'csv')).status).toBe(200);
    ok(await confirm(t.checker, ok<GstReturnDTO>(await file(t, r, { filedAsApproved: 'true' }))));
    await filed(t, 'GSTR1', MAY);
    const may = await filed(t, 'GSTR3B', MAY);
    expect(may.gstr3b).toMatchObject({ credit: { takenBack: paid(9), toUse: paid(0) }, takenBackOwed: paid(9), toPay: { totalPaise: money(18) }, used: [] });
    expect((await lines(t, 'GSTR3B', MAY)).items).toMatchObject([{ part: 'TAKEN_BACK', number: 'INV-1', earlier: true, taxPaise: money(18) }]);
    ok(await payTax(t, may, { paidOn: '2026-06-18', challanNumber: 'CPIN-2', bankAccountId: t.bank.bankAccountId }));
    for (const name of ['Output CGST', 'Output SGST', 'Input CGST', 'Input SGST']) expect(await net(t, name), name).toBe(0);
    expect((await see(t, 'GSTR3B', '2026-06')).nil).toBe(true); // taken back once
  });

  it('(GST-PAY-03) when credit covers all of it, the entry is made when the filing is confirmed', async () => {
    const t = await returnSchool();
    await buy(t, { taxableValuePaise: money(500) });
    await upload(t, APR, [['INV-1', '10/04/2026', 500, 45]]);
    await filed(t, 'GSTR1');
    const r = await filed(t, 'GSTR3B');
    expect(r).toMatchObject({ gstr3b: { toPay: { totalPaise: 0 }, carriedForward: { credit: paid(20) } }, payment: { cashPaise: 0, creditUsedPaise: money(50), paidOn: '2026-05-20' } });
    expect(await net(t, 'Output CGST')).toBe(0);
    expect(await net(t, 'Input CGST')).toBe(money(20));
    expect((await see(t, 'GSTR3B', MAY)).gstr3b!.credit.broughtForward).toEqual(paid(20));
    expect((await monthOf(t)).done).toBe(true);
  });

  it('closing a month warns about returns that are not filed, and does not stop it', async () => {
    const t = await returnSchool();
    const period = (await getOk<{ periods: { periodId: string; startDate: string }[] }[]>(t, '/financial-years')).flatMap((y) => y.periods).find((p) => p.startDate === `${APR}-01`)!;
    const check = async () => (await getOk<{ blockers: number; checks: { key: string; count: number; level: string; sentence: string }[] }>(t, `/close-readiness?periodId=${period.periodId}`));
    expect((await check()).checks.find((c) => c.key === 'GST_RETURNS')).toMatchObject({ level: 'WARNING', count: 2, sentence: '2 GST returns for this month are not filed yet.' });
    expect((await check()).blockers).toBe(0);
    await filed(t, 'GSTR1');
    expect((await check()).checks.find((c) => c.key === 'GST_RETURNS')).toMatchObject({ count: 1 });
  });
});

// ───────────────────────────────────────────────────────────── who may do it

describe('who may work on returns', () => {
  it('(GST-SEC-03) someone at one campus can\'t prepare or see a return that covers two', async () => {
    const t = await returnSchool();
    expectError(await prepare(t.accountant, 'GSTR1'), 403, 'GST_CAMPUS_ACCESS');
    expectError(await t.accountant.agent.get(`${API}/finance/gst/returns/GSTR1?month=${APR}`), 403, 'GST_CAMPUS_ACCESS');
    const r = ok<GstReturnDTO>(await prepare(t, 'GSTR1'));
    expectError(await approve(t.approver, r), 403, 'GST_CAMPUS_ACCESS');
    await prepare(t.cashier, 'GSTR1').expect(403);
    // A number for their campus only is theirs to prepare. The books are the whole school's, so those they don't see.
    await post(t, '/gst/registrations', { gstin: '04AAAAA0000A1ZA', startDate: '2026-04-01', locationIds: [t.chd.locationId] }).expect(201);
    const chd = await staffWith(t, ['ACCOUNTANT'], { primaryLocationId: t.chd.locationId });
    expect(ok<GstReturnDTO>(await prepare(chd, 'GSTR1'))).toMatchObject({ gstin: '04AAAAA0000A1ZA', status: 'DRAFT', agreement: [] });
    expectError(await approve(chd, r), 403, 'FORBIDDEN');
  });

  it('(GST-SEC-04) another school\'s return is not found, whatever is tried', async () => {
    const t = await returnSchool();
    const r = ok<GstReturnDTO>(await file(t, await approved(t, 'GSTR1')));
    const other = await returnSchool();
    const id = r.returnId;
    for (const res of [
      await approve(other.checker, r), await download(other, r), await file(other, r), await confirm(other.checker, r), await post(other.checker, `/gst/returns/${id}/filing/send-back`, { reason: 'x' }), await payTax(other, r),
      await other.agent.get(`${API}/finance/gst/returns/${id}/proof`), await other.agent.get(`${API}/finance/gst/returns/${id}/pack`), await other.agent.get(`${API}/finance/gst/returns/GSTR1?month=${APR}&registrationId=${r.registrationId}`),
    ]) expectError(res, 404, 'NOT_FOUND');
    expect((await see(t, 'GSTR1')).status).toBe('PROOF_CHECK');
    expect((await see(other, 'GSTR1')).status).toBe('NOT_STARTED');
  });
});
