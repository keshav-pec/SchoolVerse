import type { ExamClassRulesDTO, ExamGradeScaleDTO, ExamLayoutBlock, ExamLayoutContent, ExamLayoutStarter, ExamLevelScaleDTO, ExamPartDTO, ExamRulesContent, ExamStarter, ExamSubjectRulesDTO } from '@shared';

/**
 * Starting points, never board rules. Every starter is labelled "Example: check with your board" until someone fills in "Checked by".
 * The school changes anything it needs to; nothing here is hard-coded into the calculator.
 */

const part = (key: string, name: string, over: Partial<ExamPartDTO> = {}): ExamPartDTO => ({ key, name, kind: 'MARKS', maxMarks: null, weight: null, countsInTotal: true, passMarks: null, needsSitting: false, levelScaleKey: null, criteria: [], maxLength: null, ...over });

/** An eight-point scale in the style many boards use. */
export const EXAMPLE_GRADE_SCALE: ExamGradeScaleDTO = {
  key: 'MAIN',
  name: 'Main grades',
  bands: [
    { code: 'A1', label: 'Outstanding', from: 91, to: 100 },
    { code: 'A2', label: 'Excellent', from: 81, to: 90 },
    { code: 'B1', label: 'Very good', from: 71, to: 80 },
    { code: 'B2', label: 'Good', from: 61, to: 70 },
    { code: 'C1', label: 'Fair', from: 51, to: 60 },
    { code: 'C2', label: 'Average', from: 41, to: 50 },
    { code: 'D', label: 'Pass', from: 33, to: 40 },
    { code: 'E', label: 'Needs to improve', from: 0, to: 32 },
  ],
};

export const EXAMPLE_LEVEL_SCALE: ExamLevelScaleDTO = {
  key: 'LEVELS',
  name: 'Levels',
  levels: [
    { code: 'A', label: 'Outstanding' },
    { code: 'B', label: 'Very good' },
    { code: 'C', label: 'Good' },
    { code: 'D', label: 'Needs help' },
  ],
};

const CO_SCHOLASTIC = [
  { key: 'ART', name: 'Art education' },
  { key: 'HPE', name: 'Health and physical education' },
  { key: 'WORK', name: 'Work habits' },
];

/** The default settings every starter shares (the school can change all of them). */
export function baseContent(): ExamRulesContent {
  return {
    classes: [],
    gradeScales: [],
    levelScales: [],
    absentRule: 'INCOMPLETE',
    roundingRule: 'DISPLAY_ONLY',
    displayDecimals: 2,
    markDecimals: 1,
    grace: { allowed: false, capPerSubject: null },
    supplementary: { rule: 'BETTER', capPercent: null },
    checkedBy: null,
    checkedOn: null,
  };
}

function subjectsFor(starter: ExamStarter, subjectIds: string[]): ExamSubjectRulesDTO[] {
  return subjectIds.map((subjectId) => {
    if (starter === 'GRADES_ONLY') {
      return { subjectId, weighting: 'RAW', passPercent: null, inTotal: false, parts: [part('LVL', 'Level', { kind: 'GRADE', countsInTotal: false, levelScaleKey: EXAMPLE_LEVEL_SCALE.key }), part('NOTE', 'Comment', { kind: 'COMMENT', countsInTotal: false, maxLength: 300 })] };
    }
    if (starter === 'THEORY_PRACTICAL_70_30') {
      return { subjectId, weighting: 'RAW', passPercent: 33, inTotal: true, parts: [part('TH', 'Theory', { maxMarks: 70, passMarks: 23, needsSitting: true }), part('PR', 'Practical', { maxMarks: 30, passMarks: 10, needsSitting: true })] };
    }
    return { subjectId, weighting: 'RAW', passPercent: 33, inTotal: true, parts: [part('W', 'Written', { maxMarks: 80, needsSitting: true }), part('INT', 'Internal', { maxMarks: 20 })] };
  });
}

/** One class group from a starter: "Apply to Classes 6–8" is one group with three classes. */
export function starterGroup(starter: ExamStarter, key: string, classOfferingIds: string[], subjectIds: string[]): ExamClassRulesDTO {
  const grades = starter === 'GRADES_ONLY';
  return {
    key,
    classOfferingIds,
    gradeScaleKey: grades ? null : EXAMPLE_GRADE_SCALE.key,
    subjects: subjectsFor(starter, subjectIds),
    combine: grades ? [] : [{ key: 'T1', label: 'Term 1', weight: 40 }, { key: 'T2', label: 'Term 2', weight: 60 }],
    coScholastic: { levelScaleKey: EXAMPLE_LEVEL_SCALE.key, areas: CO_SCHOLASTIC },
  };
}

/** Adds a starter group to rules, bringing in the example scales it needs (once). */
export function withStarterGroup(content: ExamRulesContent, group: ExamClassRulesDTO): ExamRulesContent {
  const next: ExamRulesContent = { ...content, classes: [...content.classes, group] };
  if (group.gradeScaleKey === EXAMPLE_GRADE_SCALE.key && !next.gradeScales.some((s) => s.key === EXAMPLE_GRADE_SCALE.key)) next.gradeScales = [...next.gradeScales, EXAMPLE_GRADE_SCALE];
  if (!next.levelScales.some((s) => s.key === EXAMPLE_LEVEL_SCALE.key)) next.levelScales = [...next.levelScales, EXAMPLE_LEVEL_SCALE];
  return next;
}

/** A key not used by any group yet: G1, G2 … */
export const nextGroupKey = (content: ExamRulesContent) => {
  let i = content.classes.length + 1;
  while (content.classes.some((g) => g.key === `G${i}`)) i += 1;
  return `G${i}`;
};

// ───────────────────────────────────────────────────────────── report card layouts

const on = (blocks: ExamLayoutBlock[]): Record<ExamLayoutBlock, boolean> =>
  Object.fromEntries((['schoolHeader', 'studentDetails', 'marksTable', 'partColumns', 'gradeKey', 'attendance', 'coScholastic', 'remarks', 'outcome', 'signatures', 'footer'] as ExamLayoutBlock[]).map((b) => [b, blocks.includes(b)])) as Record<ExamLayoutBlock, boolean>;

export function layoutStarter(starter: ExamLayoutStarter): ExamLayoutContent {
  const signatures = [{ label: 'Class teacher', name: '' }, { label: 'Principal', name: '' }];
  const footerText = 'School assessment. This report card was made by the school.';
  if (starter === 'GRADES_ONLY') return { name: 'Grades only', title: 'Report Card', blocks: on(['schoolHeader', 'studentDetails', 'marksTable', 'gradeKey', 'attendance', 'coScholastic', 'remarks', 'signatures', 'footer']), signatures, footerText };
  if (starter === 'PROGRESS_CARD') return { name: 'Progress card', title: 'Progress Card', blocks: on(['schoolHeader', 'studentDetails', 'marksTable', 'attendance', 'coScholastic', 'remarks', 'signatures', 'footer']), signatures, footerText };
  return { name: 'Marks report', title: 'Report Card', blocks: on(['schoolHeader', 'studentDetails', 'marksTable', 'partColumns', 'gradeKey', 'attendance', 'coScholastic', 'remarks', 'outcome', 'signatures', 'footer']), signatures, footerText };
}
