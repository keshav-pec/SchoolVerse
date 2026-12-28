import { PageHeader } from '@/components/sv/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/lib/auth';
import { AccessTab } from './settings/access-tab';
import { ApprovalsTab } from './settings/approvals-tab';
import { BankTab } from './settings/bank-tab';
import { ChartTab } from './settings/chart-tab';
import { ChecklistTab } from './settings/checklist-tab';
import { SchoolTaxTab } from './settings/school-tax-tab';
import { YearsTab } from './settings/years-tab';
import { useTabParam } from './tab-param';

const TABS = [
  { id: 'checklist', label: 'Setup Checklist' },
  { id: 'school', label: 'School Details' },
  { id: 'bank', label: 'Bank & Cash' },
  { id: 'accounts', label: 'Years & Accounts' },
  { id: 'approvals', label: 'Approvals & Access' },
] as const;

/**
 * `/finance/settings`, five tabs. Years and the chart of accounts share one tab, and so do approvals and who-can-do-what. The tab is kept
 * in the address (`?tab=bank`) so the checklist's Fix buttons land on the right one; older names (`?tab=years`, `?tab=access` …) still work.
 */
export function FinanceSettingsPage() {
  const { can } = useAuth();
  const { tab, setTab } = useTabParam(
    TABS.map((t) => t.id),
    { aliases: { 'school-tax': 'school', years: 'accounts', chart: 'accounts', opening: 'accounts', access: 'approvals' } },
  );
  return (
    <>
      <PageHeader title="Finance Settings" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Finance settings sections">
          {TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="checklist">{tab === 'checklist' && <ChecklistTab />}</TabsContent>
        <TabsContent value="school">{tab === 'school' && <SchoolTaxTab />}</TabsContent>
        <TabsContent value="bank">{tab === 'bank' && <BankTab />}</TabsContent>
        <TabsContent value="accounts">
          {tab === 'accounts' && (
            <div className="space-y-6">
              <YearsTab />
              <ChartTab />
            </div>
          )}
        </TabsContent>
        <TabsContent value="approvals">
          {tab === 'approvals' && (
            <div className="space-y-6">
              <ApprovalsTab />
              {can('finance:access:manage') && <AccessTab />}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}
