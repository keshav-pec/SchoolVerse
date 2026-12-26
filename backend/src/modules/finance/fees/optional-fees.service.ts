import type { OptionalFeeRowDTO, OptionalFeesDTO, OptionalFeesQuery, OptionalFeesResultDTO, UpdateOptionalFeesData } from '@shared';
import { withTransaction } from '../../../db/transaction';
import type { ServiceContext } from '../../../platform/rbac/tenant-context';
import { assertLocationAccess, auditFinance, financeCtx, type FinanceCtx } from '../core/context';
import { studentLabels } from '../core/people';
import { loadCandidates, type Candidate } from './assignment.service';
import { FeeHead, FeePlan, FeePlanItem, FeePlanVersion, StudentFeeAssignment, type FeePlanItemDoc, type StudentFeeAssignmentDoc } from './models';

/**
 * Who pays an optional fee such as Transport, for a whole class or campus at once (FEE-04). A tick is stored on the student's fee
 * assignment, the same place the student's own Fee Options uses. It counts from the next bill; bills already made never change.
 */

interface Loaded {
  candidates: Candidate[];
  assignments: Map<string, StudentFeeAssignmentDoc>;
  planOfVersion: Map<string, string>;
  planName: Map<string, string>;
  /** The optional lines of the version each plan runs now. */
  currentItems: FeePlanItemDoc[];
  /** Every item a student has ticked, from any version, so old ticks are read by fee type. */
  ticked: Map<string, FeePlanItemDoc>;
}

async function load(f: FinanceCtx, query: { sessionId: string; locationId: string; classId?: string | undefined; studentIds?: string[] | undefined }): Promise<Loaded> {
  const candidates = await loadCandidates(f, query);
  const plans = await FeePlan.find({ tenantId: f.tenantId, legalEntityId: f.legalEntityId, sessionId: query.sessionId }).select('name').lean<{ _id: string; name: string }[]>();
  const [assignments, versions] = await Promise.all([
    StudentFeeAssignment.find({ tenantId: f.tenantId, sessionId: query.sessionId, locationId: query.locationId, state: 'OPEN', studentId: { $in: candidates.map((c) => c.enrollment.studentId) } }).lean<StudentFeeAssignmentDoc[]>(),
    FeePlanVersion.find({ tenantId: f.tenantId, planId: { $in: plans.map((p) => p._id) } }).select('planId state').lean<{ _id: string; planId: string; state: string }[]>(),
  ]);
  const [currentItems, ticked] = await Promise.all([
    FeePlanItem.find({ tenantId: f.tenantId, versionId: { $in: versions.filter((v) => v.state === 'PUBLISHED').map((v) => v._id) }, isOptional: true }).sort({ sortOrder: 1 }).lean<FeePlanItemDoc[]>(),
    FeePlanItem.find({ tenantId: f.tenantId, _id: { $in: [...new Set(assignments.flatMap((a) => a.optionalItemIds))] } }).lean<FeePlanItemDoc[]>(),
  ]);
  return {
    candidates, assignments: new Map(assignments.map((a) => [a.studentId, a])), planOfVersion: new Map(versions.map((v) => [v._id, v.planId])), planName: new Map(plans.map((p) => [p._id, p.name])), currentItems,
    ticked: new Map(ticked.map((i) => [i._id, i])),
  };
}

/** The student's tick for one fee type, whichever version of the plan it was made on. */
function tickOf(l: Loaded, a: StudentFeeAssignmentDoc, feeHeadId: string): { tierKey: string | null } | null {
  const id = a.optionalItemIds.findLast((x) => l.ticked.get(x)?.feeHeadId === feeHeadId);
  return id ? { tierKey: a.tierChoices?.find((c) => c.itemId === id)?.tierKey ?? null } : null;
}

const itemFor = (l: Loaded, a: StudentFeeAssignmentDoc | undefined, feeHeadId: string) => (a ? l.currentItems.find((i) => i.feeHeadId === feeHeadId && i.planId === l.planOfVersion.get(a.planVersionId)) : undefined);

export async function listOptionalFees(ctx: ServiceContext, query: OptionalFeesQuery): Promise<OptionalFeesDTO> {
  const f = await financeCtx(ctx);
  await assertLocationAccess(ctx, query.locationId);
  const l = await load(f, query);
  const people = l.candidates.map((c) => ({ ...c, assignment: l.assignments.get(c.enrollment.studentId) }));
  // Only fees that some student here can have. A fee of another campus's plan is not offered.
  const usedPlans = new Set(people.map((p) => (p.assignment ? l.planOfVersion.get(p.assignment.planVersionId) : undefined)));
  const headIds = [...new Set(l.currentItems.filter((i) => usedPlans.has(i.planId)).map((i) => i.feeHeadId))];
  const names = new Map((await FeeHead.find({ tenantId: f.tenantId, _id: { $in: headIds } }).select('name').lean<{ _id: string; name: string }[]>()).map((h) => [h._id, h.name]));
  const fees = headIds
    .map((feeHeadId) => {
      const eligible = people.filter((p) => itemFor(l, p.assignment, feeHeadId));
      return { feeHeadId, name: names.get(feeHeadId) ?? '', eligible: eligible.length, chosen: eligible.filter((p) => tickOf(l, p.assignment!, feeHeadId)).length };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const feeHeadId = fees.find((x) => x.feeHeadId === query.feeHeadId)?.feeHeadId ?? fees[0]?.feeHeadId ?? null;
  if (!feeHeadId) return { feeHeadId: null, fees, plans: [], rows: [], notListed: people.length };

  const labels = await studentLabels(f, people.map((p) => p.enrollment.studentId));
  const sequence = new Map(people.map((p) => [p.offering._id, p.offering.sequenceOrder]));
  const rows = people
    .flatMap<OptionalFeeRowDTO>((p) => {
      const item = itemFor(l, p.assignment, feeHeadId);
      if (!item) return [];
      const tick = tickOf(l, p.assignment!, feeHeadId);
      const label = labels.get(p.enrollment.studentId);
      return [{
        studentId: p.enrollment.studentId, studentName: label?.name ?? 'Student', admissionNumber: label?.admissionNumber ?? null, classOfferingId: p.offering._id, className: p.offering.displayName, itemId: item._id, chosen: !!tick,
        tierKey: tick && item.tiers?.some((t) => t.key === tick.tierKey) ? tick.tierKey : null,
      }];
    })
    .sort((a, b) => (sequence.get(a.classOfferingId) ?? 99) - (sequence.get(b.classOfferingId) ?? 99) || a.studentName.localeCompare(b.studentName));
  const shown = new Set(rows.map((r) => r.itemId));
  return {
    feeHeadId, fees, rows, notListed: people.length - rows.length,
    plans: l.currentItems.filter((i) => shown.has(i._id)).map((i) => ({ itemId: i._id, planName: l.planName.get(i.planId) ?? '', amountPaise: i.amountPaise, frequency: i.frequency, tiers: i.tiers ?? [] })),
  };
}

/** Saves many ticks in one request. A student who cannot be changed is skipped with the reason; the others are saved. */
export async function updateOptionalFees(ctx: ServiceContext, data: UpdateOptionalFeesData): Promise<OptionalFeesResultDTO> {
  const f = await financeCtx(ctx);
  await assertLocationAccess(ctx, data.locationId);
  const ids = data.changes.map((c) => c.studentId);
  const l = await load(f, { sessionId: data.sessionId, locationId: data.locationId, studentIds: ids });
  const labels = await studentLabels(f, ids);
  const skipped: OptionalFeesResultDTO['skipped'] = [];
  let done = 0;
  for (const change of data.changes) {
    const skip = (message: string) => skipped.push({ studentId: change.studentId, studentName: labels.get(change.studentId)?.name ?? 'Student', message });
    const a = l.assignments.get(change.studentId);
    const item = itemFor(l, a, data.feeHeadId);
    if (!a || !item) {
      skip(a ? 'This fee is not in the student’s fee plan.' : 'This student has no fee plan at this campus.');
      continue;
    }
    const tierKey = item.tiers?.length ? change.tierKey ?? null : null;
    if (change.chosen && item.tiers?.length && !item.tiers.some((t) => t.key === tierKey)) {
      skip('Pick a tier for this student.');
      continue;
    }
    const others = a.optionalItemIds.filter((id) => l.ticked.get(id)?.feeHeadId !== data.feeHeadId);
    const optionalItemIds = change.chosen ? [...others, item._id] : others;
    const tierChoices = [...(a.tierChoices ?? []).filter((c) => others.includes(c.itemId)), ...(change.chosen && tierKey ? [{ itemId: item._id, tierKey }] : [])];
    const saved = await withTransaction(async (db) => {
      // The guard means a tick somebody else saved a moment ago is never overwritten with an old copy.
      const res = await StudentFeeAssignment.updateOne({ _id: a._id, tenantId: f.tenantId, state: 'OPEN', updatedAt: a.updatedAt }, { $set: { optionalItemIds, tierChoices, updatedBy: ctx.userId } }, { session: db });
      if (res.matchedCount !== 1) return false;
      await auditFinance(f, db, {
        action: 'fee_assignment.changed', entityType: 'fee_assignment', entityId: a._id, before: { optionalItemIds: a.optionalItemIds, tierChoices: a.tierChoices ?? [] }, after: { optionalItemIds, tierChoices },
        metadata: { reason: 'Set from the Optional Fees list', studentId: a.studentId },
      });
      return true;
    });
    if (saved) done += 1;
    else skip('Someone else just changed this student’s fees. Check the list and save again.');
  }
  return { done, skipped };
}
