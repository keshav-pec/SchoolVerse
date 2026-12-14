import type { ReactNode } from 'react';
import { EXAM_REMARK_PHRASES, type ExamMarkSheetDTO, type ExamSheetRowDTO } from '@shared';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { cn } from '@/lib/utils';
import { ConflictNote } from './sheet-tools';
import { keyOf, type SheetEditor } from './sheet-editor';

/**
 * The class teacher's Remarks sheet: one card per student with a phrase picker and the remark shown on the report card, plus a private
 * note that parents never see. It saves and submits like a marks sheet.
 */

const PHRASES = EXAM_REMARK_PHRASES.map((p) => ({ value: p, label: p }));

function Box({ sheet, row, partKey, editor, label, caption, rows }: { sheet: ExamMarkSheetDTO; row: ExamSheetRowDTO; partKey: string; editor: SheetEditor; label: string; caption: string; rows: number }) {
  const column = sheet.columns.find((c) => c.key === partKey);
  if (!column) return null;
  const k = keyOf(row.studentId, partKey);
  const value = editor.valueOf(row.studentId, partKey);
  const locked = !sheet.canEdit || Boolean(row.cells[partKey]?.locked);
  const error = editor.errors[k];
  return (
    <div className="min-w-0 flex-1">
      <p className="flex justify-between text-[12px] font-semibold text-muted">
        <span>
          {caption}
          {column.required && (
            <span aria-hidden="true" className="ml-0.5 text-danger">
              *
            </span>
          )}
        </span>
        {column.maxLength && (
          <span>
            {value.length} / {column.maxLength}
          </span>
        )}
      </p>
      <textarea
        aria-label={label}
        rows={rows}
        readOnly={locked}
        maxLength={column.maxLength ?? undefined}
        value={value}
        onChange={(e) => editor.edit(row.studentId, partKey, e.target.value)}
        className={cn('mt-0.5 w-full rounded-control border px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15', error ? 'border-danger' : editor.edits[k] ? 'border-brand/50 bg-sun-soft/30' : 'border-control', locked && 'bg-canvas text-muted')}
      />
      {error && <p className="text-[12px] font-semibold text-danger">{error}</p>}
      {row.cells[partKey]?.returned && <p className="text-[12px] font-semibold text-warning">Sent back: please check</p>}
      <ConflictNote editor={editor} studentId={row.studentId} partKey={partKey} />
    </div>
  );
}

export function RemarksView({ sheet, editor, rows, filterBar }: { sheet: ExamMarkSheetDTO; editor: SheetEditor; rows: ExamSheetRowDTO[]; filterBar: ReactNode }) {
  const hasPrivate = sheet.columns.some((c) => c.key === 'PRIVATE');
  return (
    <div className="space-y-3">
      {filterBar}
      <ul className="space-y-2">
        {rows.map((row) => {
          const locked = !sheet.canEdit || Boolean(row.cells.REMARK?.locked);
          return (
            <li key={row.studentId} aria-label={row.fullName}>
              <Card className="p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">
                    <span className="mr-2 text-muted tabular-nums">{row.rollNumber ?? '–'}</span>
                    {row.fullName}
                  </p>
                  {!locked && (
                    <Combobox
                      aria-label={`Phrase for ${row.fullName}`}
                      className="w-full sm:w-80"
                      value=""
                      placeholder="Pick a phrase…"
                      searchPlaceholder="Search phrases…"
                      options={PHRASES}
                      onChange={(phrase) => phrase && editor.edit(row.studentId, 'REMARK', phrase)}
                    />
                  )}
                </div>
                <div className="mt-2 flex flex-col gap-3 sm:flex-row">
                  <Box sheet={sheet} row={row} partKey="REMARK" editor={editor} label={`Remark for ${row.fullName}`} caption="Shown on the report card" rows={2} />
                  {hasPrivate && <Box sheet={sheet} row={row} partKey="PRIVATE" editor={editor} label={`Private note for ${row.fullName}`} caption="Private note (never shown to parents)" rows={2} />}
                </div>
              </Card>
            </li>
          );
        })}
      </ul>
      {rows.length === 0 && <p className="rounded-card border border-line bg-white px-4 py-6 text-center text-sm text-muted">No students match. Choose “Everyone” or clear the search.</p>}
    </div>
  );
}
