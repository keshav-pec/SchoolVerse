import type { RequestHandler, Router } from 'express';
import {
  approveExamSheetSchema,
  approveSelectedSheetsSchema,
  assignExamSheetSchema,
  createExamIncidentSchema,
  examReviewQuerySchema,
  IMPORT_MAX_BYTES,
  importExamCellsFieldsSchema,
  openMarksSchema,
  pasteExamCellsSchema,
  returnExamSheetSchema,
  saveExamCellsSchema,
  saveExamRegisterSchema,
  submitExamRegisterSchema,
  submitExamSheetSchema,
  uuidSchema,
  type ExamReviewQuery,
  type Permission,
} from '@shared';
import { z } from 'zod';
import { AppError } from '../../core/errors';
import { created, ok } from '../../core/http';
import { singleCsvUpload } from '../../core/upload';
import { parseOrThrow, validate } from '../../core/validate';
import { limiter } from '../../platform/identity/rate-limit';
import { requirePermission } from '../../platform/rbac/require-permission';
import { contextOf } from '../../platform/rbac/tenant-context';
import * as marks from './marks.service';
import * as presence from './presence.service';
import * as review from './review.service';

/**
 * Module 10 Part 3 — exam-day registers, My Marks, marks sheets (autosave, paste, CSV), submit, review and hand-over. Registered on the
 * exam router before `/exams/:id`, so `/exams/me/inbox` and `/exams/review` are never read as an exam id. A teacher reaches only their
 * own sheets (another sheet is 404); reviewers reach every sheet at their campuses.
 */

const idParams = z.object({ id: uuidSchema });
const sittingParams = z.object({ sittingId: uuidSchema });
const historyQuery = z.object({ studentId: uuidSchema });
const requireAny = (...any: Permission[]): RequestHandler => (req, _res, next) => {
  if (!req.auth) throw new AppError('UNAUTHENTICATED');
  if (!any.some((p) => req.auth!.permissions.includes(p))) throw new AppError('FORBIDDEN', undefined, { required: any });
  next();
};
const VIEW = requirePermission('exam:view');
const ENTER = requirePermission('exam:marks:enter');
const REVIEW = requirePermission('exam:marks:review');
const PLAN = requirePermission('exam:plan');
const csvUpload = singleCsvUpload('file', IMPORT_MAX_BYTES);
const id = (req: { params: Record<string, unknown> }, key = 'id') => req.params[key] as string;

export function registerMarkRoutes(router: Router) {
  // ── My Marks and review (fixed paths)
  router.get('/exams/me/inbox', ENTER, async (req, res) => {
    ok(res, await marks.inbox(contextOf(req)));
  });

  router.get('/exams/review', REVIEW, validate({ query: examReviewQuerySchema }), async (req, res) => {
    ok(res, await review.reviewList(contextOf(req), res.locals.query as ExamReviewQuery));
  });

  router.post('/exams/review/approve', REVIEW, validate({ body: approveSelectedSheetsSchema }), async (req, res) => {
    ok(res, await review.approveSelected(contextOf(req), req.body));
  });

  // ── marks sheets
  router.get('/exams/mark-sheets/:id', VIEW, validate({ params: idParams }), async (req, res) => {
    ok(res, await marks.getSheet(contextOf(req), id(req)));
  });

  router.get('/exams/mark-sheets/:id/history', VIEW, validate({ params: idParams, query: historyQuery }), async (req, res) => {
    ok(res, await marks.cellHistory(contextOf(req), id(req), (res.locals.query as { studentId: string }).studentId));
  });

  router.patch('/exams/mark-sheets/:id/cells', ENTER, validate({ params: idParams, body: saveExamCellsSchema }), async (req, res) => {
    ok(res, await marks.saveCells(contextOf(req), id(req), req.body));
  });

  router.post('/exams/mark-sheets/:id/paste-preview', ENTER, validate({ params: idParams, body: pasteExamCellsSchema }), async (req, res) => {
    ok(res, await marks.pastePreview(contextOf(req), id(req), req.body));
  });

  router.get('/exams/mark-sheets/:id/template.csv', ENTER, validate({ params: idParams }), async (req, res) => {
    const file = await marks.templateCsv(contextOf(req), id(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.body);
  });

  router.post('/exams/mark-sheets/:id/import', ENTER, limiter(20), validate({ params: idParams }), csvUpload, async (req, res) => {
    const fields = parseOrThrow(importExamCellsFieldsSchema, req.body ?? {});
    ok(res, await marks.importCsv(contextOf(req), id(req), req.file, fields.dryRun === 'true'));
  });

  router.post('/exams/mark-sheets/:id/submit', ENTER, validate({ params: idParams, body: submitExamSheetSchema }), async (req, res) => {
    ok(res, await marks.submitSheet(contextOf(req), id(req), req.body, req.get('Idempotency-Key')));
  });

  router.post('/exams/mark-sheets/:id/return', REVIEW, validate({ params: idParams, body: returnExamSheetSchema }), async (req, res) => {
    ok(res, await review.returnSheet(contextOf(req), id(req), req.body));
  });

  router.post('/exams/mark-sheets/:id/approve', REVIEW, validate({ params: idParams, body: approveExamSheetSchema }), async (req, res) => {
    ok(res, await review.approveSheet(contextOf(req), id(req), req.body));
  });

  router.post('/exams/mark-sheets/:id/assign', PLAN, validate({ params: idParams, body: assignExamSheetSchema }), async (req, res) => {
    ok(res, await marks.assignSheet(contextOf(req), id(req), req.body));
  });

  // ── exam-day registers
  router.get('/exams/sittings/:sittingId/register', VIEW, validate({ params: sittingParams }), async (req, res) => {
    ok(res, await presence.getRegisters(contextOf(req), id(req, 'sittingId')));
  });

  router.put('/exams/sittings/:sittingId/register', VIEW, validate({ params: sittingParams, body: saveExamRegisterSchema }), async (req, res) => {
    ok(res, await presence.saveRegister(contextOf(req), id(req, 'sittingId'), req.body));
  });

  router.post('/exams/sittings/:sittingId/register/submit', VIEW, validate({ params: sittingParams, body: submitExamRegisterSchema }), async (req, res) => {
    ok(res, await presence.submitRegister(contextOf(req), id(req, 'sittingId'), req.body, req.get('Idempotency-Key')));
  });

  router.post('/exams/sittings/:sittingId/incidents', VIEW, validate({ params: sittingParams, body: createExamIncidentSchema }), async (req, res) => {
    created(res, await presence.addIncident(contextOf(req), id(req, 'sittingId'), req.body));
  });

  // ── per exam (after the fixed paths above; `/exams/:id/...` lives with the exam routes)
  router.post('/exams/:id/open-marks', PLAN, validate({ params: idParams, body: openMarksSchema }), async (req, res) => {
    ok(res, await marks.openMarks(contextOf(req), id(req), req.body));
  });

  router.get('/exams/:id/mark-sheets', requireAny('exam:plan', 'exam:marks:review'), validate({ params: idParams }), async (req, res) => {
    ok(res, await marks.examSheets(contextOf(req), id(req)));
  });
}
