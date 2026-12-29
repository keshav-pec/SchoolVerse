import type { PriceMode, TaxCategory } from './finance';
import type { GstReturnStatus, GstReturnType } from './gst-returns';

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
  /** The first month whose returns are made here. Null: from its start date, or from the first financial year in SchoolVerse. */
  returnsFrom: string | null;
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

// ───────────────────────────────────────────────────────────── purchases, credit and the government file (Part 3)

/** CGST, SGST (or UTGST) and IGST kept apart, because credit of one can't always pay another. */
export interface GstHeads {
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/** TEMPLATE: our CSV. PORTAL_JSON: the file the GST portal gives, which was never tried with a real one. */
export const GST_FILE_SOURCES = ['TEMPLATE', 'PORTAL_JSON'] as const;
export type GstFileSource = (typeof GST_FILE_SOURCES)[number];
export const GST_FILE_UNTESTED_NOTE = 'Read from the portal\'s JSON file. This was not tested with a real file, so compare a few bills with the portal.';
export const GST_FILE_DOC_TYPES = ['INVOICE', 'DEBIT_NOTE', 'CREDIT_NOTE'] as const;
export type GstFileDocType = (typeof GST_FILE_DOC_TYPES)[number];

export interface GstFileDTO {
  importId: string;
  gstin: string;
  month: string;
  source: GstFileSource;
  /** Said plainly when the reader was never tried with a real file. */
  note: string | null;
  fileName: string;
  rowCount: number;
  uploadedByName: string | null;
  uploadedAt: string;
  /** REPLACED: a newer file for the same month took its place. */
  state: 'ACTIVE' | 'REPLACED';
}

/** What comparing our purchases with the government file found. */
export const MATCH_RESULTS = ['MATCHED', 'DIFFERENT', 'NOT_IN_FILE', 'NOT_IN_BOOKS', 'NO_DETAILS'] as const;
export type MatchResult = (typeof MATCH_RESULTS)[number];
export const MATCH_RESULT_LABELS: Record<MatchResult, string> = {
  MATCHED: 'Matched', DIFFERENT: 'Amounts differ', NOT_IN_FILE: 'Not in the government file', NOT_IN_BOOKS: 'Not in our books', NO_DETAILS: 'Can\'t be compared',
};
/** SAME_BILL confirms a suggestion, NOT_SAME_BILL refuses it. ACCEPT_DIFFERENCE and NOT_OURS need a reason. */
export const MATCH_ACTIONS = ['SAME_BILL', 'NOT_SAME_BILL', 'ACCEPT_DIFFERENCE', 'NOT_OURS'] as const;
export type MatchAction = (typeof MATCH_ACTIONS)[number];

/** READY: used in the return of `month`. WAITING: claimed, but not in the government file yet, or something must be checked first. */
export type CreditState = 'READY' | 'WAITING' | 'NOT_DECIDED' | 'NOT_CLAIMED';

/** "₹2,000 of ₹4,02,000 sold in November had GST. That is 0.5%." Null shares mean nothing was sold that month. */
export interface ClaimShareDTO {
  month: string;
  taxablePaise: number;
  allPaise: number;
  shareBps: number | null;
  sum: string;
}

export interface ClaimSuggestionDTO {
  decision: 'ELIGIBLE' | 'PARTIAL' | 'NOT_ELIGIBLE';
  /** Claim Part only: what the share comes to. */
  claimPaise: number | null;
  reason: string;
}

export interface GstPurchaseLineDTO extends GstHeads {
  lineId: string;
  /** `expense` or `vendor_bill`, and its id, to open it. */
  sourceType: string;
  sourceId: string;
  sourceNumber: string;
  date: string;
  taxableValuePaise: number;
  rateBps: number;
  taxPaise: number;
  itcStatus: 'ELIGIBLE' | 'NOT_ELIGIBLE' | 'NEEDS_REVIEW' | 'PARTIAL';
  claimPaise: number;
  givenUpPaise: number;
  decisionReason: string | null;
  /** False while the expense or bill waits for approval. */
  posted: boolean;
  /** Why it can't be claimed at all: "the vendor has no GST number". */
  cannotClaim: string | null;
  /** Only on a line that waits for a decision. A person always confirms it. */
  suggestion: ClaimSuggestionDTO | null;
}

/** One side of a comparison. */
export interface GstBillSideDTO extends GstHeads {
  number: string | null;
  date: string;
  taxableValuePaise: number;
  taxPaise: number;
}

/** One supplier's bill: ours, the government's, or both next to each other. */
export interface GstPurchaseDTO {
  /** Stays the same while the bill does. */
  key: string;
  month: string;
  result: MatchResult;
  /** A person should look at it: it does not agree with the government file, or its claim is not decided. */
  needsCheck: boolean;
  /** One plain sentence. */
  message: string;
  vendorGstin: string | null;
  vendorName: string | null;
  ours: (GstBillSideDTO & { lines: GstPurchaseLineDTO[] }) | null;
  government: (GstBillSideDTO & { documentId: string; type: GstFileDocType; month: string; creditAllowed: boolean; creditNote: string | null }) | null;
  /** Our GST minus the government's. */
  differencePaise: number;
  /** On a government bill we don't have: a purchase of ours that looks like it. Only a person can say so. */
  possible: { sourceType: string; sourceId: string; sourceNumber: string; billNumber: string | null; date: string; taxPaise: number; why: string } | null;
  decision: { matchId: string; action: MatchAction; reason: string | null; decidedByName: string | null; decidedAt: string } | null;
  credit: GstHeads & { state: CreditState; totalPaise: number; /** The return month that uses it. */ month: string | null };
}

export interface GstPurchaseListDTO {
  registrationId: string;
  gstin: string;
  month: string;
  /** Null until the month's government file is uploaded. */
  file: GstFileDTO | null;
  counts: Record<MatchResult, number> & { all: number; toCheck: number };
  share: ClaimShareDTO;
  items: GstPurchaseDTO[];
}

export interface GstUploadResultDTO {
  file: GstFileDTO;
  counts: GstPurchaseListDTO['counts'];
}

/** MUST_FIX stops a return. CHECK can be accepted with a reason. INFO is only good to know and is never counted. */
export const GST_ATTENTION_LEVELS = ['MUST_FIX', 'CHECK', 'INFO'] as const;
export type GstAttentionLevel = (typeof GST_ATTENTION_LEVELS)[number];
export const GST_ATTENTION_KEYS = [
  'TAX_CODE_MISSING', 'HSN_MISSING', 'GST_NUMBER_MISSING', 'CLAIM_NOT_DECIDED', 'BOOKS_DIFFER',
  'AMOUNTS_DIFFER', 'NOT_IN_BOOKS', 'POSSIBLE_MATCH', 'CLAIM_WITHOUT_DETAILS', 'CREDIT_NOT_ALLOWED', 'CREDIT_WAITING', 'SETUP_OLD',
] as const;
export type GstAttentionKey = (typeof GST_ATTENTION_KEYS)[number];

export interface GstAttentionItemDTO {
  id: string;
  key: GstAttentionKey;
  level: GstAttentionLevel;
  /** Null: about the setup, not about one month. */
  month: string | null;
  title: string;
  detail: string;
  /** How much GST it affects. Null when it is not about an amount. */
  taxPaise: number | null;
  /** The GST number the bill is under. Null: about the whole school. */
  registrationId: string | null;
  fix: { label: string; path: string };
}

export interface GstAttentionDTO {
  month: string | null;
  gstin: string | null;
  /** Must fix plus please check. */
  total: number;
  counts: { mustFix: number; check: number; info: number };
  /** False for someone who can't open every campus: the books are for the whole school, so they were not compared with the bills. */
  booksChecked: boolean;
  items: GstAttentionItemDTO[];
}

export interface GstMonthSummaryDTO {
  registrationId: string;
  gstin: string;
  month: string;
  sales: { withGstPaise: number; exemptPaise: number };
  gstOnSales: GstHeads & { totalPaise: number };
  credit: {
    /** Claimed and in the government file, used in this month. */
    thisMonth: GstHeads & { totalPaise: number };
    /** Left over from earlier months. */
    earlierPaise: number;
    /** Claimed, but not ready to use. */
    waitingPaise: number;
  };
  toPay: GstHeads & { totalPaise: number };
  file: GstFileDTO | null;
  attention: GstAttentionDTO['counts'];
}

export const GST_RECORD_TYPES = ['sales', 'purchases', 'hsn'] as const;
export type GstRecordType = (typeof GST_RECORD_TYPES)[number];

/** A return this record went into. Empty until that return is approved. */
export type GstRecordReturn = { type: GstReturnType; month: string; status: GstReturnStatus };

/** One line of a bill, credit note or debit note. Amounts are negative on a credit note. */
export interface GstSaleRecordDTO extends GstHeads {
  lineId: string;
  sourceType: string;
  sourceId: string;
  number: string;
  document: string;
  date: string;
  description: string;
  kind: TaxCategory;
  rateBps: number;
  hsnSac: string | null;
  taxableValuePaise: number;
  taxPaise: number;
  gstin: string | null;
  returns: GstRecordReturn[];
}

export interface GstPurchaseRecordDTO extends GstHeads {
  lineId: string;
  sourceType: string;
  sourceId: string;
  number: string;
  date: string;
  description: string;
  vendorName: string | null;
  vendorGstin: string | null;
  billNumber: string | null;
  rateBps: number;
  taxableValuePaise: number;
  taxPaise: number;
  itcStatus: GstPurchaseLineDTO['itcStatus'];
  claimPaise: number;
  givenUpPaise: number;
  decisionReason: string | null;
  /** Its entry in the books. Null while it waits for approval or for the claim decision. */
  journalId: string | null;
  /** The bill it is on in the Purchases list, and the month it shows under there. */
  billKey: string;
  billMonth: string;
  result: MatchResult;
  creditMonth: string | null;
  gstin: string | null;
  returns: GstRecordReturn[];
}

export interface GstHsnRecordDTO extends GstHeads {
  hsnSac: string | null;
  unit: string | null;
  kind: TaxCategory;
  rateBps: number;
  quantity: number;
  taxableValuePaise: number;
  taxPaise: number;
}

export interface GstRecordsDTO<T> {
  month: string;
  gstin: string;
  total: number;
  page: number;
  pageSize: number;
  /** For every record the filters found, not only this page. */
  totals: GstHeads & { taxableValuePaise: number; taxPaise: number };
  items: T[];
}
