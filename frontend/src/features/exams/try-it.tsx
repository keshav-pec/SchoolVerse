import { useState } from 'react';
import { FlaskConical } from 'lucide-react';
import type { ExamRulesContent, ExamSimulationDTO, ExamSubjectResultDTO } from '@shared';
import { HelpHeading } from '@/components/sv/help';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { messageFor } from '@/lib/errors';
import { examApi } from './api';
import { COPY } from './help-copy';

const OUTCOME: Record<ExamSubjectResultDTO['outcome'], { label: string; tone: 'success' | 'danger' | 'warning' | 'neutral' }> = {
  PASS: { label: 'Pass', tone: 'success' },
  NOT_MET: { label: 'Not met', tone: 'danger' },
  INCOMPLETE: { label: 'Incomplete', tone: 'warning' },
  NOT_APPLICABLE: { label: 'Not applicable', tone: 'neutral' },
};

const cellText = (v: string | undefined) => (v === undefined || v === '' ? 'blank' : v);

/**
 * Try It: five sample students (scored, zero, blank, absent, exempt) run through the saved rules for one class and subject, with each
 * step in words. It uses the last saved version, so the page saves first when there are changes.
 */
export function TryIt({ rulesId, content, names, dirty, onSaveFirst }: { rulesId: string; content: ExamRulesContent; names: { classes: Record<string, string>; subjects: Record<string, string> }; dirty: boolean; onSaveFirst: () => Promise<boolean> }) {
  const pairs = content.classes.flatMap((g) => g.subjects.map((s) => ({ classOfferingId: g.classOfferingIds[0], subjectId: s.subjectId, group: g.classOfferingIds.map((id) => names.classes[id]).join(', ') }))).filter((x): x is { classOfferingId: string; subjectId: string; group: string } => !!x.classOfferingId);
  const options = pairs.map((x) => ({ value: `${x.classOfferingId}|${x.subjectId}`, label: names.subjects[x.subjectId] ?? 'Subject', hint: x.group }));
  const [pick, setPick] = useState(options[0]?.value ?? '');
  const [result, setResult] = useState<ExamSimulationDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = options.some((o) => o.value === pick) ? pick : (options[0]?.value ?? '');

  const run = async () => {
    setError(null);
    setBusy(true);
    try {
      if (dirty && !(await onSaveFirst())) return;
      const [classOfferingId, subjectId] = chosen.split('|');
      setResult(await examApi.simulate(rulesId, { classOfferingId: classOfferingId!, subjectId: subjectId! }));
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  };

  const parts = result ? (content.classes.flatMap((g) => g.subjects).find((s) => s.subjectId === result.subjectId)?.parts ?? []) : [];

  return (
    <Card aria-label="Try It" className="border-brand/20 bg-brand-soft/30">
      <HelpHeading title="Try It" help={<p>{COPY.tryItHelp}</p>} helpLabel="About Try It" className="text-base font-bold" />
      <p className="mt-0.5 text-[13px] text-muted">{COPY.zeroVsBlank}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Combobox aria-label="Subject to try" className="h-9 w-64" value={chosen} onChange={setPick} options={options} searchPlaceholder="Search subjects…" placeholder="Choose a subject" disabled={options.length === 0} />
        <Button size="sm" onClick={() => void run()} loading={busy} loadingText="Trying…" disabled={!chosen}>
          <FlaskConical aria-hidden="true" /> {dirty ? 'Save And Try' : 'Try It'}
        </Button>
      </div>
      {error && (
        <Alert tone="danger" className="mt-3">
          {error}
        </Alert>
      )}
      {result && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm" aria-label={`Try It results for ${result.subjectName}`}>
            <thead>
              <tr className="text-left text-[13px] text-muted">
                <th className="py-1 pr-3 font-semibold">Sample</th>
                {parts.map((p) => (
                  <th key={p.key} className="py-1 pr-3 font-semibold">
                    {p.name}
                    {p.maxMarks ? ` /${p.maxMarks}` : ''}
                  </th>
                ))}
                <th className="py-1 pr-3 font-semibold">Total</th>
                <th className="py-1 pr-3 font-semibold">Grade</th>
                <th className="py-1 font-semibold">Result</th>
              </tr>
            </thead>
            <tbody className="align-top">
              {result.students.map((s) => (
                <tr key={s.label} className="border-t border-line" data-testid={`try-${s.label}`}>
                  <td className="py-2 pr-3 font-semibold">{s.label}</td>
                  {parts.map((p) => (
                    <td key={p.key} className="py-2 pr-3">
                      <span className={s.cells[p.key] === '' || s.cells[p.key] === undefined ? 'text-muted italic' : ''}>{cellText(s.cells[p.key])}</span>
                    </td>
                  ))}
                  <td className="py-2 pr-3">{s.result.total !== null ? `${s.result.total} / ${s.result.outOf}` : '—'}</td>
                  <td className="py-2 pr-3">{s.result.grade ?? '—'}</td>
                  <td className="py-2">
                    <Badge tone={OUTCOME[s.result.outcome].tone}>{OUTCOME[s.result.outcome].label}</Badge>
                    {s.result.reasons.length > 0 && <p className="mt-1 text-[13px] text-muted">{s.result.reasons.join(' ')}</p>}
                    <details className="mt-1 text-[13px]">
                      <summary className="cursor-pointer font-semibold text-brand">Show steps</summary>
                      <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-muted">
                        {s.result.steps.map((step, i) => (
                          <li key={i}>
                            <b className="font-semibold text-ink">{step.label}:</b> {step.detail}
                          </li>
                        ))}
                      </ol>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
