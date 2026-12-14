import { useState } from 'react';
import { toast } from 'sonner';
import { CalendarOff, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { formatDateOnly } from '@/lib/format';
import { ContextBar } from '../students/students-layout';
import { StudentContextProvider, useStudentContext } from '../students/context';
import { addNoSchoolDays, removeNoSchoolDay, useAttendanceMutation, useNoSchoolDays } from './api';
import { COPY } from './help-copy';

/** `/attendance/holidays`: the days this campus is closed. The API still calls them No-School Days. */
export function AttendanceHolidaysPage() {
  return (
    <StudentContextProvider>
      <div className="space-y-4">
        <PageHeader eyebrow="Attendance" title="Holidays" />
        <ContextBar />
        <TabIntro title="School holidays" need="optional">
          <p>{COPY.holidaysIntro}</p>
        </TabIntro>
        <HolidaysBody />
      </div>
    </StudentContextProvider>
  );
}

function HolidaysBody() {
  const ctx = useStudentContext();
  if (ctx.loading) return <Skeleton className="h-48 rounded-card" />;
  if (!ctx.locationId || !ctx.sessionId)
    return (
      <Alert tone="warning" title={ctx.session ? 'No campus yet' : 'No school year yet'}>
        {ctx.session ? 'Add a campus in School Setup before adding holidays.' : 'Create a school year in Academic Setup before adding holidays.'}
      </Alert>
    );
  return <HolidaysCard key={`${ctx.locationId}:${ctx.sessionId}`} locationId={ctx.locationId} sessionId={ctx.sessionId} />;
}

function HolidaysCard({ locationId, sessionId }: { locationId: string; sessionId: string }) {
  const q = useNoSchoolDays(locationId, sessionId);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<{ id: string; label: string } | null>(null);
  const add = useAttendanceMutation(() => addNoSchoolDays({ locationId, academicSessionId: sessionId, from, ...(to ? { to } : {}), name: name.trim() }), {
    quiet: true,
    success: (r) => `${r.added.length} holiday${r.added.length === 1 ? '' : 's'} added.${r.skipped.length > 0 ? ` ${r.skipped.length} ${r.skipped.length === 1 ? 'was' : 'were'} already on the list.` : ''}`,
  });
  const remove = useAttendanceMutation((id: string) => removeNoSchoolDay(id), { success: 'Holiday removed.' });

  const submit = () => {
    const next: Record<string, string> = {};
    if (!from) next.from = 'Choose the first day.';
    if (!name.trim()) next.name = 'Give it a name, for example “Diwali break”.';
    if (from && to && to < from) next.to = 'The last day is before the first day.';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    add.mutate(undefined, {
      onSuccess: () => {
        setFrom('');
        setTo('');
        setName('');
      },
      onError: (e) => {
        if (e instanceof ApiError && Object.keys(e.fieldErrors).length > 0) setErrors(e.fieldErrors);
        else toast.error(messageFor(e));
      },
    });
  };

  return (
    <Card aria-label="Holidays">
      <h2 className="text-lg font-bold text-ink">Holiday list</h2>
      <p className="mt-0.5 text-sm text-muted">Saved as soon as you add or remove one.</p>
      {q.isLoading ? (
        <Skeleton className="mt-3 h-16" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (q.data ?? []).length === 0 ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-muted">
          <CalendarOff className="size-4" aria-hidden="true" /> No holidays added yet.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-line rounded-xl border border-line" aria-label="Holiday list">
          {q.data!.map((d) => (
            <li key={d.noSchoolDayId} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
              <span>
                <b className="font-semibold">{formatDateOnly(d.date)}</b> · {d.name}
              </span>
              <Button size="sm" variant="ghost" aria-label={`Remove ${d.name} on ${formatDateOnly(d.date)}`} onClick={() => setRemoving({ id: d.noSchoolDayId, label: `${d.name} on ${formatDateOnly(d.date)}` })}>
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_1.4fr_auto] sm:items-start">
        <TextField label="First day" required type="date" value={from} onChange={(e) => setFrom(e.target.value)} error={errors.from} />
        <TextField label="Last day" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} error={errors.to} hint="Optional. For a run of days." />
        <TextField label="Name" required value={name} maxLength={80} placeholder="Diwali break" onChange={(e) => setName(e.target.value)} error={errors.name} />
        <Button className="sm:mt-7" variant="outline" onClick={submit} loading={add.isPending} loadingText="Adding…">
          <Plus aria-hidden="true" /> Add Holiday
        </Button>
      </div>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this holiday?"
        description={`${removing?.label ?? ''} becomes a normal school day again, and teachers will be asked to mark it.`}
        confirmLabel="Remove Holiday"
        loadingLabel="Removing…"
        tone="danger"
        onConfirm={async () => {
          if (removing) await remove.mutateAsync(removing.id);
        }}
      />
    </Card>
  );
}
