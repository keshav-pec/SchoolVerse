import { useState } from 'react';
import { Download, FileCheck2, FileUp } from 'lucide-react';
import { toast } from 'sonner';
import { plural, type GstFileDTO, type GstUploadResultDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/sv/confirm-dialog';
import { CsvFileField } from '@/components/sv/csv-import';
import { SaveButton } from '@/components/sv/save-button';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { messageFor } from '@/lib/errors';
import { formatDateOnly, formatDateTime, formatMonth, todayLocal } from '@/lib/format';
import { useFinanceMutation } from '../finance/api';
import { downloadFile } from '../finance/ops-api';
import { gstApi, templatePath } from './api';
import { FILE_STEPS } from './help-copy';
import { fileDay } from './month-overview';
import type { GstPlace } from './place';

type LineProblem = { row: number; message: string };
const isCode = (error: unknown, code: string): error is ApiError => error instanceof ApiError && error.code === code;

/** Every wrong line at once, so the file is corrected in one go. Nothing was saved. */
function UploadError({ error }: { error: unknown }) {
  const problems = isCode(error, 'GST_FILE_INVALID') ? ((error.details as { problems?: LineProblem[] } | undefined)?.problems ?? []) : [];
  return (
    <Alert tone="danger">
      <p>{messageFor(error)}</p>
      {problems.length > 1 && (
        <ul className="mt-1 max-h-48 list-disc overflow-y-auto pl-5" aria-label="Lines to correct">
          {problems.map((p) => (
            <li key={`${p.row}-${p.message}`}>
              Line {p.row}: {p.message}
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

const resultText = ({ counts }: GstUploadResultDTO) => `${plural(counts.all, 'purchase')} · ${counts.MATCHED} matched · ${counts.toCheck} to check`;

/**
 * The government's purchase file (GSTR-2B) of the month: how to get it and the upload while it is missing, one quiet line once it is in.
 * A second file for the month is only taken after the person says yes to replacing the first.
 */
export function GovernmentFileCard({ place, file }: { place: GstPlace; file: GstFileDTO | null }) {
  const { can } = useAuth();
  const upload = can('finance:gst:prepare');
  const [opened, setOpened] = useState(false);
  const [picked, setPicked] = useState<File | null>(null);
  const [asking, setAsking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [result, setResult] = useState<GstUploadResultDTO | null>(null);
  const run = useFinanceMutation((replace: boolean) => gstApi.uploadFile(place.scope, picked!, replace), { quiet: true });
  const name = formatMonth(place.month);
  const done = (r: GstUploadResultDTO) => {
    setResult(r);
    setPicked(null);
    setOpened(false);
  };
  const send = () => run.mutate(false, { onSuccess: done, onError: (e) => isCode(e, 'GST_FILE_EXISTS') && setAsking(true) });
  const template = async () => {
    setDownloading(true);
    try {
      await downloadFile(templatePath(place.scope), `gstr-2b-${place.number.gstin}-${place.month}.csv`);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setDownloading(false);
    }
  };
  const early = !file && todayLocal() < fileDay(place.month);
  const form = upload && (opened || (!file && !early));

  return (
    <Card aria-label="Government file" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <FileCheck2 className={file ? 'size-5 shrink-0 text-success' : 'size-5 shrink-0 text-muted'} aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-56">
          <CardTitle>{file ? `The ${name} government file is in` : `The ${name} government file`}</CardTitle>
          <p className="text-sm text-muted">
            {file
              ? `${plural(file.rowCount, 'row')} · uploaded ${formatDateTime(file.uploadedAt)}${file.uploadedByName ? ` by ${file.uploadedByName}` : ''}`
              : early
                ? `The government makes this file on ${formatDateOnly(fileDay(place.month))}. Come back then.`
                : upload
                  ? 'The government’s list of what vendors sold to the school (GSTR-2B).'
                  : 'It is not uploaded yet. Ask the person who prepares GST to upload it.'}
          </p>
        </div>
        {upload && (file || early) && !opened && (
          <Button size="sm" variant="outline" onClick={() => setOpened(true)}>
            {file ? 'Replace File' : 'I Already Have It'}
          </Button>
        )}
      </div>
      {file?.note && <Alert tone="info">{file.note}</Alert>}
      {result && (
        <Alert tone="success" title="File uploaded">
          <span data-testid="upload-result">{resultText(result)}</span>
        </Alert>
      )}
      {form && (
        <div className="space-y-3 border-t border-line pt-3">
          {FILE_STEPS}
          <Button size="sm" variant="outline" loading={downloading} loadingText="Downloading…" onClick={() => void template()}>
            <Download /> Download Template
          </Button>
          <CsvFileField id="gst-2b-file" label="Government file" accept=".csv,.json,text/csv,application/json" hint="The filled-in template (CSV). The portal’s own JSON file also works, but check a few bills after it." onFile={setPicked} />
          {run.error && !isCode(run.error, 'GST_FILE_EXISTS') && <UploadError error={run.error} />}
          <div className="flex flex-wrap items-center gap-2">
            <SaveButton noteClassName="sm:mr-0" needs={[!picked && 'Government file']} loading={run.isPending} loadingText="Uploading…" onClick={send}>
              <FileUp /> Upload Government File
            </SaveButton>
            {opened && (
              <Button variant="ghost" onClick={() => setOpened(false)}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Replace the ${name} file?`}
        description="There is already a government file for this month. The new file takes its place. The decisions you made on bills stay."
        confirmLabel="Replace File"
        loadingLabel="Uploading…"
        onConfirm={async () => done(await run.mutateAsync(true))}
      />
    </Card>
  );
}
