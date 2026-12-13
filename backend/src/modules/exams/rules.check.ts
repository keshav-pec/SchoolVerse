import type { ExamRuleProblemCode, ExamRuleProblemDTO, ExamRulesContent } from '@shared';
import { hundredths } from './calc';

/**
 * Exam Rules are checked before they are used: weights add up to exactly 100 (99.99 and 101 are refused), grade bands have no gaps or
 * overlaps, grade codes are not repeated, and a subject with no marks cannot have a percentage. ERRORs stop approval; WARNINGs are shown.
 *
 * `known` is what the campus really has: its classes this session and, for each class, the subjects it teaches (Module 2).
 */
export interface RulesFacts {
  classIds: Set<string>;
  subjectsOfClass: Map<string, Set<string>>;
  classNames: Map<string, string>;
  subjectNames: Map<string, string>;
}

const fmt = (h: number) => (h % 100 === 0 ? String(h / 100) : (h / 100).toFixed(2).replace(/0$/, ''));

export function checkRules(content: ExamRulesContent, facts: RulesFacts): ExamRuleProblemDTO[] {
  const problems: ExamRuleProblemDTO[] = [];
  const add = (code: ExamRuleProblemCode, path: string, message: string, severity: 'ERROR' | 'WARNING' = 'ERROR') => problems.push({ code, severity, path, message });
  const gradeKeys = new Set(content.gradeScales.map((s) => s.key));
  const levelKeys = new Set(content.levelScales.map((s) => s.key));

  // Scales.
  const keyTwice = (keys: string[], path: string) => {
    const seen = new Set<string>();
    for (const k of keys) {
      if (seen.has(k)) add('SCALE_KEY_TWICE', path, `Two scales share the code ${k}. Give each one its own code.`);
      seen.add(k);
    }
  };
  keyTwice(content.gradeScales.map((s) => s.key), 'gradeScales');
  keyTwice(content.levelScales.map((s) => s.key), 'levelScales');
  content.gradeScales.forEach((scale, si) => {
    const path = `gradeScales.${si}.bands`;
    const codes = new Set<string>();
    for (const band of scale.bands) {
      const code = band.code.toUpperCase();
      if (codes.has(code)) add('GRADE_CODE_TWICE', path, `${scale.name}: the grade ${band.code} is listed twice.`);
      codes.add(code);
      if (hundredths(band.from) > hundredths(band.to)) add('BAND_ORDER', path, `${scale.name}: ${band.code} starts at ${band.from} but ends at ${band.to}. "From" must be the smaller number.`);
    }
    const bands = [...scale.bands].sort((a, b) => hundredths(a.from) - hundredths(b.from));
    if (bands.length === 0) return;
    if (hundredths(bands[0]!.from) !== 0) add('BAND_START', path, `${scale.name}: the lowest grade (${bands[0]!.code}) must start at 0, so every percentage gets a grade.`);
    if (hundredths(bands.at(-1)!.to) !== 10_000) add('BAND_END', path, `${scale.name}: the top grade (${bands.at(-1)!.code}) must go up to 100.`);
    for (let i = 1; i < bands.length; i += 1) {
      const below = bands[i - 1]!;
      const band = bands[i]!;
      const gap = hundredths(band.from) - hundredths(below.to);
      if (gap <= 0) add('BAND_OVERLAP', path, `${scale.name}: ${below.code} (${below.from}–${below.to}) and ${band.code} (${band.from}–${band.to}) overlap. A percentage can only have one grade.`);
      else if (gap > 100) add('BAND_GAP', path, `${scale.name}: nothing covers ${fmt(hundredths(below.to))} to ${fmt(hundredths(band.from))}, between ${below.code} and ${band.code}. Start ${band.code} at ${fmt(hundredths(below.to) + 1)} or end ${below.code} higher.`);
    }
  });
  content.levelScales.forEach((scale, si) => {
    const codes = new Set<string>();
    for (const level of scale.levels) {
      if (codes.has(level.code.toUpperCase())) add('LEVEL_CODE_TWICE', `levelScales.${si}.levels`, `${scale.name}: the level ${level.code} is listed twice.`);
      codes.add(level.code.toUpperCase());
    }
  });

  // Classes.
  const classSeen = new Map<string, number>();
  content.classes.forEach((group, gi) => {
    const gp = `classes.${gi}`;
    const groupName = group.classOfferingIds.map((id) => facts.classNames.get(id) ?? 'a class').join(', ') || `Group ${gi + 1}`;
    if (group.classOfferingIds.length === 0) add('NO_CLASSES', `${gp}.classOfferingIds`, `Group ${gi + 1} has no classes. Choose the classes these rules are for.`);
    for (const id of group.classOfferingIds) {
      if (!facts.classIds.has(id)) add('UNKNOWN_CLASS', `${gp}.classOfferingIds`, 'One of these classes is not taught at this campus in this session. Remove it.');
      else if (classSeen.has(id)) add('CLASS_TWICE', `${gp}.classOfferingIds`, `${facts.classNames.get(id)} is in two groups. A class can follow only one set of rules.`);
      classSeen.set(id, gi);
    }
    if (group.gradeScaleKey && !gradeKeys.has(group.gradeScaleKey)) add('MISSING_SCALE', `${gp}.gradeScaleKey`, `${groupName}: the grade scale ${group.gradeScaleKey} does not exist.`);
    if (group.subjects.length === 0) add('NO_SUBJECTS', `${gp}.subjects`, `${groupName}: add the subjects these classes are examined in.`);

    // How exams add up.
    if (group.combine.length > 0) {
      const sum = group.combine.reduce((s, c) => s + hundredths(c.weight), 0);
      if (sum !== 10_000) add('COMBINE_WEIGHTS', `${gp}.combine`, `${groupName}: the exams add up to ${fmt(sum)}, not 100. Change the weights so they add up to exactly 100.`);
      const keys = new Set<string>();
      for (const c of group.combine) {
        if (keys.has(c.key)) add('COMBINE_KEY_TWICE', `${gp}.combine`, `${groupName}: ${c.key} is listed twice in How Exams Add Up.`);
        keys.add(c.key);
      }
    }
    if (group.coScholastic.areas.length > 0 && (!group.coScholastic.levelScaleKey || !levelKeys.has(group.coScholastic.levelScaleKey))) add('MISSING_SCALE', `${gp}.coScholastic`, `${groupName}: choose the levels used for the co-scholastic areas.`);

    const subjectSeen = new Set<string>();
    group.subjects.forEach((subject, si) => {
      const sp = `${gp}.subjects.${si}`;
      const name = facts.subjectNames.get(subject.subjectId) ?? 'A subject';
      if (subjectSeen.has(subject.subjectId)) add('SUBJECT_TWICE', sp, `${groupName}: ${name} is listed twice.`);
      subjectSeen.add(subject.subjectId);
      const notOffered = group.classOfferingIds.filter((id) => facts.classIds.has(id) && !facts.subjectsOfClass.get(id)?.has(subject.subjectId));
      if (notOffered.length > 0 && notOffered.length === group.classOfferingIds.length) add('SUBJECT_NOT_OFFERED', sp, `${name} is not taught in ${notOffered.map((id) => facts.classNames.get(id)).join(', ')}. It will be left out of their exams.`, 'WARNING');
      if (subject.parts.length === 0) {
        add('NO_PARTS', `${sp}.parts`, `${groupName} · ${name}: add at least one part (for example Written out of 80).`);
        return;
      }
      const partKeys = new Set<string>();
      const markParts = subject.parts.filter((p) => p.kind === 'MARKS');
      for (const part of subject.parts) {
        if (partKeys.has(part.key)) add('PART_KEY_TWICE', `${sp}.parts`, `${name}: two parts share the code ${part.key}.`);
        partKeys.add(part.key);
        if (part.kind === 'MARKS') {
          if (part.maxMarks === null) add('MISSING_MAX', `${sp}.parts`, `${name} · ${part.name}: enter the maximum marks.`);
          else if (part.passMarks !== null && hundredths(part.passMarks) > hundredths(part.maxMarks)) add('PASS_OVER_MAX', `${sp}.parts`, `${name} · ${part.name}: the pass mark (${part.passMarks}) is more than the maximum (${part.maxMarks}).`);
        }
        if ((part.kind === 'GRADE' || part.kind === 'RUBRIC') && (!part.levelScaleKey || !levelKeys.has(part.levelScaleKey))) add('MISSING_SCALE', `${sp}.parts`, `${name} · ${part.name}: choose the levels for this part.`);
      }
      if (markParts.length === 0 && (subject.passPercent !== null || subject.inTotal)) {
        add('NO_PERCENT_FOR_GRADES', sp, `${groupName} · ${name} has no marks, only grades or comments, so it cannot have a pass percentage or count in the total. Turn those off.`);
      }
      if (subject.weighting === 'WEIGHTED') {
        const counted = markParts.filter((p) => p.countsInTotal);
        const sum = counted.reduce((s, p) => s + hundredths(p.weight ?? 0), 0);
        if (sum !== 10_000) add('PART_WEIGHTS', `${sp}.parts`, `${groupName} · ${name}: the parts are worth ${fmt(sum)} in all, not 100. Change the weights so they add up to exactly 100.`);
      }
    });
  });

  if (content.grace.allowed && (content.grace.capPerSubject === null || hundredths(content.grace.capPerSubject) <= 0)) add('GRACE_CAP', 'grace.capPerSubject', 'Grace marks are on: set the most marks a subject can get as grace.');
  return problems;
}

export const hasErrors = (problems: ExamRuleProblemDTO[]) => problems.some((p) => p.severity === 'ERROR');
