import type { ExamAnnualOutcomeDTO, ExamDTO, ExamRulesDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { combineYear, parseFrac, roundText, type Frac } from './calc';
import { getExam, listExams } from './exam.service';
import { Exam, ExamCandidate, ExamCorrection, ExamResult, ExamResultRun, ExamRules, type ExamDoc, type ExamRulesDoc } from './models';
import { activeRules, rulesDTO } from './rules.service';

/**
 * The only way other modules read exams: the rules in use at a campus, the exams of a session, and (Part 5) the year's outcome for
 * promotion. Marks stay inside the module: only approved results count. Nothing here decides for another module: it returns facts.
 */
export const examService = {
  /** The Exam Rules in use at a campus for a session, or null when none are active yet. */
  async getActiveRules(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<ExamRulesDTO | null> {
    const doc = await activeRules(ctx, locationId, academicSessionId);
    return doc ? rulesDTO(ctx, doc) : null;
  },

  /** The exams of a campus and session (cancelled ones left out), by start date. Campus scope applies. */
  listExams(ctx: ServiceContext, locationId: string, academicSessionId: string): Promise<ExamDTO[]> {
    return listExams(ctx, locationId, academicSessionId);
  },

  /** One exam. 404 outside the caller's campuses. */
  getExam(ctx: ServiceContext, examId: string): Promise<ExamDTO> {
    return getExam(ctx, examId);
  },

  /** The year's outcome of one student, or null when the session has no exams that add up for the year. */
  async getAnnualOutcome(ctx: ServiceContext, studentId: string, academicSessionId: string): Promise<ExamAnnualOutcomeDTO | null> {
    return (await annualOutcomes(ctx, [studentId], academicSessionId)).get(studentId) ?? null;
  },

  /** The same for many students at once (Module 4's promotion plan). Students with nothing to add up are left out. */
  getAnnualOutcomes(ctx: ServiceContext, studentIds: string[], academicSessionId: string): Promise<Map<string, ExamAnnualOutcomeDTO>> {
    return annualOutcomes(ctx, studentIds, academicSessionId);
  },
};

/**
 * The year from "How exams add up" (Term 1 = 40, Term 2 = 60): for each part, the latest exam counted in it and the student's APPROVED
 * result there (the run that is not replaced). A part with no approved result yet, or an incomplete result, makes the year Incomplete;
 * a Not met in any part makes it Not met. Supplementary exams are already inside their first exam's result.
 */
async function annualOutcomes(ctx: ServiceContext, studentIds: string[], academicSessionId: string): Promise<Map<string, ExamAnnualOutcomeDTO>> {
  const out = new Map<string, ExamAnnualOutcomeDTO>();
  if (studentIds.length === 0) return out;
  const exams = await Exam.find({ tenantId: ctx.tenantId, academicSessionId, combineKey: { $ne: null }, supplementaryOfExamId: null, status: { $in: ['OPEN', 'RESULTS', 'RELEASED', 'CLOSED'] } }).sort({ startDate: 1 }).lean<ExamDoc[]>();
  if (exams.length === 0) return out;
  const examIds = exams.map((e) => e._id);
  const [candidates, runs, rules, corrections] = await Promise.all([
    ExamCandidate.find({ tenantId: ctx.tenantId, examId: { $in: examIds }, studentId: { $in: studentIds }, removedAt: null, notTaking: false }).select('examId studentId classOfferingId sectionOfferingId').lean<{ examId: string; studentId: string; classOfferingId: string; sectionOfferingId: string }[]>(),
    ExamResultRun.find({ tenantId: ctx.tenantId, examId: { $in: examIds }, status: 'APPROVED' }).select('_id examId').lean<{ _id: string; examId: string }[]>(),
    ExamRules.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(exams.map((e) => e.rulesId))] } }).lean<ExamRulesDoc[]>(),
    ExamCorrection.find({ tenantId: ctx.tenantId, academicSessionId, studentId: { $in: studentIds }, status: 'APPROVED' }).sort({ decidedAt: 1 }).select('studentId decidedAt examId sectionOfferingId').lean<{ studentId: string; decidedAt: Date | null; examId: string; sectionOfferingId: string }[]>(),
  ]);
  const results = await ExamResult.find({ tenantId: ctx.tenantId, runId: { $in: runs.map((r) => r._id) }, studentId: { $in: studentIds } }).select('examId studentId outcome exactPercent').lean<{ examId: string; studentId: string; outcome: string; exactPercent: string | null }[]>();
  for (const studentId of studentIds) {
    const mine = candidates.filter((c) => c.studentId === studentId);
    if (mine.length === 0) continue;
    const latest = exams.filter((e) => mine.some((c) => c.examId === e._id)).at(-1)!;
    const ruleDoc = rules.find((r) => r._id === latest.rulesId);
    const classId = mine.find((c) => c.examId === latest._id)!.classOfferingId;
    const group = ruleDoc?.content.classes.find((g) => g.classOfferingIds.includes(classId));
    if (!group || group.combine.length === 0) continue;
    const reasons: string[] = [];
    let incomplete = false;
    let notMet = false;
    const look: { examId: string; why: 'INCOMPLETE' | 'NOT_MET' }[] = [];
    const parts = group.combine.map((c) => {
      const exam = exams.filter((e) => e.combineKey === c.key && mine.some((m) => m.examId === e._id)).at(-1) ?? null;
      const result = exam ? results.find((r) => r.examId === exam._id && r.studentId === studentId) : undefined;
      const percent: Frac | null = parseFrac(result?.exactPercent);
      if (!exam || !result) {
        incomplete = true;
        reasons.push(`${c.label} has no approved result yet.`);
        if (exam) look.push({ examId: exam._id, why: 'INCOMPLETE' });
      } else if (result.outcome === 'INCOMPLETE') {
        incomplete = true;
        reasons.push(`${c.label} (${exam.name}) is incomplete.`);
        look.push({ examId: exam._id, why: 'INCOMPLETE' });
      } else if (result.outcome === 'NOT_MET') {
        notMet = true;
        reasons.push(`${c.label} (${exam.name}) is Not met.`);
        look.push({ examId: exam._id, why: 'NOT_MET' });
      }
      return { key: c.key, label: c.label, weight: c.weight, examId: exam?._id ?? null, examName: exam?.name ?? null, percentFrac: percent };
    });
    const year = combineYear(parts.map((p) => ({ weight: p.weight, percent: p.percentFrac })));
    const decimals = ruleDoc?.content.displayDecimals ?? 2;
    const corrected = corrections.filter((x) => x.studentId === studentId && x.decidedAt).at(-1) ?? null;
    const outcome = incomplete ? 'INCOMPLETE' : notMet ? 'NOT_MET' : 'PASS';
    const review = look.find((l) => l.why === outcome);
    out.set(studentId, {
      studentId,
      academicSessionId,
      outcome,
      percent: year ? roundText(year, decimals, true) : null,
      parts: parts.map(({ percentFrac, ...p }) => ({ ...p, percent: percentFrac ? roundText(percentFrac, decimals, true) : null })),
      reasons,
      correctedAt: corrected?.decidedAt?.toISOString() ?? null,
      reviewExam: review ? { examId: review.examId, sectionOfferingId: mine.find((m) => m.examId === review.examId)!.sectionOfferingId } : null,
      correctedExam: corrected ? { examId: corrected.examId, sectionOfferingId: corrected.sectionOfferingId } : null,
    });
  }
  return out;
}
