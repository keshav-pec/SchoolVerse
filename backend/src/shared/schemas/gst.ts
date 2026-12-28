import { z } from 'zod';
import { PRICE_MODES } from '../finance';
import { GST_ANSWERS, GST_FILINGS, GST_SELLS, GST_SOURCES } from '../gst';
import { uuidSchema } from './common';
import { optionalDateSchema, optionalText, requiredDateSchema } from './fields';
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
