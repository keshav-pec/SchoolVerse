import type { ExamGradeScaleDTO, ExamPartDTO, ExamSubjectRulesDTO } from '@shared';
import { describe, expect, it } from 'vitest';
import { combineYear, examTotal, frac, roundText, subjectExact, subjectResult, type CalcSettings, type Cell } from '../src/modules/exams/calc';

/** Module 10, Part 5 — the golden sums from the exams PRD, worked out with exact fractions (no database needed). */

const part = (key: string, maxMarks: number | null, over: Partial<ExamPartDTO> = {}): ExamPartDTO => ({ key, name: key === 'W' ? 'Written' : key === 'INT' ? 'Internal' : key, kind: 'MARKS', maxMarks, weight: null, countsInTotal: true, passMarks: null, needsSitting: key === 'W', levelScaleKey: null, criteria: [], maxLength: null, ...over });
const subject = (parts: ExamPartDTO[], over: Partial<ExamSubjectRulesDTO> = {}): ExamSubjectRulesDTO => ({ subjectId: 'maths', weighting: 'RAW', passPercent: 33, inTotal: true, parts, ...over });
const SETTINGS: CalcSettings = { absentRule: 'INCOMPLETE', roundingRule: 'DISPLAY_ONLY', displayDecimals: 2 };
const SCALE: ExamGradeScaleDTO = { key: 'G', name: 'Grades', bands: [{ code: 'A', label: 'A', from: 80, to: 100 }, { code: 'B', label: 'B', from: 60, to: 79.99 }, { code: 'C', label: 'C', from: 0, to: 59.99 }] };
const marks = (h: number): Cell => ({ status: 'MARKS', value: h * 100 });
const W80_INT20 = subject([part('W', 80), part('INT', 20)]);

describe('Golden sums (exams PRD)', () => {
  it('EXM-CALC-01: 64/80 + 18/20 = 82/100 = 82%', () => {
    const r = subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(64), INT: marks(18) });
    expect(r).toMatchObject({ state: 'RESULT', total: '82', outOf: '100', percent: '82.00', grade: 'A', outcome: 'PASS' });
    expect(r.steps.find((s) => s.label === 'Total')!.detail).toBe('64 + 18 = 82 out of 100.');
  });

  it('EXM-CALC-02: weighted — 18/25 worth 20 + 68/80 worth 80 = 82.4', () => {
    const weighted = subject([part('INT', 25, { weight: 20 }), part('W', 80, { weight: 80 })], { weighting: 'WEIGHTED' });
    const r = subjectExact(weighted, SETTINGS, SCALE, { INT: marks(18), W: marks(68) });
    expect(roundText(r.total!, 4)).toBe('82.4');
    expect(r.dto).toMatchObject({ percent: '82.40', grade: 'A' });
  });

  it('EXM-CALC-03: the year — Term 1 80% × 40 + Term 2 90% × 60 = 86%, and nothing is made up while a term is missing', () => {
    expect(roundText(combineYear([{ weight: 40, percent: frac(80) }, { weight: 60, percent: frac(90) }])!, 4)).toBe('86');
    expect(combineYear([{ weight: 40, percent: frac(80) }, { weight: 60, percent: null }])).toBeNull();
  });

  it('EXM-CALC-04: 0 is a mark — 0/20 + 50/80 = 50/100', () => {
    expect(subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(50), INT: marks(0) })).toMatchObject({ total: '50', outOf: '100', percent: '50.00', outcome: 'PASS' });
  });

  it('EXM-CALC-05: 50/80 + blank = Incomplete, never a zero', () => {
    const r = subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(50), INT: { status: 'BLANK' } });
    expect(r).toMatchObject({ state: 'INCOMPLETE', outcome: 'INCOMPLETE', percent: null, total: null });
    expect(r.reasons).toEqual(['Internal is not entered yet.']);
  });

  it('EXM-CALC-06: 50/80 + Exempt from the 20 = 62.5% of 80', () => {
    const r = subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(50), INT: { status: 'EX' } });
    expect(r).toMatchObject({ total: '50', outOf: '80', percent: '62.50', grade: 'B' });
    expect(r.reasons).toContain('Exempt from Internal.');
  });

  it('EXM-CALC-07: Absent counted as zero (when the rules say so) = 50/100 with the reason; by default Absent is Incomplete', () => {
    const zero = subjectResult(W80_INT20, { ...SETTINGS, absentRule: 'ZERO' }, SCALE, { W: marks(50), INT: { status: 'AB' } });
    expect(zero).toMatchObject({ total: '50', outOf: '100', percent: '50.00' });
    expect(zero.reasons).toContain('Absent for Internal: counted as zero, as the rules say.');
    expect(subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(50), INT: { status: 'AB' } }).outcome).toBe('INCOMPLETE');
  });

  it('EXM-CALC-08: theory 30/70 under its own pass mark of 35 is Not met, even though 60/100 passes the subject', () => {
    const r = subjectResult(subject([part('TH', 70, { name: 'Theory', passMarks: 35 }), part('PR', 30, { name: 'Practical' })]), SETTINGS, SCALE, { TH: marks(30), PR: marks(30) });
    expect(r).toMatchObject({ percent: '60.00', outcome: 'NOT_MET' });
    expect(r.reasons).toEqual(['Theory 30 of 70 is below its pass mark of 35.']);
  });

  it('EXM-CALC-09: 79.995% shows as 80.00 but the grade stays below 80; rounding before grading changes that', () => {
    const big = subject([part('W', 200)]);
    const shown = subjectResult(big, SETTINGS, SCALE, { W: { status: 'MARKS', value: 15999 } });
    expect(shown).toMatchObject({ percent: '80.00', grade: 'B' });
    expect(subjectResult(big, { ...SETTINGS, roundingRule: 'BEFORE_GRADING' }, SCALE, { W: { status: 'MARKS', value: 15999 } }).grade).toBe('A');
  });

  it('EXM-CALC-10: exempt from everything = no percentage (not 0%, not 100%)', () => {
    expect(subjectResult(W80_INT20, SETTINGS, SCALE, { W: { status: 'EX' }, INT: { status: 'EX' } })).toMatchObject({ state: 'RESULT', percent: null, outcome: 'NOT_APPLICABLE', reasons: ['Exempt from Written.', 'Exempt from Internal.', 'Exempt from every part.'] });
  });

  it('EXM-CALC-11: a grade-only subject gives no percentage and stays out of the exam total', () => {
    const art = subject([part('ART', null, { kind: 'GRADE', name: 'Art', levelScaleKey: 'L' })], { subjectId: 'art', inTotal: false, passPercent: null });
    const artResult = subjectExact(art, SETTINGS, null, { ART: { status: 'LEVEL', code: 'B' } });
    expect(artResult.dto).toMatchObject({ state: 'GRADES', percent: null, outcome: 'NOT_APPLICABLE' });
    const maths = subjectExact(W80_INT20, SETTINGS, SCALE, { W: marks(64), INT: marks(18) });
    const total = examTotal([{ name: 'Mathematics', inTotal: true, result: maths }, { name: 'Art', inTotal: false, result: artResult }], SETTINGS, SCALE);
    expect({ total: roundText(total.total!, 2), outOf: roundText(total.outOf!, 2), percent: roundText(total.percent!, 2), grade: total.grade, outcome: total.outcome }).toEqual({ total: '82', outOf: '100', percent: '82', grade: 'A', outcome: 'PASS' });
  });

  it('the exam total adds each subject over its own maximum; one incomplete subject leaves no percentage', () => {
    const a = subjectExact(W80_INT20, SETTINGS, SCALE, { W: marks(64), INT: marks(18) });
    const b = subjectExact(subject([part('W', 50)], { subjectId: 'sci' }), SETTINGS, SCALE, { W: marks(20) });
    const both = examTotal([{ name: 'Mathematics', inTotal: true, result: a }, { name: 'Science', inTotal: true, result: b }], SETTINGS, SCALE);
    expect(roundText(both.percent!, 4)).toBe('68');
    const blank = subjectExact(subject([part('W', 50)], { subjectId: 'sci' }), SETTINGS, SCALE, {});
    const waiting = examTotal([{ name: 'Mathematics', inTotal: true, result: a }, { name: 'Science', inTotal: true, result: blank }], SETTINGS, SCALE);
    expect(waiting).toMatchObject({ percent: null, outcome: 'INCOMPLETE', reasons: ['Science: Written is not entered yet.'] });
  });

  it('grace is added to the total (never above the maximum) and a supplementary attempt is capped', () => {
    const graced = subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(28), INT: marks(3) }, { grace: 200 });
    expect(graced).toMatchObject({ total: '33', percent: '33.00', outcome: 'PASS' });
    expect(graced.reasons).toContain('Includes 2 grace marks.');
    expect(subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(80), INT: marks(19) }, { grace: 500 })).toMatchObject({ total: '100', percent: '100.00' });
    const capped = subjectResult(W80_INT20, SETTINGS, SCALE, { W: marks(70), INT: marks(18) }, { capPercent: 40 });
    expect(capped).toMatchObject({ percent: '40.00', total: '40', grade: 'C' });
    expect(capped.reasons).toContain('Supplementary attempt capped at 40%.');
  });
});
