import type { AttendanceStatus, DayStatus, ShortageDTO, ShortageState, StatusWeights } from '@shared';

/**
 * The official arithmetic, with no database: a day's result from its marks, the percentage, and the shortage state. Every number comes
 * from submitted marks and the rules' weights. A percentage is never typed, never rounded up, and is N/A (null) when nothing counts.
 */

export const weightOf = (weights: StatusWeights, status: AttendanceStatus): number | null => weights[status] ?? null;

/** One day from its marks: the roll call (one mark) or the lessons held (Period mode). A status "not counted" leaves the total. */
export function dayResult(statuses: AttendanceStatus[], weights: StatusWeights): { status: DayStatus; eligible: number; attended: number } {
  const counted = statuses.filter((s) => weightOf(weights, s) !== null);
  const distinct = new Set(statuses);
  return {
    status: distinct.size === 1 ? statuses[0]! : 'PARTIAL',
    eligible: counted.length,
    attended: counted.reduce((n, s) => n + (weightOf(weights, s) ?? 0), 0),
  };
}

/** attended ÷ eligible × 100, to two decimals. N/A = null. */
export function percentOf(attended: number, eligible: number): number | null {
  if (eligible <= 0) return null;
  return Math.round((attended / eligible) * 10_000) / 100;
}

/** "18" or "17.5": a half day shows as a half. */
export const amount = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

/** "Present on 18 of 20 school days" (or lessons); "No attendance yet" when nothing counts. */
export function statsText(attended: number, eligible: number, unit: 'DAYS' | 'LESSONS'): string {
  if (eligible <= 0) return 'No attendance yet';
  return `Present on ${amount(attended)} of ${amount(eligible)} ${unit === 'LESSONS' ? (eligible === 1 ? 'lesson' : 'lessons') : eligible === 1 ? 'school day' : 'school days'}`;
}

/**
 * Meets / Approaching / At risk / Not enough data. A warning for people to look at, never an exam decision. Worked out from the exact
 * share (74.996% is below a 75% line even though it shows as 75%).
 *   at or above line + margin → MEETS; at or above the line → APPROACHING; below → AT_RISK; under `minDays` counted days → NOT_ENOUGH_DATA.
 */
export function shortageOf(attended: number, eligible: number, rule: { line: number; margin: number; minDays: number }): ShortageDTO {
  const base = { line: rule.line, margin: rule.margin, minDays: rule.minDays };
  const percent = eligible > 0 ? (attended / eligible) * 100 : null;
  let state: ShortageState;
  if (percent === null || eligible < rule.minDays) state = 'NOT_ENOUGH_DATA';
  else if (percent < rule.line) state = 'AT_RISK';
  else if (percent < rule.line + rule.margin) state = 'APPROACHING';
  else state = 'MEETS';
  const message =
    state === 'NOT_ENOUGH_DATA'
      ? `Fewer than ${rule.minDays} days counted so far, so there is no shortage warning yet.`
      : state === 'AT_RISK'
        ? `Below the ${rule.line}% line. Talk to the family; this is a warning, not an exam decision.`
        : state === 'APPROACHING'
          ? `Within ${rule.margin} points of the ${rule.line}% line.`
          : `At or above the ${rule.line}% line.`;
  return { state, ...base, message };
}

/** Shortage order for lists: the ones that need a look first. */
export const SHORTAGE_ORDER: Record<ShortageState, number> = { AT_RISK: 0, APPROACHING: 1, NOT_ENOUGH_DATA: 2, MEETS: 3 };
