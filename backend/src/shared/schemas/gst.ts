import { z } from 'zod';
import { PRICE_MODES, TAX_CATEGORIES } from '../finance';
import { ITC_STATUSES } from '../finance-ops';
import { GST_ANSWERS, GST_FILINGS, GST_RECORD_TYPES, GST_SELLS, GST_SOURCES, MATCH_ACTIONS, MATCH_RESULTS } from '../gst';
import { paginationQuerySchema, uuidSchema } from './common';
import { optionalDateSchema, optionalText, requiredDateSchema, requiredText } from './fields';
import { bpsSchema, gstinSchema, positivePaiseSchema } from './finance';

/** Module 8 (GST): request bodies. Every body is `.strict()`, and money is whole paise as in Finance. */

const stateCode = z.string().trim().regex(/^[0-9]{2}$/, { message: 'A state code has 2 digits, like 03.' });
const locationIds = z.array(uuidSchema).max(50);

export const saveGstProfileSchema = z
  .object({
    registered: z.enum(GST_ANSWERS, { message: 'Choose Yes, No or Not Sure.' }),
    sells: z.enum(GST_SELLS, { message: 'Choose what the school sells.' }),
    recognised: z.enum(GST_ANSWERS, { message: 'Choose Yes, No or Not Sure.' }),
    note: optionalText(500),
    reviewedOn: optionalDateSchema,
  })
  .strict();
export type SaveGstProfileData = z.output<typeof saveGstProfileSchema>;

export const createGstRegistrationSchema = z
  .object({ gstin: gstinSchema, stateCode: stateCode.optional(), startDate: requiredDateSchema, endDate: optionalDateSchema, locationIds: locationIds.default([]), filing: z.enum(GST_FILINGS).default('MONTHLY') })
  .strict();
export type CreateGstRegistrationData = z.output<typeof createGstRegistrationSchema>;
export const updateGstRegistrationSchema = z
  .object({ gstin: gstinSchema.optional(), stateCode: stateCode.optional(), startDate: requiredDateSchema.optional(), locationIds: locationIds.optional(), filing: z.enum(GST_FILINGS).optional() })
  .strict();
export type UpdateGstRegistrationData = z.output<typeof updateGstRegistrationSchema>;
export const endGstRegistrationSchema = z.object({ endDate: requiredDateSchema }).strict();

export const addGstRateSchema = z
  .object({ rateBps: bpsSchema.refine((n) => n > 0, { message: 'Enter a rate above zero.' }), effectiveFrom: requiredDateSchema, preview: z.boolean().default(false) })
  .strict();
export type AddGstRateData = z.output<typeof addGstRateSchema>;

export const previewGstSchema = z
  .object({
    source: z.enum(GST_SOURCES).default('SALE'),
    date: requiredDateSchema,
    locationId: uuidSchema,
    taxCodeId: uuidSchema.nullable().optional(),
    /** A purchase only: the rate printed on the vendor's bill. */
    rateBps: bpsSchema.optional(),
    amountPaise: positivePaiseSchema,
    priceMode: z.enum(PRICE_MODES).default('EXCLUSIVE'),
    otherStateCode: stateCode.nullable().optional(),
    otherGstin: gstinSchema.nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.source === 'PURCHASE' && v.rateBps === undefined) ctx.addIssue({ code: 'custom', path: ['rateBps'], message: 'Enter the GST rate on the vendor\'s bill.' });
  });
export type PreviewGstData = z.output<typeof previewGstSchema>;

// ───────────────────────────────────────────────────────────── purchases, credit and the government file (Part 3)

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Choose a month.' });
/** Left out when the school has one GST number. */
const registrationId = uuidSchema.optional();

/** Multipart fields that travel with the file. */
export const importGstFileSchema = z.object({ month, registrationId, replace: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') }).strict();
export type ImportGstFileData = z.output<typeof importGstFileSchema>;
export const gstTemplateQuerySchema = z.object({ month, registrationId });
export const gstFilesQuerySchema = z.object({ registrationId });
export const gstMonthQuerySchema = z.object({ month: month.optional(), registrationId });
export type GstMonthQuery = z.output<typeof gstMonthQuerySchema>;
export const gstPurchasesQuerySchema = gstMonthQuerySchema.extend({ result: z.enum(MATCH_RESULTS).optional(), toCheck: z.enum(['true', 'false']).transform((v) => v === 'true').optional(), q: z.string().trim().max(60).optional() });
export type GstPurchasesQuery = z.output<typeof gstPurchasesQuerySchema>;

export const decideMatchSchema = z
  .object({ action: z.enum(MATCH_ACTIONS), documentId: uuidSchema, purchase: z.object({ sourceType: z.string().min(1).max(40), sourceId: uuidSchema }).strict().optional(), reason: optionalText(300) })
  .strict()
  .superRefine((v, ctx) => {
    if (['SAME_BILL', 'NOT_SAME_BILL'].includes(v.action) && !v.purchase) ctx.addIssue({ code: 'custom', path: ['purchase'], message: 'Choose the purchase.' });
    if (['ACCEPT_DIFFERENCE', 'NOT_OURS'].includes(v.action) && !v.reason) ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Write the reason.' });
  });
export type DecideMatchData = z.output<typeof decideMatchSchema>;
export const giveUpClaimSchema = z.object({ lineIds: z.array(uuidSchema).min(1).max(100), reason: requiredText('Reason', 300) }).strict();

export const gstRecordParamsSchema = z.object({ type: z.enum(GST_RECORD_TYPES) });
export const gstRecordsQuerySchema = paginationQuerySchema.extend({
  month: month.optional(), registrationId, q: z.string().trim().max(60).optional(), kind: z.enum(TAX_CATEGORIES).optional(), itcStatus: z.enum(ITC_STATUSES).optional(), format: z.enum(['json', 'csv']).default('json'),
});
export type GstRecordsQuery = z.output<typeof gstRecordsQuerySchema>;
