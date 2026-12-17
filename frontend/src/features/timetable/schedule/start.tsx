import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight } from 'lucide-react';
import type { TimetablePlanDTO, TimetableReadinessDTO, TimetableReadinessItemDTO, TimetableVersionDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ComboboxField, TextField } from '@/components/ui/field';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/sv/error-state';
import { TabIntro } from '@/components/sv/help';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { TT, useReadiness } from '../api';
import { START_INTRO, START_WAYS } from '../help-copy';
import { ops } from '../ops/api';
import { calls, newRequestId, usePreviousSession } from './api';
import type { RunResult } from './runs';
import { draftsOf, onVersion, publishedOf, versionHint } from './working';

/** `fresh`: a blank setup and an empty week. `empty`: the setup stays, only the week is empty. */
type Way = 'fresh' | 'empty' | 'smart' | 'copy' | 'last-year';

/** Without these there are no boxes to put a lesson in, so even an empty timetable cannot be started. */
const NO_WEEK = new Set(['NO_DAILY_PERIODS', 'NO_OPERATING_DAYS', 'NO_SECTIONS']);
export const noWeekItems = (r: TimetableReadinessDTO) => r.areas.flatMap((a) => a.items.filter((i) => NO_WEEK.has(i.code)));

export function FixList({ items, fallback, versionId }: { items: TimetableReadinessItemDTO[]; fallback: string[]; versionId?: string }) {
  return (
    <Alert tone="warning" title="Finish these first">
      <ul className="mt-1 space-y-1.5">
        {items.slice(0, 3).map((b) => (
          <li key={b.key} className="flex flex-wrap items-center gap-2">
            {b.message}
            <Button asChild size="sm" variant="outline">
              <Link to={onVersion(b.fix.path, versionId)}>
                {b.fix.label} <ArrowRight />
              </Link>
            </Button>
          </li>
        ))}
        {items.length === 0 && fallback.map((m) => <li key={m}>{m}</li>)}
        {items.length > 3 && (
          <li>
            and {items.length - 3} more.{' '}
            <Link to="/timetable" className="font-semibold text-brand underline">
              Go To Overview
            </Link>
          </li>
        )}
      </ul>
    </Alert>
  );
}

function WayCard({ title, hint, badge, checked, disabled, onPick, children }: { title: string; hint: ReactNode; badge?: string; checked: boolean; disabled?: boolean; onPick: () => void; children?: ReactNode }) {
  return (
    <div className={cn('rounded-xl border bg-white transition-colors', checked ? 'border-brand bg-brand-soft/40 ring-1 ring-brand' : 'border-line', !disabled && !checked && 'hover:border-brand/50')}>
      <label className={cn('flex gap-3 p-4', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
        <input type="radio" name="way" className="mt-1 size-4 shrink-0 accent-brand" checked={checked} disabled={disabled} onChange={onPick} />
        <span className="min-w-0 text-sm">
          <span className="flex flex-wrap items-center gap-2 text-[15px] font-bold text-ink">
            {title} {badge && <Badge tone="brand">{badge}</Badge>}
          </span>
          <span className="mt-0.5 block text-muted">{hint}</span>
        </span>
      </label>
      {children && <div className="space-y-3 px-4 pb-4 pl-11">{children}</div>}
    </div>
  );
}

/**
 * How to start a timetable version: from scratch, with Smart Draft, as a copy of another version, or from last year. The first timetable
 * and every later one use this same form. Other drafts stay as they are, and nothing changes for the school until a version is published.
 */
export function NewVersionForm({ plan, versions, onCreated }: { plan: TimetablePlanDTO; versions: TimetableVersionDTO[]; onCreated: (made: { versionId: string; result: RunResult | null; fresh?: boolean }) => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const previous = usePreviousSession(plan.planId);
  const readiness = useReadiness(plan.planId);
  const [picked, setPicked] = useState<Way | null>(null);
  const [name, setName] = useState('');
  const [copyId, setCopyId] = useState('');

  // Anything that still exists can be copied: the timetable in use first, then the drafts, then older ones.
  const inUse = publishedOf(versions);
  const copies = [...(inUse ? [inUse] : []), ...draftsOf(versions), ...versions.filter((v) => v.status === 'PUBLISHED' && v !== inUse)];
  const source = copyId || copies[0]?.versionId || '';
  const canDraft = can('timetable:draft:create');
  const canSmart = can('timetable:smart_draft:run');
  const lastYear = previous.data?.available === true;
  const preview = useQuery({ queryKey: [...TT, 'copy-preview', plan.planId], queryFn: () => calls.copyPrevious(plan.planId, 'PREVIEW'), enabled: lastYear });

  const r = readiness.data;
  const blockers = r ? r.areas.flatMap((a) => a.items.filter((i) => i.severity === 'BLOCKER')) : [];
  const noWeek = r ? noWeekItems(r) : [];
  // With a version already there, "from scratch" means everything: its own school days, periods and Subject Needs. The first version of a
  // year has the setup to itself anyway.
  const others = copies.length > 0;
  const smartOff = !canSmart || !r?.canSmartDraft;
  // The very first timetable is quickest with Smart Draft. After that, a new version usually means a fresh start.
  const way: Way = picked ?? (others ? 'fresh' : smartOff ? 'empty' : 'smart');

  const create = useMutation({
    mutationFn: async (): Promise<{ versionId: string; result: RunResult | null; fresh?: boolean }> => {
      const body = name.trim() ? { versionName: name.trim() } : {};
      if (way === 'copy') return { versionId: (await ops.clone(source, body)).versionId, result: null };
      if (way === 'last-year') {
        const copy = await calls.copyPrevious(plan.planId, 'COMMIT', newRequestId());
        return { versionId: copy.versionId!, result: { kind: 'copy', copy } };
      }
      if (way === 'fresh') return { versionId: (await calls.createDraft(plan.planId, { ...body, freshSetup: true })).versionId, result: null, fresh: true };
      const made = await calls.createDraft(plan.planId, body);
      if (way === 'empty') return { versionId: made.versionId, result: null };
      try {
        return { versionId: made.versionId, result: { kind: 'draft', run: await calls.smartDraft(made.versionId, { mode: 'FILL_GAPS', requestId: newRequestId() }) } };
      } catch (err) {
        // The draft is there, only empty. Opening it lets the person try again or add lessons by hand.
        toast.error(`The version was made, but Smart Draft could not fill it. ${messageFor(err)}`);
        return { versionId: made.versionId, result: null };
      }
    },
    onSuccess: async (made) => {
      onCreated(made);
      if (!made.result && way !== 'smart') toast.success(way === 'copy' ? 'Copy made. Change it, then publish it.' : way === 'fresh' ? 'New version made. Choose its school days first.' : 'New version made. Add the first lesson.');
      await qc.invalidateQueries({ queryKey: TT });
    },
    onError: (e) => {
      toast.error(messageFor(e));
      void qc.invalidateQueries({ queryKey: TT });
    },
  });

  if (readiness.isLoading) return <Skeleton className="h-64 rounded-card" role="status" aria-label="Checking setup" />;
  if (readiness.isError) return <ErrorState error={readiness.error} onRetry={() => void readiness.refetch()} />;
  if (!canDraft) return <Alert tone="warning">You can look at the timetable, but only a Scheduling Coordinator or School Admin can start a new version.</Alert>;
  if (noWeek.length > 0 && !others) return <FixList items={noWeek} fallback={[]} />;

  return (
    <div className="space-y-4">
      <TabIntro title="How this works">{START_INTRO}</TabIntro>
      <Card className="space-y-4 p-4 sm:p-5">
        <fieldset className="space-y-3" disabled={create.isPending}>
          <legend className="mb-2 text-base font-bold">
            How do you want to start?
            <span aria-hidden="true" className="ml-0.5 text-danger">
              *
            </span>
          </legend>
          <div className="grid items-start gap-3 lg:grid-cols-2">
            {others ? (
              <>
                <WayCard title="Start from scratch" hint={START_WAYS.fresh} checked={way === 'fresh'} onPick={() => setPicked('fresh')} />
                <WayCard title="Empty week" hint={START_WAYS.sameSetup} checked={way === 'empty'} disabled={noWeek.length > 0} onPick={() => setPicked('empty')} />
              </>
            ) : (
              <WayCard title="Start from scratch" hint={START_WAYS.empty} checked={way === 'empty'} onPick={() => setPicked('empty')} />
            )}
            <div className="space-y-2">
              <WayCard title="Smart Draft" badge={copies.length === 0 ? 'Recommended' : undefined} hint={START_WAYS.smart} checked={way === 'smart'} disabled={smartOff} onPick={() => setPicked('smart')} />
              {r && !r.canSmartDraft && <FixList items={blockers} fallback={r.smartDraftBlockedBy} />}
            </div>
            {copies.length > 0 && (
              <WayCard title="Copy a version" hint={START_WAYS.copy} checked={way === 'copy'} onPick={() => setPicked('copy')}>
                {way === 'copy' && (
                  <ComboboxField
                    label="Version to copy"
                    required
                    value={source}
                    onChange={setCopyId}
                    options={copies.map((v) => ({ value: v.versionId, label: v.versionName, hint: versionHint(v) }))}
                    searchPlaceholder="Search versions…"
                  />
                )}
              </WayCard>
            )}
            {lastYear && (
              <WayCard title="Reuse last year" hint={`${previous.data!.message}. ${START_WAYS.lastYear}`} checked={way === 'last-year'} onPick={() => setPicked('last-year')}>
                {preview.isLoading && <Skeleton className="h-9 rounded-lg" role="status" aria-label="Checking last year" />}
                {preview.data && (
                  <p className="text-sm font-semibold" data-testid="copy-preview">
                    {preview.data.summary}
                  </p>
                )}
              </WayCard>
            )}
          </div>
        </fieldset>
        {way !== 'last-year' && <TextField label="Version name" hint="Optional. Example: January timetable. Leave it empty and we number it for you." maxLength={80} value={name} onChange={(e) => setName(e.target.value)} disabled={create.isPending} containerClassName="max-w-md" />}
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={(way === 'smart' && smartOff) || (way === 'copy' && !source)} loading={create.isPending} loadingText={way === 'smart' ? 'Building the timetable…' : way === 'empty' || way === 'fresh' ? 'Creating…' : 'Copying…'} onClick={() => create.mutate()}>
            Create Version
          </Button>
          <p className="text-sm text-muted">It is a draft. Your other drafts stay as they are.</p>
        </div>
      </Card>
    </div>
  );
}
