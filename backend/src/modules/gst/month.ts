import type { ClientSession } from 'mongoose';
import { AppError } from '../../core/errors';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { Location } from '../locations/location.model';
import { todayFor } from '../staff/status';
import { addMonths, financeCtx, financeScope, monthRange, type FinanceCtx, type FinanceScope } from '../finance/core/context';
import { loadGstBook, registrationFor, runsOn, type GstBook } from './determine';
import type { GstRegistrationDoc } from './models';

/** One of the school's GST numbers, seen by one person: which campuses it covers, and whether they may open all of them. */
export interface GstNumberView {
  f: FinanceCtx;
  scope: FinanceScope;
  book: GstBook;
  registration: GstRegistrationDoc;
  gstin: string;
  month: string;
  campusIds: string[];
  /** They work for every campus of this number, so they may see bills that belong to no campus yet, and the number's totals. */
  whole: boolean;
}

const activeCampuses = async (f: FinanceCtx, db?: ClientSession) => (await Location.find({ tenantId: f.tenantId, status: 'ACTIVE' }).session(db ?? null).select('_id').lean<{ _id: string }[]>()).map((l) => l._id);

/** The campuses that use a number, on `date` or on the nearest day it was running. */
function campusesOf(book: GstBook, campuses: string[], r: GstRegistrationDoc, date: string): string[] {
  const last = r.endDate && r.endDate < date ? r.endDate : date;
  return campuses.filter((id) => registrationFor(book, id, last < r.startDate ? r.startDate : last)?._id === r._id);
}

/** Which GST numbers this person may see as a whole, and whether that is the whole school. */
export async function openNumbers(f: FinanceCtx, book: GstBook, scope: FinanceScope, today: string): Promise<{ all: boolean; gstins: Set<string> }> {
  const campuses = await activeCampuses(f);
  const mine = (ids: string[]) => scope.all || (ids.length > 0 && ids.every((id) => scope.locationIds.includes(id)));
  return { all: mine(campuses), gstins: new Set(book.registrations.filter((r) => mine(campusesOf(book, campuses, r, today))).map((r) => r.gstin)) };
}

/** Records made under this number. One from before GST numbers were saved belongs to the number of its campus. */
export const isUnder = (v: Pick<GstNumberView, 'gstin' | 'campusIds'>) => (l: { gstin: string | null; locationId: string }) => (l.gstin ? l.gstin === v.gstin : v.campusIds.includes(l.locationId));

/**
 * Finds the number and month of a request. A number of another school, or one that covers none of the caller's campuses, is a 404. Without
 * a number, the only one that fits is used. Without a month, last month, because that is the one a return is due for.
 */
export async function gstNumberView(ctx: ServiceContext, query: { registrationId?: string | undefined; gstin?: string | undefined; month?: string | undefined }, db?: ClientSession): Promise<GstNumberView> {
  const f = await financeCtx(ctx, db);
  const [scope, book, today, campuses] = await Promise.all([financeScope(ctx, db), loadGstBook(f, db), todayFor(ctx, db), activeCampuses(f, db)]);
  if (book.registrations.length === 0) throw new AppError('GST_NUMBER_MISSING', 'The school has no GST number yet. Add it in GST Settings first.');
  const month = query.month ?? addMonths(today.slice(0, 7), -1);
  const { start, end } = monthRange(month);
  const open = book.registrations.map((r) => ({ r, campusIds: campusesOf(book, campuses, r, end) })).filter((x) => scope.all || x.campusIds.some((id) => scope.locationIds.includes(id)));
  let found = open.filter((x) => (!query.registrationId || x.r._id === query.registrationId) && (!query.gstin || x.r.gstin === query.gstin));
  if (found.length > 1) found = found.filter((x) => runsOn(x.r, end) || runsOn(x.r, start));
  if (found.length === 0) throw AppError.notFound('GST number not found.');
  // One number that was ended and came back in the same month has two rows: the newer one speaks for it.
  if (new Set(found.map((x) => x.r.gstin)).size === 1) found = found.slice(-1);
  if (found.length > 1) throw AppError.validation({ registrationId: 'The school has more than one GST number. Choose one.' });
  const { r, campusIds } = found[0]!;
  return { f, scope, book, registration: r, gstin: r.gstin, month, campusIds, whole: scope.all || campusIds.every((id) => scope.locationIds.includes(id)) };
}

/** For work on a whole GST number: uploading its file, and its totals. */
export function assertWhole(v: GstNumberView) {
  if (!v.whole) throw new AppError('GST_CAMPUS_ACCESS');
}
