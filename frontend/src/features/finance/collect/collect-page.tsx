import { useState } from 'react';
import { BellRing } from 'lucide-react';
import type { Permission } from '@shared';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Can } from '@/components/sv/can';
import { PageHeader } from '@/components/sv/page-header';
import { useAuth } from '@/lib/auth';
import { useVerificationQueue } from '../ops-api';
import { useTabParam } from '../tab-param';
import { ChequesTab } from './cheques-tab';
import { RemindersDrawer } from './drawers';
import { ReceiptsTab } from './receipts-tab';
import { RefundsTab } from './refunds-tab';
import { ShiftTab } from './shift-tab';
import { TakePayment } from './take-payment';
import { VerifyTab } from './verify-tab';

const TABS: { id: string; label: string; any: Permission[] }[] = [
  { id: 'take', label: 'Take Payment', any: ['finance:collection:record'] },
  { id: 'verify', label: 'To Check', any: ['finance:collection:verify', 'finance:view'] },
  { id: 'receipts', label: 'Receipts & Refunds', any: ['finance:view'] },
  { id: 'shift', label: 'My Shift', any: ['finance:cashier:shift', 'finance:cashier:supervise'] },
];

/**
 * `/finance/collect`: everything about money coming in, in four tabs. "To Check" holds the payments waiting for the bank and the
 * cheques; "Receipts & Refunds" holds both lists. Older addresses (`?tab=cheques`, `?tab=refunds`, `?tab=pending`) still land right.
 */
export function CollectPage() {
  const { can } = useAuth();
  const [reminders, setReminders] = useState(false);
  const tabs = TABS.filter((t) => t.any.some(can));
  const { tab, setTab } = useTabParam(
    tabs.map((t) => t.id),
    { aliases: { pending: 'verify', cheques: 'verify', refunds: 'receipts', shifts: 'shift' }, clear: ['student', 'guardian'] },
  );
  const queue = useVerificationQueue(can('finance:collection:verify'));
  return (
    <>
      <PageHeader
        title="Collect Payments"
        actions={
          <Can permission="finance:billing:create">
            <Button variant="outline" onClick={() => setReminders(true)}>
              <BellRing /> Send Reminders
            </Button>
          </Can>
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Collect payments sections">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
              {t.id === 'verify' && (queue.data?.total ?? 0) > 0 && (
                <span className="ml-1.5 grid min-w-5 place-items-center rounded-full bg-sun px-1.5 text-[11px] leading-5 font-bold text-navy" aria-label={`${queue.data!.total} waiting`}>
                  {queue.data!.total}
                </span>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="take">{tab === 'take' && <TakePayment />}</TabsContent>
        <TabsContent value="verify">
          {tab === 'verify' && (
            <div className="space-y-6">
              {can('finance:collection:verify') && <VerifyTab />}
              <ChequesTab />
            </div>
          )}
        </TabsContent>
        <TabsContent value="receipts">
          {tab === 'receipts' && (
            <div className="space-y-6">
              <ReceiptsTab />
              <RefundsTab />
            </div>
          )}
        </TabsContent>
        <TabsContent value="shift">{tab === 'shift' && <ShiftTab />}</TabsContent>
      </Tabs>
      <RemindersDrawer open={reminders} onClose={() => setReminders(false)} />
    </>
  );
}
