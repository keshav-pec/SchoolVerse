import { Link } from 'react-router';
import type { TimetablePlanDTO } from '@shared';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { useAuth } from '@/lib/auth';
import { formatWeekdays } from '@/lib/format';
import { DAILY_PERIODS_INTRO, WEEK_INTRO } from '../help-copy';
import { DailySetupList } from './daily-setup-list';

/** Tab 1: the Daily Setup list (the bell). View and Edit open pop-ups, and so does Create New Daily Setup. The school days are set in School Profile. */
export function WeekTab({ plan, canEdit }: { plan: TimetablePlanDTO; canEdit: boolean }) {
  const { can } = useAuth();
  return (
    <div className="space-y-4">
      <TabIntro title="School Day Setup" need="required">
        {WEEK_INTRO}
      </TabIntro>
      <p className="text-sm text-muted">
        School days: <span className="font-semibold text-ink">{formatWeekdays(plan.operatingDays)}</span>.{' '}
        {can('school:edit') ? (
          <Link to="/school-setup/profile#school-days" className="font-semibold text-brand hover:underline">
            Change In School Profile
          </Link>
        ) : (
          'Your School Admin can change them in School Profile.'
        )}
      </p>
      <HelpHeading title="Daily Setup" help={DAILY_PERIODS_INTRO} />
      <DailySetupList plan={plan} canEdit={canEdit} />
    </div>
  );
}
