import { useEffect, useState } from 'react';
import type { TimetableVersionDTO } from '@shared';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/field';
import { Modal } from '@/components/sv/modal';
import { useTimetableMutation } from '../api';
import { ops } from '../ops/api';

/**
 * Names a draft. From the Schedule it is "Save Draft": the lessons are already saved, so this gives the draft a name to find it by and,
 * if wanted, goes back to the list. From the Overview it is a plain rename.
 */
export function NameDraft({ version, open, onClose, onLeave }: { version: Pick<TimetableVersionDTO, 'versionId' | 'versionName'>; open: boolean; onClose: () => void; onLeave?: () => void }) {
  const [name, setName] = useState(version.versionName);
  useEffect(() => {
    if (open) setName(version.versionName);
  }, [open, version.versionName]);
  const clean = name.trim();
  const save = useTimetableMutation(() => (clean === version.versionName ? Promise.resolve(null) : ops.rename(version.versionId, clean)), { success: onLeave ? `“${clean}” is saved. Open it again any time from the Overview.` : 'Draft renamed.' });
  const run = (then?: () => void) =>
    save.mutate(undefined, {
      onSuccess: () => {
        onClose();
        then?.();
      },
    });
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !save.isPending && onClose()}
      title={onLeave ? 'Save draft' : 'Rename draft'}
      description={onLeave ? 'All your lessons are already saved. Give the draft a name, so you can find it and carry on later.' : undefined}
      footer={
        <>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          {onLeave && (
            <Button variant="outline" disabled={!clean || save.isPending} onClick={() => run()}>
              Save And Keep Working
            </Button>
          )}
          <Button disabled={!clean} loading={save.isPending} loadingText="Saving…" onClick={() => run(onLeave)}>
            {onLeave ? 'Save And Close' : 'Save Name'}
          </Button>
        </>
      }
    >
      <TextField label="Version name" required maxLength={80} hint="Example: January timetable." value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && clean && !save.isPending && run()} />
    </Modal>
  );
}
