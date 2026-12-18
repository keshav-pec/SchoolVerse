import { Outlet } from 'react-router';
import { CampusScene } from '@/components/illustrations/campus-scene';
import { Logo } from '@/components/sv/logo';

export function AuthLayout() {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col px-5 py-6 sm:px-10 lg:px-14">
        <Logo />
        <main className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-[420px]">
            <Outlet />
          </div>
        </main>
        <p className="text-center text-xs text-muted lg:text-left">© {new Date().getFullYear()} SchoolVerse</p>
      </div>

      <aside className="relative hidden overflow-hidden bg-navy lg:flex lg:flex-col lg:justify-between lg:p-12" aria-hidden="true">
        <div className="pointer-events-none absolute -top-24 -right-24 size-80 rounded-full bg-brand opacity-50 blur-3xl" />
        <div className="pointer-events-none absolute bottom-10 -left-20 size-72 rounded-full bg-lavender opacity-25 blur-3xl" />

        <div className="relative">
          <p className="text-[11px] font-bold tracking-[0.18em] text-brand-300 uppercase">School setup, sorted</p>
          <h2 className="mt-3 max-w-md text-[38px] leading-[1.1] font-extrabold text-white">
            One school. Every campus. <span className="text-sun">Zero chaos.</span>
          </h2>
          <p className="mt-4 max-w-md text-[15px] text-navy-text">
            Set up your school and campuses once. Staff, students, fees and timetables all use the same records from day one.
          </p>
        </div>

        <div className="relative mx-auto w-full max-w-[560px]">
          <CampusScene />
        </div>
      </aside>
    </div>
  );
}
