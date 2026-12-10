import type { FacultyAssignmentDTO } from '@shared';

const ROMAN: Record<string, number> = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12,
};
const FOUNDATION = ['pre nursery', 'prenursery', 'nursery', 'kg', 'lkg', 'ukg', 'prep'];

/** Where a class sits in the school: Pre-Nursery, Nursery, LKG, UKG, then Class 1 … Class 12. */
export function classRank(name: string): number {
  const text = name
    .toLowerCase()
    .replace(/\b(class|grade|std|standard)\b\.?/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const early = FOUNDATION.indexOf(text);
  if (early >= 0) return early;
  const roman = ROMAN[text];
  if (roman) return 100 + roman;
  const digits = /^(\d{1,2})(st|nd|rd|th)?$/.exec(text);
  if (digits) return 100 + Number(digits[1]);
  return 1000; // unknown names go last, then by name
}

const text = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').localeCompare(b ?? '', undefined, { numeric: true, sensitivity: 'base' });

/**
 * The one order the Classes & Subjects table uses:
 * class (school order) → section (A, B, C; whole-class rows first) → subject (A–Z) → role → location → start date.
 */
export function compareAssignments(a: FacultyAssignmentDTO, b: FacultyAssignmentDTO): number {
  return (
    classRank(a.schoolClassName) - classRank(b.schoolClassName) ||
    text(a.schoolClassName, b.schoolClassName) ||
    text(a.sectionCode ?? a.sectionName, b.sectionCode ?? b.sectionName) ||
    text(a.subjectName, b.subjectName) ||
    text(a.assignmentType, b.assignmentType) ||
    text(a.locationCode, b.locationCode) ||
    text(a.effectiveFrom, b.effectiveFrom) ||
    text(a.academicAssignmentId, b.academicAssignmentId)
  );
}

export function sortAssignments(list: FacultyAssignmentDTO[]): FacultyAssignmentDTO[] {
  return [...list].sort(compareAssignments);
}
