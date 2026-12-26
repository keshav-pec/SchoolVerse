import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Outlet } from 'react-router';
import { CalendarRange } from 'lucide-react';
import type { AcademicSessionDTO, FinancialYearDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Combobox } from '@/components/ui/combobox';
import { formatDateOnly, todayLocal } from '@/lib/format';
import { ContextBar } from '../students/students-layout';
import { StudentContextOverride, StudentContextProvider, useStudentContext } from '../students/context';
import { useFinancialYears } from './api';

const KEY = 'sv.finance.year';

interface YearValue {
  /** The financial year every Finance screen follows. `undefined` until one exists. */
  year: FinancialYearDTO | undefined;
  years: FinancialYearDTO[];
  setYearId: (id: string) => void;
}

const Ctx = createContext<YearValue | null>(null);

function pickYear(years: FinancialYearDTO[], stored: string | null): FinancialYearDTO | undefined {
  const today = todayLocal();
  return years.find((y) => y.financialYearId === stored) ?? years.find((y) => y.startDate <= today && y.endDate >= today) ?? years[years.length - 1];
}

const isThisYear = (y: FinancialYearDTO) => {
  const today = todayLocal();
  return y.startDate <= today && y.endDate >= today;
};

/** The school year that shares the most days with a financial year. On a tie the current one wins, then the later one. */
export function sessionForYear(year: FinancialYearDTO, sessions: AcademicSessionDTO[]): AcademicSessionDTO | undefined {
  const days = (s: AcademicSessionDTO) => {
    const from = s.startDate > year.startDate ? s.startDate : year.startDate;
    const to = s.endDate < year.endDate ? s.endDate : year.endDate;
    return (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  };
  return sessions.filter((s) => days(s) > 0).sort((a, b) => days(b) - days(a) || Number(b.isCurrent) - Number(a.isCurrent) || b.startDate.localeCompare(a.startDate))[0];
}

/**
 * The financial year ("FY 2026-27"), chosen once, remembered on this device. Starts with the year that includes today. The school year
 * follows it, so nobody can bill one year's students in another year's books. Until the first financial year is added, the school year
 * picked on the Students screens is used.
 */
function FinanceYearProvider({ children }: { children: ReactNode }) {
  const q = useFinancialYears();
  const ctx = useStudentContext();
  const [stored, setStored] = useState<string | null>(() => localStorage.getItem(KEY));
  const years = useMemo(() => q.data ?? [], [q.data]);
  const year = pickYear(years, stored);
  useEffect(() => {
    if (stored) localStorage.setItem(KEY, stored);
  }, [stored]);
  const session = q.isLoading ? undefined : year ? sessionForYear(year, ctx.sessions) : ctx.session;
  // Picking a year here also moves the Students screens to its school year. Just opening Finance changes nothing there.
  const setYearId = (id: string) => {
    setStored(id);
    const picked = years.find((y) => y.financialYearId === id);
    const next = picked && sessionForYear(picked, ctx.sessions);
    if (next) ctx.setSessionId(next.academicSessionId);
  };
  return (
    <Ctx.Provider value={{ year, years, setYearId }}>
      <StudentContextOverride value={{ ...ctx, session, sessionId: session?.academicSessionId, loading: ctx.loading || q.isLoading }}>{children}</StudentContextOverride>
    </Ctx.Provider>
  );
}

export function useFinanceYear(): YearValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useFinanceYear needs <FinanceYearProvider>');
  return value;
}

function YearPicker() {
  const { year, years, setYearId } = useFinanceYear();
  const { session } = useStudentContext();
  return (
    <span className="flex flex-wrap items-center gap-2 text-ink">
      <CalendarRange className="size-5 text-brand" aria-hidden="true" />
      <span className="sr-only">Financial year</span>
      <Combobox
        aria-label="Financial year"
        className="h-9 w-44 border-brand bg-brand-soft text-base font-extrabold text-brand"
        value={year?.financialYearId ?? ''}
        onChange={setYearId}
        options={years.map((y) => ({ value: y.financialYearId, label: `FY ${y.code}`, hint: isThisYear(y) ? 'This year' : undefined }))}
        searchPlaceholder="Search years…"
        placeholder="No year yet"
      />
      {year && (
        <span className="text-[13px] text-muted">
          {formatDateOnly(year.startDate)} to {formatDateOnly(year.endDate)}
          {session && ` · School year ${session.code || session.name}`}
        </span>
      )}
      {year && !isThisYear(year) && <Badge tone="sun">Not this year</Badge>}
    </span>
  );
}

function NothingYet() {
  const ctx = useStudentContext();
  const { year } = useFinanceYear();
  if (ctx.loading) return null;
  if (!ctx.location)
    return (
      <Alert tone="warning" title="No campus yet" className="mb-4">
        Add a campus in School Setup first. Fees belong to a campus.
      </Alert>
    );
  if (year && !ctx.session)
    return (
      <Alert tone="warning" title={`No school year for FY ${year.code}`} className="mb-4">
        Students and fee plans belong to a school year, and none falls inside this financial year. Pick another year above, or{' '}
        <Link to="/academics" className="font-semibold text-brand underline-offset-4 hover:underline">
          Go To Academic Setup
        </Link>{' '}
        to add one.
      </Alert>
    );
  return null;
}

/**
 * Changes when the person picks another campus or year (not while the first one loads). Used as a `key`, so a bill run, a ticked
 * bill or a preview that belongs to the old campus can never be sent for the new one.
 */
function useCampusKey(): number {
  const { sessionId, locationId, loading } = useStudentContext();
  const { year } = useFinanceYear();
  const now = !loading && locationId ? `${year?.financialYearId ?? ''}/${sessionId ?? ''}/${locationId}` : null;
  const [seen, setSeen] = useState(now);
  const [count, setCount] = useState(0);
  if (now && now !== seen) {
    setSeen(now);
    if (seen) setCount(count + 1);
  }
  return count;
}

function Screen() {
  return <Outlet key={useCampusKey()} />;
}

/**
 * Wraps the Finance screens with “FY 2026-27 · Mohali Campus”. Nobody picks the campus or the year again inside a form, and there is
 * one year to pick: the school year follows the financial year.
 */
export function FinanceLayout() {
  return (
    <StudentContextProvider>
      <FinanceYearProvider>
        <ContextBar year={<YearPicker />} />
        <NothingYet />
        <Screen />
      </FinanceYearProvider>
    </StudentContextProvider>
  );
}
