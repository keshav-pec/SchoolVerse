import { useState } from 'react';
import { EXAM_BUNDLES, EXAM_BUNDLE_LABELS, ROLE_LABELS, type ExamAccessGrantDTO, type ExamBundle } from '@shared';
import { EmptyState } from '@/components/sv/empty-state';
import { ErrorState } from '@/components/sv/error-state';
import { HelpHeading, TabIntro } from '@/components/sv/help';
import { PageHeader } from '@/components/sv/page-header';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { examApi, useExamAccess, useExamMutation } from './api';
import { COPY } from './help-copy';

/** Exam Access: tick the exam jobs of each Staff or Faculty login. A change works straight away. */
export function ExamAccessPage() {
  const { can } = useAuth();
  const q = useExamAccess();
  const editable = can('user:manage');
  const [error, setError] = useState<string | null>(null);
  const save = useExamMutation((v: { user: ExamAccessGrantDTO; bundles: ExamBundle[] }) => examApi.setAccess(v.user.userId, { bundles: v.bundles, locationIds: v.user.locationIds }), { quiet: true, success: 'Exam access saved.' });

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Exams" title="Exam Access" />
      <TabIntro title="Exam Access" need="required">
        <p>{COPY.accessIntro}</p>
      </TabIntro>
      <Card>
        <HelpHeading title="Who does exam work" help={<p>The Exam Approver is the second person who approves rules, layouts and later marks and results. Nobody approves their own work, so most schools need one.</p>} helpLabel="About exam jobs" />
        {error && (
          <Alert tone="danger" className="mt-3">
            {error}
          </Alert>
        )}
        {q.isLoading && <Skeleton className="mt-3 h-40" role="status" aria-label="Loading" />}
        {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
        {q.data?.length === 0 && <EmptyState title="No staff or teacher logins yet" description="Give a staff member or teacher a login in People, then come back." />}
        <ul className="divide-y divide-line" aria-label="People and their exam jobs">
          {q.data?.map((u) => (
            <li key={u.userId} className="py-3">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <b>{u.fullName}</b>
                <span className="text-muted">{u.email}</span>
                <Badge tone="neutral">{ROLE_LABELS[u.role as keyof typeof ROLE_LABELS] ?? u.role}</Badge>
              </p>
              <fieldset className="mt-2 grid gap-2 sm:grid-cols-2" aria-label={`Exam jobs for ${u.fullName}`}>
                {EXAM_BUNDLES.map((b) => (
                  <label key={b} className="flex items-start gap-3 rounded-xl border border-line px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-5 accent-[var(--color-brand)]"
                      checked={u.bundles.includes(b)}
                      disabled={!editable || save.isPending}
                      onChange={async (e) => {
                        setError(null);
                        try {
                          await save.mutateAsync({ user: u, bundles: e.target.checked ? [...u.bundles, b] : u.bundles.filter((x) => x !== b) });
                        } catch (err) {
                          setError(messageFor(err));
                        }
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{EXAM_BUNDLE_LABELS[b].label}</span>
                      <span className="block text-[13px] text-muted">{EXAM_BUNDLE_LABELS[b].help}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[13px] text-muted">A job never gives access to a campus the person does not work at.</p>
      </Card>
    </div>
  );
}
