import type { Permission } from '@shared';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/sv/page-header';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';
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

function StepBar({ steps, step, onStep }: { steps: typeof STEPS; step: string; onStep: (id: string) => void }) {
  return (
    <nav aria-label="Payroll steps" className="mb-4">
      <ol className="flex flex-wrap items-center gap-2">
        {steps.map((s, i) => {
          const on = s.id === step;
          return (
            <li key={s.id} className="flex items-center gap-2">
              {i > 0 && <span aria-hidden="true" className="h-px w-4 bg-line" />}
              <button
                type="button"
                aria-current={on ? 'step' : undefined}
                onClick={() => onStep(s.id)}
                className={cn('flex min-h-10 items-center gap-2 rounded-pill border px-3 text-sm font-semibold transition-colors', on ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink hover:border-brand/40')}
              >
                <span className={cn('grid size-5 place-items-center rounded-full text-[11px]', on ? 'bg-white text-brand' : 'bg-ink/8 text-muted')}>{i + 1}</span>
                {s.label}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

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
              <StepBar steps={steps} step={step} onStep={setStep} />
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
