import { checkChange, issuesFor } from './check';
import { dayOf, emptyIn, indexesOf } from './compact';
import { namerOf } from './messages';
import { slotsFor } from './rank';
import type { EntryRec, Op, Snapshot } from './types';

/**
 * A class's day should start at the first period and run without empty periods in the middle. The clash checker does not care about that
 * (an empty period is not a clash), so Smart Draft measures it here and moves its own lessons until the days are as compact and as even
 * as it can make them. There is no chance in it: the same lessons always end up in the same places.
 */

/** Empty periods matter most, then a subject twice on one day, then days of very different length (for the class, and a little for the teacher). */
const COST = { empty: 10, repeat: 15, sectionDay: 1, teacherDay: 0.25 };
const MAX_PASSES = 12;

type Place = Pick<EntryRec, 'weekday' | 'sectionIds' | 'teachers'>;

function costAround(snap: Snapshot, places: Place[]): number {
  let cost = 0;
  const seen = new Set<string>();
  const once = (key: string) => !seen.has(key) && Boolean(seen.add(key));
  for (const p of places) {
    for (const s of p.sectionIds) {
      if (!once(`s|${s}|${p.weekday}`)) continue;
      const lessons = dayOf(snap, s, p.weekday);
      cost += COST.empty * emptyIn(indexesOf(snap, lessons)) + COST.sectionDay * lessons.length ** 2;
      const subjects = lessons.filter((e) => e.subjectOfferingId).map((e) => e.subjectOfferingId);
      cost += COST.repeat * (subjects.length - new Set(subjects).size);
    }
    for (const t of p.teachers) if (once(`t|${t.employeeId}|${p.weekday}`)) cost += COST.teacherDay * snap.board.ofTeacher(t.employeeId, p.weekday).length ** 2;
  }
  return cost;
}

/** Lessons placed for a reason other than "it was free" stay: a wished-for time of day, a teacher's preferred time, a double period. */
function mayMove(snap: Snapshot, e: EntryRec): boolean {
  if (e.isFixed || e.groupId || e.sectionIds.length !== 1 || !e.subjectOfferingId) return false;
  const values = snap.requirements.forSection(e.sectionIds[0]!, e.subjectOfferingId);
  if (values && (values.doubleMode !== 'NONE' || values.preferredBand !== 'ANY')) return false;
  return !e.teachers.some((t) => (snap.availability.get(t.employeeId) ?? []).some((a) => a.kind === 'PREFERRED' && a.weekday === e.weekday && a.startMin < e.endMin && e.startMin < a.endMin));
}

const warningsOf = (snap: Snapshot, e: EntryRec) => issuesFor(snap, e).filter((i) => i.severity === 'WARNING').length;

/**
 * The quick part. A step is either a lesson moving to a free period, or two lessons of one
 * teacher trading times. A step is taken only when the week gets better, nothing clashes and no new warning appears.
 */
function moveOneByOne(snap: Snapshot, mine: ReadonlySet<string>, deadline: number): void {
  const n = namerOf(snap);
  const order = snap.plan.operatingDays;
  const stable = (e: EntryRec) => `${n.lesson(e)}|${order.indexOf(e.weekday)}|${String(e.startMin).padStart(5, '0')}`;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    let better = false;
    const lessons = [...mine].map((id) => snap.board.get(id)).filter((e): e is EntryRec => Boolean(e) && mayMove(snap, e!)).map((e) => ({ id: e.id, key: stable(e) })).sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
    for (const { id } of lessons) {
      if (Date.now() > deadline) return;
      const e = snap.board.get(id)!;
      const section = snap.facts.sectionOf.get(e.sectionIds[0]!);
      if (!section) continue;
      const options: { ops: Op[]; gain: number; touched: EntryRec[] }[] = [];
      for (const slot of slotsFor(snap, { classOfferingId: section.classOfferingId, bellSectionId: section._id })) {
        if (slot.weekday === e.weekday && slot.period.id === e.periodId) continue;
        const at = { weekday: slot.weekday, startMin: slot.period.startMin, endMin: slot.period.endMin };
        const meets = (o: EntryRec) => o.id !== e.id && o.startMin < at.endMin && at.startMin < o.endMin;
        if (dayOf(snap, section._id, slot.weekday).some(meets)) continue;
        const ops: Op[] = [{ type: 'update', id: e.id, patch: { weekday: slot.weekday, periodId: slot.period.id } }];
        const touched = [e];
        const busy = e.teachers.flatMap((t) => snap.board.ofTeacher(t.employeeId, slot.weekday).filter(meets));
        if (busy.length > 1) continue;
        const other = busy[0];
        if (other) {
          // The teacher is with another class then. If that lesson is ours too, the two can trade times.
          if (!mine.has(other.id) || !mayMove(snap, other) || other.periodId !== slot.period.id) continue;
          if (dayOf(snap, other.sectionIds[0]!, e.weekday).some((o) => o.id !== other.id && o.startMin < e.endMin && e.startMin < o.endMin)) continue;
          ops.push({ type: 'update', id: other.id, patch: { weekday: e.weekday, periodId: e.periodId } });
          touched.push(other);
        }
        const places: Place[] = touched.flatMap((x) => [x, { ...x, weekday: slot.weekday }, { ...x, weekday: e.weekday }]);
        const before = costAround(snap, places);
        const revert = snap.board.apply(ops, snap.periods);
        const after = costAround(snap, places);
        revert();
        if (before - after > 0.001) options.push({ ops, gain: before - after, touched });
      }
      options.sort((a, b) => b.gain - a.gain);
      for (const o of options.slice(0, 6)) {
        const outcome = checkChange(snap, o.ops);
        if (outcome.blockers.length > 0 || outcome.warnings.length > o.touched.reduce((c, x) => c + warningsOf(snap, snap.board.get(x.id)!), 0)) continue;
        snap.board.apply(o.ops, snap.periods);
        better = true;
        break;
      }
    }
    if (!better) break;
  }
}

const SHAKE_STEPS = 20_000;
/** The numbers come from a fixed sequence, so every run makes the same choices. */
function sequence(): (below: number) => number {
  let state = 0x5c4001;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * below);
  };
}

/**
 * The thorough part, only while some class still has an empty period or very uneven days. Moving one lesson is often not enough: the teacher is with another
 * class, whose lesson must go somewhere too. So everything linked by a class, a teacher or a room in two periods changes places together
 * (that can never double-book anyone). A step that makes the week a little worse is allowed on the way, less and less, and the best week
 * found is the one that stays.
 */
function tradeLinked(snap: Snapshot, mine: ReadonlySet<string>, deadline: number): void {
  const n = namerOf(snap);
  const days = snap.plan.operatingDays;
  const lessons = [...mine]
    .map((id) => snap.board.get(id))
    .filter((e): e is EntryRec => Boolean(e) && mayMove(snap, e!))
    .map((e) => ({ id: e.id, section: e.sectionIds[0]!, key: `${n.lesson(e)}|${days.indexOf(e.weekday)}|${String(e.startMin).padStart(5, '0')}` }))
    .sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
  const sections = [...new Set(lessons.map((l) => l.section))];
  const perSection = new Map(sections.map((s) => [s, lessons.filter((l) => l.section === s).map((l) => l.id)]));
  const slots = new Map(sections.map((s) => [s, slotsFor(snap, { classOfferingId: snap.facts.sectionOf.get(s)!.classOfferingId, bellSectionId: s })]));
  /** Classes whose week is not right yet: an empty period, or one day at least two lessons longer than another. */
  const unfinished = () =>
    sections.filter((s) => {
      const week = days.map((d) => dayOf(snap, s, d));
      const sizes = week.map((list) => list.length);
      return week.some((list) => emptyIn(indexesOf(snap, list)) > 0) || Math.max(...sizes) - Math.min(...sizes) > 1;
    });
  let open = unfinished();
  if (open.length === 0) return;

  const pick = sequence();
  const placeOf = (id: string) => ({ id, weekday: snap.board.get(id)!.weekday, periodId: snap.board.get(id)!.periodId });
  let now = 0;
  let best = 0;
  let kept = lessons.map((l) => placeOf(l.id));
  for (let step = 0; step < SHAKE_STEPS && open.length > 0 && Date.now() <= deadline; step += 1) {
    const ids = perSection.get(open[pick(open.length)]!)!;
    const e = snap.board.get(ids[pick(ids.length)]!)!;
    const choices = slots.get(e.sectionIds[0]!)!;
    const to = choices[pick(choices.length)]!;
    const home = snap.periods.get(e.periodId)!;
    if ((to.weekday === e.weekday && to.period.id === e.periodId) || to.period.templateId !== home.templateId) continue;

    // Everything that has to change places along with it.
    const linked = new Map<string, EntryRec>([[e.id, e]]);
    let possible = true;
    for (const x of linked.values()) {
      const here = x.weekday === e.weekday && x.periodId === e.periodId;
      const there = here ? { weekday: to.weekday, startMin: to.period.startMin, endMin: to.period.endMin, periodId: to.period.id } : { weekday: e.weekday, startMin: home.startMin, endMin: home.endMin, periodId: home.id };
      const inTheWay = [...dayOf(snap, x.sectionIds[0]!, there.weekday), ...x.teachers.flatMap((t) => snap.board.ofTeacher(t.employeeId, there.weekday)), ...(x.spaceId ? snap.board.ofRoom(x.spaceId, there.weekday) : [])].filter((o) => o.id !== x.id && o.startMin < there.endMin && there.startMin < o.endMin);
      for (const o of inTheWay) {
        if (linked.has(o.id)) continue;
        if (!mine.has(o.id) || !mayMove(snap, o) || o.periodId !== there.periodId || linked.size >= 12) possible = false;
        linked.set(o.id, o);
      }
      if (!possible) break;
    }
    if (!possible) continue;

    const group = [...linked.values()];
    const ops: Op[] = group.map((x) => ({ type: 'update', id: x.id, patch: x.weekday === e.weekday && x.periodId === e.periodId ? { weekday: to.weekday, periodId: to.period.id } : { weekday: e.weekday, periodId: e.periodId } }));
    const places: Place[] = group.flatMap((x) => [{ ...x, weekday: e.weekday }, { ...x, weekday: to.weekday }]);
    const before = costAround(snap, places);
    const revert = snap.board.apply(ops, snap.periods);
    const change = costAround(snap, places) - before;
    revert();
    const allowance = 12 * (1 - step / SHAKE_STEPS);
    if (change > 0 && now + change - best > allowance) continue;
    const outcome = checkChange(snap, ops);
    if (outcome.blockers.length > 0 || outcome.warnings.length > group.reduce((c, x) => c + warningsOf(snap, x), 0)) continue;
    snap.board.apply(ops, snap.periods);
    now += change;
    open = unfinished();
    if (now < best - 0.001) {
      best = now;
      kept = lessons.map((l) => placeOf(l.id));
    }
  }
  // Back to the best week. The places are set all at once, so the lessons never get in each other's way.
  if (now !== best) snap.board.apply(kept.map((k) => ({ type: 'update', id: k.id, patch: { weekday: k.weekday, periodId: k.periodId } })), snap.periods);
}

/** Closes the empty periods and evens out the days of the lessons in `mine` (the ones this run made), in place. */
export function tidyWeek(snap: Snapshot, mine: ReadonlySet<string>, deadline: number): void {
  moveOneByOne(snap, mine, deadline);
  tradeLinked(snap, mine, deadline);
  moveOneByOne(snap, mine, deadline);
}
