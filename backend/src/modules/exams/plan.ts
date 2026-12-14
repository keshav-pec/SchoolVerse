import { createHash } from 'node:crypto';
import type { ExamClassRulesDTO, ExamPartDTO, ExamSubjectRulesDTO } from '@shared';
import { AppError } from '../../core/errors';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { SubjectOffering } from '../academic/offering.model';
import { Person, type PersonDoc } from '../staff/person.model';
import { studentService } from '../students/context.service';
import { displayNameOf } from '../students/directory';
import { Student } from '../students/student.models';
import { assertCampus, classFacts, sectionsOf, subjectNames, type SectionFact } from './context';
import { ExamCandidate, ExamRules, type ExamCandidateDoc, type ExamDoc, type ExamRulesDoc } from './models';
import { Exam } from './models';

/**
 * What an exam is made of, worked out from its pinned rules and Module 2: for each class, the subjects it is examined in (the rules'
 * subjects that the class really teaches, narrowed to the exam's subjects) and their parts. Students come from Module 4 only.
 */

export async function loadExam(ctx: ServiceContext, examId: string): Promise<ExamDoc> {
  const exam = await Exam.findOne({ _id: examId, tenantId: ctx.tenantId }).lean<ExamDoc>();
  if (!exam) throw AppError.notFound('Exam not found.');
  await assertCampus(ctx, exam.locationId, 'exam', examId, 'Exam not found.');
  return exam;
}

export interface PlanSubject {
  subjectId: string;
  subjectOfferingId: string;
  name: string;
  rules: ExamSubjectRulesDTO;
}

export interface ExamPlan {
  rules: ExamRulesDoc;
  classNames: Map<string, string>;
  classCodes: Map<string, string>;
  classOrder: Map<string, number>;
  /** Per class: its rules group (null = the class has no rules) and its subjects. */
  classes: Map<string, { group: ExamClassRulesDTO | null; subjects: PlanSubject[] }>;
  sections: SectionFact[];
  subjectNames: Map<string, string>;
}

/** A supplementary exam covers only the sections its chosen students are in: no empty lists to confirm, no empty sheets. */
export async function examPlan(ctx: ServiceContext, exam: Pick<ExamDoc, 'rulesId' | 'classOfferingIds' | 'subjectIds'> & Partial<Pick<ExamDoc, 'supplementaryStudents'>>): Promise<ExamPlan> {
  const rules = await ExamRules.findOne({ _id: exam.rulesId, tenantId: ctx.tenantId }).lean<ExamRulesDoc>();
  if (!rules) throw AppError.notFound('The Exam Rules of this exam were not found.');
  const [facts, offerings, sections] = await Promise.all([
    classFacts(ctx, exam.classOfferingIds),
    SubjectOffering.find({ tenantId: ctx.tenantId, classOfferingId: { $in: exam.classOfferingIds }, status: 'ACTIVE' }).select('classOfferingId subjectId').lean<{ _id: string; classOfferingId: string; subjectId: string }[]>(),
    sectionsOf(ctx, exam.classOfferingIds),
  ]);
  const names = await subjectNames(ctx, offerings.map((o) => o.subjectId));
  const classes = new Map<string, { group: ExamClassRulesDTO | null; subjects: PlanSubject[] }>();
  for (const classOfferingId of exam.classOfferingIds) {
    const group = rules.content.classes.find((g) => g.classOfferingIds.includes(classOfferingId)) ?? null;
    const offered = new Map(offerings.filter((o) => o.classOfferingId === classOfferingId).map((o) => [o.subjectId, o._id]));
    const subjects = (group?.subjects ?? [])
      .filter((s) => s.parts.length > 0 && offered.has(s.subjectId) && (!exam.subjectIds || exam.subjectIds.includes(s.subjectId)))
      .map((s) => ({ subjectId: s.subjectId, subjectOfferingId: offered.get(s.subjectId)!, name: names.get(s.subjectId) ?? 'Subject', rules: s }));
    classes.set(classOfferingId, { group, subjects });
  }
  return {
    rules,
    classNames: new Map([...facts].map(([id, f]) => [id, f.name])),
    classCodes: new Map([...facts].map(([id, f]) => [id, f.code])),
    classOrder: new Map([...facts].map(([id, f]) => [id, f.sequence])),
    classes,
    sections: exam.supplementaryStudents?.length ? sections.filter((s) => exam.supplementaryStudents!.some((x) => x.sectionOfferingId === s.sectionOfferingId)) : sections,
    subjectNames: names,
  };
}

/** The part of a subject, from the pinned rules. */
export function partOf(plan: ExamPlan, classOfferingId: string, subjectId: string, partKey: string): ExamPartDTO | null {
  return plan.classes.get(classOfferingId)?.subjects.find((s) => s.subjectId === subjectId)?.rules.parts.find((p) => p.key === partKey) ?? null;
}

// ───────────────────────────────────────────────────────────── student lists

export interface LiveRow {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  admissionNumber: string | null;
  joinedDuring: boolean;
  leftDuring: boolean;
  subjects: { subjectId: string; subjectOfferingId: string; taking: boolean }[];
}

/**
 * Who is in a section for the exam, worked out live: everyone placed there on the first or the last day of the exam (a student who joins
 * or leaves during the exam is flagged). Subjects come from the student's own choices: a subject they do not study is NA, never 0.
 */
export async function liveList(ctx: ServiceContext, exam: Pick<ExamDoc, 'startDate' | 'endDate'> & Partial<Pick<ExamDoc, 'supplementaryStudents'>>, plan: ExamPlan, section: SectionFact): Promise<LiveRow[]> {
  const [first, last] = await Promise.all([studentService.listStudentsForSection(ctx, section.sectionOfferingId, exam.startDate), studentService.listStudentsForSection(ctx, section.sectionOfferingId, exam.endDate)]);
  const atStart = new Set(first.map((r) => r.studentId));
  const atEnd = new Set(last.map((r) => r.studentId));
  const byId = new Map([...last, ...first].map((r) => [r.studentId, r]));
  const ids = [...byId.keys()];
  const [startChoices, endChoices] = await Promise.all([studentService.listSubjectChoices(ctx, ids, exam.startDate), studentService.listSubjectChoices(ctx, ids, exam.endDate)]);
  const subjects = plan.classes.get(section.classOfferingId)?.subjects ?? [];
  // A supplementary exam is only for the students and subjects chosen when it was made.
  const only = exam.supplementaryStudents?.length ? new Map(exam.supplementaryStudents.map((s) => [s.studentId, new Set(s.subjectIds)])) : null;
  return [...byId.values()].filter((r) => !only || only.has(r.studentId)).map((r) => ({
    studentId: r.studentId,
    fullName: r.fullName,
    rollNumber: r.rollNumber,
    admissionNumber: r.admissionNumber,
    joinedDuring: !atStart.has(r.studentId) && atEnd.has(r.studentId),
    leftDuring: atStart.has(r.studentId) && !atEnd.has(r.studentId),
    subjects: subjects.map((s) => ({ subjectId: s.subjectId, subjectOfferingId: s.subjectOfferingId, taking: Boolean(startChoices.get(r.studentId)?.has(s.subjectOfferingId) || endChoices.get(r.studentId)?.has(s.subjectOfferingId)) && (!only || only.get(r.studentId)!.has(s.subjectId)) })),
  }));
}

/** A short fingerprint of who is on a list and what they take. A confirm built on another list is refused. */
export const listHash = (rows: { studentId: string; subjects: { subjectId: string; taking: boolean }[] }[]) =>
  createHash('sha256')
    .update(
      rows
        .map((r) => `${r.studentId}:${r.subjects.filter((s) => s.taking).map((s) => s.subjectId).sort().join(',')}`)
        .sort()
        .join('|'),
    )
    .digest('hex')
    .slice(0, 16);

export async function studentNames(ctx: ServiceContext, studentIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(studentIds)];
  if (ids.length === 0) return new Map();
  const students = await Student.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('personId').lean<{ _id: string; personId: string }[]>();
  const people = new Map((await Person.find({ tenantId: ctx.tenantId, _id: { $in: students.map((s) => s.personId) } }).lean<PersonDoc[]>()).map((p) => [p._id, p]));
  return new Map(students.map((s) => [s._id, people.get(s.personId) ? displayNameOf(people.get(s.personId)!) : 'Student']));
}

// ───────────────────────────────────────────────────────────── who sits each paper

export interface Sitter {
  studentId: string;
  fullName: string;
  rollNumber: string | null;
  sectionOfferingId: string;
  sectionLabel: string;
  sectionSequence: number;
  extraMin: number;
}

/**
 * For each class and subject, the students who sit its papers: the confirmed list when a section is confirmed (minus students not taking
 * the exam), otherwise the live list. Keyed `<classOfferingId>|<subjectId>`.
 */
export async function sittersOf(ctx: ServiceContext, exam: ExamDoc, plan: ExamPlan): Promise<Map<string, Sitter[]>> {
  const out = new Map<string, Sitter[]>();
  const push = (key: string, s: Sitter) => (out.get(key) ?? out.set(key, []).get(key)!).push(s);
  const confirmed = new Set(exam.sectionLists.map((l) => l.sectionOfferingId));
  const frozen = await ExamCandidate.find({ tenantId: ctx.tenantId, examId: exam._id, sectionOfferingId: { $in: [...confirmed] }, removedAt: null, notTaking: false }).lean<ExamCandidateDoc[]>();
  const names = await studentNames(ctx, frozen.map((c) => c.studentId));
  for (const section of plan.sections) {
    if (confirmed.has(section.sectionOfferingId)) {
      for (const c of frozen.filter((f) => f.sectionOfferingId === section.sectionOfferingId)) {
        for (const s of c.subjects.filter((x) => x.taking)) push(`${section.classOfferingId}|${s.subjectId}`, { studentId: c.studentId, fullName: names.get(c.studentId) ?? 'Student', rollNumber: c.rollNumber, sectionOfferingId: section.sectionOfferingId, sectionLabel: section.label, sectionSequence: section.sequence, extraMin: c.extraTimeMinutes });
      }
      continue;
    }
    for (const r of await liveList(ctx, exam, plan, section)) {
      for (const s of r.subjects.filter((x) => x.taking)) push(`${section.classOfferingId}|${s.subjectId}`, { studentId: r.studentId, fullName: r.fullName, rollNumber: r.rollNumber, sectionOfferingId: section.sectionOfferingId, sectionLabel: section.label, sectionSequence: section.sequence, extraMin: 0 });
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.sectionSequence - b.sectionSequence || (a.rollNumber ?? '~').localeCompare(b.rollNumber ?? '~', 'en', { numeric: true }) || a.fullName.localeCompare(b.fullName));
  return out;
}
