/** Date-only (`YYYY-MM-DD`) helpers. They never shift by time zone, so a date stays the same calendar day everywhere. */

/** Today's date (`YYYY-MM-DD`) in an IANA time zone. */
export function todayIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** `YYYY-MM-DD` plus or minus whole days. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A date typed by a person or written by a bank or the GST portal (`2026-11-05`, `05/11/2026`, `5-Nov-2026`) as `YYYY-MM-DD`. Null when it is not a real day. */
export function parseDayText(text: string): string | null {
  const t = text.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  else if ((m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/.exec(t))) [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  else if ((m = /^(\d{1,2})[ \-/]([A-Za-z]{3})[a-z]*[ \-/](\d{4})$/.exec(t))) [d, mo, y] = [Number(m[1]), MONTH_NAMES.indexOf(m[2]!.toLowerCase()) + 1, Number(m[3])] as [number, number, number];
  else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const iso = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return new Date(`${iso}T00:00:00Z`).getUTCDate() === d ? iso : null;
}

/** A month typed by a person, or changed by a spreadsheet: `2026-11`, `11/2026`, `112026`, `Nov-26` or `November 2026` as `YYYY-MM`. */
export function parseMonthText(text: string): string | null {
  const t = text.trim();
  const make = (y: string, month: number) => (month >= 1 && month <= 12 ? `${y.length === 2 ? `20${y}` : y}-${String(month).padStart(2, '0')}` : null);
  let m = /^(\d{4})[-/](\d{1,2})$/.exec(t);
  if (m) return make(m[1]!, Number(m[2]));
  if ((m = /^(\d{1,2})[-/]?(\d{4})$/.exec(t))) return make(m[2]!, Number(m[1]));
  if ((m = /^([A-Za-z]{3})[a-z]*[ \-/']*(\d{4}|\d{2})$/.exec(t))) return make(m[2]!, MONTH_NAMES.indexOf(m[1]!.toLowerCase()) + 1);
  return null;
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
