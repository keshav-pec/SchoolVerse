import { Link } from 'react-router';
import { ReceiptIndianRupee } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { useAuth } from '@/lib/auth';
import { useTabParam } from '../finance/tab-param';
import { useGstProfile } from './api';
import { FeeTypesCard } from './fee-types-card';
import { GstNumbersCard } from './gst-numbers';
import { SETTINGS_INTRO } from './help-copy';
import { OverviewTab } from './overview-tab';
import { RecordsTab } from './records-tab';
import { TaxCodesCard } from './tax-codes-card';

/**
 * `/finance/gst`: Overview, Records and Settings. A school that never had a GST number has nothing to record, so it sees Overview and Settings
 * only. The older addresses (`/finance/tax`, and `?tab=gst` or `?tab=tax` of Reports & Books) open Records.
 */
export function GstPage() {
  const { can } = useAuth();
  const allowed = can('finance:gst:view');
  const profile = useGstProfile(allowed);
  const p = profile.data;
  const records = p && !(p.result === 'NOT_NEEDED' && p.registrations.length === 0) && (can('finance:report:view') || can('finance:tax:review') || can('finance:tax:manage'));
  const tabs = [{ id: 'overview', label: 'Overview' }, ...(records ? [{ id: 'records', label: 'Records' }] : []), { id: 'settings', label: 'Settings' }];
  const { tab, setTab } = useTabParam(
    tabs.map((t) => t.id),
    { aliases: { gst: 'records', tax: 'records' }, clear: ['month'] },
  );

  // A Fix link can bring someone here who looks after fees but not GST. Say who can help, not "Not found".
  if (!allowed)
    return (
      <>
        <PageHeader title="GST" />
        <EmptyState
          illustration={<ReceiptIndianRupee className="size-12 text-muted" aria-hidden="true" />}
          title="The accountant looks after GST"
          description="Tell the school’s accountant what you need changed. If this is your job, ask your School Admin for access."
          action={
            <Button asChild variant="outline">
              <Link to="/finance">Go To Overview</Link>
            </Button>
          }
        />
      </>
    );

  return (
    <>
      <PageHeader title="GST" />
      {profile.isLoading && <Skeleton className="h-64" role="status" aria-label="Loading" />}
      {profile.isError && !p && <ErrorState error={profile.error} onRetry={() => void profile.refetch()} retrying={profile.isFetching} />}
      {p && (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList aria-label="GST sections">
            {tabs.map((t) => (
              <TabsTrigger key={t.id} value={t.id}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview">{tab === 'overview' && <OverviewTab profile={p} />}</TabsContent>
          {records && <TabsContent value="records">{tab === 'records' && <RecordsTab />}</TabsContent>}
          <TabsContent value="settings">
            {tab === 'settings' && (
              <div className="space-y-4">
                <TabIntro title="How this works">{SETTINGS_INTRO}</TabIntro>
                <GstNumbersCard profile={p} />
                <TaxCodesCard />
                <FeeTypesCard profile={p} />
              </div>
            )}
          </TabsContent>
        </Tabs>
      )}
    </>
  );
}
