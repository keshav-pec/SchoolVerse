import { useState } from 'react';
import { Link } from 'react-router';
import { CircleCheck, Sparkles, X } from 'lucide-react';
import type { CopyPreviousResultDTO, GenerationRunDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InfoTip } from '@/components/ui/tooltip';
import { Modal } from '@/components/sv/modal';
import { TIPS } from '../help-copy';
import { calls } from './api';
import { useEditor } from './editor';
import { attentionUrl } from './working';

export type RunResult = { kind: 'draft'; run: GenerationRunDTO } | { kind: 'copy'; copy: CopyPreviousResultDTO };

/** Runs Smart Draft on the open draft and says when it is working, because a big school can take a while. */
export function useSmartDraft(onResult: (run: GenerationRunDTO) => void) {
  const { versionId, exec } = useEditor();
  const [running, setRunning] = useState(false);
  const run = async (mode: 'FILL_GAPS' | 'START_FRESH') => {
    setRunning(true);
    try {
      const done = await exec('Smart Draft', (o) => calls.smartDraft(versionId, { mode, requestId: o.requestId, ...(mode === 'START_FRESH' ? { confirm: true } : {}) }), { quiet: true });
      if (done) onResult(done);
    } finally {
      setRunning(false);
    }
  };
  return { running, run };
}

/**
 * "1,642 of 1,728 placed · 86 left · 0 clashes · 14 warnings". `toCheck` is the live Needs Attention total (undefined while it loads), so the
 * card never says all is well while that page still lists something, such as a section with no Home Classroom.
 */
export function RunResultCard({ result, versionId, toCheck, onDismiss }: { result: RunResult; versionId: string; toCheck: number | undefined; onDismiss: () => void }) {
  const summary = result.kind === 'draft' ? result.run.summary : result.copy.summary;
  const left = result.kind === 'draft' ? result.run.unresolved : [];
  const partial = result.kind === 'draft' && result.run.status === 'PARTIAL';
  return (
    <Card className="space-y-3 border-success/40 bg-success-soft/40 p-4 sm:p-5" aria-label="Result">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <CircleCheck className="mt-0.5 size-6 shrink-0 text-success" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold">{result.kind === 'draft' ? 'Smart Draft is done' : "Last year's timetable is copied"}</h2>
            <p className="text-sm font-semibold" data-testid="run-summary">
              {summary}
            </p>
            {partial && <p className="text-sm text-warning">It stopped early to keep the screen fast. Run it again to finish.</p>}
          </div>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onDismiss} aria-label="Dismiss result">
          <X />
        </Button>
      </div>
      {left.length > 0 && (
        <ul className="space-y-1 text-[13px] text-muted" aria-label="Not placed">
          {left.slice(0, 4).map((u) => (
            <li key={u.key}>
              <span className="font-semibold text-ink">{u.label}</span>: {u.message}
            </li>
          ))}
          {left.length > 4 && <li>and {left.length - 4} more</li>}
        </ul>
      )}
      {toCheck !== undefined && toCheck > 0 && (
        <Button asChild size="sm">
          <Link to={attentionUrl(versionId)}>Review Exceptions</Link>
        </Button>
      )}
      {toCheck === 0 && <p className="text-sm text-muted">Nothing is left to fix. Look it over, then press Review And Publish.</p>}
    </Card>
  );
}

/** Run Smart Draft on a draft that already has lessons. Fill Gaps Only is the safe default; Start Fresh asks first and says what is removed. */
export function SmartDraftAgain({ open, onClose, lessons, onRun }: { open: boolean; onClose: () => void; lessons: number; onRun: (mode: 'FILL_GAPS' | 'START_FRESH') => void }) {
  const [mode, setMode] = useState<'FILL_GAPS' | 'START_FRESH'>('FILL_GAPS');
  const [confirm, setConfirm] = useState(false);
  const close = () => {
    setMode('FILL_GAPS');
    setConfirm(false);
    onClose();
  };
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && close()}
      title="Run Smart Draft"
      description="It only places what is valid, and checks every lesson for clashes."
      footer={
        <>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={mode === 'START_FRESH' && !confirm}
            onClick={() => {
              close();
              onRun(mode);
            }}
          >
            <Sparkles /> {mode === 'FILL_GAPS' ? 'Fill Gaps' : 'Start Fresh'}
          </Button>
        </>
      }
    >
      <fieldset className="space-y-3">
        <legend className="sr-only">How to run</legend>
        <label className="flex gap-3 rounded-xl border border-line p-3 text-sm">
          <input type="radio" name="mode" className="mt-1" checked={mode === 'FILL_GAPS'} onChange={() => setMode('FILL_GAPS')} />
          <span>
            <span className="flex items-center gap-1.5 font-bold">
              Fill Gaps Only <InfoTip label="About Fill Gaps Only">{TIPS.fillGaps}</InfoTip>
            </span>
            <span className="text-muted">Keeps all {lessons} lessons and adds what is missing.</span>
          </span>
        </label>
        <label className="flex gap-3 rounded-xl border border-line p-3 text-sm">
          <input type="radio" name="mode" className="mt-1" checked={mode === 'START_FRESH'} onChange={() => setMode('START_FRESH')} />
          <span>
            <span className="flex items-center gap-1.5 font-bold">
              Start Fresh <InfoTip label="About Start Fresh">{TIPS.startFresh}</InfoTip>
            </span>
            <span className="text-muted">Removes every lesson that is not fixed, then builds again.</span>
          </span>
        </label>
        {mode === 'START_FRESH' && (
          <Alert tone="warning" title="This removes lessons">
            Up to {lessons} lessons, including the ones you placed by hand, are removed. Fixed periods stay. You can undo it right after.
            <label className="mt-2 flex items-center gap-2 font-semibold">
              <input type="checkbox" className="size-4" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />I understand. Start fresh.
            </label>
          </Alert>
        )}
      </fieldset>
    </Modal>
  );
}
