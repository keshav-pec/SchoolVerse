import { describe, expect, it } from 'vitest';
import type { ExpenseDTO, FinanceAttentionDTO, GstAttentionDTO, GstFileDTO, GstHsnRecordDTO, GstMonthSummaryDTO, GstPurchaseDTO, GstPurchaseListDTO, GstPurchaseRecordDTO, GstRecordsDTO, GstRegistrationDTO, GstSaleRecordDTO, GstUploadResultDTO, VendorBillDTO } from '@shared';
import { privateStorage } from '../src/platform/identity/private-storage';
import { Expense, TaxLine, VendorBill } from '../src/modules/finance/accounting/models';
import { FinanceAudit, JournalEntry, JournalLine } from '../src/modules/finance/core/models';
import { billNorm } from '../src/modules/gst/match';
import { Gst2bDocument, Gst2bImport, GstPurchaseMatch } from '../src/modules/gst/models';
import { setOff } from '../src/modules/gst/tax';
import { API, created, DEMO_GSTIN, expectError, getOk, gstAnswers, gstSchool, mixedBill, money, ok, patch, post, staffWith, today, trial, useTestDatabase, type GstSchool } from './helpers';

useTestDatabase();

const VENDOR = '03CCCCC0000C1ZU'; // City Stationers
const OTHER = '03BBBBB0000B1Z3';
const NOV = '2026-11';
type Row = { vendor?: string; name?: string; number: string; date?: string; value: number | string; cgst?: number | string; sgst?: number | string; igst?: number | string; type?: string; allowed?: string };

const file = (rows: Row[], { gstin = DEMO_GSTIN, month = NOV } = {}) =>
  [`School GSTIN,${gstin},,`, `Month,${month}`, 'Vendor GSTIN,Vendor name,Bill number,Bill date,Taxable value,CGST,SGST,IGST,Type,Credit allowed', ...rows.map((r) => [r.vendor ?? VENDOR, r.name ?? '', r.number, r.date ?? '05/11/2026', r.value, r.cgst ?? '', r.sgst ?? r.cgst ?? '', r.igst ?? '', r.type ?? '', r.allowed ?? ''].join(','))].join('\r\n');
const upload = (t: Pick<GstSchool, 'agent'>, text: string | Buffer, over: Record<string, string> = {}, name = '2b.csv') => {
  const req = t.agent.post(`${API}/finance/gst/2b/import`);
  for (const [k, v] of Object.entries({ month: NOV, ...over })) void req.field(k, v);
  return req.attach('file', Buffer.from(text as string), name);
};
const buy = async (t: GstSchool, over: Record<string, unknown> = {}, as: Pick<GstSchool, 'agent'> = t) =>
  created<ExpenseDTO>(await post(as, '/expenses', { categoryId: t.categoryId, taxableValuePaise: money(1000), gstRateBps: 1800, date: '2026-11-05', description: 'Paper', vendorId: t.vendorId, vendorBillNumber: 'INV-007', locationId: t.moh.locationId, paymentMode: 'BANK', bankAccountId: t.bank.bankAccountId, itcStatus: 'ELIGIBLE', ...over }));
const list = (t: Pick<GstSchool, 'agent'>, query = `month=${NOV}`) => getOk<GstPurchaseListDTO>(t, `/gst/purchases?${query}`);
const only = async (t: Pick<GstSchool, 'agent'>, query?: string): Promise<GstPurchaseDTO> => {
  const { items } = await list(t, query);
  expect(items).toHaveLength(1);
  return items[0]!;
};
const attention = (t: Pick<GstSchool, 'agent'>, query = '') => getOk<GstAttentionDTO>(t, `/gst/attention${query}`);
const keys = (a: GstAttentionDTO) => a.items.map((i) => i.key);
const summary = (t: Pick<GstSchool, 'agent'>, month = NOV) => getOk<GstMonthSummaryDTO>(t, `/gst/summary?month=${month}`);
const review = (t: Pick<GstSchool, 'agent'>, body: Record<string, unknown>) => post(t, '/tax/itc-review', { reason: 'Used for the school office', ...body });
const giveUp = (t: Pick<GstSchool, 'agent'>, lineIds: string[]) => post(t, '/gst/purchases/give-up', { lineIds, reason: 'The vendor never reported it' });
const net = async (t: GstSchool, name: string) => (await trial(t)).rows.filter((r) => r.name === name).reduce((s, r) => s + r.debitPaise - r.creditPaise, 0);

// ───────────────────────────────────────────────────────────── matching

describe('matching purchases with the government file', () => {
  it('(GST-2B-01) one file gives all four answers, each with a plain sentence', async () => {
    const t = await gstSchool();
    await buy(t, { vendorBillNumber: 'A-1' });
    await buy(t, { vendorBillNumber: 'A-2' });
    await buy(t, { vendorBillNumber: 'A-3', taxableValuePaise: money(500) });
    const done = created<GstUploadResultDTO>(await upload(t, file([{ number: 'A-1', value: 1000, cgst: '90.40' }, { number: 'A-2', value: 1100, cgst: 99 }, { vendor: OTHER, name: 'Book House', number: 'B-9', value: 200, cgst: 18 }])));
    expect(done.file).toMatchObject({ month: NOV, gstin: DEMO_GSTIN, source: 'TEMPLATE', note: null, rowCount: 3, state: 'ACTIVE' });
    expect(done.counts).toMatchObject({ MATCHED: 1, DIFFERENT: 1, NOT_IN_FILE: 1, NOT_IN_BOOKS: 1, all: 4, toCheck: 2 });

    const { items } = await list(t);
    const by = (result: string) => items.find((i) => i.result === result)!;
    expect(by('MATCHED')).toMatchObject({ needsCheck: false, message: 'In the government file.', credit: { state: 'READY', month: NOV, totalPaise: money(180) } }); // 40 paise is rounding
    expect(by('DIFFERENT')).toMatchObject({ needsCheck: true, message: 'Our bill has ₹180 GST, the government file has ₹198.', differencePaise: -money(18), credit: { state: 'WAITING' } });
    expect(by('NOT_IN_FILE')).toMatchObject({ needsCheck: false, government: null, credit: { state: 'WAITING', totalPaise: money(90) } });
    expect(by('NOT_IN_BOOKS')).toMatchObject({ needsCheck: true, ours: null, vendorName: 'Book House', possible: null });
    expect((await list(t, `month=${NOV}&toCheck=true&q=book`)).items.map((i) => i.result)).toEqual(['NOT_IN_BOOKS']);
    expect((await attention(t, `?month=${NOV}`)).counts).toEqual({ mustFix: 0, check: 2, info: 1 });
  });

  it('(GST-2B-02) spaces, dashes and leading zeros do not matter, and a nearly equal number is only suggested', async () => {
    expect(['INV-007', 'inv/7', 'INV 0007'].map(billNorm)).toEqual(['INV7', 'INV7', 'INV7']);
    expect(billNorm('1-23')).not.toBe(billNorm('12-3'));
    const t = await gstSchool();
    await buy(t);
    const near = await buy(t, { vendorBillNumber: 'CS/2026/117', taxableValuePaise: money(300) });
    await upload(t, file([{ number: 'INV/7', value: 1000, cgst: 90 }, { number: 'CS/2026/171', value: 300, cgst: 27 }])).expect(201);
    const { items } = await list(t);
    expect(items.find((i) => i.ours?.number === 'INV-007')).toMatchObject({ result: 'MATCHED' });
    const row = items.find((i) => i.result === 'NOT_IN_BOOKS')!;
    expect(row).toMatchObject({ needsCheck: true, possible: { sourceNumber: near.number, billNumber: 'CS/2026/117' } });
    expect(items.find((i) => i.result === 'NOT_IN_FILE')).toMatchObject({ credit: { state: 'WAITING' } }); // not matched by itself
    expect(keys(await attention(t))).toContain('POSSIBLE_MATCH');

    const purchase = { sourceType: 'expense', sourceId: near.expenseId };
    const documentId = row.government!.documentId;
    ok(await post(t, '/gst/matches', { action: 'NOT_SAME_BILL', documentId, purchase }));
    expect((await list(t, `month=${NOV}&result=NOT_IN_BOOKS`)).items[0]).toMatchObject({ possible: null });
    const { matchId } = ok<{ matchId: string }>(await post(t, '/gst/matches', { action: 'SAME_BILL', documentId, purchase })); // the newest answer wins
    expect((await list(t)).counts).toMatchObject({ MATCHED: 2, all: 2, toCheck: 0 });
    expectError(await post(t, '/gst/matches', { action: 'SAME_BILL', documentId, purchase }), 409, 'CONFLICT');
    await t.agent.delete(`${API}/finance/gst/matches/${matchId}`).expect(200);
    expect((await list(t)).counts).toMatchObject({ MATCHED: 1, NOT_IN_BOOKS: 1, NOT_IN_FILE: 1 });
    expect(await FinanceAudit.countDocuments({ tenantId: t.tenantId, action: /^gst_match/ })).toBe(3);
  });

  it('(GST-2B-03) the same file twice changes nothing, and another file for the month must be meant', async () => {
    const t = await gstSchool();
    await buy(t);
    const first = file([{ number: 'INV-007', value: 1000, cgst: 90 }]);
    await upload(t, first).expect(201);
    expectError(await upload(t, first), 409, 'GST_FILE_ALREADY_IMPORTED');
    expectError(await upload(t, first, { replace: 'true' }), 409, 'GST_FILE_ALREADY_IMPORTED');
    const second = file([{ number: 'INV-007', value: 1000, cgst: 90 }, { number: 'X-1', value: 100, cgst: 9 }]);
    expectError(await upload(t, second), 409, 'GST_FILE_EXISTS');
    expect(await Gst2bImport.countDocuments({ tenantId: t.tenantId })).toBe(1);
    ok(await post(t, '/gst/matches', { action: 'NOT_OURS', documentId: created<GstUploadResultDTO>(await upload(t, second, { replace: 'true' })) && (await list(t)).items.find((i) => i.result === 'NOT_IN_BOOKS')!.government!.documentId, reason: 'Sent to another school' }));
    expect((await getOk<GstFileDTO[]>(t, '/gst/2b/imports')).map((x) => x.state)).toEqual(['ACTIVE', 'REPLACED']);
    // A decision belongs to the bill, not to the uploaded row, so it stays when the file is replaced again.
    const third = created<GstUploadResultDTO>(await upload(t, `${second}\r\n`, { replace: 'true' }));
    expect(third.counts).toMatchObject({ MATCHED: 1, NOT_IN_BOOKS: 1, toCheck: 0 });
    expect((await list(t)).items.find((i) => i.result === 'NOT_IN_BOOKS')).toMatchObject({ decision: { action: 'NOT_OURS', reason: 'Sent to another school' } });
  });

  it('(GST-2B-04) a file for another GST number or month, or with one wrong line, changes nothing and says why', async () => {
    const t = await gstSchool();
    const good = { number: 'INV-007', value: 1000, cgst: 90 };
    const refused = async (text: string | Buffer, message: RegExp) => {
      const error = expectError(await upload(t, text), 422, 'GST_FILE_INVALID') as unknown as { message: string };
      expect(error.message).toMatch(message);
    };
    await refused(file([good], { gstin: '04AAAAA0000A1ZA' }), /for GST number 04AAAAA0000A1ZA/);
    await refused(file([good], { month: 'Oct-26' }), /for October 2026, but you chose November 2026/);
    await refused(file([good, { ...good, number: 'Z-2', value: 'ten' }]), /Line 5: Bill Z-2: an amount can't be read/);
    await refused(file([good, { ...good, vendor: '03CCCCC0000C1ZX', number: 'Z-3' }]), /not a correct GST number/);
    await refused(file([{ ...good, igst: 180 }]), /either IGST, or CGST and SGST/);
    await refused(file([{ ...good, date: '02/12/2026' }]), /after November 2026/);
    await refused(file([good, good]), /already on line 4/);
    await refused(file([]), /no bills/);
    await refused('Date,Amount\n2026-11-01,5', /Use the template instead/);
    await refused('{"data":{"something":1}}', /Use the template instead/);
    await refused(Buffer.from([0x50, 0x4b, 3, 4, 0, 0]), /Excel/);
    expect(await Gst2bImport.countDocuments({ tenantId: t.tenantId })).toBe(0);
    expect(await Gst2bDocument.countDocuments({ tenantId: t.tenantId })).toBe(0);
    expectError(await upload(t, file([good]), { month: '2099-01' }), 400, 'VALIDATION_FAILED');
    expectError(await upload(t, file([good]), { month: '2026-01' }), 400, 'VALIDATION_FAILED'); // before the number started
    await upload(t, file([good], { month: 'November 2026' })).expect(201); // a month a spreadsheet changed is still read
  });

  it('(GST-2B-04) the portal\'s JSON is read only when all of it is known, and says it was never tried with a real file', async () => {
    const t = await gstSchool();
    await buy(t);
    const inv = { inum: 'INV-007', dt: '05-11-2026', val: 1180, rev: 'N', itcavl: 'Y', rsn: '', txval: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0, items: [{ num: 1, rt: 18, txval: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0 }] };
    const json = (docdata: object, over: object = {}) => JSON.stringify({ chksum: 'x', data: { gstin: DEMO_GSTIN, rtnprd: '112026', docdata, ...over } });
    const b2b = (doc: object) => [{ ctin: VENDOR, trdnm: 'City Stationers', inv: [doc] }];
    for (const bad of [json({ b2b: b2b(inv), impg: [{ boe: 1 }] }), json({ b2b: b2b({ ...inv, cess: 5 }) }), json({ b2b: b2b({ ...inv, txval: 900 }) }), json({ b2b: b2b({ ...inv, itcavl: undefined }) }), json({ b2b: b2b({ ...inv, cgst: 90.005 }) }), json({ b2b: 'none' })]) expectError(await upload(t, bad, {}, '2b.json'), 422, 'GST_FILE_INVALID');
    const done = created<GstUploadResultDTO>(await upload(t, json({ b2b: b2b(inv), cdnr: [{ ctin: VENDOR, trdnm: 'City Stationers', nt: [{ ...inv, inum: undefined, ntnum: 'CN-1', typ: 'C', txval: 100, cgst: 9, sgst: 9, items: [] }] }], isd: [] }), {}, '2b.json'));
    expect(done.file).toMatchObject({ source: 'PORTAL_JSON', note: expect.stringContaining('not tested with a real file') as string });
    expect(done.counts).toMatchObject({ MATCHED: 1, NOT_IN_BOOKS: 1 });
    expect((await list(t, `month=${NOV}&result=NOT_IN_BOOKS`)).items[0]).toMatchObject({ government: { type: 'CREDIT_NOTE' }, message: 'The vendor gave a credit note, but it is not in our books.' });
  });

  it('(GST-2B-05) a bill that is only in the government file makes no expense, bill, claim or journal', async () => {
    const t = await gstSchool();
    const before = await JournalEntry.countDocuments({ tenantId: t.tenantId });
    await upload(t, file([{ number: 'NEW-1', value: 1000, cgst: 90 }])).expect(201);
    expect(await only(t)).toMatchObject({ result: 'NOT_IN_BOOKS', credit: { state: 'NOT_CLAIMED', totalPaise: 0 } });
    expect(await Promise.all([Expense, VendorBill, TaxLine].map((m) => (m as typeof Expense).countDocuments({ tenantId: t.tenantId })))).toEqual([0, 0, 0]);
    expect(await JournalEntry.countDocuments({ tenantId: t.tenantId })).toBe(before);
    // Entering the bill later matches it at once, with nothing to press.
    await buy(t, { vendorBillNumber: 'NEW 1' });
    expect(await only(t)).toMatchObject({ result: 'MATCHED' });
  });

  it('(GST-2B-01) an accepted difference never claims more than the vendor reported, and is asked about again when the amounts change', async () => {
    const t = await gstSchool();
    const e = await buy(t);
    await upload(t, file([{ number: 'INV-007', value: 800, cgst: 72 }])).expect(201);
    const row = await only(t);
    const documentId = row.government!.documentId;
    expectError(await post(t, '/gst/matches', { action: 'ACCEPT_DIFFERENCE', documentId }), 400, 'VALIDATION_FAILED');
    expectError(await post(t, '/gst/matches', { action: 'NOT_OURS', documentId, reason: 'x' }), 409, 'CONFLICT');
    expect(ok(await post(t, '/gst/matches', { action: 'ACCEPT_DIFFERENCE', documentId, reason: 'They forgot one box' }))).toMatchObject({ movedToCostPaise: money(36) });
    expect(await only(t)).toMatchObject({ result: 'DIFFERENT', needsCheck: false, credit: { state: 'READY', totalPaise: money(144) }, decision: { reason: 'They forgot one box' } });
    expect(await net(t, 'Input CGST')).toBe(money(72));
    expect(await net(t, 'Supplies')).toBe(money(1036));
    await upload(t, file([{ number: 'INV-007', value: 900, cgst: 81 }]), { replace: 'true' }).expect(201);
    expect(await only(t)).toMatchObject({ needsCheck: true, credit: { state: 'WAITING' }, decision: null });
    // Reversing the expense takes the claim and what was given up out of the books together.
    await post(t, `/expenses/${e.expenseId}/reverse`, { reason: 'Entered wrongly' }).expect(200);
    expect(await Promise.all(['Input CGST', 'Input SGST', 'Supplies'].map((n) => net(t, n)))).toEqual([0, 0, 0]);
    expect(keys(await attention(t))).toEqual(['NOT_IN_BOOKS']);
  });
});

// ───────────────────────────────────────────────────────────── claims

describe('claiming GST back', () => {
  it('(GST-ITC-02) a claim waits until the vendor reports the bill, and is then used once, in that month', async () => {
    const t = await gstSchool();
    await mixedBill(t); // ₹50 GST on a uniform in April
    await buy(t, { date: '2026-04-20', taxableValuePaise: money(100) }); // ₹18
    expect(await only(t, 'month=2026-04')).toMatchObject({ result: 'NOT_IN_FILE', credit: { state: 'WAITING', totalPaise: money(18) } });
    expect(await summary(t, '2026-04')).toMatchObject({ sales: { withGstPaise: money(1000), exemptPaise: money(5000) }, gstOnSales: { totalPaise: money(50) }, credit: { thisMonth: { totalPaise: 0 }, waitingPaise: money(18) }, toPay: { totalPaise: money(50) } });
    expect(await net(t, 'Input CGST')).toBe(money(9)); // it stays in Input GST while it waits
    expect((await attention(t, '?month=2026-05')).items).toMatchObject([{ key: 'CREDIT_WAITING', level: 'INFO', month: '2026-04' }]);

    await upload(t, file([{ number: 'INV-007', date: '2026-04-20', value: 100, cgst: 9 }], { month: '2026-05' }), { month: '2026-05' }).expect(201);
    expect((await list(t, 'month=2026-04')).items).toEqual([]);
    expect(await only(t, 'month=2026-05')).toMatchObject({ result: 'MATCHED', credit: { state: 'READY', month: '2026-05' } });
    expect(await summary(t, '2026-04')).toMatchObject({ credit: { thisMonth: { totalPaise: 0 }, waitingPaise: 0 }, toPay: { totalPaise: money(50) } });
    expect(await summary(t, '2026-05')).toMatchObject({ credit: { thisMonth: { totalPaise: money(18) }, earlierPaise: 0 }, toPay: { totalPaise: 0 } });
    expect(await summary(t, '2026-06')).toMatchObject({ credit: { thisMonth: { totalPaise: 0 }, earlierPaise: money(18) } }); // carried, not counted twice
  });

  it('(GST-ITC-03) being in the government file is proof, not permission: a purchase for exempt teaching stays unclaimed', async () => {
    const t = await gstSchool();
    await buy(t, { itcStatus: 'NOT_ELIGIBLE' });
    await upload(t, file([{ number: 'INV-007', value: 1000, cgst: 90 }])).expect(201);
    expect(await only(t)).toMatchObject({ result: 'MATCHED', needsCheck: false, credit: { state: 'NOT_CLAIMED', totalPaise: 0, month: null } });
    expect(await summary(t)).toMatchObject({ credit: { thisMonth: { totalPaise: 0 }, waitingPaise: 0 } });
    expect(await net(t, 'Supplies')).toBe(money(1180));
  });

  it('(GST-ITC-04) Claim Part puts the part in Input GST and the rest in the cost, and the entry balances', async () => {
    const t = await gstSchool();
    const bill = created<VendorBillDTO>(await post(t, '/vendor-bills', { vendorId: t.vendorId, vendorBillNumber: 'VB-1', date: '2026-11-05', dueDate: '2026-11-30', locationId: t.moh.locationId, lines: [{ description: 'Paper', categoryId: t.categoryId, taxableValuePaise: money(1000), gstRateBps: 1800 }, { description: 'Ink', categoryId: t.categoryId, taxableValuePaise: money(100), gstRateBps: 1800 }] }));
    const [paper, ink] = bill.taxLines.map((l) => l.lineId) as [string, string];
    for (const body of [{ decision: 'PARTIAL' }, { decision: 'PARTIAL', claimPaise: 100, shareBps: 100 }, { decision: 'ELIGIBLE', claimPaise: 100 }]) expectError(await review(t, { lineIds: [paper], ...body }), 400, 'VALIDATION_FAILED');
    expectError(await review(t, { lineIds: [paper, ink], decision: 'PARTIAL', claimPaise: 100 }), 400, 'VALIDATION_FAILED');
    expectError(await review(t, { lineIds: [paper], decision: 'PARTIAL', claimPaise: money(180) }), 400, 'VALIDATION_FAILED');
    expect(ok(await review(t, { lineIds: [paper], decision: 'PARTIAL', claimPaise: 4001 }))).toEqual({ decided: 1, posted: 0 });
    expect(ok(await review(t, { lineIds: [ink], decision: 'PARTIAL', shareBps: 2500 }))).toEqual({ decided: 1, posted: 1 });
    expect((await only(t)).ours!.lines).toMatchObject([{ itcStatus: 'PARTIAL', claimPaise: 4001 }, { itcStatus: 'PARTIAL', claimPaise: 450 }]);
    expect(await Promise.all(['Input CGST', 'Input SGST', 'Supplies'].map((n) => net(t, n)))).toEqual([2001 + 225, 2000 + 225, money(1100) + (18000 - 4001) + (1800 - 450)]);
    expect((await trial(t)).balanced).toBe(true);
    expect(keys(await attention(t))).toEqual(['CREDIT_WAITING']); // books and bills agree
  });

  it('(GST-ITC-04) the suggestion follows the vendor\'s last decision, then the share of sales that had GST, and a person confirms', async () => {
    const t = await gstSchool();
    await mixedBill(t);
    const waiting = { date: '2026-04-10', itcStatus: 'NEEDS_REVIEW' };
    const first = await buy(t, { ...waiting, vendorBillNumber: 'S-1' });
    const page = await list(t, 'month=2026-04');
    expect(page.share).toMatchObject({ taxablePaise: money(1000), allPaise: money(6000), shareBps: 1667, sum: '₹1,000 of the ₹6,000 sold in April 2026 had GST. That is 16.67%.' });
    expect(page.items[0]!.ours!.lines[0]).toMatchObject({ itcStatus: 'NEEDS_REVIEW', posted: false, suggestion: { decision: 'PARTIAL', claimPaise: 3001 } });
    ok(await review(t, { lineIds: [first.taxLines[0]!.lineId], decision: 'NOT_ELIGIBLE' }));
    await buy(t, { ...waiting, vendorBillNumber: 'S-2' });
    const suggestion = async (n: string) => (await list(t, 'month=2026-04')).items.find((i) => i.ours!.number === n)!.ours!.lines[0]!.suggestion;
    expect(await suggestion('S-2')).toMatchObject({ decision: 'NOT_ELIGIBLE', reason: 'The same as the last time you bought from City Stationers.' });
    await gstAnswers(t, { sells: 'EXEMPT_ONLY' }).expect(200);
    expect(await suggestion('S-2')).toMatchObject({ decision: 'NOT_ELIGIBLE', reason: expect.stringContaining('only exempt education') as string });
    expect(await suggestion('S-1')).toBeNull(); // already decided
  });

  it('(GST-ITC-05) Give Up This Claim moves the GST to the cost once, even when pressed twice at the same time', async () => {
    const t = await gstSchool();
    const lineId = (await buy(t)).taxLines[0]!.lineId;
    const both = await Promise.all([giveUp(t, [lineId]), giveUp(t, [lineId])]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.map((r) => (r.body as { data: { taxPaise: number } }).data.taxPaise).sort()).toEqual([0, money(180)]);
    expect(ok(await giveUp(t, [lineId]))).toEqual({ lines: 0, taxPaise: 0 });
    const journals = await JournalEntry.find({ tenantId: t.tenantId, eventType: 'gst.itc_given_up' }).lean();
    expect(journals).toHaveLength(1);
    expect(journals[0]!.accountingDate).toBe(today());
    expect(await Promise.all(['Input CGST', 'Input SGST', 'Supplies'].map((n) => net(t, n)))).toEqual([0, 0, money(1180)]);
    expect((await only(t)).ours!.lines[0]).toMatchObject({ claimPaise: 0, givenUpPaise: money(180) });
    expect(keys(await attention(t))).toEqual([]); // the books still agree with the bills, in the month of the purchase
    const undecided = await buy(t, { vendorBillNumber: 'U-1', itcStatus: 'NEEDS_REVIEW' });
    expectError(await giveUp(t, [undecided.taxLines[0]!.lineId]), 409, 'CONFLICT');
  });

  it('(GST-ITC-05) giving up a claim on a purchase that is still waiting for approval only changes the decision', async () => {
    const t = await gstSchool();
    const big = await buy(t, { taxableValuePaise: money(40000) });
    expect(big.state).toBe('PENDING');
    ok(await giveUp(t, [big.taxLines[0]!.lineId]));
    expect(await JournalEntry.countDocuments({ tenantId: t.tenantId, eventType: 'gst.itc_given_up' })).toBe(0);
    ok(await post(t.approver, `/expenses/${big.expenseId}/approve`));
    expect(await net(t, 'Supplies')).toBe(money(47200));
  });

  it('(GST-ITC-02) credit pays IGST first and never crosses between CGST and SGST', () => {
    const h = (cgstPaise: number, sgstPaise: number, igstPaise: number) => ({ cgstPaise, sgstPaise, igstPaise });
    expect(setOff(h(100, 100, 50), h(0, 0, 200))).toEqual({ toPay: h(0, 50, 0), left: h(0, 0, 0) });
    expect(setOff(h(0, 100, 0), h(100, 0, 0))).toEqual({ toPay: h(0, 100, 0), left: h(100, 0, 0) });
    expect(setOff(h(0, 0, 100), h(60, 60, 0))).toEqual({ toPay: h(0, 0, 0), left: h(0, 20, 0) });
  });
});

// ───────────────────────────────────────────────────────────── things to fix, records, who sees what

describe('things to fix, and the records', () => {
  it('(GST-REC-01) GST in the books that is not on a bill must be fixed, blocks the month close, and is in every list', async () => {
    const t = await gstSchool();
    await buy(t);
    expect((await attention(t)).total).toBe(0);
    const [cgst, supplies] = [Object.values(t.accounts).find((a) => a.name === 'Input CGST')!, Object.values(t.accounts).find((a) => a.name === 'Supplies')!];
    const line = await JournalLine.findOne({ tenantId: t.tenantId, accountId: cgst.accountId }).lean();
    await JournalLine.collection.insertMany([{ ...line, _id: 'hand-1', lineNo: 98, debitPaise: 500 }, { ...line, _id: 'hand-2', lineNo: 99, accountId: supplies.accountId, debitPaise: 0, creditPaise: 500 }] as never[]);
    const found = await attention(t, `?month=${NOV}`);
    expect(found).toMatchObject({ total: 1, counts: { mustFix: 1, info: 1 } });
    expect(found.items[0]).toMatchObject({ key: 'BOOKS_DIFFER', month: NOV, taxPaise: 500, detail: expect.stringContaining('CGST: bills ₹90, books ₹95') as string });
    expect(found.booksChecked).toBe(true);
    // the Finance to-do list has one line for GST, and it opens that month
    expect((await getOk<FinanceAttentionDTO>(t, '/attention')).groups.find((g) => g.key === 'TAX')).toMatchObject({ items: [{ label: '1 thing to fix in GST for November 2026', fix: { path: `/finance/gst?month=${NOV}` } }, { label: expect.stringContaining('GSTR-1 for April 2026 is late') as string }] });
    const period = (await getOk<{ periods: { periodId: string; startDate: string }[] }[]>(t, '/financial-years')).flatMap((y) => y.periods).find((p) => p.startDate === `${NOV}-01`)!;
    const close = await getOk<{ checks: { key: string; count: number; level: string }[] }>(t, `/close-readiness?periodId=${period.periodId}`);
    expect(close.checks.find((c) => c.key === 'GST_BOOKS')).toMatchObject({ level: 'BLOCKER', count: 1 });
  });

  it('(GST-REC-01) the list says what is missing, worst first, and each row has one place to fix it', async () => {
    const t = await gstSchool();
    await patch(t, `/tax-codes/${t.taxCodes.GST_5!.taxCodeId}`, { hsnSac: null }).expect(200);
    await gstAnswers(t, { reviewedOn: '2025-01-10' }).expect(200);
    await buy(t, { vendorBillNumber: 'W-1', itcStatus: 'NEEDS_REVIEW' });
    await buy(t, { vendorBillNumber: 'W-2' });
    await upload(t, file([{ number: 'N-1', value: 100, cgst: 9 }, { number: 'W-2', value: 1000, cgst: 90, allowed: 'No' }])).expect(201);
    const { items, counts } = await attention(t);
    expect(items.map((i) => i.key)).toEqual(['CLAIM_NOT_DECIDED', 'HSN_MISSING', 'CREDIT_NOT_ALLOWED', 'NOT_IN_BOOKS', 'SETUP_OLD']);
    expect(counts).toEqual({ mustFix: 2, check: 2, info: 1 });
    expect(items.every((i) => i.title && i.detail && i.fix.label && i.fix.path.startsWith('/finance/'))).toBe(true);
    // Decide opens that very bill, and a purchase nobody decided on is one to check even when the file agrees.
    const place = new URL(items[0]!.fix.path, 'http://x').searchParams;
    expect([place.get('tab'), place.get('month'), place.get('number')]).toEqual(['purchases', NOV, null]);
    const page = await list(t, `month=${NOV}&toCheck=true`);
    expect(page.items.find((i) => i.key === place.get('open'))).toMatchObject({ result: 'NOT_IN_FILE', needsCheck: true, ours: { number: 'W-1' } });
    expect(page.counts.toCheck).toBe(3);
  });

  it('(GST-REC-01) sales, purchase and HSN records add up to the month, line by line, and download as CSV', async () => {
    const t = await gstSchool();
    await mixedBill(t);
    await buy(t, { date: '2026-04-20', vendorBillNumber: 'R-1' });
    const records = <T>(type: string, query = '') => getOk<GstRecordsDTO<T>>(t, `/gst/records/${type}?month=2026-04${query}`);
    const sales = await records<GstSaleRecordDTO>('sales');
    expect(sales.items.map((r) => [r.kind, r.taxableValuePaise, r.taxPaise]).sort()).toEqual([['EXEMPT', money(5000), 0], ['TAXABLE', money(1000), money(50)]]);
    expect(sales.totals).toMatchObject({ taxableValuePaise: money(6000), taxPaise: money(50) });
    expect((await records<GstSaleRecordDTO>('sales', '&kind=TAXABLE&q=6203')).items).toMatchObject([{ hsnSac: '6203', document: 'Bill', gstin: DEMO_GSTIN }]);
    expect((await records<GstHsnRecordDTO>('hsn', '&kind=TAXABLE')).items).toMatchObject([{ hsnSac: '6203', unit: 'Sets', quantity: 1, taxableValuePaise: money(1000), cgstPaise: money(25) }]);
    expect((await records<GstPurchaseRecordDTO>('purchases', '&itcStatus=ELIGIBLE')).items).toMatchObject([{ billNumber: 'R-1', vendorGstin: VENDOR, claimPaise: money(180), result: 'NOT_IN_FILE', creditMonth: null, description: 'Paper', journalId: expect.any(String) as string, billMonth: '2026-04' }]);
    const csv = await t.accountant.agent.get(`${API}/finance/gst/records/purchases?month=2026-04&format=csv`).expect(200);
    expect(csv.text.split('\r\n')[1]).toContain('Claim,180.00,Not in the government file');
    expect(await FinanceAudit.countDocuments({ tenantId: t.tenantId, entityType: 'gst_records' })).toBe(1);
    await t.approver.agent.get(`${API}/finance/gst/records/sales?format=csv`).expect(403); // may look, may not download
    const template = await t.agent.get(`${API}/finance/gst/2b/template?month=${NOV}`).expect(200);
    await upload(t, `${template.text}${VENDOR},,T-1,2026-11-05,100,9,9,,,\r\n`).expect(201); // our own template is read back
  });

  it('(GST-SEC-02) another campus sees none of it, cannot upload for a shared number, and another school gets 404', async () => {
    const t = await gstSchool();
    const e = await buy(t);
    await upload(t, file([{ number: 'INV-007', value: 1000, cgst: 90 }, { number: 'N-1', value: 100, cgst: 9 }])).expect(201);
    const documentId = (await list(t)).items.find((i) => i.result === 'NOT_IN_BOOKS')!.government!.documentId;
    const lineId = e.taxLines[0]!.lineId;
    const mohali = t.accountant;
    expect((await list(mohali)).items.map((i) => i.result)).toEqual(['MATCHED']); // a bill in no campus's books is for someone who works for all of them
    expectError(await upload(mohali, file([{ number: 'Q', value: 100, cgst: 9 }], { month: '2026-10' }), { month: '2026-10' }), 403, 'GST_CAMPUS_ACCESS');
    expectError(await mohali.agent.get(`${API}/finance/gst/summary?month=${NOV}`), 403, 'GST_CAMPUS_ACCESS');
    expectError(await post(mohali, '/gst/matches', { action: 'NOT_OURS', documentId, reason: 'x' }), 404, 'NOT_FOUND');

    const chd = await staffWith(t, ['ACCOUNTANT'], { primaryLocationId: t.chd.locationId });
    expect((await list(chd)).items).toEqual([]);
    expect((await getOk<GstRecordsDTO<GstPurchaseRecordDTO>>(chd, `/gst/records/purchases?month=${NOV}`)).items).toEqual([]);
    expectError(await giveUp(chd, [lineId]), 404, 'NOT_FOUND');
    const own = created<GstRegistrationDTO>(await post(t, '/gst/registrations', { gstin: '04AAAAA0000A1ZA', startDate: '2026-04-01', locationIds: [t.chd.locationId] }));
    expectError(await mohali.agent.get(`${API}/finance/gst/purchases?registrationId=${own.registrationId}`), 404, 'NOT_FOUND');
    await upload(chd, file([{ number: 'INV-007', value: 1000, cgst: 90 }], { gstin: '04AAAAA0000A1ZA' })).expect(201); // its own number, so it may
    const added = await attention(chd, `?month=${NOV}`);
    expect(added.booksChecked).toBe(false); // the books are for the whole school
    expect(added.items.find((i) => i.key === 'NOT_IN_BOOKS')!.fix.path).toContain(`number=${own.registrationId}`); // with two numbers, a link says which
    expect(await only(chd)).toMatchObject({ result: 'NOT_IN_BOOKS' }); // the same bill number under another GST number is never matched

    const other = await gstSchool();
    expect((await list(other)).items).toEqual([]);
    expectError(await giveUp(other, [lineId]), 404, 'NOT_FOUND');
    expectError(await post(other, '/gst/matches', { action: 'NOT_OURS', documentId, reason: 'x' }), 404, 'NOT_FOUND');
    expectError(await other.agent.get(`${API}/finance/gst/purchases?registrationId=${own.registrationId}`), 404, 'NOT_FOUND');
    expect(await GstPurchaseMatch.countDocuments({ tenantId: { $in: [t.tenantId, other.tenantId] } })).toBe(0);
    await upload(t.cashier, file([])).expect(403); // a collector has no GST rights
  });

  it('(GST-2B-04) the uploaded file is kept in private storage and its key is never shown', async () => {
    const t = await gstSchool();
    const text = file([{ number: 'INV-007', value: 1000, cgst: 90 }]);
    const res = await upload(t, text).expect(201);
    const saved = await Gst2bImport.findOne({ tenantId: t.tenantId }).select('+fileKey').lean();
    expect((await privateStorage.read(saved!.fileKey))!.toString()).toBe(text);
    expect(JSON.stringify(res.body)).not.toContain(saved!.fileKey);
  });
});
