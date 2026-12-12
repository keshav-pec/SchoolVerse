import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  AddNoSchoolDaysResultDTO,
  AttendancePolicyDTO,
  AttendanceReadinessDTO,
  AttendanceRulesDTO,
  AttendanceTodayDTO,
  NoSchoolDayDTO,
  RegisterDTO,
  RegisterMarkDTO,
  SubmitResultDTO,
  TodayItemDTO,
} from '@shared';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';

/** Every attendance query key starts with 'attendance', so one invalidation refreshes the whole feature. */
export const AT = ['attendance'] as const;

function qs(params: Record<string, string | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const text = q.toString();
  return text ? `?${text}` : '';
}

// ───────────────────────────────────────────────────────────── reads

export const useAttendanceRules = (locationId: string | undefined, academicSessionId: string | undefined) =>
  useQuery({
    queryKey: [...AT, 'rules', locationId, academicSessionId],
    queryFn: () => api.get<AttendanceRulesDTO>(`/attendance/policies${qs({ locationId, academicSessionId })}`),
    enabled: !!locationId && !!academicSessionId,
  });

export const useAttendanceReadiness = (locationId: string | undefined, academicSessionId: string | undefined) =>
  useQuery({
    queryKey: [...AT, 'readiness', locationId, academicSessionId],
    queryFn: () => api.get<AttendanceReadinessDTO>(`/attendance/readiness${qs({ locationId, academicSessionId })}`),
    enabled: !!locationId && !!academicSessionId,
  });

export const useNoSchoolDays = (locationId: string | undefined, academicSessionId: string | undefined) =>
  useQuery({
    queryKey: [...AT, 'no-school-days', locationId, academicSessionId],
    queryFn: () => api.get<NoSchoolDayDTO[]>(`/attendance/no-school-days${qs({ locationId, academicSessionId })}`),
    enabled: !!locationId && !!academicSessionId,
  });

/** A teacher's classes for a day (today when no date). */
export const useMyToday = (enabled = true) =>
  useQuery({ queryKey: [...AT, 'today'], queryFn: () => api.get<AttendanceTodayDTO>('/attendance/me/today'), enabled, refetchInterval: 60_000 });

export const useRegister = (registerId: string | undefined) =>
  useQuery({ queryKey: [...AT, 'register', registerId], queryFn: () => api.get<RegisterDTO>(`/attendance/registers/${registerId}`), enabled: !!registerId, refetchOnWindowFocus: false });

// ───────────────────────────────────────────────────────────── writes

export interface ResolveTarget {
  kind: TodayItemDTO['kind'];
  date: string;
  sectionOfferingId?: string | null;
  timetableEntryId?: string | null;
}

/** Finds or makes the one register for a class and day. */
export const resolveRegister = (t: ResolveTarget) =>
  api.post<RegisterDTO>('/attendance/registers/resolve', {
    kind: t.kind,
    date: t.date,
    ...(t.sectionOfferingId ? { sectionOfferingId: t.sectionOfferingId } : {}),
    ...(t.timetableEntryId ? { timetableEntryId: t.timetableEntryId } : {}),
  });

export const saveRegisterDraft = (registerId: string, expectedRevision: number, exceptions: RegisterMarkDTO[]) =>
  api.put<RegisterDTO>(`/attendance/registers/${registerId}/draft`, { expectedRevision, exceptions });

/** `key` is the Idempotency-Key: the same one on a retry, so a submit that already worked is never made twice. */
export const submitRegister = (registerId: string, body: { expectedRevision: number; rosterHash: string; marks: RegisterMarkDTO[]; reason?: string }, key: string) =>
  api.post<SubmitResultDTO>(`/attendance/registers/${registerId}/submit`, body, { 'Idempotency-Key': key });

export const saveRulesDraft = (body: object) => api.put<AttendancePolicyDTO>('/attendance/policies/draft', body);
export const publishRules = (policyId: string, body: { effectiveFrom: string; revision: number }) => api.post<AttendancePolicyDTO>(`/attendance/policies/${policyId}/publish`, body);
export const addNoSchoolDays = (body: { locationId: string; academicSessionId: string; from: string; to?: string; name: string }) => api.post<AddNoSchoolDaysResultDTO>('/attendance/no-school-days', body);
export const removeNoSchoolDay = (id: string) => api.delete<void>(`/attendance/no-school-days/${id}`);

/** Runs a change, then refreshes the attendance screens. Errors show as a toast with the server's plain words unless `quiet`. */
export function useAttendanceMutation<V, R>(fn: (vars: V) => Promise<R>, options: { success?: string | ((result: R) => string); quiet?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: AT });
      const message = typeof options.success === 'function' ? options.success(result) : options.success;
      if (message) toast.success(message);
    },
    onError: (error) => {
      if (!options.quiet) toast.error(messageFor(error));
    },
  });
}

// ───────────────────────────────────────────────────────────── small helpers

/** Today's date on this device (YYYY-MM-DD). */
export const todayIso = () => new Date().toLocaleDateString('en-CA');

/** "09:34" from an ISO time, in the device's time zone. */
export const clockTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');

/** "8-A · Maths · Period 2" */
export function classLine(item: { classLabel: string; subjectName: string | null; periodName: string | null; kind: string }) {
  return [item.classLabel, item.kind === 'DAILY' ? 'Roll call' : item.subjectName, item.periodName].filter(Boolean).join(' · ');
}

/** A new Idempotency-Key. */
export const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
