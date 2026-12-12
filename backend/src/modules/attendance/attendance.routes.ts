import { Router, type RequestHandler } from 'express';
import {
  addNoSchoolDaysSchema,
  attendanceAccessSchema,
  attendanceScopeQuerySchema,
  createDelegationSchema,
  listDelegationsQuerySchema,
  publishAttendancePolicySchema,
  resolveRegisterSchema,
  saveAttendanceDraftSchema,
  saveRegisterDraftSchema,
  submitRegisterSchema,
  todayQuerySchema,
  uuidSchema,
  type Permission,
} from '@shared';
import { z } from 'zod';
import { AppError } from '../../core/errors';
import { created, noContent, ok } from '../../core/http';
import { validate } from '../../core/validate';
import { authenticate } from '../../platform/auth/authenticate';
import { requirePermission } from '../../platform/rbac/require-permission';
import { contextOf } from '../../platform/rbac/tenant-context';
import * as access from './access.service';
import * as delegations from './delegation.service';
import * as policy from './policy.service';
import * as registers from './register.service';
import { myToday } from './today.service';

/**
 * Module 9, Part 1 — Attendance Rules, No-School Days, a teacher's day, registers (resolve, draft, submit) and "Let X Mark This Class".
 * The permission check comes first, so a caller without access learns nothing; campus scope, who-may-mark and the tenant are checked in
 * the services. Parents have no route here yet (Part 3).
 */
export const attendanceRouter = Router();
attendanceRouter.use('/attendance', authenticate);

const idParams = z.object({ id: uuidSchema });
const userParams = z.object({ userId: uuidSchema });

/** At least one of these permissions. */
const requireAny = (...any: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.auth) throw new AppError('UNAUTHENTICATED');
  if (!any.some((p) => req.auth!.permissions.includes(p))) throw new AppError('FORBIDDEN', undefined, { required: any });
  next();
};
const MARKERS = requireAny('attendance:mark', 'attendance:mark_any');

// ───────────────────────────────────────────────────────────── access bundles

attendanceRouter.get('/attendance/access', requirePermission('user:view'), async (req, res) => {
  ok(res, await access.listAccess(contextOf(req)));
});

attendanceRouter.get('/attendance/access/:userId', requirePermission('user:view'), validate({ params: userParams }), async (req, res) => {
  ok(res, await access.getAccess(contextOf(req), req.params.userId as string));
});

attendanceRouter.put('/attendance/access/:userId', requirePermission('user:manage'), validate({ params: userParams, body: attendanceAccessSchema }), async (req, res) => {
  ok(res, await access.setAccess(contextOf(req), req.params.userId as string, req.body));
});

// ───────────────────────────────────────────────────────────── rules

attendanceRouter.get('/attendance/policies', requirePermission('attendance:view'), validate({ query: attendanceScopeQuerySchema }), async (req, res) => {
  const q = res.locals.query as z.output<typeof attendanceScopeQuerySchema>;
  ok(res, await policy.getRules(contextOf(req), q.locationId, q.academicSessionId));
});

attendanceRouter.put('/attendance/policies/draft', requirePermission('attendance:setup'), validate({ body: saveAttendanceDraftSchema }), async (req, res) => {
  ok(res, await policy.saveDraft(contextOf(req), req.body));
});

attendanceRouter.post('/attendance/policies/:id/publish', requirePermission('attendance:setup'), validate({ params: idParams, body: publishAttendancePolicySchema }), async (req, res) => {
  ok(res, await policy.publishPolicy(contextOf(req), req.params.id as string, req.body));
});

attendanceRouter.get('/attendance/readiness', requirePermission('attendance:setup'), validate({ query: attendanceScopeQuerySchema }), async (req, res) => {
  const q = res.locals.query as z.output<typeof attendanceScopeQuerySchema>;
  ok(res, await policy.readiness(contextOf(req), q.locationId, q.academicSessionId));
});

// ───────────────────────────────────────────────────────────── No-School Days

attendanceRouter.get('/attendance/no-school-days', requirePermission('attendance:view'), validate({ query: attendanceScopeQuerySchema }), async (req, res) => {
  const q = res.locals.query as z.output<typeof attendanceScopeQuerySchema>;
  ok(res, await policy.listNoSchoolDays(contextOf(req), q.locationId, q.academicSessionId));
});

attendanceRouter.post('/attendance/no-school-days', requirePermission('attendance:setup'), validate({ body: addNoSchoolDaysSchema }), async (req, res) => {
  created(res, await policy.addNoSchoolDays(contextOf(req), req.body));
});

attendanceRouter.delete('/attendance/no-school-days/:id', requirePermission('attendance:setup'), validate({ params: idParams }), async (req, res) => {
  await policy.removeNoSchoolDay(contextOf(req), req.params.id as string);
  noContent(res);
});

// ───────────────────────────────────────────────────────────── a teacher's day and registers

attendanceRouter.get('/attendance/me/today', MARKERS, validate({ query: todayQuerySchema }), async (req, res) => {
  const q = res.locals.query as z.output<typeof todayQuerySchema>;
  ok(res, await myToday(contextOf(req), q.date));
});

attendanceRouter.post('/attendance/registers/resolve', MARKERS, validate({ body: resolveRegisterSchema }), async (req, res) => {
  ok(res, await registers.resolveRegister(contextOf(req), req.body));
});

attendanceRouter.get('/attendance/registers/:id', requirePermission('attendance:view'), validate({ params: idParams }), async (req, res) => {
  ok(res, await registers.getRegister(contextOf(req), req.params.id as string));
});

attendanceRouter.put('/attendance/registers/:id/draft', MARKERS, validate({ params: idParams, body: saveRegisterDraftSchema }), async (req, res) => {
  ok(res, await registers.saveDraft(contextOf(req), req.params.id as string, req.body));
});

attendanceRouter.post('/attendance/registers/:id/submit', MARKERS, validate({ params: idParams, body: submitRegisterSchema }), async (req, res) => {
  ok(res, await registers.submitRegister(contextOf(req), req.params.id as string, req.body, req.get('Idempotency-Key')));
});

// ───────────────────────────────────────────────────────────── Let X Mark This Class

attendanceRouter.get('/attendance/delegations', MARKERS, validate({ query: listDelegationsQuerySchema }), async (req, res) => {
  ok(res, await delegations.listDelegations(contextOf(req), res.locals.query as z.output<typeof listDelegationsQuerySchema>));
});

attendanceRouter.post('/attendance/delegations', MARKERS, validate({ body: createDelegationSchema }), async (req, res) => {
  created(res, await delegations.createDelegation(contextOf(req), req.body));
});

attendanceRouter.delete('/attendance/delegations/:id', MARKERS, validate({ params: idParams }), async (req, res) => {
  await delegations.revokeDelegation(contextOf(req), req.params.id as string);
  noContent(res);
});
