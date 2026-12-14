import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CircleAlert, CircleCheck, CloudOff, Download, Loader2, TriangleAlert } from 'lucide-react';
import { EXAM_CELL_STATUS_LABELS, EXAM_PRESENCE_LABELS, type ExamImportResultDTO, type ExamMarkSheetDTO, type ExamPastePreviewDTO, type ExamSheetColumnDTO, type ExamSheetRowDTO } from '@shared';
import { CsvFileField } from '@/components/sv/csv-import';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ComboboxField, TextareaField } from '@/components/ui/field';
import { Drawer, DrawerBody, DrawerContent } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { downloadFile } from '../finance/ops-api';
import { clockTime } from '../attendance/api';
import { EX, examApi, plural, useCellHistory } from './api';
import { TickChips } from './bits';
import { COPY } from './help-copy';
import { keyOf, type SaveLine, type SheetEditor } from './sheet-editor';

/** Pieces of the marks sheet: the saving line, the paste and CSV dialogs, the Exempt reason, rubric levels and the student panel. */

/** "Saving… / Saved 14:01 / Not saved — check your internet / Someone else changed this cell". */
export function SaveLineText({ line, unsaved, problems = 0 }: { line: SaveLine; unsaved: number; problems?: number }) {
  const base = 'flex items-center gap-1.5 text-[13px] font-semibold';
  if (line.kind === 'saving')
    return (
      <span role="status" className={cn(base, 'text-muted')}>
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> Saving…
      </span>
    );
  if (line.kind === 'offline')
    return (
      <span role="status" className={cn(base, 'text-danger')}>
        <CloudOff className="size-3.5" aria-hidden="true" /> Not saved — check your internet. We will try again.
      </span>
    );
  if (line.kind === 'conflict')
    return (
      <span role="status" className={cn(base, 'text-danger')}>
        <TriangleAlert className="size-3.5" aria-hidden="true" /> Someone else changed this cell. Choose which mark to keep.
      </span>
    );
  if (line.kind === 'invalid' || problems > 0)
    return (
      <span role="status" className={cn(base, 'text-danger')}>
        <CircleAlert className="size-3.5" aria-hidden="true" /> Not saved — fix the marks in red.
      </span>
    );
  if (line.kind === 'error')
    return (
      <span role="status" className={cn(base, 'text-danger')}>
        <CircleAlert className="size-3.5" aria-hidden="true" /> Not saved — {line.message}
      </span>
    );
  if (unsaved > 0)
    return (
      <span role="status" className={cn(base, 'text-muted')}>
        {plural(unsaved, 'change')} not saved yet
      </span>
    );
  if (line.kind === 'saved')
    return (
      <span role="status" className={cn(base, 'text-success')}>
        <CircleCheck className="size-3.5" aria-hidden="true" /> Saved {clockTime(line.at)}
      </span>
    );
  return (
    <span role="status" className={cn(base, 'text-muted')}>
      Marks save by themselves.
    </span>
  );
}

/** "Someone else changed this cell": both values, and the choice. */
export function ConflictNote({ editor, studentId, partKey }: { editor: SheetEditor; studentId: string; partKey: string }) {
  const k = keyOf(studentId, partKey);
  const c = editor.conflicts[k];
  if (!c) return null;
  return (
    <div role="alert" className="mt-1 rounded-lg border border-danger/30 bg-danger-soft/40 p-2 text-[12px] leading-snug">
      <p>
        {c.theirs.updatedBy ?? 'Someone else'} saved <b>“{c.theirs.text || 'blank'}”</b>. You typed <b>“{c.yours || 'blank'}”</b>.
      </p>
      <div className="mt-1 flex gap-2">
        <button type="button" className="font-semibold text-brand hover:underline" onClick={() => editor.keepTheirs(k)}>
          Keep Theirs
        </button>
        <button type="button" className="font-semibold text-brand hover:underline" onClick={() => editor.takeMine(k)}>
          Use Mine
        </button>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── Exempt reason

export function ExemptReasonDialog({ target, onClose, onSave }: { target: { name: string; part: string; reason: string } | null; onClose: () => void; onSave: (reason: string) => void }) {
  const [reason, setReason] = useState(target?.reason ?? '');
  return (
    <Modal
      open={!!target}
      onOpenChange={(o) => !o && onClose()}
      title="Why is this exempt?"
      description={target ? `${target.name} · ${target.part}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={() => onSave('')}>
            Add Later
          </Button>
          <Button onClick={() => onSave(reason.trim())} disabled={!reason.trim()}>
            Save Reason
          </Button>
        </>
      }
    >
      <TextareaField label="Reason" required rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} hint={COPY.exemptReason} autoFocus />
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── rubric levels

/** One level for each point of a rubric, as buttons. Saved as "A/B/C" in the order of the points. */
export function RubricDialog({ target, onClose, onSave }: { target: { name: string; column: ExamSheetColumnDTO; value: string } | null; onClose: () => void; onSave: (value: string) => void }) {
  const start = target?.value ? target.value.split('/') : [];
  const [picked, setPicked] = useState<string[]>(target ? target.column.criteria.map((_, i) => start[i] ?? '') : []);
  const column = target?.column;
  return (
    <Modal
      open={!!target}
      onOpenChange={(o) => !o && onClose()}
      title={column ? `${column.name}: choose a level for each point` : ''}
      description={target?.name}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave(picked.join('/'))} disabled={picked.some((p) => !p)}>
            Save Levels
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {column?.criteria.map((point, i) => (
          <fieldset key={point}>
            <legend className="text-sm font-semibold">
              {point}
              <span aria-hidden="true" className="ml-0.5 text-danger">
                *
              </span>
            </legend>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {column.levels.map((l) => (
                <button
                  key={l.code}
                  type="button"
                  aria-pressed={picked[i] === l.code}
                  onClick={() => setPicked((p) => p.map((x, j) => (j === i ? l.code : x)))}
                  className={cn('min-h-10 rounded-control border px-3 text-sm font-semibold', picked[i] === l.code ? 'border-brand bg-brand text-white' : 'border-control bg-white hover:bg-canvas')}
                >
                  {l.code} <span className="font-normal">{l.label}</span>
                </button>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── paste

/** Paste from a spreadsheet: pick the columns and the first student, check, then save the good lines. Nothing is saved before that. */
export function PasteDialog({ open, onClose, sheet, start }: { open: boolean; onClose: () => void; sheet: ExamMarkSheetDTO; start: { row: number; partKeys: string[]; text: string } | null }) {
  const typeable = sheet.columns.filter((c) => c.kind !== 'RUBRIC' && !c.private);
  const [partKeys, setPartKeys] = useState<string[]>(start?.partKeys ?? typeable.map((c) => c.key));
  const [row, setRow] = useState(String(start?.row ?? 0));
  const [text, setText] = useState(start?.text ?? '');
  const [preview, setPreview] = useState<ExamPastePreviewDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const qc = useQueryClient();
  const ordered = typeable.filter((c) => partKeys.includes(c.key)).map((c) => c.key);

  const check = async () => {
    setError(null);
    setBusy('check');
    try {
      setPreview(await examApi.pastePreview(sheet.sheetId, { partKeys: ordered, startRow: Number(row), text, rowsHash: sheet.rowsHash }));
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (!preview) return;
    setBusy('save');
    setError(null);
    try {
      if (preview.toSave.length) await examApi.saveCells(sheet.sheetId, preview.toSave);
      void qc.invalidateQueries({ queryKey: EX });
      toast.success(preview.toSave.length ? `${plural(preview.toSave.length, 'mark')} saved.` : 'Nothing new to save.');
      onClose();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'EXAM_CELL_CONFLICT' ? 'Someone changed some of these marks meanwhile. Press Check Again.' : messageFor(e));
      setPreview(null);
    } finally {
      setBusy(null);
    }
  };
  const nameOf = (k: string) => sheet.columns.find((c) => c.key === k)?.name ?? k;

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Paste from a spreadsheet"
      description={COPY.pasteHelp}
      className="max-w-3xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {preview ? (
            <>
              <Button variant="outline" onClick={() => setPreview(null)}>
                Change Pasted Text
              </Button>
              <Button onClick={() => void save()} loading={busy === 'save'} loadingText="Saving…" disabled={preview.counts.cellsToSave === 0}>
                Save Pasted Marks
              </Button>
            </>
          ) : (
            <Button onClick={() => void check()} loading={busy === 'check'} loadingText="Checking…" disabled={!text.trim() || ordered.length === 0}>
              Check Pasted Marks
            </Button>
          )}
        </>
      }
    >
      {error && (
        <Alert tone="danger" className="mb-3">
          {error}
        </Alert>
      )}
      {!preview ? (
        <div className="space-y-3">
          <TickChips label="Columns in your copy, left to right" required options={typeable.map((c) => ({ value: c.key, label: c.name }))} value={partKeys} onChange={setPartKeys} />
          <ComboboxField
            label="First line goes to"
            required
            value={row}
            onChange={setRow}
            options={sheet.rows.map((r, i) => ({ value: String(i), label: r.fullName, hint: r.rollNumber ? `Roll ${r.rollNumber}` : undefined }))}
            searchPlaceholder="Search students…"
          />
          <TextareaField label="Pasted marks" required rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={'64\t18\n0\t20\nAB\t15'} className="font-mono" />
        </div>
      ) : (
        <div className="space-y-3">
          <Alert tone={preview.counts.rowsWithErrors ? 'warning' : 'success'}>
            {plural(preview.counts.lines, 'line')} · {preview.counts.rowsOk} ready · {preview.counts.rowsWithErrors} with problems (they save nothing) · {plural(preview.counts.cellsToSave, 'mark')} to save
            {preview.counts.extraLines ? ` · ${plural(preview.counts.extraLines, 'line')} more than the students left` : ''}.
          </Alert>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Pasted marks">
              <thead>
                <tr className="border-b border-line text-left text-[12px] text-muted">
                  <th className="py-1.5 pr-2 font-semibold">Line</th>
                  <th className="py-1.5 pr-2 font-semibold">Student</th>
                  {ordered.map((k) => (
                    <th key={k} className="py-1.5 pr-2 font-semibold">
                      {nameOf(k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.line} className={cn('border-b border-line align-top', r.error || r.cells.some((c) => !c.ok) ? 'bg-danger-soft/30' : '')} aria-label={`Line ${r.line}`}>
                    <td className="py-1.5 pr-2 tabular-nums">{r.line}</td>
                    <td className="py-1.5 pr-2">
                      {r.fullName ?? '—'}
                      {r.error && <p className="text-[12px] font-semibold text-danger">{r.error}</p>}
                    </td>
                    {ordered.map((k) => {
                      const c = r.cells.find((x) => x.partKey === k);
                      return (
                        <td key={k} className="py-1.5 pr-2">
                          {c ? (
                            <>
                              <span className={cn(!c.ok && 'text-danger line-through')}>{c.input || '—'}</span>
                              {c.ok && c.change && <span className="ml-1 text-[12px] text-success">new</span>}
                              {c.error && <p className="text-[12px] font-semibold text-danger">{c.error}</p>}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── CSV

export function CsvDialog({ open, onClose, sheet }: { open: boolean; onClose: () => void; sheet: ExamMarkSheetDTO }) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ExamImportResultDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'save' | 'template' | null>(null);
  const qc = useQueryClient();
  const run = async (dryRun: boolean) => {
    if (!file) return;
    setBusy(dryRun ? 'check' : 'save');
    setError(null);
    try {
      const r = await examApi.importCsv(sheet.sheetId, file, dryRun);
      if (dryRun) setResult(r);
      else {
        void qc.invalidateQueries({ queryKey: EX });
        toast.success(`${plural(r.cellsSaved, 'mark')} imported.`);
        onClose();
      }
    } catch (e) {
      setResult(null);
      setError(messageFor(e));
    } finally {
      setBusy(null);
    }
  };
  const template = async () => {
    setBusy('template');
    try {
      await downloadFile(`/exams/mark-sheets/${sheet.sheetId}/template.csv`, `${sheet.title.replace(/[^\w-]+/g, '-')}.csv`);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Import marks from a CSV file"
      description={COPY.csvHelp}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {result && result.rowsOk > 0 ? (
            <Button onClick={() => void run(false)} loading={busy === 'save'} loadingText="Importing…">
              Import Marks
            </Button>
          ) : (
            <Button onClick={() => void run(true)} loading={busy === 'check'} loadingText="Checking…" disabled={!file}>
              Check File
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <Button variant="outline" size="sm" onClick={() => void template()} loading={busy === 'template'} loadingText="Downloading…">
          <Download aria-hidden="true" /> Download Template
        </Button>
        <CsvFileField
          id="marks-csv"
          hint="The template you downloaded for this sheet, with marks filled in."
          onFile={(f) => {
            setFile(f);
            setResult(null);
            setError(null);
          }}
        />
        {error && <Alert tone="danger">{error}</Alert>}
        {result && (
          <Alert tone={result.errors.length ? 'warning' : 'success'} title={`${result.rowsOk} of ${plural(result.rows, 'row')} ready · ${plural(result.cellsSaved, 'mark')} to save`}>
            {result.errors.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-5" aria-label="Rows with problems">
                {result.errors.map((e, i) => (
                  <li key={`${e.line}-${i}`}>
                    Line {e.line}
                    {e.fullName ? ` (${e.fullName})` : ''}: {e.message}
                  </li>
                ))}
              </ul>
            )}
          </Alert>
        )}
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────────────────────── one student

const SOURCE_LABELS = { TYPED: 'typed', PASTE: 'pasted', IMPORT: 'imported', CORRECTION: 'corrected' } as const;

/** One student: each mark with its status and reason, exam-day attendance per paper, and who changed what. */
export function StudentPanel({ sheet, row, editor, onClose, onExemptReason }: { sheet: ExamMarkSheetDTO; row: ExamSheetRowDTO | null; editor: SheetEditor; onClose: () => void; onExemptReason: (partKey: string) => void }) {
  const history = useCellHistory(sheet.sheetId, row?.studentId);
  return (
    <Drawer open={!!row} onOpenChange={(o) => !o && onClose()}>
      {row && (
        <DrawerContent title={row.fullName} description={`${sheet.title}${row.rollNumber ? ` · Roll ${row.rollNumber}` : ''}`}>
          <DrawerBody className="space-y-4">
            <section aria-label="Marks">
              <h3 className="text-sm font-bold">Marks</h3>
              <ul className="mt-1.5 divide-y divide-line rounded-xl border border-line">
                {sheet.columns.map((c) => {
                  const cell = row.cells[c.key];
                  const k = keyOf(row.studentId, c.key);
                  const value = editor.valueOf(row.studentId, c.key);
                  const status = cell?.status ?? 'BLANK';
                  const day = row.examDay[c.key];
                  return (
                    <li key={c.key} className="px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">
                          {c.name}
                          {c.maxMarks !== null && <span className="font-normal text-muted"> /{c.maxMarks}</span>}
                        </span>
                        <span>
                          <b>{value || '—'}</b> <span className="text-muted">· {editor.edits[k] ? 'not saved yet' : EXAM_CELL_STATUS_LABELS[status]}</span>
                        </span>
                      </div>
                      {day && <p className="text-[13px] text-muted">Exam day: {EXAM_PRESENCE_LABELS[day]}</p>}
                      {status === 'EX' && (
                        <p className="text-[13px]">
                          Reason: {editor.edits[k]?.reason ?? cell?.reason ?? <span className="font-semibold text-warning">not given yet</span>}{' '}
                          {sheet.canEdit && !cell?.locked && (
                            <button type="button" className="font-semibold text-brand hover:underline" onClick={() => onExemptReason(c.key)}>
                              {cell?.reason ? 'Change Reason' : 'Add Reason'}
                            </button>
                          )}
                        </p>
                      )}
                      {cell?.returned && <Badge tone="warning">Sent back: please check</Badge>}
                    </li>
                  );
                })}
              </ul>
            </section>
            <section aria-label="History">
              <h3 className="text-sm font-bold">History</h3>
              {history.isLoading ? (
                <Skeleton className="mt-1.5 h-16" />
              ) : (history.data ?? []).length === 0 ? (
                <p className="mt-1 text-sm text-muted">Nothing saved yet.</p>
              ) : (
                <ul className="mt-1.5 space-y-1.5 text-[13px]">
                  {history.data!.map((h, i) => (
                    <li key={`${h.partKey}-${h.changedAt}-${i}`}>
                      <b>{h.partName}</b>: {h.text || 'cleared'}
                      {h.reason ? ` (${h.reason})` : ''} <span className="text-muted">· {h.changedBy}, {formatDateTime(h.changedAt)}, {SOURCE_LABELS[h.source]}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </DrawerBody>
        </DrawerContent>
      )}
    </Drawer>
  );
}
