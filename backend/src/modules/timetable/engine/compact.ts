import type { Weekday } from '@shared';
import type { EntryRec, PeriodRec, Snapshot } from './types';

/**
 * How compact a class's day is. An empty period is not a clash, so the checker never mentions it, but a class should start at the first
 * period and have no empty periods in the middle. The slot ranking and Smart Draft's last step (`tidy.ts`) both measure it here.
 */

/** Every lesson a section's students sit in on a day: its own and those of the Teaching Groups that draw from it. */
export function dayOf(snap: Snapshot, sectionId: string, day: Weekday): EntryRec[] {
  return [...snap.board.ofSection(sectionId, day), ...snap.board.groupLessons(day).filter((e) => e.groupId && !e.sectionIds.includes(sectionId) && snap.groups.get(e.groupId)?.sectionPool.includes(sectionId))];
}

export const indexesOf = (snap: Snapshot, lessons: EntryRec[]) => new Set(lessons.map((e) => snap.periods.get(e.periodId)?.lessonIndex ?? -1).filter((i) => i >= 0));

/** Empty periods before the last lesson of the day, a late start included. Period 1 and 4 only: two. */
export const emptyIn = (used: Set<number>) => (used.size === 0 ? 0 : Math.max(...used) + 1 - used.size);

/** How many empty periods a lesson in this slot would add to the section's day. Below zero: it fills some. */
export function emptyPeriodsAdded(snap: Snapshot, sectionId: string, day: Weekday, periods: PeriodRec[]): number {
  const used = indexesOf(snap, dayOf(snap, sectionId, day));
  const before = emptyIn(used);
  for (const p of periods) if (p.lessonIndex >= 0) used.add(p.lessonIndex);
  return emptyIn(used) - before;
}
