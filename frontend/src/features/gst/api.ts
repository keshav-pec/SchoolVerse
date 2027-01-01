import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  AddGstRateDTO, GstAttentionDTO, GstDeterminationDTO, GstHsnRecordDTO, GstMonthSummaryDTO, GstProfileDTO, GstPurchaseListDTO, GstPurchaseRecordDTO, GstRecordsDTO, GstRecordType, GstRegistrationDTO, GstReturnDTO, GstReturnLinesDTO, GstReturnsDTO, GstReturnType, GstSaleRecordDTO, GstSourceKind, GstUploadResultDTO, MatchAction,
} from '@shared';
import { api } from '@/lib/api';
import { FIN, qs } from '../finance/api';

/** Module 8 (GST). The keys start with 'finance', so a change made with `useFinanceMutation` refreshes the GST screens too. */

export const useGstProfile = (enabled = true) => useQuery({ queryKey: [...FIN, 'gst-profile'], queryFn: () => api.get<GstProfileDTO>('/finance/gst/profile'), enabled });

export interface GstQuestion {
  source: GstSourceKind;
  date: string;
  locationId: string;
  taxCodeId?: string | null;
  /** A purchase only: the rate on the vendor's bill. */
  rateBps?: number;
  amountPaise: number;
}
/** "What GST would this have, and why?" Saves nothing. `null` asks nothing. */
export const useGstPreview = (question: GstQuestion | null) =>
  useQuery({ queryKey: [...FIN, 'gst-preview', question], queryFn: () => api.post<GstDeterminationDTO>('/finance/gst/preview', question), enabled: question !== null, placeholderData: keepPreviousData, retry: false });

/** One GST number in one month. */
export type GstScope = { registrationId: string; month: string };

/** The month's totals are for a whole GST number, so someone who can't open all its campuses gets `GST_CAMPUS_ACCESS`. */
export const useGstSummary = (scope: GstScope) => useQuery({ queryKey: [...FIN, 'gst-summary', scope], queryFn: () => api.get<GstMonthSummaryDTO>(`/finance/gst/summary${qs({ ...scope })}`), retry: false });
/** Things to fix, worst first. Without a month: every month. */
export const useGstAttention = (scope: { registrationId: string; month?: string }) => useQuery({ queryKey: [...FIN, 'gst-attention', scope], queryFn: () => api.get<GstAttentionDTO>(`/finance/gst/attention${qs({ ...scope })}`) });
export const useGstPurchases = (scope: GstScope) => useQuery({ queryKey: [...FIN, 'gst-purchases', scope], queryFn: () => api.get<GstPurchaseListDTO>(`/finance/gst/purchases${qs({ ...scope })}`) });

type RecordOf = { sales: GstSaleRecordDTO; purchases: GstPurchaseRecordDTO; hsn: GstHsnRecordDTO };
export type GstRecordFilters = GstScope & { q?: string; kind?: string; itcStatus?: string };
export const RECORDS_PAGE_SIZE = 50;
export const useGstRecords = <T extends GstRecordType>(type: T, filters: GstRecordFilters, page: number) =>
  useQuery({ queryKey: [...FIN, 'gst-records', type, filters, page], queryFn: () => api.get<GstRecordsDTO<RecordOf[T]>>(`/finance/gst/records/${type}${qs({ ...filters, page, pageSize: RECORDS_PAGE_SIZE })}`), placeholderData: keepPreviousData });
export const recordsCsvPath = (type: GstRecordType, filters: GstRecordFilters) => `/finance/gst/records/${type}${qs({ ...filters, format: 'csv' })}`;
export const templatePath = (scope: GstScope) => `/finance/gst/2b/template${qs({ ...scope })}`;

/** Every month of a GST number, newest first. Like the totals, returns are for the whole number (`GST_CAMPUS_ACCESS`). */
export const useGstReturns = (registrationId: string) => useQuery({ queryKey: [...FIN, 'gst-returns', registrationId], queryFn: () => api.get<GstReturnsDTO>(`/finance/gst/returns${qs({ registrationId })}`), retry: false });
/** One return, with its numbers. `enabled` is false for a month that has no return. */
export const useGstReturn = (type: GstReturnType, scope: GstScope, enabled = true) =>
  useQuery({ queryKey: [...FIN, 'gst-return', type, scope], queryFn: () => api.get<GstReturnDTO>(`/finance/gst/returns/${type}${qs({ ...scope })}`), retry: false, enabled });
export type ReturnLineFilter = { part?: string; kind?: string; rateBps?: number };
export const LINES_PAGE_SIZE = 25;
export const useGstReturnLines = (type: GstReturnType, scope: GstScope, filter: ReturnLineFilter, page: number, enabled = true) =>
  useQuery({ queryKey: [...FIN, 'gst-return-lines', type, scope, filter, page], queryFn: () => api.get<GstReturnLinesDTO>(`/finance/gst/returns/${type}/lines${qs({ ...scope, ...filter, page, pageSize: LINES_PAGE_SIZE })}`), placeholderData: keepPreviousData, enabled });

export interface MatchDecision {
  action: MatchAction;
  documentId: string;
  purchase?: { sourceType: string; sourceId: string };
  reason?: string;
}

export const gstApi = {
  saveProfile: (body: Record<string, unknown>) => api.put<GstProfileDTO>('/finance/gst/profile', body),
  addNumber: (body: Record<string, unknown>) => api.post<GstRegistrationDTO>('/finance/gst/registrations', body),
  updateNumber: (id: string, body: Record<string, unknown>) => api.patch<GstRegistrationDTO>(`/finance/gst/registrations/${id}`, body),
  endNumber: (id: string, endDate: string) => api.post<GstRegistrationDTO>(`/finance/gst/registrations/${id}/end`, { endDate }),
  addRate: (taxCodeId: string, body: { rateBps: number; effectiveFrom: string; preview?: boolean }) => api.post<AddGstRateDTO>(`/finance/gst/tax-codes/${taxCodeId}/rates`, body),
  setFeeTypeCodes: (body: { feeHeadIds: string[]; taxCodeId: string }) => api.post<{ updated: number }>('/finance/fee-heads/tax-code', body),
  uploadFile: (scope: GstScope, file: File, replace: boolean) => {
    const form = new FormData();
    form.append('month', scope.month);
    form.append('registrationId', scope.registrationId);
    if (replace) form.append('replace', 'true');
    form.append('file', file);
    return api.post<GstUploadResultDTO>('/finance/gst/2b/import', form);
  },
  decideMatch: (body: MatchDecision) => api.post<{ matchId: string; movedToCostPaise: number }>('/finance/gst/matches', body),
  undoMatch: (matchId: string) => api.delete<{ matchId: string }>(`/finance/gst/matches/${matchId}`),
  prepareReturn: (body: GstScope & { type: GstReturnType; reason?: string }) => api.post<GstReturnDTO>('/finance/gst/returns/prepare', body),
  setDueDate: (body: GstScope & { type: GstReturnType; dueDate: string | null; reason: string }) => api.put<GstReturnDTO>('/finance/gst/returns/due-date', body),
  approveReturn: (id: string, fingerprint: string) => api.post<GstReturnDTO>(`/finance/gst/returns/${id}/approve`, { fingerprint }),
  recordFiling: (id: string, file: File, fields: Record<string, string>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', file);
    return api.post<GstReturnDTO>(`/finance/gst/returns/${id}/filing`, form);
  },
  confirmFiling: (id: string, arn: string) => api.post<GstReturnDTO>(`/finance/gst/returns/${id}/filing/confirm`, { arn }),
  sendBackFiling: (id: string, reason: string) => api.post<GstReturnDTO>(`/finance/gst/returns/${id}/filing/send-back`, { reason }),
  payReturn: (id: string, body: Record<string, unknown>) => api.post<GstReturnDTO>(`/finance/gst/returns/${id}/payment`, body),
  giveUp: (body: { lineIds: string[]; reason: string }) => api.post<{ lines: number; taxPaise: number }>('/finance/gst/purchases/give-up', body),
};
