import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { ActivatePage } from '@/features/auth/activate-page';
import { DevOutboxPage } from '@/features/auth/dev-outbox-page';
import { ForgotPasswordPage } from '@/features/auth/forgot-password-page';
import { LoginPage } from '@/features/auth/login-page';
import { ResetPasswordPage } from '@/features/auth/reset-password-page';
import { FinanceLayout } from '@/features/finance/context';
import { BankingPage } from '@/features/finance/banking/banking-page';
import { StatementImportPage } from '@/features/finance/banking/import-page';
import { CollectPage } from '@/features/finance/collect/collect-page';
import { PayrollPage } from '@/features/finance/payroll/payroll-page';
import { AccountingPage } from '@/features/finance/accounting/accounting-page';
import { ExpensesPage } from '@/features/finance/expenses/expenses-page';
import { MySalaryPage } from '@/features/me/my-salary-page';
import { FeesPage } from '@/features/finance/fees-page';
import { FinanceOverviewPage } from '@/features/finance/overview-page';
import { FinanceSettingsPage } from '@/features/finance/settings-page';
import { GstPage } from '@/features/gst/gst-page';
import { StudentAccountPage } from '@/features/finance/student-account-page';
import { ParentFeesPage } from '@/features/parent/parent-fees-page';
import { MyProfilePage } from '@/features/me/my-profile-page';
import { ColleaguesPage } from '@/features/people/colleagues-page';
import { EmployeePage } from '@/features/people/employee-page';
import { StaffImportPage } from '@/features/people/import-page';
import { StaffImportsPage } from '@/features/people/imports-page';
import { PeoplePage } from '@/features/people/people-page';
import { RequestsPage } from '@/features/people/requests-page';
import { PeopleSettingsPage } from '@/features/people/settings-page';
import { ParentLayout } from '@/features/parent/parent-layout';
import { ParentChildRedirect, ParentDocumentsPage, ParentHomePage } from '@/features/parent/parent-pages';
import { ParentSubjectChoicePage } from '@/features/parent/subject-choice';
import { ParentRequestsPage } from '@/features/parent/parent-requests-page';
import { AllocationPage } from '@/features/spaces/allocation-page';
import { SpaceAttentionPage } from '@/features/spaces/attention-page';
import { SpaceReportsPage } from '@/features/spaces/reports-page';
import { RolloverPage } from '@/features/spaces/rollover-page';
import { SpaceImportPage } from '@/features/spaces/import-page';
import { SpaceImportsPage } from '@/features/spaces/imports-page';
import { SpacesLayout } from '@/features/spaces/spaces-layout';
import { SpaceTypesPage } from '@/features/spaces/types-page';
import { WorkspacePage } from '@/features/spaces/workspace-page';
import { AttendanceRegisterPage } from '@/features/attendance/register-page';
import { AttendanceSetupPage } from '@/features/attendance/setup-page';
import { AttendanceTodayPage } from '@/features/attendance/today-page';
import { AttendanceOperationsPage } from '@/features/attendance/operations-page';
import { AttendanceLogPage } from '@/features/attendance/log-page';
import { AttendanceHolidaysPage } from '@/features/attendance/holidays-page';
import { AttendanceLeavePage } from '@/features/attendance/leave-page';
import { AttendanceReportsPage } from '@/features/attendance/reports-page';
import { ParentAttendancePage } from '@/features/parent/parent-attendance-page';
import { ParentExamsPage } from '@/features/parent/parent-exams-page';
import { ExamAccessPage } from '@/features/exams/access-page';
import { MarksSheetPage } from '@/features/exams/marks-sheet-page';
import { MyMarksPage } from '@/features/exams/my-marks-page';
import { ExamRegisterPage } from '@/features/exams/register-page';
import { MarksReviewPage } from '@/features/exams/review-page';
import { ExamCorrectionsPage } from '@/features/exams/corrections-page';
import { ExamQueriesPage } from '@/features/exams/queries-page';
import { ExamReportsPage } from '@/features/exams/reports-page';
import { ExamResultsListPage, ExamResultsPage } from '@/features/exams/results-page';
import { ExamsOverviewPage } from '@/features/exams/overview-page';
import { ExamPlannerPage } from '@/features/exams/planner-page';
import { ExamRulesPage } from '@/features/exams/rules-page';
import { TimetableLayout } from '@/features/timetable/context';
import { TimetableOverviewPage } from '@/features/timetable/overview-page';
import { TimetableSetupPage } from '@/features/timetable/setup-page';
import { AttentionPage as ScheduleAttentionPage } from '@/features/timetable/schedule/attention-page';
import { NewVersionPage, SchedulePage } from '@/features/timetable/schedule/schedule-page';
import { MyTimetablePage } from '@/features/me/my-timetable-page';
import { ParentTimetablePage } from '@/features/parent/parent-timetable-page';
import { DailyPage } from '@/features/timetable/ops/daily-page';
import { PublishPage } from '@/features/timetable/ops/publish-page';
import { ReportsPage } from '@/features/timetable/ops/reports-page';
import { AttentionPage } from '@/features/students/attention-page';
import { ExitsPage } from '@/features/students/exits-page';
import { ImportPage } from '@/features/students/import-page';
import { ImportsPage } from '@/features/students/imports-page';
import { PromotionPage } from '@/features/students/promotion-page';
import { StudentRequestsPage } from '@/features/students/requests-page';
import { FamiliesPage } from '@/features/students/families-page';
import { FamilyPage } from '@/features/students/family-page';
import { MyStudentsPage } from '@/features/students/my-students-page';
import { StudentPage } from '@/features/students/student-page';
import { StudentsLayout } from '@/features/students/students-layout';
import { StudentsPage } from '@/features/students/students-page';
import { SHOW_DEV_OUTBOX } from '@/lib/dev';
import { SignupPage } from '@/features/auth/signup-page';
import { NotFoundPage } from '@/features/errors/not-found-page';
import { ForbiddenPage } from '@/features/errors/forbidden-page';
import { RouteError } from '@/features/errors/route-error';
import { HomePage } from '@/features/home/home-page';
import { AcademicStructurePage } from '@/features/academic/academic-structure-page';
import { AcademicsPage } from '@/features/academic/academics-page';
import { SessionPage } from '@/features/academic/session-page';
import { SubjectsPage } from '@/features/academic/subjects-page';
import { LocationDetailPage } from '@/features/locations/location-detail-page';
import { LocationsPage } from '@/features/locations/locations-page';
import { SchoolProfilePage } from '@/features/school-profile/school-profile-page';
import { AppShell } from '@/layouts/app-shell';
import { AuthLayout } from '@/layouts/auth-layout';
import { SetupWizardPage } from '@/features/setup/wizard/setup-wizard-page';
import { useAuth, useSession } from '@/lib/auth';
import {
  GuestOnly,
  RequireAttendanceAny,
  RequireExamAny,
  RequireAcademicAccess,
  RequireAcademicConfig,
  RequireAuth,
  RequireDirectoryAccess,
  RequireEmployeeLogin,
  RequireFinanceAccess,
  RequireFinancePermission,
  RequireFaculty,
  RequireParent,
  RequireStudentAccess,
  RequireStudentPermission,
  RequireStudentAdmin,
  RequirePeopleAdmin,
  RequireSetupAccess,
  RequireSetupComplete,
  RequireSpaceAccess,
  RequireSpacePermission,
  RequireTimetableAny,
  TIMETABLE_OVERVIEW,
  RequireTimetableSchedule,
  RequireTimetableSetup,
} from '@/routes/guards';

/** Admins get the Academic Setup dashboard; Faculty and Staff get the read-only Academic Structure page. */
function AcademicsHome() {
  const { can } = useAuth();
  return can('academic:view_config') ? <AcademicsPage /> : <AcademicStructurePage />;
}

/** Parents have their own portal; everyone else gets the dashboard. */
function Home() {
  const session = useSession();
  return session.user.role === 'PARENT' ? <Navigate to="/parent" replace /> : <HomePage />;
}

const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    children: [
      {
        element: <GuestOnly />,
        children: [
          {
            element: <AuthLayout />,
            children: [
              { path: '/login', element: <LoginPage /> },
              { path: '/signup', element: <SignupPage /> },
            ],
          },
        ],
      },
      // Links from an email work whether or not someone is signed in on this browser.
      {
        element: <AuthLayout />,
        children: [
          { path: '/activate', element: <ActivatePage /> },
          { path: '/forgot-password', element: <ForgotPasswordPage /> },
          { path: '/reset-password', element: <ResetPasswordPage /> },
        ],
      },
      ...(SHOW_DEV_OUTBOX ? [{ path: '/dev/outbox', element: <DevOutboxPage /> }] : []),
      {
        element: <RequireAuth />,
        children: [
          // First-time setup runs full screen, outside the app shell.
          { path: '/setup', element: <SetupWizardPage /> },
          // The parent portal has its own simple layout (no admin sidebar).
          {
            path: '/parent',
            element: <RequireParent />,
            children: [
              {
                element: <ParentLayout />,
                children: [
                  { index: true, element: <ParentHomePage /> },
                  { path: 'children/:studentId', element: <ParentChildRedirect /> },
                  { path: 'documents', element: <ParentDocumentsPage /> },
                  { path: 'subjects', element: <ParentSubjectChoicePage /> },
                  { path: 'requests', element: <ParentRequestsPage /> },
                  { path: 'fees', element: <ParentFeesPage /> },
                  { path: 'timetable', element: <ParentTimetablePage /> },
                  { path: 'attendance', element: <ParentAttendancePage /> },
                  { path: 'exams', element: <ParentExamsPage /> },
                ],
              },
            ],
          },
          {
            element: <AppShell />,
            children: [
              { path: '/restricted', element: <ForbiddenPage /> },
              {
                element: <RequireSetupComplete />,
                children: [
                  { index: true, path: '/', element: <Home /> },
                  {
                    path: '/school-setup',
                    element: <RequireSetupAccess />,
                    children: [
                      // There is no School Setup overview: /school-setup opens the School Profile.
                      { index: true, element: <Navigate to="profile" replace /> },
                      { path: 'profile', element: <SchoolProfilePage /> },
                      { path: 'locations', element: <LocationsPage /> },
                      { path: 'locations/:locationId', element: <LocationDetailPage /> },
                    ],
                  },
                  {
                    path: '/people',
                    element: <RequirePeopleAdmin />,
                    children: [
                      { index: true, element: <PeoplePage /> },
                      {
                        path: 'requests',
                        element: <RequirePeopleAdmin permission="employee:approve_changes" />,
                        children: [{ index: true, element: <RequestsPage /> }],
                      },
                      {
                        path: 'settings',
                        element: <RequirePeopleAdmin permission="employee:manage" />,
                        children: [{ index: true, element: <PeopleSettingsPage /> }],
                      },
                      {
                        path: 'imports',
                        element: <RequirePeopleAdmin permission="employee:manage" />,
                        children: [
                          { index: true, element: <StaffImportsPage /> },
                          { path: ':importId', element: <StaffImportPage /> },
                        ],
                      },
                      { path: ':employeeId', element: <EmployeePage /> },
                    ],
                  },
                  {
                    path: '/me/salary',
                    element: <RequireEmployeeLogin />,
                    children: [{ index: true, element: <MySalaryPage /> }],
                  },
                  {
                    element: <RequireDirectoryAccess />,
                    children: [
                      { path: '/me', element: <MyProfilePage /> },
                      { path: '/colleagues', element: <ColleaguesPage /> },
                    ],
                  },
                  {
                    path: '/students',
                    element: <RequireStudentAccess />,
                    children: [
                      {
                        element: <RequireStudentAdmin />,
                        children: [
                          {
                            element: <StudentsLayout />,
                            children: [
                              { index: true, element: <StudentsPage /> },
                              { path: 'new', element: <StudentsPage /> },
                              { path: 'attention', element: <AttentionPage /> },
                              { path: 'exits', element: <ExitsPage /> },
                              {
                                element: <RequireStudentPermission permission="student:lifecycle" />,
                                children: [{ path: 'promotion', element: <PromotionPage /> }],
                              },
                              {
                                element: <RequireStudentPermission permission="student:import" />,
                                children: [
                                  { path: 'imports', element: <ImportsPage /> },
                                  { path: 'imports/:importId', element: <ImportPage /> },
                                ],
                              },
                              {
                                element: <RequireStudentPermission permission="student:approve_changes" />,
                                children: [{ path: 'requests', element: <StudentRequestsPage /> }],
                              },
                            ],
                          },
                        ],
                      },
                      // Admins get the full record; a teacher gets the short summary. Outside their sections it is Not Found.
                      { path: ':studentId', element: <StudentPage /> },
                    ],
                  },
                  {
                    path: '/families',
                    element: <RequireStudentAdmin />,
                    children: [
                      {
                        element: <StudentsLayout />,
                        children: [
                          { index: true, element: <FamiliesPage /> },
                          { path: ':personId', element: <FamilyPage /> },
                        ],
                      },
                    ],
                  },
                  {
                    path: '/spaces',
                    element: <RequireSpaceAccess />,
                    children: [
                      {
                        element: <SpacesLayout />,
                        children: [
                          { index: true, element: <WorkspacePage /> },
                          {
                            element: <RequireSpacePermission permission="space:edit" />,
                            children: [
                              { path: 'attention', element: <SpaceAttentionPage /> },
                              { path: 'types', element: <SpaceTypesPage /> },
                            ],
                          },
                          {
                            element: <RequireSpacePermission permission="space:section_assignment:manage" />,
                            children: [
                              { path: 'allocation', element: <AllocationPage /> },
                              { path: 'rollover', element: <RolloverPage /> },
                            ],
                          },
                          {
                            element: <RequireSpacePermission permission="space:export" />,
                            children: [{ path: 'reports', element: <SpaceReportsPage /> }],
                          },
                          {
                            element: <RequireSpacePermission permission="space:import" />,
                            children: [
                              { path: 'imports', element: <SpaceImportsPage /> },
                              { path: 'imports/:importId', element: <SpaceImportPage /> },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  {
                    path: '/timetable',
                    element: <TimetableLayout />,
                    children: [
                      {
                        element: <RequireTimetableSetup />,
                        children: [{ path: 'setup', element: <TimetableSetupPage /> }],
                      },
                      {
                        element: <RequireTimetableSchedule />,
                        children: [
                          { path: 'schedule', element: <SchedulePage /> },
                          { path: 'attention', element: <ScheduleAttentionPage /> },
                        ],
                      },
                      {
                        element: <RequireTimetableAny any={TIMETABLE_OVERVIEW} />,
                        children: [
                          { index: true, element: <TimetableOverviewPage /> },
                          // The Versions and Views pages are gone: versions are on the Overview now. Old links land there.
                          { path: 'versions', element: <Navigate to="/timetable" replace /> },
                          { path: 'views', element: <Navigate to="/timetable" replace /> },
                        ],
                      },
                      {
                        element: <RequireTimetableAny any={['timetable:draft:create', 'timetable:review', 'timetable:publish']} />,
                        children: [
                          { path: 'versions/new', element: <NewVersionPage /> },
                          { path: 'start', element: <Navigate to="/timetable/versions/new" replace /> },
                          { path: 'versions/:id/publish', element: <PublishPage /> },
                        ],
                      },
                      {
                        element: <RequireTimetableAny any={['timetable:override:manage', 'timetable:substitution:manage', 'timetable:report:view']} />,
                        children: [{ path: 'daily', element: <DailyPage /> }],
                      },
                      {
                        element: <RequireTimetableAny any={['timetable:report:view']} />,
                        children: [{ path: 'reports', element: <ReportsPage /> }],
                      },
                    ],
                  },
                  {
                    path: '/attendance',
                    children: [
                      { index: true, element: <Navigate to="today" replace /> },
                      {
                        element: <RequireAttendanceAny any={['attendance:mark', 'attendance:mark_any']} />,
                        children: [{ path: 'today', element: <AttendanceTodayPage /> }],
                      },
                      {
                        element: <RequireAttendanceAny any={['attendance:view']} />,
                        children: [{ path: 'registers/:registerId', element: <AttendanceRegisterPage /> }],
                      },
                      {
                        element: <RequireAttendanceAny any={['attendance:setup']} />,
                        children: [
                          { path: 'setup', element: <AttendanceSetupPage /> },
                          { path: 'holidays', element: <AttendanceHolidaysPage /> },
                        ],
                      },
                      {
                        element: <RequireAttendanceAny any={['attendance:mark_any', 'attendance:report:view']} />,
                        children: [
                          { path: 'log', element: <AttendanceLogPage /> },
                          { path: 'operations', element: <AttendanceOperationsPage /> },
                        ],
                      },
                      {
                        element: <RequireAttendanceAny any={['attendance:leave:review']} />,
                        children: [{ path: 'leave', element: <AttendanceLeavePage /> }],
                      },
                      {
                        element: <RequireAttendanceAny any={['attendance:report:view']} />,
                        children: [{ path: 'reports', element: <AttendanceReportsPage /> }],
                      },
                    ],
                  },
                  {
                    path: '/exams',
                    children: [
                      {
                        element: <RequireExamAny any={['exam:plan', 'exam:setup', 'exam:result:approve']} />,
                        children: [{ index: true, element: <ExamsOverviewPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['exam:setup', 'exam:result:approve']} />,
                        children: [{ path: 'rules', element: <ExamRulesPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['user:view']} />,
                        children: [{ path: 'access', element: <ExamAccessPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['exam:marks:enter']} />,
                        children: [{ path: 'my-marks', element: <MyMarksPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['exam:marks:review']} />,
                        children: [{ path: 'review', element: <MarksReviewPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['exam:view']} />,
                        children: [
                          { path: 'mark-sheets/:sheetId', element: <MarksSheetPage /> },
                          { path: 'remarks/:sheetId', element: <MarksSheetPage /> },
                          { path: 'sittings/:sittingId/register', element: <ExamRegisterPage /> },
                        ],
                      },
                      {
                        element: <RequireExamAny any={['exam:plan', 'exam:result:approve', 'exam:result:release', 'exam:correct', 'exam:report:view']} />,
                        children: [
                          { path: 'results', element: <ExamResultsListPage /> },
                          { path: ':examId/results', element: <ExamResultsPage /> },
                        ],
                      },
                      {
                        element: <RequireExamAny any={['exam:correct', 'exam:result:approve']} />,
                        children: [{ path: 'corrections', element: <ExamCorrectionsPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['exam:correct']} />,
                        children: [{ path: 'queries', element: <ExamQueriesPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['exam:report:view']} />,
                        children: [{ path: 'reports', element: <ExamReportsPage /> }],
                      },
                      {
                        element: <RequireExamAny any={['exam:plan']} />,
                        children: [{ path: ':examId', element: <ExamPlannerPage /> }],
                      },
                    ],
                  },
                  {
                    path: '/me/timetable',
                    element: <RequireEmployeeLogin />,
                    children: [{ index: true, element: <MyTimetablePage /> }],
                  },
                  {
                    path: '/finance',
                    element: <RequireFinanceAccess />,
                    children: [
                      {
                        element: <FinanceLayout />,
                        children: [
                          { index: true, element: <FinanceOverviewPage /> },
                          { path: 'fees', element: <FeesPage /> },
                          { path: 'fees/students/:studentId', element: <StudentAccountPage /> },
                          { path: 'settings', element: <FinanceSettingsPage /> },
                          { path: 'collect', element: <CollectPage /> },
                          {
                            element: <RequireFinancePermission any={['finance:reconciliation:manage']} />,
                            children: [
                              { path: 'banking', element: <BankingPage /> },
                              { path: 'banking/imports/:importId', element: <StatementImportPage /> },
                            ],
                          },
                          {
                            element: <RequireFinancePermission any={['payroll:setup:manage', 'payroll:structure:manage', 'payroll:input:manage', 'payroll:run:prepare', 'payroll:run:approve', 'payroll:disbursement:manage', 'payroll:disbursement:verify', 'payroll:report:view']} />,
                            children: [{ path: 'payroll', element: <PayrollPage /> }],
                          },
                          // Needs Attention is now the to-do list on the Overview; Tax & GST is the Records tab of GST
                          { path: 'attention', element: <Navigate to="/finance" replace /> },
                          { path: 'tax', element: <Navigate to="/finance/gst?tab=records" replace /> },
                          { path: 'gst', element: <GstPage /> },
                          {
                            element: <RequireFinancePermission any={['finance:expense:record']} />,
                            children: [{ path: 'expenses', element: <ExpensesPage /> }],
                          },
                          {
                            element: <RequireFinancePermission any={['finance:accounting:view', 'finance:report:view', 'finance:period:close', 'finance:tax:review', 'finance:tax:manage']} />,
                            children: [{ path: 'accounting', element: <AccountingPage /> }],
                          },
                        ],
                      },
                    ],
                  },
                  {
                    path: '/my-students',
                    element: <RequireFaculty />,
                    children: [{ index: true, element: <MyStudentsPage /> }],
                  },
                  {
                    path: '/academics',
                    element: <RequireAcademicAccess />,
                    children: [
                      { index: true, element: <AcademicsHome /> },
                      {
                        element: <RequireAcademicConfig />,
                        children: [
                          { path: 'sessions/:sessionId', element: <SessionPage /> },
                          { path: 'subjects', element: <SubjectsPage /> },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
