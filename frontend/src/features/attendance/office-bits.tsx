import type { AttendanceBulkResultDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Combobox } from '@/components/ui/combobox';
import { useListParams } from '@/hooks/use-list-params';

/** Pieces shared by the Attendance Log and Needs Attention. */

export function FilterBar({ classes, teachers, status }: { classes: string[]; teachers: string[]; status: { param: string; label: string; options: { value: string; label: string }[] } }) {
  const { params, setParam } = useListParams();
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
      <Combobox aria-label={status.label} className="h-9 w-48" value={params.get(status.param) ?? ''} onChange={(v) => setParam({ [status.param]: v, row: null })} options={status.options} searchPlaceholder="Search…" />
      <Combobox aria-label="Class" className="h-9 w-40" value={params.get('cls') ?? ''} onChange={(v) => setParam({ cls: v, row: null })} options={[{ value: '', label: 'All classes' }, ...classes.map((c) => ({ value: c, label: c }))]} searchPlaceholder="Search classes…" />
      <Combobox aria-label="Teacher" className="h-9 w-48" value={params.get('teacher') ?? ''} onChange={(v) => setParam({ teacher: v, row: null })} options={[{ value: '', label: 'All teachers' }, ...teachers.map((t) => ({ value: t, label: t }))]} searchPlaceholder="Search teachers…" />
    </div>
  );
}

export const uniq = (list: (string | null | undefined)[]) => [...new Set(list.filter((x): x is string => !!x))].sort();

export function BulkResult({ result, onClose }: { result: AttendanceBulkResultDTO; onClose: () => void }) {
  const skipped = result.items.filter((i) => !i.ok);
  return (
    <Alert tone={result.skipped ? 'warning' : 'success'} title={result.message}>
      {skipped.length > 0 && (
        <ul className="list-disc pl-4" aria-label="Skipped">
          {skipped.map((i) => (
            <li key={i.key}>{i.reason}</li>
          ))}
        </ul>
      )}
      <button type="button" className="mt-1 text-[13px] font-semibold text-brand hover:underline" onClick={onClose}>
        Close
      </button>
    </Alert>
  );
}
