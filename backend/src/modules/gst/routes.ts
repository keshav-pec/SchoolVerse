import { Router, type Response } from 'express';
import {
  addGstRateSchema, createGstRegistrationSchema, decideMatchSchema, endGstRegistrationSchema, giveUpClaimSchema, gstFilesQuerySchema, gstMonthQuerySchema, gstPurchasesQuerySchema, gstRecordParamsSchema, gstRecordsQuerySchema, gstTemplateQuerySchema, idParamsSchema, importGstFileSchema, previewGstSchema, saveGstProfileSchema,
  updateGstRegistrationSchema, type GstRecordType,
} from '@shared';
import { created, ok } from '../../core/http';
import { singleCsvUpload } from '../../core/upload';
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
import * as setup from './setup.service';
import { addRate } from './tax-codes.service';

/** Module 8 (GST), under `/finance/gst`. Tax codes, GST summaries and payments keep their older `/finance/tax…` addresses. */
export const gstRouter = Router();
gstRouter.use(authenticate);

const VIEW = requirePermission('finance:gst:view');
const MANAGE = requirePermission('finance:tax:manage');
const PREPARE = requirePermission('finance:gst:prepare');
const DECIDE = requirePermission('finance:tax:review');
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
