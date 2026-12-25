import { DEFAULT_OPERATING_DAYS, plural, WEEKDAY_LABELS, type Weekday } from '@shared';
import { AppError } from '../../core/errors';
import { logger } from '../../core/logger';
import { SKIP_TENANT_SCOPE } from '../../db/plugins/tenant-scope';
import { systemContext, type ServiceContext } from '../../platform/rbac/tenant-context';
import { AcademicSession } from '../academic/session.model';
import { Location } from '../locations/location.model';
import { onSchoolDaysChange } from '../locations/school-days';
import { School } from '../school/school.model';
import { todayFor } from '../staff/status';
import { emitTimetableEvent, recordTimetableAudit } from './audit';
import { TimetablePlan, type TimetablePlanDoc } from './models';
import { sortDays } from './plan.service';
import { setupOn } from './setup';
import { findPeriodUsage } from './usage';

/**
 * School days are set in School Setup (the school default, or a campus's own). Each timetable setup keeps a copy in `operatingDays`, so a
 * closed year still shows the days it ran on. This keeps the copies of every open year the same as the campus.
 */

const sameDays = (a: readonly Weekday[], b: readonly Weekday[]) => sortDays(a).join() === sortDays(b).join();

/** The setups of a campus that still follow it: not archived, and in a year that is not closed. */
async function livePlans(ctx: ServiceContext, locationId: string, db?: import('mongoose').ClientSession): Promise<TimetablePlanDoc[]> {
  const plans = await TimetablePlan.find({ tenantId: ctx.tenantId, locationId, status: { $ne: 'ARCHIVED' } }).sort({ effectiveFrom: -1, setupNumber: 1 }).session(db ?? null).lean<TimetablePlanDoc[]>();
  const open = await AcademicSession.find({ tenantId: ctx.tenantId, _id: { $in: plans.map((p) => p.academicSessionId) }, status: { $nin: ['CLOSED', 'ARCHIVED'] } }).select('_id').session(db ?? null).lean<{ _id: string }[]>();
  return plans.filter((p) => open.some((s) => s._id === p.academicSessionId));
}

/** The first day that would close while lessons are still on it, or null. */
async function dayInUse(ctx: ServiceContext, plan: TimetablePlanDoc, days: Weekday[]) {
  for (const weekday of sortDays(plan.operatingDays.filter((d) => !days.includes(d)))) {
    const usage = await findPeriodUsage({ tenantId: ctx.tenantId, planId: plan._id, weekday });
    if (usage.count > 0) return { weekday, ...usage };
  }
  return null;
}

export function registerTimetableSchoolDays() {
  onSchoolDaysChange('timetable.plans', async (ctx, change, db) => {
    const days = sortDays(change.days);
    for (const plan of await livePlans(ctx, change.locationId, db)) {
      if (sameDays(plan.operatingDays, days)) continue;
      const used = await dayInUse(ctx, plan, days);
      if (used) {
        const them = used.count === 1 ? 'it' : 'them';
        const message = `${change.locationName} has ${plural(used.count, 'lesson')} on ${WEEKDAY_LABELS[used.weekday]} in its timetable. Take ${them} out first. If that timetable is published, create a revision without ${them} and publish it.`;
        throw new AppError('OPERATING_DAY_IN_USE', message, { fields: { [change.field]: message }, locationId: change.locationId, weekday: used.weekday, count: used.count, examples: used.examples });
      }
      await TimetablePlan.updateOne({ _id: plan._id, tenantId: ctx.tenantId }, { $set: { operatingDays: days, updatedBy: ctx.userId }, $inc: { version: 1 } }, { session: db });
      await recordTimetableAudit(ctx, db, { entityType: 'timetable_plan', entityId: plan._id, action: 'timetable_plan.updated', changes: [{ field: 'operatingDays', from: sortDays(plan.operatingDays), to: days }], planId: plan._id, locationId: plan.locationId });
      await emitTimetableEvent(db, ctx.tenantId, 'timetable.plan.updated', { planId: plan._id });
    }
  });
}

/**
 * For databases from before school days moved to School Setup, when each timetable setup had its own. Runs at server start, once per
 * school (a school with `defaultSchoolDays` is done). The days each campus really follows are kept: they become the school default when
 * every campus agrees, else the campus's own days. A setup with lessons on a day that would close is left as it is.
 */
export async function backfillSchoolDays(): Promise<number> {
  const schools = await School.find({ defaultSchoolDays: { $exists: false } }).setOptions(SKIP_TENANT_SCOPE).select('tenantId').lean<{ _id: string; tenantId: string }[]>();
  for (const school of schools) {
    const ctx = systemContext(school.tenantId);
    const today = await todayFor(ctx);
    const campuses = new Map<string, { plans: TimetablePlanDoc[]; days: Weekday[] }>();
    for (const locationId of await TimetablePlan.distinct('locationId', { tenantId: ctx.tenantId })) {
      const plans = await livePlans(ctx, locationId);
      const year = plans.find((p) => p.effectiveFrom <= today && today <= p.effectiveTo) ?? plans[0];
      const inUse = year ? await setupOn(ctx, year, today) : null;
      const days = inUse?.operatingDays.length ? inUse.operatingDays : plans.find((p) => p.operatingDays.length > 0)?.operatingDays;
      if (days) campuses.set(locationId, { plans, days: sortDays(days) });
    }
    const all = [...campuses.values()];
    const schoolDays = all[0] && all.every((c) => sameDays(c.days, all[0]!.days)) ? all[0].days : DEFAULT_OPERATING_DAYS;
    for (const [locationId, { plans, days }] of campuses) {
      if (!sameDays(days, schoolDays)) await Location.updateOne({ _id: locationId, tenantId: ctx.tenantId }, { $set: { schoolDaysOverride: days } });
      for (const plan of plans) {
        if (sameDays(plan.operatingDays, days) || (await dayInUse(ctx, plan, days))) continue;
        await TimetablePlan.updateOne({ _id: plan._id, tenantId: ctx.tenantId }, { $set: { operatingDays: days } });
      }
    }
    await School.updateOne({ _id: school._id, tenantId: ctx.tenantId }, { $set: { defaultSchoolDays: schoolDays } });
  }
  if (schools.length > 0) logger.info({ schools: schools.length }, 'Moved school days from the timetable to School Setup');
  return schools.length;
}
