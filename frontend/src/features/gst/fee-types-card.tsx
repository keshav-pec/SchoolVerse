import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { FeeHeadDTO, GstProfileDTO, TaxCodeDTO } from '@shared';
import { Card } from '@/components/ui/card';
import { ComboboxField } from '@/components/ui/field';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ChecklistHeading, DoneFold } from '@/components/sv/done-fold';
import { ErrorState } from '@/components/sv/error-state';
import { SaveButton } from '@/components/sv/save-button';
import { useAuth } from '@/lib/auth';
import { bpsToPercentText } from '@/lib/money';
import { useFeeHeads, useFinanceMutation, useTaxCodes } from '../finance/api';
import { ErrorBanner } from '../finance/error-banner';
import { gstApi } from './api';
import { TAX_CATEGORY_LABELS, TIP_FEE_TYPES } from './help-copy';
import { WhyFeeType, WhyGst } from './why-gst';

/** What still has to be sorted out before this fee type can be billed properly. Null when it is fine. A deposit has no GST at all. */
export function feeTypeProblem(head: FeeHeadDTO, code: TaxCodeDTO | undefined, profile: Pick<GstProfileDTO, 'recognised' | 'sells' | 'registrations'>): string | null {
  if (head.isRefundableDeposit) return null;
  if (!head.taxCodeId || !code) return 'It has no tax code yet, so it can’t be billed.';
  if (code.status === 'ENDED') return `“${code.name}” has ended. Choose another code.`;
  if (code.educationExemption && profile.recognised === 'NO') return 'Only a recognised school can use the education exemption.';
  if (code.category !== 'TAXABLE') return null;
  if (!profile.registrations.some((r) => r.active)) return 'It has GST, but the school has no GST number.';
  if (profile.sells === 'EXEMPT_ONLY') return 'It has GST, but you said the school sells only education.';
  return code.hsnSac ? null : `“${code.name}” has no HSN / SAC code. Add it under Tax codes.`;
}

/** Usually exempt at a recognised school. Goods are never suggested: only the accountant knows their rate. */
const USUALLY_EXEMPT: FeeHeadDTO['category'][] = ['TUITION', 'ADMISSION', 'EXAM'];

/**
 * Settings card 3: which tax code each fee type uses. Tick the ones that are alike and set them in one save. `todoOnly` (the Overview) shows
 * just the ones that need work, and nothing at all when there are none.
 */
export function FeeTypesCard({ profile, todoOnly = false }: { profile: GstProfileDTO; todoOnly?: boolean }) {
  const { can } = useAuth();
  const manage = can('finance:tax:manage');
  const heads = useFeeHeads();
  const codes = useTaxCodes();
  const [picked, setPicked] = useState<string[]>([]);
  const [codeId, setCodeId] = useState('');
  const save = useFinanceMutation(() => gstApi.setFeeTypeCodes({ feeHeadIds: picked, taxCodeId: codeId }), { success: (r) => `Tax code set for ${r.updated} fee ${r.updated === 1 ? 'type' : 'types'}.`, quiet: true });

  const loading = heads.isLoading || codes.isLoading;
  const failed = [heads, codes].find((q) => q.isError);
  const codeOf = (h: FeeHeadDTO) => codes.data?.find((c) => c.taxCodeId === h.taxCodeId);
  const rows = (codes.data ? (heads.data ?? []) : []).filter((h) => h.status === 'ACTIVE').map((h) => ({ head: h, code: codeOf(h), problem: feeTypeProblem(h, codeOf(h), profile) }));
  const todo = rows.filter((r) => r.problem);
  const done = rows.filter((r) => !r.problem);
  if (todoOnly && !failed && todo.length === 0) return null;

  const active = (codes.data ?? []).filter((c) => c.status === 'ACTIVE');
  const exempt = active.find((c) => c.educationExemption);
  const suggested = manage && exempt && profile.recognised === 'YES' ? todo.filter((r) => !r.head.taxCodeId && USUALLY_EXEMPT.includes(r.head.category)) : [];

  const row = ({ head, code, problem }: (typeof rows)[number]) => (
    <li key={head.feeHeadId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
      <Tick show={manage && !head.isRefundableDeposit} name={head.name} on={picked.includes(head.feeHeadId)} onChange={(on) => setPicked((p) => (on ? [...p, head.feeHeadId] : p.filter((x) => x !== head.feeHeadId)))}>
        <span className="min-w-0">
          <span className="font-semibold">{head.name}</span>
          <span className="block text-[13px] text-muted">{head.isRefundableDeposit ? 'A deposit is given back, so it has no GST.' : code ? [code.name, TAX_CATEGORY_LABELS[code.category], code.category === 'TAXABLE' && `${bpsToPercentText(code.rateBps)}%`].filter(Boolean).join(' · ') : 'No tax code'}</span>
          {problem && <span className="block text-[13px] font-medium text-warning">{problem}</span>}
        </span>
      </Tick>
      {code && !head.isRefundableDeposit && (
        <WhyGst about={head.name}>
          <WhyFeeType head={head} />
        </WhyGst>
      )}
    </li>
  );

  return (
    <Card aria-label="Fee types">
      <ChecklistHeading title="Fee types" help={TIP_FEE_TYPES} left={todo.length} />
      {loading && <Skeleton className="mt-3 h-24" role="status" aria-label="Loading" />}
      {failed && <ErrorState error={failed.error} onRetry={() => void failed.refetch()} retrying={failed.isFetching} />}
      {heads.data?.length === 0 && (
        <p className="mt-2 text-sm text-muted">
          No fee types yet.{' '}
          <Link to="/finance/fees?tab=plans" className="font-semibold text-brand hover:underline">
            Go To Fee Plans
          </Link>
        </p>
      )}
      {suggested.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-brand-soft/60 px-3 py-2 text-sm">
          <p className="min-w-0 flex-1">
            <b>{suggested.map((r) => r.head.name).join(', ')}</b>: usually exempt at a recognised school.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setPicked(suggested.map((r) => r.head.feeHeadId));
              setCodeId(exempt!.taxCodeId);
            }}
          >
            Use This Suggestion
          </Button>
        </div>
      )}
      {todo.length > 0 && (
        <section aria-label="To check" className="mt-2">
          <h3 className="text-sm font-bold">To check</h3>
          <ul className="divide-y divide-line">{todo.map(row)}</ul>
        </section>
      )}
      {!todoOnly && (
        <DoneFold count={done.length}>
          <ul className="divide-y divide-line" aria-label="Fee types done">
            {done.map(row)}
          </ul>
        </DoneFold>
      )}
      {manage && picked.length > 0 && (
        <div className="mt-3 space-y-3 rounded-xl border border-line p-3" role="group" aria-label="Set one tax code">
          <ComboboxField
            label={`Tax code for the ${picked.length} ticked`}
            required
            value={codeId}
            onChange={setCodeId}
            placeholder="Choose…"
            searchPlaceholder="Search tax codes…"
            options={active.map((c) => ({ value: c.taxCodeId, label: c.name, hint: c.category === 'TAXABLE' ? `${bpsToPercentText(c.rateBps)}%` : TAX_CATEGORY_LABELS[c.category] }))}
            hint="Used on new bills only. Please confirm it with your accountant."
            containerClassName="max-w-md"
          />
          {save.error && <ErrorBanner error={save.error} />}
          <div className="flex flex-wrap items-center gap-2">
            <SaveButton size="sm" noteClassName="sm:mr-0" needs={[!codeId && 'Tax code']} loading={save.isPending} loadingText="Saving…" onClick={() => save.mutate(undefined, { onSuccess: () => { setPicked([]); setCodeId(''); } })}>
              Set Tax Code
            </SaveButton>
            <Button size="sm" variant="ghost" onClick={() => setPicked([])}>
              Clear
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function Tick({ show, name, on, onChange, children }: { show: boolean; name: string; on: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  if (!show) return <div className="flex min-w-0 flex-1 items-center">{children}</div>;
  return (
    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
      <input type="checkbox" className="size-5 shrink-0 accent-[var(--color-brand)]" checked={on} onChange={(e) => onChange(e.target.checked)} aria-label={`Choose ${name}`} />
      {children}
    </label>
  );
}
