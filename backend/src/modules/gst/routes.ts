import { Router, type Response } from 'express';
import {
  addGstRateSchema, approveGstReturnSchema, confirmGstFilingSchema, createGstRegistrationSchema, decideMatchSchema, downloadGstReturnSchema, endGstRegistrationSchema, giveUpClaimSchema, gstDueDateSchema, gstFilesQuerySchema, gstMonthQuerySchema, gstPurchasesQuerySchema, gstRecordParamsSchema, gstRecordsQuerySchema, gstReturnLinesQuerySchema, gstReturnParamsSchema, gstReturnQuerySchema, gstReturnsQuerySchema, gstTemplateQuerySchema, idParamsSchema, importGstFileSchema, MAX_DOCUMENT_BYTES, payGstReturnSchema, prepareGstReturnSchema, previewGstSchema,
  recordGstFilingSchema, saveGstProfileSchema, sendBackGstFilingSchema, updateGstRegistrationSchema, type GstRecordType, type GstReturnType,
} from '@shared';
import { created, ok } from '../../core/http';
import { singleCsvUpload, singleDocumentUpload } from '../../core/upload';
import { validate } from '../../core/validate';
import { authenticate } from '../../platform/auth/authenticate';
import { limiter } from '../../platform/identity/rate-limit';
import { requirePermission } from '../../platform/rbac/require-permission';
import { contextOf } from '../../platform/rbac/tenant-context';
import { assertLocationAccess } from '../finance/core/context';
import { getAttention } from './attention.service';
import { determine } from './determine';
import * as purchases from './purchases.service';
import * as records from './records.service';
import * as returns from './returns.service';
import * as setup from './setup.service';
import { addRate } from './tax-codes.service';

/** Module 8 (GST), under `/finance/gst`. Tax codes, GST summaries and payments keep their older `/finance/tax…` addresses. */
export const gstRouter = Router();
gstRouter.use(authenticate);

const VIEW = requirePermission('finance:gst:view');
const MANAGE = requirePermission('finance:tax:manage');
const PREPARE = requirePermission('finance:gst:prepare');
const DECIDE = requirePermission('finance:tax:review');
const APPROVE = requirePermission('finance:gst:approve');
const idParams = validate({ params: idParamsSchema });

gstRouter.get('/profile', VIEW, async (req, res) => ok(res, await setup.getProfile(contextOf(req))));
gstRouter.put('/profile', MANAGE, validate({ body: saveGstProfileSchema }), async (req, res) => ok(res, await setup.saveProfile(contextOf(req), req.body)));

gstRouter.get('/registrations', VIEW, async (req, res) => ok(res, await setup.listRegistrations(contextOf(req))));
gstRouter.post('/registrations', MANAGE, validate({ body: createGstRegistrationSchema }), async (req, res) => created(res, await setup.createRegistration(contextOf(req), req.body)));
gstRouter.patch('/registrations/:id', MANAGE, idParams, validate({ body: updateGstRegistrationSchema }), async (req, res) => ok(res, await setup.updateRegistration(contextOf(req), req.params.id as string, req.body)));
gstRouter.post('/registrations/:id/end', MANAGE, idParams, validate({ body: endGstRegistrationSchema }), async (req, res) => ok(res, await setup.endRegistration(contextOf(req), req.params.id as string, req.body.endDate)));

gstRouter.post('/tax-codes/:id/rates', MANAGE, idParams, validate({ body: addGstRateSchema }), async (req, res) => ok(res, await addRate(contextOf(req), req.params.id as string, req.body)));

/** "What GST would this have?" Saves nothing. Anyone in Finance may ask: the expense form and the "Why?" panels use it. */
gstRouter.post('/preview', requirePermission('finance:view'), limiter(120), validate({ body: previewGstSchema }), async (req, res) => {
  const ctx = contextOf(req);
  await assertLocationAccess(ctx, req.body.locationId);
  return ok(res, await determine(ctx, req.body));
});

// ───────────────────────────────────────────────────────────── purchases, credit and the government file (Part 3)

const sendCsv = (res: Response, file: { name: string; csv: string }) =>
  void res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${file.name}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }).send(file.csv);

/** Claim, Claim Part and Don't Claim keep their older address, `POST /finance/tax/itc-review`. */
gstRouter.post('/2b/import', PREPARE, limiter(30), singleCsvUpload('file', 5 * 1024 * 1024), validate({ body: importGstFileSchema }), async (req, res) => created(res, await purchases.importFile(contextOf(req), req.file, req.body)));
gstRouter.get('/2b/imports', VIEW, validate({ query: gstFilesQuerySchema }), async (req, res) => ok(res, await purchases.listFiles(contextOf(req), res.locals.query)));
gstRouter.get('/2b/template', VIEW, validate({ query: gstTemplateQuerySchema }), async (req, res) => sendCsv(res, await purchases.fileTemplate(contextOf(req), res.locals.query)));
gstRouter.get('/purchases', VIEW, limiter(120), validate({ query: gstPurchasesQuerySchema }), async (req, res) => ok(res, await purchases.listPurchases(contextOf(req), res.locals.query)));
gstRouter.post('/purchases/give-up', DECIDE, limiter(60), validate({ body: giveUpClaimSchema }), async (req, res) => ok(res, await purchases.giveUp(contextOf(req), req.body)));
gstRouter.post('/matches', DECIDE, limiter(120), validate({ body: decideMatchSchema }), async (req, res) => ok(res, await purchases.decideMatch(contextOf(req), req.body)));
gstRouter.delete('/matches/:id', DECIDE, idParams, async (req, res) => ok(res, await purchases.undoMatch(contextOf(req), req.params.id as string)));

gstRouter.get('/attention', VIEW, limiter(120), validate({ query: gstMonthQuerySchema }), async (req, res) => ok(res, await getAttention(contextOf(req), res.locals.query)));
gstRouter.get('/summary', VIEW, limiter(120), validate({ query: gstMonthQuerySchema }), async (req, res) => ok(res, await records.getMonthSummary(contextOf(req), res.locals.query)));
gstRouter.get('/records/:type', VIEW, limiter(120), validate({ params: gstRecordParamsSchema, query: gstRecordsQuerySchema }), async (req, res) => {
  const type = req.params.type as GstRecordType;
  if (res.locals.query.format === 'csv') return sendCsv(res, await records.recordsCsv(contextOf(req), type, res.locals.query));
  return ok(res, await records.listRecords(contextOf(req), type, res.locals.query));
});

// ───────────────────────────────────────────────────────────── returns, filing and payment (Part 5)

const sendFile = (res: Response, file: returns.Download) =>
  void res.set({ 'Content-Type': file.type, 'Content-Disposition': `attachment; filename="${file.name}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }).send(file.body);
const typeParams = validate({ params: gstReturnParamsSchema, query: gstReturnQuerySchema });

gstRouter.get('/returns', VIEW, limiter(120), validate({ query: gstReturnsQuerySchema }), async (req, res) => ok(res, await returns.listReturns(contextOf(req), res.locals.query)));
gstRouter.post('/returns/prepare', PREPARE, limiter(60), validate({ body: prepareGstReturnSchema }), async (req, res) => ok(res, await returns.prepareReturn(contextOf(req), req.body)));
gstRouter.put('/returns/due-date', PREPARE, limiter(60), validate({ body: gstDueDateSchema }), async (req, res) => ok(res, await returns.setDueDate(contextOf(req), req.body)));
gstRouter.get('/returns/:type', VIEW, limiter(120), typeParams, async (req, res) => ok(res, await returns.getReturn(contextOf(req), req.params.type as GstReturnType, res.locals.query)));
gstRouter.get('/returns/:type/lines', VIEW, limiter(120), validate({ params: gstReturnParamsSchema, query: gstReturnLinesQuerySchema }), async (req, res) => ok(res, await returns.listReturnLines(contextOf(req), req.params.type as GstReturnType, res.locals.query)));

gstRouter.post('/returns/:id/approve', APPROVE, limiter(60), idParams, validate({ body: approveGstReturnSchema }), async (req, res) => ok(res, await returns.approveReturn(contextOf(req), req.params.id as string, req.body.fingerprint)));
gstRouter.post('/returns/:id/download', PREPARE, limiter(60), idParams, validate({ body: downloadGstReturnSchema }), async (req, res) => sendFile(res, await returns.downloadReturn(contextOf(req), req.params.id as string, req.body.format)));
gstRouter.post('/returns/:id/filing', PREPARE, limiter(30), idParams, singleDocumentUpload('file', MAX_DOCUMENT_BYTES, 10), validate({ body: recordGstFilingSchema }), async (req, res) => ok(res, await returns.recordFiling(contextOf(req), req.params.id as string, req.file, req.body)));
gstRouter.get('/returns/:id/proof', VIEW, limiter(60), idParams, async (req, res) => sendFile(res, await returns.getProof(contextOf(req), req.params.id as string)));
gstRouter.post('/returns/:id/filing/confirm', APPROVE, limiter(60), idParams, validate({ body: confirmGstFilingSchema }), async (req, res) => ok(res, await returns.confirmFiling(contextOf(req), req.params.id as string, req.body.arn)));
gstRouter.post('/returns/:id/filing/send-back', APPROVE, limiter(60), idParams, validate({ body: sendBackGstFilingSchema }), async (req, res) => ok(res, await returns.sendBackFiling(contextOf(req), req.params.id as string, req.body.reason)));
gstRouter.post('/returns/:id/payment', PREPARE, limiter(30), idParams, validate({ body: payGstReturnSchema }), async (req, res) => ok(res, await returns.recordPayment(contextOf(req), req.params.id as string, req.body)));
gstRouter.get('/returns/:id/pack', VIEW, limiter(30), idParams, async (req, res) => sendFile(res, await returns.proofPack(contextOf(req), req.params.id as string)));
