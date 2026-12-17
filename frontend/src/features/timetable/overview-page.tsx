import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, CalendarCheck2, ClipboardCheck, Plus, UserRoundCog } from 'lucide-react';
import { WEEKDAY_LABELS, type TimetableOverviewDTO, type TimetablePlanDTO, type TimetableReadinessAreaDTO, type TimetableReadinessItemDTO } from '@shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { DoneFold } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { StatTile } from '@/components/sv/stat-tile';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { useReadiness } from './api';
import { CreatePlanCard, useTimetablePlan } from './context';
import { useOverview } from './ops/api';
import { OVERVIEW_INTRO } from './help-copy';
import { isDraft, onVersion, scheduleUrl, setupUrl } from './schedule/working';

function Item({ item, versionId }: { item: TimetableReadinessItemDTO; versionId: string | undefined }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-line bg-white p-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-ink">{item.message}</p>
        {item.examples.length > 0 && <p className="mt-0.5 text-[13px] text-muted">{item.examples.join(' · ')}</p>}
      </div>
      <Button asChild variant="outline" size="sm" className="shrink-0">
        <Link to={onVersion(item.fix.path, versionId)}>
          {item.fix.label} <ArrowRight />
        </Link>
      </Button>
    </li>
  );
}

function Area({ area, versionId }: { area: TimetableReadinessAreaDTO; versionId: string | undefined }) {
  const ready = area.status === 'READY';
  // A setup from scratch can miss the same thing for every class. Three rows are enough to start with.
  const [all, setAll] = useState(false);
  const items = all || area.items.length <= 4 ? area.items : area.items.slice(0, 3);
  return (
    <Card className="space-y-3 p-4 sm:p-5" aria-label={area.label}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-bold">{area.label}</h3>
        <Badge tone={ready ? 'success' : 'warning'}>{ready ? 'All set' : area.summary}</Badge>
      </div>
      {!ready && (
        <ul className="space-y-2">
          {items.map((item) => (
            <Item key={item.key} item={item} versionId={versionId} />
          ))}
        </ul>
      )}
      {items.length < area.items.length && (
        <Button size="sm" variant="ghost" className="-ml-2" onClick={() => setAll(true)}>
          Show {area.items.length - items.length} more
        </Button>
      )}
    </Card>
  );
}

/** One card about the timetable: which version it is, how complete it is, today, and the one button that comes next. */
function StatusCard({ plan, o, setupBlocked }: { plan: TimetablePlanDTO; o: TimetableOverviewDTO; setupBlocked: boolean }) {
  const { can } = useAuth();
  const canStart = can('timetable:draft:create');
  const none = !o.versionId;
  const main = none
    ? { to: '/timetable/versions/new', label: 'Create Timetable', Icon: Plus }
    : o.next === 'REVIEW_AND_PUBLISH' && o.draftVersionId
      ? { to: `/timetable/versions/${o.draftVersionId}/publish`, label: 'Review And Publish', Icon: ClipboardCheck }
      : o.next === 'OPEN_DAILY_OPERATIONS'
        ? { to: '/timetable/daily', label: 'Open Daily Operations', Icon: UserRoundCog }
        : { to: o.draftVersionId ? scheduleUrl(o.draftVersionId) : '/timetable/schedule', label: 'Open Schedule', Icon: CalendarCheck2 };
  const problems = o.clashes + o.warnings;
  return (
    <Card className="space-y-4 p-4 sm:p-5" aria-label="Timetable status">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-bold" data-testid="status-line">
            {o.statusLine}
          </h2>
          <p className="text-sm text-muted">
            {plan.planName} · {formatDateOnly(plan.effectiveFrom)} to {formatDateOnly(plan.effectiveTo)} · {plan.operatingDays.map((d) => WEEKDAY_LABELS[d].slice(0, 3)).join(', ')}
          </p>
          {o.draftVersionId && (o.publishedName || o.draftCount > 1) && (
            <p className="text-sm text-muted">
              {o.publishedName && <>The school follows {o.publishedName}. </>}
              {o.draftCount > 1 && (
                <Link to="/timetable/versions" className="font-semibold text-brand hover:underline">
                  See All {o.draftCount} Drafts
                </Link>
              )}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {!none && canStart && (
            <Button asChild variant="outline">
              <Link to="/timetable/versions/new">
                <Plus /> Create New Version
              </Link>
            </Button>
          )}
          {!(none && (setupBlocked || !canStart)) && (
            <Button asChild>
              <Link to={main.to}>
                <main.Icon /> {main.label}
              </Link>
            </Button>
          )}
        </div>
      </div>
      {!none && (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile
            label="Lessons placed"
            value={<span data-testid="coverage">{o.placed} of {o.needed}</span>}
            hint={o.ux.unresolved > 0 ? `${o.ux.unresolved} still to place` : 'Everything is placed'}
          />
          <StatTile label="Clashes" value={o.clashes} tone={o.clashes > 0 ? 'danger' : undefined} hint={o.warnings > 0 ? `and ${o.warnings} ${o.warnings === 1 ? 'warning' : 'warnings'}` : problems === 0 ? 'No warnings' : undefined} />
          {o.today && (
            <StatTile
              label="Today"
              value={<span data-testid="today-line">{o.today.uncovered === 0 ? 'All covered' : `${o.today.uncovered} with no teacher`}</span>}
              tone={o.today.uncovered > 0 ? 'danger' : undefined}
              hint={o.today.absentTeachers === 0 ? 'No teacher is away' : `${o.today.absentTeachers} ${o.today.absentTeachers === 1 ? 'teacher' : 'teachers'} away`}
            />
          )}
        </div>
      )}
    </Card>
  );
}

/** `/timetable`. Where the timetable stands, and what is still missing in the setup. When nothing is missing, the setup part is not shown. */
export function TimetableOverviewPage() {
  const { plan, version, loading } = useTimetablePlan();
  const readiness = useReadiness(plan?.planId);
  const overview = useOverview(plan?.locationId, plan?.academicSessionId, version && isDraft(version) ? version.versionId : undefined);
  const r = readiness.data;
  const missing = r?.areas.filter((a) => a.status !== 'READY') ?? [];

  return (
    <>
      <PageHeader
        title="Timetable Overview"
        actions={
          plan && (
            <Button asChild variant="outline">
              <Link to={version ? setupUrl(version.versionId, 'week') : '/timetable/setup'}>Open Setup</Link>
            </Button>
          )
        }
      />
      <div className="space-y-4">
        {loading && <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading" />}
        {!loading && !plan && (
          <>
            <TabIntro title="How this works">{OVERVIEW_INTRO}</TabIntro>
            <CreatePlanCard />
          </>
        )}
        {plan && (
          <>
            {overview.isLoading && <Skeleton className="h-40 rounded-card" role="status" aria-label="Loading the timetable" />}
            {overview.isError && <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />}
            {overview.data && <StatusCard plan={plan} o={overview.data} setupBlocked={!r || !r.canSmartDraft} />}
            {readiness.isError && <ErrorState error={readiness.error} onRetry={() => void readiness.refetch()} />}
            {r && missing.length > 0 && (
              <section className="space-y-3" aria-label="Setup to finish">
                <div>
                  <h2 className="text-base font-bold" aria-live="polite">
                    {r.message}
                  </h2>
                  <p className="text-sm text-muted">{r.canSmartDraft ? 'You can already build the timetable. Missing teachers or rooms only leave some lessons out.' : r.smartDraftBlockedBy.join(' ')}</p>
                </div>
                <div className="grid items-start gap-4 lg:grid-cols-2">
                  {missing.map((area) => (
                    <Area key={area.area} area={area} versionId={version?.versionId} />
                  ))}
                </div>
                <DoneFold count={r.areas.length - missing.length} className="mt-0">
                  <div className="grid gap-4 lg:grid-cols-2">
                    {r.areas
                      .filter((a) => a.status === 'READY')
                      .map((area) => (
                        <Area key={area.area} area={area} versionId={version?.versionId} />
                      ))}
                  </div>
                </DoneFold>
              </section>
            )}
          </>
        )}
      </div>
    </>
  );
}
