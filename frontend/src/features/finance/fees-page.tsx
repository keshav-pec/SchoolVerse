import { PageHeader } from '@/components/sv/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabParam } from './tab-param';
import { AccountsTab } from './tabs/accounts-tab';
import { BillingTab } from './tabs/billing-tab';
import { ConcessionsTab } from './tabs/concessions-tab';
import { LateFeesTab } from './tabs/late-fees-tab';
import { OptionalFeesTab } from './tabs/optional-fees-tab';
import { PlansTab } from './tabs/plans-tab';

const TABS = [
  { id: 'accounts', label: 'Students' },
  { id: 'billing', label: 'Billing' },
  { id: 'plans', label: 'Fee Plans' },
  { id: 'optional', label: 'Optional Fees' },
  { id: 'concessions', label: 'Concessions' },
  { id: 'latefees', label: 'Late Fees' },
] as const;

/**
 * `/finance/fees`: the tab is kept in the address (`?tab=billing`). Bill corrections (the old Adjustments tab) sit on the Billing tab,
 * so `?tab=adjustments` opens Billing.
 */
export function FeesPage() {
  const { tab, setTab } = useTabParam(
    TABS.map((t) => t.id),
    { aliases: { adjustments: 'billing' }, clear: ['family'] },
  );
  return (
    <>
      <PageHeader title="Student Fees" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Student fees sections">
          {TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="accounts">{tab === 'accounts' && <AccountsTab />}</TabsContent>
        <TabsContent value="billing">{tab === 'billing' && <BillingTab />}</TabsContent>
        <TabsContent value="plans">{tab === 'plans' && <PlansTab />}</TabsContent>
        <TabsContent value="optional">{tab === 'optional' && <OptionalFeesTab />}</TabsContent>
        <TabsContent value="concessions">{tab === 'concessions' && <ConcessionsTab />}</TabsContent>
        <TabsContent value="latefees">{tab === 'latefees' && <LateFeesTab />}</TabsContent>
      </Tabs>
    </>
  );
}
