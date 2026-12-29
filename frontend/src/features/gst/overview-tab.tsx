import { useState } from 'react';
import { Link } from 'react-router';
import { CircleCheck } from 'lucide-react';
import type { GstProfileDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ChecklistHeading } from '@/components/sv/done-fold';
import { TabIntro } from '@/components/sv/help';
import { useAuth } from '@/lib/auth';
import { formatDateOnly } from '@/lib/format';
import { FeeTypesCard } from './fee-types-card';
import { GstNumberForm } from './gst-numbers';
import { OVERVIEW_INTRO } from './help-copy';
import { MonthOverview } from './month-overview';
import type { GstPlace } from './place';
import { AnswerList, QuestionsCard } from './questions-card';

const unanswered = (p: GstProfileDTO) => p.registered === null || p.sells === null || p.recognised === null;

/** The answers, when they were reviewed, and the button to change them. */
function Answers({ profile, onReview }: { profile: GstProfileDTO; onReview?: () => void }) {
  return (
    <div className="mt-4 space-y-3 border-t border-line pt-3">
      <AnswerList profile={profile} />
      <p className="text-[13px] text-muted">
        {profile.reviewedOn && `Last reviewed on ${formatDateOnly(profile.reviewedOn)}.`} {profile.note}
      </p>
      {onReview && (
        <Button variant="outline" onClick={onReview}>
          Review My Answers
        </Button>
      )}
    </div>
  );
}

/** "GST is set up" or "GST returns are not needed", with the answers behind it. On Settings for a registered school, on Overview for the others. */
export function GstSetupCard({ profile }: { profile: GstProfileDTO }) {
  const manage = useAuth().can('finance:tax:manage');
  const [reviewing, setReviewing] = useState(false);
  if (reviewing) return <QuestionsCard profile={profile} onDone={() => setReviewing(false)} onCancel={() => setReviewing(false)} />;
  const needed = profile.result === 'ACTIVE';
  const running = profile.registrations.filter((r) => r.active);
  return (
    <Card aria-label="GST status">
      <div className="flex items-start gap-3">
        <CircleCheck className="mt-0.5 size-6 shrink-0 text-success" aria-hidden="true" />
        <div>
          <h2 className="text-lg font-extrabold" data-testid="gst-headline">
            {needed ? 'GST is set up' : 'GST returns are not needed'}
          </h2>
          <p className="text-[15px] text-muted">
            {needed
              ? `The right GST is worked out on every bill with ${running.length === 1 ? running[0]!.gstin : `the school’s ${running.length} GST numbers`}.`
              : 'The school is not registered for GST, and it sells only exempt education.'}
          </p>
        </div>
      </div>
      {profile.notes.map((n) => (
        <Alert key={n} tone="info" className="mt-3">
          {n}
        </Alert>
      ))}
      <Answers profile={profile} onReview={manage ? () => setReviewing(true) : undefined} />
    </Card>
  );
}

/**
 * The first GST screen. It follows the school's answers: the three questions until they are answered, a short list of what is still missing,
 * "GST returns are not needed" (no due date and no warning), or this month's work for a school that is registered.
 */
export function OverviewTab({ profile, place }: { profile: GstProfileDTO; place: GstPlace | null }) {
  const { can } = useAuth();
  const manage = can('finance:tax:manage');
  const [reviewing, setReviewing] = useState(false);
  const [adding, setAdding] = useState(false);

  if (manage && (reviewing || unanswered(profile)))
    return (
      <div className="space-y-4">
        <TabIntro title="How this works">{OVERVIEW_INTRO}</TabIntro>
        <QuestionsCard profile={profile} onDone={() => setReviewing(false)} onCancel={reviewing ? () => setReviewing(false) : undefined} />
      </div>
    );

  if (profile.result === 'NEEDS_REVIEW')
    return (
      <div className="space-y-4">
        <Card aria-label="GST setup">
          <ChecklistHeading title="Finish GST setup" left={profile.missing.length} />
          <ul className="mt-2 divide-y divide-line" aria-label="Still to do">
            {profile.missing.map((m) => (
              <li key={m.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-sm">
                <p className="min-w-0 flex-1 text-[15px]">{m.message}</p>
                {manage &&
                  (m.key === 'gst_number' ? (
                    <Button size="sm" onClick={() => setAdding(true)}>
                      Add GST Number
                    </Button>
                  ) : m.key === 'taxable_fees' ? (
                    <Button size="sm" asChild>
                      <Link to="/finance/gst?tab=settings">Open Fee Types</Link>
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => setReviewing(true)}>
                      Change Answer
                    </Button>
                  ))}
              </li>
            ))}
          </ul>
          {!manage && <p className="text-sm text-muted">The school’s accountant can finish this.</p>}
          {!unanswered(profile) && <Answers profile={profile} onReview={manage ? () => setReviewing(true) : undefined} />}
        </Card>
        {!unanswered(profile) && !profile.missing.some((m) => m.key === 'taxable_fees') && <FeeTypesCard profile={profile} todoOnly />}
        {adding && <GstNumberForm profile={profile} number={null} onClose={() => setAdding(false)} />}
      </div>
    );

  if (profile.result === 'ACTIVE' && place) return <MonthOverview place={place} />;
  return (
    <div className="space-y-4">
      <GstSetupCard profile={profile} />
      <FeeTypesCard profile={profile} todoOnly />
    </div>
  );
}
