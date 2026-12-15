import { useState } from 'react';
import { Link } from 'react-router';
import type { FinanceAttentionGroupDTO } from '@shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ChecklistHeading } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading } from '@/components/sv/help';
import { useAuth } from '@/lib/auth';
import { useStudentContext } from '../students/context';
import { ATTENTION_INTRO } from './help-copy';
import { useFinanceAttention } from './ops-api';

/** The sidebar badge on Overview: how many finance things need a person. */
export function useFinanceAttentionCount() {
  const { can } = useAuth();
  const q = useFinanceAttention({}, can('finance:view'));
  return q.data?.total ?? 0;
}

const FIRST = 3;

function Group({ g }: { g: FinanceAttentionGroupDTO }) {
  const [all, setAll] = useState(false);
  const shown = all ? g.items : g.items.slice(0, FIRST);
  return (
    <section aria-label={g.title} className="pt-3 first:pt-0">
      <h3 className="text-sm font-bold">
        {g.title} <span className="font-normal text-muted">· {g.count}</span>
      </h3>
      <ul className="divide-y divide-line">
        {shown.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <span className="min-w-0 flex-1">{i.label}</span>
            {i.fix && (
              <Button asChild size="sm" variant="outline">
                <Link to={i.fix.path} aria-label={`${i.fix.label}: ${i.label}`}>
                  {i.fix.label}
                </Link>
              </Button>
            )}
          </li>
        ))}
      </ul>
      {g.items.length > FIRST && (
        <Button size="sm" variant="ghost" className="-ml-2" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show Fewer' : `Show ${g.items.length - FIRST} More`}
        </Button>
      )}
      {g.count > g.items.length && all && <p className="text-[13px] text-muted">Showing {g.items.length} of {g.count}.</p>}
    </section>
  );
}

/**
 * The Finance to-do list (it used to be its own Needs Attention page): every group that needs a person, each row with the Fix that
 * opens the exact screen. The badge is the only place that counts what is left.
 */
export function FinanceToDo() {
  const ctx = useStudentContext();
  const q = useFinanceAttention({ locationId: ctx.locationId, sessionId: ctx.sessionId });
  const groups = (q.data?.groups ?? []).filter((g) => g.count > 0);
  return (
    <Card aria-label="To do">
      {q.data ? (
        <ChecklistHeading title="To do" help={ATTENTION_INTRO} helpLabel="About the to-do list" left={q.data.total} />
      ) : (
        <HelpHeading title="To do" help={ATTENTION_INTRO} helpLabel="About the to-do list" />
      )}
      {q.isLoading && <Skeleton className="mt-3 h-24" role="status" aria-label="Loading" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {groups.length > 0 && <div className="mt-3 divide-y divide-line">{groups.map((g) => <Group key={g.key} g={g} />)}</div>}
    </Card>
  );
}
