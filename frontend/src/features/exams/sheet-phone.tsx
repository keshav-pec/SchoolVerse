import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { EXAM_CELL_STATUS_LABELS, type ExamMarkSheetDTO, type ExamSheetColumnDTO, type ExamSheetRowDTO } from '@shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { ConflictNote, SaveLineText } from './sheet-tools';
import { keyOf, statusWords, type SheetEditor } from './sheet-editor';

/**
 * The marks sheet on a phone: one student at a time, a big number box with the number keyboard, the status as buttons, and Next Student /
 * Previous. No wide table squeezed onto a small screen.
 */

const CODES = ['AB', 'EX', 'LT'] as const;

function LevelButtons({ column, value, onPick, label }: { column: ExamSheetColumnDTO; value: string; onPick: (code: string) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {column.levels.map((l) => (
        <button
          key={l.code}
          type="button"
          aria-pressed={value.toUpperCase() === l.code.toUpperCase()}
          onClick={() => onPick(l.code)}
          className={cn('min-h-11 rounded-control border px-3 text-sm font-semibold', value.toUpperCase() === l.code.toUpperCase() ? 'border-brand bg-brand text-white' : 'border-control bg-white')}
        >
          {l.code} <span className="font-normal">{l.label}</span>
        </button>
      ))}
    </div>
  );
}

function PhoneCell({ sheet, row, column, editor, onExempt }: { sheet: ExamMarkSheetDTO; row: ExamSheetRowDTO; column: ExamSheetColumnDTO; editor: SheetEditor; onExempt: () => void }) {
  const cell = row.cells[column.key];
  const k = keyOf(row.studentId, column.key);
  const value = editor.valueOf(row.studentId, column.key);
  const error = editor.errors[k];
  const locked = !sheet.canEdit || Boolean(cell?.locked);
  const label = `${column.name} for ${row.fullName}`;
  const set = (v: string) => {
    editor.edit(row.studentId, column.key, v);
    if (v === 'EX' && !(editor.edits[k]?.reason ?? cell?.reason)) onExempt();
  };
  const words = error ? null : statusWords(column, value);
  const rubric = column.kind === 'RUBRIC' ? column.criteria.map((_, i) => value.split('/')[i] ?? '') : [];

  return (
    <section aria-label={column.name} className="space-y-2 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <p className="text-sm font-bold">
        {column.name}
        {column.maxMarks !== null && <span className="font-normal text-muted"> (out of {column.maxMarks})</span>}
        {column.private && <span className="font-normal text-muted"> (private)</span>}
      </p>
      {column.kind === 'MARKS' && (
        <input
          aria-label={label}
          inputMode="decimal"
          autoComplete="off"
          readOnly={locked}
          value={value}
          aria-invalid={error ? true : undefined}
          onChange={(e) => editor.edit(row.studentId, column.key, e.target.value)}
          className={cn('h-14 w-full rounded-control border px-4 text-center text-2xl font-bold tabular-nums outline-none focus:border-brand focus:ring-4 focus:ring-brand/15', error ? 'border-danger' : 'border-control', locked && 'bg-canvas text-muted')}
        />
      )}
      {column.kind === 'GRADE' && !locked && <LevelButtons column={column} value={value} onPick={set} label={label} />}
      {column.kind === 'RUBRIC' &&
        column.criteria.map((point, i) => (
          <div key={point} className="space-y-1">
            <p className="text-[13px] font-semibold">{point}</p>
            {!locked && <LevelButtons column={column} value={rubric[i] ?? ''} label={`${point}: ${row.fullName}`} onPick={(code) => set(rubric.map((x, j) => (j === i ? code : x)).join('/'))} />}
          </div>
        ))}
      {column.kind === 'COMMENT' && (
        <>
          <textarea aria-label={label} rows={3} readOnly={locked} maxLength={column.maxLength ?? undefined} value={value} onChange={(e) => editor.edit(row.studentId, column.key, e.target.value)} className="w-full rounded-control border border-control px-3 py-2 text-base outline-none focus:border-brand" />
          {column.maxLength && <p className="text-[12px] text-muted">{value.length} / {column.maxLength}</p>}
        </>
      )}
      {(column.kind === 'GRADE' || column.kind === 'RUBRIC') && locked && <p className="text-lg font-bold">{value || '—'}</p>}
      {column.allowsCodes && !locked && (
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label={`Status: ${label}`}>
          {CODES.map((code) => (
            <button key={code} type="button" aria-pressed={value.toUpperCase() === code} onClick={() => set(code)} className={cn('min-h-11 rounded-control border px-1 text-[13px] font-semibold', value.toUpperCase() === code ? 'border-ink bg-ink text-white' : 'border-control bg-white')}>
              {EXAM_CELL_STATUS_LABELS[code]}
            </button>
          ))}
          <button type="button" onClick={() => editor.edit(row.studentId, column.key, '')} className="min-h-11 rounded-control border border-control bg-white px-1 text-[13px] font-semibold">
            Clear
          </button>
        </div>
      )}
      {error && <p className="text-[13px] font-semibold text-danger">{error}</p>}
      {words && <p className="text-[13px] text-muted">{words}</p>}
      {cell?.suggestion === 'AB' && value === '' && !locked && (
        <button type="button" className="text-[13px] font-semibold text-brand hover:underline" onClick={() => set('AB')}>
          Absent on exam day · Use AB
        </button>
      )}
      {value.toUpperCase() === 'EX' && !locked && (
        <button type="button" className="block text-[13px] font-semibold text-brand hover:underline" onClick={onExempt}>
          {editor.edits[k]?.reason ?? cell?.reason ? 'Change Reason' : 'Add Reason (needed)'}
        </button>
      )}
      {cell?.returned && <p className="text-[13px] font-semibold text-warning">Sent back: please check</p>}
      <ConflictNote editor={editor} studentId={row.studentId} partKey={column.key} />
    </section>
  );
}

export function PhoneEntry({ sheet, editor, rows, filterBar, onExempt }: { sheet: ExamMarkSheetDTO; editor: SheetEditor; rows: ExamSheetRowDTO[]; filterBar: ReactNode; onExempt: (studentId: string, partKey: string) => void }) {
  const [index, setIndex] = useState(0);
  const at = Math.min(index, Math.max(0, rows.length - 1));
  const row = rows[at];
  return (
    <div className="space-y-3" data-testid="phone-entry">
      {filterBar}
      {!row ? (
        <p className="rounded-card border border-line bg-white px-4 py-6 text-center text-sm text-muted">No students match. Choose “Everyone” or clear the search.</p>
      ) : (
        <Card className="space-y-3 p-4" aria-label={`Student ${at + 1} of ${rows.length}`}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[13px] font-semibold text-muted">
                Student {at + 1} of {rows.length}
                {row.rollNumber ? ` · Roll ${row.rollNumber}` : ''}
              </p>
              <h2 className="text-xl font-extrabold">{row.fullName}</h2>
            </div>
            <SaveLineText line={editor.line} unsaved={editor.unsaved} problems={Object.keys(editor.errors).length} />
          </div>
          {sheet.columns.map((c) => (
            <PhoneCell key={c.key} sheet={sheet} row={row} column={c} editor={editor} onExempt={() => onExempt(row.studentId, c.key)} />
          ))}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button variant="outline" size="lg" disabled={at === 0} onClick={() => setIndex(at - 1)}>
              <ChevronLeft aria-hidden="true" /> Previous
            </Button>
            <Button size="lg" disabled={at >= rows.length - 1} onClick={() => setIndex(at + 1)}>
              Next Student <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
