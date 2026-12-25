import { useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type Need = string | false | null | undefined;

/**
 * The main button of a form. It is never grey because something is missing: pressing it says what is still needed, by field label,
 * and nothing is sent. The note stays until the form is right, then goes away by itself.
 *   needs    one entry per missing field: `!amount && 'Amount'`
 *   problem  a full sentence for something filled in wrongly: `end < start && 'The end date is before the start date.'`
 */
export function SaveButton({ needs = [], problem, onClick, noteClassName, ...props }: ButtonProps & { needs?: Need[]; problem?: Need; noteClassName?: string }) {
  const [pressed, setPressed] = useState(false);
  const missing = needs.filter((n): n is string => !!n);
  const note = missing.length > 0 ? `Still needed: ${missing.join(', ')}.` : problem || null;
  if (pressed && !note) setPressed(false);
  return (
    <>
      {pressed && note && (
        <p role="alert" className={cn('flex min-w-0 items-start gap-1.5 self-center text-left text-[13px] font-medium text-danger sm:mr-auto', noteClassName)}>
          <CircleAlert className="mt-0.5 size-[15px] shrink-0" aria-hidden="true" />
          <span>{note}</span>
        </p>
      )}
      <Button
        {...props}
        onClick={(e) => {
          if (note) setPressed(true);
          else onClick?.(e);
        }}
      />
    </>
  );
}
