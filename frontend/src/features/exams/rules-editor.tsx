import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, CircleAlert, Plus, Trash2, TriangleAlert } from 'lucide-react';
import {
  EXAM_ABSENT_RULES,
  EXAM_ABSENT_RULE_LABELS,
  EXAM_PART_KINDS,
  EXAM_PART_KIND_LABELS,
  EXAM_ROUNDING_RULES,
  EXAM_ROUNDING_RULE_LABELS,
  EXAM_SUPPLEMENTARY_RULES,
  EXAM_SUPPLEMENTARY_RULE_LABELS,
  type ExamClassRulesDTO,
  type ExamPartDTO,
  type ExamRuleProblemDTO,
  type ExamRulesContent,
  type ExamRulesOverviewDTO,
  type ExamSubjectRulesDTO,
} from '@shared';
import { HelpHeading } from '@/components/sv/help';
import { cn } from '@/lib/utils';
import { Modal } from '@/components/sv/modal';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InfoTip } from '@/components/ui/tooltip';
import { useSubjectOfferingsOf } from '../academic/api';
import { TickChips } from './bits';
import { COPY } from './help-copy';

/**
 * The Exam Rules tabs. Each works on the whole content held by the page, so Save Draft sends one copy. Problems come from the server
 * (it checks the draft on every save) and show beside the subject or table they belong to.
 */

export interface EditorProps {
  content: ExamRulesContent;
  set: (next: ExamRulesContent) => void;
  readOnly: boolean;
  problems: ExamRuleProblemDTO[];
  names: { classes: Record<string, string>; subjects: Record<string, string> };
  overview: ExamRulesOverviewDTO;
  /** Remembers a subject's name when it is added, until the next save brings the server's names. */
  nameSubject: (subjectId: string, name: string) => void;
}

const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));
const numText = (v: number | null | undefined) => (v === null || v === undefined || Number.isNaN(v) ? '' : String(v));
const groupName = (g: ExamClassRulesDTO, names: EditorProps['names']) => g.classOfferingIds.map((id) => names.classes[id] ?? 'Class').join(', ') || 'No classes yet';

/** Problems at or under a path (`classes.0.subjects.2`). */
const under = (problems: ExamRuleProblemDTO[], path: string) => problems.filter((p) => p.path === path || p.path.startsWith(`${path}.`));

function InlineProblems({ problems }: { problems: ExamRuleProblemDTO[] }) {
  if (problems.length === 0) return null;
  return (
    <ul className="mt-1.5 space-y-1">
      {problems.map((p, i) => (
        <li key={`${p.code}-${i}`} role={p.severity === 'ERROR' ? 'alert' : undefined} className={`flex items-start gap-1.5 text-[13px] font-medium ${p.severity === 'ERROR' ? 'text-danger' : 'text-warning'}`}>
          {p.severity === 'ERROR' ? <CircleAlert className="mt-0.5 size-[14px] shrink-0" aria-hidden="true" /> : <TriangleAlert className="mt-0.5 size-[14px] shrink-0" aria-hidden="true" />}
          {p.message}
        </li>
      ))}
    </ul>
  );
}

function updateGroup(content: ExamRulesContent, gi: number, fn: (g: ExamClassRulesDTO) => ExamClassRulesDTO): ExamRulesContent {
  return { ...content, classes: content.classes.map((g, i) => (i === gi ? fn(g) : g)) };
}
function updateSubject(content: ExamRulesContent, gi: number, si: number, fn: (s: ExamSubjectRulesDTO) => ExamSubjectRulesDTO): ExamRulesContent {
  return updateGroup(content, gi, (g) => ({ ...g, subjects: g.subjects.map((s, i) => (i === si ? fn(s) : s)) }));
}
function nextKey(used: string[], prefix: string) {
  for (let n = 1; ; n++) if (!used.includes(`${prefix}${n}`)) return `${prefix}${n}`;
}

const newPart = (used: string[]): ExamPartDTO => ({ key: nextKey(used, 'P'), name: 'New part', kind: 'MARKS', maxMarks: 20, weight: null, countsInTotal: true, passMarks: null, needsSitting: false, levelScaleKey: null, criteria: [], maxLength: null });

// ───────────────────────────────────────────────────────────── Subjects & Parts

const PART_GRID = 'sm:grid-cols-[1.3fr_1.2fr_0.7fr_0.7fr_auto_auto_auto]';

/** Column names over the part rows (wide screens; each box also says what it is to screen readers). */
function PartHeadings({ weighted }: { weighted: boolean }) {
  return (
    <div aria-hidden="true" className={cn('hidden gap-2 px-2.5 text-[12px] font-semibold text-muted sm:grid', PART_GRID)}>
      <span>Part</span>
      <span>What it holds</span>
      <span>Out of</span>
      <span>{weighted ? 'Share of 100' : ''}</span>
      <span>Exam day</span>
      <span>Total</span>
      <span className="w-8" />
    </div>
  );
}

function PartRow({ part, weighted, readOnly, levelOptions, onChange, onRemove, subject }: { part: ExamPartDTO; weighted: boolean; readOnly: boolean; levelOptions: { value: string; label: string }[]; onChange: (p: ExamPartDTO) => void; onRemove: () => void; subject: string }) {
  const label = `${subject} ${part.name}`;
  return (
    <div className={cn("grid grid-cols-2 items-center gap-2 rounded-xl bg-canvas px-2.5 py-2", PART_GRID)}>
      <Input aria-label={`Part name: ${label}`} placeholder="Part name" className="h-9" value={part.name} maxLength={40} disabled={readOnly} onChange={(e) => onChange({ ...part, name: e.target.value })} />
      <Combobox
        aria-label={`What ${label} holds`}
        className="h-9"
        value={part.kind}
        disabled={readOnly}
        onChange={(v) => {
          const kind = v as ExamPartDTO['kind'];
          onChange({ ...part, kind, maxMarks: kind === 'MARKS' ? (part.maxMarks ?? 20) : null, passMarks: kind === 'MARKS' ? part.passMarks : null, countsInTotal: kind === 'MARKS' ? part.countsInTotal : false, levelScaleKey: kind === 'GRADE' || kind === 'RUBRIC' ? (part.levelScaleKey ?? levelOptions[0]?.value ?? null) : null, maxLength: kind === 'COMMENT' ? (part.maxLength ?? 300) : null });
        }}
        options={EXAM_PART_KINDS.map((k) => ({ value: k, label: EXAM_PART_KIND_LABELS[k].label }))}
        searchPlaceholder="Search…"
      />
      {part.kind === 'MARKS' ? (
        <Input aria-label={`Out of: ${label}`} placeholder="Out of" className="h-9" type="number" min={0} step="any" value={numText(part.maxMarks)} disabled={readOnly} onChange={(e) => onChange({ ...part, maxMarks: numOrNull(e.target.value) })} />
      ) : part.kind === 'GRADE' || part.kind === 'RUBRIC' ? (
        <Combobox aria-label={`Levels for ${label}`} className="h-9" value={part.levelScaleKey ?? ''} disabled={readOnly} onChange={(v) => onChange({ ...part, levelScaleKey: v || null })} options={levelOptions} searchPlaceholder="Search…" placeholder="Levels…" />
      ) : (
        <span className="text-[13px] text-muted">No marks</span>
      )}
      {weighted && part.kind === 'MARKS' ? (
        <Input aria-label={`Share of 100: ${label}`} placeholder="Share" className="h-9" type="number" min={0} max={100} step="any" value={numText(part.weight)} disabled={readOnly} onChange={(e) => onChange({ ...part, weight: numOrNull(e.target.value) })} />
      ) : (
        <span className="hidden sm:block" />
      )}
      <label className="flex items-center gap-1.5 text-[13px]" title="Students write this part on a set day in an exam room. Leave it off for class work like projects.">
        <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={part.needsSitting} disabled={readOnly} onChange={(e) => onChange({ ...part, needsSitting: e.target.checked })} />
        Has a paper
      </label>
      <label className="flex items-center gap-1.5 text-[13px]" title="Tick to add this part's marks into the subject total.">
        <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={part.countsInTotal} disabled={readOnly || part.kind !== 'MARKS'} onChange={(e) => onChange({ ...part, countsInTotal: e.target.checked })} />
        Add to total
      </label>
      {!readOnly ? (
        <Button size="icon-sm" variant="ghost" aria-label={`Remove ${label}`} onClick={onRemove}>
          <Trash2 aria-hidden="true" />
        </Button>
      ) : (
        <span />
      )}
    </div>
  );
}

function SubjectCard({ subject, gi, si, p }: { subject: ExamSubjectRulesDTO; gi: number; si: number; p: EditorProps }) {
  const name = p.names.subjects[subject.subjectId] ?? 'Subject';
  const weighted = subject.weighting === 'WEIGHTED';
  const set = (fn: (s: ExamSubjectRulesDTO) => ExamSubjectRulesDTO) => p.set(updateSubject(p.content, gi, si, fn));
  const levelOptions = p.content.levelScales.map((s) => ({ value: s.key, label: s.name }));
  const marks = subject.parts.filter((x) => x.kind === 'MARKS' && x.countsInTotal);
  const summary = marks.length ? marks.map((x) => `${x.name} ${weighted ? `${x.weight ?? '?'}%` : (x.maxMarks ?? '?')}`).join(' + ') : 'No marks';
  return (
    <li className="rounded-xl border border-line p-3" aria-label={`Subject ${name}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <b className="font-semibold">{name}</b> <span className="text-muted">· {summary}</span>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Combobox
            aria-label={`How ${name} adds up`}
            className="h-9 w-56"
            value={subject.weighting}
            disabled={p.readOnly}
            onChange={(v) => set((s) => ({ ...s, weighting: v as ExamSubjectRulesDTO['weighting'], parts: s.parts.map((x) => ({ ...x, weight: v === 'WEIGHTED' && x.kind === 'MARKS' ? (x.weight ?? x.maxMarks) : null })) }))}
            options={[
              { value: 'RAW', label: 'Add the marks', hint: '80 + 20' },
              { value: 'WEIGHTED', label: 'Share of 100', hint: 'weights' },
            ]}
            searchPlaceholder="Search…"
          />
          <label className="flex items-center gap-1.5 text-[13px]">
            <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={subject.inTotal} disabled={p.readOnly} onChange={(e) => set((s) => ({ ...s, inTotal: e.target.checked }))} />
            Counts in the exam total
          </label>
          {!p.readOnly && (
            <Button size="sm" variant="ghost" aria-label={`Remove ${name}`} onClick={() => p.set(updateGroup(p.content, gi, (g) => ({ ...g, subjects: g.subjects.filter((_, i) => i !== si) })))}>
              <Trash2 aria-hidden="true" /> Remove
            </Button>
          )}
        </div>
      </div>
      <div className="mt-2 space-y-1.5">
        {subject.parts.length > 0 && <PartHeadings weighted={weighted} />}
        {subject.parts.map((part, pi) => (
          <PartRow
            key={part.key}
            part={part}
            subject={name}
            weighted={weighted}
            readOnly={p.readOnly}
            levelOptions={levelOptions}
            onChange={(next) => set((s) => ({ ...s, parts: s.parts.map((x, i) => (i === pi ? next : x)) }))}
            onRemove={() => set((s) => ({ ...s, parts: s.parts.filter((_, i) => i !== pi) }))}
          />
        ))}
        {!p.readOnly && subject.parts.length < 8 && (
          <Button size="sm" variant="outline" onClick={() => set((s) => ({ ...s, parts: [...s.parts, newPart(s.parts.map((x) => x.key))] }))}>
            <Plus aria-hidden="true" /> Add Part
          </Button>
        )}
      </div>
      <InlineProblems problems={under(p.problems, `classes.${gi}.subjects.${si}`)} />
    </li>
  );
}

/** "Apply To Other Classes": the same rules for more classes, or a starter for them. */
function ApplyDialog({ gi, p, onClose, onStarter }: { gi: number; p: EditorProps; onClose: () => void; onStarter: (classIds: string[]) => void }) {
  const taken = new Set(p.content.classes.flatMap((g) => g.classOfferingIds));
  const options = p.overview.classes.map((c) => ({ value: c.classOfferingId, label: c.name, disabled: taken.has(c.classOfferingId), hint: taken.has(c.classOfferingId) ? 'has rules' : undefined }));
  const [picked, setPicked] = useState<string[]>([]);
  const [how, setHow] = useState<'SAME' | 'STARTER'>('SAME');
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Apply to other classes"
      description="Use these same rules for more classes, or start them from an example."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={picked.length === 0}
            onClick={() => {
              if (how === 'SAME') p.set(updateGroup(p.content, gi, (g) => ({ ...g, classOfferingIds: [...g.classOfferingIds, ...picked] })));
              else onStarter(picked);
              onClose();
            }}
          >
            Apply To Classes
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <TickChips label="Classes" required options={options} value={picked} onChange={setPicked} />
        <fieldset className="space-y-2 text-sm">
          <legend className="font-semibold">How</legend>
          <label className="flex items-start gap-2">
            <input type="radio" name="apply-how" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={how === 'SAME'} onChange={() => setHow('SAME')} />
            <span>Same rules as {groupName(p.content.classes[gi]!, p.names)}</span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="apply-how" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={how === 'STARTER'} onChange={() => setHow('STARTER')} />
            <span>Their own rules, starting from an example (you pick it next)</span>
          </label>
        </fieldset>
      </div>
    </Modal>
  );
}

function AddSubject({ group, gi, p }: { group: ExamClassRulesDTO; gi: number; p: EditorProps }) {
  const offerings = useSubjectOfferingsOf(group.classOfferingIds);
  const have = new Set(group.subjects.map((s) => s.subjectId));
  const seen = new Map<string, string>();
  for (const q of offerings) for (const o of q.data ?? []) if (!have.has(o.subjectId) && o.status === 'ACTIVE') seen.set(o.subjectId, o.subjectName);
  const options = [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  if (p.readOnly) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Combobox
        aria-label={`Add a subject to ${groupName(group, p.names)}`}
        className="h-9 w-64"
        value=""
        placeholder={options.length ? 'Add a subject…' : 'Every subject has rules'}
        disabled={options.length === 0}
        onChange={(subjectId) => {
          const name = options.find((o) => o.value === subjectId)?.label ?? 'Subject';
          p.nameSubject(subjectId, name);
          p.set(updateGroup(p.content, gi, (g) => ({ ...g, subjects: [...g.subjects, { subjectId, weighting: 'RAW', passPercent: 33, inTotal: true, parts: [{ ...newPart([]), key: 'W', name: 'Written', maxMarks: 80, needsSitting: true }] }] })));
        }}
        options={options}
        searchPlaceholder="Search subjects…"
      />
    </div>
  );
}

export function SubjectsTab(p: EditorProps & { onStarterForClasses: (classIds: string[]) => void }) {
  const [applyFor, setApplyFor] = useState<number | null>(null);
  return (
    <div className="space-y-4">
      {p.content.classes.length === 0 && <p className="text-sm text-muted">No classes have rules yet. Use Add Classes above to start from an example.</p>}
      {p.content.classes.map((g, gi) => (
        <Card key={g.key} aria-label={`Rules for ${groupName(g, p.names)}`}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-bold">{groupName(g, p.names)}</h2>
              <p className="text-[13px] text-muted">These classes share the same subjects, parts and grades.</p>
            </div>
            {!p.readOnly && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setApplyFor(gi)}>
                  Apply To Other Classes
                </Button>
                {g.classOfferingIds.length > 1 &&
                  g.classOfferingIds.map((id) => (
                    <Button key={id} size="sm" variant="ghost" aria-label={`Take ${p.names.classes[id]} out of this group`} onClick={() => p.set(updateGroup(p.content, gi, (x) => ({ ...x, classOfferingIds: x.classOfferingIds.filter((c) => c !== id) })))}>
                      {p.names.classes[id]} ×
                    </Button>
                  ))}
              </div>
            )}
          </div>
          <ul className="mt-3 space-y-2">
            {g.subjects.map((s, si) => (
              <SubjectCard key={s.subjectId} subject={s} gi={gi} si={si} p={p} />
            ))}
          </ul>
          <div className="mt-3">
            <AddSubject group={g} gi={gi} p={p} />
          </div>
          <InlineProblems problems={p.problems.filter((x) => x.path === `classes.${gi}` || x.path === `classes.${gi}.classOfferingIds` || x.path === `classes.${gi}.subjects`)} />
        </Card>
      ))}
      {applyFor !== null && <ApplyDialog gi={applyFor} p={p} onClose={() => setApplyFor(null)} onStarter={p.onStarterForClasses} />}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── Grades

export function GradesTab(p: EditorProps) {
  const scaleOptions = [{ value: '', label: 'No grades (levels and comments only)' }, ...p.content.gradeScales.map((s) => ({ value: s.key, label: s.name }))];
  const setScale = (si: number, fn: (s: ExamRulesContent['gradeScales'][number]) => ExamRulesContent['gradeScales'][number]) => p.set({ ...p.content, gradeScales: p.content.gradeScales.map((s, i) => (i === si ? fn(s) : s)) });
  const setLevels = (li: number, fn: (s: ExamRulesContent['levelScales'][number]) => ExamRulesContent['levelScales'][number]) => p.set({ ...p.content, levelScales: p.content.levelScales.map((s, i) => (i === li ? fn(s) : s)) });
  return (
    <div className="space-y-4">
      <Card aria-label="Which grades each class uses">
        <HelpHeading title="Which grades each class uses" help={<p>Subjects with marks get a grade from these bands. Classes with only levels and comments need none.</p>} helpLabel="About grades per class" className="text-base font-bold" />
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {p.content.classes.map((g, gi) => (
            <ComboboxField key={g.key} label={groupName(g, p.names)} value={g.gradeScaleKey ?? ''} disabled={p.readOnly} onChange={(v) => p.set(updateGroup(p.content, gi, (x) => ({ ...x, gradeScaleKey: v || null })))} options={scaleOptions} searchPlaceholder="Search…" />
          ))}
        </div>
      </Card>
      {p.content.gradeScales.map((scale, si) => (
        <Card key={scale.key} aria-label={`Grade scale ${scale.name}`}>
          <HelpHeading title={scale.name} help={<p>Each band runs from one percent up to another, both included. A percent between two bands (like 90.5 between 81–90 and 91–100) takes the lower band. Bands must not overlap or leave a gap of more than one mark.</p>} helpLabel={`About ${scale.name}`} className="text-base font-bold" />
          <table className="mt-3 w-full text-sm" aria-label={`Bands of ${scale.name}`}>
            <thead>
              <tr className="text-left text-[13px] text-muted">
                <th className="py-1 pr-2 font-semibold">Grade</th>
                <th className="py-1 pr-2 font-semibold">Name</th>
                <th className="py-1 pr-2 font-semibold">From %</th>
                <th className="py-1 pr-2 font-semibold">Up to %</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {scale.bands.map((b, bi) => {
                const setBand = (next: Partial<typeof b>) => setScale(si, (s) => ({ ...s, bands: s.bands.map((x, i) => (i === bi ? { ...x, ...next } : x)) }));
                return (
                  <tr key={bi}>
                    <td className="py-1 pr-2">
                      <Input aria-label={`Grade code, row ${bi + 1}`} className="h-9 w-20" value={b.code} maxLength={6} disabled={p.readOnly} onChange={(e) => setBand({ code: e.target.value })} />
                    </td>
                    <td className="py-1 pr-2">
                      <Input aria-label={`Grade name, row ${bi + 1}`} className="h-9" value={b.label} maxLength={40} disabled={p.readOnly} onChange={(e) => setBand({ label: e.target.value })} />
                    </td>
                    <td className="py-1 pr-2">
                      <Input aria-label={`From, ${b.code || `row ${bi + 1}`}`} className="h-9 w-24" type="number" step="any" value={numText(b.from)} disabled={p.readOnly} onChange={(e) => setBand({ from: Number(e.target.value) })} />
                    </td>
                    <td className="py-1 pr-2">
                      <Input aria-label={`Up to, ${b.code || `row ${bi + 1}`}`} className="h-9 w-24" type="number" step="any" value={numText(b.to)} disabled={p.readOnly} onChange={(e) => setBand({ to: Number(e.target.value) })} />
                    </td>
                    <td className="py-1">
                      {!p.readOnly && (
                        <Button size="icon-sm" variant="ghost" aria-label={`Remove grade ${b.code}`} onClick={() => setScale(si, (s) => ({ ...s, bands: s.bands.filter((_, i) => i !== bi) }))}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!p.readOnly && (
            <Button size="sm" variant="outline" className="mt-2" onClick={() => setScale(si, (s) => ({ ...s, bands: [...s.bands, { code: '', label: '', from: 0, to: 0 }] }))}>
              <Plus aria-hidden="true" /> Add Grade
            </Button>
          )}
          <InlineProblems problems={under(p.problems, `gradeScales.${si}`)} />
        </Card>
      ))}
      {p.content.levelScales.map((scale, li) => (
        <Card key={scale.key} aria-label={`Levels ${scale.name}`}>
          <HelpHeading title={scale.name} help={<p>Levels for parts marked with a level (Grade only, Rubric) and for co-scholastic areas. No marks, no percentage.</p>} helpLabel={`About ${scale.name}`} className="text-base font-bold" />
          <ul className="mt-3 flex flex-wrap gap-2">
            {scale.levels.map((l, i) => (
              <li key={i} className="flex items-center gap-1.5">
                <Input aria-label={`Level code ${i + 1} of ${scale.name}`} className="h-9 w-16" value={l.code} maxLength={6} disabled={p.readOnly} onChange={(e) => setLevels(li, (s) => ({ ...s, levels: s.levels.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)) }))} />
                <Input aria-label={`Level name ${i + 1} of ${scale.name}`} className="h-9 w-36" value={l.label} maxLength={40} disabled={p.readOnly} onChange={(e) => setLevels(li, (s) => ({ ...s, levels: s.levels.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) }))} />
              </li>
            ))}
          </ul>
          <InlineProblems problems={under(p.problems, `levelScales.${li}`)} />
        </Card>
      ))}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── Pass Marks

export function PassMarksTab(p: EditorProps) {
  return (
    <div className="space-y-4">
      {p.content.classes.map((g, gi) => (
        <Card key={g.key} aria-label={`Pass marks for ${groupName(g, p.names)}`}>
          <HelpHeading title={`Pass marks: ${groupName(g, p.names)}`} help={<p>The subject pass mark is a percent of the subject total. A part can also have its own pass mark in marks, so passing the total does not hide failing a part. Leave a box empty for no pass mark.</p>} helpLabel="About pass marks" className="text-base font-bold" />
          <ul className="mt-3 divide-y divide-line">
            {g.subjects.map((s, si) => {
              const name = p.names.subjects[s.subjectId] ?? 'Subject';
              const marked = s.parts.filter((x) => x.kind === 'MARKS');
              return (
                <li key={s.subjectId} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center">
                  <b className="w-40 shrink-0 text-sm font-semibold">{name}</b>
                  <label className="flex items-center gap-2 text-[13px]">
                    Subject %
                    <Input aria-label={`Pass mark % for ${name}`} className="h-9 w-20" type="number" min={0} max={100} step="any" value={numText(s.passPercent)} disabled={p.readOnly} onChange={(e) => p.set(updateSubject(p.content, gi, si, (x) => ({ ...x, passPercent: numOrNull(e.target.value) })))} />
                  </label>
                  {marked.map((part) => (
                    <label key={part.key} className="flex items-center gap-2 text-[13px]">
                      {part.name} (of {part.maxMarks ?? '?'})
                      <Input aria-label={`Pass mark for ${name} ${part.name}`} className="h-9 w-20" type="number" min={0} step="any" placeholder="None" value={numText(part.passMarks)} disabled={p.readOnly} onChange={(e) => p.set(updateSubject(p.content, gi, si, (x) => ({ ...x, parts: x.parts.map((y) => (y.key === part.key ? { ...y, passMarks: numOrNull(e.target.value) } : y)) })))} />
                    </label>
                  ))}
                </li>
              );
            })}
          </ul>
        </Card>
      ))}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── How Exams Add Up

export function CombineTab(p: EditorProps) {
  return (
    <div className="space-y-4">
      {p.content.classes.map((g, gi) => {
        const total = g.combine.reduce((sum, c) => sum + Math.round((c.weight || 0) * 100), 0) / 100;
        const setRows = (combine: ExamClassRulesDTO['combine']) => p.set(updateGroup(p.content, gi, (x) => ({ ...x, combine })));
        return (
          <Card key={g.key} aria-label={`How exams add up for ${groupName(g, p.names)}`}>
            <HelpHeading title={`How exams add up: ${groupName(g, p.names)}`} help={<p>{COPY.combineHelp}</p>} helpLabel="About how exams add up" className="text-base font-bold" />
            <ul className="mt-3 space-y-2">
              {g.combine.map((c, ci) => (
                <li key={c.key} className="flex items-center gap-2">
                  <Input aria-label={`Name of part ${ci + 1}`} className="h-9 max-w-60" value={c.label} maxLength={40} disabled={p.readOnly} onChange={(e) => setRows(g.combine.map((x, i) => (i === ci ? { ...x, label: e.target.value } : x)))} />
                  <Input aria-label={`Weight of ${c.label || `part ${ci + 1}`}`} className="h-9 w-24" type="number" min={0} max={100} step="any" value={numText(c.weight)} disabled={p.readOnly} onChange={(e) => setRows(g.combine.map((x, i) => (i === ci ? { ...x, weight: Number(e.target.value) } : x)))} />
                  {!p.readOnly && (
                    <Button size="icon-sm" variant="ghost" aria-label={`Remove ${c.label}`} onClick={() => setRows(g.combine.filter((_, i) => i !== ci))}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className={`mt-2 text-sm font-semibold ${g.combine.length === 0 || total === 100 ? 'text-success' : 'text-danger'}`} data-testid={`combine-total-${gi}`}>
              {g.combine.length === 0 ? 'Each exam stands alone (nothing added up).' : total === 100 ? 'Adds up to 100.' : `Adds up to ${total}, not 100.`}
            </p>
            {!p.readOnly && g.combine.length < 8 && (
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setRows([...g.combine, { key: nextKey(g.combine.map((c) => c.key), 'T'), label: `Term ${g.combine.length + 1}`, weight: 0 }])}>
                <Plus aria-hidden="true" /> Add Part Of The Year
              </Button>
            )}
            <InlineProblems problems={under(p.problems, `classes.${gi}.combine`)} />
          </Card>
        );
      })}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── Special Cases

function Radios<T extends string>({ name, value, options, labels, onChange, disabled }: { name: string; value: T; options: readonly T[]; labels: Record<T, string>; onChange: (v: T) => void; disabled: boolean }) {
  return (
    <div className="space-y-1.5">
      {options.map((o) => (
        <label key={o} className="flex items-center gap-2 text-sm">
          <input type="radio" name={name} className="size-4 accent-[var(--color-brand)]" checked={value === o} disabled={disabled} onChange={() => onChange(o)} />
          {labels[o]}
        </label>
      ))}
    </div>
  );
}

function Block({ title, help, children }: { title: string; help: ReactNode; children: ReactNode }) {
  return (
    <div>
      <p className="flex items-center gap-1 text-sm font-semibold">
        {title}
        <InfoTip label={`About ${title.toLowerCase()}`}>{help}</InfoTip>
      </p>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

export function SpecialCasesTab(p: EditorProps) {
  const c = p.content;
  const [more, setMore] = useState(false);
  return (
    <div className="space-y-4">
      <Card aria-label="Absent, exempt and rounding">
        <div className="grid gap-4 sm:grid-cols-2">
          <Block title="Absent (AB)" help={<p>{COPY.absentHelp}</p>}>
            <Radios name="absent" value={c.absentRule} options={EXAM_ABSENT_RULES} labels={EXAM_ABSENT_RULE_LABELS} disabled={p.readOnly} onChange={(absentRule) => p.set({ ...c, absentRule })} />
          </Block>
          <Block title="Rounding" help={<p>{COPY.roundingHelp}</p>}>
            <Radios name="rounding" value={c.roundingRule} options={EXAM_ROUNDING_RULES} labels={EXAM_ROUNDING_RULE_LABELS} disabled={p.readOnly} onChange={(roundingRule) => p.set({ ...c, roundingRule })} />
          </Block>
        </div>
        <p className="mt-3 rounded-xl bg-canvas px-3 py-2 text-[13px] text-muted">{COPY.exemptHelp}</p>
      </Card>
      <Card aria-label="More options" className="p-0 sm:p-0">
        <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold sm:px-5">
          <span>
            More Options <span className="font-normal text-muted">(decimals, grace marks, supplementary exams, co-scholastic areas)</span>
          </span>
          {more ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
        </button>
        {more && (
          <div className="space-y-4 border-t border-line px-4 py-4 sm:px-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label="Decimals in a typed mark" required type="number" min={0} max={2} value={numText(c.markDecimals)} disabled={p.readOnly} onChange={(e) => p.set({ ...c, markDecimals: Number(e.target.value) })} hint="0 = whole marks only. 1 allows 64.5." />
              <TextField label="Decimals shown in totals" required type="number" min={0} max={2} value={numText(c.displayDecimals)} disabled={p.readOnly} onChange={(e) => p.set({ ...c, displayDecimals: Number(e.target.value) })} hint="Example: 1 shows 82.4." />
            </div>
            <Block title="Grace marks" help={<p>{COPY.graceHelp}</p>}>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={c.grace.allowed} disabled={p.readOnly} onChange={(e) => p.set({ ...c, grace: { allowed: e.target.checked, capPerSubject: e.target.checked ? (c.grace.capPerSubject ?? 5) : null } })} />
                Allow grace marks
              </label>
              {c.grace.allowed && <TextField label="Most grace marks per subject" required type="number" min={0} max={100} containerClassName="mt-2 sm:w-60" value={numText(c.grace.capPerSubject)} disabled={p.readOnly} onChange={(e) => p.set({ ...c, grace: { ...c.grace, capPerSubject: numOrNull(e.target.value) } })} />}
              <InlineProblems problems={under(p.problems, 'grace')} />
            </Block>
            <Block title="Supplementary exams" help={<p>{COPY.supplementaryHelp}</p>}>
              <Radios name="supplementary" value={c.supplementary.rule} options={EXAM_SUPPLEMENTARY_RULES} labels={EXAM_SUPPLEMENTARY_RULE_LABELS} disabled={p.readOnly} onChange={(rule) => p.set({ ...c, supplementary: { ...c.supplementary, rule } })} />
            </Block>
            {c.classes.map((g, gi) => (
              <Block key={g.key} title={`Co-scholastic areas: ${groupName(g, p.names)}`} help={<p>{COPY.coScholasticHelp}</p>}>
                <ul className="flex flex-wrap gap-2">
                  {g.coScholastic.areas.map((a, ai) => (
                    <li key={a.key} className="flex items-center gap-1">
                      <Input aria-label={`Area ${ai + 1} for ${groupName(g, p.names)}`} className="h-9 w-40" value={a.name} maxLength={60} disabled={p.readOnly} onChange={(e) => p.set(updateGroup(c, gi, (x) => ({ ...x, coScholastic: { ...x.coScholastic, areas: x.coScholastic.areas.map((y, i) => (i === ai ? { ...y, name: e.target.value } : y)) } })))} />
                      {!p.readOnly && (
                        <Button size="icon-sm" variant="ghost" aria-label={`Remove ${a.name}`} onClick={() => p.set(updateGroup(c, gi, (x) => ({ ...x, coScholastic: { ...x.coScholastic, areas: x.coScholastic.areas.filter((_, i) => i !== ai) } })))}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      )}
                    </li>
                  ))}
                  {!p.readOnly && (
                    <li>
                      <Button size="sm" variant="outline" onClick={() => p.set(updateGroup(c, gi, (x) => ({ ...x, coScholastic: { levelScaleKey: x.coScholastic.levelScaleKey ?? c.levelScales[0]?.key ?? null, areas: [...x.coScholastic.areas, { key: nextKey(x.coScholastic.areas.map((y) => y.key), 'A'), name: 'New area' }] } })))}>
                        <Plus aria-hidden="true" /> Add Area
                      </Button>
                    </li>
                  )}
                </ul>
              </Block>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
