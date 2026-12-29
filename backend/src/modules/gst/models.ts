import { Schema, model } from 'mongoose';
import { GST_ANSWERS, GST_FILE_DOC_TYPES, GST_FILE_SOURCES, GST_FILINGS, GST_SELLS, MATCH_ACTIONS, type GstAnswer, type GstFileDocType, type GstFileSource, type GstFiling, type GstHeads, type GstSells, type MatchAction } from '@shared';
import { auditFields, baseSchemaOptions, uuidPrimaryKey, type AuditFields, type BaseDoc } from '../../db/plugins/base';
import { tenantScopePlugin } from '../../db/plugins/tenant-scope';
import { financeCommon, type FinanceCommon } from '../finance/core/fields';
import { immutablePlugin } from '../finance/core/immutable';

/**
 * Module 8 collections: the setup, the government's files and what people decided about them. The GST details of each bill line and purchase are saved on Finance's own rows (`fee_document_lines`,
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

/** One uploaded GSTR-2B (the government's list of what suppliers say they sold to the school). One is in use per GST number and month. */
export interface Gst2bImportDoc extends BaseDoc, FinanceCommon {
  gstin: string;
  month: string;
  source: GstFileSource;
  fileName: string;
  fileHash: string;
  /** The file as it was uploaded, in private storage. */
  fileKey: string;
  rowCount: number;
  state: 'ACTIVE' | 'REPLACED';
  importedBy: string;
  replacedBy: string | null;
}
const importSchema = new Schema<Gst2bImportDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    gstin: { type: String, required: true, immutable: true },
    month: { type: String, required: true, immutable: true },
    source: { type: String, enum: GST_FILE_SOURCES, required: true },
    fileName: { type: String, required: true },
    fileHash: { type: String, required: true },
    fileKey: { type: String, required: true, select: false },
    rowCount: { type: Number, required: true },
    state: { type: String, enum: ['ACTIVE', 'REPLACED'], default: 'ACTIVE' },
    importedBy: { type: String, required: true },
    replacedBy: { type: String, default: null },
  },
  baseSchemaOptions('gst_2b_imports'),
);
importSchema.index({ tenantId: 1, legalEntityId: 1, gstin: 1, month: 1 }, { unique: true, partialFilterExpression: { state: 'ACTIVE' }, name: 'one_government_file_per_month' });
importSchema.plugin(tenantScopePlugin);
export const Gst2bImport = model<Gst2bImportDoc>('Gst2bImport', importSchema);

/** One row of the government file, exactly as it came. */
export interface Gst2bDocumentDoc extends BaseDoc, FinanceCommon, GstHeads {
  importId: string;
  gstin: string;
  month: string;
  vendorGstin: string;
  vendorName: string | null;
  type: GstFileDocType;
  number: string;
  date: string;
  taxableValuePaise: number;
  /** False when the government says this credit can't be used. */
  creditAllowed: boolean;
  creditNote: string | null;
}
const documentSchema = new Schema<Gst2bDocumentDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    importId: { type: String, required: true },
    gstin: { type: String, required: true },
    month: { type: String, required: true },
    vendorGstin: { type: String, required: true },
    vendorName: { type: String, default: null },
    type: { type: String, enum: GST_FILE_DOC_TYPES, required: true },
    number: { type: String, required: true },
    date: { type: String, required: true },
    taxableValuePaise: { type: Number, required: true },
    cgstPaise: { type: Number, default: 0 },
    sgstPaise: { type: Number, default: 0 },
    igstPaise: { type: Number, default: 0 },
    creditAllowed: { type: Boolean, default: true },
    creditNote: { type: String, default: null },
  },
  baseSchemaOptions('gst_2b_documents'),
);
documentSchema.index({ tenantId: 1, importId: 1 });
documentSchema.plugin(immutablePlugin);
documentSchema.plugin(tenantScopePlugin);
export const Gst2bDocument = model<Gst2bDocumentDoc>('Gst2bDocument', documentSchema);

/**
 * What a person decided about a government bill. Everything else about matching is worked out from the two lists each time, so it is never
 * out of date. `docKey` names the bill, not the uploaded row, so a decision stays when the month's file is replaced.
 */
export interface GstPurchaseMatchDoc extends BaseDoc, FinanceCommon {
  decisionKey: string;
  docKey: string;
  action: MatchAction;
  /** `expense:<id>` or `vendor_bill:<id>`. */
  purchaseRef: string | null;
  gstin: string;
  reason: string | null;
  /** The two amounts that were accepted. If either changes, the difference is asked about again. */
  ourTaxPaise: number | null;
  theirTaxPaise: number | null;
  decidedBy: string;
}
const matchSchema = new Schema<GstPurchaseMatchDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    decisionKey: { type: String, required: true },
    docKey: { type: String, required: true },
    action: { type: String, enum: MATCH_ACTIONS, required: true },
    purchaseRef: { type: String, default: null },
    gstin: { type: String, required: true },
    reason: { type: String, default: null },
    ourTaxPaise: { type: Number, default: null },
    theirTaxPaise: { type: Number, default: null },
    decidedBy: { type: String, required: true },
  },
  baseSchemaOptions('gst_purchase_matches'),
);
matchSchema.index({ tenantId: 1, legalEntityId: 1, decisionKey: 1 }, { unique: true });
matchSchema.plugin(tenantScopePlugin);
export const GstPurchaseMatch = model<GstPurchaseMatchDoc>('GstPurchaseMatch', matchSchema);
