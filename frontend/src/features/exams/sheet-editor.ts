import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EXAM_CELL_CODES, EXAM_CELL_STATUS_LABELS, type ExamCellConflictDTO, type ExamCellDTO, type ExamCellSaveResultDTO, type ExamMarkSheetDTO, type ExamSheetColumnDTO } from '@shared';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { EX, examApi, type CellChange } from './api';

/**
 * Marks entry on the screen: what the teacher typed but the server has not saved yet, checked as it is typed and saved a moment later
 * (autosave). The server checks every cell again; these checks only stop a mark that can never be right from being sent at all.
 */

export const keyOf = (studentId: string, partKey: string) => `${studentId}|${partKey}`;
const splitKey = (key: string) => key.split('|') as [string, string];

const CODES: readonly string[] = EXAM_CELL_CODES;

/** Why this text cannot go in this cell, in words; null when it may be sent. "" is fine: it clears the cell back to "Not entered". */
export function checkCell(column: ExamSheetColumnDTO, raw: string, markDecimals: number): string | null {
  const text = raw.trim();
  if (text === '') return null;
  const upper = text.toUpperCase();
  const codes = column.allowsCodes ? ', or AB, EX or LT' : '';
  if (column.allowsCodes && CODES.includes(upper)) return null;
  if (column.kind === 'COMMENT') return column.maxLength !== null && raw.length > column.maxLength ? `Use at most ${column.maxLength} characters.` : null;
  if (column.kind === 'MARKS') {
    const max = column.maxMarks ?? 0;
    if (!/^\d+(\.\d+)?$/.test(text)) return `Type a number from 0 to ${max}${codes}.`;
    const decimals = text.split('.')[1]?.length ?? 0;
    if (decimals > markDecimals) return markDecimals === 0 ? 'Use whole marks only.' : `Use at most ${markDecimals} decimal place${markDecimals === 1 ? '' : 's'}.`;
    if (Number(text) > max) return `The most is ${max}.`;
    return null;
  }
  const levels = column.levels.map((l) => l.code.toUpperCase());
  const choose = `Choose one of: ${column.levels.map((l) => l.code).join(', ')}${codes}.`;
  if (column.kind === 'RUBRIC') {
    const parts = upper.split('/').map((p) => p.trim());
    if (parts.length !== column.criteria.length || parts.some((p) => !levels.includes(p))) return `Give a level for each of the ${column.criteria.length} points, e.g. ${column.criteria.map(() => column.levels[0]?.code ?? 'A').join('/')}.`;
    return null;
  }
  return levels.includes(upper) ? null : choose;
}

/** What the teacher typed, in the form the server keeps (codes and levels in capitals). */
export const tidy = (column: ExamSheetColumnDTO, raw: string) => (column.kind === 'COMMENT' ? raw : raw.trim().toUpperCase());

/** Status in words for what is in a cell now (typed or saved). */
export function statusWords(column: ExamSheetColumnDTO, value: string): string | null {
  const v = value.trim().toUpperCase();
  if (v === '') return column.required ? EXAM_CELL_STATUS_LABELS.BLANK : null;
  if (column.allowsCodes && (v === 'AB' || v === 'EX' || v === 'LT')) return EXAM_CELL_STATUS_LABELS[v];
  if (column.kind === 'GRADE') return column.levels.find((l) => l.code.toUpperCase() === v)?.label ?? null;
  return null;
}

export type SaveLine = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; at: string } | { kind: 'offline' } | { kind: 'conflict' } | { kind: 'invalid' } | { kind: 'error'; message: string };

export interface Edit {
  value: string;
  /** Why Exempt; undefined leaves the saved reason as it is. */
  reason?: string | null;
}

function mergeSaved(sheet: ExamMarkSheetDTO, res: ExamCellSaveResultDTO): ExamMarkSheetDTO {
  const byKey = new Map(res.cells.map((c) => [keyOf(c.studentId, c.cell.partKey), c.cell]));
  return {
    ...sheet,
    revision: res.revision,
    counts: res.counts,
    rows: sheet.rows.map((r) => {
      const cells = { ...r.cells };
      let touched = false;
      for (const key of Object.keys(cells)) {
        const cell = byKey.get(keyOf(r.studentId, key));
        if (cell) {
          // The save answer does not know which cells were sent back; keep what the sheet said.
          cells[key] = { ...cell, returned: cells[key]!.returned };
          touched = true;
        }
      }
      return touched ? { ...r, cells } : r;
    }),
  };
}

function replaceCell(sheet: ExamMarkSheetDTO, studentId: string, cell: ExamCellDTO): ExamMarkSheetDTO {
  return { ...sheet, rows: sheet.rows.map((r) => (r.studentId === studentId ? { ...r, cells: { ...r.cells, [cell.partKey]: { ...cell, returned: r.cells[cell.partKey]?.returned ?? false, locked: r.cells[cell.partKey]?.locked ?? false } } } : r)) };
}

/** Autosave for one marks sheet. Cells with a problem or a conflict wait until the teacher fixes them; the rest are saved together. */
export function useSheetEditor(sheet: ExamMarkSheetDTO | undefined, delay = 700) {
  const qc = useQueryClient();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [conflicts, setConflicts] = useState<Record<string, ExamCellConflictDTO>>({});
  const [line, setLine] = useState<SaveLine>({ kind: 'idle' });
  const [flushes, setFlushes] = useState(0);
  const state = useRef({ edits, errors, conflicts, sheet, busy: false });
  useLayoutEffect(() => {
    state.current = { ...state.current, edits, errors, conflicts, sheet };
  }, [edits, errors, conflicts, sheet]);

  const cellOf = useCallback((studentId: string, partKey: string) => state.current.sheet?.rows.find((r) => r.studentId === studentId)?.cells[partKey], []);
  const columnOf = useCallback((partKey: string) => state.current.sheet?.columns.find((c) => c.key === partKey), []);

  const flush = useCallback(async () => {
    const { sheet: s, busy } = state.current;
    if (!s || busy) return;
    const batch = Object.entries(state.current.edits).filter(([k]) => !state.current.errors[k] && !state.current.conflicts[k]);
    if (batch.length === 0) return;
    state.current.busy = true;
    setLine({ kind: 'saving' });
    const cells: CellChange[] = batch.map(([k, e]) => {
      const [studentId, partKey] = splitKey(k);
      return { studentId, partKey, version: cellOf(studentId, partKey)?.version ?? 0, value: e.value, ...(e.reason !== undefined ? { reason: e.reason } : {}) };
    });
    try {
      const res = await examApi.saveCells(s.sheetId, cells);
      qc.setQueryData<ExamMarkSheetDTO>([...EX, 'sheet', s.sheetId], (old) => (old ? mergeSaved(old, res) : old));
      setEdits((prev) => {
        const next = { ...prev };
        for (const [k, e] of batch) if (next[k] && next[k].value === e.value && next[k].reason === e.reason) delete next[k];
        return next;
      });
      setLine({ kind: 'saved', at: res.savedAt });
      // Submit's blockers and the inbox counts come from the server.
      void qc.invalidateQueries({ queryKey: [...EX, 'sheet', s.sheetId] });
      void qc.invalidateQueries({ queryKey: [...EX, 'inbox'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EXAM_CELL_CONFLICT') {
        const list = (err.details as { conflicts?: ExamCellConflictDTO[] } | undefined)?.conflicts ?? [];
        setConflicts((prev) => ({ ...prev, ...Object.fromEntries(list.map((c) => [keyOf(c.studentId, c.partKey), c])) }));
        setLine({ kind: 'conflict' });
      } else if (err instanceof ApiError && err.code === 'EXAM_CELL_INVALID') {
        const list = (err.details as { cells?: { studentId: string; partKey: string; message: string }[] } | undefined)?.cells ?? [];
        setErrors((prev) => ({ ...prev, ...Object.fromEntries(list.map((c) => [keyOf(c.studentId, c.partKey), c.message])) }));
        setLine({ kind: 'invalid' });
      } else if (err instanceof ApiError && err.code === 'NETWORK_ERROR') {
        setLine({ kind: 'offline' });
      } else {
        setLine({ kind: 'error', message: messageFor(err) });
        void qc.invalidateQueries({ queryKey: [...EX, 'sheet', s.sheetId] });
      }
    } finally {
      state.current.busy = false;
      setFlushes((n) => n + 1);
    }
  }, [cellOf, qc]);

  // Save a moment after the last change; try again after a while when the internet was down.
  useEffect(() => {
    const waiting = Object.keys(edits).some((k) => !errors[k] && !conflicts[k]);
    if (!waiting) return;
    const t = setTimeout(() => void flush(), line.kind === 'offline' ? 5000 : delay);
    return () => clearTimeout(t);
  }, [edits, errors, conflicts, flush, delay, line.kind, flushes]);

  /** A cell changed on the screen. Same as saved = nothing to save. */
  const edit = useCallback(
    (studentId: string, partKey: string, raw: string, reason?: string | null) => {
      const column = columnOf(partKey);
      const s = state.current.sheet;
      if (!column || !s) return;
      const k = keyOf(studentId, partKey);
      const value = tidy(column, raw);
      const problem = checkCell(column, value, s.markDecimals);
      setErrors((prev) => {
        const next = { ...prev };
        if (problem) next[k] = problem;
        else delete next[k];
        return next;
      });
      // Typing over a conflict means "use mine": build on their version from now on.
      const conflict = state.current.conflicts[k];
      if (conflict) {
        qc.setQueryData<ExamMarkSheetDTO>([...EX, 'sheet', s.sheetId], (old) => (old ? replaceCell(old, studentId, conflict.theirs) : old));
        setConflicts((prev) => {
          const next = { ...prev };
          delete next[k];
          return next;
        });
      }
      const saved = (conflict?.theirs ?? cellOf(studentId, partKey)) as ExamCellDTO | undefined;
      const same = (saved?.text ?? '') === value && (reason === undefined || (saved?.reason ?? null) === (reason || null));
      setEdits((prev) => {
        const next = { ...prev };
        if (same && !problem) delete next[k];
        else next[k] = { value, ...(reason !== undefined ? { reason: reason || null } : {}) };
        return next;
      });
    },
    [cellOf, columnOf, qc],
  );

  /** Keep the other person's value and drop mine. */
  const keepTheirs = useCallback(
    (key: string) => {
      const c = state.current.conflicts[key];
      const s = state.current.sheet;
      if (!c || !s) return;
      qc.setQueryData<ExamMarkSheetDTO>([...EX, 'sheet', s.sheetId], (old) => (old ? replaceCell(old, c.studentId, c.theirs) : old));
      setConflicts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setEdits((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    [qc],
  );

  /** Save my value over theirs, now that I have seen it. */
  const takeMine = useCallback(
    (key: string) => {
      const c = state.current.conflicts[key];
      const s = state.current.sheet;
      if (!c || !s) return;
      qc.setQueryData<ExamMarkSheetDTO>([...EX, 'sheet', s.sheetId], (old) => (old ? replaceCell(old, c.studentId, c.theirs) : old));
      setConflicts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    [qc],
  );

  /** Undo every change not saved yet (saved marks stay). */
  const undo = useCallback(() => {
    setEdits({});
    setErrors({});
    setConflicts({});
    setLine({ kind: 'idle' });
  }, []);

  const valueOf = (studentId: string, partKey: string) => edits[keyOf(studentId, partKey)]?.value ?? sheet?.rows.find((r) => r.studentId === studentId)?.cells[partKey]?.text ?? '';
  const unsaved = Object.keys(edits).length;
  return { edits, errors, conflicts, line, edit, keepTheirs, takeMine, undo, flush, valueOf, unsaved, busy: line.kind === 'saving' };
}

export type SheetEditor = ReturnType<typeof useSheetEditor>;
