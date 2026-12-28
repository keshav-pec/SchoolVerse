import { useState, type ComponentType } from 'react';
import { Link } from 'react-router';
import { ArrowLeft, ArrowRight, CircleCheck, CircleDashed, CircleMinus, Compass, Wand2 } from 'lucide-react';
import type { FinanceReadinessDTO, ReadinessStatus } from '@shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Can } from '@/components/sv/can';
import { DoneFold } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { cn } from '@/lib/utils';
import { useReadiness, useStandardSetup } from '../api';
import { CHECKLIST_INTRO } from '../help-copy';
import { BankTab } from './bank-tab';
import { ChartTab } from './chart-tab';
import { SchoolTaxTab } from './school-tax-tab';
import { YearsTab } from './years-tab';

const ICON: Record<ReadinessStatus, { Icon: ComponentType<{ className?: string }>; cls: string; label: string }> = {
  DONE: { Icon: CircleCheck, cls: 'text-success', label: 'Done' },
  NEEDS_ATTENTION: { Icon: CircleDashed, cls: 'text-warning', label: 'Needs attention' },
  NOT_NEEDED: { Icon: CircleMinus, cls: 'text-muted', label: 'Not needed' },
};

/** First-time walk-through. Each step is the real tab, so what is saved here is saved for good. Back and Skip are always there. */
const STEPS = [
  { title: 'School details', body: <SchoolTaxTab /> },
  {
    title: 'Year and accounts',
    body: (
      <div className="space-y-6">
        <YearsTab />
        <ChartTab />
      </div>
    ),
  },
  { title: 'Bank account', body: <BankTab /> },
  {
    title: 'Fee types',
    body: (
      <div className="space-y-3 text-sm">
        <p>The last step is to add your fee types, like Tuition and Annual Fee, and then make a fee plan. This is done on the Fee Plans page.</p>
        <Button asChild>
          <Link to="/finance/fees?tab=plans">
            Open Fee Plans <ArrowRight />
          </Link>
        </Button>
      </div>
    ),
  },
];

function GuidedSetup({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const current = STEPS[step]!;
  const last = step === STEPS.length - 1;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Step ${step + 1} of ${STEPS.length}: ${current.title}`}
      description="You can skip a step and come back to it later from the checklist."
      className="max-w-3xl"
      footer={
        <>
          <Button variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>
            <ArrowLeft /> Back
          </Button>
          {!last && (
            <Button variant="ghost" onClick={() => setStep(step + 1)}>
              Skip
            </Button>
          )}
          <Button onClick={() => (last ? onClose() : setStep(step + 1))}>{last ? 'Finish' : 'Next'}</Button>
        </>
      }
    >
      {current.body}
    </Modal>
  );
}

function ChecklistRow({ item }: { item: FinanceReadinessDTO['items'][number] }) {
  const { Icon, cls, label } = ICON[item.status];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3" data-status={item.status}>
      <Icon className={cn('size-5 shrink-0', cls)} aria-label={label} />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{item.title}</p>
        <p className="text-sm text-muted">{item.sentence}</p>
      </div>
      {item.fix && (
        <Button asChild size="sm" variant={item.status === 'NEEDS_ATTENTION' ? 'default' : 'outline'}>
          <Link to={item.fix.path} aria-label={`Fix: ${item.title}`}>
            Fix <span className="sr-only">{item.fix.label}</span>
          </Link>
        </Button>
      )}
    </li>
  );
}

/** The Setup Checklist: what is done, what needs attention, and a Fix button for each. */
export function ChecklistTab() {
  const q = useReadiness();
  const standard = useStandardSetup();
  const [guide, setGuide] = useState(false);
  const d = q.data;
  const todo = d?.items.filter((i) => i.status === 'NEEDS_ATTENTION') ?? [];
  const rest = d?.items.filter((i) => i.status !== 'NEEDS_ATTENTION') ?? [];
  return (
    <div className="space-y-4">
      <TabIntro title="How this works" need="required">
        {CHECKLIST_INTRO}
      </TabIntro>
      {q.isLoading && <Skeleton className="h-48" role="status" aria-label="Loading" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {d && (
        <>
          <Card aria-label="Setup progress">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-lg font-extrabold" data-testid="readiness-headline">
                  {d.headline}
                </p>
                <div className="mt-2 h-2 w-64 max-w-full overflow-hidden rounded-full bg-ink/10" role="progressbar" aria-valuemin={0} aria-valuemax={d.total} aria-valuenow={d.ready} aria-label="Setup progress">
                  <div className="h-full rounded-full bg-brand" style={{ width: `${d.total ? (d.ready / d.total) * 100 : 0}%` }} />
                </div>
              </div>
              <Can permission="finance:setup:manage">
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => standard.mutate()} loading={standard.isPending} loadingText="Setting up…">
                    <Wand2 /> Use The Standard Setup
                  </Button>
                  <Button onClick={() => setGuide(true)}>
                    <Compass /> Guide Me
                  </Button>
                </div>
              </Can>
            </div>
            {todo.length > 0 && (
              <ul className="mt-3 divide-y divide-line border-t border-line" aria-label="Setup checklist">
                {todo.map((item) => (
                  <ChecklistRow key={item.key} item={item} />
                ))}
              </ul>
            )}
            <DoneFold count={rest.length}>
              <ul className="divide-y divide-line" aria-label="Setup steps done">
                {rest.map((item) => (
                  <ChecklistRow key={item.key} item={item} />
                ))}
              </ul>
            </DoneFold>
          </Card>
        </>
      )}
      {guide && <GuidedSetup open onClose={() => setGuide(false)} />}
    </div>
  );
}
