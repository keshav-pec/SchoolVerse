import { createHash } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import {
  GST_FILE_UNTESTED_NOTE, isApproved, MATCH_RESULTS, type ClaimShareDTO, type ClaimSuggestionDTO, type DecideMatchData, type GstFileDTO, type GstMonthQuery, type GstPurchaseDTO, type GstPurchaseLineDTO, type GstPurchaseListDTO, type GstPurchasesQuery, type GstReturnStatus, type GstUploadResultDTO, type ImportGstFileData, type MatchAction,
} from '@shared';
import { AppError } from '../../core/errors';
import { duplicateKeyFields } from '../../db/errors';
import { withTransaction } from '../../db/transaction';
import { toCsv } from '../../platform/identity/csv';
import { safeFileName, scanFile } from '../../platform/identity/file-checks';
import { privateStorage } from '../../platform/identity/private-storage';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { todayFor } from '../staff/status';
import { giveUpClaims, lockTaxLines, spreadCut } from '../finance/accounting/itc.service';
import { auditFinance, financeCtx, financeScope, inScope, monthRange, type FinanceCtx, type FinanceScope } from '../finance/core/context';
import { formatMoney, percentOf, proportion } from '../finance/core/money';
import { monthName, read2bFile, TEMPLATE_HEADER } from './file-2b';
import { claimAbove, compareBills, refOf, type ComparedBill, type OurBill } from './match';
import { Gst2bDocument, Gst2bImport, GstProfile, GstPurchaseMatch, GstReturn, type Gst2bDocumentDoc, type Gst2bImportDoc, type GstPurchaseMatchDoc } from './models';
import { assertWhole, gstNumberView, isUnder, type GstNumberView } from './month';
import { inwardLines, outwardLines, type GstInwardLine, type GstOutwardLine } from './sources';
import { claimLeft, sumHeads, totalOf } from './tax';

/**
 * Purchases next to the government's list: the file, the comparison, and what a person decides. Uploading a file never makes an expense, a
 * bill or a claim. The comparison itself is in `match.ts` and is worked out each time.
 */

const entity = (f: FinanceCtx) => ({ tenantId: f.tenantId, legalEntityId: f.legalEntityId });
export type Compared = ComparedBill<GstPurchaseMatchDoc>;

/** Every purchase of the school next to every government bill it has, in all months. */
export async function compareAll(f: FinanceCtx, db?: ClientSession): Promise<Compared[]> {
  const imports = await Gst2bImport.find({ ...entity(f), state: 'ACTIVE' }).session(db ?? null).select('_id').lean<{ _id: string }[]>();
  const [lines, rows, decisions] = await Promise.all([
    inwardLines(f, { locationIds: null }),
    Gst2bDocument.find({ tenantId: f.tenantId, importId: { $in: imports.map((i) => i._id) } }).session(db ?? null).sort({ date: 1, number: 1, _id: 1 }).lean<Gst2bDocumentDoc[]>(),
    GstPurchaseMatch.find(entity(f)).session(db ?? null).lean<GstPurchaseMatchDoc[]>(),
  ]);
  return compareBills(lines, rows, decisions);
}

/** Our bill is shown to someone who works for all its campuses. A bill that is only in the government file could be any campus's. */
export const canSee = (scope: FinanceScope, whole: boolean) => (b: Compared) => (b.ours ? b.ours.lines.every((l) => inScope(scope, l.locationId)) : whole);

/** The bills of one GST number that this person may see. */
export async function billsOf(v: GstNumberView): Promise<Compared[]> {
  const under = isUnder(v);
  return (await compareAll(v.f)).filter((b) => (b.gstin ? b.gstin === v.gstin : b.ours!.lines.some(under))).filter(canSee(v.scope, v.whole));
}

// ───────────────────────────────────────────────────────────── the government file

async function fileDTOs(f: FinanceCtx, rows: Gst2bImportDoc[]): Promise<GstFileDTO[]> {
  const names = await userNames(f, rows.map((r) => r.importedBy));
  return rows.map((r) => ({ importId: r._id, gstin: r.gstin, month: r.month, source: r.source, note: r.source === 'PORTAL_JSON' ? GST_FILE_UNTESTED_NOTE : null, fileName: r.fileName, rowCount: r.rowCount, uploadedByName: names.get(r.importedBy) ?? null, uploadedAt: r.createdAt.toISOString(), state: r.state }));
}
async function userNames(f: FinanceCtx, ids: string[]) {
  return new Map((await User.find({ tenantId: f.tenantId, _id: { $in: [...new Set(ids)] } }).select('fullName').lean<{ _id: string; fullName: string }[]>()).map((u) => [u._id, u.fullName]));
}
const activeFile = (v: Pick<GstNumberView, 'f' | 'gstin' | 'month'>) => Gst2bImport.findOne({ ...entity(v.f), gstin: v.gstin, month: v.month, state: 'ACTIVE' }).lean<Gst2bImportDoc>();
export async function fileOf(v: Pick<GstNumberView, 'f' | 'gstin' | 'month'>): Promise<GstFileDTO | null> {
  const row = await activeFile(v);
  return row ? (await fileDTOs(v.f, [row]))[0]! : null;
}

export async function listFiles(ctx: ServiceContext, query: { registrationId?: string | undefined }): Promise<GstFileDTO[]> {
  const v = await gstNumberView(ctx, query);
  return fileDTOs(v.f, await Gst2bImport.find({ ...entity(v.f), gstin: v.gstin }).sort({ month: -1, createdAt: -1 }).limit(100).lean<Gst2bImportDoc[]>());
}

/** An empty CSV with the GST number and month already filled in. */
export async function fileTemplate(ctx: ServiceContext, query: GstMonthQuery): Promise<{ name: string; csv: string }> {
  const v = await gstNumberView(ctx, query);
  return { name: `gstr-2b-${v.gstin}-${v.month}.csv`, csv: toCsv(['School GSTIN', v.gstin], [['Month', v.month], TEMPLATE_HEADER]) };
}

export async function importFile(ctx: ServiceContext, file: { buffer: Buffer; originalname?: string } | undefined, data: ImportGstFileData): Promise<GstUploadResultDTO> {
  if (!file || file.buffer.length === 0) throw AppError.validation({ file: 'Choose the file for this month.' });
  if (!(await scanFile(file.buffer)).clean) throw new AppError('FILE_REJECTED');
  const v = await gstNumberView(ctx, data);
  assertWhole(v);
  const { f, gstin, month, registration } = v;
  const { start, end } = monthRange(month);
  if (start > (await todayFor(ctx))) throw AppError.validation({ month: 'This month has not started yet.' });
  if (end < registration.startDate || (registration.endDate && start > registration.endDate)) throw AppError.validation({ month: `GST number ${gstin} was not running in ${monthName(month)}.` });

  const { source, rows } = read2bFile(file.buffer, { gstin, month });
  const fileHash = createHash('sha256').update(file.buffer).digest('hex');
  const before = await activeFile(v);
  if (before?.fileHash === fileHash) throw new AppError('GST_FILE_ALREADY_IMPORTED', `This file is already uploaded for ${monthName(month)}. Nothing changed.`, { importId: before._id });
  const exists = () => new AppError('GST_FILE_EXISTS', `There is already a government file for ${monthName(month)}. Replace it?`, before ? { importId: before._id } : undefined);
  if (before) {
    const used = await GstReturn.findOne({ ...entity(f), gstin, month, type: 'GSTR3B' }).select('status').lean<{ status: GstReturnStatus }>();
    if (used && isApproved(used.status)) throw new AppError('GST_RETURN_LOCKED', `GSTR-3B for ${monthName(month)} was already approved with this file, so the file can't be replaced.`);
    if (!data.replace) throw exists();
  }

  const fileKey = await privateStorage.put(file.buffer, { folder: 'finance' });
  try {
    const doc = await withTransaction(async (db) => {
      const base = { tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId };
      if (before) {
        const replaced = await Gst2bImport.updateOne({ _id: before._id, tenantId: f.tenantId, state: 'ACTIVE' }, { $set: { state: 'REPLACED', replacedBy: ctx.userId } }, { session: db });
        if (replaced.modifiedCount !== 1) throw new AppError('CONFLICT', 'Someone else just replaced this file. Open the page again.');
      }
      const [created] = await Gst2bImport.create([{ ...base, gstin, month, source, fileName: safeFileName(file.originalname ?? 'gstr-2b.csv').slice(0, 120), fileHash, fileKey, rowCount: rows.length, importedBy: ctx.userId }], { session: db });
      await Gst2bDocument.create(rows.map(({ row: _row, ...bill }) => ({ ...base, ...bill, importId: created!._id, gstin, month })), { session: db, ordered: true });
      await auditFinance(f, db, { action: before ? 'gst_2b.replaced' : 'gst_2b.imported', entityType: 'gst_2b_import', entityId: created!._id, before: before ? { importId: before._id, rows: before.rowCount } : null, after: { gstin, month, source, rows: rows.length } });
      return created!.toObject() as Gst2bImportDoc;
    });
    const bills = (await billsOf(v)).filter((b) => b.month === month);
    return { file: (await fileDTOs(f, [doc]))[0]!, counts: countsOf(bills) };
  } catch (err) {
    await privateStorage.remove(fileKey);
    if (duplicateKeyFields(err)) throw exists();
    throw err;
  }
}

// ───────────────────────────────────────────────────────────── how much of the GST to claim

/** How much of the month's sales had GST. A purchase used for everything the school does can usually be claimed in that share. */
export function shareOf(month: string, sales: GstOutwardLine[]): ClaimShareDTO {
  const sum = (want: (l: GstOutwardLine) => boolean) => Math.max(0, sales.filter(want).reduce((s, l) => s + l.sign * l.taxableValuePaise, 0));
  const taxablePaise = sum((l) => l.kind === 'TAXABLE');
  const allPaise = taxablePaise + sum((l) => l.kind === 'EXEMPT' || l.kind === 'NIL_RATED');
  const shareBps = allPaise > 0 ? proportion(10_000, taxablePaise, allPaise) : null;
  return { month, taxablePaise, allPaise, shareBps, sum: shareBps === null ? `Nothing was sold in ${monthName(month)}, so there is no share to suggest.` : `${formatMoney(taxablePaise)} of the ${formatMoney(allPaise)} sold in ${monthName(month)} had GST. That is ${shareBps / 100}%.` };
}

const cannotClaim = (l: GstInwardLine) => (!l.gstin ? 'The school had no GST number for this campus on that date.' : !l.vendorGstin ? 'The vendor has no GST number.' : !l.vendorBillNumber ? 'The number on the vendor\'s bill is missing.' : null);

interface Hints { exemptOnly: boolean; /** The vendor's last decision made by a person. */ last: Map<string, GstInwardLine>; share: ClaimShareDTO }
/** A starting point only: a person always confirms. */
function suggest(l: GstInwardLine, h: Hints): ClaimSuggestionDTO | null {
  const no = (reason: string): ClaimSuggestionDTO => ({ decision: 'NOT_ELIGIBLE', claimPaise: null, reason });
  const part = (reason: string): ClaimSuggestionDTO | null => {
    if (h.share.shareBps === null) return null;
    if (h.share.shareBps === 0) return no(`${h.share.sum} So there is nothing to claim.`);
    if (h.share.shareBps === 10_000) return { decision: 'ELIGIBLE', claimPaise: null, reason: h.share.sum };
    return { decision: 'PARTIAL', claimPaise: percentOf(l.taxPaise, h.share.shareBps), reason: `${reason}${h.share.sum}` };
  };
  const problem = cannotClaim(l);
  if (problem) return no(problem);
  if (h.exemptOnly) return no('The school sells only exempt education, so GST on purchases can\'t be claimed.');
  const last = l.vendorId ? h.last.get(l.vendorId) : undefined;
  if (last?.itcStatus === 'PARTIAL') return part('A part was claimed the last time you bought from this vendor. ');
  if (last) return { decision: totalOf(claimLeft(last)) > 0 ? 'ELIGIBLE' : 'NOT_ELIGIBLE', claimPaise: null, reason: `The same as the last time you bought from ${last.vendorName ?? 'this vendor'}.` };
  if (l.categoryDefault === 'ELIGIBLE') return { decision: 'ELIGIBLE', claimPaise: null, reason: 'This expense category usually claims its GST.' };
  return part('If the whole school uses this: ');
}

// ───────────────────────────────────────────────────────────── the list

/** Something for a person to do: the bill does not agree with the file, or nobody has said whether to claim its GST. */
const toLookAt = (b: Compared) => b.needsCheck || (b.ours?.lines.some((l) => l.itcStatus === 'NEEDS_REVIEW') ?? false);

export function countsOf(bills: Compared[]): GstPurchaseListDTO['counts'] {
  const results = Object.fromEntries(MATCH_RESULTS.map((r) => [r, bills.filter((b) => b.result === r).length])) as Record<(typeof MATCH_RESULTS)[number], number>;
  return { ...results, all: bills.length, toCheck: bills.filter(toLookAt).length };
}

export function messageOf(b: Compared): string {
  const undecided = b.credit.state === 'NOT_DECIDED' ? ' Decide whether to claim its GST.' : '';
  switch (b.result) {
    case 'MATCHED':
      if (!b.theirs!.creditAllowed && b.credit.state === 'WAITING') return `In the government file, but its credit can't be used. ${b.theirs!.creditNote ?? ''}`.trim();
      return `In the government file.${undecided || (b.credit.state === 'WAITING' ? ' The purchase is not approved yet.' : '')}`;
    case 'DIFFERENT':
      return `Our bill has ${formatMoney(b.ours!.taxPaise)} GST, the government file has ${formatMoney(b.theirs!.taxPaise)}.${b.decision?.action === 'ACCEPT_DIFFERENCE' ? ' The difference was accepted.' : ''}${undecided}`;
    case 'NOT_IN_FILE':
      return b.credit.state === 'WAITING' ? 'The vendor has not reported this bill yet. The claim waits, and is used in the month the bill appears.' : `The vendor has not reported this bill yet.${undecided || ' Nothing is claimed on it.'}`;
    case 'NO_DETAILS':
      return `This can't be looked for in the government file. ${cannotClaim(b.ours!.lines[0]!) ?? ''}${undecided}`.trim();
    default:
      if (b.decision?.action === 'NOT_OURS') return b.theirs!.type === 'CREDIT_NOTE' ? 'This credit note was checked. Nothing more to do.' : 'You said this bill is not the school\'s.';
      if (b.possible) return `This looks like ${b.possible.ours.lines[0]!.sourceNumber}. Is it the same bill?`;
      return b.theirs!.type === 'CREDIT_NOTE' ? 'The vendor gave a credit note, but it is not in our books.' : 'The vendor reported this bill, but it is not in our books. Add it, or say it is not the school\'s.';
  }
}

const lineDTO = (l: GstInwardLine, hints: Hints): GstPurchaseLineDTO => ({
  lineId: l.lineId, sourceType: l.sourceType, sourceId: l.sourceId, sourceNumber: l.sourceNumber, date: l.date, taxableValuePaise: l.taxableValuePaise, rateBps: l.rateBps, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise, taxPaise: l.taxPaise,
  itcStatus: l.itcStatus, claimPaise: totalOf(claimLeft(l)), givenUpPaise: totalOf(sumHeads(l.giveUps)), decisionReason: l.decisionReason, posted: l.posted, cannotClaim: cannotClaim(l), suggestion: l.itcStatus === 'NEEDS_REVIEW' ? suggest(l, hints) : null,
});
const side = (b: OurBill | NonNullable<Compared['theirs']>) => ({ number: b.number, date: b.date, taxableValuePaise: b.taxableValuePaise, cgstPaise: b.cgstPaise, sgstPaise: b.sgstPaise, igstPaise: b.igstPaise, taxPaise: b.taxPaise });

async function billDTOs(v: GstNumberView, bills: Compared[], share: ClaimShareDTO): Promise<GstPurchaseDTO[]> {
  const [names, profile, all] = await Promise.all([userNames(v.f, bills.flatMap((b) => (b.decision ? [b.decision.decidedBy] : []))), GstProfile.findOne(entity(v.f)).select('sells').lean<{ sells: string | null }>(), inwardLines(v.f, { locationIds: null })]);
  const last = new Map(all.filter((l) => l.vendorId && l.decidedByPerson && l.itcStatus !== 'NEEDS_REVIEW').map((l) => [l.vendorId!, l]));
  const hints: Hints = { exemptOnly: profile?.sells === 'EXEMPT_ONLY', last, share };
  return bills.map((b) => {
    const p = b.possible?.ours;
    return {
      key: b.key, month: b.month, result: b.result, needsCheck: toLookAt(b), message: messageOf(b), vendorGstin: b.theirs?.vendorGstin ?? b.ours!.vendorGstin, vendorName: b.ours?.vendorName ?? b.theirs?.vendorName ?? null,
      ours: b.ours ? { ...side(b.ours), lines: b.ours.lines.map((l) => lineDTO(l, hints)) } : null,
      government: b.theirs ? { ...side(b.theirs), documentId: b.theirs.documentId, type: b.theirs.type, month: b.theirs.month, creditAllowed: b.theirs.creditAllowed, creditNote: b.theirs.creditNote } : null,
      differencePaise: b.differencePaise,
      possible: p ? { sourceType: p.lines[0]!.sourceType, sourceId: p.lines[0]!.sourceId, sourceNumber: p.lines[0]!.sourceNumber, billNumber: p.number, date: p.date, taxPaise: p.taxPaise, why: b.possible!.why } : null,
      decision: b.decision ? { matchId: b.decision._id, action: b.decision.action, reason: b.decision.reason, decidedByName: names.get(b.decision.decidedBy) ?? null, decidedAt: b.decision.createdAt.toISOString() } : null,
      credit: { ...b.credit, totalPaise: totalOf(b.credit) },
    };
  });
}

/** The month's sales under one GST number. Null `locationIds`: the share is about the whole number, not one campus. */
export async function salesOf(v: GstNumberView, range: { from?: string; to?: string; taxedOnly?: boolean; madeAfter?: Date }, locationIds: string[] | null = null): Promise<GstOutwardLine[]> {
  return (await outwardLines(v.f, { ...range, locationIds })).filter(isUnder(v)).map((l) => (l.kind ? l : { ...l, kind: v.book.codes.get(l.taxCodeId ?? '')?.category ?? 'OUT_OF_SCOPE', hsnSac: v.book.codes.get(l.taxCodeId ?? '')?.hsnSac ?? null }));
}

export async function listPurchases(ctx: ServiceContext, query: GstPurchasesQuery): Promise<GstPurchaseListDTO> {
  const v = await gstNumberView(ctx, query);
  const { start, end } = monthRange(v.month);
  const [all, file, sales] = await Promise.all([billsOf(v), fileOf(v), salesOf(v, { from: start, to: end })]);
  const mine = all.filter((b) => b.month === v.month);
  const q = query.q?.toLowerCase();
  const found = mine
    .filter((b) => (!query.result || b.result === query.result) && (query.toCheck === undefined || toLookAt(b) === query.toCheck))
    .filter((b) => !q || [b.ours?.vendorName, b.theirs?.vendorName, b.ours?.vendorGstin, b.theirs?.vendorGstin, b.ours?.number, b.theirs?.number, ...(b.ours?.lines.map((l) => l.sourceNumber) ?? [])].some((t) => t?.toLowerCase().includes(q)))
    .sort((a, b) => Number(toLookAt(b)) - Number(toLookAt(a)) || (a.ours ?? a.theirs)!.date.localeCompare((b.ours ?? b.theirs)!.date) || a.key.localeCompare(b.key));
  const share = shareOf(v.month, sales);
  return { registrationId: v.registration._id, gstin: v.gstin, month: v.month, file, counts: countsOf(mine), share, items: await billDTOs(v, found, share) };
}

// ───────────────────────────────────────────────────────────── what a person decides

export async function decideMatch(ctx: ServiceContext, data: DecideMatchData): Promise<{ matchId: string; movedToCostPaise: number }> {
  const doc = await Gst2bDocument.findOne({ _id: data.documentId, tenantId: ctx.tenantId }).lean<Gst2bDocumentDoc>();
  const f = await financeCtx(ctx);
  const scope = await financeScope(ctx);
  const missing = () => AppError.notFound('Bill not found.');
  if (!doc) throw missing();
  const { whole } = await gstNumberView(ctx, { gstin: doc.gstin, month: doc.month });

  return withTransaction(async (db) => {
    const all = await compareAll(f, db);
    const bill = all.find((b) => b.theirs?.documentId === data.documentId);
    if (!bill?.theirs || !canSee(scope, whole)(bill)) throw missing();
    const wrong = (message: string) => new AppError('CONFLICT', message);
    const ref = data.purchase ? refOf(data.purchase) : null;
    let moved = 0;
    let amounts: { ourTaxPaise: number; theirTaxPaise: number } | null = null;

    if (data.action === 'ACCEPT_DIFFERENCE') {
      if (bill.result !== 'DIFFERENT') throw wrong('The amounts of this bill do not differ now. Open the page again.');
      amounts = { ourTaxPaise: bill.ours!.taxPaise, theirTaxPaise: bill.theirs.taxPaise };
      // The school may not claim more than the vendor reported, so the extra goes to the cost with it.
      const over = claimAbove(bill.ours!, bill.theirs);
      if (totalOf(over) > 0) {
        const lines = await lockTaxLines(f, db, bill.ours!.lines.map((l) => l.lineId));
        moved = (await giveUpClaims(f, db, spreadCut(lines, over), data.reason!)).taxPaise;
      }
    } else if (bill.result !== 'NOT_IN_BOOKS') throw wrong('This bill is already matched with a purchase. Open the page again.');

    if (ref) {
      const purchase = all.find((b) => b.ours?.refs.includes(ref))?.ours;
      if (!purchase || purchase.gstin !== bill.gstin || !purchase.lines.every((l) => inScope(scope, l.locationId))) throw AppError.notFound('Purchase not found.');
      if (all.some((b) => b.theirs && b.ours === purchase)) throw wrong('That purchase is already matched with another bill.');
      if (data.action === 'SAME_BILL' && purchase.vendorGstin !== bill.theirs.vendorGstin && !bill.possible?.ours.refs.includes(ref)) throw wrong('That purchase is from another vendor.');
    }
    const decisionKey = [data.action, bill.theirs.docKey, ...(data.action === 'NOT_SAME_BILL' ? [ref] : [])].join('>');
    // The newest answer wins: "same bill" after "not the same" or "not ours", and the other way round.
    const against: MatchAction[] = data.action === 'SAME_BILL' ? ['NOT_OURS', 'NOT_SAME_BILL'] : data.action === 'NOT_OURS' ? ['SAME_BILL'] : [];
    if (against.length) await GstPurchaseMatch.deleteMany({ ...entity(f), docKey: bill.theirs.docKey, action: { $in: against }, ...(ref ? { purchaseRef: { $in: [ref, null] } } : {}) }, { session: db });
    const row = await GstPurchaseMatch.findOneAndUpdate(
      { ...entity(f), decisionKey },
      { $set: { schoolId: f.schoolId, docKey: bill.theirs.docKey, action: data.action, purchaseRef: ref, gstin: bill.theirs.gstin, reason: data.reason ?? null, ourTaxPaise: amounts?.ourTaxPaise ?? null, theirTaxPaise: amounts?.theirTaxPaise ?? null, decidedBy: ctx.userId } },
      { upsert: true, returnDocument: 'after', session: db },
    ).lean<GstPurchaseMatchDoc>();
    await auditFinance(f, db, { action: 'gst_match.decided', entityType: 'gst_purchase_match', entityId: row!._id, after: { decision: data.action, bill: bill.theirs.number, vendorGstin: bill.theirs.vendorGstin, purchase: ref, reason: data.reason ?? null, movedToCostPaise: moved } });
    return { matchId: row!._id, movedToCostPaise: moved };
  });
}

/** Takes a decision back. GST that was moved to the cost with it stays there: the books are never quietly changed. */
export async function undoMatch(ctx: ServiceContext, id: string): Promise<{ matchId: string }> {
  const f = await financeCtx(ctx);
  const row = await GstPurchaseMatch.findOne({ _id: id, ...entity(f) }).lean<GstPurchaseMatchDoc>();
  const missing = () => AppError.notFound('Decision not found.');
  if (!row) throw missing();
  const { scope, whole } = await gstNumberView(ctx, { gstin: row.gstin });
  const bill = (await compareAll(f)).find((b) => b.theirs?.docKey === row.docKey);
  if (bill ? !canSee(scope, whole)(bill) : !whole) throw missing();
  await withTransaction(async (db) => {
    await GstPurchaseMatch.deleteOne({ _id: id, tenantId: f.tenantId }, { session: db });
    await auditFinance(f, db, { action: 'gst_match.undone', entityType: 'gst_purchase_match', entityId: id, before: { decision: row.action, purchase: row.purchaseRef, reason: row.reason } });
  });
  return { matchId: id };
}

/** Give Up This Claim. Pressing it twice gives the same answer and posts nothing new. */
export async function giveUp(ctx: ServiceContext, data: { lineIds: string[]; reason: string }): Promise<{ lines: number; taxPaise: number }> {
  const f = await financeCtx(ctx);
  const scope = await financeScope(ctx);
  return withTransaction(async (db) => {
    const lines = await lockTaxLines(f, db, data.lineIds);
    if (lines.length !== new Set(data.lineIds).size || lines.some((l) => !inScope(scope, l.locationId))) throw AppError.notFound('Purchase not found.');
    const undecided = lines.find((l) => l.itcStatus === 'NEEDS_REVIEW');
    if (undecided) throw new AppError('CONFLICT', `Nothing is claimed on ${undecided.sourceNumber} yet. Choose Don't Claim instead.`);
    return giveUpClaims(f, db, lines.map((line) => ({ line })), data.reason);
  });
}
