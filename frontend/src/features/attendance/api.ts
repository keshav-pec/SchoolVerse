import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  AddNoSchoolDaysResultDTO,
  AttendanceAttentionDTO,
  AttendanceBulkResultDTO,
  AttendancePolicyDTO,
  AttendanceReason,
  AttendanceReportDTO,
  AttendanceReportType,
  AttendanceStatus,
  CorrectionDTO,
  CorrectionState,
  DelegationDTO,
  DisputeDTO,
  ExpectedRegistersDTO,
  LeaveDaysDTO,
  LeavePart,
  LeaveRequestDTO,
  LeaveRequestState,
  NotHeldDTO,
  ParentAttendanceSummaryDTO,
  RegisterTargetDTO,
  StudentAttendanceSummaryDTO,
  StudentTimelineDTO,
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

// ═════════════════════════════════════════════════════════════ Part 4: operations, corrections, leave, parents, reports

/** Campus + session + day, the scope every office screen uses. */
export interface OfficeScope {
  locationId: string | undefined;
  academicSessionId: string | undefined;
  date?: string;
}
const scoped = (s: OfficeScope) => !!s.locationId && !!s.academicSessionId;

export const useAttention = (s: OfficeScope) =>
  useQuery({ queryKey: [...AT, 'attention', s], queryFn: () => api.get<AttendanceAttentionDTO>(`/attendance/operations/attention${qs({ ...s })}`), enabled: scoped(s), refetchInterval: 120_000 });

export const useExpected = (s: OfficeScope, enabled = true) =>
  useQuery({ queryKey: [...AT, 'expected', s], queryFn: () => api.get<ExpectedRegistersDTO>(`/attendance/registers/expected${qs({ ...s })}`), enabled: enabled && scoped(s) });

export const useCorrection = (id: string | null | undefined) =>
  useQuery({ queryKey: [...AT, 'correction', id], queryFn: () => api.get<CorrectionDTO>(`/attendance/corrections/${id}`), enabled: !!id });

export const useCorrections = (params: { registerId?: string; studentId?: string; status?: CorrectionState; mine?: boolean; locationId?: string }, enabled = true) =>
  useQuery({
    queryKey: [...AT, 'corrections', params],
    queryFn: () => api.get<CorrectionDTO[]>(`/attendance/corrections${qs({ ...params, mine: params.mine ? 'true' : undefined })}`),
    enabled,
  });

export const useDisputes = (locationId: string | undefined, enabled = true) =>
  useQuery({ queryKey: [...AT, 'disputes', locationId], queryFn: () => api.get<DisputeDTO[]>(`/attendance/disputes${qs({ locationId, status: 'OPEN' })}`), enabled: enabled && !!locationId });

export const useLeaveList = (params: { locationId?: string; status?: LeaveRequestState }, enabled = true) =>
  useQuery({ queryKey: [...AT, 'leave', params], queryFn: () => api.get<LeaveRequestDTO[]>(`/attendance/leave${qs({ ...params })}`), enabled: enabled && !!params.locationId });

export const useStudentAttendance = (studentId: string | undefined, enabled = true) =>
  useQuery({ queryKey: [...AT, 'student', studentId], queryFn: () => api.get<StudentAttendanceSummaryDTO>(`/attendance/students/${studentId}/summary`), enabled: enabled && !!studentId, retry: false });

export const useStudentTimeline = (studentId: string | undefined, enabled = true) =>
  useQuery({ queryKey: [...AT, 'timeline', studentId], queryFn: () => api.get<StudentTimelineDTO>(`/attendance/students/${studentId}/timeline`), enabled: enabled && !!studentId, retry: false });

export interface ReportFilters {
  locationId?: string;
  academicSessionId?: string;
  from?: string;
  to?: string;
  classOfferingId?: string;
  sectionOfferingId?: string;
  employeeId?: string;
  studentId?: string;
}
export const reportPath = (type: AttendanceReportType, f: ReportFilters, format?: 'csv') => `/attendance/reports/${type}${qs({ ...f, format })}`;
export const useAttendanceReport = (type: AttendanceReportType, f: ReportFilters, enabled = true) =>
  useQuery({ queryKey: [...AT, 'report', type, f], queryFn: () => api.get<AttendanceReportDTO>(reportPath(type, f)), enabled: enabled && !!f.locationId && !!f.academicSessionId, retry: false });

export const sendReminders = (items: RegisterTargetDTO[]) => api.post<AttendanceBulkResultDTO>('/attendance/operations/reminders', { items: items.map(cleanTarget) });
export const markNotHeld = (target: RegisterTargetDTO, reason: string) => api.post<NotHeldDTO>('/attendance/operations/not-held', { target: cleanTarget(target), reason });
export const createDelegation = (target: RegisterTargetDTO, toEmployeeId: string, reason: string) => api.post<DelegationDTO>('/attendance/delegations', { ...cleanTarget(target), toEmployeeId, reason });

export const requestCorrection = (body: { registerId: string; studentId: string; toStatus: AttendanceStatus; toReason?: AttendanceReason | null; note: string }) => api.post<CorrectionDTO>('/attendance/corrections', body);
export const approveCorrection = (id: string, message?: string) => api.post<CorrectionDTO>(`/attendance/corrections/${id}/approve`, message ? { message } : {});
export const rejectCorrection = (id: string, message: string) => api.post<CorrectionDTO>(`/attendance/corrections/${id}/reject`, { message });
export const withdrawCorrection = (id: string) => api.post<CorrectionDTO>(`/attendance/corrections/${id}/withdraw`, {});

export const acceptDispute = (id: string, body: { toStatus: AttendanceStatus; note?: string }) => api.post<{ dispute: DisputeDTO; correction: CorrectionDTO }>(`/attendance/disputes/${id}/accept`, body);
export const declineDispute = (id: string, message: string) => api.post<DisputeDTO>(`/attendance/disputes/${id}/decline`, { message });

export const approveLeave = (id: string, body: { dates?: string[]; message?: string }) => api.post<LeaveRequestDTO>(`/attendance/leave/${id}/approve`, body);
export const rejectLeave = (id: string, message: string) => api.post<LeaveRequestDTO>(`/attendance/leave/${id}/reject`, { message });
export const applyLeaveSuggestion = (id: string, date: string) => api.post<LeaveRequestDTO>(`/attendance/leave/${id}/apply`, { date });
export const keepLeaveMark = (id: string, date: string) => api.post<LeaveRequestDTO>(`/attendance/leave/${id}/keep-mark`, { date });

/** The server's target schema is strict: send only the id that belongs to the kind. */
function cleanTarget(t: RegisterTargetDTO) {
  return { kind: t.kind, date: t.date, ...(t.kind === 'DAILY' ? { sectionOfferingId: t.sectionOfferingId } : { timetableEntryId: t.timetableEntryId }) };
}

// ───────────────────────────────────────────────────────────── parents (their own children only)

const PARENT = (studentId: string) => `/attendance/parents/me/children/${studentId}`;

export const useParentAttendance = (studentId: string | undefined, month: string | undefined) =>
  useQuery({ queryKey: [...AT, 'parent', studentId, month], queryFn: () => api.get<ParentAttendanceSummaryDTO>(`${PARENT(studentId!)}/summary${qs({ month })}`), enabled: !!studentId, retry: false, staleTime: 0 });

export const useParentLeave = (studentId: string | undefined) =>
  useQuery({ queryKey: [...AT, 'parent-leave', studentId], queryFn: () => api.get<LeaveRequestDTO[]>(`${PARENT(studentId!)}/leave`), enabled: !!studentId, retry: false });

export const useParentDisputes = (studentId: string | undefined) =>
  useQuery({ queryKey: [...AT, 'parent-disputes', studentId], queryFn: () => api.get<DisputeDTO[]>(`${PARENT(studentId!)}/disputes`), enabled: !!studentId, retry: false });

/** The school days a leave request would cover (No-School Days and closed weekdays left out). */
export const useLeaveDays = (studentId: string | undefined, fromDate: string, toDate: string) =>
  useQuery({
    queryKey: [...AT, 'leave-days', studentId, fromDate, toDate],
    queryFn: () => api.get<LeaveDaysDTO>(`${PARENT(studentId!)}/leave-days${qs({ fromDate, toDate })}`),
    enabled: !!studentId && !!fromDate && !!toDate && toDate >= fromDate,
    retry: false,
  });

export const createLeave = (studentId: string, body: { fromDate: string; toDate: string; dayPart: LeavePart; category: AttendanceReason; note?: string }) => api.post<LeaveRequestDTO>(`${PARENT(studentId)}/leave`, body);
export const withdrawLeave = (studentId: string, id: string) => api.post<LeaveRequestDTO>(`${PARENT(studentId)}/leave/${id}/withdraw`, {});
export const createDispute = (studentId: string, body: { date: string; message: string }) => api.post<DisputeDTO>(`${PARENT(studentId)}/disputes`, body);

// ───────────────────────────────────────────────────────────── small helpers

/** Today's date on this device (YYYY-MM-DD). */
export const todayIso = () => new Date().toLocaleDateString('en-CA');

/** "09:34" from an ISO time, in the device's time zone. */
export const clockTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');

/** "8-A · Maths · Period 2" */
export function classLine(item: { classLabel: string; subjectName: string | null; periodName: string | null; kind: string }) {
  return [item.classLabel, item.kind === 'DAILY' ? 'Roll call' : item.subjectName, item.periodName].filter(Boolean).join(' · ');
}

/** YYYY-MM-DD plus n days. */
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** "Mon" for a date. */
export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });

/** Every date from `from` to `to`, both included. */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** A new Idempotency-Key. */
export const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
