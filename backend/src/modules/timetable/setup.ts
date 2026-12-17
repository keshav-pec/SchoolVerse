import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { setupsOf } from './guards';
import { TimetableVersion, type TimetablePlanDoc, type TimetableVersionDoc } from './models';

/**
 * Which setup counts. A campus and year may have several (see `setupsOf`), and only a published version makes one real. Everything that
 * reads the timetable for a date (Daily Operations, the views, Attendance, Exams) asks here, so a half-filled setup of a draft is never
 * mistaken for the school's own.
 */

type Window = Pick<TimetableVersionDoc, 'planId' | 'effectiveFrom' | 'effectiveTo' | 'versionNumber'>;

const publishedOf = (ctx: ServiceContext, plans: TimetablePlanDoc[]) =>
  TimetableVersion.find({ tenantId: ctx.tenantId, planId: { $in: plans.map((p) => p._id) }, status: 'PUBLISHED' }).select('planId effectiveFrom effectiveTo versionNumber').lean<Window[]>().exec();

/** Out of a mixed list of plans: for each campus and year, the ones with a published version, or the first one when nothing is published. */
export async function plansInUse(ctx: ServiceContext, plans: TimetablePlanDoc[]): Promise<TimetablePlanDoc[]> {
  if (plans.length < 2) return plans;
  const live = new Set((await publishedOf(ctx, plans)).map((v) => v.planId));
  const groups = new Map<string, TimetablePlanDoc[]>();
  for (const p of [...plans].sort((a, b) => (a.setupNumber ?? 1) - (b.setupNumber ?? 1))) groups.set(`${p.locationId}|${p.academicSessionId}`, [...(groups.get(`${p.locationId}|${p.academicSessionId}`) ?? []), p]);
  return [...groups.values()].flatMap((group) => (group.some((p) => live.has(p._id)) ? group.filter((p) => live.has(p._id)) : group.slice(0, 1)));
}

/** The setup behind the timetable that runs on a date. Nothing runs then: the next one to start, else the last one, else the first setup. */
export async function setupOn(ctx: ServiceContext, of: Pick<TimetablePlanDoc, 'locationId' | 'academicSessionId'>, date: string): Promise<TimetablePlanDoc | null> {
  const plans = (await setupsOf(ctx, of)).filter((p) => p.status !== 'ARCHIVED');
  if (plans.length < 2) return plans[0] ?? null;
  const windows = (await publishedOf(ctx, plans)).filter((v) => v.effectiveFrom && (!v.effectiveTo || v.effectiveTo >= v.effectiveFrom)).sort((a, b) => a.effectiveFrom!.localeCompare(b.effectiveFrom!) || a.versionNumber - b.versionNumber);
  const running = windows.find((v) => v.effectiveFrom! <= date && (!v.effectiveTo || date <= v.effectiveTo)) ?? windows.find((v) => v.effectiveFrom! > date) ?? windows.at(-1);
  return plans.find((p) => p._id === running?.planId) ?? plans[0]!;
}
