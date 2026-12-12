import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { CalendarCheck2, CalendarOff, ClipboardCheck, Clock, PartyPopper, UserRoundCog, Users } from 'lucide-react';
import type { TodayItemDTO, TodayNoticeDTO, TodayState } from '@shared';
import { TabIntro } from '@/components/sv/help';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { useClassOfferings, useSections } from '../academic/api';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { classLine, clockTime, resolveRegister, todayIso, useMyToday, type ResolveTarget } from './api';
import { COPY, TODAY_STATE_LABELS } from './help-copy';

const STATE_TONE: Record<TodayState, 'brand' | 'neutral' | 'success' | 'warning' | 'danger' | 'sun'> = {
  READY: 'brand',
  DRAFT: 'sun',
  UP_NEXT: 'neutral',
  OVERDUE: 'danger',
  SUBMITTED: 'success',
  NOT_MARKABLE: 'neutral',
};

/** Opens a class: finds or makes its one register, then goes to it. A submitted one opens straight away. */
export function useOpenRegister() {
  const navigate = useNavigate();
  const [opening, setOpening] = useState<string | null>(null);
  const open = async (key: string, target: ResolveTarget, registerId?: string | null) => {
    if (registerId) {
      navigate(`/attendance/registers/${registerId}`);
      return;
    }
    setOpening(key);
    try {
      const reg = await resolveRegister(target);
      navigate(`/attendance/registers/${reg.registerId}`);
    } catch (err) {
      toast.error(messageFor(err));
    } finally {
      setOpening(null);
    }
  };
  return { open, opening };
}

const itemKey = (i: TodayItemDTO) => `${i.kind}|${i.target.sectionOfferingId ?? i.target.timetableEntryId}|${i.date}`;

function actionLabel(i: TodayItemDTO) {
  if (i.state === 'SUBMITTED') return 'View Register';
  if (i.state === 'DRAFT') return 'Continue';
  return 'Take Attendance';
}

function timeOf(i: TodayItemDTO) {
  if (i.start && i.end) return `${i.start}–${i.end}`;
  return null;
}

function ItemBadges({ item }: { item: TodayItemDTO }) {
  return (
    <>
      <Badge tone={STATE_TONE[item.state]}>{TODAY_STATE_LABELS[item.state]}</Badge>
      {item.isSubstitute && (
        <Badge tone="lavender">
          <UserRoundCog aria-hidden="true" /> Substitute
        </Badge>
      )}
      {item.isDelegated && <Badge tone="lavender">Asked to mark</Badge>}
    </>
  );
}

/** The big card for the class to do now. */
function CurrentCard({ item, onOpen, busy }: { item: TodayItemDTO; onOpen: () => void; busy: boolean }) {
  return (
    <Card className="border-brand/30 bg-brand-soft/40" aria-label="Next class to mark">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <p className="text-[11px] font-bold tracking-[0.14em] text-brand uppercase">{item.state === 'OVERDUE' ? 'Still to do' : 'Now'}</p>
          <h2 className="text-xl font-extrabold text-ink">{classLine(item)}</h2>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span className="inline-flex items-center gap-1">
              <Users className="size-4" aria-hidden="true" /> {item.studentCount} students
            </span>
            {timeOf(item) && (
              <span className="inline-flex items-center gap-1">
                <Clock className="size-4" aria-hidden="true" /> {timeOf(item)}
              </span>
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <ItemBadges item={item} />
          </div>
          {item.reason && <p className="text-sm text-danger">{item.reason}</p>}
        </div>
        <Button size="lg" className="w-full sm:w-auto" onClick={onOpen} loading={busy} loadingText="Opening…">
          <ClipboardCheck aria-hidden="true" /> {actionLabel(item)}
        </Button>
      </div>
    </Card>
  );
}

function ItemRow({ item, onOpen, busy }: { item: TodayItemDTO; onOpen: () => void; busy: boolean }) {
  const markable = item.state !== 'NOT_MARKABLE';
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <p className="font-semibold text-ink">
          {classLine(item)}
          {item.date !== todayIso() && <span className="ml-2 text-sm font-normal text-muted">{formatDateOnly(item.date)}</span>}
        </p>
        <p className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
          <ItemBadges item={item} />
          <span>{item.studentCount} students</span>
          {timeOf(item) && <span>· {timeOf(item)}</span>}
          {item.state === 'SUBMITTED' && item.submittedAt && <span>· Submitted {clockTime(item.submittedAt)}</span>}
        </p>
        {item.reason && <p className={cn('text-[13px]', item.state === 'OVERDUE' ? 'text-danger' : 'text-muted')}>{item.reason}</p>}
      </div>
      {markable && (
        <Button size="sm" variant={item.state === 'SUBMITTED' ? 'outline' : 'default'} onClick={onOpen} loading={busy} loadingText="Opening…" className="w-full sm:w-auto">
          {actionLabel(item)}
        </Button>
      )}
    </li>
  );
}

function Group({ title, items, render }: { title: string; items: TodayItemDTO[]; render: (i: TodayItemDTO) => React.ReactNode }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-bold tracking-wide text-muted uppercase">{title}</h2>
      <Card className="p-0 sm:p-0">
        <ul className="divide-y divide-line">{items.map(render)}</ul>
      </Card>
    </section>
  );
}

function NoticeBox({ notice }: { notice: TodayNoticeDTO }) {
  const { can } = useAuth();
  if (notice.code === 'NOTHING_TO_MARK')
    return <EmptyState illustration={<CalendarCheck2 className="size-12 text-brand" aria-hidden="true" />} title="Nothing to mark today" description="You have no classes to take attendance for today. If that’s wrong, ask your admin to check your classes." />;
  if (notice.code === 'NOT_A_SCHOOL_DAY') return <EmptyState illustration={<CalendarOff className="size-12 text-brand" aria-hidden="true" />} title="No school today" description={notice.message} />;
  const fix =
    notice.code === 'NO_TIMETABLE' && can('timetable:publish') ? { to: '/timetable/versions', label: 'Go To Timetable' } : notice.code === 'NO_RULES' && can('attendance:setup') ? { to: '/attendance/setup', label: 'Go To Attendance Setup' } : null;
  return (
    <Alert tone="warning" title={notice.code === 'NO_TIMETABLE' ? 'No timetable yet' : notice.code === 'NO_RULES' ? 'Attendance is not set up yet' : 'Not linked to a teacher'}>
      <p>{notice.message}</p>
      {fix && (
        <Button asChild size="sm" variant="outline" className="mt-2">
          <Link to={fix.to}>{fix.label}</Link>
        </Button>
      )}
    </Alert>
  );
}

/** Admins and the Attendance Clerk can mark any class's daily roll call at their campus. */
function MarkAnyCard() {
  const ctx = useStudentContext();
  const classes = useClassOfferings(ctx.sessionId, ctx.locationId);
  const [classId, setClassId] = useState('');
  const sections = useSections(classId || undefined);
  const [sectionId, setSectionId] = useState('');
  const [date, setDate] = useState(todayIso());
  const { open, opening } = useOpenRegister();
  return (
    <Card aria-label="Mark any class">
      <h2 className="text-lg font-bold text-ink">Mark Any Class</h2>
      <p className="mt-0.5 mb-3 text-sm text-muted">
        For office staff: open the daily roll call of any section at your campus. To open a lesson, or see which classes are still not in, use{' '}
        <Link to="/attendance/operations?tab=registers" className="font-semibold text-brand hover:underline">
          Operations
        </Link>
        .
      </p>
      <ContextBar />
      <div className="grid gap-4 sm:grid-cols-3">
        <ComboboxField
          label="Class"
          required
          value={classId}
          onChange={(v) => {
            setClassId(v);
            setSectionId('');
          }}
          options={(classes.data ?? []).filter((c) => c.status === 'ACTIVE').map((c) => ({ value: c.classOfferingId, label: c.displayName, hint: c.displayCode }))}
          placeholder="Choose…"
          searchPlaceholder="Search classes…"
        />
        <ComboboxField
          label="Section"
          required
          value={sectionId}
          onChange={setSectionId}
          options={(sections.data ?? []).filter((s) => s.status === 'ACTIVE').map((s) => ({ value: s.sectionOfferingId, label: s.displayName, hint: s.sectionCode }))}
          placeholder={classId ? 'Choose…' : 'Choose a class first'}
          searchPlaceholder="Search sections…"
        />
        <TextField label="Date" required type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
      </div>
      <div className="mt-3 flex justify-end">
        <Button disabled={!sectionId || !date} loading={opening === 'any'} loadingText="Opening…" onClick={() => void open('any', { kind: 'DAILY', date, sectionOfferingId: sectionId })}>
          Open Register
        </Button>
      </div>
      {!sectionId && <p className="mt-1 text-right text-[13px] text-muted">Choose a class and section to open its register.</p>}
    </Card>
  );
}

export function AttendanceTodayPage() {
  const { can } = useAuth();
  const q = useMyToday();
  const { open, opening } = useOpenRegister();
  const markAny = can('attendance:mark_any');

  const openItem = (i: TodayItemDTO) => void open(itemKey(i), { kind: i.target.kind, date: i.target.date, sectionOfferingId: i.target.sectionOfferingId, timetableEntryId: i.target.timetableEntryId }, i.state === 'SUBMITTED' ? i.registerId : null);
  const row = (i: TodayItemDTO) => <ItemRow key={itemKey(i)} item={i} onOpen={() => openItem(i)} busy={opening === itemKey(i)} />;

  const data = q.data;
  const current = data?.current ?? null;
  const rest = (data?.items ?? []).filter((i) => !current || itemKey(i) !== itemKey(current));
  const now = rest.filter((i) => i.state === 'READY' || i.state === 'DRAFT');
  const soon = rest.filter((i) => i.state === 'UP_NEXT');
  const overdue = [...rest.filter((i) => i.state === 'OVERDUE'), ...(data?.overdue ?? [])];
  const done = rest.filter((i) => i.state === 'SUBMITTED' || i.state === 'NOT_MARKABLE');
  const notices = (data?.notices ?? []).filter((n) => !(markAny && n.code === 'NOT_A_TEACHER'));
  const allDone = (data?.items.length ?? 0) > 0 && data!.items.every((i) => i.state === 'SUBMITTED' || i.state === 'NOT_MARKABLE') && (data?.overdue.length ?? 0) === 0;

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Attendance" title="Today" description={data ? formatDateOnly(data.date) : undefined} />
      <TabIntro title="Take attendance">
        <p>{COPY.todayIntro}</p>
      </TabIntro>

      {q.isLoading ? (
        <Skeleton className="h-40 rounded-card" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {notices.map((n) => (
            <NoticeBox key={n.code + n.message} notice={n} />
          ))}
          {allDone && (
            <Alert tone="success" title="All done for today">
              <span className="inline-flex items-center gap-1.5">
                <PartyPopper className="size-4" aria-hidden="true" /> Every class you mark today is submitted. Thank you!
              </span>
            </Alert>
          )}
          {current && <CurrentCard item={current} onOpen={() => openItem(current)} busy={opening === itemKey(current)} />}
          <Group title="Now" items={now} render={row} />
          <Group title="Due soon" items={soon} render={row} />
          <Group title="Overdue" items={overdue} render={row} />
          <Group title="Done" items={done} render={row} />
        </>
      )}

      {markAny && (
        <StudentContextProvider>
          <MarkAnyCard />
        </StudentContextProvider>
      )}
    </div>
  );
}
