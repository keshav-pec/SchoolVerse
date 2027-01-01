import type { ClientSession } from 'mongoose';
import {
  GST_DUE_DAYS, GST_DUE_SOON_DAYS, GST_RETURN_TYPE_LABELS, GST_RETURN_TYPES, isApproved, isReported, MAX_DOCUMENT_BYTES, plural, type GstAgreementDTO, type GstAttentionItemDTO, type GstDueDateData, type Gstr1Figures, type Gstr3bFigures, type GstReturnBriefDTO, type GstReturnDTO, type GstReturnLinesDTO,
  type GstReturnLinesQuery, type GstReturnMonthDTO, type GstReturnsDTO, type GstReturnType, type PayGstReturnData, type PrepareGstReturnData, type RecordGstFilingData,
} from '@shared';
import { daysBetween } from '../../core/dates';
import { AppError } from '../../core/errors';
import { zipFiles } from '../../core/zip';
import { duplicateKeyFields } from '../../db/errors';
import { withTransaction } from '../../db/transaction';
import { toCsv } from '../../platform/identity/csv';
import { safeFileName, scanFile, sniffDocumentType } from '../../platform/identity/file-checks';
import { privateStorage } from '../../platform/identity/private-storage';
import { can, type ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { addMonths, auditFinance, financeCtx, monthKeyOf, monthRange, periodFor, type FinanceScope } from '../finance/core/context';
import { ApprovalPolicy, type ApprovalPolicyDoc } from '../finance/core/models';
import { formatMoney } from '../finance/core/money';
import { todayFor } from '../staff/status';
import { booksAndBills, booksDiffer, gstCheck, gstPath } from './attention.service';
import { loadGstBook } from './determine';
import { dayName, monthName } from './file-2b';
import { gstr1File } from './gstr1-file';
import { GstReportedRecord, GstReturn, GstReturnLine, GstReturnVersion, type GstReturnDoc, type GstReturnVersionDoc, type ReturnLine } from './models';
import { assertWhole, gstNumberView, openNumbers, type GstNumberView } from './month';
import { manualTaxPaid, payReturn } from './payments.service';
import { billsOf } from './purchases.service';
import { gstr1Sheet, gstr3bSheet, linesSheet } from './return-files';
import { entityOf, filesMonthly, loadReturnBook, numbersNow, returnMonths, returnOf, versionLines, versionOf, type ReturnBook } from './return-numbers';
import { changesBetween, isNil, totalsOf } from './returns';
import { inwardLines, outwardLines } from './sources';
import { HEADS, totalOf } from './tax';

/**
 * The life of a GST return: prepare, approve (a second person), download, record the filing, check the proof (a second person), pay.
 *
 * Nothing is sent to the government from here. "Filed" is only reached with an acknowledgement number and its file, after somebody else
 * looked at them. The numbers come from `return-numbers.ts`; from the approval on they are read from a version that never changes.
 */

const nameOf = (type: GstReturnType, month: string) => `${GST_RETURN_TYPE_LABELS[type]} for ${monthName(month)}`;
const POLICY = 'GST_RETURN';

// ───────────────────────────────────────────────────────────── due dates

const usualDueDate = (type: GstReturnType, month: string) => `${addMonths(month, 1)}-${String(GST_DUE_DAYS.find((r) => r.fromMonth <= month)!.days[type]).padStart(2, '0')}`;
export const dueDateOf = (type: GstReturnType, month: string, row: Pick<GstReturnDoc, 'dueDate'> | null) => row?.dueDate ?? usualDueDate(type, month);
const timingOf = (row: GstReturnDoc | null, dueDate: string, today: string) => (row && isReported(row.status) ? 'DONE' : today > dueDate ? 'LATE' : daysBetween(today, dueDate) <= GST_DUE_SOON_DAYS ? 'DUE_SOON' : 'NOT_DUE');

// ───────────────────────────────────────────────────────────── one return, as it is now

interface ReturnState {
  type: GstReturnType;
  month: string;
  row: GstReturnDoc | null;
  /** The approved version, while the records still say the same (or the return is filed, or its tax is paid). */
  version: GstReturnVersionDoc | null;
  lines: ReturnLine[];
  figures: Gstr1Figures | Gstr3bFigures;
  fingerprint: string;
  changed: GstReturnDTO['changed'];
}

async function stateOf(b: ReturnBook, type: GstReturnType, month: string): Promise<ReturnState> {
  const row = returnOf(b, type, month);
  const version = row && isApproved(row.status) ? versionOf(b, row) : null;
  const frozen = version ? await versionLines(b.v, version._id) : [];
  const asApproved = version && { type, month, row, version, lines: frozen, figures: version.figures, fingerprint: version.fingerprint, changed: null };
  if (asApproved && isReported(row!.status)) return asApproved;
  const now = await numbersNow(b, type, month);
  if (asApproved && now.fingerprint === version!.fingerprint) return asApproved;
  // The tax was paid on the approved numbers, so they are the ones to file.
  if (asApproved && row!.payment) return { ...asApproved, changed: changesBetween(type, frozen, now.lines) };
  return { type, month, row, version: null, lines: now.lines, figures: (now.gstr1 ?? now.gstr3b)!, fingerprint: now.fingerprint, changed: version ? changesBetween(type, frozen, now.lines) : null };
}

/** A GST number, a month and a type that really has a return. */
async function openReturn(ctx: ServiceContext, type: GstReturnType, query: { month: string; registrationId?: string | undefined; gstin?: string | undefined }): Promise<ReturnBook> {
  const v = await gstNumberView(ctx, query);
  assertWhole(v);
  const b = await loadReturnBook(v);
  const no = (message: string) => new AppError('GST_RETURN_NOT_DUE', message);
  if (!filesMonthly(b)) throw no('This GST number files quarterly. SchoolVerse can prepare monthly returns only.');
  if (query.month >= monthKeyOf(b.today)) throw no(`${monthName(query.month)} has not ended yet. Its returns are made after the last day of the month.`);
  if (query.month < b.first) throw no(`Returns are made here from ${monthName(b.first)}. Earlier ones were filed without SchoolVerse.`);
  if (!returnMonths(b).includes(query.month)) throw no(`GST number ${v.gstin} was not running in ${monthName(query.month)}.`);
  return b;
}
async function openById(ctx: ServiceContext, id: string): Promise<{ b: ReturnBook; row: GstReturnDoc; s: ReturnState }> {
  const f = await financeCtx(ctx);
  const found = await GstReturn.findOne({ _id: id, tenantId: f.tenantId, legalEntityId: f.legalEntityId }).lean<GstReturnDoc>();
  if (!found) throw AppError.notFound('GST return not found.');
  const b = await openReturn(ctx, found.type, found);
  const s = await stateOf(b, found.type, found.month);
  return { b, row: s.row!, s };
}

// ───────────────────────────────────────────────────────────── what stops an approval

/** Returns are filed in order: last month's first, and GSTR-1 before the GSTR-3B that takes its sales from it. */
async function waitsFor(b: ReturnBook, type: GstReturnType, month: string): Promise<string | null> {
  for (const m of returnMonths(b).filter((x) => x < month)) {
    for (const t of ['GSTR1', 'GSTR3B'] as const) {
      const r = returnOf(b, t, m);
      if (!r || !isReported(r.status)) return `${nameOf(t, m)} has to be filed first.`;
    }
  }
  if (type === 'GSTR1') return null;
  const sales = await stateOf(b, 'GSTR1', month);
  return sales.version ? null : `${nameOf('GSTR1', month)} has to be approved first.`;
}

/** Only what belongs to this return. A missing code is asked about only when something was sold with it. */
async function problemsOf(b: ReturnBook, s: ReturnState): Promise<GstAttentionItemDTO[]> {
  const { f, book, scope } = b.v;
  const bare = s.type === 'GSTR1' ? s.lines.filter((l) => l.kind === 'TAXABLE' && !l.hsnSac) : [];
  const names = [...new Set(bare.map((l) => l.description))];
  const noCode: GstAttentionItemDTO[] = bare.length === 0 ? [] : [{
    id: 'hsn', key: 'HSN_MISSING', level: 'MUST_FIX', month: s.month, registrationId: null, title: `${plural(bare.length, 'sale')} with GST ${bare.length === 1 ? 'has' : 'have'} no HSN or SAC code`, detail: `${names.slice(0, 3).join(', ')}. The GST return needs this code for everything that has GST.`, taxPaise: totalsOf(bare).taxPaise, fix: { label: 'Add The Code', path: gstPath({ tab: 'settings' }) },
  }];
  // Everything is checked, whoever asks, so that two people never see different answers about one return.
  const [items, open] = await Promise.all([gstCheck(f, { scope: { all: true, locationIds: [] }, month: s.month, number: b.v }), openNumbers(f, book, scope, b.today)]);
  const mine = items.items.filter((i) => i.month === s.month && i.level !== 'INFO' && i.key !== 'HSN_MISSING' && (s.type === 'GSTR3B' || i.id.startsWith('books:sales')));
  return [...noCode, ...mine.map((i) => (i.key === 'BOOKS_DIFFER' && !open.all ? { ...i, detail: `${monthName(s.month)}. The books are kept for the whole school, so ask someone who works for every campus.`, taxPaise: null } : i))];
}

/** Bills = books = return. The books are for the whole school, so only someone who can open all of it sees them. */
async function agreementOf(b: ReturnBook, s: ReturnState): Promise<GstAgreementDTO[]> {
  const { f, book, scope } = b.v;
  if (!(await openNumbers(f, book, scope, b.today)).all) return [];
  const { start, end } = monthRange(s.month);
  const [outward, inward] = await Promise.all([outwardLines(f, { from: start, to: end, locationIds: null, taxedOnly: true }), inwardLines(f, { from: start, to: end, locationIds: null })]);
  const { books, bills } = await booksAndBills(f, outward, inward);
  const row = (side: GstAgreementDTO['side'], key: 'sales' | 'purchases', lines: ReturnLine[]): GstAgreementDTO => {
    const [ours, theirs] = [bills[key].get(s.month), books[key].get(s.month)];
    const sum = (rows: ReturnLine[]) => rows.reduce((t, l) => t + (l.part === 'TAKEN_BACK' ? -l.taxPaise : l.taxPaise), 0);
    return { side, billsPaise: ours ? totalOf(ours) : 0, booksPaise: theirs ? totalOf(theirs) : 0, returnPaise: sum(lines), earlierPaise: sum(lines.filter((l) => l.earlier)), agrees: !booksDiffer({ books, bills }, key, s.month) };
  };
  const sales = row('SALES', 'sales', s.lines.filter((l) => l.part === 'SALE'));
  return s.type === 'GSTR1' ? [sales] : [sales, row('CREDIT', 'purchases', s.lines.filter((l) => l.part !== 'SALE'))];
}

// ───────────────────────────────────────────────────────────── what a person sees

/** A school with one admin can switch this off (Finance Settings, Approvals). */
async function needsSecondPerson(v: Pick<GstNumberView, 'f'>): Promise<boolean> {
  return (await ApprovalPolicy.findOne({ ...entityOf(v), action: POLICY }).lean<ApprovalPolicyDoc>())?.needsDifferentApprover ?? true;
}

const userNames = async (b: Pick<ReturnBook, 'v'>, ids: (string | null | undefined)[]) =>
  new Map((await User.find({ tenantId: b.v.f.tenantId, _id: { $in: [...new Set(ids.filter((x): x is string => !!x))] } }).select('fullName').lean<{ _id: string; fullName: string }[]>()).map((u) => [u._id, u.fullName]));

const portalOf = (row: GstReturnDoc, figures: ReturnState['figures']) => {
  const p = row.filing?.portal;
  if (!p) return null;
  const ours = 'taxable' in figures ? figures.taxable : figures.toPay;
  return { cgstPaise: p.cgstPaise, sgstPaise: p.sgstPaise, igstPaise: p.igstPaise, totalPaise: totalOf(p), differencePaise: totalOf(p) - totalOf(ours), reason: p.reason };
};
/** What GSTR-3B has to pay from the bank: the portal's amounts when they were not ours. */
const cashOf = (row: GstReturnDoc, figures: Gstr3bFigures) => row.filing?.portal ?? figures.toPay;
const isPaid = (row: GstReturnDoc, figures: Gstr3bFigures, byHand: boolean) => row.payment !== null || byHand || (totalOf(cashOf(row, figures)) === 0 && figures.used.length === 0);

function messageFor(s: ReturnState, nil: boolean, names: Map<string, string>, paid: boolean): string {
  const { row, type, month } = s;
  const nothing = nil ? 'Nothing to report. File a nil return. ' : '';
  if (s.changed) return row!.payment ? 'Numbers changed since approval, but the tax is already paid. File the approved numbers: the change goes into the next return.' : 'Numbers changed since approval. Prepare the return again, so it can be approved again.';
  switch (row?.status) {
    case undefined: case 'NOT_STARTED': return nil ? `Nothing to report for ${monthName(month)}: file a nil return. Prepare it first.` : 'Check the numbers, then prepare the return.';
    case 'DRAFT': return row!.fingerprint === s.fingerprint ? `${nothing}Waiting for someone other than ${names.get(row!.preparedBy!) ?? 'the person who prepared it'} to approve it.` : 'The numbers changed after it was prepared. Prepare it again.';
    case 'APPROVED': return `${nothing}Approved, but not filed yet. Download the file and use it on the GST portal.`;
    case 'DOWNLOADED': return row!.filing?.sentBackReason ? `The proof was sent back: ${row!.filing.sentBackReason} Record the filing again.` : 'The file is downloaded, but the return is not filed yet. File it on the GST portal, then record the acknowledgement number.';
    case 'PROOF_CHECK': return 'Waiting for a second person to check the acknowledgement.';
    default: return `Filed on ${dayName(row!.filing!.filedOn)}.${type === 'GSTR3B' && !paid ? ` ${formatMoney(totalOf(cashOf(row!, s.figures as Gstr3bFigures)))} is not recorded as paid yet.` : ''}`;
  }
}

async function viewOf(ctx: ServiceContext, b: ReturnBook, s: ReturnState): Promise<GstReturnDTO> {
  const { v } = b;
  const { row, type, month } = s;
  const reported = row !== null && isReported(row.status);
  const ready = s.version !== null; // approved, and still the same
  const [problems, waits, agreement, names, byHand, second] = await Promise.all([
    ready ? [] : problemsOf(b, s), ready ? null : waitsFor(b, type, month), agreementOf(b, s),
    userNames(b, [row?.preparedBy, row?.approvedBy, row?.filing?.recordedBy, row?.filing?.confirmedBy, row?.payment?.recordedBy]), type === 'GSTR3B' ? manualTaxPaid(v.f, month) : false, needsSecondPerson(v),
  ]);
  const may = (first: string | null | undefined) => can(ctx, 'finance:gst:approve') && !!first && (first !== ctx.userId || !second);
  const dueDate = dueDateOf(type, month, row);
  const nil = isNil(type, s.lines);
  const paid = type === 'GSTR3B' && row !== null && isApproved(row.status) && isPaid(row, s.figures as Gstr3bFigures, byHand);
  const n = s.figures;
  return {
    returnId: row?._id ?? null, registrationId: v.registration._id, gstin: v.gstin, type, month, status: row?.status ?? 'NOT_STARTED',
    dueDate, dueDateReason: row?.dueDate ? row.dueDateReason : null, timing: timingOf(row, dueDate, b.today), nil, message: messageFor(s, nil, names, paid),
    gstr1: type === 'GSTR1' ? (n as Gstr1Figures) : null, gstr3b: type === 'GSTR3B' ? (n as Gstr3bFigures) : null, recordCount: s.lines.length, fingerprint: s.fingerprint, versionNo: s.version?.versionNo ?? null,
    prepared: row?.preparedAt ? { byName: names.get(row.preparedBy!) ?? null, at: row.preparedAt.toISOString(), current: row.fingerprint === s.fingerprint } : null,
    approved: row && isApproved(row.status) ? { byName: names.get(row.approvedBy!) ?? null, at: row.approvedAt!.toISOString() } : null,
    changed: s.changed, waitsFor: waits, problems,
    accepted: s.version ? s.version.accepted.map(({ title, reason }) => ({ title, reason })) : row?.checksReason ? problems.filter((p) => p.level === 'CHECK' && row.acceptedIds.includes(p.id)).map((p) => ({ title: p.title, reason: row.checksReason! })) : [],
    agreement,
    filing: row?.filing ? {
      arn: row.filing.arn, filedOn: row.filing.filedOn, proofName: row.filing.proofName, recordedByName: names.get(row.filing.recordedBy) ?? null, recordedAt: new Date(row.filing.recordedAt).toISOString(),
      confirmedByName: names.get(row.filing.confirmedBy ?? '') ?? null, confirmedAt: row.filing.confirmedAt ? new Date(row.filing.confirmedAt).toISOString() : null, portal: reported ? portalOf(row, n) : null, sentBackReason: row.filing.sentBackReason,
    } : null,
    payment: row?.payment ? { ...row.payment, recordedByName: names.get(row.payment.recordedBy) ?? null } : null, paid,
    you: { mayApprove: row?.status === 'DRAFT' && may(row.preparedBy), mayCheckProof: row?.status === 'PROOF_CHECK' && may(row.filing?.recordedBy) },
  };
}

/** After a change, everything is read again, so the answer is what is saved. */
const answer = async (ctx: ServiceContext, v: GstNumberView, type: GstReturnType, month: string) => {
  const b = await loadReturnBook(v);
  return viewOf(ctx, b, await stateOf(b, type, month));
};

export async function getReturn(ctx: ServiceContext, type: GstReturnType, query: { month: string; registrationId?: string | undefined }): Promise<GstReturnDTO> {
  const b = await openReturn(ctx, type, query);
  return viewOf(ctx, b, await stateOf(b, type, query.month));
}

export async function listReturnLines(ctx: ServiceContext, type: GstReturnType, query: GstReturnLinesQuery): Promise<GstReturnLinesDTO> {
  const s = await stateOf(await openReturn(ctx, type, query), type, query.month);
  const rows = s.lines
    .filter((l) => (!query.part || l.part === query.part) && (!query.kind || l.kind === query.kind) && (query.rateBps === undefined || l.rateBps === query.rateBps) && (query.earlier === undefined || l.earlier === query.earlier))
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number) || a.recordKey.localeCompare(b.recordKey));
  return {
    type, month: query.month, versionNo: s.version?.versionNo ?? null, total: rows.length, page: query.page, pageSize: query.pageSize, totals: totalsOf(rows),
    items: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map((l) => ({
      recordKey: l.recordKey, part: l.part, sourceType: l.sourceType, sourceId: l.sourceId, document: l.document, number: l.number, date: l.date, description: l.description, kind: l.kind, rateBps: l.rateBps, hsnSac: l.hsnSac,
      taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise, taxPaise: l.taxPaise, earlier: l.earlier,
    })),
  };
}

/** Every month of a GST number, newest first. */
export async function listReturns(ctx: ServiceContext, query: { registrationId?: string | undefined }): Promise<GstReturnsDTO> {
  const v = await gstNumberView(ctx, query);
  assertWhole(v);
  const b = await loadReturnBook(v);
  const months = returnMonths(b);
  const [names, outward, inward, byHand] = await Promise.all([
    userNames(b, b.returns.flatMap((r) => [r.approvedBy, r.filing?.confirmedBy])),
    months.length ? outwardLines(v.f, { from: monthRange(months[0]!).start, to: monthRange(months.at(-1)!).end, locationIds: null, taxedOnly: true }) : [],
    months.length ? inwardLines(v.f, { from: monthRange(months[0]!).start, to: monthRange(months.at(-1)!).end, locationIds: null }) : [],
    Promise.all(months.map((m) => manualTaxPaid(v.f, m))),
  ]);
  const checked = months.length ? await booksAndBills(v.f, outward, inward) : null;
  const brief = (type: GstReturnType, month: string): GstReturnBriefDTO => {
    const r = returnOf(b, type, month);
    const dueDate = dueDateOf(type, month, r);
    const approved = r !== null && isApproved(r.status);
    return { returnId: r?._id ?? null, status: r?.status ?? 'NOT_STARTED', dueDate, timing: timingOf(r, dueDate, b.today), arn: r?.arn ?? null, versionNo: approved ? r.versionNo : null, approvedByName: approved ? names.get(r.approvedBy!) ?? null : null, confirmedByName: names.get(r?.filing?.confirmedBy ?? '') ?? null };
  };
  const rows = months.map((month, i): GstReturnMonthDTO => {
    const [gstr1, gstr3b] = [brief('GSTR1', month), brief('GSTR3B', month)];
    const row = returnOf(b, 'GSTR3B', month);
    const figures = row && isApproved(row.status) ? (versionOf(b, row)!.figures as Gstr3bFigures) : null;
    const paid = figures !== null && isPaid(row!, figures, byHand[i]!);
    const booksAgree = !booksDiffer(checked!, 'sales', month) && !booksDiffer(checked!, 'purchases', month);
    return { month, gstr1, gstr3b, toPayPaise: figures && totalOf(cashOf(row!, figures)), paid, done: gstr1.status === 'FILED' && gstr3b.status === 'FILED' && paid && booksAgree };
  });
  return { registrationId: v.registration._id, gstin: v.gstin, firstMonth: b.first, note: filesMonthly(b) ? null : 'This GST number files quarterly. SchoolVerse can prepare monthly returns only, so no returns are shown.', months: rows.reverse() };
}

// ───────────────────────────────────────────────────────────── reminders

export interface ReturnReminder { id: string; label: string; fix: { label: string; path: string } }

/**
 * For the Finance to-do list. Returns are filed in order, so each GST number has one line for its next return, from a few days before the
 * due date. A proof that waits for this person, and tax of a filed return that nobody recorded as paid, have a line of their own.
 */
export async function returnReminders(ctx: ServiceContext, scope: FinanceScope): Promise<ReturnReminder[]> {
  const [prepares, approves] = [can(ctx, 'finance:gst:prepare'), can(ctx, 'finance:gst:approve')];
  if (!prepares && !approves) return [];
  const f = await financeCtx(ctx);
  const book = await loadGstBook(f);
  const [open, second] = await Promise.all([openNumbers(f, book, scope, await todayFor(ctx)), needsSecondPerson({ f })]);
  const several = new Set(book.registrations.map((r) => r.gstin)).size > 1;
  const out: ReturnReminder[] = [];
  for (const gstin of open.gstins) {
    const b = await loadReturnBook({ f, book, gstin });
    const place = (type: GstReturnType, month: string, step?: string) => gstPath({ tab: 'returns', month, registrationId: several ? b.numbers.at(-1)!._id : null, return: type, step });
    const under = several ? ` (${gstin})` : '';
    const waiting: { type: GstReturnType; month: string; dueDate: string }[] = [];
    for (const month of returnMonths(b)) {
      for (const type of GST_RETURN_TYPES) {
        const row = returnOf(b, type, month);
        const name = `${nameOf(type, month)}${under}`;
        if (row?.status === 'PROOF_CHECK' && approves && (!second || row.filing!.recordedBy !== ctx.userId)) out.push({ id: `proof:${row._id}`, label: `${name} was filed. Its proof waits for your check.`, fix: { label: 'Check Proof', path: place(type, month, 'proof') } });
        if (type === 'GSTR3B' && row?.status === 'FILED' && prepares) {
          const figures = versionOf(b, row)!.figures as Gstr3bFigures;
          if (!isPaid(row, figures, false) && !(await manualTaxPaid(f, month))) out.push({ id: `pay:${row._id}`, label: `${name} is filed, but its tax of ${formatMoney(totalOf(cashOf(row, figures)))} is not recorded as paid.`, fix: { label: 'Record Tax Payment', path: place(type, month, 'proof') } });
        }
        if (!row || !isReported(row.status)) waiting.push({ type, month, dueDate: dueDateOf(type, month, row) });
      }
    }
    const next = waiting[0];
    if (!next) continue;
    const timing = timingOf(null, next.dueDate, b.today);
    if (timing === 'NOT_DUE') continue;
    const more = waiting.slice(1).filter((w) => b.today > w.dueDate).length;
    const name = `${nameOf(next.type, next.month)}${under}`;
    out.push({ id: `due:${gstin}`, label: timing === 'LATE' ? `${name} is late. It was due on ${dayName(next.dueDate)}.${more ? ` ${plural(more, 'more return')} ${more === 1 ? 'is' : 'are'} late too.` : ''}` : `${name} is due on ${dayName(next.dueDate)}.`, fix: { label: 'Open Return', path: place(next.type, next.month) } });
  }
  return out;
}

// ───────────────────────────────────────────────────────────── saving

type Change = Partial<Omit<GstReturnDoc, '_id' | 'gstin' | 'month' | 'type'>>;
/** Every change names the state it was made from. If somebody else was first, nothing is saved. */
async function save(row: GstReturnDoc, db: ClientSession | undefined, change: Change): Promise<boolean> {
  const res = await GstReturn.updateOne({ _id: row._id, tenantId: row.tenantId, revision: row.revision }, { $set: change, $inc: { revision: 1 } }, { session: db });
  return res.modifiedCount === 1;
}
const justChanged = () => new AppError('CONFLICT', 'Someone else just changed this return. Open the page again.');

async function rowFor(b: ReturnBook, type: GstReturnType, month: string): Promise<GstReturnDoc> {
  const key = { ...entityOf(b.v), gstin: b.v.gstin, type, month };
  const read = () => GstReturn.findOne(key).lean<GstReturnDoc>();
  const found = await read();
  if (found) return found;
  try {
    return (await GstReturn.create({ ...key, schoolId: b.v.f.schoolId })).toObject() as GstReturnDoc;
  } catch (err) {
    if (!duplicateKeyFields(err)) throw err;
    return (await read())!;
  }
}
const about = (row: Pick<GstReturnDoc, 'gstin' | 'month' | 'type'>) => ({ gstin: row.gstin, month: row.month, type: row.type });

/** The government sometimes gives more time for one month. Null puts the usual date back. */
export async function setDueDate(ctx: ServiceContext, data: GstDueDateData): Promise<GstReturnDTO> {
  const b = await openReturn(ctx, data.type, data);
  const row = await rowFor(b, data.type, data.month);
  if (isReported(row.status)) throw new AppError('GST_RETURN_LOCKED');
  if (data.dueDate && data.dueDate <= monthRange(data.month).end) throw AppError.validation({ dueDate: `Choose a day after ${monthName(data.month)} ends.` });
  await withTransaction(async (db) => {
    if (!(await save(row, db, { dueDate: data.dueDate, dueDateReason: data.reason }))) throw justChanged();
    await auditFinance(b.v.f, db, { action: 'gst_return.due_date_changed', entityType: 'gst_return', entityId: row._id, before: { dueDate: dueDateOf(row.type, row.month, row) }, after: { ...about(row), dueDate: data.dueDate ?? usualDueDate(row.type, row.month), reason: data.reason } });
  });
  return answer(ctx, b.v, data.type, data.month);
}

/** Saves today's numbers as the draft to approve. It can be done as often as needed until the return is filed or its tax is paid. */
export async function prepareReturn(ctx: ServiceContext, data: PrepareGstReturnData): Promise<GstReturnDTO> {
  const b = await openReturn(ctx, data.type, data);
  const s = await stateOf(b, data.type, data.month);
  if (s.row && isReported(s.row.status)) throw new AppError('GST_RETURN_LOCKED');
  if (s.version && !s.changed) return viewOf(ctx, b, s); // approved, and nothing changed since
  if (s.row?.payment) throw new AppError('GST_RETURN_LOCKED', 'The tax was already paid on the approved numbers, so they can\'t change. The change goes into the next return.');
  const checks = (await problemsOf(b, s)).filter((p) => p.level === 'CHECK');
  if (checks.length > 0 && !data.reason) throw AppError.validation({ reason: `Write why ${checks.length === 1 ? 'this is' : 'these are'} fine: ${checks.slice(0, 3).map((p) => p.title).join('; ')}${checks.length > 3 ? ` and ${checks.length - 3} more` : ''}.` });
  const row = await rowFor(b, data.type, data.month);
  await withTransaction(async (db) => {
    if (!(await save(row, db, { status: 'DRAFT', preparedBy: ctx.userId, preparedAt: new Date(), fingerprint: s.fingerprint, checksReason: checks.length ? data.reason! : null, acceptedIds: checks.map((p) => p.id) }))) throw justChanged();
    await auditFinance(b.v.f, db, { action: 'gst_return.prepared', entityType: 'gst_return', entityId: row._id, after: { ...about(row), records: s.lines.length, fingerprint: s.fingerprint, checks: checks.length, reason: checks.length ? data.reason! : null } });
  });
  return answer(ctx, b.v, data.type, data.month);
}

async function assertSecondPerson(b: ReturnBook, first: string, message: string) {
  if (first === b.v.f.userId && (await needsSecondPerson(b.v))) throw new AppError('SELF_APPROVAL_BLOCKED', message);
}

/** What somebody already decided about the government file, with a reason, goes into the proof too. */
async function decidedMatches(b: ReturnBook, month: string): Promise<{ title: string; reason: string }[]> {
  const bills = await billsOf({ ...b.v, scope: { all: true, locationIds: [] }, whole: true });
  return bills.filter((x) => x.month === month && x.decision?.reason).map((x) => ({ title: [x.ours?.vendorName ?? x.theirs?.vendorName ?? x.theirs?.vendorGstin ?? 'No vendor', x.ours?.number ?? x.theirs?.number].filter(Boolean).join(', bill '), reason: x.decision!.reason! }));
}

/** Freezes the numbers as a version. `fingerprint` is what the approver saw: nobody can approve numbers they did not look at. */
export async function approveReturn(ctx: ServiceContext, id: string, fingerprint: string): Promise<GstReturnDTO> {
  const readAt = new Date();
  const { b, row, s } = await openById(ctx, id);
  const { f } = b.v;
  if (s.version && s.version.fingerprint === fingerprint) return viewOf(ctx, b, s); // somebody else approved these very numbers a moment ago
  if (row.status !== 'DRAFT') throw new AppError(isReported(row.status) ? 'GST_RETURN_LOCKED' : 'GST_RETURN_STATE', isReported(row.status) ? undefined : 'Prepare this return first.');
  await assertSecondPerson(b, row.preparedBy!, 'The person who prepared this return can\'t approve it. Ask someone else.');
  if (row.fingerprint !== s.fingerprint) throw new AppError('PREVIEW_CHANGED', 'The numbers changed after this return was prepared. Prepare it again.');
  if (fingerprint !== s.fingerprint) throw new AppError('PREVIEW_CHANGED', 'The numbers changed since you looked at them. Open the page again.');
  const waits = await waitsFor(b, s.type, s.month);
  if (waits) throw new AppError('GST_RETURN_ORDER', waits);
  const problems = await problemsOf(b, s);
  const stops = problems.filter((p) => p.level === 'MUST_FIX');
  if (stops.length > 0) throw new AppError('GST_RETURN_BLOCKED', `Fix this first: ${stops.slice(0, 3).map((p) => p.title).join('; ')}.`, { items: stops.map((p) => p.id) });
  const fresh = problems.filter((p) => p.level === 'CHECK' && !row.acceptedIds.includes(p.id));
  if (fresh.length > 0) throw new AppError('GST_RETURN_BLOCKED', `Something new to check: ${fresh[0]!.title}. Prepare the return again with a reason.`, { items: fresh.map((p) => p.id) });
  const accepted = [...problems.map((p) => ({ title: p.title, reason: row.checksReason! })), ...(s.type === 'GSTR3B' ? await decidedMatches(b, s.month) : [])];

  const base = { tenantId: f.tenantId, schoolId: f.schoolId, legalEntityId: f.legalEntityId };
  const versionNo = row.versionNo + 1;
  try {
    const won = await withTransaction(async (db) => {
      const [version] = await GstReturnVersion.create([{ ...base, returnId: id, versionNo, type: s.type, month: s.month, gstin: row.gstin, figures: s.figures, fingerprint: s.fingerprint, recordCount: s.lines.length, readAt, accepted, preparedBy: row.preparedBy!, approvedBy: ctx.userId }], { session: db });
      if (!(await save(row, db, { status: 'APPROVED', versionId: version!._id, versionNo, approvedBy: ctx.userId, approvedAt: new Date(), filing: null }))) { await db.abortTransaction(); return false; }
      await GstReturnLine.insertMany(s.lines.map((l) => ({ ...lineOnly(l), ...base, returnId: id, versionId: version!._id })), { session: db });
      await GstReportedRecord.deleteMany({ tenantId: f.tenantId, returnId: id }, { session: db });
      // GSTR-3B takes its sales from GSTR-1 as they are, so a sale is held once by each of the two.
      await GstReportedRecord.insertMany(s.lines.map((l) => ({ ...base, type: s.type, recordKey: l.recordKey, lineId: l.lineId, returnId: id })), { session: db });
      await auditFinance(f, db, { action: 'gst_return.approved', entityType: 'gst_return', entityId: id, after: { ...about(row), versionNo, fingerprint: s.fingerprint, records: s.lines.length, accepted: accepted.length } });
      return true;
    });
    if (won) return answer(ctx, b.v, s.type, s.month);
  } catch (err) {
    if (!duplicateKeyFields(err)) throw err;
  }
  // Somebody else approved it in the same moment. If it is the same numbers, this person sees the result.
  const after = await answer(ctx, b.v, s.type, s.month);
  if (after.versionNo !== null && after.fingerprint === fingerprint) return after;
  throw justChanged();
}
const lineOnly = (l: ReturnLine): ReturnLine => ({
  recordKey: l.recordKey, part: l.part, sourceType: l.sourceType, sourceId: l.sourceId, lineId: l.lineId, document: l.document, number: l.number, date: l.date, description: l.description, kind: l.kind, rateBps: l.rateBps, hsnSac: l.hsnSac, unit: l.unit, quantity: l.quantity,
  taxableValuePaise: l.taxableValuePaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, igstPaise: l.igstPaise, taxPaise: l.taxPaise, earlier: l.earlier,
});

// ───────────────────────────────────────────────────────────── the file for the portal

export interface Download { name: string; type: string; body: string | Buffer }
const fileFor = (s: ReturnState & { version: GstReturnVersionDoc }, format: 'json' | 'csv'): Download => {
  const { gstin, month } = s.version;
  const stem = `${s.type.toLowerCase()}-${gstin}-${month}`;
  if (s.type === 'GSTR1' && format === 'json') return { name: `${stem}.json`, type: 'application/json; charset=utf-8', body: JSON.stringify(gstr1File({ gstin, month, figures: s.figures as Gstr1Figures, lines: s.lines })) };
  return { name: `${stem}.csv`, type: 'text/csv; charset=utf-8', body: s.type === 'GSTR1' ? gstr1Sheet(gstin, month, s.figures as Gstr1Figures) : gstr3bSheet(gstin, month, s.figures as Gstr3bFigures) };
};
const withVersion = (s: ReturnState): ReturnState & { version: GstReturnVersionDoc } => {
  if (s.changed && !s.row!.payment) throw new AppError('GST_RETURN_CHANGED');
  if (!s.version) throw new AppError('GST_RETURN_STATE', 'This return is not approved yet.');
  return s as ReturnState & { version: GstReturnVersionDoc };
};

/** Downloading files nothing: the status only says that the file was taken. */
export async function downloadReturn(ctx: ServiceContext, id: string, format: 'json' | 'csv'): Promise<Download> {
  const { b, row, s } = await openById(ctx, id);
  const file = fileFor(withVersion(s), format);
  await withTransaction(async (db) => {
    if (row.status === 'APPROVED' && !(await save(row, db, { status: 'DOWNLOADED' }))) throw justChanged();
    await auditFinance(b.v.f, db, { action: 'gst_return.downloaded', entityType: 'gst_return', entityId: id, after: { ...about(row), versionNo: s.version!.versionNo, file: file.name } });
  });
  return file;
}

// ───────────────────────────────────────────────────────────── filing

export async function recordFiling(ctx: ServiceContext, id: string, file: { buffer: Buffer; originalname?: string } | undefined, data: RecordGstFilingData): Promise<GstReturnDTO> {
  const { b, row, s } = await openById(ctx, id);
  const { f } = b.v;
  if (row.status === 'FILED') throw new AppError('GST_RETURN_LOCKED');
  if (!isApproved(row.status)) throw new AppError('GST_RETURN_STATE', 'This return is not approved yet.');
  if (!file || file.buffer.length === 0) throw AppError.validation({ file: 'Add the acknowledgement: a PDF or a photo.' });
  if (file.buffer.length > MAX_DOCUMENT_BYTES) throw new AppError('DOCUMENT_TOO_LARGE');
  if (!sniffDocumentType(file.buffer)) throw AppError.validation({ file: 'The acknowledgement has to be a PDF, JPG or PNG file.' });
  if (!(await scanFile(file.buffer)).clean) throw new AppError('FILE_REJECTED');
  const state = row.gstin.slice(0, 2);
  if (data.arn.slice(2, 4) !== state) throw AppError.validation({ arn: `This acknowledgement number is for state ${data.arn.slice(2, 4)}, but the GST number is for state ${state}. Check the number.` });
  if (data.filedOn <= monthRange(row.month).end) throw AppError.validation({ filedOn: `${monthName(row.month)} can be filed only after it ends.` });
  if (data.filedOn > b.today) throw AppError.validation({ filedOn: 'The day it was filed can\'t be in the future.' });
  if (s.changed && !row.payment && !data.filedAsApproved) throw new AppError('GST_RETURN_CHANGED', `${s.changed.message} Approve the new numbers first. If the approved numbers were already filed, say so: the change then goes into the next return.`);
  if (row.type === 'GSTR3B') {
    const sales = returnOf(b, 'GSTR1', row.month);
    if (!sales || !isReported(sales.status)) throw new AppError('GST_RETURN_ORDER', `${nameOf('GSTR1', row.month)} has to be filed first.`);
  }
  if (await GstReturn.exists({ tenantId: f.tenantId, arn: data.arn, _id: { $ne: id } })) throw AppError.validation({ arn: 'This acknowledgement number is already used for another return.' });

  const figures = versionOf(b, row)!.figures;
  const ours = 'taxable' in figures ? figures.taxable : figures.toPay;
  const given = data.cgstPaise !== undefined ? { cgstPaise: data.cgstPaise, sgstPaise: data.sgstPaise!, igstPaise: data.igstPaise! } : null;
  const portal = given && HEADS.some((h) => given[h] !== ours[h]) ? given : null;
  if (portal && !data.portalReason) throw AppError.validation({ portalReason: 'Write why the portal shows other amounts.' });

  const proofKey = await privateStorage.put(file.buffer, { folder: 'finance' });
  try {
    const old = await GstReturn.findOne({ _id: id, tenantId: f.tenantId }).select('+proofKey').lean<GstReturnDoc>();
    await withTransaction(async (db) => {
      const filing = { arn: data.arn, filedOn: data.filedOn, proofName: safeFileName(file.originalname ?? 'acknowledgement').slice(0, 120), recordedBy: ctx.userId, recordedAt: new Date(), confirmedBy: null, confirmedAt: null, portal: portal && { ...portal, reason: data.portalReason! }, sentBackReason: null };
      if (!(await save(row, db, { status: 'PROOF_CHECK', arn: data.arn, filing, proofKey }))) throw justChanged();
      await auditFinance(f, db, { action: 'gst_return.filing_recorded', entityType: 'gst_return', entityId: id, after: { ...about(row), arn: data.arn, filedOn: data.filedOn, portal, reason: data.portalReason ?? null, changedSince: s.changed !== null } });
    });
    if (old?.proofKey) await privateStorage.remove(old.proofKey);
  } catch (err) {
    await privateStorage.remove(proofKey);
    if (duplicateKeyFields(err)) throw AppError.validation({ arn: 'This acknowledgement number is already used for another return.' });
    throw err;
  }
  return answer(ctx, b.v, row.type, row.month);
}

async function proofOf(row: GstReturnDoc): Promise<Download> {
  const key = (await GstReturn.findOne({ _id: row._id, tenantId: row.tenantId }).select('+proofKey').lean<GstReturnDoc>())?.proofKey;
  const body = key ? await privateStorage.read(key) : null;
  if (!body || !row.filing) throw AppError.notFound('There is no acknowledgement file yet.');
  return { name: row.filing.proofName, type: sniffDocumentType(body) ?? 'application/octet-stream', body };
}
export async function getProof(ctx: ServiceContext, id: string): Promise<Download> {
  const { b, row } = await openById(ctx, id);
  const file = await proofOf(row);
  await auditFinance(b.v.f, undefined, { action: 'gst_return.proof_opened', entityType: 'gst_return', entityId: id, after: about(row) });
  return file;
}

/** The only way to "Filed". The checker types the number they read on the proof. */
export async function confirmFiling(ctx: ServiceContext, id: string, arn: string): Promise<GstReturnDTO> {
  const { b, row, s } = await openById(ctx, id);
  const { f } = b.v;
  if (row.status === 'FILED' && row.arn === arn) return viewOf(ctx, b, s);
  if (row.status !== 'PROOF_CHECK' || !row.filing) throw new AppError('GST_RETURN_STATE', 'There is no acknowledgement waiting for a check.');
  await assertSecondPerson(b, row.filing.recordedBy, 'The person who recorded the filing can\'t check it. Ask someone else.');
  if (arn !== row.arn) throw AppError.validation({ arn: 'This is not the number that was recorded. Look at the proof again, or send it back.' });
  await proofOf(row); // the file must really be there
  const settle = row.type === 'GSTR3B' && !row.payment && totalOf(cashOf(row, s.figures as Gstr3bFigures)) === 0 && (s.figures as Gstr3bFigures).used.length > 0 && !(await manualTaxPaid(f, row.month));
  // Credit covered it all: there is no payment to record, so the entry is made here.
  const day = settle ? ((await periodFor(f, row.filing.filedOn))?.state === 'OPEN' ? row.filing.filedOn : b.today) : null;
  await withTransaction(async (db) => {
    const payment = day ? await payReturn(f, db, { row, figures: s.figures as Gstr3bFigures, paidOn: day, bank: null, challanNumber: null, interestPaise: 0, lateFeePaise: 0 }) : row.payment;
    if (!(await save(row, db, { status: 'FILED', payment, filing: { ...row.filing!, confirmedBy: ctx.userId, confirmedAt: new Date() } }))) throw justChanged();
    await auditFinance(f, db, { action: 'gst_return.filed', entityType: 'gst_return', entityId: id, after: { ...about(row), arn, versionNo: s.version!.versionNo } });
  });
  return answer(ctx, b.v, row.type, row.month);
}

export async function sendBackFiling(ctx: ServiceContext, id: string, reason: string): Promise<GstReturnDTO> {
  const { b, row } = await openById(ctx, id);
  if (row.status !== 'PROOF_CHECK' || !row.filing) throw new AppError('GST_RETURN_STATE', 'There is no acknowledgement waiting for a check.');
  const later = b.returns.find((r) => isApproved(r.status) && (r.month > row.month || (r.month === row.month && row.type === 'GSTR1' && r.type === 'GSTR3B')));
  if (later) throw new AppError('GST_RETURN_ORDER', `${nameOf(later.type, later.month)} is already approved after this one, so the proof can't be sent back. Ask for the right proof to be recorded over it.`);
  await withTransaction(async (db) => {
    if (!(await save(row, db, { status: 'DOWNLOADED', arn: null, filing: { ...row.filing!, portal: null, sentBackReason: reason } }))) throw justChanged();
    await auditFinance(b.v.f, db, { action: 'gst_return.proof_sent_back', entityType: 'gst_return', entityId: id, after: { ...about(row), arn: row.arn, reason } });
  });
  return answer(ctx, b.v, row.type, row.month);
}

// ───────────────────────────────────────────────────────────── paying

/** One entry in the books: the credit that is used and the money from the bank empty the GST accounts together. */
export async function recordPayment(ctx: ServiceContext, id: string, data: PayGstReturnData): Promise<GstReturnDTO> {
  const { b, row, s } = await openById(ctx, id);
  const { f } = b.v;
  if (row.type !== 'GSTR3B') throw new AppError('GST_RETURN_STATE', 'Tax is paid with GSTR-3B, not with GSTR-1.');
  if (row.payment) throw new AppError('GST_RETURN_STATE', 'The tax for this month is already recorded as paid.');
  const figures = withVersion(s).figures as Gstr3bFigures;
  if (await manualTaxPaid(f, row.month, true)) throw new AppError('GST_RETURN_STATE', `Payments for ${monthName(row.month)} were already typed in by hand. Finish them there, so nothing is paid twice.`);
  const cash = totalOf(cashOf(row, figures));
  const money = cash + data.interestPaise + data.lateFeePaise;
  if (money === 0 && figures.used.length === 0) throw new AppError('GST_RETURN_STATE', 'There is nothing to pay for this month.');
  if (money > 0 && !data.bankAccountId) throw AppError.validation({ bankAccountId: 'Choose the bank account it was paid from.' });
  if (money > 0 && !data.challanNumber) throw AppError.validation({ challanNumber: 'Write the challan number.' });
  if (data.paidOn > b.today) throw AppError.validation({ paidOn: 'The day it was paid can\'t be in the future.' });
  if (data.paidOn <= monthRange(row.month).start) throw AppError.validation({ paidOn: `Choose a day after ${monthName(row.month)} began.` });
  await withTransaction(async (db) => {
    const payment = await payReturn(f, db, { row, figures, paidOn: data.paidOn, bank: money > 0 ? data.bankAccountId! : null, challanNumber: data.challanNumber ?? null, interestPaise: data.interestPaise, lateFeePaise: data.lateFeePaise });
    if (!(await save(row, db, { payment }))) throw justChanged();
    await auditFinance(f, db, { action: 'gst_return.paid', entityType: 'gst_return', entityId: id, after: { ...about(row), ...payment } });
  });
  return answer(ctx, b.v, row.type, row.month);
}

// ───────────────────────────────────────────────────────────── the proof pack

/** Everything an accountant or an officer asks for later, in one file: the numbers, the records, what was accepted and why, and the proof. */
export async function proofPack(ctx: ServiceContext, id: string): Promise<Download> {
  if (!can(ctx, 'finance:report:export')) throw new AppError('FORBIDDEN', undefined, { required: ['finance:report:export'] });
  const { b, row, s } = await openById(ctx, id);
  if (!isReported(row.status) || !row.filing) throw new AppError('GST_RETURN_STATE', 'The proof pack is ready once the filing is recorded.');
  const ready = withVersion(s);
  const [proof, view] = await Promise.all([proofOf(row), viewOf(ctx, b, s)]);
  const portal = view.filing!.portal;
  const summary = toCsv(['What', 'Detail'], [
    ['Return', nameOf(row.type, row.month)], ['GSTIN', row.gstin], ['Status', row.status === 'FILED' ? 'Filed' : 'Waiting for proof check'], ['Version', ready.version.versionNo], ['Fingerprint', ready.version.fingerprint],
    ['Prepared by', view.prepared!.byName], ['Approved by', view.approved!.byName], ['Approved at', view.approved!.at], ['Acknowledgement number', row.arn], ['Filed on', row.filing.filedOn], ['Proof checked by', view.filing!.confirmedByName],
    ...(portal ? [['Total on the portal', formatMoney(portal.totalPaise)], ['Difference from ours', formatMoney(portal.differencePaise)], ['Why', portal.reason]] : []),
    ...(view.payment ? [['Paid on', view.payment.paidOn], ['Paid from the bank', formatMoney(view.payment.cashPaise)], ['Paid with credit', formatMoney(view.payment.creditUsedPaise)], ['Interest', formatMoney(view.payment.interestPaise)], ['Late fee', formatMoney(view.payment.lateFeePaise)], ['Challan number', view.payment.challanNumber]] : []),
  ]);
  const numbers = fileFor(ready, 'csv');
  const extension = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[proof.type] ?? 'bin';
  const body = zipFiles([
    { name: 'summary.csv', body: summary }, { name: 'numbers.csv', body: numbers.body }, { name: 'records.csv', body: linesSheet(s.lines) },
    { name: 'accepted.csv', body: toCsv(['What looked wrong', 'Why it was accepted'], ready.version.accepted.map((a) => [a.title, a.reason])) },
    ...(row.type === 'GSTR1' ? [{ name: 'portal-file.json', body: fileFor(ready, 'json').body }] : []), { name: `acknowledgement.${extension}`, body: proof.body },
  ]);
  await auditFinance(b.v.f, undefined, { action: 'report.exported', entityType: 'gst_return', entityId: id, after: { ...about(row), pack: true } });
  return { name: `proof-${row.type.toLowerCase()}-${row.gstin}-${row.month}.zip`, type: 'application/zip', body };
}
