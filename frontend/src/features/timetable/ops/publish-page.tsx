import { useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { RULE_LABELS, type RuleCode, type TimetablePlanDTO, type ValidationClashDTO, type ValidationSectionDTO, type ValidationWarningDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/ui/tooltip';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { BackLink } from '@/components/sv/back-link';
import { ChecklistHeading, DoneFold } from '@/components/sv/done-fold';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useTimetableMutation } from '../api';
import { useTimetablePlan } from '../context';
import { DAILY_TIPS, PUBLISH_INTRO } from '../help-copy';
import { EditorProvider } from '../schedule/editor';
import { FIXABLE_RULES, FixThisForMe } from '../schedule/dialogs';
import { useVersion, useVersions } from '../schedule/api';
import { scheduleUrl, setupUrl } from '../schedule/working';
import { ops, useCompare, useValidation } from './api';
import { todayIso } from './views-page';

const addDay = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Where a lesson is in the Schedule, so "Open" lands on it. */
const cellLink = (versionId: string, p: { sectionOfferingId: string | null; teachingGroupId: string | null; entryId: string }) =>
  scheduleUrl(versionId, { ...(p.teachingGroupId ? { view: 'group', id: p.teachingGroupId } : { view: 'section', id: p.sectionOfferingId ?? '' }), entry: p.entryId });

function Bar({ placed, needed }: { placed: number; needed: number }) {
  const pct = needed > 0 ? Math.round((placed / needed) * 100) : 0;
  return (
    <div className="h-2 w-full overflow-hidden rounded-pill bg-ink/8" role="img" aria-label={`${placed} of ${needed} placed`}>
      <div className={cn('h-full rounded-pill', pct >= 100 ? 'bg-success' : 'bg-brand')} style={{ width: `${pct}%` }} />
    </div>
  );
}

function SectionBars({ sections }: { sections: ValidationSectionDTO[] }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {sections.map((s) => (
        <li key={s.sectionOfferingId} className="space-y-1 rounded-xl border border-line p-3">
          <p className="flex items-center justify-between text-sm font-semibold">
            {s.label}
            <span className={cn('text-[13px]', s.left === 0 && !s.empty ? 'text-success' : 'text-muted')}>{s.empty ? 'Nothing placed' : `${s.placed} of ${s.needed}`}</span>
          </p>
          <Bar placed={s.placed} needed={s.needed} />
        </li>
      ))}
    </ul>
  );
}

function ClashRow({ clash, versionId }: { clash: ValidationClashDTO; versionId: string }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-danger/30 bg-danger-soft/30 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 text-sm">
        <p className="font-semibold">{clash.label}</p>
        <p className="text-[13px] text-muted">{clash.issues[0]?.message}</p>
      </div>
      <Button asChild variant="outline" size="sm">
        <Link to={cellLink(versionId, clash)}>Open</Link>
      </Button>
    </li>
  );
}

function WarningRow({ w, versionId, onFix }: { w: ValidationWarningDTO; versionId: string; onFix: (w: ValidationWarningDTO) => void }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-line p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 text-sm">
        <p className="font-semibold">{w.label}</p>
        <p className="text-[13px] text-muted">{w.message}</p>
      </div>
      <div className="flex gap-2">
        <Button asChild variant="outline" size="sm">
          <Link to={cellLink(versionId, w)}>Open</Link>
        </Button>
        {FIXABLE_RULES.includes(w.rule as RuleCode) && (
          <Button size="sm" onClick={() => onFix(w)}>
            Fix This For Me
          </Button>
        )}
      </div>
    </li>
  );
}

/** `/timetable/versions/:id/publish`: one short list ("All 36 sections complete. 0 clashes. 6 warnings."), then the details, then the button. */
export function PublishPage() {
  const { id } = useParams();
  const { plans, versions } = useTimetablePlan();
  const plan = plans.find((p) => p.planId === versions.find((v) => v.versionId === id)?.planId) ?? plans[0];
  if (!id) return <Navigate to="/timetable/versions" replace />;
  return (
    <EditorProvider versionId={id}>
      <Review versionId={id} plan={plan} />
    </EditorProvider>
  );
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const latest = (...dates: (string | null | undefined)[]) => dates.filter((d): d is string => !!d).sort().at(-1)!;

function Review({ versionId, plan }: { versionId: string; plan: TimetablePlanDTO | undefined }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const versions = useVersions(plan?.planId);
  const live = useVersion(versionId);
  const version = live.data ?? versions.data?.find((v) => v.versionId === versionId);
  const open = version?.status === 'DRAFT' || version?.status === 'READY';
  const validation = useValidation(versionId, version?.rev, !!version && open);
  const running = versions.data?.find((v) => v.phase === 'ACTIVE');
  // The latest published version that counts. The new one takes over from it, so it cannot start before it does.
  const upcoming = versions.data?.find((v) => v.phase === 'UPCOMING');
  // A version started from scratch is compared with the timetable it will replace.
  const against = version?.sourceVersionId ? undefined : (upcoming ?? running)?.versionId;
  const compare = useCompare(versionId, against, open && (!!version?.sourceVersionId || !!against));
  const earliest = latest(todayIso(), plan?.effectiveFrom, upcoming?.effectiveFrom);
  const [chosenStart, setStartsOn] = useState<string | null>(null);
  const startsOn = chosenStart ?? earliest;
  const [tick, setTick] = useState(false);
  const [fix, setFix] = useState<ValidationWarningDTO | null>(null);
  const v = validation.data;

  const ready = useTimetableMutation(() => ops.markReady(versionId), { success: 'Marked ready for review.' });
  const publish = useTimetableMutation(() => ops.publish(versionId, { effectiveFrom: startsOn, acknowledgeWarnings: tick }), { success: (r) => r.message });

  const later = startsOn > todayIso();
  const replaces = [upcoming, running].find((x) => x?.effectiveFrom && x.effectiveFrom <= startsOn);
  const startNote = !later
    ? replaces
      ? `It replaces ${replaces.versionName} from today.`
      : 'It is used from today.'
    : upcoming && startsOn === upcoming.effectiveFrom
      ? `It replaces ${upcoming.versionName}, which was to start on the same day.`
      : running
        ? `The current timetable runs until ${formatDateOnly(addDay(upcoming?.effectiveFrom && upcoming.effectiveFrom < startsOn ? upcoming.effectiveFrom : startsOn, -1))}.`
        : `It starts on ${formatDateOnly(startsOn)}.`;
  const badDate = startsOn < earliest ? `Choose ${formatDateOnly(earliest)} or a later day.` : plan && startsOn > plan.effectiveTo ? `The school year ends on ${formatDateOnly(plan.effectiveTo)}. Choose an earlier day.` : undefined;
  const reasons = useMemo(() => {
    if (!v) return [];
    const out: string[] = [];
    if (v.entryCount === 0) out.push('Nothing is placed yet.');
    if (v.clashCount > 0) out.push(`${v.clashCount} ${v.clashCount === 1 ? 'clash' : 'clashes'} must be fixed first.`);
    return out;
  }, [v]);

  if (!version && (versions.isLoading || live.isLoading)) return <Skeleton className="h-64 rounded-card" role="status" aria-label="Loading" />;
  if (!version) return <ErrorState error={live.error ?? versions.error} onRetry={() => void live.refetch()} />;
  const blockedByTick = !!v?.needsAcknowledge && !tick;
  const planned = v?.sections.filter((s) => s.needed > 0 || !s.empty) ?? [];
  const unplanned = v?.sections.filter((s) => s.needed === 0 && s.empty) ?? [];
  const incomplete = planned.filter((s) => s.left > 0 || s.empty);
  const complete = planned.filter((s) => s.left === 0 && !s.empty);
  const issues = v ? [v.unplacedCount > 0 && `${count(v.unplacedCount, 'period')} ${v.unplacedCount === 1 ? 'is' : 'are'} not placed`, v.warningCount > 0 && `there ${v.warningCount === 1 ? 'is' : 'are'} ${count(v.warningCount, 'warning')}`].filter(Boolean) : [];

  return (
    <>
      <BackLink to="/timetable/versions">Versions</BackLink>
      <PageHeader title="Review And Publish" description={version.versionName} />
      <div className="space-y-4">
        <TabIntro title="How this works">{PUBLISH_INTRO}</TabIntro>
        {!open && (
          <Alert tone="info" title="This timetable is not a draft any more">
            It was {version.phase === 'DISCARDED' ? 'discarded' : 'published'}, so there is nothing to publish.{' '}
            <Link to="/timetable/versions" className="font-semibold text-brand underline">
              Go To Versions
            </Link>
          </Alert>
        )}
        {open && validation.isLoading && <Skeleton className="h-40 rounded-card" role="status" aria-label="Checking the timetable" />}
        {open && validation.isError && <ErrorState error={validation.error} onRetry={() => void validation.refetch()} />}
        {open && v && (
          <>
            <Card className={cn('space-y-3 p-4 sm:p-5', v.canPublish ? 'border-success/40 bg-success-soft/30' : 'border-danger/40 bg-danger-soft/30')}>
              <h2 className="flex items-center gap-2 text-base font-bold" aria-live="polite" data-testid="validation-summary">
                {v.canPublish ? <CircleCheck className="size-5 shrink-0 text-success" aria-hidden="true" /> : <TriangleAlert className="size-5 shrink-0 text-danger" aria-hidden="true" />}
                {v.summary}
              </h2>
              <div className="space-y-1">
                <TextField label="Starts on" required type="date" containerClassName="max-w-56" min={earliest} max={plan?.effectiveTo} error={badDate} value={startsOn} onChange={(e) => e.target.value && setStartsOn(e.target.value)} labelAside={<InfoTip label="About the start day">{DAILY_TIPS.startsOn}</InfoTip>} />
                <p className="text-sm text-muted" data-testid="starts-note">
                  {!badDate && startNote}
                </p>
              </div>
              {v.needsAcknowledge && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 size-4 accent-brand" checked={tick} onChange={(e) => setTick(e.target.checked)} />
                  <span>I know {issues.join(' and ')}, and I want to publish.</span>
                </label>
              )}
              {reasons.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5 text-sm text-danger" aria-label="Why it cannot be published">
                  {reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                {can('timetable:review') && !can('timetable:publish') && version.status === 'DRAFT' && (
                  <Button variant="outline" disabled={!v.canPublish} loading={ready.isPending} loadingText="Checking…" onClick={() => ready.mutate(undefined)}>
                    Mark Ready For Review
                  </Button>
                )}
                {can('timetable:publish') && (
                  <Button disabled={!v.canPublish || blockedByTick || !!badDate} loading={publish.isPending} loadingText="Publishing…" onClick={() => publish.mutate(undefined, { onSuccess: () => navigate('/timetable/versions') })}>
                    Publish
                  </Button>
                )}
                {version.status === 'READY' && <Badge tone="brand">Ready for review</Badge>}
              </div>
            </Card>

            {v.clashCount > 0 && (
              <Card className="space-y-2 p-4 sm:p-5" aria-label="Clashes">
                <h2 className="text-base font-bold">Clashes to fix ({v.clashCount})</h2>
                <ul className="space-y-2">{v.clashes.map((c) => <ClashRow key={c.entryId} clash={c} versionId={versionId} />)}</ul>
              </Card>
            )}

            {v.sections.length > 0 && (
              <Card className="space-y-3 p-4 sm:p-5" aria-label="Sections">
                <ChecklistHeading title="Sections" left={incomplete.length} />
                {incomplete.length > 0 && <SectionBars sections={incomplete} />}
                <DoneFold count={complete.length} className="mt-0">
                  <SectionBars sections={complete} />
                </DoneFold>
                {unplanned.length > 0 && (
                  <p className="text-sm text-muted">
                    Not on this timetable, because they have no Subject Needs: {unplanned.map((s) => s.label).join(', ')}.{' '}
                    {can('timetable:setup:manage') && (
                      <Link to={setupUrl(versionId, 'needs')} className="font-semibold text-brand hover:underline">
                        Set Subject Needs
                      </Link>
                    )}
                  </p>
                )}
              </Card>
            )}

            {v.warningCount > 0 && (
              <Card className="space-y-3 p-4 sm:p-5" aria-label="Warnings">
                <h2 className="text-base font-bold">Warnings ({v.warningCount})</h2>
                {v.warnings.map((g) => (
                  <details key={g.rule} className="rounded-xl border border-line">
                    <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">
                      {RULE_LABELS[g.rule]} <Badge tone="warning">{g.count}</Badge>
                    </summary>
                    <ul className="space-y-2 p-3 pt-1">{g.items.map((w) => <WarningRow key={`${w.entryId}-${w.message}`} w={w} versionId={versionId} onFix={setFix} />)}</ul>
                  </details>
                ))}
              </Card>
            )}

            {(version.sourceVersionId || against) && (
              <Card className="space-y-2 p-4 sm:p-5" aria-label="What changed">
                <h2 className="text-base font-bold">What changed</h2>
                {compare.isLoading && <Skeleton className="h-16" role="status" aria-label="Comparing" />}
                {compare.data && (
                  <>
                    <p className="text-sm">
                      <span className="font-semibold">{compare.data.summary}</span>
                      {compare.data.toVersionName && <span className="text-muted"> Compared with {compare.data.toVersionName}.</span>}
                    </p>
                    {compare.data.changes.length > 0 && (
                      <details open={compare.data.changes.length <= 8}>
                        <summary className="cursor-pointer text-sm font-semibold text-brand">See {count(compare.data.changes.length, 'change')}</summary>
                        <ul className="mt-2 space-y-1">
                          {compare.data.changes.map((c, i) => (
                            <li key={`${c.entryId ?? 'x'}-${i}`} className="text-sm">
                              <Badge tone={c.kind === 'ADDED' ? 'success' : c.kind === 'REMOVED' ? 'danger' : 'brand'}>{c.kind === 'ADDED' ? 'Added' : c.kind === 'REMOVED' ? 'Removed' : c.kind === 'MOVED' ? 'Moved' : 'Changed'}</Badge> <b>{c.label}</b> {c.was && c.now ? `${c.was} → ${c.now}` : (c.was ?? c.now)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </>
                )}
              </Card>
            )}
          </>
        )}
      </div>
      {fix && <FixThisForMe entryId={fix.entryId} rule={fix.rule} open onClose={() => setFix(null)} />}
    </>
  );
}
