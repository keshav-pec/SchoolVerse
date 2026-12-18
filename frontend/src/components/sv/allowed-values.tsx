import { useState, type ReactNode } from 'react';
import { Copy, ListChecks } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/sv/modal';

/**
 * The “See Allowed Values” popup of the CSV imports (staff and students): one box per pick-one column with its values, each
 * one copied with a press, and a short list of how to write the other columns. Each import fills it with its own lists.
 */

export async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error('Copying did not work. Select the text and copy it yourself.');
  }
}

/** The button and its popup. `description` replaces the default line under the title. */
export function AllowedValuesButton({ description, children }: { description?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ListChecks /> See Allowed Values
      </Button>
      <Modal open={open} onOpenChange={setOpen} title="Allowed values" description={description ?? 'What you can write in each column of the sheet. Press a value to copy it. Capital letters do not matter.'} className="max-w-2xl">
        {open && children}
      </Modal>
    </>
  );
}

/**
 * One pick-one column: its values as copy chips, with a Copy List button. `empty` shows when there are no values (say what is
 * missing and link to it); `children` replaces the chips when the values need another layout.
 */
export function AllowedValueList({ label, need, note, values, empty, children }: { label: string; need: string; note: ReactNode; values: { value: string; hint?: string }[]; empty?: ReactNode; children?: ReactNode }) {
  return (
    <section aria-label={label} className="rounded-xl border border-line p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-bold">
            {label} <span className="font-normal text-muted">· {need}</span>
          </h3>
          <p className="text-[13px] text-muted">{note}</p>
        </div>
        {values.length > 0 && (
          <Button size="sm" variant="ghost" aria-label={`Copy the ${label.toLowerCase()} list`} onClick={() => void copyText(values.map((o) => o.value).join('\n'), `${label} list copied. Paste it into your sheet.`)}>
            <Copy /> Copy List
          </Button>
        )}
      </div>
      {values.length === 0 ? (
        <div className="mt-2 text-[13px]">{empty}</div>
      ) : (
        (children ?? (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {values.map((o) => (
              <li key={`${o.value}|${o.hint ?? ''}`}>
                <button type="button" aria-label={`Copy ${o.value}`} onClick={() => void copyText(o.value, `“${o.value}” copied.`)} className="rounded-lg border border-line bg-canvas px-2.5 py-1 text-left text-[13px] font-semibold select-text hover:border-brand/50 hover:bg-brand-soft">
                  {o.value}
                  {o.hint && o.hint !== o.value && <span className="ml-1.5 font-normal text-muted">{o.hint}</span>}
                </button>
              </li>
            ))}
          </ul>
        ))
      )}
    </section>
  );
}

/** “How to write the other columns”: the free-text columns, each with one short line. */
export function OtherColumns({ items }: { items: { label: string; text: string }[] }) {
  return (
    <section aria-label="Other columns">
      <h3 className="text-sm font-bold">How to write the other columns</h3>
      <dl className="mt-1 space-y-1 text-[13px]">
        {items.map((c) => (
          <div key={c.label} className="grid gap-x-3 sm:grid-cols-[10rem_1fr]">
            <dt className="font-semibold">{c.label}</dt>
            <dd className="text-muted">{c.text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
