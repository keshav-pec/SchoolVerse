import { Router, type RequestHandler } from 'express';
import {
  acceptDisputeSchema,
  addNoSchoolDaysSchema,
  approveLeaveSchema,
  attendanceAccessSchema,
  attendanceDecideSchema,
  attendanceRejectSchema,
  attendanceReportParamsSchema,
  attendanceReportQuerySchema,
  attendanceScopeQuerySchema,
  createCorrectionSchema,
  createDelegationSchema,
  createDisputeSchema,
  createLeaveSchema,
  leaveDateSchema,
  leaveDaysQuerySchema,
  listCorrectionsQuerySchema,
  listDelegationsQuerySchema,
  listDisputesQuerySchema,
  listLeaveQuerySchema,
  markNotHeldSchema,
  operationsQuerySchema,
  parentMonthQuerySchema,
  publishAttendancePolicySchema,
  resolveRegisterSchema,
  saveAttendanceDraftSchema,
  saveRegisterDraftSchema,
  sendRemindersSchema,
  studentAttendanceQuerySchema,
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
import * as corrections from './correction.service';
import * as delegations from './delegation.service';
import * as leave from './leave.service';
import * as operations from './operations.service';
import * as parents from './parent.service';
import * as policy from './policy.service';
import * as registers from './register.service';
import { attendanceReport } from './report.service';
import * as stats from './stats.service';
import { myToday } from './today.service';

/**
 * Module 9 — Attendance Rules, No-School Days, a teacher's day, registers (resolve, draft, submit), "Let X Mark This Class" (Part 1);
 * operations, corrections, leave, parents, student numbers and reports (Part 3). The permission check comes first, so a caller without
 * access learns nothing; campus scope, who-may-mark and the tenant are checked in the services. Parent routes need a Parent login (403
 * for anyone else) and reach only their own children (404 for another child).
 */
export const attendanceRouter = Router();
attendanceRouter.use('/attendance', authenticate);

const idParams = z.object({ id: uuidSchema });
const userParams = z.object({ userId: uuidSchema });
const childParams = z.object({ studentId: uuidSchema });
const childLeaveParams = z.object({ studentId: uuidSchema, id: uuidSchema });

/** At least one of these permissions. */
const requireAny = (...any: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.auth) throw new AppError('UNAUTHENTICATED');
  if (!any.some((p) => req.auth!.permissions.includes(p))) throw new AppError('FORBIDDEN', undefined, { required: any });
  next();
};
const MARKERS = requireAny('attendance:mark', 'attendance:mark_any');
/** The office's reads (Part 3): whoever runs attendance or reads its reports. */
const OFFICE = requireAny('attendance:mark_any', 'attendance:report:view');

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

// Before `/registers/:id`, so "expected" is not read as an id.
attendanceRouter.get('/attendance/registers/expected', OFFICE, validate({ query: operationsQuerySchema }), async (req, res) => {
  ok(res, await operations.expectedRegisters(contextOf(req), res.locals.query));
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

// ═════════════════════════════════════════════════════════════ Part 3


// ───────────────────────────────────────────────────────────── operations

attendanceRouter.get('/attendance/operations/attention', OFFICE, validate({ query: operationsQuerySchema }), async (req, res) => {
  ok(res, await operations.attention(contextOf(req), res.locals.query));
});

attendanceRouter.post('/attendance/operations/reminders', requirePermission('attendance:mark_any'), validate({ body: sendRemindersSchema }), async (req, res) => {
  ok(res, await operations.sendReminders(contextOf(req), req.body));
});

attendanceRouter.post('/attendance/operations/not-held', requirePermission('attendance:mark_any'), validate({ body: markNotHeldSchema }), async (req, res) => {
  created(res, await operations.markNotHeld(contextOf(req), req.body));
});

attendanceRouter.delete('/attendance/operations/not-held/:id', requirePermission('attendance:mark_any'), validate({ params: idParams }), async (req, res) => {
  await operations.undoNotHeld(contextOf(req), req.params.id as string);
  noContent(res);
});

// ───────────────────────────────────────────────────────────── corrections

const CORRECTIONS = requireAny('attendance:correction:request', 'attendance:correction:approve');

attendanceRouter.get('/attendance/corrections', CORRECTIONS, validate({ query: listCorrectionsQuerySchema }), async (req, res) => {
  ok(res, await corrections.listCorrections(contextOf(req), res.locals.query));
});

attendanceRouter.post('/attendance/corrections', requirePermission('attendance:correction:request'), validate({ body: createCorrectionSchema }), async (req, res) => {
  created(res, await corrections.requestCorrection(contextOf(req), req.body));
});

attendanceRouter.get('/attendance/corrections/:id', CORRECTIONS, validate({ params: idParams }), async (req, res) => {
  ok(res, await corrections.getCorrection(contextOf(req), req.params.id as string));
});

attendanceRouter.post('/attendance/corrections/:id/approve', requirePermission('attendance:correction:approve'), validate({ params: idParams, body: attendanceDecideSchema }), async (req, res) => {
  ok(res, await corrections.approveCorrection(contextOf(req), req.params.id as string, req.body.message));
});

attendanceRouter.post('/attendance/corrections/:id/reject', requirePermission('attendance:correction:approve'), validate({ params: idParams, body: attendanceRejectSchema }), async (req, res) => {
  ok(res, await corrections.rejectCorrection(contextOf(req), req.params.id as string, req.body.message));
});

attendanceRouter.post('/attendance/corrections/:id/withdraw', requirePermission('attendance:correction:request'), validate({ params: idParams }), async (req, res) => {
  ok(res, await corrections.withdrawCorrection(contextOf(req), req.params.id as string));
});

// A parent's "Report An Error", on the school's side: accepted, it becomes a correction request.
attendanceRouter.get('/attendance/disputes', requirePermission('attendance:correction:approve'), validate({ query: listDisputesQuerySchema }), async (req, res) => {
  ok(res, await corrections.listDisputes(contextOf(req), res.locals.query));
});

attendanceRouter.post('/attendance/disputes/:id/accept', requirePermission('attendance:correction:approve'), validate({ params: idParams, body: acceptDisputeSchema }), async (req, res) => {
  ok(res, await corrections.acceptDispute(contextOf(req), req.params.id as string, req.body));
});

attendanceRouter.post('/attendance/disputes/:id/decline', requirePermission('attendance:correction:approve'), validate({ params: idParams, body: attendanceRejectSchema }), async (req, res) => {
  ok(res, await corrections.declineDispute(contextOf(req), req.params.id as string, req.body.message));
});

// ───────────────────────────────────────────────────────────── leave (the school's side)

attendanceRouter.get('/attendance/leave', requirePermission('attendance:leave:review'), validate({ query: listLeaveQuerySchema }), async (req, res) => {
  ok(res, await leave.listLeave(contextOf(req), res.locals.query));
});

attendanceRouter.get('/attendance/leave/:id', requirePermission('attendance:leave:review'), validate({ params: idParams }), async (req, res) => {
  ok(res, await leave.getLeave(contextOf(req), req.params.id as string));
});

attendanceRouter.post('/attendance/leave/:id/approve', requirePermission('attendance:leave:review'), validate({ params: idParams, body: approveLeaveSchema }), async (req, res) => {
  ok(res, await leave.approveLeave(contextOf(req), req.params.id as string, req.body));
});

attendanceRouter.post('/attendance/leave/:id/reject', requirePermission('attendance:leave:review'), validate({ params: idParams, body: attendanceRejectSchema }), async (req, res) => {
  ok(res, await leave.rejectLeave(contextOf(req), req.params.id as string, req.body.message));
});

attendanceRouter.post('/attendance/leave/:id/apply', requirePermission('attendance:correction:approve'), validate({ params: idParams, body: leaveDateSchema }), async (req, res) => {
  ok(res, await leave.applyLeaveSuggestion(contextOf(req), req.params.id as string, req.body.date));
});

attendanceRouter.post('/attendance/leave/:id/keep-mark', requirePermission('attendance:leave:review'), validate({ params: idParams, body: leaveDateSchema }), async (req, res) => {
  ok(res, await leave.dismissLeaveSuggestion(contextOf(req), req.params.id as string, req.body.date));
});

// ───────────────────────────────────────────────────────────── parents (Parent login only; their own children only)

attendanceRouter.get('/attendance/parents/me/children', async (req, res) => {
  ok(res, await stats.parentChildren(contextOf(req)));
});

attendanceRouter.get('/attendance/parents/me/children/:studentId/summary', validate({ params: childParams, query: parentMonthQuerySchema }), async (req, res) => {
  ok(res, await stats.parentChildSummary(contextOf(req), req.params.studentId as string, (res.locals.query as { month?: string }).month));
});

attendanceRouter.get('/attendance/parents/me/children/:studentId/leave-days', validate({ params: childParams, query: leaveDaysQuerySchema }), async (req, res) => {
  const q = res.locals.query as z.output<typeof leaveDaysQuerySchema>;
  ok(res, await leave.leaveDaysForParent(contextOf(req), req.params.studentId as string, q.fromDate, q.toDate));
});

attendanceRouter.get('/attendance/parents/me/children/:studentId/leave', validate({ params: childParams }), async (req, res) => {
  ok(res, await leave.listLeaveForParent(contextOf(req), req.params.studentId as string));
});

attendanceRouter.post('/attendance/parents/me/children/:studentId/leave', validate({ params: childParams, body: createLeaveSchema }), async (req, res) => {
  created(res, await leave.createLeave(contextOf(req), req.params.studentId as string, req.body));
});

attendanceRouter.post('/attendance/parents/me/children/:studentId/leave/:id/withdraw', validate({ params: childLeaveParams }), async (req, res) => {
  ok(res, await leave.withdrawLeave(contextOf(req), req.params.studentId as string, req.params.id as string));
});

attendanceRouter.get('/attendance/parents/me/children/:studentId/disputes', validate({ params: childParams }), async (req, res) => {
  ok(res, await parents.listDisputesForParent(contextOf(req), req.params.studentId as string));
});

attendanceRouter.post('/attendance/parents/me/children/:studentId/disputes', validate({ params: childParams, body: createDisputeSchema }), async (req, res) => {
  created(res, await parents.createDispute(contextOf(req), req.params.studentId as string, req.body));
});

// ───────────────────────────────────────────────────────────── one student, and reports

attendanceRouter.get('/attendance/students/:id/summary', requirePermission('attendance:view'), validate({ params: idParams, query: studentAttendanceQuerySchema }), async (req, res) => {
  ok(res, await stats.studentSummary(contextOf(req), req.params.id as string, res.locals.query));
});

attendanceRouter.get('/attendance/students/:id/timeline', requirePermission('attendance:view'), validate({ params: idParams, query: studentAttendanceQuerySchema }), async (req, res) => {
  ok(res, await stats.studentTimeline(contextOf(req), req.params.id as string, res.locals.query));
});

attendanceRouter.get('/attendance/reports/:type', requirePermission('attendance:report:view'), validate({ params: attendanceReportParamsSchema, query: attendanceReportQuerySchema }), async (req, res) => {
  const type = req.params.type as z.output<typeof attendanceReportParamsSchema>['type'];
  const { report, csv, fileName } = await attendanceReport(contextOf(req), type, res.locals.query);
  if (csv === null) return ok(res, report);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(csv);
});
