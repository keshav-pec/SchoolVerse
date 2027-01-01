import { useSearchParams } from 'react-router';
import type { GstProfileDTO, GstRegistrationDTO } from '@shared';
import { Combobox } from '@/components/ui/combobox';
import { formatMonth, todayLocal } from '@/lib/format';
import { useStudentContext } from '../students/context';
import type { GstScope } from './api';

/** `2026-11` moved by some months. */
export function addMonths(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** Does this campus use this number? A campus's own number wins over one that covers "every other campus". */
export function numberCovers(all: GstRegistrationDTO[], number: GstRegistrationDTO, campusId: string): boolean {
  if (number.locationIds.length > 0) return number.locationIds.includes(campusId);
  return !all.some((r) => r.registrationId !== number.registrationId && r.active && r.locationIds.includes(campusId));
}

/** Newest first, from the number's first month to this month (or its last one). */
function monthsOf(number: GstRegistrationDTO, thisMonth: string): string[] {
  const first = number.startDate.slice(0, 7);
  const ended = number.endDate?.slice(0, 7);
  let month = ended && ended < thisMonth ? ended : thisMonth;
  const out: string[] = [];
  for (; month >= first && out.length < 60; month = addMonths(month, -1)) out.push(month);
  return out.length ? out : [first];
}

export interface GstPlace {
  number: GstRegistrationDTO;
  numbers: GstRegistrationDTO[];
  month: string;
  months: string[];
  scope: GstScope;
  /** The address of a GST tab at the same number and month (or at the month that is given). */
  link: (params: Record<string, string>) => string;
  setMonth: (month: string) => void;
  setNumber: (registrationId: string) => void;
}

/**
 * Which GST number and month the page shows. Both live in the address, so opening something and coming back never loses the place. It starts
 * on last month, because that is the one a return is due for. Null: the school never had a GST number.
 */
export function useGstPlace(profile: GstProfileDTO | undefined): GstPlace | null {
  const [params, setParams] = useSearchParams();
  const { locations } = useStudentContext();
  const all = profile?.registrations ?? [];
  const mine = all.filter((r) => locations.some((l) => numberCovers(all, r, l.locationId)));
  const numbers = mine.length ? mine : all;
  const number = numbers.find((r) => r.registrationId === params.get('number')) ?? numbers.find((r) => r.active) ?? numbers[0];
  if (!number) return null;

  const thisMonth = todayLocal().slice(0, 7);
  const months = monthsOf(number, thisMonth);
  const asked = params.get('month');
  const last = addMonths(thisMonth, -1);
  const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : months.includes(last) ? last : months[0]!;
  const place = { month, ...(numbers.length > 1 ? { number: number.registrationId } : {}) };
  // A panel or a page of the old place means nothing in the new one.
  const move = (to: Record<string, string>) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      for (const key of ['open', 'page', 'return', 'step']) next.delete(key);
      for (const [k, v] of Object.entries(to)) next.set(k, v);
      return next;
    });
  return {
    number, numbers, month, months: months.includes(month) ? months : [month, ...months], scope: { registrationId: number.registrationId, month },
    link: (to) => `/finance/gst?${new URLSearchParams({ ...place, ...to }).toString()}`,
    setMonth: (m) => move({ month: m }),
    setNumber: (id) => move({ number: id }),
  };
}

/** "GST number 03AAAAA0000A1ZC · November 2026": always on top of the month's screens. The number is a choice only when there are two. */
export function GstPlaceBar({ place }: { place: GstPlace }) {
  return (
    <div role="group" aria-label="GST number and month" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Combobox aria-label="GST month" className="h-10 w-48" value={place.month} onChange={place.setMonth} options={place.months.map((m) => ({ value: m, label: formatMonth(m) }))} searchPlaceholder="Search months…" />
      {place.numbers.length > 1 ? (
        <Combobox aria-label="GST number" className="h-10 w-64" value={place.number.registrationId} onChange={place.setNumber} options={place.numbers.map((r) => ({ value: r.registrationId, label: r.gstin, hint: r.stateName ?? undefined }))} searchPlaceholder="Search GST numbers…" />
      ) : (
        <span className="text-sm text-muted">
          GST number <b className="text-ink">{place.number.gstin}</b>
        </span>
      )}
    </div>
  );
}
