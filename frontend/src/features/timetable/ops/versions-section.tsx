import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowRight, GitCompareArrows, MoreHorizontal, Plus } from 'lucide-react';
import { VERSION_PHASE_LABELS, type TimetableVersionDTO, type VersionPhase } from '@shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { useAuth } from '@/lib/auth';
import { formatDateOnly, formatRelative } from '@/lib/format';
import { NameDraft } from '../schedule/name-draft';
import { draftsOf, isDraft, publishedOf, scheduleUrl } from '../schedule/working';
import { useTimetableMutation } from '../api';
import { CreatePlanCard, useTimetablePlan } from '../context';
import { VERSIONS_INTRO } from '../help-copy';
import { ops, useCompare } from './api';

export const PHASE_TONE: Record<VersionPhase, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = { DRAFT: 'warning', READY: 'brand', UPCOMING: 'brand', ACTIVE: 'success', SUPERSEDED: 'neutral', DISCARDED: 'neutral' };
export const phaseLabel = (v: Pick<TimetableVersionDTO, 'phase'>) => (v.phase === 'ACTIVE' ? 'Published' : v.phase === 'UPCOMING' ? 'Upcoming' : v.phase === 'READY' ? 'Ready' : VERSION_PHASE_LABELS[v.phase]);
/** "From 1 Jul 2026 to 31 Mar 2027". A version replaced on (or before) the day it starts has no days of its own, so no end date is shown. */
const datesOf = (v: TimetableVersionDTO) => {
  if (!v.effectiveFrom) return 'Not published';
  if (v.effectiveTo && v.effectiveTo < v.effectiveFrom) return `From ${formatDateOnly(v.effectiveFrom)}, replaced by a newer version for the same day`;
  return `From ${formatDateOnly(v.effectiveFrom)}${v.effectiveTo ? ` to ${formatDateOnly(v.effectiveTo)}` : ''}`;
};
const isPublished = (v: TimetableVersionDTO) => v.phase === 'ACTIVE' || v.phase === 'UPCOMING' || v.phase === 'SUPERSEDED';

function Compare({ version, previous }: { version: TimetableVersionDTO; previous: TimetableVersionDTO | undefined }) {
  const diff = useCompare(version.versionId, previous?.versionId);
  if (diff.isLoading) return <Skeleton className="mt-3 h-16" role="status" aria-label="Comparing" />;
  if (diff.isError) return <ErrorState error={diff.error} onRetry={() => void diff.refetch()} />;
  if (!diff.data) return null;
  return (
    <div className="mt-3 rounded-xl border border-line bg-canvas/60 p-3 text-sm" aria-label="Changes">
      <p className="font-semibold">{diff.data.summary}</p>
      {diff.data.toVersionName && <p className="text-[13px] text-muted">Compared with {diff.data.toVersionName}.</p>}
      <ul className="mt-2 space-y-1">
        {diff.data.changes.slice(0, 40).map((c, i) => (
          <li key={`${c.entryId ?? 'x'}-${i}`} className="text-[13px]">
            <Badge tone={c.kind === 'ADDED' ? 'success' : c.kind === 'REMOVED' ? 'danger' : 'brand'}>{c.kind === 'ADDED' ? 'Added' : c.kind === 'REMOVED' ? 'Removed' : c.kind === 'MOVED' ? 'Moved' : 'Changed'}</Badge> <b>{c.label}</b> {c.was && c.now ? `${c.was} → ${c.now}` : (c.was ?? c.now)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({ version, previous }: { version: TimetableVersionDTO; previous: TimetableVersionDTO | undefined }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [compare, setCompare] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [rename, setRename] = useState(false);
  const draft = isDraft(version);
  const copy = useTimetableMutation(() => ops.clone(version.versionId), { success: (made) => `“${made.versionName}” is ready. Change it, then publish it.` });
  const discardIt = useTimetableMutation(() => ops.discard(version.versionId), { success: 'Draft discarded.' });
  const restore = useTimetableMutation(() => ops.restore(version.versionId), { success: 'Draft is back, with all its lessons.' });
  const canDraft = can('timetable:draft:create');
  const makeCopy = () => copy.mutate(undefined, { onSuccess: (made) => navigate(scheduleUrl(made.versionId)) });
  return (
    <Card className="p-4 sm:p-5" aria-label={version.versionName}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-base font-bold">
            {version.versionName}
            <Badge tone={PHASE_TONE[version.phase]}>{phaseLabel(version)}</Badge>
          </p>
          <p className="text-sm text-muted">
            {version.status === 'PUBLISHED' ? datesOf(version) : `Last changed ${formatRelative(version.updatedAt)}`} · {version.entryCount} {version.entryCount === 1 ? 'lesson' : 'lessons'}
            {version.publishedByName ? ` · published by ${version.publishedByName}` : ''}
          </p>
          {isPublished(version) && (version.publishedUnplacedCount > 0 || version.publishedWarningCount > 0) && (
            <p className="text-[13px] text-muted">
              Published with {[version.publishedUnplacedCount > 0 && `${version.publishedUnplacedCount} ${version.publishedUnplacedCount === 1 ? 'period' : 'periods'} not placed`, version.publishedWarningCount > 0 && `${version.publishedWarningCount} ${version.publishedWarningCount === 1 ? 'warning' : 'warnings'}`].filter(Boolean).join(' and ')}.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {previous && version.phase !== 'DISCARDED' && (
            <Button variant="ghost" size="sm" aria-expanded={compare} onClick={() => setCompare((c) => !c)}>
              <GitCompareArrows /> Compare
            </Button>
          )}
          {draft && (
            <>
              <Button asChild size="sm">
                <Link to={scheduleUrl(version.versionId)}>Open Draft</Link>
              </Button>
              {(can('timetable:review') || can('timetable:publish')) && (
                <Button asChild variant="outline" size="sm">
                  <Link to={`/timetable/versions/${version.versionId}/publish`}>
                    Review And Publish <ArrowRight />
                  </Link>
                </Button>
              )}
              {canDraft && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="icon-sm" aria-label={`More actions for ${version.versionName}`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setRename(true)}>Rename</DropdownMenuItem>
                    <DropdownMenuItem onSelect={makeCopy}>Make A Copy</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setDiscard(true)}>Discard Draft</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          )}
          {version.status === 'PUBLISHED' && (
            <>
              {canDraft && (
                <Button variant="outline" size="sm" loading={copy.isPending} loadingText="Making a copy…" onClick={makeCopy}>
                  Create Revision
                </Button>
              )}
              <Button asChild variant="outline" size="sm">
                <Link to={scheduleUrl(version.versionId)}>View</Link>
              </Button>
            </>
          )}
          {version.phase === 'DISCARDED' && canDraft && (
            <Button variant="outline" size="sm" loading={restore.isPending} loadingText="Bringing it back…" onClick={() => restore.mutate(undefined)}>
              Bring Back
            </Button>
          )}
        </div>
      </div>
      {compare && <Compare version={version} previous={previous} />}
      {draft && <NameDraft version={version} open={rename} onClose={() => setRename(false)} />}
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        title={`Discard ${version.versionName}?`}
        description="It moves to the discarded drafts at the bottom of this page. You can bring it back later. The published timetable is not touched."
        confirmLabel="Discard Draft"
        loadingLabel="Discarding…"
        tone="danger"
        onConfirm={async () => {
          await discardIt.mutateAsync(undefined);
        }}
      />
    </Card>
  );
}

/** `/timetable/versions`: the drafts being worked on, then the published versions. New ones start here. */
export function VersionsPage() {
  const { can } = useAuth();
  const { plan, versions: all, loading } = useTimetablePlan();
  const [showDiscarded, setShowDiscarded] = useState(false);
  const drafts = draftsOf(all);
  const published = all.filter(isPublished);
  const discarded = all.filter((v) => v.phase === 'DISCARDED');
  /** A draft is compared with what it would replace; a published version with the one before it. */
  const previousOf = (v: TimetableVersionDTO) => (isDraft(v) ? publishedOf(all) : published[published.indexOf(v) + 1]);
  return (
    <>
      <PageHeader
        title="Versions"
        actions={
          plan &&
          can('timetable:draft:create') && (
            <Button asChild>
              <Link to="/timetable/versions/new">
                <Plus /> Create New Version
              </Link>
            </Button>
          )
        }
      />
      <div className="space-y-4">
        <TabIntro title="How this works">{VERSIONS_INTRO}</TabIntro>
        {loading && <Skeleton className="h-40 rounded-card" role="status" aria-label="Loading" />}
        {!loading && !plan && <CreatePlanCard />}
        {!loading && plan && drafts.length + published.length === 0 && (
          <Card className="p-6 text-center">
            <h2 className="text-base font-bold">No timetable yet</h2>
            <p className="text-sm text-muted">Press Create New Version to make the first one.</p>
          </Card>
        )}
        {drafts.length > 0 && (
          <section aria-label="Drafts" className="space-y-3">
            <h2 className="text-base font-bold">Drafts ({drafts.length})</h2>
            {drafts.map((v) => (
              <Row key={v.versionId} version={v} previous={previousOf(v)} />
            ))}
          </section>
        )}
        {published.length > 0 && (
          <section aria-label="Published versions" className="space-y-3">
            <h2 className="text-base font-bold">Published</h2>
            {published.map((v) => (
              <Row key={v.versionId} version={v} previous={previousOf(v)} />
            ))}
          </section>
        )}
        {discarded.length > 0 && (
          <div>
            <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={showDiscarded} onClick={() => setShowDiscarded((o) => !o)}>
              {showDiscarded ? 'Hide discarded drafts' : `Show discarded drafts (${discarded.length})`}
            </Button>
            {showDiscarded && (
              <div className="mt-2 space-y-3">
                {discarded.map((v) => (
                  <Row key={v.versionId} version={v} previous={undefined} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
