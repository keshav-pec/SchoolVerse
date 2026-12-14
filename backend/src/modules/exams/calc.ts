import type { ExamGradeScaleDTO, ExamPartDTO, ExamRulesContent, ExamSimulationStepDTO, ExamSubjectResultDTO, ExamSubjectRulesDTO } from '@shared';

/**
 * The exam calculator. Marks are whole hundredths (64.5 → 6450) and every sum is an exact fraction (bigint), so the same inputs always give
 * the same answer and 79.995 never becomes 80 by accident. Rounding happens once, half-up, at the step the rules choose: by default only
 * when the number is shown. A blank is never a zero.
 */

// ───────────────────────────────────────────────────────────── exact fractions

export interface Frac {
  n: bigint;
  d: bigint;
}

const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x || 1n;
};

export function frac(n: bigint | number, d: bigint | number = 1n): Frac {
  let nn = BigInt(n);
  let dd = BigInt(d);
  if (dd === 0n) throw new Error('Division by zero');
  if (dd < 0n) [nn, dd] = [-nn, -dd];
  const g = gcd(nn, dd);
  return { n: nn / g, d: dd / g };
}

export const add = (a: Frac, b: Frac) => frac(a.n * b.d + b.n * a.d, a.d * b.d);
export const mul = (a: Frac, b: Frac) => frac(a.n * b.n, a.d * b.d);
export const div = (a: Frac, b: Frac) => frac(a.n * b.d, a.d * b.n);
export const cmp = (a: Frac, b: Frac) => {
  const l = a.n * b.d;
  const r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
};
export const ZERO = frac(0);

/** Hundredths (an integer) as a fraction of whole marks. */
export const fromHundredths = (h: number) => frac(h, 100);
/** A rules number with at most two decimals (already checked) as whole hundredths. */
export const hundredths = (v: number) => Math.round(v * 100);

/** Half-up to `decimals` places, as text without trailing zeros past what is asked ("82", "82.4", "80.00" with 2). */
export function roundText(f: Frac, decimals: number, keepZeros = false): string {
  const scale = 10n ** BigInt(decimals);
  const negative = f.n < 0n;
  const n = negative ? -f.n : f.n;
  const q = (2n * n * scale + f.d) / (2n * f.d);
  const whole = q / scale;
  let rest = decimals > 0 ? (q % scale).toString().padStart(decimals, '0') : '';
  if (!keepZeros) rest = rest.replace(/0+$/, '');
  return `${negative && q !== 0n ? '-' : ''}${whole}${rest ? `.${rest}` : ''}`;
}

/** Half-up to `decimals` places, as a fraction (for "round before grading"). */
export function roundFrac(f: Frac, decimals: number): Frac {
  const scale = 10n ** BigInt(decimals);
  const q = (2n * f.n * scale + f.d) / (2n * f.d);
  return frac(q, scale);
}

/** Marks for people: 6450 → "64.5", 8000 → "80". */
export const marksText = (h: number) => roundText(fromHundredths(h), 2);

// ───────────────────────────────────────────────────────────── cells

/** What one cell of a marks sheet holds. Blank is "not entered": it blocks the result and is never counted as 0. */
export type CellStatus = 'MARKS' | 'BLANK' | 'AB' | 'EX' | 'LT' | 'NA' | 'LEVEL' | 'TEXT';
export interface Cell {
  status: CellStatus;
  /** MARKS: whole hundredths. */
  value?: number;
  /** LEVEL: the level or grade code. */
  code?: string;
}

/** Reads what someone typed in Try It: "64.5", "0", "AB", "EX", "LT", a level code or "" for blank. */
export function parseCell(part: ExamPartDTO, raw: string | undefined): Cell {
  const text = (raw ?? '').trim();
  if (text === '') return { status: 'BLANK' };
  const upper = text.toUpperCase();
  if (upper === 'AB' || upper === 'EX' || upper === 'LT' || upper === 'NA') return { status: upper };
  if (part.kind === 'MARKS') {
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return { status: 'BLANK' };
    return { status: 'MARKS', value: Math.round(Number(text) * 100) };
  }
  if (part.kind === 'COMMENT') return { status: 'TEXT' };
  return { status: 'LEVEL', code: upper };
}

// ───────────────────────────────────────────────────────────── one subject

export type CalcSettings = Pick<ExamRulesContent, 'absentRule' | 'roundingRule' | 'displayDecimals'>;

/** The band for an exact percent: the highest band whose "from" the percent reaches. 90.5 between 81–90 and 91–100 takes the lower band. */
export function gradeFor(scale: ExamGradeScaleDTO | null, percent: Frac): string | null {
  if (!scale) return null;
  const bands = [...scale.bands].sort((a, b) => hundredths(b.from) - hundredths(a.from));
  for (const band of bands) if (cmp(percent, fromHundredths(hundredths(band.from))) >= 0) return band.code;
  return null;
}

/**
 * Parts → subject total → pass checks → grade. Every step is written down in plain words, so a teacher or parent can follow it.
 *   - a blank (or "will take later") part makes the subject Incomplete: no percentage is made up
 *   - Absent follows the rules: Incomplete by default, or zero with the reason
 *   - Exempt leaves the part out and the total shrinks (50/80 + Exempt 20 = 62.5% of 80)
 *   - a part's own pass mark is checked as well as the subject's: passing the total never hides failing a part
 */
export function subjectResult(subject: ExamSubjectRulesDTO, settings: CalcSettings, scale: ExamGradeScaleDTO | null, cells: Record<string, Cell>, extra: SubjectExtra = {}): ExamSubjectResultDTO {
  return subjectExact(subject, settings, scale, cells, extra).dto;
}

/** Part 5 additions to one subject: approved grace (whole hundredths, added to the total) and the supplementary cap. */
export interface SubjectExtra {
  grace?: number;
  /** A supplementary attempt counts and the rules cap it: the percent is never shown above this. */
  capPercent?: number | null;
}

export interface SubjectExact {
  dto: ExamSubjectResultDTO;
  /** Exact numbers for the exam total; null when there is no percentage. */
  total: Frac | null;
  outOf: Frac | null;
  percent: Frac | null;
}

export function subjectExact(subject: ExamSubjectRulesDTO, settings: CalcSettings, scale: ExamGradeScaleDTO | null, cells: Record<string, Cell>, extra: SubjectExtra = {}): SubjectExact {
  const steps: ExamSimulationStepDTO[] = [];
  const reasons: string[] = [];
  const dec = settings.displayDecimals;
  const none = (state: ExamSubjectResultDTO['state'], outcome: ExamSubjectResultDTO['outcome']): SubjectExact => ({ dto: { state, total: null, outOf: null, percent: null, grade: null, outcome, reasons, steps }, total: null, outOf: null, percent: null });

  if (subject.parts.some((p) => cells[p.key]?.status === 'NA')) {
    reasons.push('Not taking this subject.');
    steps.push({ label: 'Not taking', detail: 'The student does not study this subject, so there is nothing to work out. It is not a zero.' });
    return none('NOT_APPLICABLE', 'NOT_APPLICABLE');
  }

  // 1. Every part: a mark, a status or a level.
  const counted: { part: ExamPartDTO; value: number }[] = [];
  let missing = false;
  for (const part of subject.parts) {
    const cell = cells[part.key] ?? { status: 'BLANK' };
    if (part.kind !== 'MARKS') {
      if (cell.status === 'BLANK' && part.kind !== 'COMMENT') {
        missing = true;
        reasons.push(`${part.name} is not entered yet.`);
        steps.push({ label: part.name, detail: 'Not entered yet. The result waits for it.' });
      } else if (cell.status === 'EX') steps.push({ label: part.name, detail: 'Exempt: left out.' });
      else if (cell.status === 'AB') {
        missing = true;
        reasons.push(`Absent for ${part.name}.`);
        steps.push({ label: part.name, detail: 'Absent. A level cannot be given, so the result is incomplete.' });
      } else steps.push({ label: part.name, detail: part.kind === 'COMMENT' ? 'Comment (not counted in any total).' : `Level ${cell.code ?? '–'} (not counted in the percentage).` });
      continue;
    }
    const max = hundredths(part.maxMarks ?? 0);
    if (cell.status === 'MARKS') {
      counted.push({ part, value: cell.value ?? 0 });
      steps.push({ label: part.name, detail: `${marksText(cell.value ?? 0)} out of ${marksText(max)}${part.countsInTotal ? '' : ' (not counted in the total)'}.` });
    } else if (cell.status === 'AB' && settings.absentRule === 'ZERO') {
      counted.push({ part, value: 0 });
      reasons.push(`Absent for ${part.name}: counted as zero, as the rules say.`);
      steps.push({ label: part.name, detail: `Absent. The rules count this as 0 out of ${marksText(max)}.` });
    } else if (cell.status === 'EX') {
      steps.push({ label: part.name, detail: `Exempt: left out, so the total is out of less.` });
      reasons.push(`Exempt from ${part.name}.`);
    } else {
      missing = true;
      const why = cell.status === 'AB' ? `Absent for ${part.name}: the result waits until it is taken.` : cell.status === 'LT' ? `${part.name} will be taken later.` : `${part.name} is not entered yet.`;
      reasons.push(why);
      steps.push({ label: part.name, detail: `${why} A blank is never counted as zero.` });
    }
  }
  if (missing) {
    steps.push({ label: 'Result', detail: 'Incomplete. No percentage is worked out until every part has a mark or a status.' });
    return none('INCOMPLETE', 'INCOMPLETE');
  }

  const inTotal = counted.filter((c) => c.part.countsInTotal);
  if (!subject.parts.some((p) => p.kind === 'MARKS')) {
    steps.push({ label: 'Result', detail: 'Grades only: no marks, no percentage.' });
    return none('GRADES', 'NOT_APPLICABLE');
  }
  if (inTotal.length === 0) {
    reasons.push('Exempt from every part.');
    steps.push({ label: 'Result', detail: 'Exempt from every part, so there is no percentage.' });
    return none('RESULT', 'NOT_APPLICABLE');
  }

  // 2. The subject total, exactly.
  let total: Frac;
  let outOf: Frac;
  if (subject.weighting === 'WEIGHTED') {
    const weightSum = inTotal.reduce((s, c) => s + hundredths(c.part.weight ?? 0), 0);
    total = inTotal.reduce((s, c) => add(s, mul(frac(c.value, hundredths(c.part.maxMarks ?? 1)), frac(hundredths(c.part.weight ?? 0), 100))), ZERO);
    outOf = frac(weightSum, 100);
    steps.push({ label: 'Total', detail: `${inTotal.map((c) => `${marksText(c.value)}/${marksText(hundredths(c.part.maxMarks ?? 0))} worth ${marksText(hundredths(c.part.weight ?? 0))}`).join(' + ')} = ${roundText(total, 4)} out of ${roundText(outOf, 2)}.` });
  } else {
    const sum = inTotal.reduce((s, c) => s + c.value, 0);
    const max = inTotal.reduce((s, c) => s + hundredths(c.part.maxMarks ?? 0), 0);
    total = fromHundredths(sum);
    outOf = fromHundredths(max);
    steps.push({ label: 'Total', detail: `${inTotal.map((c) => marksText(c.value)).join(' + ')} = ${marksText(sum)} out of ${marksText(max)}.` });
  }

  // 2a. Approved grace is added to the total (never above the maximum); the raw marks stay as they are.
  if (extra.grace && extra.grace > 0) {
    const before = total;
    const raised = add(total, fromHundredths(extra.grace));
    total = cmp(raised, outOf) > 0 ? outOf : raised;
    reasons.push(`Includes ${marksText(extra.grace)} grace ${extra.grace === 100 ? 'mark' : 'marks'}.`);
    steps.push({ label: 'Grace', detail: `${roundText(before, 2)} + ${marksText(extra.grace)} grace = ${roundText(total, 2)} out of ${roundText(outOf, 2)}. The marks on the sheet do not change.` });
  }
  if (cmp(outOf, ZERO) <= 0) {
    steps.push({ label: 'Result', detail: 'Nothing is counted in the total, so there is no percentage.' });
    return none('RESULT', 'NOT_APPLICABLE');
  }
  let percent = mul(div(total, outOf), frac(100));

  // 2b. A supplementary attempt may be capped by the rules.
  if (extra.capPercent !== undefined && extra.capPercent !== null) {
    const cap = fromHundredths(hundredths(extra.capPercent));
    if (cmp(percent, cap) > 0) {
      steps.push({ label: 'Supplementary cap', detail: `${roundText(percent, dec, true)}% is more than the ${marksText(hundredths(extra.capPercent))}% the rules allow for a supplementary attempt, so ${marksText(hundredths(extra.capPercent))}% is used.` });
      reasons.push(`Supplementary attempt capped at ${marksText(hundredths(extra.capPercent))}%.`);
      percent = cap;
      total = mul(div(cap, frac(100)), outOf);
    }
  }
  steps.push({ label: 'Percentage', detail: `${roundText(percent, 4)}% exactly, shown as ${roundText(percent, dec, true)}%.` });

  // 3. Rounding, only where the rules say.
  let judged = percent;
  if (settings.roundingRule === 'BEFORE_GRADING') {
    judged = roundFrac(percent, dec);
    steps.push({ label: 'Rounding', detail: `The rules round before grading: ${roundText(judged, dec, true)}% is used for the grade and the pass mark.` });
  } else steps.push({ label: 'Rounding', detail: 'The rules round only for showing: the exact percentage is used for the grade and the pass mark.' });

  // 4. Pass checks: each part's own pass mark, then the subject's.
  let met = true;
  for (const c of counted) {
    if (c.part.passMarks === null) continue;
    const pass = hundredths(c.part.passMarks);
    if (c.value < pass) {
      met = false;
      reasons.push(`${c.part.name} ${marksText(c.value)} of ${marksText(hundredths(c.part.maxMarks ?? 0))} is below its pass mark of ${marksText(pass)}.`);
      steps.push({ label: `${c.part.name} pass mark`, detail: `Needs ${marksText(pass)}, has ${marksText(c.value)}: not met, whatever the total.` });
    } else steps.push({ label: `${c.part.name} pass mark`, detail: `Needs ${marksText(pass)}, has ${marksText(c.value)}: met.` });
  }
  if (subject.passPercent !== null) {
    const line = fromHundredths(hundredths(subject.passPercent));
    if (cmp(judged, line) < 0) {
      met = false;
      reasons.push(`${roundText(percent, dec, true)}% is below the subject pass mark of ${marksText(hundredths(subject.passPercent))}%.`);
      steps.push({ label: 'Subject pass mark', detail: `Needs ${marksText(hundredths(subject.passPercent))}%: not met.` });
    } else steps.push({ label: 'Subject pass mark', detail: `Needs ${marksText(hundredths(subject.passPercent))}%: met.` });
  }

  // 5. Grade.
  const grade = gradeFor(scale, judged);
  if (scale) steps.push({ label: 'Grade', detail: grade ? `${grade} (from the ${scale.name} bands, using ${settings.roundingRule === 'BEFORE_GRADING' ? 'the rounded' : 'the exact'} percentage).` : 'No band covers this percentage.' });

  return {
    dto: { state: 'RESULT', total: roundText(total, dec), outOf: roundText(outOf, 2), percent: roundText(percent, dec, true), grade, outcome: met ? 'PASS' : 'NOT_MET', reasons, steps },
    total,
    outOf,
    percent,
  };
}

// ───────────────────────────────────────────────────────────── one exam, and the year

/** "n/d", to keep an exact number in the database without rounding it. */
export const fracText = (f: Frac) => `${f.n}/${f.d}`;
export function parseFrac(text: string | null | undefined): Frac | null {
  const m = /^(-?\d+)\/(\d+)$/.exec(text ?? '');
  return m ? frac(BigInt(m[1]!), BigInt(m[2]!)) : null;
}

export interface ExamTotalInput {
  name: string;
  inTotal: boolean;
  result: SubjectExact;
}

export interface ExamTotal {
  total: Frac | null;
  outOf: Frac | null;
  percent: Frac | null;
  grade: string | null;
  outcome: 'PASS' | 'NOT_MET' | 'INCOMPLETE' | 'NOT_APPLICABLE';
  reasons: string[];
}

/**
 * The exam's total over the subjects counted in it (each out of its own maximum), and the overall outcome: Incomplete when any subject is
 * incomplete (no made-up percentage), Not met when any subject is not met, otherwise Pass. Grades-only exams have no percentage.
 */
export function examTotal(subjects: ExamTotalInput[], settings: CalcSettings, scale: ExamGradeScaleDTO | null): ExamTotal {
  const reasons: string[] = [];
  const incomplete = subjects.filter((s) => s.result.dto.outcome === 'INCOMPLETE');
  const notMet = subjects.filter((s) => s.result.dto.outcome === 'NOT_MET');
  for (const s of incomplete) reasons.push(`${s.name}: ${s.result.dto.reasons[0] ?? 'not complete yet.'}`);
  for (const s of notMet) reasons.push(`${s.name}: ${s.result.dto.reasons[0] ?? 'pass mark not met.'}`);
  const outcome: ExamTotal['outcome'] = incomplete.length ? 'INCOMPLETE' : notMet.length ? 'NOT_MET' : subjects.some((s) => s.result.dto.outcome === 'PASS') ? 'PASS' : 'NOT_APPLICABLE';
  const counted = subjects.filter((s) => s.inTotal && s.result.total && s.result.outOf);
  if (incomplete.some((s) => s.inTotal) || counted.length === 0) return { total: null, outOf: null, percent: null, grade: null, outcome, reasons };
  const total = counted.reduce((sum, s) => add(sum, s.result.total!), ZERO);
  const outOf = counted.reduce((sum, s) => add(sum, s.result.outOf!), ZERO);
  if (cmp(outOf, ZERO) <= 0) return { total: null, outOf: null, percent: null, grade: null, outcome, reasons };
  const percent = mul(div(total, outOf), frac(100));
  const judged = settings.roundingRule === 'BEFORE_GRADING' ? roundFrac(percent, settings.displayDecimals) : percent;
  return { total, outOf, percent, grade: gradeFor(scale, judged), outcome, reasons };
}

/**
 * The year from its parts ("How exams add up": Term 1 = 40, Term 2 = 60): Σ weight × percent ÷ Σ weight, exactly. Term 1 80% × 40 +
 * Term 2 90% × 60 = 86%. Null when a part has no percentage yet: the year is never made up from what is there.
 */
export function combineYear(parts: { weight: number; percent: Frac | null }[]): Frac | null {
  if (parts.length === 0 || parts.some((p) => p.percent === null)) return null;
  const weights = parts.reduce((s, p) => s + hundredths(p.weight), 0);
  if (weights <= 0) return null;
  const sum = parts.reduce((s, p) => add(s, mul(p.percent!, fromHundredths(hundredths(p.weight)))), ZERO);
  return div(sum, fromHundredths(weights));
}
