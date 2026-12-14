import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { CheckCircle2, Copy, Play, Plus, Save, Send, Trash2, Undo2 } from 'lucide-react';
import { BOARD_CHECK_NOTE, EXAM_STARTERS, EXAM_STARTER_LABELS, type ExamRulesContent, type ExamRulesDTO, type ExamRulesOverviewDTO, type ExamStarter } from '@shared';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextField, TextareaField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ApiError } from '@/lib/api';
import { useAuth, useSession } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { examApi, useExamMutation, useExamRules } from './api';
import { ProblemList, RulesStatusBadge, TickChips } from './bits';
import { COPY } from './help-copy';
import { LayoutTab } from './layout-tab';
import { CombineTab, GradesTab, PassMarksTab, SpecialCasesTab, SubjectsTab, type EditorProps } from './rules-editor';

const TABS = [
  { key: 'subjects', label: 'Subjects & Marks' },
  { key: 'grades', label: 'Grades & Pass Marks' },
  { key: 'more', label: 'Other Settings' },
  { key: 'layout', label: 'Report Card' },
] as const;
type TabKey = (typeof TABS)[number]['key'];
/** Links made before the tabs were merged still open the right one. */
const OLD_TABS: Record<string, TabKey> = { pass: 'grades', combine: 'more', special: 'more' };
const tabOf = (raw: string | null): TabKey => (raw && TABS.some((t) => t.key === raw) ? (raw as TabKey) : raw && OLD_TABS[raw] ? OLD_TABS[raw] : 'subjects');

/** Only the rules' own fields go back to the server (the schema is strict). */
export function contentOf(r: ExamRulesDTO): ExamRulesContent {
  return structuredClone({
    classes: r.classes,
    gradeScales: r.gradeScales,
    levelScales: r.levelScales,
    absentRule: r.absentRule,
    roundingRule: r.roundingRule,
    displayDecimals: r.displayDecimals,
    markDecimals: r.markDecimals,
    grace: r.grace,
    supplementary: r.supplementary,
    checkedBy: r.checkedBy,
    checkedOn: r.checkedOn,
  });
}

function StarterCards({ value, onChange }: { value: ExamStarter; onChange: (v: ExamStarter) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Starter">
      {EXAM_STARTERS.map((s) => (
        <label key={s} className={cn('flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2.5 text-sm', value === s ? 'border-brand bg-brand-soft' : 'border-line')}>
          <input type="radio" name="rules-starter" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={value === s} onChange={() => onChange(s)} />
          <span>
            <b className="block font-semibold">{EXAM_STARTER_LABELS[s].label}</b>
            <span className="text-[13px] text-muted">{EXAM_STARTER_LABELS[s].help}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── no rules yet

function StartRules({ overview }: { overview: ExamRulesOverviewDTO }) {
  const [starter, setStarter] = useState<ExamStarter>('MARKS_INTERNAL_80_20');
  const [classes, setClasses] = useState<string[]>(() => overview.classes.map((c) => c.classOfferingId));
  const [error, setError] = useState<string | null>(null);
  const create = useExamMutation((body: Parameters<typeof examApi.createRules>[0]) => examApi.createRules(body), { quiet: true, success: 'Draft rules created. Look through each tab, then send them for approval.' });
  const scope = { locationId: overview.locationId, academicSessionId: overview.academicSessionId };
  const go = (body: Parameters<typeof examApi.createRules>[0]) => {
    setError(null);
    create.mutate(body, { onError: (e) => setError(e instanceof ApiError && e.fieldErrors.classOfferingIds ? e.fieldErrors.classOfferingIds : messageFor(e)) });
  };

  if (overview.classes.length === 0)
    return (
      <Alert tone="warning" title="No classes here yet">
        Add classes to this school year in Academic Setup first. Exam Rules are set for each class.
      </Alert>
    );
  return (
    <Card aria-label="Start your Exam Rules">
      <HelpHeading title="Start your Exam Rules" help={<p>{COPY.starterHelp}</p>} helpLabel="About starters" className="text-base font-bold" />
      {error && (
        <Alert tone="danger" className="mt-3">
          {error}
        </Alert>
      )}
      <div className="mt-3 space-y-3">
        <StarterCards value={starter} onChange={setStarter} />
        <TickChips label="Classes" required options={overview.classes.map((c) => ({ value: c.classOfferingId, label: c.name }))} value={classes} onChange={setClasses} hint="Classes that are marked the same way. Add the others later with their own starter." />
        <div className="flex flex-wrap justify-end gap-2">
          {overview.lastSession && (
            <Button variant="outline" onClick={() => go({ ...scope, from: 'COPY', copyFromRulesId: overview.lastSession!.rulesId })} disabled={create.isPending}>
              <Copy aria-hidden="true" /> Copy From {overview.lastSession.sessionName}
            </Button>
          )}
          <Button onClick={() => go({ ...scope, from: 'STARTER', starter, classOfferingIds: classes })} loading={create.isPending} loadingText="Creating…" disabled={classes.length === 0}>
            Use This Starter
          </Button>
        </div>
        {overview.lastSession && <p className="text-right text-[13px] text-muted">{COPY.copyHelp}</p>}
      </div>
    </Card>
  );
}

// ───────────────────────────────────────────────────────────── the rules

/** One card that says where the rules are and what to do next, with the board check. */
function StatusCard({ shown, overview, content, setContent, editable, canApprove, canSetup }: { shown: ExamRulesDTO; overview: ExamRulesOverviewDTO; content: ExamRulesContent; setContent: (c: ExamRulesContent) => void; editable: boolean; canApprove: boolean; canSetup: boolean }) {
  const active = overview.active;
  const next =
    shown.status === 'DRAFT'
      ? editable
        ? 'Go through the tabs below, fill in “Checked by”, then press Send For Approval.'
        : 'These rules are still being prepared.'
      : shown.status === 'PENDING_APPROVAL'
        ? canApprove
          ? 'Look through the tabs, then press Approve or Send Back at the bottom. The person who made the rules cannot approve them.'
          : COPY.approverHelp
        : shown.status === 'APPROVED'
          ? canSetup
            ? 'Approved. Press Put In Use when you are ready. Exams already planned keep the rules they started with.'
            : 'Approved. The School Admin puts them in use.'
          : `New exams use these rules${shown.activatedAt ? ` (in use since ${formatDateOnly(shown.activatedAt)})` : ''}.${canSetup ? ' To change them, press Change Rules: the ones in use stay until the new version is approved.' : ''}`;
  return (
    <Card aria-label="Where you are" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="rules-status">
        <RulesStatusBadge status={shown.status} version={shown.versionNumber || undefined} />
        {shown.needsBoardCheck && <Badge tone="warning">{BOARD_CHECK_NOTE}</Badge>}
      </div>
      <p className="text-sm">
        {next}
        {shown.status !== 'ACTIVE' && active ? <span className="text-muted"> Version {active.versionNumber} stays in use until then.</span> : null}
      </p>
      {shown.sentBackNote && shown.status === 'DRAFT' && <p className="text-sm font-semibold text-warning">Sent back: “{shown.sentBackNote}”</p>}
      {editable ? (
        <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
          <TextField
            label="Checked by"
            value={content.checkedBy ?? ''}
            maxLength={80}
            placeholder="Anita Kapoor (Principal)"
            onChange={(e) => setContent({ ...content, checkedBy: e.target.value })}
            hint="Who checked these rules with your board."
            labelAside={
              <InfoTip label="About the board check">
                <p>{COPY.boardCheck}</p>
              </InfoTip>
            }
          />
          <TextField label="Checked on" type="date" value={content.checkedOn ?? ''} onChange={(e) => setContent({ ...content, checkedOn: e.target.value || null })} hint="Optional." />
        </div>
      ) : content.checkedBy ? (
        <p className="text-[13px] text-muted">
          Checked with the board by {content.checkedBy}
          {content.checkedOn ? ` on ${formatDateOnly(content.checkedOn)}` : ''}.
        </p>
      ) : null}
    </Card>
  );
}

function AddClassesDialog({ classIds, overview, onClose, onAdd, busy }: { classIds: string[]; overview: ExamRulesOverviewDTO; onClose: () => void; onAdd: (starter: ExamStarter, ids: string[]) => void; busy: boolean }) {
  const [starter, setStarter] = useState<ExamStarter>('MARKS_INTERNAL_80_20');
  const [ids, setIds] = useState(classIds);
  const free = overview.classes.filter((c) => classIds.includes(c.classOfferingId));
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Add classes from a starter"
      description="These classes get their own rules, starting from the example you pick."
      className="max-w-2xl"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => onAdd(starter, ids)} loading={busy} loadingText="Adding…" disabled={ids.length === 0}>
            Add Classes
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <StarterCards value={starter} onChange={setStarter} />
        <TickChips label="Classes" required options={free.map((c) => ({ value: c.classOfferingId, label: c.name }))} value={ids} onChange={setIds} />
      </div>
    </Modal>
  );
}

function RulesView({ shown, overview }: { shown: ExamRulesDTO; overview: ExamRulesOverviewDTO }) {
  const { can } = useAuth();
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const tab = tabOf(params.get('tab'));
  const canSetup = can('exam:setup');
  const canApprove = canSetup || can('exam:result:approve');
  const editable = canSetup && shown.status === 'DRAFT';
  const saved = contentOf(shown);
  const [content, setContent] = useState<ExamRulesContent>(saved);
  const [extraNames, setExtraNames] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sendBack, setSendBack] = useState(false);
  const [note, setNote] = useState('');
  const [discard, setDiscard] = useState(false);
  const [addFor, setAddFor] = useState<string[] | null>(null);
  const dirty = editable && JSON.stringify(content) !== JSON.stringify(saved);
  const errors = shown.problems.filter((p) => p.severity === 'ERROR');
  const names = { classes: shown.classNames, subjects: { ...shown.subjectNames, ...extraNames } };
  const mutate = useExamMutation(async (fn: () => Promise<unknown>) => fn(), { quiet: true });
  const missing = overview.classes.filter((c) => !content.classes.some((g) => g.classOfferingIds.includes(c.classOfferingId)));

  /** Runs one step; the screen shows the server's words if it is refused. Returns whether it worked. */
  const step = async (label: string, fn: () => Promise<unknown>, success?: string) => {
    setError(null);
    setBusy(label);
    try {
      await mutate.mutateAsync(fn);
      if (success) toast.success(success);
      return true;
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'VALIDATION_FAILED' ? `Some numbers are not right: ${Object.values(e.fieldErrors)[0] ?? e.message}` : messageFor(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const cleaned = () => ({ ...content, checkedBy: content.checkedBy?.trim() || null, checkedOn: content.checkedOn || null });
  /** Saves the changes, if any, and gives the new revision (null if it failed). The server checks the rules on every save; problems come back with them. */
  const saveDraft = async (quiet = false): Promise<ExamRulesDTO | null> => {
    if (!dirty) return shown;
    setError(null);
    setBusy('save');
    try {
      const next = (await mutate.mutateAsync(() => examApi.saveRules(shown.rulesId, shown.revision, cleaned()))) as ExamRulesDTO;
      setContent(contentOf(next));
      if (!quiet) toast.success('Draft saved.');
      return next;
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'VALIDATION_FAILED' ? `Some numbers are not right: ${Object.values(e.fieldErrors)[0] ?? e.message}` : messageFor(e));
      return null;
    } finally {
      setBusy(null);
    }
  };
  const submit = async () => {
    const next = await saveDraft(true);
    if (!next) return;
    if (next.problems.some((p) => p.severity === 'ERROR')) {
      setError('Some problems must be fixed before the rules can be sent for approval.');
      return;
    }
    await step('submit', () => examApi.submitRules(shown.rulesId, next.revision), 'Sent for approval.');
  };

  const editorProps: EditorProps = { content, set: setContent, readOnly: !editable, problems: dirty ? [] : shown.problems, names, overview, nameSubject: (id, name) => setExtraNames((n) => ({ ...n, [id]: name })) };

  return (
    <div className="space-y-4">
      <StatusCard shown={shown} overview={overview} content={content} setContent={setContent} editable={editable} canApprove={canApprove} canSetup={canSetup} />
      {!dirty && <ProblemList problems={shown.problems} />}

      {editable && missing.length > 0 && (
        <Card aria-label="Classes without rules" className="border-warning/30">
          <p className="text-sm">
            <b>{missing.map((c) => c.name).join(', ')}</b> {missing.length === 1 ? 'has' : 'have'} no Exam Rules yet.
          </p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => setAddFor(missing.map((c) => c.classOfferingId))}>
            <Plus aria-hidden="true" /> Add Classes
          </Button>
        </Card>
      )}

      <Tabs value={tab} onValueChange={(v) => setParams((p) => (p.set('tab', v), p), { replace: true })}>
        <TabsList aria-label="Exam Rules sections">
          {TABS.map((t) => (
            <TabsTrigger key={t.key} value={t.key}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="subjects">
          <SubjectsTab {...editorProps} onStarterForClasses={(ids) => setAddFor(ids)} />
        </TabsContent>
        <TabsContent value="grades" className="space-y-4">
          <GradesTab {...editorProps} />
          <PassMarksTab {...editorProps} />
        </TabsContent>
        <TabsContent value="more" className="space-y-4">
          <CombineTab {...editorProps} />
          <SpecialCasesTab {...editorProps} />
        </TabsContent>
        <TabsContent value="layout">
          <LayoutTab locationId={overview.locationId} sessionId={overview.academicSessionId} schoolName={session.tenant.name} />
        </TabsContent>
      </Tabs>

      {tab !== 'layout' && (editable || (shown.status === 'PENDING_APPROVAL' && canApprove) || (shown.status === 'APPROVED' && canSetup) || (shown.status === 'ACTIVE' && canSetup && !overview.working)) && (
        <div className="sticky bottom-0 z-20 -mx-1 bg-canvas/95 px-1 pt-2 pb-1 backdrop-blur">
          <Card className="space-y-2 p-3" aria-label="Actions">
            {error && (
              <Alert tone="danger" title="That did not work">
                {error}
              </Alert>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
              {editable && (
                <>
                  <Button variant="ghost" className="sm:mr-auto" onClick={() => setDiscard(true)}>
                    <Trash2 aria-hidden="true" /> Discard Draft
                  </Button>
                  {dirty ? <p className="text-[13px] text-muted">You have changes that are not saved yet.</p> : errors.length > 0 && <p className="text-sm text-danger">Fix the problems above before sending for approval.</p>}
                  <Button variant="outline" onClick={() => void saveDraft()} loading={busy === 'save'} loadingText="Saving…" disabled={!dirty}>
                    <Save aria-hidden="true" /> Save Draft
                  </Button>
                  <Button onClick={() => void submit()} loading={busy === 'submit'} loadingText="Sending…" disabled={!dirty && errors.length > 0}>
                    <Send aria-hidden="true" /> Send For Approval
                  </Button>
                </>
              )}
              {shown.status === 'PENDING_APPROVAL' && canApprove && (
                <>
                  <Button variant="outline" onClick={() => setSendBack(true)}>
                    <Undo2 aria-hidden="true" /> Send Back
                  </Button>
                  <Button onClick={() => void step('approve', () => examApi.approveRules(shown.rulesId, shown.revision), 'Rules approved.')} loading={busy === 'approve'} loadingText="Approving…">
                    <CheckCircle2 aria-hidden="true" /> Approve
                  </Button>
                </>
              )}
              {shown.status === 'APPROVED' && canSetup && (
                <Button onClick={() => void step('activate', () => examApi.activateRules(shown.rulesId, shown.revision), `Version ${shown.versionNumber} is now in use.`)} loading={busy === 'activate'} loadingText="Putting in use…">
                  <Play aria-hidden="true" /> Put In Use
                </Button>
              )}
              {shown.status === 'ACTIVE' && canSetup && !overview.working && (
                <Button variant="outline" onClick={() => void step('change', () => examApi.createRules({ locationId: overview.locationId, academicSessionId: overview.academicSessionId, from: 'COPY', copyFromRulesId: shown.rulesId }), 'A new draft was made from the rules in use.')} loading={busy === 'change'} loadingText="Starting…">
                  <Copy aria-hidden="true" /> Change Rules
                </Button>
              )}
            </div>
          </Card>
        </div>
      )}
      {tab === 'layout' && error && (
        <Alert tone="danger" title="That did not work">
          {error}
        </Alert>
      )}

      <Modal
        open={sendBack}
        onOpenChange={(o) => !o && setSendBack(false)}
        title="Send the rules back"
        description="Say what needs to change. The person who made them sees your note."
        footer={
          <>
            <Button variant="outline" onClick={() => setSendBack(false)}>
              Cancel
            </Button>
            <Button
              disabled={!note.trim()}
              loading={busy === 'send-back'}
              loadingText="Sending…"
              onClick={async () => {
                if (await step('send-back', () => examApi.sendBackRules(shown.rulesId, shown.revision, note.trim()), 'Sent back with your note.')) setSendBack(false);
              }}
            >
              Send Back
            </Button>
          </>
        }
      >
        <TextareaField label="What needs to change" required rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Modal>
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        title="Discard this draft?"
        description={overview.active ? `Your changes are thrown away. Version ${overview.active.versionNumber} stays in use.` : 'The draft rules are thrown away. You can start again from a starter.'}
        confirmLabel="Discard Draft"
        loadingLabel="Discarding…"
        tone="danger"
        onConfirm={async () => {
          await step('discard', () => examApi.discardRules(shown.rulesId), 'Draft discarded.');
        }}
      />
      {addFor && (
        <AddClassesDialog
          classIds={addFor}
          overview={overview}
          busy={busy === 'add'}
          onClose={() => setAddFor(null)}
          onAdd={async (starter, ids) => {
            const next = await saveDraft(true);
            if (next && (await step('add', () => examApi.addClasses(shown.rulesId, { revision: next.revision, starter, classOfferingIds: ids }), 'Classes added.'))) setAddFor(null);
          }}
        />
      )}
    </div>
  );
}

function RulesBody() {
  const ctx = useStudentContext();
  const session = useSession();
  const [params] = useSearchParams();
  const q = useExamRules(ctx.locationId, ctx.sessionId);
  if (ctx.loading) return <Skeleton className="h-64 rounded-card" />;
  if (!ctx.locationId || !ctx.sessionId)
    return (
      <Alert tone="warning" title={ctx.session ? 'No campus yet' : 'No school year yet'}>
        {ctx.session ? 'Add a campus in School Setup before setting up exams.' : 'Create a school year in Academic Setup before setting up exams.'}
      </Alert>
    );
  if (q.isLoading) return <Skeleton className="h-64 rounded-card" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const overview = q.data!;
  const shown = overview.working ?? overview.active;
  if (!shown)
    return params.get('tab') === 'layout' ? (
      <LayoutTab locationId={ctx.locationId} sessionId={ctx.sessionId} schoolName={session.tenant.name} />
    ) : (
      <div className="space-y-4">
        <StartRules overview={overview} />
        <p className="text-sm text-muted">
          The report card layout can be set up now too:{' '}
          <Link className="font-semibold text-brand hover:underline" to="?tab=layout">
            Go To Report Card Layout
          </Link>
        </p>
      </div>
    );
  // Keyed by version and state, not revision: a save keeps the screen as it is; the next state starts fresh.
  return <RulesView key={`${shown.rulesId}:${shown.status}`} shown={shown} overview={overview} />;
}

export function ExamRulesPage() {
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <PageHeader eyebrow="Exams" title="Exam Rules" />
        <ContextBar />
        <TabIntro title="Exam Rules" need="required">
          <p>{COPY.rulesIntro}</p>
        </TabIntro>
        <RulesBody />
      </div>
    </StudentContextProvider>
  );
}
