import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SchoolDTO } from '@shared';
import { api } from '@/lib/api';
import { schoolKeys } from '../school-profile/api';

/** Remembers the wizard step on the server so a refresh or re-login resumes there. Best effort. */
export function useSaveSetupProgress() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ schoolId, step }: { schoolId: string; step: number }) => api.patch<SchoolDTO>(`/schools/${schoolId}/setup`, { currentStep: step }),
    onSuccess: (school) => qc.setQueryData(schoolKeys.current, school),
  });
}

export function useCompleteSetup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ schoolId, primaryLocationId }: { schoolId: string; primaryLocationId?: string }) =>
      api.post<SchoolDTO>(`/schools/${schoolId}/setup/complete`, primaryLocationId ? { primaryLocationId } : {}),
    onSuccess: (school) => {
      qc.setQueryData(schoolKeys.current, school);
      void qc.invalidateQueries({ queryKey: ['locations'] });
      void qc.invalidateQueries({ queryKey: ['location'] });
      void qc.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}
