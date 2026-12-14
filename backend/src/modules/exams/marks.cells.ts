import { type ExamCellDTO, type ExamLevelDTO, type ExamPartKind, type ExamSheetColumnDTO } from '@shared';
import { marksText } from './calc';
import type { StoredCell } from './models';

/**
 * What a teacher types in one cell, checked the same way for typing, paste and CSV import. Plain words for every refusal. Marks are text
 * ("64.5") turned into whole hundredths without floating point; 0 is a mark and "" is blank (not entered), never a zero.
 */

export interface SheetColumn {
  key: string;
  name: string;
  kind: ExamPartKind;
  maxMarks: number | null;
  countsInTotal: boolean;
  levels: ExamLevelDTO[];
  criteria: string[];
  maxLength: number | null;
  required: boolean;
  allowsCodes: boolean;
  private: boolean;
  sittingId: string | null;
  sittingDate: string | null;
}

export const columnDTO = (c: SheetColumn): ExamSheetColumnDTO => ({ ...c });

export interface CellInput {
  value: string;
  reason?: string | null;
  rubric?: Record<string, string> | null;
}

export type Parsed = { ok: true; cell: StoredCell } | { ok: false; message: string };

export const BLANK: StoredCell = { status: 'BLANK', value: null, code: null, rubric: null, text: null, privateText: null, reason: null };

/** A spreadsheet would run a cell that starts with one of these as a formula. */
export const UNSAFE_START = /^[=+\-@]/;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const plain = (text: string) => text.replace(CONTROL, '').trim();

const fail = (message: string): Parsed => ({ ok: false, message });
const cell = (over: Partial<StoredCell>): Parsed => ({ ok: true, cell: { ...BLANK, ...over } });

/** "64.5" → 6450, exactly. Null when it is not a plain number with at most `decimals` places. */
export function toHundredths(text: string): number | null {
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

const decimalsOf = (text: string) => (text.includes('.') ? text.split('.')[1]!.length : 0);
const levelList = (levels: ExamLevelDTO[]) => levels.map((l) => l.code).join(', ');

export function parseCell(column: SheetColumn, input: CellInput, markDecimals: number): Parsed {
  const raw = plain(input.value ?? '');
  if (column.private) {
    if (raw.length > (column.maxLength ?? 500)) return fail(`Keep it to ${column.maxLength ?? 500} characters (now ${raw.length}).`);
    return raw === '' ? cell({}) : cell({ status: 'TEXT', privateText: raw });
  }

  const upper = raw.toUpperCase();
  if (column.allowsCodes && (upper === 'AB' || upper === 'EX' || upper === 'LT')) {
    const reason = upper === 'EX' ? plain(input.reason ?? '') || null : null;
    return cell({ status: upper, reason });
  }
  if (column.allowsCodes && upper === 'NA') return fail('NA is set by SchoolVerse for students who do not study this subject. Type marks, AB, EX or LT.');
  const codes = column.allowsCodes ? ', or AB, EX or LT' : '';

  if (column.kind === 'RUBRIC') {
    const given = input.rubric && Object.keys(input.rubric).length ? input.rubric : null;
    const picked = given ?? (raw === '' ? null : Object.fromEntries(raw.split('/').map((c, i) => [column.criteria[i] ?? `#${i + 1}`, c.trim().toUpperCase()])));
    if (!picked) return cell({});
    if (!given && raw.split('/').length !== column.criteria.length) return fail(`Type a level for each of the ${column.criteria.length} points, like ${column.criteria.map(() => column.levels[0]?.code ?? 'A').join('/')}${codes}.`);
    const rubric: Record<string, string> = {};
    for (const [point, code] of Object.entries(picked)) {
      if (!column.criteria.includes(point)) return fail(`“${point}” is not one of the points checked.`);
      const c = String(code).trim().toUpperCase();
      if (c === '') continue;
      if (!column.levels.some((l) => l.code === c)) return fail(`Choose one of: ${levelList(column.levels)}.`);
      rubric[point] = c;
    }
    return Object.keys(rubric).length ? cell({ status: 'LEVEL', rubric }) : cell({});
  }

  if (raw === '') return cell({});

  if (column.kind === 'MARKS') {
    if (UNSAFE_START.test(raw)) return fail('Formulas and minus signs are not allowed. Type the marks as a number.');
    if (!/^\d+(\.\d+)?$/.test(raw)) return fail(`Type a number such as 64 or 64.5${codes}.`);
    if (decimalsOf(raw) > markDecimals) return fail(markDecimals === 0 ? 'Whole marks only.' : `Use at most ${markDecimals} decimal place${markDecimals === 1 ? '' : 's'}.`);
    const value = toHundredths(raw);
    if (value === null) return fail(`Type a number such as 64 or 64.5${codes}.`);
    const max = Math.round((column.maxMarks ?? 0) * 100);
    if (value > max) return fail(`${raw} is more than the maximum of ${marksText(max)}.`);
    return cell({ status: 'MARKS', value });
  }

  if (column.kind === 'GRADE') {
    if (!column.levels.some((l) => l.code === upper)) return fail(`Choose one of: ${levelList(column.levels)}${codes}.`);
    return cell({ status: 'LEVEL', code: upper });
  }

  // COMMENT and remarks: plain text, with a length limit.
  const max = column.maxLength ?? 300;
  if (raw.length > max) return fail(`Keep it to ${max} characters (now ${raw.length}).`);
  return cell({ status: 'TEXT', text: raw });
}

/** The cell as text, the way the teacher typed it. */
export function cellText(c: StoredCell | null): string {
  if (!c) return '';
  switch (c.status) {
    case 'MARKS':
      return marksText(c.value ?? 0);
    case 'AB':
    case 'EX':
    case 'LT':
      return c.status;
    case 'LEVEL':
      return c.rubric ? Object.values(c.rubric).join('/') : (c.code ?? '');
    case 'TEXT':
      return c.privateText ?? c.text ?? '';
    default:
      return '';
  }
}

const same = (a: StoredCell, b: StoredCell) =>
  a.status === b.status && a.value === b.value && a.code === b.code && JSON.stringify(a.rubric) === JSON.stringify(b.rubric) && a.text === b.text && a.privateText === b.privateText && (a.reason ?? null) === (b.reason ?? null);
export const sameCell = (a: StoredCell | null, b: StoredCell) => same(a ?? BLANK, b);

/** Does this cell count as filled in for Submit? A rubric needs every point; Exempt counts (its reason is checked separately). */
export function isFilled(column: SheetColumn, c: StoredCell | null): boolean {
  if (!c || c.status === 'BLANK') return false;
  if (column.kind === 'RUBRIC' && c.status === 'LEVEL') return column.criteria.every((p) => Boolean(c.rubric?.[p]));
  return true;
}

export const storedOf = (doc: StoredCell): StoredCell => ({ status: doc.status, value: doc.value ?? null, code: doc.code ?? null, rubric: doc.rubric ?? null, text: doc.text ?? null, privateText: doc.privateText ?? null, reason: doc.reason ?? null });

export function cellDTO(partKey: string, c: StoredCell | null, extra: { version: number; suggestion: 'AB' | null; returned: boolean; locked: boolean; updatedAt: Date | null; updatedBy: string | null; showReason: boolean }): ExamCellDTO {
  return {
    partKey,
    status: c?.status ?? 'BLANK',
    text: cellText(c),
    rubric: c?.rubric ?? null,
    reason: extra.showReason ? (c?.reason ?? null) : null,
    version: extra.version,
    suggestion: extra.suggestion,
    returned: extra.returned,
    locked: extra.locked,
    updatedAt: extra.updatedAt?.toISOString() ?? null,
    updatedBy: extra.updatedBy,
  };
}
