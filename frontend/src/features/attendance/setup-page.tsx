import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarOff, CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Plus, Send, Trash2, TriangleAlert } from 'lucide-react';
import {
  ATTENDANCE_MODES,
  ATTENDANCE_STATUS_LABELS,
  DEFAULT_ATTENDANCE_SETTINGS,
  WEEKDAY_LABELS,
  WEEKDAYS,
  attendanceSettingsSchema,
  type AttendanceRulesDTO,
  type AttendanceSettings,
  type AttendanceStatus,
  type Weekday,
} from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useClassOfferings } from '../academic/api';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { AT, addNoSchoolDays, publishRules, removeNoSchoolDay, saveRulesDraft, todayIso, useAttendanceMutation, useAttendanceReadiness, useAttendanceRules, useNoSchoolDays } from './api';
import { COPY, MODE_CARDS, STATUS_HELP, WEIGHT_CHOICES } from './help-copy';

const SETTINGS_KEYS = Object.keys(DEFAULT_ATTENDANCE_SETTINGS) as (keyof AttendanceSettings)[];
const pick = (s: AttendanceSettings): AttendanceSettings => Object.fromEntries(SETTINGS_KEYS.map((k) => [k, s[k]])) as unknown as AttendanceSettings;
const SHORT_DAY: Record<Weekday, string> = { MON: 'Mon', TUE: 'Tue', WED: 'Wed', THU: 'Thu', FRI: 'Fri', SAT: 'Sat', SUN: 'Sun' };
const daysText = (days: Weekday[]) => days.map((d) => SHORT_DAY[d]).join(', ');

/** "a full day", "half a day" … for the Sample Day box. */
function worth(w: number | null) {
  if (w === null) return 'is not counted: the day is left out of the total';
  if (w === 1) return 'counts as a full day';
  if (w === 0.5) return 'counts as half a day';
  if (w === 0) return 'counts as nothing, like an absence';
  return `counts as ${w} of a day`;
}

const num = (v: string) => (v.trim() === '' ? Number.NaN : Number(v));
const numText = (v: number) => (Number.isNaN(v) ? '' : String(v));

// ───────────────────────────────────────────────────────────── readiness

function ReadinessCard({ locationId, sessionId }: { locationId: string; sessionId: string }) {
  const q = useAttendanceReadiness(locationId, sessionId);
  if (q.isLoading) return <Skeleton className="h-28 rounded-card" />;
  if (!q.data) return null;
  const todo = q.data.items.filter((i) => !i.ok);
  return (
    <Card aria-label="Before you start">
      <HelpHeading
        title={q.data.ready ? 'Ready for attendance' : `Attendance needs ${todo.filter((i) => i.severity === 'BLOCKER').length} more step${todo.filter((i) => i.severity === 'BLOCKER').length === 1 ? '' : 's'}`}
        help={<p>What must be in place before teachers can take attendance. Warnings don’t stop anything; they just need a look.</p>}
        helpLabel="About readiness"
      />
      <ul className="mt-2 space-y-2">
        {q.data.items.map((i) => (
          <li key={i.key} className="flex flex-col gap-1.5 rounded-xl bg-canvas px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="flex items-start gap-2 text-sm">
              {i.ok ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" />
              ) : i.severity === 'BLOCKER' ? (
                <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Needed" />
              ) : (
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-label="Check" />
              )}
              <span>
                <b className="font-semibold">{i.title}:</b> {i.message}
              </span>
            </span>
            {i.fix && (
              <Button asChild size="sm" variant="outline">
                <Link to={i.fix.href}>{i.fix.label}</Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── rules form

function Section({ title, help, required, children }: { title: string; help: ReactNode; required?: boolean; children: ReactNode }) {
  return (
    <Card aria-label={title}>
      <HelpHeading
        title={
          <>
            {title}
            {required && (
              <span aria-hidden="true" className="ml-0.5 text-danger">
                *
              </span>
            )}
          </>
        }
        helpLabel={`About ${title.toLowerCase().replace(/\?$/, '')}`}
        help={help}
      />
      <div className="mt-3 space-y-3">{children}</div>
    </Card>
  );
}

function WeightPicker({ status, value, onChange }: { status: AttendanceStatus; value: number | null; onChange: (v: number | null) => void }) {
  const known = WEIGHT_CHOICES.some((c) => c.value === String(value));
  const options = known ? WEIGHT_CHOICES : [...WEIGHT_CHOICES, { value: String(value), label: `${value} of a day`, hint: String(value) }];
  return <Combobox aria-label={`${ATTENDANCE_STATUS_LABELS[status]} counts as`} className="w-full sm:w-64" value={String(value)} onChange={(v) => onChange(v === 'null' ? null : Number(v))} options={options} searchPlaceholder="Search…" />;
}

function SampleDay({ s }: { s: AttendanceSettings }) {
  return (
    <Card aria-label="Sample Day" className="border-brand/20 bg-brand-soft/40">
      <HelpHeading title="Sample Day" help={<p>{COPY.sampleDayHelp}</p>} helpLabel="About the sample day" />
      <ul className="mt-2 space-y-1.5 text-sm" data-testid="sample-day">
        <li>
          <b>Roll call:</b> {s.mode === 'PERIOD' ? 'each teacher marks their own lesson.' : `the class teacher marks 8-A by ${s.submitBy || '—'}.`}
        </li>
        <li>
          <b>Aman was Late:</b> {worth(s.weights.LATE)}.
        </li>
        <li>
          <b>Kabir went home at lunch (Half-day):</b> {worth(s.weights.HALF_DAY)}.
        </li>
        <li>
          <b>Riya was on a school trip (Excused):</b> {worth(s.weights.EXCUSED)}.
        </li>
        <li>
          <b>8-B was never submitted:</b> {COPY.missingIsNotAbsent}
        </li>
        <li>
          <b>Parents:</b> {s.parentAlerts.enabled ? `a parent is told when an absence${s.parentAlerts.includeLate ? ' or late mark' : ''} is submitted after ${s.parentAlerts.sendAfter}.` : 'no messages are sent.'}
        </li>
      </ul>
    </Card>
  );
}

function ClassShortageList({ s, set }: { s: AttendanceSettings; set: (s: AttendanceSettings) => void }) {
  const ctx = useStudentContext();
  const classes = useClassOfferings(ctx.sessionId, ctx.locationId);
  const [classId, setClassId] = useState('');
  const [percent, setPercent] = useState('');
  const nameOf = (id: string) => classes.data?.find((c) => c.classOfferingId === id)?.displayName ?? 'Class';
  const free = (classes.data ?? []).filter((c) => c.status === 'ACTIVE' && !s.classShortage.some((x) => x.classOfferingId === c.classOfferingId));
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">Different shortage line for a class</legend>
      <p className="text-[13px] text-muted">Optional. Example: Class 10 at 80% for board rules.</p>
      {s.classShortage.length > 0 && (
        <ul className="space-y-1">
          {s.classShortage.map((c) => (
            <li key={c.classOfferingId} className="flex items-center justify-between rounded-lg bg-canvas px-3 py-1.5 text-sm">
              <span>
                {nameOf(c.classOfferingId)} · {c.percent}%
              </span>
              <Button size="sm" variant="ghost" aria-label={`Remove ${nameOf(c.classOfferingId)}`} onClick={() => set({ ...s, classShortage: s.classShortage.filter((x) => x.classOfferingId !== c.classOfferingId) })}>
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Combobox aria-label="Class" className="sm:w-56" value={classId} onChange={setClassId} options={free.map((c) => ({ value: c.classOfferingId, label: c.displayName, hint: c.displayCode }))} placeholder="Choose a class" searchPlaceholder="Search classes…" />
        <TextField label="Shortage line %" type="number" min={1} max={100} value={percent} onChange={(e) => setPercent(e.target.value)} containerClassName="sm:w-40" />
        <Button
          variant="outline"
          disabled={!classId || !percent}
          onClick={() => {
            set({ ...s, classShortage: [...s.classShortage, { classOfferingId: classId, percent: Number(percent) }] });
            setClassId('');
            setPercent('');
          }}
        >
          <Plus aria-hidden="true" /> Add Class
        </Button>
      </div>
    </fieldset>
  );
}

function initialOf(rules: AttendanceRulesDTO): AttendanceSettings {
  return pick(rules.draft ?? rules.current ?? DEFAULT_ATTENDANCE_SETTINGS);
}

function RulesForm({ rules }: { rules: AttendanceRulesDTO }) {
  const qc = useQueryClient();
  const initial = useMemo(() => initialOf(rules), [rules]);
  const [s, setS] = useState<AttendanceSettings>(initial);
  const [ownDays, setOwnDays] = useState(initial.schoolDays.length > 0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const firstVersion = rules.versions.length === 0;
  const [effectiveFrom, setEffectiveFrom] = useState(() => {
    const t = todayIso();
    return t < rules.sessionStart ? rules.sessionStart : t > rules.sessionEnd ? rules.sessionEnd : t;
  });
  const [publishError, setPublishError] = useState<string | null>(null);

  const dirty = JSON.stringify(s) !== JSON.stringify(initial);
  const err = (path: string) => errors[path];

  /** Checks the form with the same rules as the server. Returns the clean settings, or null with the errors shown at each field. */
  function validate(): AttendanceSettings | null {
    const next: Record<string, string> = {};
    if (ownDays && s.schoolDays.length === 0) next.schoolDays = 'Pick at least one day.';
    const parsed = attendanceSettingsSchema.safeParse({ ...s, schoolDays: ownDays ? s.schoolDays : [] });
    if (!parsed.success) for (const issue of parsed.error.issues) next[issue.path.join('.')] ??= issue.message;
    setErrors(next);
    if (Object.keys(next).length > 0) {
      if (Object.keys(next).some((k) => ['backDays', 'lockAfterDays', 'approachingMargin', 'minDaysForShortage', 'classShortage'].some((m) => k.startsWith(m)))) setMore(true);
      toast.error('Some answers need a fix. Look for the red messages.');
      return null;
    }
    return parsed.success ? (parsed.data as AttendanceSettings) : null;
  }

  async function saveDraftNow(settings: AttendanceSettings) {
    return saveRulesDraft({ locationId: rules.locationId, academicSessionId: rules.academicSessionId, ...settings, ...(rules.draft ? { revision: rules.draft.revision } : {}) });
  }

  function serverErrors(e: unknown) {
    if (e instanceof ApiError && e.code === 'REVISION_CONFLICT') {
      toast.info('These rules were changed on another screen. We loaded the latest copy.');
      void qc.invalidateQueries({ queryKey: AT });
      return;
    }
    if (e instanceof ApiError && Object.keys(e.fieldErrors).length > 0) setErrors(e.fieldErrors);
    toast.error(messageFor(e));
  }

  async function onSave() {
    const clean = validate();
    if (!clean) return;
    setSaving(true);
    try {
      await saveDraftNow(clean);
      toast.success('Draft saved. Press Publish Rules when you are ready.');
      void qc.invalidateQueries({ queryKey: AT });
    } catch (e) {
      serverErrors(e);
    } finally {
      setSaving(false);
    }
  }

  async function onPublish() {
    const clean = validate();
    if (!clean) {
      setPublishOpen(false);
      return;
    }
    setPublishing(true);
    setPublishError(null);
    try {
      const draft = dirty || !rules.draft ? await saveDraftNow(clean) : rules.draft;
      const published = await publishRules(draft.policyId, { effectiveFrom, revision: draft.revision });
      setPublishOpen(false);
      toast.success(`Attendance rules published. Version ${published.versionNumber} starts on ${formatDateOnly(published.effectiveFrom)}.`);
      void qc.invalidateQueries({ queryKey: AT });
    } catch (e) {
      if (e instanceof ApiError && e.fieldErrors.effectiveFrom) setPublishError(e.fieldErrors.effectiveFrom);
      else {
        setPublishOpen(false);
        serverErrors(e);
      }
    } finally {
      setPublishing(false);
    }
  }

  const setWeight = (status: AttendanceStatus, v: number | null) => setS({ ...s, weights: { ...s.weights, [status]: v } });

  return (
    <div className="space-y-4">
      <Section title="How do you take attendance?" required help={<p>Pick the way your teachers mark. You can change it later with a new version; days already taken keep their rules.</p>}>
        <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label="How do you take attendance?">
          {ATTENDANCE_MODES.map((m) => (
            <label key={m} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm', s.mode === m ? 'border-brand bg-brand-soft' : 'border-line hover:bg-canvas')}>
              <input type="radio" name="attendance-mode" value={m} checked={s.mode === m} onChange={() => setS({ ...s, mode: m })} className="mt-1 accent-[var(--color-brand)]" />
              <span>
                <span className="block font-semibold">{MODE_CARDS[m].title}</span>
                <span className="block text-[13px] text-muted">{MODE_CARDS[m].text}</span>
                <span className="block text-[13px] text-muted italic">{MODE_CARDS[m].example}</span>
              </span>
            </label>
          ))}
        </div>
      </Section>

      <Section title="School days" required help={<p>{COPY.schoolDaysHelp}</p>}>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-[var(--color-brand)]"
            checked={!ownDays}
            onChange={(e) => {
              setOwnDays(!e.target.checked);
              setS({ ...s, schoolDays: e.target.checked ? [] : rules.defaultSchoolDays });
            }}
          />
          <span>
            Same days as the timetable <span className="text-muted">({daysText(rules.defaultSchoolDays)})</span>
          </span>
        </label>
        {ownDays && (
          <fieldset>
            <legend className="sr-only">School days</legend>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((d) => (
                <label key={d} className="flex cursor-pointer items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm font-semibold has-[:checked]:border-brand has-[:checked]:bg-brand-soft">
                  <input
                    type="checkbox"
                    aria-label={WEEKDAY_LABELS[d]}
                    className="size-4 accent-[var(--color-brand)]"
                    checked={s.schoolDays.includes(d)}
                    onChange={() => setS({ ...s, schoolDays: s.schoolDays.includes(d) ? s.schoolDays.filter((x) => x !== d) : WEEKDAYS.filter((w) => w === d || s.schoolDays.includes(w)) })}
                  />
                  {SHORT_DAY[d]}
                </label>
              ))}
            </div>
            {err('schoolDays') && (
              <p role="alert" className="mt-1 text-[13px] font-medium text-danger">
                {err('schoolDays')}
              </p>
            )}
          </fieldset>
        )}
      </Section>

      <Section title="What counts as present?" help={<p>{COPY.weightsHelp}</p>}>
        <ul className="divide-y divide-line rounded-xl border border-line">
          {(['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'EXCUSED'] as const).map((st) => (
            <li key={st} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-sm">
                <b className="font-semibold">{ATTENDANCE_STATUS_LABELS[st]}</b> <span className="text-muted">· {STATUS_HELP[st]}</span>
              </span>
              {st === 'PRESENT' || st === 'ABSENT' ? (
                <Badge tone="neutral">{st === 'PRESENT' ? 'A full day (always)' : 'Nothing (always)'}</Badge>
              ) : (
                <WeightPicker status={st} value={s.weights[st]} onChange={(v) => setWeight(st, v)} />
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="When must it be done?" required help={<p>{COPY.deadlineHelp}</p>}>
        <TextField label="Roll call due by" required type="time" value={s.submitBy} onChange={(e) => setS({ ...s, submitBy: e.target.value })} error={err('submitBy')} hint="Example: 10:00. Lessons are due when they end." containerClassName="sm:w-60" />
      </Section>

      <Section title="Alerts to parents" help={<p>{COPY.alertsHelp}</p>}>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={s.parentAlerts.enabled} onChange={(e) => setS({ ...s, parentAlerts: { ...s.parentAlerts, enabled: e.target.checked } })} />
          Tell parents when their child is marked absent
        </label>
        {s.parentAlerts.enabled && (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="Only after" required type="time" value={s.parentAlerts.sendAfter} onChange={(e) => setS({ ...s, parentAlerts: { ...s.parentAlerts, sendAfter: e.target.value } })} error={err('parentAlerts.sendAfter')} hint="So a late correction in the morning doesn’t worry anyone." />
            <label className="flex items-center gap-2 self-center text-sm">
              <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={s.parentAlerts.includeLate} onChange={(e) => setS({ ...s, parentAlerts: { ...s.parentAlerts, includeLate: e.target.checked } })} />
              Also tell them when their child is late
            </label>
          </div>
        )}
      </Section>

      <Section title="Shortage warning" required help={<p>{COPY.shortageHelp}</p>}>
        <TextField label="Warn below this %" required type="number" min={1} max={100} value={numText(s.shortagePercent)} onChange={(e) => setS({ ...s, shortagePercent: num(e.target.value) })} error={err('shortagePercent')} hint="Example: 75." containerClassName="sm:w-60" />
      </Section>

      <Card aria-label="More options" className="p-0 sm:p-0">
        <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold sm:px-5">
          More Options <span className="font-normal text-muted">(days back, locking, shortage details)</span>
          {more ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
        </button>
        {more && (
          <div className="space-y-4 border-t border-line px-4 py-4 sm:px-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label="Teachers may mark up to … days back" required type="number" min={0} max={14} value={numText(s.backDays)} onChange={(e) => setS({ ...s, backDays: num(e.target.value) })} error={err('backDays')} hint="0 = today only. After that, an admin marks it." />
              <TextField label="Lock a register after … days" required type="number" min={0} max={60} value={numText(s.lockAfterDays)} onChange={(e) => setS({ ...s, lockAfterDays: num(e.target.value) })} error={err('lockAfterDays')} hint="After that, only a correction changes a mark." />
              <TextField label="“Getting close” margin (points)" required type="number" min={0} max={20} value={numText(s.approachingMargin)} onChange={(e) => setS({ ...s, approachingMargin: num(e.target.value) })} error={err('approachingMargin')} hint={`Example: 5 means students under ${Number.isNaN(s.shortagePercent) ? 75 : s.shortagePercent + (Number.isNaN(s.approachingMargin) ? 0 : s.approachingMargin)}% are “getting close”.`} />
              <TextField label="Need at least … school days before warning" required type="number" min={0} max={60} value={numText(s.minDaysForShortage)} onChange={(e) => setS({ ...s, minDaysForShortage: num(e.target.value) })} error={err('minDaysForShortage')} hint="Before this, the student shows “Not enough data”." />
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={s.sameDaySelfCorrection} onChange={(e) => setS({ ...s, sameDaySelfCorrection: e.target.checked })} />
              <span>
                A teacher may fix their own register on the same day without approval
                <InfoTip label="About same-day fixes">
                  <p>Useful when a student walks in just after the roll call. Later changes always need a second person.</p>
                </InfoTip>
              </span>
            </label>
            <ClassShortageList s={s} set={setS} />
            {err('classShortage') && <p className="text-[13px] font-medium text-danger">{err('classShortage')}</p>}
          </div>
        )}
      </Card>

      <SampleDay s={s} />

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        {dirty && <p className="text-sm text-muted sm:mr-auto">You have changes that are not saved yet.</p>}
        <Button variant="outline" onClick={() => void onSave()} loading={saving} loadingText="Saving…" disabled={!dirty && !!rules.draft}>
          Save Draft
        </Button>
        <Button onClick={() => setPublishOpen(true)}>
          <Send aria-hidden="true" /> Publish Rules
        </Button>
      </div>

      <Modal
        open={publishOpen}
        onOpenChange={(o) => !publishing && setPublishOpen(o)}
        title="Publish these rules"
        description="Teachers can take attendance with them from the start date."
        footer={
          <>
            <Button variant="outline" onClick={() => setPublishOpen(false)} disabled={publishing}>
              Cancel
            </Button>
            <Button onClick={() => void onPublish()} loading={publishing} loadingText="Publishing…" disabled={!effectiveFrom}>
              Publish Rules
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <TextField
            label="Start date"
            required
            type="date"
            value={effectiveFrom}
            min={firstVersion ? rules.sessionStart : todayIso()}
            max={rules.sessionEnd}
            onChange={(e) => {
              setEffectiveFrom(e.target.value);
              setPublishError(null);
            }}
            error={publishError ?? undefined}
            hint={firstVersion ? `Any day from ${formatDateOnly(rules.sessionStart)}.` : 'Today or later. Days already taken keep the rules they used.'}
          />
        </div>
      </Modal>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── No-School Days

function NoSchoolDaysCard({ locationId, sessionId }: { locationId: string; sessionId: string }) {
  const q = useNoSchoolDays(locationId, sessionId);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<{ id: string; label: string } | null>(null);
  const add = useAttendanceMutation(() => addNoSchoolDays({ locationId, academicSessionId: sessionId, from, ...(to ? { to } : {}), name: name.trim() }), {
    quiet: true,
    success: (r) => `${r.added.length} No-School Day${r.added.length === 1 ? '' : 's'} added.${r.skipped.length > 0 ? ` ${r.skipped.length} ${r.skipped.length === 1 ? 'was' : 'were'} already on the list.` : ''}`,
  });
  const remove = useAttendanceMutation((id: string) => removeNoSchoolDay(id), { success: 'No-School Day removed.' });

  const submit = () => {
    const next: Record<string, string> = {};
    if (!from) next.from = 'Choose the first day.';
    if (!name.trim()) next.name = 'Give it a name, for example “Diwali break”.';
    if (from && to && to < from) next.to = 'The last day is before the first day.';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    add.mutate(undefined, {
      onSuccess: () => {
        setFrom('');
        setTo('');
        setName('');
      },
      onError: (e) => {
        if (e instanceof ApiError && Object.keys(e.fieldErrors).length > 0) setErrors(e.fieldErrors);
        else toast.error(messageFor(e));
      },
    });
  };

  return (
    <Card aria-label="No-School Days">
      <HelpHeading title="No-School Days" help={<p>{COPY.noSchoolDaysHelp}</p>} helpLabel="About No-School Days" />
      <p className="mt-0.5 text-sm text-muted">Optional. Saved as soon as you add or remove one.</p>
      {q.isLoading ? (
        <Skeleton className="mt-3 h-16" />
      ) : (q.data ?? []).length === 0 ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-muted">
          <CalendarOff className="size-4" aria-hidden="true" /> No holidays added yet.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line" aria-label="No-School Days list">
          {q.data!.map((d) => (
            <li key={d.noSchoolDayId} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
              <span>
                <b className="font-semibold">{formatDateOnly(d.date)}</b> · {d.name}
              </span>
              <Button size="sm" variant="ghost" aria-label={`Remove ${d.name} on ${formatDateOnly(d.date)}`} onClick={() => setRemoving({ id: d.noSchoolDayId, label: `${d.name} on ${formatDateOnly(d.date)}` })}>
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_1.4fr_auto] sm:items-start">
        <TextField label="First day" required type="date" value={from} onChange={(e) => setFrom(e.target.value)} error={errors.from} />
        <TextField label="Last day" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} error={errors.to} hint="Optional. For a run of days." />
        <TextField label="Name" required value={name} maxLength={80} placeholder="Diwali break" onChange={(e) => setName(e.target.value)} error={errors.name} />
        <Button className="sm:mt-7" variant="outline" onClick={submit} loading={add.isPending} loadingText="Adding…">
          <Plus aria-hidden="true" /> Add No-School Day
        </Button>
      </div>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this No-School Day?"
        description={`${removing?.label ?? ''} becomes a normal school day again, and teachers will be asked to mark it.`}
        confirmLabel="Remove Day"
        loadingLabel="Removing…"
        tone="danger"
        onConfirm={async () => {
          if (removing) await remove.mutateAsync(removing.id);
        }}
      />
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── page

function RulesStatus({ rules }: { rules: AttendanceRulesDTO }) {
  const c = rules.current;
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="rules-status">
      {c ? (
        <Badge tone="success">
          Published · version {c.versionNumber} from {formatDateOnly(c.effectiveFrom)}
        </Badge>
      ) : (
        <Badge tone="warning">Not published yet</Badge>
      )}
      {rules.draft && <Badge tone="sun">Draft saved, not published</Badge>}
    </p>
  );
}

function SetupBody() {
  const ctx = useStudentContext();
  const rules = useAttendanceRules(ctx.locationId, ctx.sessionId);
  if (ctx.loading) return <Skeleton className="h-64 rounded-card" />;
  if (!ctx.locationId || !ctx.sessionId)
    return (
      <Alert tone="warning" title={ctx.session ? 'No campus yet' : 'No school year yet'}>
        {ctx.session ? 'Add a campus in School Setup before setting up attendance.' : 'Create a school year in Academic Setup before setting up attendance.'}
      </Alert>
    );
  return (
    <div className="space-y-4">
      <ReadinessCard locationId={ctx.locationId} sessionId={ctx.sessionId} />
      {rules.isLoading ? (
        <Skeleton className="h-64 rounded-card" />
      ) : rules.isError ? (
        <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />
      ) : rules.data ? (
        <>
          <RulesStatus rules={rules.data} />
          <RulesForm key={`${rules.data.locationId}:${rules.data.academicSessionId}:${rules.data.draft?.revision ?? 0}:${rules.data.current?.policyId ?? ''}`} rules={rules.data} />
        </>
      ) : null}
      <NoSchoolDaysCard locationId={ctx.locationId} sessionId={ctx.sessionId} />
    </div>
  );
}

export function AttendanceSetupPage() {
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <PageHeader eyebrow="Attendance" title="Attendance Setup" />
        <ContextBar />
        <TabIntro title="Attendance Rules" need="required">
          <p>{COPY.setupIntro}</p>
        </TabIntro>
        <SetupBody />
      </div>
    </StudentContextProvider>
  );
}
