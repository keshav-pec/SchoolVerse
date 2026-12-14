import { ROLE_LABELS } from '@shared';
import { Sparkles } from 'lucide-react';
import { motion } from 'motion/react';
import { CampusScene } from '@/components/illustrations/campus-scene';
import { Badge } from '@/components/ui/badge';
import { useAuth, useSession } from '@/lib/auth';
import { firstName, greetingFor } from '@/lib/utils';
import { MyClassroomCard } from '@/features/spaces/my-classroom-card';
import { TodayCard } from '@/features/timetable/ops/today-card';
import { NextClassCard } from '@/features/attendance/next-class-card';
import { MarksDueCard } from '@/features/exams/my-marks-page';
import { UpcomingExamsCard } from '@/features/exams/upcoming-exams-card';

export function HomePage() {
  const session = useSession();
  const { can } = useAuth();
  return (
    <div className="space-y-6">
      {/* Hero */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 160, damping: 20 }}
        className="relative overflow-hidden rounded-[20px] bg-navy px-6 py-6 text-white shadow-pop sm:px-10 sm:py-8"
      >
        <div className="pointer-events-none absolute -top-20 right-1/3 size-64 rounded-full bg-brand opacity-60 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-10 size-64 rounded-full bg-lavender opacity-30 blur-3xl" />
        <div className="relative grid items-center gap-6 lg:grid-cols-[1.1fr_1fr]">
          <div>
            <Badge tone="sun" className="mb-4">
              <Sparkles /> {ROLE_LABELS[session.user.role]} Workspace
            </Badge>
            <h1 className="text-[28px] leading-tight font-extrabold sm:text-[34px]">
              {greetingFor()}, {firstName(session.user.fullName)} <span className="inline-block animate-wiggle origin-bottom">👋</span>
            </h1>
            <p className="mt-3 max-w-lg text-[15px] text-navy-text">
              Welcome to <strong className="text-white">{session.tenant.name}</strong> on SchoolVerse.
            </p>
          </div>
          <CampusScene className="mx-auto max-w-[340px] lg:-my-5" />
        </div>
      </motion.section>

      {session.user.role === 'FACULTY' && can('attendance:mark') && <NextClassCard />}
      {session.user.role === 'FACULTY' && can('exam:marks:enter') && <MarksDueCard />}
      {session.user.role === 'FACULTY' && can('timetable:view') && <TodayCard />}
      {session.user.role === 'FACULTY' && can('space:view') && <MyClassroomCard />}
      {session.user.role !== 'FACULTY' && can('exam:plan') && <UpcomingExamsCard />}
    </div>
  );
}
