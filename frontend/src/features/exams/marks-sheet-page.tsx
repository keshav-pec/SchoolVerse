import { useRef, useState, type KeyboardEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, CheckCircle2, ClipboardPaste, FileUp, Info, RotateCcw, Search, Send, Undo2 } from 'lucide-react';
import { plural, EXAM_CELL_STATUS_LABELS, EXAM_SHEET_STATE_LABELS, type ExamMarkSheetDTO, type ExamSheetColumnDTO, type ExamSheetRowDTO, type ExamSubmitReceiptDTO } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextareaField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { FormProblem, messageFor } from '@/lib/errors';
import { formatDateOnly, formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { newKey } from '../attendance/api';
import { useMediaQuery } from '../spaces/use-media-query';
import { EX, examApi, useMarkSheet } from './api';
import { COPY, SHEET_STATE_TONES } from './help-copy';
import { RemarksView } from './remarks-view';
import { PhoneEntry } from './sheet-phone';
import { ConflictNote, CsvDialog, ExemptReasonDialog, PasteDialog, RubricDialog, SaveLineText, StudentPanel } from './sheet-tools';
import { keyOf, statusWords, useSheetEditor, type SheetEditor } from './sheet-editor';

/**
 * Module 10 Part 4 — one marks sheet (`/exams/mark-sheets/:sheetId`, and `/exams/remarks/:sheetId` for the class teacher's remarks). The
 * teacher types like in a spreadsheet and marks save by themselves; a reviewer opens the same sheet read-only, ticks the marks that look
 * wrong and sends them back, or approves. On a phone the sheet shows one student at a time.
 */

export type Filter = 'all' | 'missing' | 'check' | 'returned';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'Everyone' },
  { key: 'missing', label: 'Missing' },
  { key: 'check', label: 'To check' },
  { key: 'returned', label: 'Sent back' },
];

export const rowMissing = (sheet: ExamMarkSheetDTO, editor: SheetEditor, row: ExamSheetRowDTO) => sheet.columns.some((c) => c.required && editor.valueOf(row.studentId, c.key).trim() === '');
export const rowToCheck = (sheet: ExamMarkSheetDTO, editor: SheetEditor, row: ExamSheetRowDTO) =>
  sheet.columns.some((c) => {
    const cell = row.cells[c.key];
    const value = editor.valueOf(row.studentId, c.key).trim().toUpperCase();
    const reason = editor.edits[keyOf(row.studentId, c.key)]?.reason ?? cell?.reason;
    return (value === 'EX' && !reason) || (cell?.suggestion === 'AB' && value === '') || (value !== '' && /^\d/.test(value) && row.examDay[c.key] === 'ABSENT') || Boolean(editor.errors[keyOf(row.studentId, c.key)] || editor.conflicts[keyOf(row.studentId, c.key)]);
  });
export const rowReturned = (row: ExamSheetRowDTO) => Object.values(row.cells).some((c) => c.returned);

export function filterRows(sheet: ExamMarkSheetDTO, editor: SheetEditor, filter: Filter, search: string) {
  const q = search.trim().toLowerCase();
  return sheet.rows.filter((r) => {
    if (q && !r.fullName.toLowerCase().includes(q) && !(r.rollNumber ?? '').toLowerCase().includes(q)) return false;
    if (filter === 'missing') return rowMissing(sheet, editor, r);
    if (filter === 'check') return rowToCheck(sheet, editor, r);
    if (filter === 'returned') return rowReturned(r);
    return true;
  });
}

// ───────────────────────────────────────────────────────────── header

function SheetHeader({ sheet, editor, mode, onPaste, onCsv }: { sheet: ExamMarkSheetDTO; editor: SheetEditor; mode: Mode; onPaste: () => void; onCsv: () => void }) {
  const c = sheet.counts;
  const typeable = sheet.columns.some((col) => col.kind !== 'RUBRIC' && !col.private);
  return (
    <div className="sticky top-0 z-20 -mx-1 space-y-2 bg-canvas/95 px-1 pt-1 pb-2 backdrop-blur">
      <Card className="p-3 sm:p-4" aria-label="Marks sheet">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-muted">
              {sheet.examName} · {sheet.className}
            </p>
            <h1 className="flex flex-wrap items-center gap-2 text-lg font-extrabold">
              {sheet.title} <Badge tone={SHEET_STATE_TONES[sheet.state]}>{EXAM_SHEET_STATE_LABELS[sheet.state]}</Badge>
            </h1>
            <p className="text-[13px] text-muted">
              {sheet.columns.map((col) => (col.maxMarks !== null ? `${col.name} /${col.maxMarks}` : col.name)).join(' · ')} · due {formatDateOnly(sheet.dueDate)}
              {sheet.assignedName ? ` · ${sheet.assignedName}` : ''}
            </p>
          </div>
          {mode === 'enter' && (
            <div className="flex flex-wrap gap-2">
              {typeable && (
                <Button variant="outline" size="sm" onClick={onPaste}>
                  <ClipboardPaste aria-hidden="true" /> Paste From Spreadsheet
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={onCsv}>
                <FileUp aria-hidden="true" /> Import CSV
              </Button>
            </div>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="rounded-lg bg-canvas px-2.5 py-1 text-[13px] font-semibold" data-testid="progress">
            {plural(c.students, 'student')} · {c.entered} of {c.expected} entered · {c.missing} missing{c.toCheck ? ` · ${c.toCheck} to check` : ''}
            {c.returned ? ` · ${c.returned} sent back` : ''}
          </p>
          {mode === 'enter' && (
            <span className="flex items-center gap-3">
              <SaveLineText line={editor.line} unsaved={editor.unsaved} problems={Object.keys(editor.errors).length} />
              {editor.unsaved > 0 && !editor.busy && (
                <Button variant="ghost" size="sm" onClick={editor.undo}>
                  <Undo2 aria-hidden="true" /> Undo Unsaved Changes
                </Button>
              )}
            </span>
          )}
        </div>
      </Card>
    </div>
  );
}

function FilterBar({ filter, onFilter, search, onSearch, counts }: { filter: Filter; onFilter: (f: Filter) => void; search: string; onSearch: (s: string) => void; counts: Record<Filter, number> }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label="Show" className="flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            role="radio"
            aria-checked={filter === f.key}
            onClick={() => onFilter(f.key)}
            className={cn('rounded-pill border px-3 py-1.5 text-[13px] font-semibold', filter === f.key ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink hover:border-brand/40')}
          >
            {f.label} <span className={cn('ml-0.5', filter === f.key ? 'text-white/80' : 'text-muted')}>{counts[f.key]}</span>
          </button>
        ))}
      </div>
      <label className="relative ml-auto w-full sm:w-64">
        <span className="sr-only">Search by name or roll</span>
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
        <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Search by name or roll" className="h-9 pl-9" />
      </label>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── one cell (desktop)

type Mode = 'enter' | 'review' | 'view';

function reviewWords(column: ExamSheetColumnDTO, row: ExamSheetRowDTO): string | null {
  const cell = row.cells[column.key];
  if (!cell) return null;
  if (cell.status === 'MARKS' && cell.text === '0') return 'Zero';
  if (cell.status === 'MARKS' && row.examDay[column.key] === 'ABSENT') return 'Register says absent';
  if (cell.status === 'EX') return cell.reason ? `Exempt: ${cell.reason}` : 'Exempt, no reason';
  if (cell.status === 'AB' || cell.status === 'LT' || cell.status === 'BLANK') return EXAM_CELL_STATUS_LABELS[cell.status];
  if (column.kind === 'GRADE') return column.levels.find((l) => l.code === cell.text)?.label ?? null;
  return null;
}

interface CellProps {
  sheet: ExamMarkSheetDTO;
  row: ExamSheetRowDTO;
  column: ExamSheetColumnDTO;
  editor: SheetEditor;
  mode: Mode;
  r: number;
  c: number;
  ticked: boolean;
  onTick: (on: boolean) => void;
  onKey: (e: KeyboardEvent<HTMLElement>, r: number, c: number) => void;
  onExempt: () => void;
  onRubric: () => void;
  onPasteText: (text: string) => void;
}

function GridCell({ sheet, row, column, editor, mode, r, c, ticked, onTick, onKey, onExempt, onRubric, onPasteText }: CellProps) {
  const cell = row.cells[column.key];
  const k = keyOf(row.studentId, column.key);
  const value = editor.valueOf(row.studentId, column.key);
  const error = editor.errors[k];
  const unsaved = Boolean(editor.edits[k]);
  const label = `${column.name} for ${row.fullName}`;
  const errorId = `err-${k}`;

  if (mode !== 'enter') {
    const words = reviewWords(column, row);
    return (
      <td className={cn('border-b border-line px-2 py-1.5 align-top', cell?.returned && 'bg-warning-soft/40')}>
        <div className="flex items-start gap-1.5">
          {mode === 'review' && <input type="checkbox" className="mt-1 size-4 accent-[var(--color-brand)]" aria-label={`Send back ${label}`} checked={ticked} onChange={(e) => onTick(e.target.checked)} />}
          <div className="min-w-0">
            <span className="font-semibold tabular-nums">{cell?.text || '—'}</span>
            {words && <p className={cn('text-[11px] leading-tight', words === 'Zero' || words.startsWith('Register') || words.includes('no reason') ? 'font-semibold text-warning' : 'text-muted')}>{words}</p>}
            {cell?.returned && <p className="text-[11px] font-semibold text-warning">Sent back</p>}
          </div>
        </div>
      </td>
    );
  }

  const locked = !sheet.canEdit || Boolean(cell?.locked);
  const words = error ? null : statusWords(column, value);
  const wide = column.kind === 'COMMENT';
  const base = cn(
    'h-9 rounded-md border px-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20',
    wide ? 'w-56' : 'w-[4.5rem] text-center tabular-nums',
    error ? 'border-danger bg-danger-soft/30' : unsaved ? 'border-brand/50 bg-sun-soft/40' : 'border-control bg-white',
    locked && 'border-transparent bg-canvas text-muted',
    cell?.returned && !locked && 'ring-2 ring-warning/50',
  );
  return (
    <td className="border-b border-line px-1.5 py-1 align-top">
      {column.kind === 'RUBRIC' ? (
        <button type="button" data-cell={`${r}:${c}`} className={cn(base, 'w-28 text-left')} aria-label={label} disabled={locked} onClick={onRubric} onKeyDown={(e) => onKey(e, r, c)}>
          {value || 'Choose…'}
        </button>
      ) : (
        <input
          data-cell={`${r}:${c}`}
          className={base}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          value={value}
          readOnly={locked}
          inputMode={column.kind === 'MARKS' ? 'decimal' : undefined}
          maxLength={column.maxLength ?? 40}
          autoComplete="off"
          onChange={(e) => editor.edit(row.studentId, column.key, e.target.value)}
          onKeyDown={(e) => onKey(e, r, c)}
          onBlur={(e) => {
            if (e.target.value.trim().toUpperCase() === 'EX' && !(editor.edits[k]?.reason ?? cell?.reason)) onExempt();
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData('text');
            if (/[\t\n]/.test(text.trim())) {
              e.preventDefault();
              onPasteText(text);
            }
          }}
        />
      )}
      {error && (
        <p id={errorId} className="mt-0.5 max-w-44 text-[11px] leading-tight font-semibold text-danger">
          {error}
        </p>
      )}
      {words && <p className={cn('text-[11px] leading-tight', words === EXAM_CELL_STATUS_LABELS.BLANK ? 'text-muted/80' : 'font-semibold text-ink')}>{words}</p>}
      {column.kind === 'COMMENT' && column.maxLength && value.length > 0 && <p className="text-[11px] text-muted">{value.length} / {column.maxLength}</p>}
      {cell?.suggestion === 'AB' && value === '' && !locked && (
        <button type="button" className="text-[11px] font-semibold text-brand hover:underline" onClick={() => editor.edit(row.studentId, column.key, 'AB')}>
          Absent on exam day · Use AB
        </button>
      )}
      {value.toUpperCase() === 'EX' && !locked && !(editor.edits[k]?.reason ?? cell?.reason) && (
        <button type="button" className="block text-[11px] font-semibold text-warning hover:underline" onClick={onExempt}>
          Add reason
        </button>
      )}
      {cell?.returned && <p className="text-[11px] font-semibold text-warning">Sent back</p>}
      <ConflictNote editor={editor} studentId={row.studentId} partKey={column.key} />
    </td>
  );
}

// ───────────────────────────────────────────────────────────── grid (desktop)

function Grid({ sheet, rows, editor, mode, ticked, setTicked, onDetails, onExempt, onRubric, onPasteAt }: {
  sheet: ExamMarkSheetDTO;
  rows: ExamSheetRowDTO[];
  editor: SheetEditor;
  mode: Mode;
  ticked: Set<string>;
  setTicked: (k: string, on: boolean) => void;
  onDetails: (studentId: string) => void;
  onExempt: (studentId: string, partKey: string) => void;
  onRubric: (studentId: string, partKey: string) => void;
  onPasteAt: (row: number, partKey: string, text: string) => void;
}) {
  const ref = useRef<HTMLTableElement>(null);
  const columns = sheet.columns;
  const move = (r: number, c: number) => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`);
    if (el) {
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
    }
  };
  const onKey = (e: KeyboardEvent<HTMLElement>, r: number, c: number) => {
    const input = e.currentTarget instanceof HTMLInputElement ? e.currentTarget : null;
    const atStart = !input || (input.selectionStart === 0 && input.selectionEnd === 0);
    const atEnd = !input || input.selectionEnd === input.value.length;
    if (e.key === 'ArrowDown' || (e.key === 'Enter' && !(e.currentTarget instanceof HTMLButtonElement))) {
      e.preventDefault();
      move(r + 1, c);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(r - 1, c);
    } else if (e.key === 'ArrowRight' && atEnd) {
      e.preventDefault();
      move(r, c + 1);
    } else if (e.key === 'ArrowLeft' && atStart) {
      e.preventDefault();
      move(r, c - 1);
    }
  };
  if (rows.length === 0) return <p className="rounded-card border border-line bg-white px-4 py-6 text-center text-sm text-muted">No students match. Choose “Everyone” or clear the search.</p>;
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-white shadow-card">
      <table ref={ref} className="w-full border-separate border-spacing-0 text-sm" aria-label={`Marks: ${sheet.title}`}>
        <thead>
          <tr className="text-left text-[12px] text-muted">
            <th className="sticky left-0 z-10 border-b border-line bg-white px-2 py-2 font-semibold">Roll</th>
            <th className="sticky left-12 z-10 border-b border-line bg-white px-2 py-2 font-semibold">Student</th>
            {columns.map((col) => (
              <th key={col.key} className="border-b border-line px-2 py-2 font-semibold whitespace-nowrap">
                {col.name}
                {col.maxMarks !== null && <span className="font-normal"> /{col.maxMarks}</span>}
                {col.private && <span className="ml-1 font-normal">(private)</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={row.studentId} aria-label={row.fullName}>
              <td className="sticky left-0 z-[1] w-12 border-b border-line bg-white px-2 py-1.5 align-top font-semibold text-muted tabular-nums">{row.rollNumber ?? '–'}</td>
              <td className="sticky left-12 z-[1] min-w-40 border-b border-line bg-white px-2 py-1.5 align-top">
                <button type="button" className="text-left font-semibold text-ink hover:text-brand hover:underline" onClick={() => onDetails(row.studentId)} aria-label={`Details for ${row.fullName}`}>
                  {row.fullName}
                </button>
              </td>
              {columns.map((col, c) => (
                <GridCell
                  key={col.key}
                  sheet={sheet}
                  row={row}
                  column={col}
                  editor={editor}
                  mode={mode}
                  r={r}
                  c={c}
                  ticked={ticked.has(keyOf(row.studentId, col.key))}
                  onTick={(on) => setTicked(keyOf(row.studentId, col.key), on)}
                  onKey={onKey}
                  onExempt={() => onExempt(row.studentId, col.key)}
                  onRubric={() => onRubric(row.studentId, col.key)}
                  onPasteText={(text) => onPasteAt(sheet.rows.indexOf(row), col.key, text)}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── submit and review bars

export function SubmitBar({ sheet, editor, onSubmitted }: { sheet: ExamMarkSheetDTO; editor: SheetEditor; onSubmitted: (r: ExamSubmitReceiptDTO) => void }) {
  const qc = useQueryClient();
  const key = useRef(newKey());
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const errors = Object.keys(editor.errors).length + Object.keys(editor.conflicts).length;
  const reasons = errors > 0 ? ['Fix the marks in red first.'] : editor.unsaved > 0 || editor.busy ? ['Wait until every mark is saved.'] : sheet.submitBlockers;
  const submit = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const receipt = await examApi.submitSheet(sheet.sheetId, { revision: sheet.revision, rowsHash: sheet.rowsHash }, key.current);
      void qc.invalidateQueries({ queryKey: EX });
      onSubmitted(receipt);
    } catch (e) {
      const list = e instanceof ApiError ? ((e.details as { problems?: { message: string }[] } | undefined)?.problems ?? []).map((p) => p.message) : [];
      setProblems(list.length ? [messageFor(e), ...list.slice(0, 5)] : [messageFor(e)]);
      key.current = newKey();
      void qc.invalidateQueries({ queryKey: [...EX, 'sheet', sheet.sheetId] });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sticky bottom-0 z-20 -mx-1 bg-canvas/95 px-1 pt-2 pb-1 backdrop-blur">
      <Card className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-[13px]" data-testid="submit-reasons">
          {problems.length > 0 ? (
            <ul className="space-y-0.5 font-semibold text-danger">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : reasons.length > 0 ? (
            <ul className="space-y-0.5 text-muted">
              {reasons.map((p) => (
                <li key={p} className="flex items-start gap-1.5">
                  <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  {p}
                </li>
              ))}
            </ul>
          ) : (
            <p className="font-semibold text-success">Everything is filled in. Submit when you are sure.</p>
          )}
        </div>
        <Button onClick={() => void submit()} disabled={reasons.length > 0} loading={busy} loadingText="Submitting…">
          <Send aria-hidden="true" /> Submit For Review
        </Button>
      </Card>
    </div>
  );
}

function ReviewBar({ sheet, ticked, clear }: { sheet: ExamMarkSheetDTO; ticked: Set<string>; clear: () => void }) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<null | 'selected' | 'all' | 'approve'>(null);
  const [reason, setReason] = useState('');
  const done = (message: string) => {
    void qc.invalidateQueries({ queryKey: EX });
    toast.success(message);
    clear();
  };
  const sendBack = async (cells?: { studentId: string; partKey: string }[]) => {
    if (!reason.trim()) throw new FormProblem('Say what the teacher should check.');
    await examApi.returnSheet(sheet.sheetId, { reason: reason.trim(), ...(cells ? { cells } : {}) });
    done(`Sent back to ${sheet.assignedName ?? 'the teacher'}.`);
    setReason('');
  };
  const listChanged = sheet.listChangedSinceSubmit;
  return (
    <div className="sticky bottom-0 z-20 -mx-1 bg-canvas/95 px-1 pt-2 pb-1 backdrop-blur">
      <Card className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" aria-label="Review this sheet">
        <p className="text-[13px] text-muted">{listChanged ? 'The student list changed after this was submitted. Send it back so the teacher can fill in the new students.' : ticked.size ? `${plural(ticked.size, 'mark')} ticked to send back.` : 'Tick the marks that look wrong, or approve the sheet.'}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setDialog('selected')} disabled={ticked.size === 0}>
            <RotateCcw aria-hidden="true" /> Return Selected
          </Button>
          <Button variant="outline" onClick={() => setDialog('all')}>
            Return All
          </Button>
          <Button onClick={() => setDialog('approve')} disabled={listChanged}>
            <CheckCircle2 aria-hidden="true" /> Approve
          </Button>
        </div>
      </Card>
      <ConfirmDialog
        open={dialog === 'selected' || dialog === 'all'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={dialog === 'selected' ? `Send back ${plural(ticked.size, 'mark')}?` : 'Send back the whole sheet?'}
        description={dialog === 'selected' ? 'The teacher can change only these marks. Say what to check.' : 'The teacher can change any mark again. Say what to check.'}
        confirmLabel={dialog === 'selected' ? 'Return Selected' : 'Return All'}
        loadingLabel="Sending back…"
        onConfirm={() =>
          sendBack(
            dialog === 'selected'
              ? [...ticked].map((k) => {
                  const [studentId, partKey] = k.split('|') as [string, string];
                  return { studentId, partKey };
                })
              : undefined,
          )
        }
      >
        <TextareaField label="What should the teacher check?" required rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Riya's written mark looks too low. Please check her paper." />
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog === 'approve'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={`Approve ${sheet.title}?`}
        description="Approved marks are frozen. A change after this needs a correction."
        confirmLabel="Approve"
        loadingLabel="Approving…"
        onConfirm={async () => {
          await examApi.approveSheet(sheet.sheetId, sheet.revision);
          done('Marks approved.');
        }}
      />
    </div>
  );
}

function Receipt({ receipt }: { receipt: ExamSubmitReceiptDTO }) {
  return (
    <Card className="border-success/30 bg-success-soft/40" aria-label="Submitted">
      <p className="flex items-center gap-2 text-base font-bold text-success">
        <CheckCircle2 className="size-5" aria-hidden="true" /> {receipt.text}
      </p>
      <p className="mt-1 text-sm text-muted">It is now waiting for review. You will see it in My Marks if it is sent back.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {receipt.next && (
          <Button asChild>
            <Link to={`/exams/mark-sheets/${receipt.next.sheetId}`}>
              Next: {receipt.next.title} <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        )}
        <Button asChild variant="outline">
          <Link to="/exams/my-marks">Back To My Marks</Link>
        </Button>
      </div>
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── the screen

function StatusBanner({ sheet, mode }: { sheet: ExamMarkSheetDTO; mode: Mode }) {
  const returnedCells = sheet.rows.reduce((n, r) => n + Object.values(r.cells).filter((c) => c.returned).length, 0);
  if (sheet.status === 'RETURNED' && mode === 'enter')
    return (
      <Alert tone="warning" title={`Sent back${sheet.returnedBy ? ` by ${sheet.returnedBy}` : ''}`}>
        “{sheet.returnReason}” {returnedCells > 0 ? `Only the ${plural(returnedCells, 'mark')} marked “Sent back” can change.` : 'You can change any mark.'}
      </Alert>
    );
  if (mode === 'review') return null;
  if (sheet.status === 'APPROVED') return <Alert tone="success">Approved{sheet.approvedBy ? ` by ${sheet.approvedBy}` : ''}{sheet.approvedAt ? ` on ${formatDateTime(sheet.approvedAt)}` : ''}. A change now needs a correction.</Alert>;
  if (mode === 'view' && sheet.whyLocked) return <Alert tone="info">{sheet.whyLocked}</Alert>;
  return null;
}

function SheetScreen({ sheet }: { sheet: ExamMarkSheetDTO }) {
  const { can } = useAuth();
  const editor = useSheetEditor(sheet);
  const phone = useMediaQuery('(max-width: 767px)');
  const [params, setParams] = useSearchParams();
  const raw = params.get('show') as Filter | null;
  const filter: Filter = raw && FILTERS.some((f) => f.key === raw) ? raw : 'all';
  const setFilter = (f: Filter) => setParams((p) => (f === 'all' ? p.delete('show') : p.set('show', f), p), { replace: true });
  const [search, setSearch] = useState('');
  const [panel, setPanel] = useState<string | null>(null);
  const [exempt, setExempt] = useState<{ studentId: string; partKey: string } | null>(null);
  const [rubric, setRubric] = useState<{ studentId: string; partKey: string } | null>(null);
  const [paste, setPaste] = useState<null | { row: number; partKeys: string[]; text: string }>(null);
  const [csv, setCsv] = useState(false);
  const [receipt, setReceipt] = useState<ExamSubmitReceiptDTO | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const mode: Mode = sheet.canEdit ? 'enter' : sheet.canReview ? 'review' : 'view';

  const rows = filterRows(sheet, editor, filter, search);
  const counts: Record<Filter, number> = { all: sheet.rows.length, missing: sheet.rows.filter((r) => rowMissing(sheet, editor, r)).length, check: sheet.rows.filter((r) => rowToCheck(sheet, editor, r)).length, returned: sheet.rows.filter(rowReturned).length };
  const rowOf = (id: string | null | undefined) => sheet.rows.find((r) => r.studentId === id) ?? null;
  const columnOf = (key: string | undefined) => sheet.columns.find((c) => c.key === key);
  const typeable = sheet.columns.filter((c) => c.kind !== 'RUBRIC' && !c.private).map((c) => c.key);

  const exemptRow = rowOf(exempt?.studentId);
  const rubricRow = rowOf(rubric?.studentId);
  const rubricColumn = columnOf(rubric?.partKey);

  return (
    <div className="space-y-3">
      <SheetHeader sheet={sheet} editor={editor} mode={mode} onPaste={() => setPaste({ row: 0, partKeys: typeable, text: '' })} onCsv={() => setCsv(true)} />
      {mode === 'enter' && (
        <TabIntro title={sheet.kind === 'REMARKS' ? 'Remarks' : 'Marks sheet'}>
          <p>
            {sheet.kind === 'REMARKS' ? COPY.remarksIntro : COPY.sheetIntro}{' '}
            {sheet.kind !== 'REMARKS' && (
              <InfoTip label="About AB, EX and LT">
                <p>{COPY.codesHelp}</p>
              </InfoTip>
            )}
          </p>
        </TabIntro>
      )}
      {mode === 'review' && (
        <TabIntro title="Review this sheet">
          <p>{COPY.reviewSheetHelp}</p>
        </TabIntro>
      )}
      <StatusBanner sheet={sheet} mode={mode} />
      {receipt ? (
        <Receipt receipt={receipt} />
      ) : sheet.kind === 'REMARKS' && mode === 'enter' ? (
        <RemarksView sheet={sheet} editor={editor} rows={rows} filterBar={<FilterBar filter={filter} onFilter={setFilter} search={search} onSearch={setSearch} counts={counts} />} />
      ) : (
        <>
          {mode === 'enter' && sheet.columns.some((c) => c.kind === 'GRADE' || c.kind === 'RUBRIC') && (
            <p className="text-[13px] text-muted">
              Levels: {[...new Map(sheet.columns.flatMap((c) => c.levels).map((l) => [l.code, l])).values()].map((l) => `${l.code} = ${l.label}`).join(' · ')}
            </p>
          )}
          {phone && mode === 'enter' ? (
            <PhoneEntry sheet={sheet} editor={editor} rows={rows} filterBar={<FilterBar filter={filter} onFilter={setFilter} search={search} onSearch={setSearch} counts={counts} />} onExempt={(studentId, partKey) => setExempt({ studentId, partKey })} />
          ) : (
            <>
              <FilterBar filter={filter} onFilter={setFilter} search={search} onSearch={setSearch} counts={counts} />
              <Grid
                sheet={sheet}
                rows={rows}
                editor={editor}
                mode={mode}
                ticked={ticked}
                setTicked={(k, on) =>
                  setTicked((prev) => {
                    const next = new Set(prev);
                    if (on) next.add(k);
                    else next.delete(k);
                    return next;
                  })
                }
                onDetails={setPanel}
                onExempt={(studentId, partKey) => setExempt({ studentId, partKey })}
                onRubric={(studentId, partKey) => setRubric({ studentId, partKey })}
                onPasteAt={(row, partKey, text) => setPaste({ row, partKeys: typeable.slice(Math.max(0, typeable.indexOf(partKey))), text })}
              />
            </>
          )}
        </>
      )}
      {sheet.leftOut.length > 0 && (
        <details className="rounded-card border border-line bg-white px-4 py-2.5 text-sm">
          <summary className="cursor-pointer font-semibold">{plural(sheet.leftOut.length, 'student')} of {sheet.sectionLabel} not on this sheet</summary>
          <ul className="mt-1.5 space-y-0.5 text-muted">
            {sheet.leftOut.map((s) => (
              <li key={s.studentId}>
                {s.rollNumber ? `${s.rollNumber}. ` : ''}
                {s.fullName}: {s.why}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!receipt && mode === 'enter' && <SubmitBar sheet={sheet} editor={editor} onSubmitted={setReceipt} />}
      {mode === 'review' && <ReviewBar sheet={sheet} ticked={ticked} clear={() => setTicked(new Set())} />}
      {mode === 'view' && can('exam:marks:review') && sheet.status !== 'SUBMITTED' && (
        <p className="text-[13px] text-muted">
          <Link to="/exams/review" className="font-semibold text-brand hover:underline">
            Back To Marks Review
          </Link>
        </p>
      )}

      {paste && <PasteDialog open onClose={() => setPaste(null)} sheet={sheet} start={paste} />}
      {csv && <CsvDialog open onClose={() => setCsv(false)} sheet={sheet} />}
      {exempt && exemptRow && (
        <ExemptReasonDialog
          target={{ name: exemptRow.fullName, part: columnOf(exempt.partKey)?.name ?? '', reason: editor.edits[keyOf(exempt.studentId, exempt.partKey)]?.reason ?? exemptRow.cells[exempt.partKey]?.reason ?? '' }}
          onClose={() => setExempt(null)}
          onSave={(reason) => {
            editor.edit(exempt.studentId, exempt.partKey, 'EX', reason || null);
            setExempt(null);
          }}
        />
      )}
      {rubric && rubricRow && rubricColumn && (
        <RubricDialog
          target={{ name: rubricRow.fullName, column: rubricColumn, value: editor.valueOf(rubric.studentId, rubric.partKey) }}
          onClose={() => setRubric(null)}
          onSave={(value) => {
            editor.edit(rubric.studentId, rubric.partKey, value);
            setRubric(null);
          }}
        />
      )}
      <StudentPanel sheet={sheet} row={rowOf(panel)} editor={editor} onClose={() => setPanel(null)} onExemptReason={(partKey) => panel && setExempt({ studentId: panel, partKey })} />
    </div>
  );
}

export function MarksSheetPage() {
  const { sheetId } = useParams();
  const q = useMarkSheet(sheetId);
  if (q.isLoading) return <Skeleton className="h-72 rounded-card" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <SheetScreen key={q.data.sheetId} sheet={q.data} />;
}
