import type { PriceMode, TaxCategory } from './finance';

/**
 * Module 8 (GST) contracts. GST knows nothing about students or fee plans: Finance asks what GST applies to one amount, and saves the
 * answer with its own bill or purchase.
 */

// ───────────────────────────────────────────────────────────── the GST number

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const GSTIN_EXAMPLE = '03AAAAA0000A1ZC';

/** The last character of a GSTIN is worked out from the first 14, so one wrong letter is caught. */
export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const product = GSTIN_CHARS.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36]!;
}
export const gstinCheckOk = (gstin: string) => gstin.length === 15 && gstinCheckCharacter(gstin.slice(0, 14)) === gstin[14];

/** Union territories that charge UTGST beside CGST. It is stored in the SGST column, which is where the return puts it too. */
const UTGST_STATES = ['04', '26', '31', '35', '38'];
export const stateTaxLabel = (stateCode: string | null | undefined): 'SGST' | 'UTGST' => (stateCode && UTGST_STATES.includes(stateCode) ? 'UTGST' : 'SGST');

// ───────────────────────────────────────────────────────────── setup

export const GST_ANSWERS = ['YES', 'NO', 'NOT_SURE'] as const;
export type GstAnswer = (typeof GST_ANSWERS)[number];
export const GST_SELLS = ['EXEMPT_ONLY', 'ALSO_TAXABLE', 'NOT_SURE'] as const;
export type GstSells = (typeof GST_SELLS)[number];
/** NOT_NEEDED: no returns, no due dates. ACTIVE: registered, checks are on. NEEDS_REVIEW: something is not answered or does not add up. */
export const GST_SETUP_RESULTS = ['NOT_NEEDED', 'ACTIVE', 'NEEDS_REVIEW'] as const;
export type GstSetupResult = (typeof GST_SETUP_RESULTS)[number];
export const GST_FILINGS = ['MONTHLY', 'QUARTERLY'] as const;
export type GstFiling = (typeof GST_FILINGS)[number];
/** One number series per GST number, and a bill number has room for one digit. */
export const MAX_GST_SERIES = 9;

export interface GstRegistrationDTO {
  registrationId: string;
  gstin: string;
  stateCode: string;
  stateName: string | null;
  startDate: string;
  /** The last day the number is used. Empty while it is running. */
  endDate: string | null;
  /** Empty: every campus that has no number of its own. */
  locationIds: string[];
  filing: GstFiling;
  /** Said plainly when this number files in a way SchoolVerse can't prepare yet. */
  filingNote: string | null;
  /** On at least one bill or purchase, so the number itself can't be changed. */
  inUse: boolean;
  active: boolean;
}

export interface GstProfileDTO {
  registered: GstAnswer | null;
  sells: GstSells | null;
  recognised: GstAnswer | null;
  note: string | null;
  reviewedOn: string | null;
  result: GstSetupResult;
  headline: string;
  missing: { key: string; message: string }[];
  /** Worth asking the accountant about, but nothing is stopped. */
  notes: string[];
  /** Only an ACTIVE school that files monthly has returns and due dates. */
  returnsOn: boolean;
  registrations: GstRegistrationDTO[];
}

export interface GstRateDTO {
  rateBps: number;
  /** Null for the rate the tax code started with. */
  effectiveFrom: string | null;
}

export interface AddGstRateDTO {
  taxCodeId: string;
  rates: GstRateDTO[];
  /** The fee types that will use the new rate from that day. */
  affected: { id: string; label: string }[];
  message: string;
}

// ───────────────────────────────────────────────────────────── the answer

/** READY: use it. NEEDS_REVIEW: a fact is missing (with `amounts` when the sum is still known). BLOCKED: it must not be billed like this. */
export const GST_ANSWER_STATUSES = ['READY', 'NEEDS_REVIEW', 'BLOCKED'] as const;
export type GstAnswerStatus = (typeof GST_ANSWER_STATUSES)[number];
export const GST_SOURCES = ['SALE', 'PURCHASE'] as const;
export type GstSourceKind = (typeof GST_SOURCES)[number];
export type GstIssue = 'TAX_CODE_MISSING' | 'GST_NUMBER_MISSING' | 'GST_EXEMPTION_NOT_ALLOWED' | 'SCHOOL_NOT_CONFIRMED' | 'HSN_MISSING' | 'OTHER_STATE_UNKNOWN';

export interface GstAmounts {
  priceMode: PriceMode;
  taxableValuePaise: number;
  cgstPaise: number;
  /** SGST, or UTGST in a union territory. */
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  totalPaise: number;
  /** The sum in words: "₹1,000 + 5% GST ₹50 = ₹1,050". */
  explanation: string;
}

export interface GstDeterminationDTO {
  status: GstAnswerStatus;
  issue: GstIssue | null;
  kind: TaxCategory | null;
  rateBps: number | null;
  /** Null when the right GST is not known. It is never quietly zero. */
  amounts: GstAmounts | null;
  hsnSac: string | null;
  unit: string | null;
  /** The school's own GST number for this campus and date. */
  gstin: string | null;
  /** The school's state for this campus and date. */
  stateCode: string | null;
  /** A purchase only: true when the school and the vendor both have a GST number. The bill number is checked by Finance. */
  canClaim: boolean;
  /** One plain sentence. */
  reason: string;
}

/** What each bill line keeps, so a later change to a tax code never changes an old bill. */
export interface GstSnapshotDTO {
  kind: TaxCategory;
  rateBps: number;
  hsnSac: string | null;
  unit: string | null;
  gstin: string | null;
  reason: string;
}

export const DOCUMENT_HEADINGS = ['FEE_BILL', 'TAX_INVOICE', 'BILL_OF_SUPPLY', 'INVOICE_CUM_BILL_OF_SUPPLY', 'CREDIT_NOTE', 'DEBIT_NOTE'] as const;
export type DocumentHeading = (typeof DOCUMENT_HEADINGS)[number];
export const DOCUMENT_HEADING_LABELS: Record<DocumentHeading, string> = {
  FEE_BILL: 'Fee Bill', TAX_INVOICE: 'Tax Invoice', BILL_OF_SUPPLY: 'Bill of Supply', INVOICE_CUM_BILL_OF_SUPPLY: 'Invoice-cum-Bill of Supply', CREDIT_NOTE: 'Credit Note', DEBIT_NOTE: 'Debit Note',
};

/** The GST on one charge in a few plain words, for parents and printed bills: "not charged (education)" or "5%". */
export function gstWords(line: { kind: TaxCategory; rateBps: number; education: boolean; isDeposit: boolean }): string {
  if (line.isDeposit) return 'not charged (deposit)';
  if (line.kind === 'TAXABLE') return `${Number((line.rateBps / 100).toFixed(2))}%`;
  if (line.kind === 'NIL_RATED') return '0%';
  if (line.kind === 'OUT_OF_SCOPE') return 'not charged';
  return line.education ? 'not charged (education)' : 'not charged (exempt)';
}

/** One bill, credit note or debit note as it prints, for the office and for parents. It has no internal ids. */
export interface BillPaperDTO {
  schoolName: string;
  schoolAddress: string | null;
  gstin: string | null;
  heading: DocumentHeading;
  number: string;
  /** On a credit or debit note: the bill it changes. */
  against: { number: string; date: string } | null;
  issueDate: string;
  /** Null on a credit note: nothing is due. */
  dueDate: string | null;
  studentName: string;
  admissionNumber: string | null;
  className: string | null;
  /** SGST, or UTGST in a union territory. */
  stateTax: 'SGST' | 'UTGST';
  lines: { description: string; hsnSac: string | null; unit: string | null; basePaise: number; discountPaise: number; taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; taxPaise: number; totalPaise: number; gst: string | null }[];
  totals: { taxableValuePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number };
  paidPaise: number;
  balancePaise: number;
}
