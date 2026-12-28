import { Schema, model } from 'mongoose';
import { GST_ANSWERS, GST_FILINGS, GST_SELLS, type GstAnswer, type GstFiling, type GstSells } from '@shared';
import { auditFields, baseSchemaOptions, uuidPrimaryKey, type AuditFields, type BaseDoc } from '../../db/plugins/base';
import { tenantScopePlugin } from '../../db/plugins/tenant-scope';
import { financeCommon, type FinanceCommon } from '../finance/core/fields';

/**
 * Module 8 setup collections. The GST details of each bill line and purchase are saved on Finance's own rows (`fee_document_lines`,
 * `tax_lines`), so there is one set of books. Every row stores `legalEntityId`, as in Finance.
 */

/** The school's three answers. One row per legal entity; an answer is empty until someone gives it. */
export interface GstProfileDoc extends BaseDoc, FinanceCommon, AuditFields {
  registered: GstAnswer | null;
  sells: GstSells | null;
  recognised: GstAnswer | null;
  note: string | null;
  reviewedOn: string | null;
  reviewedBy: string | null;
}
const profileSchema = new Schema<GstProfileDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    registered: { type: String, enum: [...GST_ANSWERS, null], default: null },
    sells: { type: String, enum: [...GST_SELLS, null], default: null },
    recognised: { type: String, enum: [...GST_ANSWERS, null], default: null },
    note: { type: String, default: null },
    reviewedOn: { type: String, default: null },
    reviewedBy: { type: String, default: null },
    ...auditFields,
  },
  baseSchemaOptions('gst_profiles'),
);
profileSchema.index({ tenantId: 1, legalEntityId: 1 }, { unique: true });
profileSchema.plugin(tenantScopePlugin);
export const GstProfile = model<GstProfileDoc>('GstProfile', profileSchema);

export interface GstRegistrationDoc extends BaseDoc, FinanceCommon, AuditFields {
  gstin: string;
  stateCode: string;
  startDate: string;
  /** The last day it is used. */
  endDate: string | null;
  /** Empty: every campus that has no number of its own. */
  locationIds: string[];
  filing: GstFiling;
  /** Which number series its bills use. The first is 1, and a number that comes back keeps its series. */
  seriesNo: number;
}
const registrationSchema = new Schema<GstRegistrationDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    gstin: { type: String, required: true },
    stateCode: { type: String, required: true },
    startDate: { type: String, required: true },
    endDate: { type: String, default: null },
    locationIds: { type: [String], default: [] },
    filing: { type: String, enum: GST_FILINGS, default: 'MONTHLY' },
    seriesNo: { type: Number, required: true },
    ...auditFields,
  },
  baseSchemaOptions('gst_registrations'),
);
registrationSchema.index({ tenantId: 1, legalEntityId: 1, startDate: 1 });
registrationSchema.index({ tenantId: 1, legalEntityId: 1, gstin: 1, startDate: 1 }, { unique: true });
registrationSchema.plugin(tenantScopePlugin);
export const GstRegistration = model<GstRegistrationDoc>('GstRegistration', registrationSchema);

/** A tax code's rate from a date. The bill's date picks the rate, so an old bill always keeps its own. */
export interface GstRateVersionDoc extends BaseDoc, FinanceCommon {
  taxCodeId: string;
  rateBps: number;
  effectiveFrom: string;
  createdBy: string | null;
}
const rateVersionSchema = new Schema<GstRateVersionDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    taxCodeId: { type: String, required: true, immutable: true },
    rateBps: { type: Number, required: true },
    effectiveFrom: { type: String, required: true, immutable: true },
    createdBy: { type: String, default: null },
  },
  baseSchemaOptions('gst_rate_versions'),
);
rateVersionSchema.index({ tenantId: 1, legalEntityId: 1, taxCodeId: 1, effectiveFrom: 1 }, { unique: true });
rateVersionSchema.plugin(tenantScopePlugin);
export const GstRateVersion = model<GstRateVersionDoc>('GstRateVersion', rateVersionSchema);
