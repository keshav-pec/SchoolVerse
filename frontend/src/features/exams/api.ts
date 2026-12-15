import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  ExamAccessGrantDTO,
  ExamApproveSelectedDTO,
  ExamBundle,
  ExamCellHistoryDTO,
  ExamCellSaveResultDTO,
  ExamCorrectionDTO,
  ExamCorrectionImpactDTO,
  ExamDTO,
  ExamDateSheetDTO,
  ExamDateSheetVersionDTO,
  ExamFillResultDTO,
  ExamGraceDTO,
  ExamHallTicketsDTO,
  ExamHoldDTO,
  ExamImportResultDTO,
  ExamInboxDTO,
  ExamIncidentKind,
  ExamLayoutContent,
  ExamLayoutDTO,
  ExamLayoutPreviewDTO,
  ExamLayoutStarter,
  ExamMarkSheetDTO,
  ExamPastePreviewDTO,
  ExamPlanningOptionsDTO,
  ExamPresenceStatus,
  ExamQueryCategory,
  ExamQueryDTO,
  ExamReadinessDTO,
  ExamReleaseDTO,
  ExamReleasePreviewDTO,
  ExamReportCardBuildDTO,
  ExamReportCardDTO,
  ExamReportDTO,
  ExamReportType,
  ExamResultExplainDTO,
  ExamResultRunDTO,
  ExamResultsReadinessDTO,
  ExamReviewItemDTO,
  ExamRulesContent,
  ExamRulesDTO,
  ExamRulesOverviewDTO,
  ExamSheetSummaryDTO,
  ExamSittingRegistersDTO,
  ExamSlotDTO,
  ExamStarter,
  ExamStudentListDTO,
  ExamStudentRowDTO,
  ExamSubmitReceiptDTO,
  ExamType,
  ParentExamsDTO,
  ParentReportCardDTO,
} from '@shared';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';

/** Every exam query key starts with 'exams', so one invalidation refreshes the whole feature. */
export const EX = ['exams'] as const;

function qs(params: Record<string, string | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const text = q.toString();
  return text ? `?${text}` : '';
}

// ───────────────────────────────────────────────────────────── reads

type Id = string | undefined;
const scoped = (l: Id, s: Id) => !!l && !!s;

export const useExamRules = (locationId: Id, academicSessionId: Id) =>
  useQuery({ queryKey: [...EX, 'rules', locationId, academicSessionId], queryFn: () => api.get<ExamRulesOverviewDTO>(`/exams/rules${qs({ locationId, academicSessionId })}`), enabled: scoped(locationId, academicSessionId) });

export const useCampusReadiness = (locationId: Id, academicSessionId: Id) =>
  useQuery({ queryKey: [...EX, 'readiness', locationId, academicSessionId], queryFn: () => api.get<ExamReadinessDTO>(`/exams/readiness${qs({ locationId, academicSessionId })}`), enabled: scoped(locationId, academicSessionId) });

/** Every exam of the campus and year, cancelled ones included (screens leave them out where they do not belong). */
export const useExams = (locationId: Id, academicSessionId: Id, enabled = true) =>
  useQuery({ queryKey: [...EX, 'list', locationId, academicSessionId], queryFn: () => api.get<ExamDTO[]>(`/exams${qs({ locationId, academicSessionId, includeCancelled: 'true' })}`), enabled: enabled && scoped(locationId, academicSessionId) });

export const useExam = (examId: Id) => useQuery({ queryKey: [...EX, 'exam', examId], queryFn: () => api.get<ExamDTO>(`/exams/${examId}`), enabled: !!examId });

export const useExamReadiness = (examId: Id) => useQuery({ queryKey: [...EX, 'exam-readiness', examId], queryFn: () => api.get<ExamReadinessDTO>(`/exams/${examId}/readiness`), enabled: !!examId });

export const useLayouts = (locationId: Id, academicSessionId: Id) =>
  useQuery({ queryKey: [...EX, 'layouts', locationId, academicSessionId], queryFn: () => api.get<ExamLayoutDTO[]>(`/exams/layouts${qs({ locationId, academicSessionId })}`), enabled: scoped(locationId, academicSessionId) });

export const useLayoutPreview = (layoutId: Id) => useQuery({ queryKey: [...EX, 'layout-preview', layoutId], queryFn: () => api.get<ExamLayoutPreviewDTO>(`/exams/layouts/${layoutId}/preview`), enabled: !!layoutId });

export const useStudentList = (examId: Id, sectionId: Id) =>
  useQuery({ queryKey: [...EX, 'students', examId, sectionId], queryFn: () => api.get<ExamStudentListDTO>(`/exams/${examId}/students${qs({ sectionId })}`), enabled: !!examId && !!sectionId });

export const useDateSheet = (examId: Id) => useQuery({ queryKey: [...EX, 'date-sheet', examId], queryFn: () => api.get<ExamDateSheetDTO>(`/exams/${examId}/date-sheet`), enabled: !!examId });

export const useDateSheetVersions = (examId: Id, enabled: boolean) =>
  useQuery({ queryKey: [...EX, 'date-sheet-versions', examId], queryFn: () => api.get<ExamDateSheetVersionDTO[]>(`/exams/${examId}/date-sheet/versions`), enabled: enabled && !!examId });

export const usePlanningOptions = (examId: Id) => useQuery({ queryKey: [...EX, 'options', examId], queryFn: () => api.get<ExamPlanningOptionsDTO>(`/exams/${examId}/options`), enabled: !!examId, staleTime: 60_000 });

export const useSlot = (examId: Id, date: Id, startTime: Id) =>
  useQuery({ queryKey: [...EX, 'slot', examId, date, startTime], queryFn: () => api.get<ExamSlotDTO>(`/exams/${examId}/slots${qs({ date, startTime })}`), enabled: !!examId && !!date && !!startTime });

export const useHallTickets = (examId: Id, sectionId: Id, enabled = true) =>
  useQuery({ queryKey: [...EX, 'hall-tickets', examId, sectionId], queryFn: () => api.get<ExamHallTicketsDTO>(`/exams/${examId}/hall-tickets${qs({ sectionId })}`), enabled: enabled && !!examId && !!sectionId, retry: false });

export const useExamAccess = (enabled = true) => useQuery({ queryKey: [...EX, 'access'], queryFn: () => api.get<ExamAccessGrantDTO[]>('/exams/access'), enabled });

// Part 4: marks entry, exam-day registers and review.

/** The signed-in teacher's marks sheets and exam duties. */
export const useMarksInbox = (enabled = true) => useQuery({ queryKey: [...EX, 'inbox'], queryFn: () => api.get<ExamInboxDTO>('/exams/me/inbox'), enabled });

export const useMarkSheet = (sheetId: Id) => useQuery({ queryKey: [...EX, 'sheet', sheetId], queryFn: () => api.get<ExamMarkSheetDTO>(`/exams/mark-sheets/${sheetId}`), enabled: !!sheetId });

export const useCellHistory = (sheetId: Id, studentId: Id) =>
  useQuery({ queryKey: [...EX, 'cell-history', sheetId, studentId], queryFn: () => api.get<ExamCellHistoryDTO[]>(`/exams/mark-sheets/${sheetId}/history${qs({ studentId })}`), enabled: !!sheetId && !!studentId });

export type ReviewStatus = 'SUBMITTED' | 'RETURNED' | 'APPROVED' | 'ALL';
export const useReviewList = (locationId: Id, academicSessionId: Id, status: ReviewStatus, examId?: string) =>
  useQuery({ queryKey: [...EX, 'review', locationId, academicSessionId, status, examId], queryFn: () => api.get<{ items: ExamReviewItemDTO[] }>(`/exams/review${qs({ locationId, academicSessionId, status, examId })}`), enabled: scoped(locationId, academicSessionId) });

export const useExamSheets = (examId: Id, enabled = true) => useQuery({ queryKey: [...EX, 'exam-sheets', examId], queryFn: () => api.get<ExamSheetSummaryDTO[]>(`/exams/${examId}/mark-sheets`), enabled: enabled && !!examId });

export const useExamRegisters = (sittingId: Id) => useQuery({ queryKey: [...EX, 'registers', sittingId], queryFn: () => api.get<ExamSittingRegistersDTO>(`/exams/sittings/${sittingId}/register`), enabled: !!sittingId });

// Part 6: results, report cards, release, corrections, questions and reports.

/** The Exam Rules an exam started with (its grace rule, for one), even after newer rules are in use. */
export const useRulesVersion = (rulesId: Id, enabled = true) => useQuery({ queryKey: [...EX, 'rules-version', rulesId], queryFn: () => api.get<ExamRulesDTO>(`/exams/rules/${rulesId}`), enabled: enabled && !!rulesId });

export const useResultsReadiness = (examId: Id, enabled = true) =>
  useQuery({ queryKey: [...EX, 'results-readiness', examId], queryFn: () => api.get<ExamResultsReadinessDTO>(`/exams/${examId}/results/readiness`), enabled: enabled && !!examId, retry: false });

/** The section's latest calculation, or null when there is none yet. */
export const sectionResultsQuery = (examId: Id, sectionId: Id, enabled = true) => ({
  queryKey: [...EX, 'results', examId, sectionId],
  queryFn: () => api.get<ExamResultRunDTO | null>(`/exams/${examId}/results${qs({ sectionId })}`),
  enabled: enabled && !!examId && !!sectionId,
});
export const useSectionResults = (examId: Id, sectionId: Id, enabled = true) => useQuery(sectionResultsQuery(examId, sectionId, enabled));

export const useExplainResult = (resultId: Id, subjectId: Id) =>
  useQuery({ queryKey: [...EX, 'explain', resultId, subjectId], queryFn: () => api.get<ExamResultExplainDTO>(`/exams/student-results/${resultId}/explain${qs({ subjectId })}`), enabled: !!resultId && !!subjectId });

export const useGrace = (examId: Id, enabled = true) => useQuery({ queryKey: [...EX, 'grace', examId], queryFn: () => api.get<ExamGraceDTO[]>(`/exams/${examId}/grace`), enabled: enabled && !!examId });

export const useReportCards = (examId: Id, sectionId: Id, enabled = true) =>
  useQuery({ queryKey: [...EX, 'report-cards', examId, sectionId], queryFn: () => api.get<ExamReportCardDTO[]>(`/exams/${examId}/report-cards${qs({ sectionId })}`), enabled: enabled && !!examId && !!sectionId });

export const useReportCard = (reportCardId: Id) => useQuery({ queryKey: [...EX, 'report-card', reportCardId], queryFn: () => api.get<ExamReportCardDTO>(`/exams/report-cards/${reportCardId}`), enabled: !!reportCardId });

export const useHolds = (examId: Id, enabled = true) => useQuery({ queryKey: [...EX, 'holds', examId], queryFn: () => api.get<ExamHoldDTO[]>(`/exams/${examId}/holds`), enabled: enabled && !!examId });

export interface ReleaseScope {
  sectionIds?: string[];
  studentIds?: string[];
}
/** What Release Now would do for this choice. A POST that changes nothing, so it is read like a query. */
export const useReleasePreview = (examId: Id, scope: ReleaseScope) =>
  useQuery({
    queryKey: [...EX, 'release-preview', examId, scope],
    queryFn: () => api.post<ExamReleasePreviewDTO>(`/exams/${examId}/release/preview`, scope),
    enabled: !!examId && (scope.sectionIds?.length ?? 0) + (scope.studentIds?.length ?? 0) > 0,
  });

export type CorrectionStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';
export const useCorrections = (locationId: Id, academicSessionId: Id, status: CorrectionStatus) =>
  useQuery({ queryKey: [...EX, 'corrections', locationId, academicSessionId, status], queryFn: () => api.get<ExamCorrectionDTO[]>(`/exams/corrections${qs({ locationId, academicSessionId, status })}`), enabled: scoped(locationId, academicSessionId) });

export type QueryListStatus = 'ACTIVE' | 'DECIDED' | 'CLOSED' | 'ALL';
export const useExamQueries = (locationId: Id, academicSessionId: Id, status: QueryListStatus) =>
  useQuery({ queryKey: [...EX, 'queries', locationId, academicSessionId, status], queryFn: () => api.get<ExamQueryDTO[]>(`/exams/queries${qs({ locationId, academicSessionId, status })}`), enabled: scoped(locationId, academicSessionId) });

export interface ExamReportFilters {
  locationId: Id;
  academicSessionId: Id;
  examId?: string;
  sectionId?: string;
}
export const examReportPath = (type: ExamReportType, f: ExamReportFilters, format?: 'csv') => `/exams/reports/${type}${qs({ ...f, format })}`;
export const useExamReport = (type: ExamReportType, f: ExamReportFilters, enabled: boolean) =>
  useQuery({ queryKey: [...EX, 'report', type, f], queryFn: () => api.get<ExamReportDTO>(examReportPath(type, f)), enabled: enabled && scoped(f.locationId, f.academicSessionId) });

// Parents: their own child only. Nothing is kept between visits, so a hold or an ended link shows on the next load.
const child = (studentId: Id) => `/exams/parents/me/children/${studentId}`;
export const useParentExams = (studentId: Id) => useQuery({ queryKey: [...EX, 'parent', studentId], queryFn: () => api.get<ParentExamsDTO>(child(studentId)), enabled: !!studentId, retry: false, staleTime: 0 });
export const useParentReportCard = (studentId: Id, cardId: Id) =>
  useQuery({ queryKey: [...EX, 'parent', studentId, 'card', cardId], queryFn: () => api.get<ParentReportCardDTO>(`${child(studentId)}/report-cards/${cardId}`), enabled: !!studentId && !!cardId, retry: false, staleTime: 0 });
export const useParentExamQueries = (studentId: Id) => useQuery({ queryKey: [...EX, 'parent', studentId, 'queries'], queryFn: () => api.get<ExamQueryDTO[]>(`${child(studentId)}/queries`), enabled: !!studentId, retry: false, staleTime: 0 });
export const parentCardPdfPath = (studentId: string, cardId: string) => `${child(studentId)}/report-cards/${cardId}/pdf`;

// ───────────────────────────────────────────────────────────── writes

export interface ExamFormBody {
  name: string;
  type: ExamType;
  combineKey?: string | null;
  classOfferingIds: string[];
  subjectIds?: string[] | null;
  startDate: string;
  endDate: string;
  marksDueDate: string;
  layoutId?: string | null;
  instructions?: string;
}

/** One changed cell for autosave, with the version it was based on (0 = never saved). */
export interface CellChange {
  studentId: string;
  partKey: string;
  version: number;
  value: string;
  reason?: string | null;
  rubric?: Record<string, string> | null;
}

export interface RegisterBody {
  roomId: string | null;
  version: number;
  entries: { studentId: string; status: ExamPresenceStatus }[];
  bookletCount?: number | null;
}

/** A change to one approved mark, typed like a marks sheet cell ("70", "AB", "EX" with a reason). */
export interface CorrectionBody {
  sheetId: string;
  studentId: string;
  partKey: string;
  value: string;
  cellReason?: string | null;
}

export interface SupplementaryBody {
  name?: string;
  students: { studentId: string; subjectIds: string[] }[];
  startDate: string;
  endDate: string;
  marksDueDate: string;
}

export const examApi = {
  createRules: (body: { locationId: string; academicSessionId: string; from: 'STARTER' | 'COPY' | 'BLANK'; starter?: ExamStarter; classOfferingIds?: string[]; copyFromRulesId?: string }) => api.post<ExamRulesDTO>('/exams/rules', body),
  saveRules: (id: string, revision: number, content: ExamRulesContent) => api.put<ExamRulesDTO>(`/exams/rules/${id}`, { revision, content }),
  discardRules: (id: string) => api.delete<void>(`/exams/rules/${id}`),
  addClasses: (id: string, body: { revision: number; starter: ExamStarter; classOfferingIds: string[] }) => api.post<ExamRulesDTO>(`/exams/rules/${id}/classes`, body),
  submitRules: (id: string, revision: number) => api.post<ExamRulesDTO>(`/exams/rules/${id}/submit`, { revision }),
  approveRules: (id: string, revision: number) => api.post<ExamRulesDTO>(`/exams/rules/${id}/approve`, { revision }),
  sendBackRules: (id: string, revision: number, note: string) => api.post<ExamRulesDTO>(`/exams/rules/${id}/send-back`, { revision, note }),
  activateRules: (id: string, revision: number) => api.post<ExamRulesDTO>(`/exams/rules/${id}/activate`, { revision }),

  createLayout: (body: { locationId: string; academicSessionId: string; starter: ExamLayoutStarter }) => api.post<ExamLayoutDTO>('/exams/layouts', body),
  saveLayout: (id: string, revision: number, content: ExamLayoutContent) => api.put<ExamLayoutDTO>(`/exams/layouts/${id}`, { revision, ...content }),
  approveLayout: (id: string, revision: number) => api.post<ExamLayoutDTO>(`/exams/layouts/${id}/approve`, { revision }),
  newLayoutVersion: (id: string) => api.post<ExamLayoutDTO>(`/exams/layouts/${id}/new-version`, {}),

  createExam: (body: ExamFormBody & { locationId: string; academicSessionId: string }) => api.post<ExamDTO>('/exams', body),
  updateExam: (id: string, body: Partial<ExamFormBody> & { revision: number }) => api.patch<ExamDTO>(`/exams/${id}`, body),
  generatePapers: (id: string) => api.post<{ added: number; removed: number; exam: ExamDTO }>(`/exams/${id}/papers`, {}),
  cancelExam: (id: string, reason: string) => api.post<ExamDTO>(`/exams/${id}/cancel`, { reason }),

  confirmList: (id: string, sectionId: string, rosterHash: string) => api.post<ExamStudentListDTO>(`/exams/${id}/students/confirm`, { sectionId, rosterHash }),
  acceptChanges: (id: string, sectionId: string, rosterHash: string) => api.post<ExamStudentListDTO>(`/exams/${id}/students/accept-changes`, { sectionId, rosterHash }),
  updateStudent: (id: string, studentId: string, body: { notTaking?: boolean; notTakingReason?: string | null; extraTimeMinutes?: number; extraTimeNote?: string | null }) => api.patch<ExamStudentRowDTO>(`/exams/${id}/students/${studentId}`, body),

  updatePaper: (id: string, sittingId: string, body: { version: number; date?: string | null; startTime?: string | null; durationMinutes?: number; roomIds?: string[] }) => api.patch<ExamDateSheetDTO>(`/exams/${id}/papers/${sittingId}`, body),
  deletePaper: (id: string, sittingId: string) => api.delete<ExamDateSheetDTO>(`/exams/${id}/papers/${sittingId}`),
  publish: (id: string, note?: string) => api.post<ExamDateSheetDTO>(`/exams/${id}/date-sheet/publish`, note ? { note } : {}),

  fillSeats: (id: string, body: { date: string; startTime: string; mixClasses: boolean }) => api.post<ExamFillResultDTO>(`/exams/${id}/seats/fill`, body),
  pinSeat: (id: string, body: { date: string; startTime: string; studentId: string; physicalSpaceId: string; seatNumber: number }) => api.post<ExamSlotDTO>(`/exams/${id}/seats/pin`, body),
  unpinSeat: (id: string, seatId: string) => api.post<{ seatId: string; pinned: false }>(`/exams/${id}/seats/${seatId}/unpin`, {}),
  addDuty: (id: string, body: { date: string; startTime: string; physicalSpaceId: string; employeeId: string }) => api.post<ExamSlotDTO>(`/exams/${id}/duties`, body),
  replaceDuty: (id: string, dutyId: string, body: { employeeId: string; reason: string }) => api.post<ExamSlotDTO>(`/exams/${id}/duties/${dutyId}/replace`, body),
  removeDuty: (id: string, dutyId: string) => api.delete<ExamSlotDTO>(`/exams/${id}/duties/${dutyId}`),

  releaseHallTickets: (id: string) => api.post<ExamDTO>(`/exams/${id}/hall-tickets/release`, {}),
  setAccess: (userId: string, body: { bundles: ExamBundle[]; locationIds?: string[] | null }) => api.put<ExamAccessGrantDTO>(`/exams/access/${userId}`, body),

  openMarks: (id: string, revision: number) => api.post<ExamDTO>(`/exams/${id}/open-marks`, { revision }),
  assignSheet: (sheetId: string, body: { employeeId: string; reason: string }) => api.post<ExamSheetSummaryDTO>(`/exams/mark-sheets/${sheetId}/assign`, body),
  saveCells: (sheetId: string, cells: CellChange[]) => api.patch<ExamCellSaveResultDTO>(`/exams/mark-sheets/${sheetId}/cells`, { cells }),
  pastePreview: (sheetId: string, body: { partKeys: string[]; startRow: number; text: string; rowsHash: string }) => api.post<ExamPastePreviewDTO>(`/exams/mark-sheets/${sheetId}/paste-preview`, body),
  importCsv: (sheetId: string, file: File, dryRun: boolean) => {
    const form = new FormData();
    form.append('dryRun', String(dryRun));
    form.append('file', file);
    return api.upload<ExamImportResultDTO>(`/exams/mark-sheets/${sheetId}/import`, form);
  },
  /** The same key on a retry gives the same receipt. */
  submitSheet: (sheetId: string, body: { revision: number; rowsHash: string }, key: string) => api.post<ExamSubmitReceiptDTO>(`/exams/mark-sheets/${sheetId}/submit`, body, { 'Idempotency-Key': key }),
  returnSheet: (sheetId: string, body: { reason: string; cells?: { studentId: string; partKey: string }[] }) => api.post<ExamMarkSheetDTO>(`/exams/mark-sheets/${sheetId}/return`, body),
  approveSheet: (sheetId: string, revision: number) => api.post<ExamMarkSheetDTO>(`/exams/mark-sheets/${sheetId}/approve`, { revision }),
  approveSelected: (sheetIds: string[], dryRun: boolean) => api.post<ExamApproveSelectedDTO>('/exams/review/approve', { sheetIds, dryRun }),

  saveRegister: (sittingId: string, body: RegisterBody) => api.put<ExamSittingRegistersDTO>(`/exams/sittings/${sittingId}/register`, body),
  submitRegister: (sittingId: string, body: RegisterBody & { rosterHash: string }, key: string) => api.post<ExamSittingRegistersDTO>(`/exams/sittings/${sittingId}/register/submit`, body, { 'Idempotency-Key': key }),
  addIncident: (sittingId: string, body: { roomId: string | null; studentId: string | null; kind: ExamIncidentKind; note: string }) => api.post<{ incidentId: string }>(`/exams/sittings/${sittingId}/incidents`, body),

  calculate: (examId: string, sectionIds: string[]) => api.post<ExamResultRunDTO[]>(`/exams/${examId}/results/calculate`, { sectionIds }),
  approveRun: (runId: string) => api.post<ExamResultRunDTO>(`/exams/result-runs/${runId}/approve`, {}),
  buildCards: (runId: string, studentIds?: string[]) => api.post<ExamReportCardBuildDTO>(`/exams/result-runs/${runId}/report-cards`, studentIds ? { studentIds } : {}),
  /** The same key on a retry is the same release. */
  release: (examId: string, scope: ReleaseScope, key: string) => api.post<ExamReleaseDTO>(`/exams/${examId}/release`, scope, { 'Idempotency-Key': key }),
  hold: (examId: string, studentId: string, reason: string) => api.post<ExamHoldDTO[]>(`/exams/${examId}/holds`, { studentId, reason }),
  liftHold: (examId: string, studentId: string) => api.post<ExamHoldDTO[]>(`/exams/${examId}/holds/${studentId}/lift`, {}),

  proposeGrace: (examId: string, body: { studentId: string; subjectId: string; amount: number; reason: string }) => api.post<ExamGraceDTO>(`/exams/${examId}/grace`, body),
  approveGrace: (graceId: string) => api.post<ExamGraceDTO>(`/exams/grace/${graceId}/approve`, {}),
  rejectGrace: (graceId: string, note: string) => api.post<ExamGraceDTO>(`/exams/grace/${graceId}/reject`, { note }),

  previewCorrection: (body: CorrectionBody) => api.post<ExamCorrectionImpactDTO>('/exams/corrections/preview', body),
  requestCorrection: (body: CorrectionBody & { reason: string }) => api.post<ExamCorrectionDTO>('/exams/corrections', body),
  approveCorrection: (id: string) => api.post<ExamCorrectionDTO>(`/exams/corrections/${id}/approve`, {}),
  rejectCorrection: (id: string, note: string) => api.post<ExamCorrectionDTO>(`/exams/corrections/${id}/reject`, { note }),
  createSupplementary: (examId: string, body: SupplementaryBody) => api.post<ExamDTO>(`/exams/${examId}/supplementary`, body),

  answerQuery: (queryId: string, answer: string) => api.post<ExamQueryDTO>(`/exams/queries/${queryId}/decide`, { decision: 'NO_CHANGE', answer }),
  correctFromQuery: (queryId: string, correction: CorrectionBody & { reason: string }, answer?: string) => api.post<ExamQueryDTO>(`/exams/queries/${queryId}/decide`, { decision: 'CORRECTION', correction, ...(answer ? { answer } : {}) }),
  closeQuery: (queryId: string) => api.post<ExamQueryDTO>(`/exams/queries/${queryId}/close`, {}),
  askAboutResult: (studentId: string, body: { reportCardId: string; subjectId: string | null; category: ExamQueryCategory; message: string }) => api.post<ExamQueryDTO>(`${child(studentId)}/queries`, body),
};

/** Runs a change, then refreshes the exam screens. Errors show as a toast with the server's plain words unless `quiet`. */
export function useExamMutation<V, R>(fn: (vars: V) => Promise<R>, options: { success?: string | ((result: R) => string); quiet?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: EX });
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

/** YYYY-MM-DD plus n days. */
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** "Mon 14 Dec" */
export const shortDay = (date: string | null | undefined) => (date ? new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');

/** "09:00" plus minutes, as "10:30". */
export function endClock(start: string | null, minutes: number): string {
  if (!start) return '';
  const [h, m] = start.split(':').map(Number);
  const total = (h ?? 0) * 60 + (m ?? 0) + minutes;
  return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** "3 students", "1 student" */
export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
