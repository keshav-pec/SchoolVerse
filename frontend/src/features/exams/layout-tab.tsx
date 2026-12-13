import { useMemo, useState } from 'react';
import { CheckCircle2, Copy, Plus, Save, Trash2 } from 'lucide-react';
import { EXAM_LAYOUT_BLOCKS, EXAM_LAYOUT_BLOCK_LABELS, EXAM_LAYOUT_STARTERS, EXAM_LAYOUT_STARTER_LABELS, type ExamLayoutContent, type ExamLayoutDTO, type ExamLayoutPreviewDTO, type ExamLayoutStarter } from '@shared';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextField, TextareaField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { examApi, useExamMutation, useLayoutPreview, useLayouts } from './api';
import { COPY } from './help-copy';

const contentOf = (l: ExamLayoutDTO): ExamLayoutContent => ({ name: l.name, blocks: { ...l.blocks }, title: l.title, signatures: l.signatures.map((s) => ({ ...s })), footerText: l.footerText });

function StarterCards({ value, onChange }: { value: ExamLayoutStarter; onChange: (v: ExamLayoutStarter) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Layout to start from">
      {EXAM_LAYOUT_STARTERS.map((s) => (
        <label key={s} className={cn('flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2.5 text-sm', value === s ? 'border-brand bg-brand-soft' : 'border-line')}>
          <input type="radio" name="layout-starter" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={value === s} onChange={() => onChange(s)} />
          <span>
            <b className="block font-semibold">{EXAM_LAYOUT_STARTER_LABELS[s].label}</b>
            <span className="text-[13px] text-muted">{EXAM_LAYOUT_STARTER_LABELS[s].help}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** A report card drawn from the layout being edited and a made-up student, so changes show at once. */
export function LayoutPreview({ content, sample, schoolName }: { content: ExamLayoutContent; sample: ExamLayoutPreviewDTO['sample'] | undefined; schoolName: string }) {
  const b = content.blocks;
  if (!sample) return <Skeleton className="h-80 rounded-card" />;
  return (
    <div className="rounded-xl border border-line bg-white p-4 text-[13px] shadow-card" aria-label="Report card preview" role="figure">
      {b.schoolHeader && (
        <header className="border-b border-line pb-2 text-center">
          <p className="text-base font-extrabold">{schoolName}</p>
          <p className="font-semibold text-muted">{content.title || 'Report card'}</p>
        </header>
      )}
      {b.studentDetails && (
        <p className="mt-2">
          <b>{sample.studentName}</b> · {sample.classLabel} · Roll {sample.rollNumber}
        </p>
      )}
      {b.marksTable && (
        <table className="mt-2 w-full">
          <thead>
            <tr className="text-left text-muted">
              <th className="py-0.5 font-semibold">Subject</th>
              {b.partColumns && <th className="py-0.5 font-semibold">Parts</th>}
              <th className="py-0.5 font-semibold">Total</th>
              <th className="py-0.5 font-semibold">Grade</th>
            </tr>
          </thead>
          <tbody>
            {sample.subjects.map((s) => (
              <tr key={s.name} className="border-t border-line">
                <td className="py-0.5">{s.name}</td>
                {b.partColumns && <td className="py-0.5">{s.parts.map((p) => `${p.name} ${p.marks}/${p.outOf}`).join(' · ')}</td>}
                <td className="py-0.5">{s.total}</td>
                <td className="py-0.5">{s.grade}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {b.gradeKey && <p className="mt-2 text-muted">Grade key: A1 91–100 · A2 81–90 · B1 71–80 …</p>}
      {b.attendance && <p className="mt-1">Attendance: {sample.attendance}</p>}
      {b.coScholastic && <p className="mt-1">Co-scholastic: Art A · Sports B</p>}
      {b.remarks && <p className="mt-1">Remarks: {sample.remarks}</p>}
      {b.outcome && (
        <p className="mt-1">
          Result: <b>{sample.outcome}</b>
        </p>
      )}
      {b.signatures && content.signatures.length > 0 && (
        <div className="mt-4 flex flex-wrap justify-between gap-4">
          {content.signatures.map((s, i) => (
            <p key={i} className="min-w-24 border-t border-ink/40 pt-1 text-center">
              {s.label}
              {s.name ? <span className="block text-muted">{s.name}</span> : null}
            </p>
          ))}
        </div>
      )}
      {b.footer && content.footerText && <p className="mt-3 border-t border-line pt-2 text-center text-muted">{content.footerText}</p>}
    </div>
  );
}

function LayoutEditor({ layout, schoolName }: { layout: ExamLayoutDTO; schoolName: string }) {
  const { can } = useAuth();
  const canEdit = can('exam:setup') && layout.status === 'DRAFT';
  const canApprove = can('exam:setup') || can('exam:result:approve');
  const [c, setC] = useState<ExamLayoutContent>(() => contentOf(layout));
  const [error, setError] = useState<string | null>(null);
  const preview = useLayoutPreview(layout.layoutId);
  const dirty = JSON.stringify(c) !== JSON.stringify(contentOf(layout));
  const save = useExamMutation(() => examApi.saveLayout(layout.layoutId, layout.revision, c), { quiet: true, success: 'Layout saved.' });
  const approve = useExamMutation(() => examApi.approveLayout(layout.layoutId, layout.revision), { quiet: true, success: 'Layout approved.' });
  const newVersion = useExamMutation(() => examApi.newLayoutVersion(layout.layoutId), { success: 'New version started. Change it, then have it approved.' });
  const run = (m: { mutate: (v: undefined, o: { onError: (e: unknown) => void }) => void }) => {
    setError(null);
    m.mutate(undefined, { onError: (e) => setError(messageFor(e)) });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
      <Card aria-label="Layout settings">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-bold">{layout.name}</h2>
          <Badge tone={layout.status === 'APPROVED' ? 'success' : layout.status === 'DRAFT' ? 'sun' : 'neutral'}>
            {layout.status === 'APPROVED' ? `Approved · version ${layout.versionNumber}` : layout.status === 'DRAFT' ? `Draft · version ${layout.versionNumber}` : 'Old version'}
          </Badge>
          {layout.approvedAt && <span className="text-[13px] text-muted">on {formatDateOnly(layout.approvedAt)}</span>}
        </div>
        {error && (
          <Alert tone="danger" className="mt-3">
            {error}
          </Alert>
        )}
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="Layout name" required value={c.name} maxLength={60} disabled={!canEdit} onChange={(e) => setC({ ...c, name: e.target.value })} />
            <TextField label="Title on the card" value={c.title} maxLength={80} disabled={!canEdit} onChange={(e) => setC({ ...c, title: e.target.value })} hint="Optional. Example: Half-Yearly Report 2026-27." />
          </div>
          <fieldset>
            <legend className="text-sm font-semibold">What the card shows</legend>
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {EXAM_LAYOUT_BLOCKS.map((k) => (
                <label key={k} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={c.blocks[k]} disabled={!canEdit} onChange={(e) => setC({ ...c, blocks: { ...c.blocks, [k]: e.target.checked } })} />
                  {EXAM_LAYOUT_BLOCK_LABELS[k]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-sm font-semibold">Signatures</legend>
            <ul className="mt-2 space-y-2">
              {c.signatures.map((s, i) => (
                <li key={i} className="flex items-center gap-2">
                  <Input aria-label={`Signature ${i + 1} title`} className="h-9" placeholder="Class Teacher" value={s.label} maxLength={40} disabled={!canEdit} onChange={(e) => setC({ ...c, signatures: c.signatures.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                  <Input aria-label={`Signature ${i + 1} name`} className="h-9" placeholder="Name (optional)" value={s.name} maxLength={60} disabled={!canEdit} onChange={(e) => setC({ ...c, signatures: c.signatures.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                  {canEdit && (
                    <Button size="icon-sm" variant="ghost" aria-label={`Remove signature ${s.label || i + 1}`} onClick={() => setC({ ...c, signatures: c.signatures.filter((_, j) => j !== i) })}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {canEdit && c.signatures.length < 4 && (
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setC({ ...c, signatures: [...c.signatures, { label: 'Principal', name: '' }] })}>
                <Plus aria-hidden="true" /> Add Signature
              </Button>
            )}
          </fieldset>
          <TextareaField label="Footer" rows={2} value={c.footerText} maxLength={300} disabled={!canEdit} onChange={(e) => setC({ ...c, footerText: e.target.value })} hint="Optional. Example: This is a school assessment." />
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {canEdit && (
            <Button variant="outline" onClick={() => run(save)} loading={save.isPending} loadingText="Saving…" disabled={!dirty || !c.name.trim()}>
              <Save aria-hidden="true" /> Save Layout
            </Button>
          )}
          {layout.status === 'DRAFT' && canApprove && (
            <Button onClick={() => run(approve)} loading={approve.isPending} loadingText="Approving…" disabled={dirty}>
              <CheckCircle2 aria-hidden="true" /> Approve Layout
            </Button>
          )}
          {layout.status === 'APPROVED' && can('exam:setup') && (
            <Button variant="outline" onClick={() => newVersion.mutate(undefined)} loading={newVersion.isPending} loadingText="Starting…">
              <Copy aria-hidden="true" /> Make A New Version
            </Button>
          )}
        </div>
        {layout.status === 'DRAFT' && <p className="mt-2 text-right text-[13px] text-muted">{dirty ? 'Save your changes before approving.' : 'A second person approves the layout; the person who changed it cannot.'}</p>}
      </Card>
      <div>
        <p className="mb-2 text-sm font-semibold">Preview with a sample student</p>
        <LayoutPreview content={c} sample={preview.data?.sample} schoolName={schoolName} />
      </div>
    </div>
  );
}

/** The Report Card Layout tab under Exam Rules. */
export function LayoutTab({ locationId, sessionId, schoolName }: { locationId: string; sessionId: string; schoolName: string }) {
  const { can } = useAuth();
  const q = useLayouts(locationId, sessionId);
  const [starter, setStarter] = useState<ExamLayoutStarter>('MARKS_REPORT');
  const [adding, setAdding] = useState(false);
  const [family, setFamily] = useState('');
  const create = useExamMutation(() => examApi.createLayout({ locationId, academicSessionId: sessionId, starter }), { success: 'Layout created. Change it, then have it approved.' });

  /** The newest version of each layout. */
  const latest = useMemo(() => {
    const out = new Map<string, ExamLayoutDTO>();
    for (const l of q.data ?? []) if (!out.has(l.familyId) || out.get(l.familyId)!.versionNumber < l.versionNumber) out.set(l.familyId, l);
    return [...out.values()];
  }, [q.data]);
  const current = latest.find((l) => l.familyId === family) ?? latest[0];

  if (q.isLoading) return <Skeleton className="h-64 rounded-card" />;
  const picker = (
    <Card aria-label="Start a layout">
      <HelpHeading title={latest.length ? 'Add another layout' : 'Pick a layout to start from'} help={<p>Three examples. Each one can show or hide blocks; you can change it before it is approved.</p>} helpLabel="About layouts" className="text-base font-bold" />
      <div className="mt-3">
        <StarterCards value={starter} onChange={setStarter} />
      </div>
      <div className="mt-3 flex justify-end gap-2">
        {latest.length > 0 && (
          <Button variant="outline" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        )}
        <Button onClick={() => create.mutate(undefined, { onSuccess: (l) => (setFamily(l.familyId), setAdding(false)) })} loading={create.isPending} loadingText="Creating…">
          Create Layout
        </Button>
      </div>
    </Card>
  );

  return (
    <div className="space-y-4">
      <TabIntro title="Report Card Layout" need="required">
        <p>{COPY.layoutIntro}</p>
      </TabIntro>
      {latest.length === 0 ? (
        can('exam:setup') ? picker : <Alert tone="info">No layout yet. The School Admin picks one.</Alert>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            {latest.length > 1 && (
              <ComboboxField label="Layout" containerClassName="w-72" value={current!.familyId} onChange={setFamily} options={latest.map((l) => ({ value: l.familyId, label: l.name, hint: l.status === 'APPROVED' ? 'Approved' : 'Draft' }))} searchPlaceholder="Search layouts…" />
            )}
            {can('exam:setup') && !adding && (
              <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                <Plus aria-hidden="true" /> Add Another Layout
              </Button>
            )}
          </div>
          {adding && picker}
          <LayoutEditor key={`${current!.layoutId}:${current!.revision}`} layout={current!} schoolName={schoolName} />
        </>
      )}
    </div>
  );
}
