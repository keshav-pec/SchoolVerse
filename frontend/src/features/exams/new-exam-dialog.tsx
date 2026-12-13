import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { EXAM_TYPES, EXAM_TYPE_LABELS, type ExamDTO, type ExamLayoutDTO, type ExamRulesDTO, type ExamType } from '@shared';
import { Modal } from '@/components/sv/modal';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ComboboxField, TextField, TextareaField } from '@/components/ui/field';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { addDays, examApi, todayIso, useExamMutation, type ExamFormBody } from './api';
import { TickChips } from './bits';

/** The classes the rules in use cover, in the rules' order. */
export function ruleClasses(rules: ExamRulesDTO) {
  return rules.classes.flatMap((g) => g.classOfferingIds).map((id) => ({ value: id, label: rules.classNames[id] ?? 'Class' }));
}

/** "Counts in" choices: the rules' "How exams add up" parts of the chosen classes. */
export function combineOptions(rules: ExamRulesDTO, classIds: string[]) {
  const seen = new Map<string, string>();
  for (const g of rules.classes) if (classIds.length === 0 || g.classOfferingIds.some((id) => classIds.includes(id))) for (const c of g.combine) seen.set(c.key, `${c.label} (${c.weight})`);
  return [{ value: '', label: 'Not counted in the year’s result' }, ...[...seen].map(([value, label]) => ({ value, label }))];
}

export const layoutOptions = (layouts: ExamLayoutDTO[]) => [{ value: '', label: 'Choose later' }, ...layouts.filter((l) => l.status === 'APPROVED').map((l) => ({ value: l.layoutId, label: l.name, hint: `version ${l.versionNumber}` }))];

interface Draft {
  name: string;
  type: ExamType;
  classOfferingIds: string[];
  startDate: string;
  endDate: string;
  marksDueDate: string;
  combineKey: string;
  layoutId: string;
  instructions: string;
}

function blank(from: ExamDTO | null): Draft {
  const start = addDays(todayIso(), 7);
  return {
    name: '',
    type: from?.type ?? 'UNIT_TEST',
    classOfferingIds: from?.classOfferingIds ?? [],
    startDate: start,
    endDate: start,
    marksDueDate: addDays(start, 7),
    combineKey: from?.combineKey ?? '',
    layoutId: from?.layoutId ?? '',
    instructions: from?.instructions ?? '',
  };
}

/** New Exam (or Copy Last Exam, which fills in the classes, kind, layout and instructions of the last one). Opens the planner when made. */
export function NewExamDialog({ open, onClose, locationId, sessionId, rules, layouts, copyFrom }: { open: boolean; onClose: () => void; locationId: string; sessionId: string; rules: ExamRulesDTO; layouts: ExamLayoutDTO[]; copyFrom: ExamDTO | null }) {
  const navigate = useNavigate();
  const [d, setD] = useState<Draft>(() => blank(copyFrom));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const classes = useMemo(() => ruleClasses(rules), [rules]);
  const create = useExamMutation((body: ExamFormBody) => examApi.createExam({ ...body, locationId, academicSessionId: sessionId }), { quiet: true, success: (e) => `${e.name} created with ${e.paperCount} paper${e.paperCount === 1 ? '' : 's'}.` });
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const submit = () => {
    const next: Record<string, string> = {};
    if (!d.name.trim()) next.name = 'Give the exam a name, for example “Half-Yearly”.';
    if (d.classOfferingIds.length === 0) next.classOfferingIds = 'Choose at least one class.';
    if (!d.startDate) next.startDate = 'Choose the first day.';
    if (!d.endDate) next.endDate = 'Choose the last day.';
    else if (d.startDate && d.endDate < d.startDate) next.endDate = 'The last day is before the first day.';
    if (!d.marksDueDate) next.marksDueDate = 'Choose when marks are due.';
    else if (d.endDate && d.marksDueDate < d.endDate) next.marksDueDate = 'Marks are due on or after the last exam day.';
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length) return;
    create.mutate(
      { name: d.name.trim(), type: d.type, classOfferingIds: d.classOfferingIds, startDate: d.startDate, endDate: d.endDate, marksDueDate: d.marksDueDate, combineKey: d.combineKey || null, layoutId: d.layoutId || null, instructions: d.instructions.trim() },
      {
        onSuccess: (exam) => {
          onClose();
          void navigate(`/exams/${exam.examId}?step=students`);
        },
        onError: (e) => {
          if (e instanceof ApiError && Object.keys(e.fieldErrors).length) setErrors(e.fieldErrors);
          else setFormError(messageFor(e));
        },
      },
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !create.isPending && onClose()}
      title={copyFrom ? `Copy ${copyFrom.name}` : 'New exam'}
      description={copyFrom ? 'The classes, kind, layout and instructions come from the last exam. Give it a new name and dates.' : 'The papers are made from the Exam Rules in use. You can change dates and rooms later.'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={create.isPending} loadingText="Creating…">
            Create Exam
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Exam name" required value={d.name} maxLength={80} placeholder={copyFrom ? copyFrom.name : 'Half-Yearly'} onChange={(e) => set('name', e.target.value)} error={errors.name} />
          <ComboboxField label="Kind of exam" required value={d.type} onChange={(v) => set('type', v as ExamType)} options={EXAM_TYPES.map((t) => ({ value: t, label: EXAM_TYPE_LABELS[t] }))} searchPlaceholder="Search kinds…" error={errors.type} hint={d.type === 'CLASSWORK' ? 'Classwork happens in the classroom: papers need a date but no exam room.' : undefined} />
        </div>
        <TickChips label="Classes" required options={classes} value={d.classOfferingIds} onChange={(v) => set('classOfferingIds', v)} error={errors.classOfferingIds} hint="Only classes in the Exam Rules in use are shown." />
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label="First day" required type="date" value={d.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
          <TextField label="Last day" required type="date" value={d.endDate} min={d.startDate || undefined} onChange={(e) => set('endDate', e.target.value)} error={errors.endDate} />
          <TextField label="Marks due by" required type="date" value={d.marksDueDate} min={d.endDate || undefined} onChange={(e) => set('marksDueDate', e.target.value)} error={errors.marksDueDate} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <ComboboxField label="Counts in" value={d.combineKey} onChange={(v) => set('combineKey', v)} options={combineOptions(rules, d.classOfferingIds)} searchPlaceholder="Search…" hint="Optional. Which part of the year’s result this exam is." />
          <ComboboxField label="Report card layout" value={d.layoutId} onChange={(v) => set('layoutId', v)} options={layoutOptions(layouts)} searchPlaceholder="Search layouts…" hint="Optional. Needed before results." />
        </div>
        <TextareaField label="Instructions for students" value={d.instructions} maxLength={1000} rows={2} placeholder="Bring your hall ticket. Be in the room 15 minutes early." onChange={(e) => set('instructions', e.target.value)} hint="Optional. Printed on the hall tickets." />
      </div>
    </Modal>
  );
}
