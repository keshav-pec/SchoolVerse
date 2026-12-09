import type { ClientSession } from 'mongoose';
import type { AuditChangeDTO, AuditEntityType, OPS_EVENT_TYPES, SCHEDULE_EVENT_TYPES, TIMETABLE_EVENT_TYPES } from '@shared';
import { actorFrom, type ServiceContext } from '../../platform/rbac/tenant-context';
import { recordAudit } from '../audit/audit.service';
import { OutboxEvent } from '../spaces/space.models';

/** Every change writes its audit row (and any domain event) in the caller's transaction, so they commit or roll back together. */

export function recordTimetableAudit(
  ctx: ServiceContext,
  db: ClientSession,
  event: { entityType: AuditEntityType; entityId: string; action: string; changes?: AuditChangeDTO[]; planId?: string; locationId?: string; metadata?: Record<string, unknown> },
) {
  return recordAudit(
    {
      tenantId: ctx.tenantId,
      entityType: event.entityType,
      entityId: event.entityId,
      action: event.action,
      actor: actorFrom(ctx),
      changes: event.changes ?? [],
      metadata: { ...(event.planId ? { planId: event.planId } : {}), ...(event.locationId ? { locationId: event.locationId } : {}), ...event.metadata },
      requestId: ctx.requestId,
    },
    db,
  );
}

/** Every event name the timetable writes. The lists live in `@shared`, one per part of the module. */
export type TimetableEventType = (typeof TIMETABLE_EVENT_TYPES | typeof SCHEDULE_EVENT_TYPES | typeof OPS_EVENT_TYPES)[number];

/** Domain events go to `outbox_events`. There is no message broker yet; the payload carries ids only. */
export async function emitTimetableEvent(db: ClientSession, tenantId: string, type: TimetableEventType, payload: Record<string, unknown>) {
  await OutboxEvent.create([{ tenantId, type, payload }], { session: db });
}
