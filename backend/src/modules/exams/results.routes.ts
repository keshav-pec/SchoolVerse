import type { RequestHandler, Response, Router } from 'express';
import {
  buildReportCardsSchema,
  calculateResultsSchema,
  correctionListQuerySchema,
  createExamQuerySchema,
  createSupplementarySchema,
  decideExamQuerySchema,
  examDecideSchema,
  examExplainQuerySchema,
  examQueryListQuerySchema,
  examRejectSchema,
  examReportParamsSchema,
  examReportQuerySchema,
  holdStudentSchema,
  previewCorrectionSchema,
  proposeGraceSchema,
  releaseScopeSchema,
  requestCorrectionSchema,
  resultsSectionQuerySchema,
  uuidSchema,
  type CorrectionListQuery,
  type ExamQueryListQuery,
  type ExamReportQuery,
  type ExamReportType,
  type Permission,
} from '@shared';
import { z } from 'zod';
import { AppError } from '../../core/errors';
import { created, ok } from '../../core/http';
import { validate } from '../../core/validate';
import { requirePermission } from '../../platform/rbac/require-permission';
import { contextOf } from '../../platform/rbac/tenant-context';
import * as corrections from './correction.service';
import * as grace from './grace.service';
import * as parents from './parent.service';
import * as cards from './reportcard.service';
import * as reports from './reports.service';
import * as results from './results.service';

/**
 * Module 10 Part 5 — results, report cards, release, holds, grace, corrections, supplementary exams, parent queries, the parent view and
 * the exam reports. Registered on the exam router before `/exams/:id`, so fixed paths such as `/exams/corrections` are never read as an
 * exam id. Parents reach only their own children (anything else is 404); staff reach exams at their campuses.
 */

const idParams = z.object({ id: uuidSchema });
const holdParams = z.object({ id: uuidSchema, studentId: uuidSchema });
const childParams = z.object({ studentId: uuidSchema });
const childCardParams = z.object({ studentId: uuidSchema, cardId: uuidSchema });
const requireAny = (...any: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.auth) throw new AppError('UNAUTHENTICATED');
  if (!any.some((p) => req.auth!.permissions.includes(p))) throw new AppError('FORBIDDEN', undefined, { required: any });
  next();
};
const VIEW = requireAny('exam:plan', 'exam:result:approve', 'exam:result:release', 'exam:correct', 'exam:report:view');
const CALCULATE = requireAny('exam:plan', 'exam:result:release');
const BUILD = requireAny('exam:plan', 'exam:result:release');
const APPROVE = requirePermission('exam:result:approve');
const RELEASE = requirePermission('exam:result:release');
const CORRECT = requirePermission('exam:correct');
const CORRECTIONS_VIEW = requireAny('exam:correct', 'exam:result:approve');
const PLAN = requirePermission('exam:plan');
const REPORTS = requirePermission('exam:report:view');
const id = (req: { params: Record<string, unknown> }, key = 'id') => req.params[key] as string;

function sendPdf(res: Response, file: { fileName: string; body: Buffer }) {
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${file.fileName}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }).send(file.body);
}

export function registerResultRoutes(router: Router) {
  // ── parents (auth only; the service checks the child belongs to the caller)
  router.get('/exams/parents/me/children/:studentId', validate({ params: childParams }), async (req, res) => {
    ok(res, await parents.parentExams(contextOf(req), id(req, 'studentId')));
  });

  router.get('/exams/parents/me/children/:studentId/report-cards/:cardId', validate({ params: childCardParams }), async (req, res) => {
    ok(res, await parents.parentReportCard(contextOf(req), id(req, 'studentId'), id(req, 'cardId')));
  });

  router.get('/exams/parents/me/children/:studentId/report-cards/:cardId/pdf', validate({ params: childCardParams }), async (req, res) => {
    sendPdf(res, await parents.parentReportCardPdf(contextOf(req), id(req, 'studentId'), id(req, 'cardId')));
  });

  router.get('/exams/parents/me/children/:studentId/queries', validate({ params: childParams }), async (req, res) => {
    ok(res, await parents.parentQueries(contextOf(req), id(req, 'studentId')));
  });

  router.post('/exams/parents/me/children/:studentId/queries', validate({ params: childParams, body: createExamQuerySchema }), async (req, res) => {
    created(res, await parents.createQuery(contextOf(req), id(req, 'studentId'), req.body));
  });

  // ── fixed paths
  router.get('/exams/result-runs/:id', VIEW, validate({ params: idParams }), async (req, res) => {
    ok(res, await results.getRun(contextOf(req), id(req)));
  });

  router.post('/exams/result-runs/:id/approve', APPROVE, validate({ params: idParams, body: examDecideSchema }), async (req, res) => {
    ok(res, await results.approveRun(contextOf(req), id(req)));
  });

  router.post('/exams/result-runs/:id/report-cards', BUILD, validate({ params: idParams, body: buildReportCardsSchema }), async (req, res) => {
    ok(res, await cards.buildCards(contextOf(req), id(req), req.body));
  });

  router.get('/exams/student-results/:id/explain', VIEW, validate({ params: idParams, query: examExplainQuerySchema }), async (req, res) => {
    ok(res, await results.explain(contextOf(req), id(req), (res.locals.query as { subjectId: string }).subjectId));
  });

  router.post('/exams/grace/:id/approve', APPROVE, validate({ params: idParams, body: examDecideSchema }), async (req, res) => {
    ok(res, await grace.decideGrace(contextOf(req), id(req), true, req.body));
  });

  router.post('/exams/grace/:id/reject', APPROVE, validate({ params: idParams, body: examRejectSchema }), async (req, res) => {
    ok(res, await grace.decideGrace(contextOf(req), id(req), false, req.body));
  });

  router.get('/exams/report-cards/:id', VIEW, validate({ params: idParams }), async (req, res) => {
    ok(res, await cards.getCard(contextOf(req), id(req)));
  });

  router.get('/exams/report-cards/:id/pdf', VIEW, validate({ params: idParams }), async (req, res) => {
    sendPdf(res, await cards.cardPdfForStaff(contextOf(req), id(req)));
  });

  router.get('/exams/corrections', CORRECTIONS_VIEW, validate({ query: correctionListQuerySchema }), async (req, res) => {
    ok(res, await corrections.listCorrections(contextOf(req), res.locals.query as CorrectionListQuery));
  });

  router.post('/exams/corrections', CORRECT, validate({ body: requestCorrectionSchema }), async (req, res) => {
    created(res, await corrections.requestCorrection(contextOf(req), req.body));
  });

  router.post('/exams/corrections/preview', CORRECT, validate({ body: previewCorrectionSchema }), async (req, res) => {
    ok(res, await corrections.previewCorrection(contextOf(req), req.body));
  });

  router.get('/exams/corrections/:id', CORRECTIONS_VIEW, validate({ params: idParams }), async (req, res) => {
    ok(res, await corrections.getCorrection(contextOf(req), id(req)));
  });

  router.post('/exams/corrections/:id/approve', APPROVE, validate({ params: idParams, body: examDecideSchema }), async (req, res) => {
    ok(res, await corrections.approveCorrection(contextOf(req), id(req), req.body));
  });

  router.post('/exams/corrections/:id/reject', APPROVE, validate({ params: idParams, body: examRejectSchema }), async (req, res) => {
    ok(res, await corrections.rejectCorrection(contextOf(req), id(req), req.body));
  });

  router.get('/exams/queries', CORRECT, validate({ query: examQueryListQuerySchema }), async (req, res) => {
    ok(res, await parents.listQueries(contextOf(req), res.locals.query as ExamQueryListQuery));
  });

  router.post('/exams/queries/:id/decide', CORRECT, validate({ params: idParams, body: decideExamQuerySchema }), async (req, res) => {
    ok(res, await parents.decideQuery(contextOf(req), id(req), req.body));
  });

  router.post('/exams/queries/:id/close', CORRECT, validate({ params: idParams }), async (req, res) => {
    ok(res, await parents.closeQuery(contextOf(req), id(req)));
  });

  router.get('/exams/reports/:type', REPORTS, validate({ params: examReportParamsSchema, query: examReportQuerySchema }), async (req, res) => {
    const q = res.locals.query as ExamReportQuery;
    const type = req.params.type as ExamReportType;
    if (q.format === 'csv') {
      const file = await reports.reportCsv(contextOf(req), type, q);
      return void res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${file.fileName}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }).send(file.body);
    }
    ok(res, await reports.report(contextOf(req), type, q));
  });

  // ── one exam
  router.get('/exams/:id/results/readiness', VIEW, validate({ params: idParams }), async (req, res) => {
    ok(res, await results.readiness(contextOf(req), id(req)));
  });

  router.get('/exams/:id/results', VIEW, validate({ params: idParams, query: resultsSectionQuerySchema }), async (req, res) => {
    ok(res, await results.sectionResults(contextOf(req), id(req), (res.locals.query as { sectionId: string }).sectionId));
  });

  router.post('/exams/:id/results/calculate', CALCULATE, validate({ params: idParams, body: calculateResultsSchema }), async (req, res) => {
    ok(res, await results.calculate(contextOf(req), id(req), req.body));
  });

  router.get('/exams/:id/grace', VIEW, validate({ params: idParams }), async (req, res) => {
    ok(res, await grace.listGrace(contextOf(req), id(req)));
  });

  router.post('/exams/:id/grace', CORRECT, validate({ params: idParams, body: proposeGraceSchema }), async (req, res) => {
    created(res, await grace.proposeGrace(contextOf(req), id(req), req.body));
  });

  router.get('/exams/:id/report-cards', VIEW, validate({ params: idParams, query: resultsSectionQuerySchema }), async (req, res) => {
    ok(res, await cards.listCards(contextOf(req), id(req), (res.locals.query as { sectionId: string }).sectionId));
  });

  router.post('/exams/:id/release/preview', RELEASE, validate({ params: idParams, body: releaseScopeSchema }), async (req, res) => {
    ok(res, await cards.previewRelease(contextOf(req), id(req), req.body));
  });

  router.post('/exams/:id/release', RELEASE, validate({ params: idParams, body: releaseScopeSchema }), async (req, res) => {
    ok(res, await cards.release(contextOf(req), id(req), req.body, req.get('Idempotency-Key')));
  });

  router.get('/exams/:id/holds', RELEASE, validate({ params: idParams }), async (req, res) => {
    ok(res, await cards.listHolds(contextOf(req), id(req)));
  });

  router.post('/exams/:id/holds', RELEASE, validate({ params: idParams, body: holdStudentSchema }), async (req, res) => {
    ok(res, await cards.holdStudent(contextOf(req), id(req), req.body));
  });

  router.post('/exams/:id/holds/:studentId/lift', RELEASE, validate({ params: holdParams }), async (req, res) => {
    ok(res, await cards.liftHold(contextOf(req), id(req), id(req, 'studentId')));
  });

  router.post('/exams/:id/supplementary', PLAN, validate({ params: idParams, body: createSupplementarySchema }), async (req, res) => {
    created(res, await corrections.createSupplementary(contextOf(req), id(req), req.body));
  });
}
