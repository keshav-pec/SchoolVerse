import type { ExamDTO, ExamHallTicketDTO, ExamHallTicketsDTO } from '@shared';
import { AppError } from '../../core/errors';
import { withTransaction } from '../../db/transaction';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { roomFacts, slotKeyOf } from './clash';
import { clockOf, emitExamEvent, recordExamAudit, requireSchool } from './context';
import { getExam } from './exam.service';
import { Exam, ExamCandidate, ExamDateSheetVersion, ExamSeat, type ExamCandidateDoc, type ExamDoc, type ExamDateSheetVersionDoc, type ExamSeatDoc } from './models';
import { examPlan, loadExam, partOf, studentNames } from './plan';
import { studentService } from '../students/context.service';

/**
 * Hall tickets come from the PUBLISHED date sheet (never from a draft) and the confirmed list: each student's own papers, dates, room and
 * seat. Parents see them only after Release Hall Tickets.
 */

export async function hallTickets(ctx: ServiceContext, examId: string, sectionId: string): Promise<ExamHallTicketsDTO> {
  return hallTicketsFor(ctx, await loadExam(ctx, examId), sectionId);
}

/** The same, for an exam already loaded (and checked) by the caller: the parent screens check the guardian link instead of the campus. */
export async function hallTicketsFor(ctx: ServiceContext, exam: ExamDoc, sectionId: string): Promise<ExamHallTicketsDTO> {
  const examId = exam._id;
  if (exam.publishedVersion === null) throw new AppError('DATE_SHEET_NOT_PUBLISHED', 'Publish the date sheet first: hall tickets are made from it.');
  const plan = await examPlan(ctx, exam);
  const section = plan.sections.find((s) => s.sectionOfferingId === sectionId);
  if (!section) throw AppError.notFound('This section is not part of the exam.');
  if (!exam.sectionLists.some((l) => l.sectionOfferingId === sectionId)) throw new AppError('EXAM_LIST_NOT_CONFIRMED', `Confirm the student list of ${section.label} first.`);
  const [version, candidates, school] = await Promise.all([
    ExamDateSheetVersion.findOne({ tenantId: ctx.tenantId, examId, versionNumber: exam.publishedVersion }).lean<ExamDateSheetVersionDoc>(),
    ExamCandidate.find({ tenantId: ctx.tenantId, examId, sectionOfferingId: sectionId, removedAt: null, notTaking: false }).lean<ExamCandidateDoc[]>(),
    requireSchool(ctx),
  ]);
  const papers = (version?.papers ?? []).filter((p) => p.classOfferingId === section.classOfferingId).sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
  const [seats, rooms, names, roster] = await Promise.all([
    ExamSeat.find({ tenantId: ctx.tenantId, examId, studentId: { $in: candidates.map((c) => c.studentId) } }).lean<ExamSeatDoc[]>(),
    roomFacts(ctx, papers.flatMap((p) => p.roomIds)),
    studentNames(ctx, candidates.map((c) => c.studentId)),
    studentService.listStudentsForSection(ctx, sectionId, exam.startDate),
  ]);
  const admissionOf = new Map(roster.map((r) => [r.studentId, r.admissionNumber]));
  const tickets: ExamHallTicketDTO[] = candidates
    .map((c) => {
      const taking = new Set(c.subjects.filter((s) => s.taking).map((s) => s.subjectId));
      return {
        studentId: c.studentId,
        fullName: names.get(c.studentId) ?? 'Student',
        rollNumber: c.rollNumber,
        admissionNumber: admissionOf.get(c.studentId) ?? null,
        classLabel: section.label,
        extraTimeMinutes: c.extraTimeMinutes,
        papers: papers
          .filter((p) => taking.has(p.subjectId))
          .map((p) => {
            const seat = seats.find((s) => s.studentId === c.studentId && s.sittingId === p.sittingId && s.slotKey === slotKeyOf(p.date, p.startMin));
            return {
              subjectName: plan.subjectNames.get(p.subjectId) ?? 'Subject',
              partName: partOf(plan, p.classOfferingId, p.subjectId, p.partKey)?.name ?? p.partKey,
              date: p.date,
              startTime: clockOf(p.startMin),
              endTime: clockOf(p.startMin + p.durationMin),
              room: seat ? (rooms.get(seat.physicalSpaceId)?.name ?? null) : p.roomIds.length === 1 ? (rooms.get(p.roomIds[0]!)?.name ?? null) : null,
              seatNumber: seat?.seatNumber ?? null,
            };
          }),
      };
    })
    .sort((a, b) => (a.rollNumber ?? '~').localeCompare(b.rollNumber ?? '~', 'en', { numeric: true }) || a.fullName.localeCompare(b.fullName));
  return {
    examId,
    examName: exam.name,
    schoolName: school.displayName,
    sectionOfferingId: sectionId,
    sectionLabel: section.label,
    dateSheetVersion: exam.publishedVersion,
    instructions: exam.instructions || 'Bring this hall ticket and your school ID card. Reach the exam room 15 minutes before the paper starts.',
    signatureLabel: 'Principal',
    releasedAt: exam.hallTicketsReleasedAt?.toISOString() ?? null,
    tickets,
  };
}

/** Lets parents see the hall tickets (from the published date sheet). */
export async function releaseHallTickets(ctx: ServiceContext, examId: string): Promise<ExamDTO> {
  const exam = await loadExam(ctx, examId);
  if (exam.status === 'CANCELLED') throw new AppError('EXAM_NOT_EDITABLE', 'This exam was cancelled.');
  if (exam.publishedVersion === null) throw new AppError('DATE_SHEET_NOT_PUBLISHED', 'Publish the date sheet first: hall tickets are made from it.');
  if (exam.hallTicketsReleasedAt) return getExam(ctx, examId);
  await withTransaction(async (db) => {
    await Exam.updateOne({ _id: exam._id, tenantId: ctx.tenantId }, { $set: { hallTicketsReleasedAt: new Date(), hallTicketsReleasedBy: ctx.userId, updatedBy: ctx.userId }, $inc: { revision: 1 } }, { session: db });
    await recordExamAudit(ctx, db, { entityType: 'exam', entityId: exam._id, action: 'exam.hall_tickets_released', locationId: exam.locationId, metadata: { dateSheetVersion: exam.publishedVersion } });
    await emitExamEvent(db, ctx.tenantId, 'exam.hall_tickets.released', { examId, locationId: exam.locationId });
  });
  return getExam(ctx, examId);
}
