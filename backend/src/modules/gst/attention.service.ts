import { plural } from '@shared';
import type { GstAttentionDTO, GstAttentionItemDTO, GstAttentionLevel, GstHeads, GstMonthQuery, GstReturnType, JournalEventType } from '@shared';
import { daysBetween } from '../../core/dates';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { todayFor } from '../staff/status';
import { TaxLine } from '../finance/accounting/models';
import { rolesMap } from '../finance/core/chart.service';
import { financeCtx, financeScope, monthKeyOf, monthRange, type FinanceCtx, type FinanceScope } from '../finance/core/context';
import { JournalEntry, JournalLine, type JournalEntryDoc } from '../finance/core/models';
import { formatMoney } from '../finance/core/money';
import { loadGstBook, registrationFor, runsOn, type GstBook } from './determine';
import { monthName } from './file-2b';
import { gstNumberView, isUnder, openNumbers, type GstNumberView } from './month';
import { canSee, compareAll, messageOf, type Compared } from './purchases.service';
import { inwardLines, outwardLines, taxCodeUses, type GstInwardLine, type GstOutwardLine } from './sources';
import { addHeads, claimLeft, HEADS, lessHeads, NO_GST, totalOf } from './tax';

/**
 * Things to fix: the one list of GST problems, worked out live and never stored. The Finance to-do list, the sidebar number and the month
 * close all read it, so they always agree. "Good to know" rows are never counted.
 */

const LEVEL: Record<GstAttentionItemDTO['key'], GstAttentionLevel> = {
  TAX_CODE_MISSING: 'MUST_FIX', HSN_MISSING: 'MUST_FIX', GST_NUMBER_MISSING: 'MUST_FIX', CLAIM_NOT_DECIDED: 'MUST_FIX', BOOKS_DIFFER: 'MUST_FIX',
  AMOUNTS_DIFFER: 'CHECK', NOT_IN_BOOKS: 'CHECK', POSSIBLE_MATCH: 'CHECK', CLAIM_WITHOUT_DETAILS: 'CHECK', CREDIT_NOT_ALLOWED: 'CHECK', CREDIT_WAITING: 'INFO', SETUP_OLD: 'INFO',
};
const ORDER: GstAttentionLevel[] = ['MUST_FIX', 'CHECK', 'INFO'];
const SETTINGS = '/finance/gst?tab=settings';
const item = ({ registrationId = null, ...data }: Omit<GstAttentionItemDTO, 'level' | 'registrationId'> & { registrationId?: string | null }): GstAttentionItemDTO => ({ ...data, registrationId, level: LEVEL[data.key] });

/** The GST page at one month, and at one number when the school has several (with one, the page never asks). */
export const gstPath = (place: { tab?: string; month?: string | null; registrationId?: string | null; open?: string; return?: GstReturnType; step?: string }) => {
  const query = Object.entries({ tab: place.tab, month: place.month, number: place.registrationId, open: place.open, return: place.return, step: place.step }).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`);
  return `/finance/gst${query.length ? `?${query.join('&')}` : ''}`;
};

// ───────────────────────────────────────────────────────────── the GST on bills against the GST in the books

/** Paying GST and using credit empty the GST accounts on purpose, and opening balances have no bills here. */
const NOT_FROM_BILLS: JournalEventType[] = ['gst.paid', 'gst.itc_used', 'opening.balance'];
const ACCOUNTS = { sales: { cgstPaise: 'OUTPUT_CGST', sgstPaise: 'OUTPUT_SGST', igstPaise: 'OUTPUT_IGST' }, purchases: { cgstPaise: 'INPUT_CGST', sgstPaise: 'INPUT_SGST', igstPaise: 'INPUT_IGST' } } as const;
type Side = keyof typeof ACCOUNTS;
type Months = Map<string, GstHeads>;
const addTo = (months: Months, month: string, heads: GstHeads) => void months.set(month, addHeads(months.get(month) ?? NO_GST, heads));

/**
 * What the GST accounts hold for each month's bills. A reversal counts in the month of what it reverses, and a given-up claim in the month
 * of its purchase, wherever they were posted. An entry somebody made by hand on a GST account does count: it is what this check looks for.
 */
async function booksByMonth(f: FinanceCtx): Promise<Record<Side, Months>> {
  const t = { tenantId: f.tenantId, legalEntityId: f.legalEntityId };
  const roles = await rolesMap(f);
  const account = new Map((Object.keys(ACCOUNTS) as Side[]).flatMap((side) => HEADS.flatMap((head) => { const id = roles.get(ACCOUNTS[side][head])?._id; return id ? [[id, { side, head }] as const] : []; })));
  const accountId = { $in: [...account.keys()] };
  const special = await JournalEntry.find({ ...t, accountIds: accountId, eventType: { $in: [...NOT_FROM_BILLS, 'journal.reversed', 'gst.itc_given_up'] } }).select('eventType sourceId reversesId accountingDate').lean<Pick<JournalEntryDoc, '_id' | 'eventType' | 'sourceId' | 'reversesId' | 'accountingDate'>[]>();
  const originals = await JournalEntry.find({ ...t, _id: { $in: special.map((j) => j.reversesId).filter((x): x is string => !!x) } }).select('eventType sourceId accountingDate').lean<Pick<JournalEntryDoc, '_id' | 'eventType' | 'sourceId' | 'accountingDate'>[]>();
  const byId = new Map(originals.map((j) => [j._id, j]));
  const about = new Map(special.map((j) => [j._id, j.reversesId ? byId.get(j.reversesId)! : j]));
  const given = [...about.values()].filter((j) => j.eventType === 'gst.itc_given_up').map((j) => j.sourceId!);
  const purchaseMonth = new Map((await TaxLine.find({ tenantId: f.tenantId, _id: { $in: given } }).select('month').lean<{ _id: string; month: string }[]>()).map((l) => [l._id, l.month]));

  type Row = { _id: { accountId: string; at: string }; debit: number; credit: number };
  const sums = (match: Record<string, unknown>, at: unknown) => JournalLine.aggregate<Row>([{ $match: { ...t, accountId, ...match } }, { $group: { _id: { accountId: '$accountId', at }, debit: { $sum: '$debitPaise' }, credit: { $sum: '$creditPaise' } } }]);
  const ids = special.map((j) => j._id);
  const [normal, other] = await Promise.all([sums({ journalId: { $nin: ids } }, { $substrBytes: ['$accountingDate', 0, 7] }), sums({ journalId: { $in: ids } }, '$journalId')]);
  const out: Record<Side, Months> = { sales: new Map(), purchases: new Map() };
  const add = (r: Row, month: string) => {
    const { side, head } = account.get(r._id.accountId)!;
    addTo(out[side], month, { ...NO_GST, [head]: side === 'sales' ? r.credit - r.debit : r.debit - r.credit });
  };
  for (const r of normal) add(r, r._id.at);
  for (const r of other) {
    const j = about.get(r._id.at)!;
    if (!NOT_FROM_BILLS.includes(j.eventType)) add(r, j.eventType === 'gst.itc_given_up' ? purchaseMonth.get(j.sourceId!) ?? monthKeyOf(j.accountingDate) : monthKeyOf(j.accountingDate));
  }
  return out;
}

/** Both sides of the check, for the whole school: the books are not kept per GST number. `outward` may hold only the lines with GST. */
export async function booksAndBills(f: FinanceCtx, outward: GstOutwardLine[], inward: GstInwardLine[]): Promise<{ books: Record<Side, Months>; bills: Record<Side, Months> }> {
  const books = await booksByMonth(f);
  const bills: Record<Side, Months> = { sales: new Map(), purchases: new Map() };
  for (const l of outward) addTo(bills.sales, monthKeyOf(l.date), l.sign === 1 ? l : lessHeads(NO_GST, l));
  for (const l of inward) if (l.posted) addTo(bills.purchases, monthKeyOf(l.date), claimLeft(l));
  return { books, bills };
}

export const booksDiffer = (x: { books: Record<Side, Months>; bills: Record<Side, Months> }, side: Side, month: string) => HEADS.some((h) => (x.books[side].get(month) ?? NO_GST)[h] !== (x.bills[side].get(month) ?? NO_GST)[h]);

/** Entries typed in by hand on a GST account, by month: the usual reason the books and the bills differ, so the check names them. */
async function handMade(f: FinanceCtx): Promise<Map<string, { id: string; number: string }[]>> {
  const roles = await rolesMap(f);
  const accountId = (Object.keys(ACCOUNTS) as Side[]).flatMap((side) => HEADS.flatMap((h) => roles.get(ACCOUNTS[side][h])?._id ?? []));
  const rows = await JournalEntry.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, eventType: 'manual', accountIds: { $in: accountId } }).sort({ number: 1 }).select('number accountingDate').lean<Pick<JournalEntryDoc, '_id' | 'number' | 'accountingDate'>[]>();
  const out = new Map<string, { id: string; number: string }[]>();
  for (const j of rows) out.set(monthKeyOf(j.accountingDate), [...(out.get(monthKeyOf(j.accountingDate)) ?? []), { id: j._id, number: j.number }]);
  return out;
}

async function booksItems(f: FinanceCtx, month: string | null, outward: GstOutwardLine[], inward: GstInwardLine[]): Promise<GstAttentionItemDTO[]> {
  const { books, bills } = await booksAndBills(f, outward, inward);
  let byHand: Awaited<ReturnType<typeof handMade>> | null = null;
  const out: GstAttentionItemDTO[] = [];
  for (const side of ['sales', 'purchases'] as const) {
    for (const m of [...new Set([...books[side].keys(), ...bills[side].keys()])].filter((x) => !month || x === month)) {
      const diff = lessHeads(books[side].get(m) ?? NO_GST, bills[side].get(m) ?? NO_GST);
      const heads = HEADS.filter((h) => diff[h] !== 0);
      if (heads.length === 0) continue;
      byHand ??= await handMade(f);
      const entries = byHand.get(m) ?? [];
      const parts = heads.map((h) => `${h.slice(0, 4).toUpperCase()}: bills ${formatMoney((bills[side].get(m) ?? NO_GST)[h])}, books ${formatMoney((books[side].get(m) ?? NO_GST)[h])}`);
      out.push(item({ id: `books:${side}:${m}`, key: 'BOOKS_DIFFER', month: m, title: side === 'sales' ? 'GST on bills is not the GST in the books' : 'GST claimed on purchases is not the GST in the books', detail: `${monthName(m)}. ${parts.join('. ')}. ${entries.length ? `Made by hand on a GST account: ${entries.slice(0, 3).map((j) => j.number).join(', ')}.` : 'Look for an entry made by hand on a GST account.'}`, taxPaise: heads.reduce((s, h) => s + Math.abs(diff[h]), 0), fix: { label: 'Open Journals', path: entries.length === 1 ? `/finance/accounting?journal=${entries[0]!.id}` : '/finance/accounting' } }));
    }
  }
  return out;
}

// ───────────────────────────────────────────────────────────── the setup

async function setupItems(f: FinanceCtx, book: GstBook, today: string, outward: GstOutwardLine[]): Promise<GstAttentionItemDTO[]> {
  const uses = await taxCodeUses(f);
  const out = uses.filter((u) => !u.taxCodeId).map((u) => item({ id: `fee:${u.id}`, key: 'TAX_CODE_MISSING', month: null, title: `${u.label} has no tax setting`, detail: 'It can\'t be billed until you say whether it has GST.', taxPaise: null, fix: { label: 'Add A Tax Code', path: SETTINGS } }));
  const taxed = outward.filter((l) => (l.kind ?? book.codes.get(l.taxCodeId ?? '')?.category) === 'TAXABLE');
  const taxOf = (lines: GstOutwardLine[]) => lines.reduce((s, l) => s + l.sign * l.taxPaise, 0);

  for (const code of [...book.codes.values()].filter((c) => c.category === 'TAXABLE' && !c.hsnSac)) {
    const sold = taxed.filter((l) => l.taxCodeId === code._id && !l.hsnSac);
    const names = uses.filter((u) => u.taxCodeId === code._id).map((u) => u.label);
    if (sold.length === 0 && names.length === 0) continue;
    out.push(item({ id: `hsn:${code._id}`, key: 'HSN_MISSING', month: null, title: `${code.name} has no HSN or SAC code`, detail: `${names.length ? `Used by ${names.slice(0, 3).join(', ')}. ` : ''}The GST return needs this code for everything that has GST.`, taxPaise: taxOf(sold), fix: { label: 'Add The Code', path: SETTINGS } }));
  }
  const running = book.registrations.some((r) => runsOn(r, today));
  const needed = uses.filter((u) => u.taxCodeId && book.codes.get(u.taxCodeId)?.category === 'TAXABLE');
  const bare = taxed.filter((l) => !l.gstin && !registrationFor(book, l.locationId, l.date));
  if (!running && (needed.length > 0 || taxOf(bare) > 0)) out.push(item({ id: 'gst-number', key: 'GST_NUMBER_MISSING', month: null, title: 'The school has no GST number', detail: needed.length ? `${needed.slice(0, 3).map((u) => u.label).join(', ')} ${needed.length === 1 ? 'has' : 'have'} GST, so a GST number is needed.` : 'Bills with GST were made without a GST number.', taxPaise: taxOf(bare), fix: { label: 'Add GST Number', path: SETTINGS } }));
  const reviewed = book.profile?.reviewedOn;
  if (reviewed && daysBetween(reviewed, today) > 365) out.push(item({ id: 'setup-old', key: 'SETUP_OLD', month: null, title: 'GST setup was last checked over a year ago', detail: `Last saved on ${reviewed}. Check that the answers and GST numbers are still right.`, taxPaise: null, fix: { label: 'Check Setup', path: SETTINGS } }));
  return out;
}

// ───────────────────────────────────────────────────────────── the purchases

function billItems(b: Compared, book: GstBook): GstAttentionItemDTO[] {
  const { month } = b;
  const registrationId = book.registrations.length > 1 ? book.registrations.find((r) => r.gstin === b.gstin)?._id ?? null : null;
  const name = [b.ours?.vendorName ?? b.theirs?.vendorName ?? b.theirs?.vendorGstin ?? 'No vendor', b.ours?.number ?? b.theirs?.number].filter(Boolean).join(', bill ');
  const path = gstPath({ tab: 'purchases', month, registrationId, open: b.key }); // the row opens this very bill
  const row = (key: GstAttentionItemDTO['key'], title: string, taxPaise: number, label: string) => item({ id: `${key}:${b.key}`, key, month, title: `${title}: ${name}`, detail: messageOf(b), taxPaise, registrationId, fix: { label, path } });
  const out = (b.ours?.lines ?? []).filter((l) => l.itcStatus === 'NEEDS_REVIEW').map((l) => item({ id: l.lineId, key: 'CLAIM_NOT_DECIDED', month: monthKeyOf(l.date), title: `${l.sourceNumber}: decide whether to claim its GST`, detail: [l.vendorName, l.vendorBillNumber && `bill ${l.vendorBillNumber}`, `${formatMoney(l.taxPaise)} GST`].filter(Boolean).join(', '), taxPaise: l.taxPaise, registrationId, fix: { label: 'Decide', path } }));
  if (b.result === 'NOT_IN_BOOKS' && b.needsCheck) out.push(b.possible ? row('POSSIBLE_MATCH', 'Is this the same bill?', b.theirs!.taxPaise, 'Check The Match') : row('NOT_IN_BOOKS', 'Not in our books', b.theirs!.taxPaise, 'Add The Bill'));
  else if (b.result === 'DIFFERENT' && b.needsCheck) out.push(row('AMOUNTS_DIFFER', 'Amounts differ', Math.abs(b.differencePaise), 'Compare'));
  else if (b.result === 'MATCHED' && b.needsCheck) out.push(row('CREDIT_NOT_ALLOWED', 'This credit can\'t be used', totalOf(b.credit), 'Give Up The Claim'));
  else if (b.result === 'NO_DETAILS' && b.needsCheck) out.push(row('CLAIM_WITHOUT_DETAILS', 'Claimed, but details are missing', totalOf(b.credit), 'Check The Claim'));
  else if (b.result === 'NOT_IN_FILE' && b.credit.state === 'WAITING') out.push(row('CREDIT_WAITING', 'Credit still waiting', totalOf(b.credit), 'See The Bill'));
  return out;
}

// ───────────────────────────────────────────────────────────── the list

/** `scope` limits the rows to the caller's campuses. `number`: only one GST number. Without a month, every month. */
export async function gstCheck(f: FinanceCtx, options: { scope: FinanceScope; month?: string | undefined; number?: GstNumberView | undefined }): Promise<{ items: GstAttentionItemDTO[]; booksChecked: boolean }> {
  const { scope, month = null, number } = options;
  const [book, today] = await Promise.all([loadGstBook(f), todayFor(f)]);
  const open = await openNumbers(f, book, scope, today);
  const locationIds = open.all ? null : scope.locationIds;
  const range = month ? monthRange(month) : null;
  const [outward, bills, inward] = await Promise.all([outwardLines(f, { from: range?.start, to: range?.end, locationIds, taxedOnly: true }), compareAll(f), open.all ? inwardLines(f, { from: range?.start, to: range?.end, locationIds: null }) : []]);
  const under = number ? isUnder(number) : () => true;
  const mine = bills.filter((b) => canSee(scope, open.gstins.has(b.gstin ?? ''))(b)).filter((b) => !number || (b.gstin ? b.gstin === number.gstin : b.ours!.lines.some(under)));
  const items = [
    ...(await setupItems(f, book, today, outward)),
    ...mine.flatMap((b) => billItems(b, book)).filter((i) => !month || i.month === month || (i.key === 'CREDIT_WAITING' && i.month! < month)),
    ...(open.all ? await booksItems(f, month, outward, inward) : []),
  ];
  return { items: items.sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level) || (b.taxPaise ?? 0) - (a.taxPaise ?? 0) || a.id.localeCompare(b.id)), booksChecked: open.all };
}
export const gstItems = async (...args: Parameters<typeof gstCheck>) => (await gstCheck(...args)).items;

export const countLevels = (items: GstAttentionItemDTO[]): GstAttentionDTO['counts'] => {
  const at = (level: GstAttentionLevel) => items.filter((i) => i.level === level).length;
  return { mustFix: at('MUST_FIX'), check: at('CHECK'), info: at('INFO') };
};

export async function getAttention(ctx: ServiceContext, query: GstMonthQuery): Promise<GstAttentionDTO> {
  const f = await financeCtx(ctx);
  const number = query.registrationId ? await gstNumberView(ctx, query) : undefined;
  const { items, booksChecked } = await gstCheck(f, { scope: await financeScope(ctx), month: query.month, number });
  const counts = countLevels(items);
  return { month: query.month ?? null, gstin: number?.gstin ?? null, total: counts.mustFix + counts.check, counts, booksChecked, items };
}

/** For closing a month: only what belongs to that month. The setup is the school's to finish at any time. */
export async function monthProblems(f: FinanceCtx, month: string) {
  const items = (await gstItems(f, { scope: { all: true, locationIds: [] }, month })).filter((i) => i.month === month);
  const count = (keep: (i: GstAttentionItemDTO) => boolean) => items.filter(keep).length;
  return { undecided: count((i) => i.key === 'CLAIM_NOT_DECIDED'), books: count((i) => i.key === 'BOOKS_DIFFER'), check: count((i) => i.level === 'CHECK') };
}

/** The Finance to-do list has one line for GST. It counts everything and opens the month of the most serious item, where the list itself is. */
export function gstLine(items: GstAttentionItemDTO[]): { id: string; label: string; fix: { label: string; path: string } } {
  const place = items.find((i) => i.month) ?? items[0]!;
  const months = new Set(items.flatMap((i) => (i.month ? [i.month] : [])));
  return { id: 'gst', label: `${plural(items.length, 'thing')} to fix in GST${months.size === 1 ? ` for ${monthName(place.month!)}` : ''}`, fix: { label: 'Open GST', path: gstPath(place) } };
}
