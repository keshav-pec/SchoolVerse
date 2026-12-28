import { Router } from 'express';
import { addGstRateSchema, createGstRegistrationSchema, endGstRegistrationSchema, idParamsSchema, previewGstSchema, saveGstProfileSchema, updateGstRegistrationSchema } from '@shared';
import { created, ok } from '../../core/http';
import { validate } from '../../core/validate';
import { authenticate } from '../../platform/auth/authenticate';
import { limiter } from '../../platform/identity/rate-limit';
import { requirePermission } from '../../platform/rbac/require-permission';
import { contextOf } from '../../platform/rbac/tenant-context';
import { assertLocationAccess } from '../finance/core/context';
import { determine } from './determine';
import * as setup from './setup.service';
import { addRate } from './tax-codes.service';

/** Module 8 (GST), under `/finance/gst`. Tax codes, GST summaries and payments keep their older `/finance/tax…` addresses. */
export const gstRouter = Router();
gstRouter.use(authenticate);

const VIEW = requirePermission('finance:gst:view');
const MANAGE = requirePermission('finance:tax:manage');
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
