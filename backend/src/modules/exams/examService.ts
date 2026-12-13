import type { ExamDTO, ExamRulesDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { getExam, listExams } from './exam.service';
import { activeRules, rulesDTO } from './rules.service';

/**
 * The only way other modules read exams. Part 1 gives the shell: the rules in use at a campus and the exams of a session. Marks,
 * results and report cards join it in Parts 3 and 5. Nothing here decides for another module: it returns facts.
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
};
