import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, Copy, Layers, Link2, Pencil, Plus, Trash2, Unlink } from 'lucide-react';
import { SUBJECT_OFFERING_TYPES, SUBJECT_OFFERING_TYPE_LABELS, type SubjectOfferingDTO, type SubjectOfferingType } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { Skeleton } from '@/components/ui/skeleton';
import { ComboboxField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { useAcademicMutation, useClassOfferings, useSections, useSession, useSubjectOfferings, useSubjects } from '../api';
import { ClassPicker } from '../class-picker';
import { CopySubjectsDialog } from '../copy-subjects-dialog';
import { SectionSubjectsDialog } from '../section-subjects-dialog';
import type { TabProps } from '../session-page';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { StatusToggle } from '../status-toggle';

const OFFERING_TYPE_OPTIONS = SUBJECT_OFFERING_TYPES.map((t) => ({ value: t, label: SUBJECT_OFFERING_TYPE_LABELS[t] }));

function OfferingTypeHelp() {
  return (
    <>
      <p>What kind of subject this is for the class:</p>
      <ul>
        <li><b>Mandatory</b>: every student studies it.</li>
        <li><b>Elective</b>: students may choose it from a set of options.</li>
        <li><b>Optional / additional</b>: an extra subject some students take on top of the rest.</li>
        <li><b>Language</b>: a language subject, such as Hindi or Punjabi.</li>
        <li><b>Skill</b>: a skill or activity subject, such as Art or Computers.</li>
        <li><b>Internal</b>: the school teaches and marks it itself; it isn’t reported to the board.</li>
      </ul>
      <p>If students pick between subjects, also set that up on the Subject Choice Rules tab.</p>
    </>
  );
}

/**
 * The "different subjects for different sections" switch (Class XI: Medical in A, Non-Medical in B…). Ticking it opens the grid;
 * nothing is saved until the grid is saved. Unticking sends every subject back to every section.
 */
function BySectionCard({ classOfferingId, sessionId, locationId, readOnly, onGoTo }: { classOfferingId: string; sessionId: string; locationId: string; readOnly: boolean; onGoTo?: (tab: string) => void }) {
  const classes = useClassOfferings(sessionId, locationId);
  const sections = useSections(classOfferingId);
  const subjects = useSubjectOfferings(classOfferingId);
  const [editing, setEditing] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const off = useAcademicMutation((_: void) => api.put(`/class-offerings/${classOfferingId}/subject-sections`, { enabled: false }), { success: 'Every section now has the same subjects.' });

  const schoolClass = (classes.data ?? []).find((c) => c.classOfferingId === classOfferingId);
  if (!schoolClass) return null;
  const on = schoolClass.subjectsBySection;
  const activeSections = (sections.data ?? []).filter((s) => s.status === 'ACTIVE').length;
  const subjectCount = (subjects.data ?? []).filter((o) => o.status === 'ACTIVE').length;
  const blocked = !on && sections.isSuccess && activeSections < 2 ? 'sections' : !on && subjects.isSuccess && subjectCount === 0 ? 'subjects' : null;

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <label className="flex min-w-[240px] flex-1 items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4 accent-[var(--color-brand)]"
            checked={on}
            disabled={readOnly || blocked !== null || off.isPending}
            onChange={() => (on ? setConfirmOff(true) : setEditing(true))}
          />
          <span>
            <span className="flex items-center gap-1.5 font-bold">
              Different subjects for different sections
              <InfoTip label="About different subjects for different sections">
                <p>Tick this when sections of the same class study different subjects. For example, in Class XI:</p>
                <ul>
                  <li>Section A: Physics, Chemistry, Biology (Medical)</li>
                  <li>Section B: Physics, Chemistry, Maths (Non-Medical)</li>
                  <li>Section C: Accountancy, Business Studies (Commerce)</li>
                </ul>
                <p>Subjects that every section studies, like English, stay ticked for all sections.</p>
              </InfoTip>
            </span>
            <span className="block text-[13px] text-muted">
              {on ? 'Each section has its own subjects. Use Edit to change them.' : 'Leave this off if every section of this class studies the same subjects.'}
            </span>
          </span>
        </label>
        {on && !readOnly && (
          <Button variant="outline" onClick={() => setEditing(true)}>
            <Pencil /> Edit Subjects By Section
          </Button>
        )}
      </div>
      {blocked && !readOnly && (
        <Alert tone="info" className="mt-3">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {blocked === 'sections' ? 'This class has only one section. Add another section first, then come back here.' : 'This class has no subjects yet. Add its subjects below first.'}
            {blocked === 'sections' && onGoTo && (
              <Button variant="outline" size="sm" onClick={() => onGoTo('classes')}>
                Go To Classes &amp; Sections <ArrowRight />
              </Button>
            )}
          </span>
        </Alert>
      )}
      {editing && <SectionSubjectsDialog classOfferingId={classOfferingId} sessionId={sessionId} locationId={locationId} className={schoolClass.displayName} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title="Same subjects for every section?"
        description={`Every subject of ${schoolClass.displayName} goes back to every section. The section choices you made are removed.`}
        confirmLabel="Use Same Subjects"
        loadingLabel="Saving…"
        icon={<Layers />}
        onConfirm={async () => {
          await off.mutateAsync();
        }}
      />
    </Card>
  );
}

function Offerings({ classOfferingId, sessionId, locationId, readOnly, draft, onGoTo }: { classOfferingId: string; sessionId: string; locationId: string; readOnly: boolean; draft: boolean; onGoTo?: (tab: string) => void }) {
  const offerings = useSubjectOfferings(classOfferingId);
  const subjects = useSubjects({ status: 'ACTIVE' }, 200);
  const session = useSession(sessionId);
  const pinned = session.data?.locations.find((l) => l.locationId === locationId)?.boardRuleVersionId;
  const classes = useClassOfferings(sessionId, locationId);
  const sectionList = useSections(classOfferingId);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [type, setType] = useState<SubjectOfferingType>('MANDATORY');
  const [error, setError] = useState<string | null>(null);

  const add = useAcademicMutation((_: void) => api.post(`/class-offerings/${classOfferingId}/subjects`, { subjectIds: [...picked], offeringType: type }), { quiet: true, success: 'Subjects added.' });
  const patch = useAcademicMutation(({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/subject-offerings/${id}`, body));
  const remove = useAcademicMutation((id: string) => api.delete<void>(`/subject-offerings/${id}`), { success: 'Subject removed.' });

  if (offerings.isLoading) return <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading subjects" />;
  if (offerings.isError) return <ErrorState error={offerings.error} onRetry={() => void offerings.refetch()} retrying={offerings.isFetching} />;
  const list = offerings.data ?? [];
  const offered = new Set(list.map((o) => o.subjectId));
  const available = (subjects.data?.items ?? []).filter((s) => !offered.has(s.subjectId));
  const classBySection = (classes.data ?? []).find((c) => c.classOfferingId === classOfferingId)?.subjectsBySection ?? false;
  const sectionName = (o: SubjectOfferingDTO) => {
    if (!o.sectionOfferingIds) return 'All sections';
    const codes = (sectionList.data ?? []).filter((s) => o.sectionOfferingIds!.includes(s.sectionOfferingId)).map((s) => s.sectionCode);
    return codes.length === 0 ? 'No section yet' : `Section ${codes.join(', ')}`;
  };
  const mappingFor = (o: SubjectOfferingDTO) => subjects.data?.items.find((s) => s.subjectId === o.subjectId)?.boardCodes.find((c) => c.boardRuleVersionId === pinned);

  return (
    <div className="space-y-6">
      <BySectionCard classOfferingId={classOfferingId} sessionId={sessionId} locationId={locationId} readOnly={readOnly} onGoTo={onGoTo} />
      {list.length === 0 ? (
        <Card>
          <EmptyState title="No subjects offered yet" description={readOnly ? undefined : 'Add subjects below, or copy the list from another class.'} />
        </Card>
      ) : (
        <ul className="space-y-2" aria-label="Subject offerings">
          {list.map((o) => {
            const mapping = mappingFor(o);
            return (
              <li key={o.subjectOfferingId} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-white px-4 py-3">
                <div className="min-w-[160px] flex-1">
                  <p className="font-bold">{o.subjectName}</p>
                  <p className="text-[13px] text-muted">
                    {o.subjectCode}
                    {o.boardSubjectCode ? ` · board code ${o.boardSubjectCode}` : ''}
                    {classBySection ? ` · ${sectionName(o)}` : ''}
                  </p>
                </div>
                {readOnly ? (
                  <span className="text-sm">{SUBJECT_OFFERING_TYPE_LABELS[o.offeringType]}</span>
                ) : (
                  <Combobox
                    aria-label={`Offering type of ${o.subjectName}`}
                    className="h-9 w-44"
                    value={o.offeringType}
                    onChange={(v) => patch.mutate({ id: o.subjectOfferingId, body: { offeringType: v } })}
                    options={OFFERING_TYPE_OPTIONS}
                    searchPlaceholder="Search types…"
                  />
                )}
                {!readOnly && mapping && !o.boardSubjectDefinitionId && (
                  <Button variant="outline" size="sm" onClick={() => patch.mutate({ id: o.subjectOfferingId, body: { boardSubjectDefinitionId: mapping.definitionId } })}>
                    <Link2 /> Map To {mapping.boardSubjectCode}
                  </Button>
                )}
                {!readOnly && o.boardSubjectDefinitionId && (
                  <Button variant="ghost" size="sm" onClick={() => patch.mutate({ id: o.subjectOfferingId, body: { boardSubjectDefinitionId: null } })}>
                    <Unlink /> Unlink Board Code
                  </Button>
                )}
                <StatusToggle status={o.status} label={o.subjectName} disabled={readOnly} onToggle={() => patch.mutate({ id: o.subjectOfferingId, body: { status: o.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' } })} />
                {!readOnly && draft && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Delete ${o.subjectName}`} onClick={() => remove.mutate(o.subjectOfferingId)}>
                    <Trash2 />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!readOnly && (
        <Card>
          <CardHeader>
            <div>
              <HelpHeading
                title="Add subjects"
                helpLabel="How to add subjects"
                help={
                  <>
                    <p>Tick the subjects taught in this class, choose their type, then press Add.</p>
                    <p>The list comes from your school’s Subject Master. Missing a subject? <Link to="/academics/subjects" className="font-semibold text-brand underline">Add it in the Subject Master</Link> first.</p>
                    <p><b>Board code</b>: the code your board (e.g. CBSE) uses for the subject. It links on its own when one is known.</p>
                  </>
                }
              />
              <CardDescription>Tick the subjects taught in this class. Board codes link up on their own when one is known.</CardDescription>
            </div>
          </CardHeader>
          {available.length === 0 ? (
            <p className="text-sm text-muted">Every active subject is already offered for this class.</p>
          ) : (
            <fieldset className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <legend className="sr-only">Subjects</legend>
              {available.map((s) => (
                <label key={s.subjectId} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm hover:border-brand/50">
                  <input
                    type="checkbox"
                    className="accent-[var(--color-brand)]"
                    checked={picked.has(s.subjectId)}
                    onChange={() => setPicked((cur) => (cur.has(s.subjectId) ? new Set([...cur].filter((x) => x !== s.subjectId)) : new Set([...cur, s.subjectId])))}
                  />
                  {s.name}
                </label>
              ))}
            </fieldset>
          )}
          {error && <Alert tone="danger" className="mt-3">{error}</Alert>}
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <ComboboxField
              containerClassName="w-52"
              label="Offering type"
              required
              labelAside={<InfoTip label="About offering types"><OfferingTypeHelp /></InfoTip>}
              value={type}
              onChange={(v) => setType(v as SubjectOfferingType)}
              options={OFFERING_TYPE_OPTIONS}
              searchPlaceholder="Search types…"
            />
            <Button
              disabled={picked.size === 0}
              loading={add.isPending}
              loadingText="Adding…"
              onClick={async () => {
                setError(null);
                try {
                  await add.mutateAsync();
                  setPicked(new Set());
                } catch (err) {
                  setError(messageFor(err));
                }
              }}
            >
              <Plus /> Add {picked.size || ''} Subject{picked.size === 1 ? '' : 's'}
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

export function SubjectsTab({ sessionId, locationId, readOnly, status, onGoTo }: TabProps) {
  const [classOfferingId, setClassOfferingId] = useState('');
  const [copyOpen, setCopyOpen] = useState(false);
  const masterSubjects = useSubjects({ status: 'ACTIVE' }, 200);
  const masterEmpty = !readOnly && masterSubjects.isSuccess && masterSubjects.data.items.length === 0;
  return (
    <div className="space-y-5">
      <TabIntro title="Subjects" need="required">
        <p>List the subjects taught in each class. Pick a class, then tick its subjects. Every class needs at least one subject.</p>
        <p><b>First time?</b> Subjects are chosen from your school’s subject list (the Subject Master). Add them there first, then come back here.</p>
        <p><b>Tip:</b> Once one class is done, use “Copy from another class” to save time.</p>
        <p><b>Class XI or XII with streams?</b> Tick “Different subjects for different sections” to give each section its own subjects, such as Medical in A and Non-Medical in B.</p>
      </TabIntro>
      {masterEmpty ? (
        <Card>
          <EmptyState
            title="Add your school’s subjects first"
            description="Your subject list is empty, so there is nothing to pick here yet. Add subjects like English or Maths to the Subject Master, then come back to this tab and choose them for each class."
            action={
              <Button asChild>
                <Link to="/academics/subjects">
                  Go To Subject Master <ArrowRight />
                </Link>
              </Button>
            }
          />
        </Card>
      ) : (
        <ClassPicker sessionId={sessionId} locationId={locationId} value={classOfferingId} onChange={setClassOfferingId}
          actions={(id) =>
            readOnly ? null : (
              <>
                <Button variant="outline" onClick={() => setCopyOpen(true)}>
                  <Copy /> Copy From Another Class
                </Button>
                {copyOpen && <CopySubjectsDialog classOfferingId={id} sessionId={sessionId} locationId={locationId} onClose={() => setCopyOpen(false)} />}
              </>
            )
          }
        >
          {(id) => <Offerings key={id} classOfferingId={id} sessionId={sessionId} locationId={locationId} readOnly={readOnly} draft={status === 'DRAFT'} onGoTo={onGoTo} />}
        </ClassPicker>
      )}
    </div>
  );
}
