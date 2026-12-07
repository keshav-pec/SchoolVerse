import { useMemo, useState } from 'react';
import { Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { PROGRAMME_KINDS, type ProgrammeDTO, type ProgrammeKind, type ProgrammeRequirement } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { Modal } from '@/components/sv/modal';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { useAcademicMutation, useClassMaster, useClassOfferings, useProgrammes, useSubjectOfferingsOf } from '../api';
import type { TabProps } from '../session-page';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { StatusToggle } from '../status-toggle';

const REQUIREMENTS: ProgrammeRequirement[] = ['REQUIRED', 'CHOICE', 'OPTIONAL'];
const REQUIREMENT_OPTIONS = [{ value: '', label: 'Not included' }, ...REQUIREMENTS.map((r) => ({ value: r, label: r.charAt(0) + r.slice(1).toLowerCase() }))];

/**
 * Adds a programme, or edits one when `programme` is given (then it opens as a dialog and `onDone` closes it).
 * The code can't change after the programme is made, because reports and student records use it.
 */
function ProgrammeForm({ sessionId, locationId, programme, onDone }: { sessionId: string; locationId: string; programme?: ProgrammeDTO; onDone?: () => void }) {
  const master = useClassMaster();
  const offeringsAtLocation = useClassOfferings(sessionId, locationId);
  const editing = !!programme;
  const [name, setName] = useState(programme?.name ?? '');
  const [code, setCode] = useState(programme?.code ?? '');
  const [kind, setKind] = useState<ProgrammeKind>(programme?.kind ?? 'STREAM');
  const [fromId, setFromId] = useState(programme?.classFromId ?? '');
  const [toId, setToId] = useState(programme?.classToId ?? '');
  const [rules, setRules] = useState<Record<string, ProgrammeRequirement>>(() => Object.fromEntries((programme?.subjectRules ?? []).map((r) => [r.subjectOfferingId, r.requirement])));
  const [choice, setChoice] = useState({ min: String(programme?.choiceMin ?? 1), max: String(programme?.choiceMax ?? 1) });
  const [error, setError] = useState<string | null>(null);

  const classes = master.data ?? [];
  const classOptions = classes.map((g) => ({ value: g.classId, label: g.canonicalName }));
  const seq = (id: string) => classes.find((g) => g.classId === id)?.sequenceNumber ?? 0;
  const senior = classes.filter((g) => g.sequenceNumber >= 3);
  const from = fromId || senior.find((g) => g.canonicalCode === 'G11')?.classId || '';
  const to = toId || senior.find((g) => g.canonicalCode === 'G12')?.classId || '';
  const inRange = useMemo(() => (offeringsAtLocation.data ?? []).filter((g) => seq(g.classId) >= seq(from) && seq(g.classId) <= seq(to)), [offeringsAtLocation.data, from, to, classes]); // eslint-disable-line react-hooks/exhaustive-deps
  const subjectQueries = useSubjectOfferingsOf(kind === 'STREAM' ? inRange.map((g) => g.classOfferingId) : []);
  // Only subjects shown in the list count. Changing the class range hides subjects of other classes, so their old rules are dropped.
  const shown = new Set(subjectQueries.flatMap((q) => (q.data ?? []).filter((o) => o.status === 'ACTIVE' || rules[o.subjectOfferingId]).map((o) => o.subjectOfferingId)));
  const sentRules = kind === 'STREAM' ? Object.entries(rules).filter(([id]) => shown.has(id)).map(([subjectOfferingId, requirement]) => ({ subjectOfferingId, requirement })) : [];
  // One row per subject, whichever classes teach it: Physics in Class 11 and Class 12 is listed once, and its choice applies to both.
  const subjectRows = useMemo(() => {
    const rows = new Map<string, { key: string; name: string; offeringIds: string[] }>();
    for (const o of subjectQueries.flatMap((q) => q.data ?? [])) {
      if (o.status !== 'ACTIVE' && !rules[o.subjectOfferingId]) continue;
      const key = o.subjectId ?? o.subjectCode;
      const row = rows.get(key) ?? { key, name: o.subjectName, offeringIds: [] };
      row.offeringIds.push(o.subjectOfferingId);
      rows.set(key, row);
    }
    return [...rows.values()];
  }, [subjectQueries, rules]);
  const choiceCount = subjectRows.filter((row) => row.offeringIds.some((id) => rules[id] === 'CHOICE')).length;
  const setRowRule = (offeringIds: string[], value: string) =>
    setRules((cur) => {
      const next = { ...cur };
      for (const id of offeringIds) {
        if (value) next[id] = value as ProgrammeRequirement;
        else delete next[id];
      }
      return next;
    });

  const save = useAcademicMutation(
    (_: void) => {
      const body = {
        name,
        kind,
        classFromId: from,
        classToId: to,
        subjectRules: sentRules,
        ...(choiceCount > 0 ? { choiceMin: Number(choice.min), choiceMax: Number(choice.max) } : {}),
      };
      return programme ? api.patch(`/academic-programmes/${programme.programmeId}`, body) : api.post('/academic-programmes', { ...body, academicSessionId: sessionId, locationId, code });
    },
    { quiet: true, success: editing ? 'Programme saved.' : 'Programme added.' },
  );

  const saveButton = (
    <Button
      className={editing ? undefined : 'mt-4'}
      disabled={!name.trim() || !code.trim() || !from || !to}
      loading={save.isPending}
      loadingText={editing ? 'Saving…' : 'Adding…'}
      onClick={async () => {
        setError(null);
        try {
          await save.mutateAsync();
          if (editing) onDone?.();
          else {
            setName('');
            setCode('');
            setRules({});
          }
        } catch (err) {
          setError(messageFor(err));
        }
      }}
    >
      {editing ? <Save /> : <Plus />} {editing ? 'Save Changes' : 'Add Programme'}
    </Button>
  );

  const fields = (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Science" />
        <TextField
          label="Code"
          required
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="SCI"
          disabled={editing}
          hint={editing ? 'The code can’t be changed once the programme is made.' : 'A short form, used in lists and reports.'}
        />
        <ComboboxField
          label="Kind"
          required
          labelAside={
            <InfoTip label="About programme kinds">
              <ul>
                <li><b>Stream</b>: a fixed bundle of subjects, e.g. Science = Physics, Chemistry, Mathematics, English.</li>
                <li><b>Flexible combination</b>: no fixed bundle. Students pick any subjects that the class’s Subject Choice Rules allow.</li>
              </ul>
            </InfoTip>
          }
          value={kind}
          onChange={(v) => setKind(v as ProgrammeKind)}
          options={PROGRAMME_KINDS.map((k) => ({ value: k, label: k === 'STREAM' ? 'Stream' : 'Flexible combination' }))}
          searchPlaceholder="Search kinds…"
        />
        <ComboboxField label="From class" required value={from} onChange={setFromId} options={classOptions} searchPlaceholder="Search classes…" hint="First class this programme covers." />
        <ComboboxField label="To class" required value={to} onChange={setToId} options={classOptions} searchPlaceholder="Search classes…" hint="Last class this programme covers." />
      </div>

      {kind === 'STREAM' && (
        <fieldset className="mt-4">
          <legend className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            Subjects
            <InfoTip label="About subject requirements">
              <p>For each subject, choose how it fits this stream. A subject taught in several of these classes is listed once, and your choice applies to all of them.</p>
              <ul>
                <li><b>Required</b>: every student in the stream studies it.</li>
                <li><b>Choice</b>: students pick from these. Set how many below.</li>
                <li><b>Optional</b>: students may add it as an extra.</li>
                <li><b>Not included</b>: not part of this stream.</li>
              </ul>
            </InfoTip>
          </legend>
          <ul className="grid gap-2 sm:grid-cols-2">
            {subjectRows.map((row) => {
              const values = [...new Set(row.offeringIds.map((id) => rules[id] ?? ''))];
              return (
                <li key={row.key} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-1.5 text-sm">
                  <span>
                    {row.name}
                    {values.length > 1 && <span className="block text-xs text-muted">Differs by class. A new choice sets all.</span>}
                  </span>
                  <Combobox
                    aria-label={`Requirement for ${row.name}`}
                    className="h-8 w-40 rounded-md px-2"
                    value={values.find(Boolean) ?? ''}
                    onChange={(v) => setRowRule(row.offeringIds, v)}
                    options={REQUIREMENT_OPTIONS}
                    searchPlaceholder="Search…"
                  />
                </li>
              );
            })}
          </ul>
          {subjectQueries.length === 0 && <p className="text-sm text-muted">No classes in this range at this location yet.</p>}
          {choiceCount > 0 && (
            <div className="mt-3 flex gap-3">
              <TextField containerClassName="w-32" label="Choose at least" required type="number" min={0} value={choice.min} onChange={(e) => setChoice({ ...choice, min: e.target.value })} />
              <TextField containerClassName="w-32" label="Choose at most" required type="number" min={0} max={choiceCount} value={choice.max} onChange={(e) => setChoice({ ...choice, max: e.target.value })} />
            </div>
          )}
        </fieldset>
      )}
      {error && <Alert tone="danger" className="mt-3">{error}</Alert>}
    </>
  );

  if (programme) {
    return (
      <Modal
        open
        onOpenChange={(o) => !o && onDone?.()}
        className="max-w-3xl"
        title={`Edit ${programme.name}`}
        description="Change the name, the classes it covers or its subjects. Students already placed in it are not moved."
        footer={
          <>
            <Button variant="outline" onClick={onDone}>
              Cancel
            </Button>
            {saveButton}
          </>
        }
      >
        {fields}
      </Modal>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <HelpHeading
            title="Add a programme"
            helpLabel="How to add a programme"
            help={
              <>
                <p><b>1.</b> Give it a name and short code, e.g. Science / SCI.</p>
                <p><b>2.</b> Choose the kind: a fixed stream, or a flexible combination.</p>
                <p><b>3.</b> Pick the classes it covers, usually Class 11 to Class 12.</p>
                <p><b>4.</b> For a stream, mark each subject as Required, Choice or Optional. A subject taught in more than one class is listed once.</p>
              </>
            }
          />
          <CardDescription>A stream has a fixed set of subjects. A flexible combination lets students pick any subjects the Subject Choice Rules allow.</CardDescription>
        </div>
      </CardHeader>
      {fields}
      {saveButton}
    </Card>
  );
}

export function ProgrammesTab({ sessionId, locationId, readOnly, status }: TabProps) {
  const programmes = useProgrammes(sessionId, locationId);
  const master = useClassMaster();
  const toggle = useAcademicMutation(({ id, status }: { id: string; status: string }) => api.patch(`/academic-programmes/${id}`, { status }));
  const remove = useAcademicMutation((id: string) => api.delete<void>(`/academic-programmes/${id}`), { success: 'Programme removed.' });
  const name = (id: string) => master.data?.find((g) => g.classId === id)?.canonicalName ?? '';
  const [editing, setEditing] = useState<ProgrammeDTO | null>(null);

  if (programmes.isLoading) return <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading programmes" />;
  if (programmes.isError) return <ErrorState error={programmes.error} onRetry={() => void programmes.refetch()} retrying={programmes.isFetching} />;
  const list: ProgrammeDTO[] = programmes.data ?? [];

  return (
    <div className="space-y-6">
      <TabIntro title="Programmes" need="optional">
        <p>
          A <b>programme</b> is a stream students join in the senior classes, such as Science, Commerce or Humanities. It decides which subjects those students study.
        </p>
        <p>Skip this tab if your school has no streams, or only teaches up to Class 10.</p>
      </TabIntro>
      {list.length === 0 ? (
        <Card>
          <EmptyState title="No programmes yet" description="Programmes (Science, Commerce, Humanities or a flexible combination) are for the senior classes. They are optional." />
        </Card>
      ) : (
        <ul className="grid gap-4 lg:grid-cols-2" aria-label="Programmes">
          {list.map((p) => (
            <li key={p.programmeId} className="rounded-card border border-line bg-white p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="flex-1 text-base font-extrabold">
                  {p.name} <span className="text-sm font-medium text-muted">{p.code}</span>
                </h3>
                <Badge tone={p.kind === 'STREAM' ? 'brand' : 'mint'}>{p.kind === 'STREAM' ? 'Stream' : 'Flexible'}</Badge>
                <StatusToggle status={p.status} label={p.name} disabled={readOnly} onToggle={() => toggle.mutate({ id: p.programmeId, status: p.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' })} />
                {!readOnly && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                    <Pencil />
                  </Button>
                )}
                {!readOnly && status === 'DRAFT' && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.name}`} onClick={() => remove.mutate(p.programmeId)}>
                    <Trash2 />
                  </Button>
                )}
              </div>
              <p className="text-[13px] text-muted">{name(p.classFromId)} to {name(p.classToId)}</p>
              {p.kind === 'FLEXIBLE' ? (
                <p className="mt-2 text-sm">Students pick any combination the class’s Subject Choice Rules allow.</p>
              ) : (
                <dl className="mt-3 space-y-1.5 text-sm">
                  {REQUIREMENTS.map((r) => {
                    // The programme keeps one rule per class; show each subject once.
                    const items = [...new Map(p.subjectRules.filter((s) => s.requirement === r).map((s) => [s.subjectId, s])).values()];
                    if (items.length === 0) return null;
                    return (
                      <div key={r} className="flex gap-2">
                        <dt className="w-24 shrink-0 font-semibold">{r === 'CHOICE' && p.choiceMin !== null ? `Choose ${p.choiceMin === p.choiceMax ? p.choiceMin : `${p.choiceMin}–${p.choiceMax}`}` : r.charAt(0) + r.slice(1).toLowerCase()}</dt>
                        <dd>{items.map((s) => s.subjectName).join(', ')}</dd>
                      </div>
                    );
                  })}
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && <ProgrammeForm sessionId={sessionId} locationId={locationId} />}
      {editing && <ProgrammeForm key={editing.programmeId} sessionId={sessionId} locationId={locationId} programme={editing} onDone={() => setEditing(null)} />}
    </div>
  );
}
