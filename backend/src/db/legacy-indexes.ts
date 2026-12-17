import mongoose from 'mongoose';
import { logger } from '../core/logger';

/**
 * Unique indexes that older versions of the app created and the current one must not have. Mongoose builds new indexes by itself but never
 * removes old ones, so an existing database would keep refusing rows that are allowed now. Only indexes are touched, never data, and
 * running it again does nothing. A new database never has them.
 */
const LEGACY = [
  // One timetable setup per campus and year. A version started from scratch now has a setup of its own.
  { collection: 'timetable_plans', name: 'tenantId_1_locationId_1_academicSessionId_1' },
  // One open draft per plan. Several drafts can be worked on side by side now.
  { collection: 'timetable_versions', name: 'tenantId_1_planId_1' },
];

export async function dropLegacyIndexes(): Promise<string[]> {
  const db = mongoose.connection.db;
  if (!db) return [];
  const dropped: string[] = [];
  for (const { collection, name } of LEGACY) {
    try {
      const indexes = await db.collection(collection).indexes();
      if (!indexes.some((i) => i.name === name && i.unique)) continue;
      await db.collection(collection).dropIndex(name);
      dropped.push(`${collection}.${name}`);
    } catch (err) {
      // 26: the collection does not exist yet. 27: another server dropped the index a moment ago.
      const code = (err as { code?: number }).code;
      if (code !== 26 && code !== 27) logger.warn({ err, collection, name }, 'Could not drop an old index');
    }
  }
  if (dropped.length > 0) logger.info({ dropped }, 'Dropped old indexes that are no longer used');
  return dropped;
}
