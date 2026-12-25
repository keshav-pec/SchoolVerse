import { PageHeader } from '@/components/sv/page-header';
import { MY_TIMETABLE_INTRO } from '../timetable/help-copy';
import { TodayAndWeek } from '../timetable/ops/today-and-week';

const ME = { employeeId: 'me' };

/** `/me/timetable`: a teacher's own timetable. Today comes first, then the whole week in one table. Read-only. */
export function MyTimetablePage() {
  return (
    <>
      <PageHeader title="My Timetable" description={MY_TIMETABLE_INTRO} />
      <TodayAndWeek target={ME} perspective="teacher" />
    </>
  );
}
