import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/sv/page-header';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/lib/auth';
import { Combobox } from '@/components/ui/combobox';
import { CreatePlanCard, useTimetablePlan } from './context';
import { draftsOf, isDraft, publishedOf, versionHint } from './schedule/working';
import { SetupSteps } from './setup-steps';
import { AvailabilityTab } from './tabs/availability-tab';
import { GroupsTab } from './tabs/groups-tab';
import { NeedsTab } from './tabs/needs-tab';
import { PeriodsTab } from './tabs/periods-tab';
import { WeekTab } from './tabs/week-tab';

const TABS = [
  { id: 'week', label: 'School Day Setup' },
  { id: 'periods', label: 'School Week' },
  { id: 'needs', label: 'Subject Needs' },
  { id: 'availability', label: 'Teacher Availability' },
  { id: 'groups', label: 'Teaching Groups' },
] as const;

/** `/timetable/setup`. The tab lives in the address (`?tab=needs`), so the Fix buttons on the Overview land on the right one. */
export function TimetableSetupPage() {
  const { can } = useAuth();
  const { plan, version, versions, loading } = useTimetablePlan();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab = TABS.some((t) => t.id === requested) ? (requested as string) : 'week';
  const canEdit = can('timetable:setup:manage');
  // Which version's setup this is. Versions that were not started from scratch share one, so say who else uses it before anything is changed.
  const choices = [...draftsOf(versions), ...versions.filter((v) => v.phase === 'ACTIVE' || v.phase === 'UPCOMING')];
  const live = publishedOf(versions);
  const shared = !!version && !!live && version.versionId !== live.versionId && live.planId === version.planId;
  const openVersion = (id: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('version', id);
      return next;
    });

  return (
    <>
      <PageHeader title="Timetable Setup" />
      {plan && version && choices.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Combobox aria-label="Version" className="h-9 w-72" value={version.versionId} onChange={openVersion} options={choices.map((v) => ({ value: v.versionId, label: v.versionName, hint: versionHint(v) }))} searchPlaceholder="Search versions…" />
          <p className="text-sm text-muted">{shared ? `It shares this setup with ${live.versionName}, which the school ${live.phase === 'ACTIVE' ? 'follows now' : 'follows next'}. Changes here count for both.` : isDraft(version) ? 'This setup is only for this draft.' : 'This is the setup of the timetable in use.'}</p>
        </div>
      )}
      {plan && version && isDraft(version) && (
        <div className="mb-4">
          <SetupSteps plan={plan} versionId={version.versionId} />
        </div>
      )}
      {loading && <Skeleton className="h-48 rounded-card" role="status" aria-label="Loading" />}
      {!loading && !plan && <CreatePlanCard />}
      {plan && (
        <Tabs
          key={plan.planId}
          value={tab}
          onValueChange={(v) =>
            setParams((p) => {
              const next = new URLSearchParams(p);
              next.set('tab', v);
              return next;
            })
          }
        >
          <TabsList aria-label="Timetable setup sections">
            {TABS.map((t) => (
              <TabsTrigger key={t.id} value={t.id}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="week">
            <WeekTab plan={plan} canEdit={canEdit} />
          </TabsContent>
          <TabsContent value="periods">
            <PeriodsTab plan={plan} canEdit={canEdit} />
          </TabsContent>
          <TabsContent value="needs">
            <NeedsTab plan={plan} canEdit={canEdit} />
          </TabsContent>
          <TabsContent value="availability">
            <AvailabilityTab plan={plan} canEdit={can('timetable:faculty_availability:manage')} />
          </TabsContent>
          <TabsContent value="groups">
            <GroupsTab plan={plan} canEdit={canEdit} />
          </TabsContent>
        </Tabs>
      )}
    </>
  );
}
