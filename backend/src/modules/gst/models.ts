import { Schema, model } from 'mongoose';
import {
  GST_ANSWERS, GST_FILE_DOC_TYPES, GST_FILE_SOURCES, GST_FILINGS, GST_RETURN_PARTS, GST_RETURN_STATUSES, GST_RETURN_TYPES, GST_SELLS, MATCH_ACTIONS, type GstAnswer, type GstFileDocType, type GstFileSource, type GstFiling, type GstHeads, type Gstr1Figures, type Gstr3bFigures, type GstReturnPart,
  type GstReturnStatus, type GstReturnType, type GstSells, type GstTotals, type MatchAction, type TaxCategory,
} from '@shared';
import { auditFields, baseSchemaOptions, uuidPrimaryKey, type AuditFields, type BaseDoc } from '../../db/plugins/base';
import { tenantScopePlugin } from '../../db/plugins/tenant-scope';
import { financeCommon, type FinanceCommon } from '../finance/core/fields';
import { immutablePlugin } from '../finance/core/immutable';

/**
 * Module 8 collections: the setup, the government's files and what people decided about them, and the returns. The GST details of each bill line and purchase are saved on Finance's own rows (`fee_document_lines`,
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
  /** The first month whose returns are made here (`2026-11`). Null: from the start date, or from the first financial year in SchoolVerse. */
  returnsFrom: string | null;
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
    returnsFrom: { type: String, default: null },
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

// ───────────────────────────────────────────────────────────── returns (Part 5)

export interface GstReturnFiling {
  arn: string;
  filedOn: string;
  proofName: string;
  recordedBy: string;
  recordedAt: Date;
  confirmedBy: string | null;
  confirmedAt: Date | null;
  /** What the portal showed, when it was not our numbers. The approved version is never changed. */
  portal: (GstHeads & { reason: string }) | null;
  sentBackReason: string | null;
}
export interface GstReturnPayment {
  paidOn: string;
  cashPaise: number;
  creditUsedPaise: number;
  interestPaise: number;
  lateFeePaise: number;
  challanNumber: string | null;
  bankAccountId: string | null;
  journalId: string;
  recordedBy: string;
}

/** One return: a GST number, a month and a type. The row is made when somebody first touches it; before that the return is only worked out. */
export interface GstReturnDoc extends BaseDoc, FinanceCommon {
  gstin: string;
  month: string;
  type: GstReturnType;
  status: GstReturnStatus;
  /** Every change adds one, so two people acting at once never both win. */
  revision: number;
  dueDate: string | null;
  dueDateReason: string | null;
  preparedBy: string | null;
  preparedAt: Date | null;
  /** The numbers that were prepared, and after approval the numbers that were approved. */
  fingerprint: string | null;
  checksReason: string | null;
  acceptedIds: string[];
  versionId: string | null;
  versionNo: number;
  approvedBy: string | null;
  approvedAt: Date | null;
  /** Its own field, so that one acknowledgement can never be used for two returns. */
  arn: string | null;
  filing: GstReturnFiling | null;
  proofKey: string | null;
  payment: GstReturnPayment | null;
}
const heads = { cgstPaise: { type: Number, required: true }, sgstPaise: { type: Number, required: true }, igstPaise: { type: Number, required: true } };
const returnSchema = new Schema<GstReturnDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    gstin: { type: String, required: true, immutable: true },
    month: { type: String, required: true, immutable: true },
    type: { type: String, enum: GST_RETURN_TYPES, required: true, immutable: true },
    status: { type: String, enum: GST_RETURN_STATUSES, default: 'NOT_STARTED' },
    revision: { type: Number, default: 0 },
    dueDate: { type: String, default: null },
    dueDateReason: { type: String, default: null },
    preparedBy: { type: String, default: null },
    preparedAt: { type: Date, default: null },
    fingerprint: { type: String, default: null },
    checksReason: { type: String, default: null },
    acceptedIds: { type: [String], default: [] },
    versionId: { type: String, default: null },
    versionNo: { type: Number, default: 0 },
    approvedBy: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    arn: { type: String, default: null },
    filing: { type: Schema.Types.Mixed, default: null },
    proofKey: { type: String, default: null, select: false },
    payment: { type: Schema.Types.Mixed, default: null },
  },
  baseSchemaOptions('gst_returns'),
);
returnSchema.index({ tenantId: 1, legalEntityId: 1, gstin: 1, type: 1, month: 1 }, { unique: true, name: 'one_return_per_number_type_and_month' });
returnSchema.index({ tenantId: 1, arn: 1 }, { unique: true, partialFilterExpression: { arn: { $type: 'string' } }, name: 'one_return_per_arn' });
returnSchema.plugin(tenantScopePlugin);
export const GstReturn = model<GstReturnDoc>('GstReturn', returnSchema);

/** The numbers as they were approved. A change makes a new version; this one stays. */
export interface GstReturnVersionDoc extends BaseDoc, FinanceCommon {
  returnId: string;
  versionNo: number;
  type: GstReturnType;
  month: string;
  gstin: string;
  figures: Gstr1Figures | Gstr3bFigures;
  fingerprint: string;
  recordCount: number;
  /** When the records were read, just before the approval. */
  readAt: Date;
  /** Things that looked wrong and were accepted, each with its reason. */
  accepted: { title: string; reason: string }[];
  preparedBy: string;
  approvedBy: string;
}
const versionSchema = new Schema<GstReturnVersionDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    returnId: { type: String, required: true },
    versionNo: { type: Number, required: true },
    type: { type: String, enum: GST_RETURN_TYPES, required: true },
    month: { type: String, required: true },
    gstin: { type: String, required: true },
    figures: { type: Schema.Types.Mixed, required: true },
    fingerprint: { type: String, required: true },
    recordCount: { type: Number, required: true },
    readAt: { type: Date, required: true },
    accepted: { type: [new Schema({ title: String, reason: String }, { _id: false })], default: [] },
    preparedBy: { type: String, required: true },
    approvedBy: { type: String, required: true },
  },
  baseSchemaOptions('gst_return_versions'),
);
versionSchema.index({ tenantId: 1, returnId: 1, versionNo: 1 }, { unique: true });
versionSchema.plugin(immutablePlugin);
versionSchema.plugin(tenantScopePlugin);
export const GstReturnVersion = model<GstReturnVersionDoc>('GstReturnVersion', versionSchema);

/** One record behind an approved version, copied as it was. */
export interface ReturnLine extends GstTotals {
  /** `sale:<line>`, or `credit:<line>:<n>` for the nth time a purchase's credit is reported (used first, taken back later). */
  recordKey: string;
  part: GstReturnPart;
  sourceType: string;
  sourceId: string;
  lineId: string;
  document: string;
  number: string;
  date: string;
  description: string;
  kind: TaxCategory;
  rateBps: number;
  hsnSac: string | null;
  unit: string | null;
  quantity: number;
  earlier: boolean;
}
export interface GstReturnLineDoc extends BaseDoc, FinanceCommon, ReturnLine {
  returnId: string;
  versionId: string;
}
const returnLineSchema = new Schema<GstReturnLineDoc>(
  {
    ...uuidPrimaryKey, ...financeCommon,
    returnId: { type: String, required: true },
    versionId: { type: String, required: true },
    recordKey: { type: String, required: true },
    part: { type: String, enum: GST_RETURN_PARTS, required: true },
    sourceType: { type: String, required: true },
    sourceId: { type: String, required: true },
    lineId: { type: String, required: true },
    document: { type: String, required: true },
    number: { type: String, default: '' },
    date: { type: String, required: true },
    description: { type: String, default: '' },
    kind: { type: String, required: true },
    rateBps: { type: Number, required: true },
    hsnSac: { type: String, default: null },
    unit: { type: String, default: null },
    quantity: { type: Number, required: true },
    taxableValuePaise: { type: Number, required: true },
    ...heads,
    taxPaise: { type: Number, required: true },
    earlier: { type: Boolean, required: true },
  },
  baseSchemaOptions('gst_return_lines'),
);
returnLineSchema.index({ tenantId: 1, versionId: 1, part: 1 });
returnLineSchema.plugin(immutablePlugin);
returnLineSchema.plugin(tenantScopePlugin);
export const GstReturnLine = model<GstReturnLineDoc>('GstReturnLine', returnLineSchema);

/**
 * Which approved return holds a record now. The unique index is what keeps a record in one return of each type. The rows of a return are
 * replaced when it is approved again, so an older version keeps its lines without holding on to them.
 */
export interface GstReportedRecordDoc extends BaseDoc, FinanceCommon {
  type: GstReturnType;
  recordKey: string;
  lineId: string;
  returnId: string;
}
const reportedSchema = new Schema<GstReportedRecordDoc>(
  { ...uuidPrimaryKey, ...financeCommon, type: { type: String, enum: GST_RETURN_TYPES, required: true }, recordKey: { type: String, required: true }, lineId: { type: String, required: true }, returnId: { type: String, required: true } },
  baseSchemaOptions('gst_reported_records'),
);
reportedSchema.index({ tenantId: 1, legalEntityId: 1, type: 1, recordKey: 1 }, { unique: true, name: 'one_return_per_record' });
reportedSchema.index({ tenantId: 1, lineId: 1 });
reportedSchema.index({ tenantId: 1, returnId: 1 });
reportedSchema.plugin(tenantScopePlugin);
export const GstReportedRecord = model<GstReportedRecordDoc>('GstReportedRecord', reportedSchema);
