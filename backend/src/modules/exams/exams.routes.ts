import { Router, type RequestHandler } from 'express';
import {
  addExamRulesClassesSchema,
  cancelExamSchema,
  confirmExamListSchema,
  createExamDutySchema,
  createExamLayoutSchema,
  createExamRulesSchema,
  createExamSchema,
  examAccessSchema,
  examRevisionSchema,
  examScopeQuerySchema,
  examSectionQuerySchema,
  examSlotQuerySchema,
  fillSeatsSchema,
  listExamsQuerySchema,
  pinSeatSchema,
  publishDateSheetSchema,
  replaceExamDutySchema,
  saveExamLayoutSchema,
  saveExamRulesSchema,
  sendBackExamRulesSchema,
  simulateExamRulesSchema,
  updateExamCandidateSchema,
  updateExamSchema,
  updateExamSittingSchema,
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
import * as candidates from './candidates.service';
import * as datesheet from './datesheet.service';
import * as exams from './exam.service';
import * as tickets from './hallticket.service';
import * as layouts from './layout.service';
import { registerMarkRoutes } from './marks.routes';
import { registerResultRoutes } from './results.routes';
import * as readiness from './readiness.service';
import * as rules from './rules.service';
import * as seating from './seating.service';

/**
 * Module 10 Part 1 — Exam Rules, Report Card Layouts, exams, Student Lists, the Date Sheet, seats, duties, hall tickets and readiness.
 * The permission check comes first, so a caller without access learns nothing; campus scope and "not the person who made it" are
 * checked in the services. Static paths (`/exams/rules`, `/exams/layouts`, `/exams/access`, `/exams/readiness`) come before `/exams/:id`.
 */
export const examRouter = Router();
examRouter.use('/exams', authenticate);

const idParams = z.object({ id: uuidSchema });
const userParams = z.object({ userId: uuidSchema });
const studentParams = z.object({ id: uuidSchema, studentId: uuidSchema });
const sittingParams = z.object({ id: uuidSchema, sittingId: uuidSchema });
const seatParams = z.object({ id: uuidSchema, seatId: uuidSchema });
const dutyParams = z.object({ id: uuidSchema, dutyId: uuidSchema });

/** At least one of these permissions. */
const requireAny = (...any: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.auth) throw new AppError('UNAUTHENTICATED');
  if (!any.some((p) => req.auth!.permissions.includes(p))) throw new AppError('FORBIDDEN', undefined, { required: any });
  next();
};
const VIEW = requirePermission('exam:view');
const SETUP = requirePermission('exam:setup');
const PLAN = requirePermission('exam:plan');
/** Approving rules or a layout: the exam setup lead or an Exam Approver, never the person who edited it (checked in the service). */
const APPROVE = requireAny('exam:setup', 'exam:result:approve');

type Scope = z.output<typeof examScopeQuerySchema>;
const id = (req: { params: Record<string, unknown> }, key = 'id') => req.params[key] as string;

// ───────────────────────────────────────────────────────────── access bundles

examRouter.get('/exams/access', requirePermission('user:view'), async (req, res) => {
  ok(res, await access.listAccess(contextOf(req)));
});

examRouter.get('/exams/access/:userId', requirePermission('user:view'), validate({ params: userParams }), async (req, res) => {
  ok(res, await access.getAccess(contextOf(req), id(req, 'userId')));
});

examRouter.put('/exams/access/:userId', requirePermission('user:manage'), validate({ params: userParams, body: examAccessSchema }), async (req, res) => {
  ok(res, await access.setAccess(contextOf(req), id(req, 'userId'), req.body));
});

// ───────────────────────────────────────────────────────────── marks entry, review and exam-day registers (Part 3)

registerMarkRoutes(examRouter);

// ───────────────────────────────────────────────────────────── results, report cards, release, corrections and parents (Part 5)

registerResultRoutes(examRouter);

// ───────────────────────────────────────────────────────────── readiness

examRouter.get('/exams/readiness', VIEW, validate({ query: examScopeQuerySchema }), async (req, res) => {
  const q = res.locals.query as Scope;
  ok(res, await readiness.campusReadiness(contextOf(req), q.locationId, q.academicSessionId));
});

// ───────────────────────────────────────────────────────────── exam rules

examRouter.get('/exams/rules', VIEW, validate({ query: examScopeQuerySchema }), async (req, res) => {
  const q = res.locals.query as Scope;
  ok(res, await rules.rulesOverview(contextOf(req), q.locationId, q.academicSessionId));
});

examRouter.post('/exams/rules', SETUP, validate({ body: createExamRulesSchema }), async (req, res) => {
  created(res, await rules.createRules(contextOf(req), req.body));
});

examRouter.get('/exams/rules/:id', VIEW, validate({ params: idParams }), async (req, res) => {
  ok(res, await rules.getRules(contextOf(req), id(req)));
});

examRouter.put('/exams/rules/:id', SETUP, validate({ params: idParams, body: saveExamRulesSchema }), async (req, res) => {
  ok(res, await rules.saveRules(contextOf(req), id(req), req.body));
});

examRouter.delete('/exams/rules/:id', SETUP, validate({ params: idParams }), async (req, res) => {
  await rules.discardRules(contextOf(req), id(req));
  noContent(res);
});

examRouter.post('/exams/rules/:id/classes', SETUP, validate({ params: idParams, body: addExamRulesClassesSchema }), async (req, res) => {
  ok(res, await rules.addClasses(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/rules/:id/submit', SETUP, validate({ params: idParams, body: examRevisionSchema }), async (req, res) => {
  ok(res, await rules.submitRules(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/rules/:id/approve', APPROVE, validate({ params: idParams, body: examRevisionSchema }), async (req, res) => {
  ok(res, await rules.approveRules(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/rules/:id/send-back', APPROVE, validate({ params: idParams, body: sendBackExamRulesSchema }), async (req, res) => {
  ok(res, await rules.sendBackRules(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/rules/:id/activate', SETUP, validate({ params: idParams, body: examRevisionSchema }), async (req, res) => {
  ok(res, await rules.activateRules(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/rules/:id/simulate', VIEW, validate({ params: idParams, body: simulateExamRulesSchema }), async (req, res) => {
  ok(res, await rules.simulateRules(contextOf(req), id(req), req.body));
});

// ───────────────────────────────────────────────────────────── report card layouts

examRouter.get('/exams/layouts', VIEW, validate({ query: examScopeQuerySchema }), async (req, res) => {
  const q = res.locals.query as Scope;
  ok(res, await layouts.listLayouts(contextOf(req), q.locationId, q.academicSessionId));
});

examRouter.post('/exams/layouts', SETUP, validate({ body: createExamLayoutSchema }), async (req, res) => {
  created(res, await layouts.createLayout(contextOf(req), req.body));
});

examRouter.put('/exams/layouts/:id', SETUP, validate({ params: idParams, body: saveExamLayoutSchema }), async (req, res) => {
  ok(res, await layouts.saveLayout(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/layouts/:id/approve', APPROVE, validate({ params: idParams, body: examRevisionSchema }), async (req, res) => {
  ok(res, await layouts.approveLayout(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/layouts/:id/new-version', SETUP, validate({ params: idParams }), async (req, res) => {
  created(res, await layouts.newLayoutVersion(contextOf(req), id(req)));
});

examRouter.get('/exams/layouts/:id/preview', VIEW, validate({ params: idParams }), async (req, res) => {
  ok(res, await layouts.previewLayout(contextOf(req), id(req)));
});

// ───────────────────────────────────────────────────────────── exams

examRouter.get('/exams', VIEW, validate({ query: listExamsQuerySchema }), async (req, res) => {
  const q = res.locals.query as z.output<typeof listExamsQuerySchema>;
  ok(res, await exams.listExams(contextOf(req), q.locationId, q.academicSessionId, q.includeCancelled === 'true'));
});

examRouter.post('/exams', PLAN, validate({ body: createExamSchema }), async (req, res) => {
  created(res, await exams.createExam(contextOf(req), req.body));
});

examRouter.get('/exams/:id', VIEW, validate({ params: idParams }), async (req, res) => {
  ok(res, await exams.getExam(contextOf(req), id(req)));
});

examRouter.patch('/exams/:id', PLAN, validate({ params: idParams, body: updateExamSchema }), async (req, res) => {
  ok(res, await exams.updateExam(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/:id/papers', PLAN, validate({ params: idParams }), async (req, res) => {
  ok(res, await exams.generatePapers(contextOf(req), id(req)));
});

examRouter.post('/exams/:id/cancel', PLAN, validate({ params: idParams, body: cancelExamSchema }), async (req, res) => {
  ok(res, await exams.cancelExam(contextOf(req), id(req), req.body));
});

examRouter.get('/exams/:id/readiness', VIEW, validate({ params: idParams }), async (req, res) => {
  ok(res, await readiness.examReadiness(contextOf(req), id(req)));
});

// ───────────────────────────────────────────────────────────── student lists

examRouter.get('/exams/:id/students', PLAN, validate({ params: idParams, query: examSectionQuerySchema }), async (req, res) => {
  ok(res, await candidates.getStudentList(contextOf(req), id(req), (res.locals.query as { sectionId: string }).sectionId));
});

examRouter.post('/exams/:id/students/confirm', PLAN, validate({ params: idParams, body: confirmExamListSchema }), async (req, res) => {
  ok(res, await candidates.confirmList(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/:id/students/accept-changes', PLAN, validate({ params: idParams, body: confirmExamListSchema }), async (req, res) => {
  ok(res, await candidates.acceptListChange(contextOf(req), id(req), req.body));
});

examRouter.patch('/exams/:id/students/:studentId', PLAN, validate({ params: studentParams, body: updateExamCandidateSchema }), async (req, res) => {
  ok(res, await candidates.updateCandidate(contextOf(req), id(req), id(req, 'studentId'), req.body));
});

// ───────────────────────────────────────────────────────────── date sheet

examRouter.get('/exams/:id/date-sheet', VIEW, validate({ params: idParams }), async (req, res) => {
  ok(res, await datesheet.getDateSheet(contextOf(req), id(req)));
});

examRouter.patch('/exams/:id/papers/:sittingId', PLAN, validate({ params: sittingParams, body: updateExamSittingSchema }), async (req, res) => {
  ok(res, await datesheet.updateSitting(contextOf(req), id(req), id(req, 'sittingId'), req.body));
});

examRouter.delete('/exams/:id/papers/:sittingId', PLAN, validate({ params: sittingParams }), async (req, res) => {
  ok(res, await datesheet.deleteSitting(contextOf(req), id(req), id(req, 'sittingId')));
});

examRouter.post('/exams/:id/date-sheet/publish', PLAN, validate({ params: idParams, body: publishDateSheetSchema }), async (req, res) => {
  ok(res, await datesheet.publishDateSheet(contextOf(req), id(req), req.body));
});

examRouter.get('/exams/:id/date-sheet/versions', VIEW, validate({ params: idParams }), async (req, res) => {
  ok(res, await datesheet.dateSheetVersions(contextOf(req), id(req)));
});

// ───────────────────────────────────────────────────────────── seats and duties

examRouter.get('/exams/:id/options', PLAN, validate({ params: idParams }), async (req, res) => {
  ok(res, await seating.planningOptions(contextOf(req), id(req)));
});

examRouter.get('/exams/:id/slots', PLAN, validate({ params: idParams, query: examSlotQuerySchema }), async (req, res) => {
  const q = res.locals.query as z.output<typeof examSlotQuerySchema>;
  ok(res, await seating.getSlot(contextOf(req), id(req), q.date, q.startTime));
});

examRouter.post('/exams/:id/seats/fill', PLAN, validate({ params: idParams, body: fillSeatsSchema }), async (req, res) => {
  ok(res, await seating.fillSeats(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/:id/seats/pin', PLAN, validate({ params: idParams, body: pinSeatSchema }), async (req, res) => {
  ok(res, await seating.pinSeat(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/:id/seats/:seatId/unpin', PLAN, validate({ params: seatParams }), async (req, res) => {
  ok(res, await seating.unpinSeat(contextOf(req), id(req), id(req, 'seatId')));
});

examRouter.post('/exams/:id/duties', PLAN, validate({ params: idParams, body: createExamDutySchema }), async (req, res) => {
  created(res, await seating.addDuty(contextOf(req), id(req), req.body));
});

examRouter.post('/exams/:id/duties/:dutyId/replace', PLAN, validate({ params: dutyParams, body: replaceExamDutySchema }), async (req, res) => {
  ok(res, await seating.replaceDuty(contextOf(req), id(req), id(req, 'dutyId'), req.body));
});

examRouter.delete('/exams/:id/duties/:dutyId', PLAN, validate({ params: dutyParams }), async (req, res) => {
  ok(res, await seating.removeDuty(contextOf(req), id(req), id(req, 'dutyId')));
});

// ───────────────────────────────────────────────────────────── hall tickets

examRouter.get('/exams/:id/hall-tickets', PLAN, validate({ params: idParams, query: examSectionQuerySchema }), async (req, res) => {
  ok(res, await tickets.hallTickets(contextOf(req), id(req), (res.locals.query as { sectionId: string }).sectionId));
});

examRouter.post('/exams/:id/hall-tickets/release', PLAN, validate({ params: idParams }), async (req, res) => {
  ok(res, await tickets.releaseHallTickets(contextOf(req), id(req)));
});
