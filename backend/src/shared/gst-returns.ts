import type { TaxCategory } from './finance';
import type { GstHead } from './finance-ops';
import type { GstAttentionItemDTO, GstHeads, GstHsnRecordDTO } from './gst';

/**
 * Module 8, Part 5: the two monthly GST returns. One return is one GST number, one month and one type. Its numbers are worked out from the
 * bills and purchases until a second person approves them; then they are frozen as a version. "Filed" is only ever said with an
 * acknowledgement number and its file, checked by a second person.
 */

export const GST_RETURN_TYPES = ['GSTR1', 'GSTR3B'] as const;
export type GstReturnType = (typeof GST_RETURN_TYPES)[number];
export const GST_RETURN_TYPE_LABELS: Record<GstReturnType, string> = { GSTR1: 'GSTR-1', GSTR3B: 'GSTR-3B' };

export const GST_RETURN_STATUSES = ['NOT_STARTED', 'DRAFT', 'APPROVED', 'DOWNLOADED', 'PROOF_CHECK', 'FILED'] as const;
export type GstReturnStatus = (typeof GST_RETURN_STATUSES)[number];
export const GST_RETURN_STATUS_LABELS: Record<GstReturnStatus, string> = {
  NOT_STARTED: 'Not Started', DRAFT: 'Draft', APPROVED: 'Approved', DOWNLOADED: 'File Downloaded', PROOF_CHECK: 'Waiting for Proof Check', FILED: 'Filed',
};
/** The government has it, so its numbers can't move any more. A later change goes into the next return. */
export const isReported = (status: GstReturnStatus) => status === 'PROOF_CHECK' || status === 'FILED';
/** There is an approved version. */
export const isApproved = (status: GstReturnStatus) => status === 'APPROVED' || status === 'DOWNLOADED' || isReported(status);

/** The day of the next month each return is due, newest rule first. A change by the government is a new line here; one month's extension is Change Due Date. */
export const GST_DUE_DAYS: { fromMonth: string; days: Record<GstReturnType, number> }[] = [{ fromMonth: '2017-07', days: { GSTR1: 11, GSTR3B: 20 } }];
/** "Due soon" starts this many days before the due date. */
export const GST_DUE_SOON_DAYS = 5;

/** DUE_SOON and LATE are worked out from today. DONE: it is filed, or waits only for the proof check. */
export type GstReturnTiming = 'NOT_DUE' | 'DUE_SOON' | 'LATE' | 'DONE';

export interface GstTotals extends GstHeads {
  taxableValuePaise: number;
  taxPaise: number;
}

/** GSTR-1: the month's sales. Credit notes are taken off. */
export interface Gstr1Figures {
  /** Sales with GST, one row per rate. */
  byRate: (GstTotals & { rateBps: number })[];
  taxable: GstTotals;
  exemptPaise: number;
  nilRatedPaise: number;
  outOfScopePaise: number;
  hsn: GstHsnRecordDTO[];
  /** Bill, credit note and debit note numbers used in the month. */
  documents: { document: string; from: string; to: string; count: number }[];
  /** The part that belongs to a month that was already filed. */
  earlier: { count: number; valuePaise: number; taxPaise: number };
}

/** Which credit paid which tax: IGST credit first, and CGST credit never pays SGST. */
export interface GstCreditUse {
  credit: GstHead;
  tax: GstHead;
  paise: number;
}

/** GSTR-3B: the month's summary and what is left to pay. */
export interface Gstr3bFigures {
  sales: { taxable: GstTotals; exemptPaise: number; nilRatedPaise: number; outOfScopePaise: number };
  /** Zero or less: credit notes of earlier months that were more than the bills. */
  salesBroughtForward: GstHeads;
  /** GST owed on sales. */
  owed: GstHeads;
  credit: { broughtForward: GstHeads; fresh: GstHeads; takenBack: GstHeads; toUse: GstHeads };
  used: GstCreditUse[];
  /** Claims taken back that were more than the credit there is, so they are paid in money. */
  takenBackOwed: GstHeads;
  toPay: GstHeads & { totalPaise: number };
  carriedForward: { credit: GstHeads; sales: GstHeads };
  earlier: { count: number; valuePaise: number; taxPaise: number };
}

export const GST_RETURN_PARTS = ['SALE', 'CREDIT', 'TAKEN_BACK'] as const;
export type GstReturnPart = (typeof GST_RETURN_PARTS)[number];

/** One record behind a number of the return. */
export interface GstReturnLineDTO extends GstTotals {
  recordKey: string;
  part: GstReturnPart;
  /** To open the bill or purchase. */
  sourceType: string;
  sourceId: string;
  document: string;
  number: string;
  date: string;
  description: string;
  kind: TaxCategory;
  rateBps: number;
  hsnSac: string | null;
  /** "From an earlier month": its own month was already filed. */
  earlier: boolean;
}

export interface GstReturnLinesDTO {
  type: GstReturnType;
  month: string;
  /** The approved version the lines are from. Null: worked out now. */
  versionNo: number | null;
  total: number;
  page: number;
  pageSize: number;
  totals: GstTotals;
  items: GstReturnLineDTO[];
}

/** What is different between the approved version and the records now. */
export interface GstReturnChangeDTO {
  /** "1 record was added after approval. GST on sales went down by ₹50." */
  message: string;
  valueChangePaise: number;
  taxChangePaise: number;
  total: number;
  /** At most 50 of them. */
  items: { change: 'ADDED' | 'REMOVED' | 'CHANGED'; part: GstReturnPart; document: string; number: string; date: string; description: string; valueChangePaise: number; taxChangePaise: number }[];
}

/** Bills = books = return. */
export interface GstAgreementDTO {
  side: 'SALES' | 'CREDIT';
  /** GST on the month's own bills, or claimed on the month's own purchases. */
  billsPaise: number;
  /** The same in the GST accounts. Both are for the whole school. */
  booksPaise: number;
  returnPaise: number;
  /** In this return, from an earlier month. */
  earlierPaise: number;
  agrees: boolean;
}

export interface GstReturnPaymentDTO {
  paidOn: string;
  /** Paid from the bank for GST. Zero when credit covered it all. */
  cashPaise: number;
  creditUsedPaise: number;
  interestPaise: number;
  lateFeePaise: number;
  challanNumber: string | null;
  bankAccountId: string | null;
  journalId: string;
  recordedByName: string | null;
}

export interface GstReturnDTO {
  /** Null until it is prepared for the first time. */
  returnId: string | null;
  registrationId: string;
  gstin: string;
  type: GstReturnType;
  month: string;
  status: GstReturnStatus;
  dueDate: string;
  /** Set when the government gave more time for this month. */
  dueDateReason: string | null;
  timing: GstReturnTiming;
  /** Nothing was sold (and, for GSTR-3B, no credit): a nil return is still filed. */
  nil: boolean;
  /** One plain sentence: what the return is waiting for. */
  message: string;
  /** The one with the numbers of `type`. */
  gstr1: Gstr1Figures | null;
  gstr3b: Gstr3bFigures | null;
  recordCount: number;
  /** Names these exact numbers. Approving sends it back, so nobody approves numbers they didn't see. */
  fingerprint: string;
  /** The approved version the numbers are from. Null: worked out now. */
  versionNo: number | null;
  prepared: { byName: string | null; at: string; /** False when the numbers changed since: prepare it again. */ current: boolean } | null;
  approved: { byName: string | null; at: string } | null;
  /** Only on an approved return that is not filed yet. */
  changed: GstReturnChangeDTO | null;
  /** Why it can't be approved yet, apart from the problems: an earlier return is not filed. */
  waitsFor: string | null;
  /** MUST_FIX stops the approval. CHECK is accepted with a reason when the return is prepared. */
  problems: GstAttentionItemDTO[];
  accepted: { title: string; reason: string }[];
  agreement: GstAgreementDTO[];
  filing: {
    arn: string;
    filedOn: string;
    proofName: string;
    recordedByName: string | null;
    recordedAt: string;
    confirmedByName: string | null;
    confirmedAt: string | null;
    /** The numbers on the portal, when they were not ours. Ours stay as approved. */
    portal: (GstHeads & { totalPaise: number; differencePaise: number; reason: string }) | null;
    /** Why the checker sent the proof back. */
    sentBackReason: string | null;
  } | null;
  /** GSTR-3B only. */
  payment: GstReturnPaymentDTO | null;
  /** GSTR-3B only: the tax is paid, or there is nothing to pay. False until it is approved. */
  paid: boolean;
  /** What the person who asks may do as the second person. The one who prepared a return, or recorded its filing, may not. */
  you: { mayApprove: boolean; mayCheckProof: boolean };
}

export interface GstReturnBriefDTO {
  returnId: string | null;
  status: GstReturnStatus;
  dueDate: string;
  timing: GstReturnTiming;
  arn: string | null;
  versionNo: number | null;
  approvedByName: string | null;
  confirmedByName: string | null;
}

export interface GstReturnMonthDTO {
  month: string;
  gstr1: GstReturnBriefDTO;
  gstr3b: GstReturnBriefDTO;
  /** Null until GSTR-3B is approved. */
  toPayPaise: number | null;
  /** Paid, or nothing to pay. */
  paid: boolean;
  /** Both returns filed, the tax paid, and the books agree with the bills. */
  done: boolean;
}

export interface GstReturnsDTO {
  registrationId: string;
  gstin: string;
  /** The first month whose returns are made here. Earlier ones were filed without SchoolVerse. */
  firstMonth: string;
  /** Said plainly when this number has no returns here (it files quarterly). */
  note: string | null;
  months: GstReturnMonthDTO[];
}
