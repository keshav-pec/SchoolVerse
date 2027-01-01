import type { Permission } from '@shared';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/sv/page-header';
import { StepBar } from '@/components/sv/step-bar';
import { useAuth } from '@/lib/auth';
import { useTabParam } from '../tab-param';
import { AdvancesTab } from './advances-tab';
import { InputsTab } from './inputs-tab';
import { PaymentsTab } from './payments-tab';
import { PayslipsTab } from './payslips-tab';
import { PayrollReportsTab } from './reports-tab';
import { RunsTab } from './runs-tab';
import { SetupTab } from './setup-tab';

/** The month's work, in the order it is done. Each step only for people allowed to do it. */
const STEPS: { id: string; label: string; any: Permission[] }[] = [
  { id: 'inputs', label: 'Days Worked', any: ['payroll:input:manage'] },
  { id: 'run', label: 'Work Out Salaries', any: ['payroll:run:prepare', 'payroll:run:approve', 'payroll:report:view'] },
  { id: 'pay', label: 'Pay Salaries', any: ['payroll:disbursement:manage', 'payroll:disbursement:verify'] },
  { id: 'payslips', label: 'Payslips', any: ['payroll:salary:view_sensitive'] },
];
const SETUP: Permission[] = ['payroll:setup:manage', 'payroll:structure:manage', 'payroll:run:approve'];
const ADVANCES: Permission[] = ['payroll:input:manage', 'payroll:run:approve', 'payroll:disbursement:manage'];

/** Older addresses (`?tab=inputs`, `?tab=payments` …) open the matching step. */
const OLD_TAB_STEP: Record<string, string> = { runs: 'run', inputs: 'inputs', payments: 'pay', settlements: 'pay', payslips: 'payslips' };

/**
 * `/finance/payroll`: three tabs. **Monthly Payroll** walks through the month's steps (days worked, work out salaries, pay, payslips);
 * **Salary Setup** holds the salary rules, who earns what, and advances; **Reports**. The tab, step and month live in the address
 * (`?tab=month&step=pay&month=2026-11`).
 */
export function PayrollPage() {
  const { can } = useAuth();
  const steps = STEPS.filter((s) => s.any.some(can));
  const tabs = [
    { id: 'month', label: 'Monthly Payroll', show: steps.length > 0 },
    { id: 'setup', label: 'Salary Setup', show: SETUP.some(can) || ADVANCES.some(can) },
    { id: 'reports', label: 'Reports', show: can('payroll:report:view') },
  ].filter((t) => t.show);
  const { tab, setTab, raw, params, setParams } = useTabParam(
    tabs.map((t) => t.id),
    { aliases: { runs: 'month', inputs: 'month', payments: 'month', settlements: 'month', payslips: 'month', advances: 'setup', salaries: 'setup', rules: 'setup' }, clear: ['step'] },
  );
  const wanted = params.get('step') ?? (raw ? OLD_TAB_STEP[raw] : undefined);
  const step = steps.find((s) => s.id === wanted)?.id ?? steps.find((s) => s.id === 'run')?.id ?? steps[0]?.id ?? 'run';
  const setStep = (id: string) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('tab', 'month');
      n.set('step', id);
      return n;
    });

  return (
    <>
      <PageHeader title="Payroll" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Payroll sections">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="month">
          {tab === 'month' && (
            <>
              <div className="mb-4">
                <StepBar label="Payroll steps" steps={steps} step={step} onStep={setStep} />
              </div>
              {step === 'inputs' && <InputsTab />}
              {step === 'run' && <RunsTab />}
              {step === 'pay' && <PaymentsTab />}
              {step === 'payslips' && <PayslipsTab />}
            </>
          )}
        </TabsContent>
        <TabsContent value="setup">
          {tab === 'setup' && (
            <div className="space-y-6">
              {SETUP.some(can) && <SetupTab />}
              {ADVANCES.some(can) && <AdvancesTab />}
            </div>
          )}
        </TabsContent>
        <TabsContent value="reports">{tab === 'reports' && <PayrollReportsTab />}</TabsContent>
      </Tabs>
    </>
  );
}
