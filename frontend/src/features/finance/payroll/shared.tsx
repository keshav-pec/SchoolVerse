import { useSearchParams } from 'react-router';
import { Combobox } from '@/components/ui/combobox';
import { formatMonth, todayLocal } from '@/lib/format';
import { useStudentContext } from '../../students/context';
import { usePayrollRuns } from '../ops-api';

/** The last 12 months and the next one, newest first. */
export function monthOptions(): { value: string; label: string }[] {
  const now = todayLocal().slice(0, 7);
  const [y, m] = now.split('-').map(Number) as [number, number];
  return Array.from({ length: 14 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + 1 - i, 1));
    const value = d.toISOString().slice(0, 7);
    return { value, label: formatMonth(value) };
  });
}

/** The payroll month lives in the address (`?month=2026-11`) so every payroll tab follows the same one. Default: this month. */
export function usePayrollMonth(): [string, (m: string) => void] {
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? todayLocal().slice(0, 7);
  return [
    month,
    (m) =>
      setParams((p) => {
        const n = new URLSearchParams(p);
        n.set('month', m);
        return n;
      }),
  ];
}

export function MonthPicker({ label = 'Payroll month' }: { label?: string }) {
  const [month, setMonth] = usePayrollMonth();
  return <Combobox aria-label={label} className="h-10 w-52" value={month} onChange={setMonth} options={monthOptions()} searchPlaceholder="Search months…" />;
}

/**
 * The month's payroll runs for the campus in the bar (a monthly run belongs to one campus; a run with no campus, such as a
 * school-wide one, shows everywhere). Without this, another campus's run would hide this campus's "Start Payroll".
 */
export function useCampusRuns(month: string) {
  const ctx = useStudentContext();
  const runs = usePayrollRuns({ month });
  const items = (runs.data?.items ?? []).filter((r) => r.locationId === null || !ctx.locationId || r.locationId === ctx.locationId);
  return { ...runs, items };
}
