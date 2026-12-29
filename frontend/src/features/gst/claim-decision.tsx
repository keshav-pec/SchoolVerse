import { useState } from 'react';
import { plural, type ClaimShareDTO, type GstPurchaseLineDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { TextareaField, TextField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { MoneyField } from '@/components/finance/money';
import { SaveButton } from '@/components/sv/save-button';
import { bpsToPercentText, formatMoney, percentTextToBps } from '@/lib/money';
import { useFinanceMutation } from '../finance/api';
import { ChoiceCards } from '../finance/collect/shared';
import { ErrorBanner } from '../finance/error-banner';
import { spendApi } from '../finance/ops-api';
import { TIP_ITC } from './help-copy';

type Decision = 'ELIGIBLE' | 'PARTIAL' | 'NOT_ELIGIBLE';
/** The server decides at most this many lines in one save. */
const MAX_LINES = 100;

/** `VBL/26-27/0001#2` is the second line of a vendor bill. People know it by the bill's number. */
export const recordNumber = (sourceNumber: string) => sourceNumber.replace(/#\d+$/, '');

/**
 * Claim, Claim Part or Don't Claim, for one purchase or many, with one reason. Each choice says what it does in rupees. The suggestion is
 * only a starting point: nothing is saved until a person writes the reason and presses Save Decision.
 */
export function ClaimDecision({ lines, purchases, share, onDone }: { lines: GstPurchaseLineDTO[]; /** How many bills the lines are from: one bill can have a line for each GST rate. */ purchases: number; share: ClaimShareDTO; onDone?: () => void }) {
  const one = lines.length === 1 ? lines[0]! : null;
  const suggested = lines[0]?.suggestion && lines.every((l) => l.suggestion?.decision === lines[0]!.suggestion!.decision) ? lines[0].suggestion : null;
  const [picked, setPicked] = useState<Decision | null>(null);
  const decision = picked ?? suggested?.decision ?? null;
  const usable = share.shareBps !== null && share.shareBps > 0 && share.shareBps < 10_000 ? share.shareBps : null;
  const [amount, setAmount] = useState<number | null>(one ? (one.suggestion?.claimPaise ?? (usable ? Math.round((one.taxPaise * usable) / 10_000) || null : null)) : null);
  const [percent, setPercent] = useState(usable ? bpsToPercentText(usable) : '');
  const [reason, setReason] = useState('');
  const save = useFinanceMutation((body: Parameters<typeof spendApi.reviewItc>[0]) => spendApi.reviewItc(body), { quiet: true, success: `Decision saved for ${plural(purchases, 'purchase')}.` });

  const total = lines.reduce((s, l) => s + l.taxPaise, 0);
  const bps = percentTextToBps(percent);
  const part = one ? amount : bps === null ? null : lines.reduce((s, l) => s + Math.round((l.taxPaise * bps) / 10_000), 0);
  const blocked = lines.filter((l) => l.cannotClaim);
  const partProblem = one ? amount !== null && amount >= total && `The part must be less than ${formatMoney(total)}. To claim all of it, choose Claim.` : percent.trim() !== '' && (bps === null || bps < 1 || bps > 9999) && 'The share must be above 0% and below 100%.';
  const problem =
    lines.length > MAX_LINES ? `Choose at most ${MAX_LINES} purchases at a time.`
    : decision !== 'NOT_ELIGIBLE' && blocked.length ? `${recordNumber(blocked[0]!.sourceNumber)} can’t be claimed. ${blocked[0]!.cannotClaim} ${one ? 'Choose Don’t Claim.' : 'Untick it, or choose Don’t Claim.'}`
    : decision === 'PARTIAL' && partProblem;
  const submit = () =>
    save.mutate(
      { lineIds: lines.map((l) => l.lineId), decision: decision!, reason: reason.trim(), ...(decision === 'PARTIAL' ? (one ? { claimPaise: amount! } : { shareBps: bps! }) : {}) },
      { onSuccess: onDone },
    );

  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-1 text-sm font-semibold">
        {purchases === 1 ? `Claim the ${formatMoney(total)} GST back?` : `Claim the GST on these ${purchases} purchases back? Together ${formatMoney(total)}.`} <InfoTip label="About ITC">{TIP_ITC}</InfoTip>
      </p>
      {blocked.length > 0 && one && <Alert tone="info">{one.cannotClaim} So this GST can only be added to the cost.</Alert>}
      <ChoiceCards<Decision>
        label="Claim decision"
        value={decision}
        onChange={setPicked}
        className="grid-cols-1 sm:grid-cols-3"
        options={[
          { value: 'ELIGIBLE', label: 'Claim', hint: `${formatMoney(total)} comes off the GST the school owes.` },
          { value: 'PARTIAL', label: 'Claim Part', hint: part !== null && part > 0 && part < total ? `${formatMoney(part)} is claimed, ${formatMoney(total - part)} is added to the cost.` : 'Some is claimed, the rest is added to the cost.' },
          { value: 'NOT_ELIGIBLE', label: 'Don’t Claim', hint: `${formatMoney(total)} is added to the cost.` },
        ]}
      />
      {suggested && (
        <p className="text-[13px] text-muted">
          <b className="text-ink">Suggested: {suggested.decision === 'ELIGIBLE' ? 'Claim' : suggested.decision === 'PARTIAL' ? 'Claim Part' : 'Don’t Claim'}.</b> {suggested.reason}
        </p>
      )}
      {decision === 'PARTIAL' && (
        <div className="space-y-1">
          {one ? (
            <MoneyField label="Amount to claim" required value={amount} onChange={setAmount} error={partProblem || undefined} containerClassName="w-56" />
          ) : (
            <TextField label="Share to claim %" required value={percent} onChange={(e) => setPercent(e.target.value)} inputMode="decimal" error={partProblem || undefined} containerClassName="w-56" />
          )}
          <p className="text-[13px] text-muted" data-testid="claim-share">
            {share.sum} {usable && 'Your accountant can confirm this share.'}
          </p>
        </div>
      )}
      <TextareaField label="Reason" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} hint="Example: Used for the uniform shop, not for teaching." maxLength={300} />
      {save.error && <ErrorBanner error={save.error} />}
      <div className="flex flex-wrap items-center gap-2">
        <SaveButton noteClassName="sm:mr-0" needs={[!decision && 'Claim, Claim Part or Don’t Claim', decision === 'PARTIAL' && (one ? !amount && 'Amount to claim' : !percent.trim() && 'Share to claim'), !reason.trim() && 'Reason']} problem={problem} loading={save.isPending} loadingText="Saving…" onClick={submit}>
          Save Decision
        </SaveButton>
      </div>
    </div>
  );
}
