import type { ClientSession } from 'mongoose';
import { DEFAULT_OPERATING_DAYS, type Weekday } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { School, type SchoolDoc } from '../school/school.model';
import { Location, type LocationDoc } from './location.model';

/**
 * The days a campus is open. The school has a default (School Profile) and a campus can have its own. This is the only place they are set:
 * modules that keep a working copy (the timetable setups) register here and are updated in the same transaction.
 */

export const schoolDaysOf = (location: Pick<LocationDoc, 'schoolDaysOverride'> | null, school: Pick<SchoolDoc, 'defaultSchoolDays'> | null): Weekday[] => {
  if (location?.schoolDaysOverride?.length) return location.schoolDaysOverride;
  return school?.defaultSchoolDays?.length ? school.defaultSchoolDays : DEFAULT_OPERATING_DAYS;
};

export async function campusSchoolDays(ctx: ServiceContext, locationId: string, db?: ClientSession): Promise<Weekday[]> {
  const location = await Location.findOne({ _id: locationId, tenantId: ctx.tenantId }).select('schoolDaysOverride').session(db ?? null).lean<Pick<LocationDoc, 'schoolDaysOverride'>>();
  const school = await School.findOne({ tenantId: ctx.tenantId }).select('defaultSchoolDays').session(db ?? null).lean<Pick<SchoolDoc, 'defaultSchoolDays'>>();
  return schoolDaysOf(location, school);
}

export interface SchoolDaysChange {
  locationId: string;
  locationName: string;
  days: Weekday[];
  /** The form field a refusal belongs to. */
  field: 'defaultSchoolDays' | 'schoolDaysOverride';
}
/** Runs inside the transaction that saves the days. Throwing refuses the whole change. */
type SchoolDaysListener = (ctx: ServiceContext, change: SchoolDaysChange, db: ClientSession) => Promise<void>;

const listeners = new Map<string, SchoolDaysListener>();

export function onSchoolDaysChange(key: string, listener: SchoolDaysListener) {
  listeners.set(key, listener);
}

export async function applySchoolDays(ctx: ServiceContext, change: SchoolDaysChange, db: ClientSession): Promise<void> {
  for (const listener of listeners.values()) await listener(ctx, change, db);
}

/** The school default changed: every campus without its own days follows it. */
export async function applySchoolDefaultDays(ctx: ServiceContext, days: Weekday[], db: ClientSession): Promise<void> {
  const campuses = await Location.find({ tenantId: ctx.tenantId, schoolDaysOverride: null, status: { $ne: 'ARCHIVED' } }).select('displayName').sort({ displayName: 1 }).session(db).lean<Pick<LocationDoc, '_id' | 'displayName'>[]>();
  for (const c of campuses) await applySchoolDays(ctx, { locationId: c._id, locationName: c.displayName, days, field: 'defaultSchoolDays' }, db);
}
