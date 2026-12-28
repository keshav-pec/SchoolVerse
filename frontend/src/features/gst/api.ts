import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { AddGstRateDTO, GstDeterminationDTO, GstProfileDTO, GstRegistrationDTO, GstSourceKind } from '@shared';
import { api } from '@/lib/api';
import { FIN } from '../finance/api';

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

export const gstApi = {
  saveProfile: (body: Record<string, unknown>) => api.put<GstProfileDTO>('/finance/gst/profile', body),
  addNumber: (body: Record<string, unknown>) => api.post<GstRegistrationDTO>('/finance/gst/registrations', body),
  updateNumber: (id: string, body: Record<string, unknown>) => api.patch<GstRegistrationDTO>(`/finance/gst/registrations/${id}`, body),
  endNumber: (id: string, endDate: string) => api.post<GstRegistrationDTO>(`/finance/gst/registrations/${id}/end`, { endDate }),
  addRate: (taxCodeId: string, body: { rateBps: number; effectiveFrom: string; preview?: boolean }) => api.post<AddGstRateDTO>(`/finance/gst/tax-codes/${taxCodeId}/rates`, body),
  setFeeTypeCodes: (body: { feeHeadIds: string[]; taxCodeId: string }) => api.post<{ updated: number }>('/finance/fee-heads/tax-code', body),
};
