import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import { Toaster } from 'sonner';
import type { ExamCellDTO, ExamCellSaveResultDTO, ExamCorrectionDTO, ExamCorrectionImpactDTO, ExamDTO, ExamDateSheetDTO, ExamMarkSheetDTO, ExamPastePreviewDTO, ExamQueryDTO, ExamReadinessDTO, ExamReleasePreviewDTO, ExamReportCardDTO, ExamReportDTO, ExamResultRunDTO, ExamResultStep, ExamResultsReadinessDTO, ExamResultsSectionDTO, ExamRulesDTO, ExamRulesOverviewDTO, ExamSittingDTO, ExamSittingRegistersDTO, ExamStudentListDTO, ExamStudentResultDTO, Role } from '@shared';
import { CLASS_OFFERING_ID, LOCATION_ID, SECTION_A_ID, SECTION_B_ID, SESSION_ID, academicSession, masterLocation, sessionFor } from '@/test/fixtures';
import { API, Ready, mockApi, pickOption, renderWithApp, type Handlers } from '@/test/utils';
import { MarksSheetPage } from '../marks-sheet-page';
import { ExamRegisterPage } from '../register-page';
import { ExamsOverviewPage } from '../overview-page';
import { ExamPlannerPage } from '../planner-page';
import { ExamRulesPage } from '../rules-page';
import { ExamCorrectionsPage } from '../corrections-page';
import { ExamQueriesPage } from '../queries-page';
import { ExamReportsPage } from '../reports-page';
import { ExamResultsPage } from '../results-page';

/** Module 10, Part 2 — the exam setup and planning screens. */

const RULES_ID = 'e1e1e1e1-0000-4000-8000-000000000001';
const EXAM_ID = 'e2e2e2e2-0000-4000-8000-000000000002';
const MATHS = 'f1f1f1f1-0000-4000-8000-000000000001';
const SCIENCE = 'f1f1f1f1-0000-4000-8000-000000000002';

function rules(over: Partial<ExamRulesDTO> = {}): ExamRulesDTO {
  return {
    rulesId: RULES_ID,
    locationId: LOCATION_ID,
    academicSessionId: SESSION_ID,
    status: 'DRAFT',
    versionNumber: 0,
    revision: 3,
    starter: 'MARKS_INTERNAL_80_20',
    needsBoardCheck: true,
    problems: [],
    classNames: { [CLASS_OFFERING_ID]: 'Class VIII' },
    subjectNames: { [MATHS]: 'Mathematics', [SCIENCE]: 'Science' },
    submittedBy: null,
    submittedAt: null,
    approvedBy: null,
    approvedAt: null,
    activatedAt: null,
    sentBackNote: null,
    updatedAt: '2026-12-10T00:00:00.000Z',
    classes: [
      {
        key: 'G1',
        classOfferingIds: [CLASS_OFFERING_ID],
        gradeScaleKey: 'MAIN',
        combine: [],
        coScholastic: { levelScaleKey: 'LV', areas: [] },
        subjects: [
          {
            subjectId: MATHS,
            weighting: 'RAW',
            passPercent: 33,
            inTotal: true,
            parts: [
              { key: 'W', name: 'Written', kind: 'MARKS', maxMarks: 80, weight: null, countsInTotal: true, passMarks: null, needsSitting: true, levelScaleKey: null, criteria: [], maxLength: null },
              { key: 'INT', name: 'Internal', kind: 'MARKS', maxMarks: 20, weight: null, countsInTotal: true, passMarks: null, needsSitting: false, levelScaleKey: null, criteria: [], maxLength: null },
            ],
          },
          {
            subjectId: SCIENCE,
            weighting: 'WEIGHTED',
            passPercent: 33,
            inTotal: true,
            parts: [
              { key: 'T', name: 'Theory', kind: 'MARKS', maxMarks: 70, weight: 69.99, countsInTotal: true, passMarks: null, needsSitting: true, levelScaleKey: null, criteria: [], maxLength: null },
              { key: 'P', name: 'Practical', kind: 'MARKS', maxMarks: 30, weight: 30, countsInTotal: true, passMarks: null, needsSitting: true, levelScaleKey: null, criteria: [], maxLength: null },
            ],
          },
        ],
      },
    ],
    gradeScales: [{ key: 'MAIN', name: 'Grades', bands: [{ code: 'A', label: 'Excellent', from: 81, to: 100 }, { code: 'B', label: 'Good', from: 33, to: 80 }, { code: 'C', label: 'Needs help', from: 0, to: 32 }] }],
    levelScales: [{ key: 'LV', name: 'Levels', levels: [{ code: 'A', label: 'Very good' }] }],
    absentRule: 'INCOMPLETE',
    roundingRule: 'DISPLAY_ONLY',
    displayDecimals: 1,
    markDecimals: 1,
    grace: { allowed: false, capPerSubject: null },
    supplementary: { rule: 'BETTER', capPercent: null },
    checkedBy: null,
    checkedOn: null,
    ...over,
  };
}

const WEIGHTS_PROBLEM = { code: 'PART_WEIGHTS' as const, severity: 'ERROR' as const, path: 'classes.0.subjects.1.parts', message: 'Science: the shares of its parts add up to 99.99, not 100.' };

function overview(working: ExamRulesDTO | null, active: ExamRulesDTO | null = null): ExamRulesOverviewDTO {
  return { locationId: LOCATION_ID, academicSessionId: SESSION_ID, active, working, versions: [], lastSession: null, classes: [{ classOfferingId: CLASS_OFFERING_ID, name: 'Class VIII', sequence: 8 }] };
}

function exam(over: Partial<ExamDTO> = {}): ExamDTO {
  return {
    examId: EXAM_ID,
    locationId: LOCATION_ID,
    academicSessionId: SESSION_ID,
    name: 'Half-Yearly',
    type: 'HALF_YEARLY',
    termId: null,
    combineKey: null,
    classOfferingIds: [CLASS_OFFERING_ID],
    subjectIds: null,
    startDate: '2026-12-21',
    endDate: '2026-12-23',
    marksDueDate: '2026-12-30',
    rulesId: RULES_ID,
    rulesVersion: 1,
    layoutId: null,
    instructions: '',
    status: 'DRAFT',
    cancelReason: null,
    revision: 1,
    classNames: { [CLASS_OFFERING_ID]: 'Class VIII' },
    sectionLists: [
      { sectionOfferingId: SECTION_A_ID, label: '8-A', state: 'NOT_CONFIRMED', confirmedAt: null },
      { sectionOfferingId: SECTION_B_ID, label: '8-B', state: 'CONFIRMED', confirmedAt: '2026-12-12T00:00:00.000Z' },
    ],
    dateSheet: { publishedVersion: null, publishedAt: null, changedSincePublish: false },
    hallTicketsReleasedAt: null,
    paperCount: 3,
    marks: null,
    supplementaryOf: null,
    supplementaryStudents: 0,
    updatedAt: '2026-12-12T00:00:00.000Z',
    ...over,
  };
}

function sitting(over: Partial<ExamSittingDTO> = {}): ExamSittingDTO {
  return { sittingId: 's1', classOfferingId: CLASS_OFFERING_ID, className: 'Class VIII', subjectId: MATHS, subjectName: 'Mathematics', subjectOfferingId: 'so1', partKey: 'W', partName: 'Written', maxMarks: 80, date: '2026-12-21', startTime: '09:00', durationMinutes: 180, roomIds: ['r1'], roomNames: ['Room 101'], students: 40, version: 2, clashes: [], ...over };
}

const readiness = (items: ExamReadinessDTO['items']): ExamReadinessDTO => ({ ready: items.every((i) => i.ok || i.severity === 'WARNING'), items });

function renderExams(route: string, handlers: Handlers, role: Role = 'SCHOOL_ADMIN') {
  const api = mockApi(role, {
    [`GET ${API}/academic-sessions`]: { data: [academicSession] },
    [`GET ${API}/master/locations`]: { data: [masterLocation] },
    [`GET ${API}/class-offerings/${CLASS_OFFERING_ID}/subjects`]: { data: [] },
    [`GET ${API}/exams/layouts`]: { data: [] },
    ...handlers,
  });
  renderWithApp(
    <Ready>
      <Toaster />
      <Routes>
        <Route path="/exams" element={<ExamsOverviewPage />} />
        <Route path="/exams/rules" element={<ExamRulesPage />} />
        <Route path="/exams/:examId" element={<ExamPlannerPage />} />
        <Route path="/exams/:examId/results" element={<ExamResultsPage />} />
        <Route path="/exams/corrections" element={<ExamCorrectionsPage />} />
        <Route path="/exams/queries" element={<ExamQueriesPage />} />
        <Route path="/exams/reports" element={<ExamReportsPage />} />
        <Route path="/exams/mark-sheets/:sheetId" element={<MarksSheetPage />} />
        <Route path="/exams/sittings/:sittingId/register" element={<ExamRegisterPage />} />
      </Routes>
    </Ready>,
    { route },
  );
  return api;
}

describe('Exam Rules (Module 10, Part 2)', () => {
  it('weights that do not add up to 100 show an error beside the subject and block Send For Approval (EXM-UX-01)', async () => {
    const user = userEvent.setup();
    const broken = rules({ problems: [WEIGHTS_PROBLEM] });
    const api = renderExams('/exams/rules', {
      [`GET ${API}/exams/rules`]: { data: overview(broken) },
      [`PUT ${API}/exams/rules/${RULES_ID}`]: ({ body }) => ({ data: rules({ revision: 4, classes: (body as { content: ExamRulesDTO }).content.classes, problems: [WEIGHTS_PROBLEM] }) }),
    });
    const science = await screen.findByRole('listitem', { name: 'Subject Science' });
    expect(within(science).getByRole('alert')).toHaveTextContent('add up to 99.99, not 100');
    expect(screen.getByTestId('rule-problems')).toHaveTextContent('99.99');
    expect(screen.getByText('Fix the problems above before sending for approval.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send for approval/i })).toBeDisabled();
    expect(screen.getByTestId('rules-status')).toHaveTextContent('Example: check with your board.');

    // A change that still does not add up: saving shows the problem again and nothing is sent for approval.
    const share = within(science).getByRole('spinbutton', { name: 'Share of 100: Science Practical' });
    await user.clear(share);
    await user.type(share, '29.99');
    await user.click(screen.getByRole('button', { name: /send for approval/i }));
    expect(await screen.findByText('Some problems must be fixed before the rules can be sent for approval.')).toBeInTheDocument();
    expect(api.callsTo(`/exams/rules/${RULES_ID}`, 'PUT')).toHaveLength(1);
    expect(api.callsTo('/submit')).toHaveLength(0);
  });

  it('starts the rules from a starter for the chosen classes', async () => {
    const user = userEvent.setup();
    const api = renderExams('/exams/rules', {
      [`GET ${API}/exams/rules`]: { data: overview(null) },
      [`POST ${API}/exams/rules`]: { status: 201, data: rules() },
    });
    await user.click(await screen.findByRole('radio', { name: /theory \+ practical/i }));
    await user.click(screen.getByRole('button', { name: 'Use This Starter' }));
    await waitFor(() => expect(api.callsTo('/exams/rules', 'POST')).toHaveLength(1));
    expect(api.callsTo('/exams/rules', 'POST')[0]!.body).toEqual({ locationId: LOCATION_ID, academicSessionId: SESSION_ID, from: 'STARTER', starter: 'THEORY_PRACTICAL_70_30', classOfferingIds: [CLASS_OFFERING_ID] });
  });

  it('rules waiting for approval show Approve and Send Back; approving your own says a different person must approve', async () => {
    const user = userEvent.setup();
    renderExams('/exams/rules', {
      [`GET ${API}/exams/rules`]: { data: overview(rules({ status: 'PENDING_APPROVAL', checkedBy: 'Principal', needsBoardCheck: false })) },
      [`POST ${API}/exams/rules/${RULES_ID}/approve`]: { status: 403, error: { code: 'SELF_APPROVAL_BLOCKED', message: 'You prepared these rules, so someone else must approve them.' } },
    });
    expect(await screen.findByTestId('rules-status')).toHaveTextContent('Waiting for approval');
    expect(screen.queryByRole('button', { name: /send for approval/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send back/i })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: /^approve$/i }));
    expect(await screen.findByText('You asked for this, so a different person has to approve it.')).toBeInTheDocument();
  });
});

describe('Exam planner (Module 10, Part 2)', () => {
  it('clashes are shown in words beside the paper and Publish stays off while they remain (EXM-UX-03)', async () => {
    const clash = { code: 'STUDENT_TWO_PAPERS' as const, severity: 'HARD' as const, message: 'Riya Kaur (8-A) also has Hindi at 09:00 on Mon 21 Dec.', sittingIds: ['s1', 's2'] };
    const sheet: ExamDateSheetDTO = {
      examId: EXAM_ID,
      sittings: [sitting({ clashes: [clash] }), sitting({ sittingId: 's2', subjectId: SCIENCE, subjectName: 'Hindi', partName: 'Written', clashes: [clash] }), sitting({ sittingId: 's3', subjectName: 'English', date: null, startTime: null, roomIds: [], roomNames: [], clashes: [{ code: 'NO_DATE', severity: 'HARD', message: 'English has no date yet.', sittingIds: ['s3'] }] })],
      noSittingParts: [{ classOfferingId: CLASS_OFFERING_ID, subjectId: MATHS, partKey: 'INT', partName: 'Internal', dueDate: '2026-12-30' }],
      hard: [clash, { code: 'NO_DATE', severity: 'HARD', message: 'English has no date yet.', sittingIds: ['s3'] }],
      warnings: [],
      canPublish: false,
      publishedVersion: null,
      publishedAt: null,
      changedSincePublish: false,
    };
    renderExams(`/exams/${EXAM_ID}?step=date-sheet`, {
      [`GET ${API}/exams/${EXAM_ID}`]: { data: exam() },
      [`GET ${API}/exams/${EXAM_ID}/readiness`]: { data: readiness([]) },
      [`GET ${API}/exams/${EXAM_ID}/date-sheet`]: { data: sheet },
    });
    const maths = await screen.findByRole('listitem', { name: 'Class VIII · Mathematics · Written (80)' });
    expect(within(maths).getByRole('list', { name: 'Clashes' })).toHaveTextContent('Student clash: Riya Kaur (8-A) also has Hindi at 09:00 on Mon 21 Dec.');
    expect(screen.getByRole('region', { name: 'No date yet' })).toHaveTextContent('English has no date yet.');
    expect(screen.getByTestId('datesheet-status')).toHaveTextContent('2 clashes to fix');
    expect(screen.getByText('Fix the red clashes before publishing.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /publish date sheet/i })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'No paper needed' })).toHaveTextContent('Internal');
  });

  it('a clash-free date sheet publishes as a new version', async () => {
    const user = userEvent.setup();
    const clean: ExamDateSheetDTO = { examId: EXAM_ID, sittings: [sitting()], noSittingParts: [], hard: [], warnings: [], canPublish: true, publishedVersion: null, publishedAt: null, changedSincePublish: false };
    const api = renderExams(`/exams/${EXAM_ID}?step=date-sheet`, {
      [`GET ${API}/exams/${EXAM_ID}`]: { data: exam() },
      [`GET ${API}/exams/${EXAM_ID}/readiness`]: { data: readiness([]) },
      [`GET ${API}/exams/${EXAM_ID}/date-sheet`]: { data: clean },
      [`POST ${API}/exams/${EXAM_ID}/date-sheet/publish`]: { data: { ...clean, publishedVersion: 1 } },
    });
    await user.click(await screen.findByRole('button', { name: /publish date sheet/i }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(/^note/i), 'First version');
    await user.click(within(dialog).getByRole('button', { name: /publish date sheet/i }));
    await waitFor(() => expect(api.callsTo('/date-sheet/publish')).toHaveLength(1));
    expect(api.callsTo('/date-sheet/publish')[0]!.body).toEqual({ note: 'First version' });
  });

  it('a student who does not take a subject shows as NA with the reason; Confirm List sends the list that was seen', async () => {
    const user = userEvent.setup();
    const list: ExamStudentListDTO = {
      examId: EXAM_ID,
      sectionOfferingId: SECTION_A_ID,
      label: '8-A',
      state: 'NOT_CONFIRMED',
      rosterHash: 'hash-1',
      confirmedAt: null,
      subjects: [
        { subjectId: MATHS, name: 'Mathematics' },
        { subjectId: SCIENCE, name: 'Hindi' },
      ],
      rows: [
        { studentId: 'st1', fullName: 'Riya Kaur', rollNumber: '1', admissionNumber: 'A-1', change: null, joinedDuring: false, leftDuring: false, subjects: [{ subjectId: MATHS, taking: true, reason: null }, { subjectId: SCIENCE, taking: false, reason: 'Not studying this subject' }], notTaking: false, notTakingReason: null, extraTimeMinutes: 0, extraTimeNote: null, attendance: { percent: 68, text: '68%', review: true, message: 'Below 75%: review only.' } },
      ],
      counts: { students: 1, notTaking: 0, changed: 0, attentionReview: 1 },
    };
    const api = renderExams(`/exams/${EXAM_ID}?step=students`, {
      [`GET ${API}/exams/${EXAM_ID}`]: { data: exam() },
      [`GET ${API}/exams/${EXAM_ID}/readiness`]: { data: readiness([]) },
      [`GET ${API}/exams/${EXAM_ID}/students`]: { data: list },
      [`POST ${API}/exams/${EXAM_ID}/students/confirm`]: { data: { ...list, state: 'CONFIRMED' } },
    });
    const row = await screen.findByTestId('student-st1');
    expect(within(row).getByLabelText('Hindi: NA, Not studying this subject')).toHaveTextContent('Hindi: NA');
    expect(row).toHaveTextContent('68% — review');
    expect(screen.getByText(/never keeps a student out of an exam/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm List' }));
    await waitFor(() => expect(api.callsTo('/students/confirm')).toHaveLength(1));
    expect(api.callsTo('/students/confirm')[0]!.body).toEqual({ sectionId: SECTION_A_ID, rosterHash: 'hash-1' });
  });

  it('readiness Fix links open the step that fixes it (EXM-UX-04)', async () => {
    const user = userEvent.setup();
    const list: ExamStudentListDTO = { examId: EXAM_ID, sectionOfferingId: SECTION_A_ID, label: '8-A', state: 'NOT_CONFIRMED', rosterHash: 'h', confirmedAt: null, subjects: [], rows: [], counts: { students: 0, notTaking: 0, changed: 0, attentionReview: 0 } };
    renderExams(`/exams/${EXAM_ID}`, {
      [`GET ${API}/exams/${EXAM_ID}`]: { data: exam() },
      [`GET ${API}/exams/${EXAM_ID}/readiness`]: { data: readiness([{ key: 'STUDENT_LISTS', ok: false, severity: 'BLOCKER', message: '1 section list is not confirmed yet: 8-A.', fix: { label: 'Fix', to: `/exams/${EXAM_ID}?step=students` } }]) },
      [`GET ${API}/exams/rules`]: { data: overview(null, rules({ status: 'ACTIVE', versionNumber: 1 })) },
      [`GET ${API}/exams/${EXAM_ID}/students`]: { data: list },
    });
    const card = await screen.findByRole('region', { name: 'This exam' });
    expect(card).toHaveTextContent('1 section list is not confirmed yet: 8-A.');
    await user.click(within(card).getByRole('link', { name: 'Fix' }));
    expect(await screen.findByRole('region', { name: 'List for 8-A' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /students/i, current: 'step' })).toBeInTheDocument();
  });

  it('the overview shows the next step and a readiness Fix link to the Exam Rules (EXM-UX-04)', async () => {
    const user = userEvent.setup();
    renderExams('/exams', {
      [`GET ${API}/exams/rules`]: { data: overview(null) },
      [`GET ${API}/exams/readiness`]: { data: readiness([{ key: 'RULES', ok: false, severity: 'BLOCKER', message: 'No Exam Rules are in use yet. Pick a starter and send it for approval.', fix: { label: 'Go To Exam Rules', to: '/exams/rules' } }]) },
      [`GET ${API}/exams`]: { data: [] },
    });
    expect(await screen.findByRole('region', { name: 'Getting started' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new exam/i })).toBeDisabled();
    const card = screen.getByRole('region', { name: 'Exam setup' });
    await user.click(within(card).getByRole('link', { name: 'Go To Exam Rules' }));
    expect(await screen.findByRole('region', { name: 'Start your Exam Rules' })).toBeInTheDocument();
  });

  it('the overview names the current exam and its next step', async () => {
    renderExams('/exams', {
      [`GET ${API}/exams/rules`]: { data: overview(null, rules({ status: 'ACTIVE', versionNumber: 1 })) },
      [`GET ${API}/exams/readiness`]: { data: readiness([]) },
      [`GET ${API}/exams`]: { data: [exam({ startDate: '2099-01-10', endDate: '2099-01-12', marksDueDate: '2099-01-20' })] },
    });
    expect(await screen.findByTestId('next-step')).toHaveTextContent('Next step: Confirm the student lists (1 section left)');
    expect(screen.getByRole('link', { name: /open planner/i })).toHaveAttribute('href', `/exams/${EXAM_ID}?step=students`);
    expect(screen.getByRole('button', { name: /copy last exam/i })).toBeEnabled();
  });
});

// ═════════════════════════════════════════════════════════════ Part 4 — marks entry, exam day and review

const SHEET_ID = 'e3e3e3e3-0000-4000-8000-000000000003';
const RIYA = 'a5a5a5a5-0000-4000-8000-000000000001';
const AMAN = 'a5a5a5a5-0000-4000-8000-000000000002';

const cell = (partKey: string, over: Partial<ExamCellDTO> = {}): ExamCellDTO => ({ partKey, status: 'BLANK', text: '', rubric: null, reason: null, version: 0, suggestion: null, returned: false, locked: false, updatedAt: null, updatedBy: null, ...over });
const marks = (partKey: string, text: string, version = 1) => cell(partKey, { status: 'MARKS', text, version });

function markSheet(over: Partial<ExamMarkSheetDTO> = {}): ExamMarkSheetDTO {
  const column = (key: string, name: string, maxMarks: number) => ({ key, name, kind: 'MARKS' as const, maxMarks, countsInTotal: true, levels: [], criteria: [], maxLength: null, required: true, allowsCodes: true, private: false, sittingId: key === 'W' ? 's1' : null, sittingDate: key === 'W' ? '2026-12-21' : null });
  return {
    sheetId: SHEET_ID,
    examId: EXAM_ID,
    examName: 'Half-Yearly',
    examStatus: 'OPEN',
    kind: 'SUBJECT',
    title: '8-A · Mathematics',
    classOfferingId: CLASS_OFFERING_ID,
    className: 'Class VIII',
    sectionOfferingId: SECTION_A_ID,
    sectionLabel: '8-A',
    subjectId: MATHS,
    subjectName: 'Mathematics',
    dueDate: '2026-12-30',
    status: 'OPEN',
    state: 'IN_PROGRESS',
    assignedEmployeeId: null,
    assignedName: 'Priya Sharma',
    canEdit: true,
    whyLocked: null,
    canReview: false,
    markDecimals: 1,
    columns: [column('W', 'Written', 80), column('INT', 'Internal', 20)],
    rows: [
      { studentId: RIYA, fullName: 'Riya Sharma', rollNumber: '1', examDay: { W: 'PRESENT' }, cells: { W: marks('W', '0'), INT: cell('INT') }, complete: false },
      { studentId: AMAN, fullName: 'Aman Gill', rollNumber: '2', examDay: { W: 'ABSENT' }, cells: { W: cell('W', { suggestion: 'AB' }), INT: cell('INT') }, complete: false },
    ],
    leftOut: [{ studentId: 'a5a5a5a5-0000-4000-8000-000000000003', fullName: 'Kabir Singh', rollNumber: '3', why: 'Not studying this subject (NA, not a zero)' }],
    counts: { students: 2, expected: 4, entered: 1, missing: 3, toCheck: 0, returned: 0 },
    rowsHash: 'hash1',
    revision: 5,
    returnReason: null,
    returnedAt: null,
    returnedBy: null,
    submissionNumber: 0,
    submittedAt: null,
    submittedBy: null,
    approvedAt: null,
    approvedBy: null,
    listChangedSinceSubmit: false,
    canSubmit: false,
    submitBlockers: ['3 marks are not entered yet. A blank is never counted as zero: type the marks, or AB, EX or LT.'],
    ...over,
  };
}

/** A tiny marks server: GET gives the sheet as it is now, PATCH saves cells into it (or answers with `patch` instead). */
function sheetHandlers(start: ExamMarkSheetDTO, patch?: Handlers[string]): Handlers {
  let sheet = start;
  const save = ({ body }: { body: unknown }) => {
    const cells = (body as { cells: { studentId: string; partKey: string; value: string; version: number }[] }).cells;
    const saved = cells.map((c) => {
      const code = ['AB', 'EX', 'LT'].includes(c.value) ? (c.value as 'AB') : null;
      return { studentId: c.studentId, cell: cell(c.partKey, { status: c.value === '' ? 'BLANK' : (code ?? 'MARKS'), text: c.value, version: c.version + 1 }) };
    });
    sheet = { ...sheet, revision: sheet.revision + 1, rows: sheet.rows.map((r) => ({ ...r, cells: { ...r.cells, ...Object.fromEntries(saved.filter((x) => x.studentId === r.studentId).map((x) => [x.cell.partKey, x.cell])) } })) };
    const result: ExamCellSaveResultDTO = { revision: sheet.revision, savedAt: '2026-12-21T08:31:00.000Z', cells: saved, counts: sheet.counts };
    return { data: result };
  };
  return { [`GET ${API}/exams/mark-sheets/${SHEET_ID}`]: () => ({ data: sheet }), [`PATCH ${API}/exams/mark-sheets/${SHEET_ID}/cells`]: patch ?? save };
}

const cellBox = (part: string, name: string) => screen.getByRole('textbox', { name: `${part} for ${name}` });
const SAVE_WAIT = { timeout: 3000 };

describe('Marks sheet (Module 10, Part 4)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a 0 shows as a mark and a blank as not entered; Missing shows only the students still to do (EXM-UX-05)', async () => {
    const user = userEvent.setup();
    renderExams(`/exams/mark-sheets/${SHEET_ID}`, sheetHandlers(markSheet()), 'FACULTY');
    const riya = await screen.findByRole('row', { name: 'Riya Sharma' });
    expect(cellBox('Written', 'Riya Sharma')).toHaveValue('0');
    expect(within(riya).getAllByText('Not entered')).toHaveLength(1);
    const aman = screen.getByRole('row', { name: 'Aman Gill' });
    expect(within(aman).getAllByText('Not entered')).toHaveLength(2);
    expect(within(aman).getByRole('button', { name: /absent on exam day · use ab/i })).toBeInTheDocument();
    expect(screen.getByTestId('progress')).toHaveTextContent('2 students · 1 of 4 entered · 3 missing');
    expect(screen.getByText(/Kabir Singh: Not studying this subject \(NA, not a zero\)/)).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /^to check/i }));
    expect(screen.queryByRole('row', { name: 'Riya Sharma' })).not.toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'Aman Gill' })).toBeInTheDocument();
  });

  it('81 on a paper out of 80 shows an error and is never sent; the good marks still save (EXM-UX-06)', async () => {
    const user = userEvent.setup();
    const api = renderExams(`/exams/mark-sheets/${SHEET_ID}`, sheetHandlers(markSheet()), 'FACULTY');
    await user.type(await screen.findByRole('textbox', { name: 'Internal for Riya Sharma' }), '21');
    expect(screen.getByText('The most is 20.')).toBeInTheDocument();
    expect(cellBox('Internal', 'Riya Sharma')).toHaveAttribute('aria-invalid', 'true');
    await user.type(cellBox('Written', 'Aman Gill'), '64.5');
    await waitFor(() => expect(api.callsTo('/cells', 'PATCH')).toHaveLength(1), SAVE_WAIT);
    expect((api.callsTo('/cells', 'PATCH')[0]!.body as { cells: unknown[] }).cells).toEqual([{ studentId: AMAN, partKey: 'W', version: 0, value: '64.5' }]);
    // The red cell is still waiting, and the saving line says so.
    expect(await screen.findByText('Not saved — fix the marks in red.')).toBeInTheDocument();
    await user.clear(cellBox('Written', 'Aman Gill'));
    await user.type(cellBox('Written', 'Aman Gill'), '64.55');
    expect(screen.getByText('Use at most 1 decimal place.')).toBeInTheDocument();
  });

  it('Enter and the arrow keys move between cells; typing AB sets Absent in words (EXM-UX-07)', async () => {
    const user = userEvent.setup();
    const api = renderExams(`/exams/mark-sheets/${SHEET_ID}`, sheetHandlers(markSheet()), 'FACULTY');
    await user.click(await screen.findByRole('textbox', { name: 'Written for Riya Sharma' }));
    await user.keyboard('{Enter}');
    expect(cellBox('Written', 'Aman Gill')).toHaveFocus();
    await user.keyboard('ab');
    const aman = screen.getByRole('row', { name: 'Aman Gill' });
    expect(within(aman).getByText('Absent')).toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    expect(cellBox('Internal', 'Aman Gill')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(cellBox('Internal', 'Riya Sharma')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(cellBox('Written', 'Riya Sharma')).toHaveFocus();
    await waitFor(() => expect(api.callsTo('/cells', 'PATCH')).toHaveLength(1), SAVE_WAIT);
    expect((api.callsTo('/cells', 'PATCH')[0]!.body as { cells: { value: string }[] }).cells[0]!.value).toBe('AB');
  });

  it('Paste From Spreadsheet shows every match and error before anything is saved (EXM-UX-08)', async () => {
    const user = userEvent.setup();
    const preview: ExamPastePreviewDTO = {
      rows: [
        { line: 1, studentId: RIYA, fullName: 'Riya Sharma', rollNumber: '1', error: null, cells: [{ partKey: 'W', input: '64', ok: true, text: '64', change: true, error: null }, { partKey: 'INT', input: '18', ok: true, text: '18', change: true, error: null }] },
        { line: 2, studentId: AMAN, fullName: 'Aman Gill', rollNumber: '2', error: 'This line has a problem, so nothing on it is saved.', cells: [{ partKey: 'W', input: '81', ok: false, text: '', change: false, error: 'The most is 80.' }, { partKey: 'INT', input: '15', ok: true, text: '15', change: true, error: null }] },
      ],
      toSave: [{ studentId: RIYA, partKey: 'W', version: 1, value: '64' }, { studentId: RIYA, partKey: 'INT', version: 0, value: '18' }],
      counts: { lines: 2, rowsOk: 1, rowsWithErrors: 1, cellsToSave: 2, extraLines: 0 },
    };
    const api = renderExams(`/exams/mark-sheets/${SHEET_ID}`, { ...sheetHandlers(markSheet()), [`POST ${API}/exams/mark-sheets/${SHEET_ID}/paste-preview`]: { data: preview } }, 'FACULTY');
    await user.click(await screen.findByRole('button', { name: /paste from spreadsheet/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Paste from a spreadsheet' });
    await user.type(within(dialog).getByRole('textbox', { name: /pasted marks/i }), '64\t18{Enter}81\t15');
    await user.click(within(dialog).getByRole('button', { name: 'Check Pasted Marks' }));
    const line2 = await within(dialog).findByRole('row', { name: 'Line 2' });
    expect(line2).toHaveTextContent('The most is 80.');
    expect(line2).toHaveTextContent('nothing on it is saved');
    expect(within(dialog).getByText(/2 lines · 1 ready · 1 with problems/)).toBeInTheDocument();
    expect(api.callsTo('/paste-preview')[0]!.body).toMatchObject({ partKeys: ['W', 'INT'], startRow: 0, rowsHash: 'hash1' });
    expect(api.callsTo('/cells', 'PATCH')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Save Pasted Marks' }));
    await waitFor(() => expect(api.callsTo('/cells', 'PATCH')).toHaveLength(1));
    expect((api.callsTo('/cells', 'PATCH')[0]!.body as { cells: unknown[] }).cells).toEqual(preview.toSave);
  });

  it('a mark someone else saved meanwhile shows both values and lets the teacher choose (EXM-UX-09)', async () => {
    const user = userEvent.setup();
    const theirs = cell('INT', { status: 'MARKS', text: '17', version: 1, updatedBy: 'Anita Kapoor' });
    renderExams(
      `/exams/mark-sheets/${SHEET_ID}`,
      sheetHandlers(markSheet(), { status: 409, error: { code: 'EXAM_CELL_CONFLICT', message: 'Anita Kapoor changed this mark just now.', details: { conflicts: [{ studentId: RIYA, partKey: 'INT', yours: '18', theirs }] } } }),
      'FACULTY',
    );
    await user.type(await screen.findByRole('textbox', { name: 'Internal for Riya Sharma' }), '18');
    const note = await screen.findByRole('alert', {}, SAVE_WAIT);
    expect(note).toHaveTextContent('Anita Kapoor saved “17”. You typed “18”.');
    expect(screen.getByText('Someone else changed this cell. Choose which mark to keep.')).toBeInTheDocument();
    await user.click(within(note).getByRole('button', { name: 'Keep Theirs' }));
    expect(cellBox('Internal', 'Riya Sharma')).toHaveValue('17');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Submit For Review stays off with the reason while marks are blank (EXM-UX-10)', async () => {
    renderExams(`/exams/mark-sheets/${SHEET_ID}`, sheetHandlers(markSheet()), 'FACULTY');
    expect(await screen.findByRole('button', { name: /submit for review/i })).toBeDisabled();
    expect(screen.getByTestId('submit-reasons')).toHaveTextContent('3 marks are not entered yet. A blank is never counted as zero');
  });

  it('a full sheet submits with the revision and list it saw, and shows the receipt and the next sheet', async () => {
    const user = userEvent.setup();
    const full = markSheet({ canSubmit: true, submitBlockers: [], counts: { students: 2, expected: 4, entered: 4, missing: 0, toCheck: 0, returned: 0 } });
    const api = renderExams(
      `/exams/mark-sheets/${SHEET_ID}`,
      { ...sheetHandlers(full), [`POST ${API}/exams/mark-sheets/${SHEET_ID}/submit`]: { data: { sheetId: SHEET_ID, submissionNumber: 1, submittedAt: '2026-12-21T08:32:00.000Z', submittedBy: 'Priya Sharma', students: 2, text: 'Submitted 14:02 · 2 students', replayed: false, next: { sheetId: 'next-sheet', title: '8-B · Mathematics' } } } },
      'FACULTY',
    );
    await user.click(await screen.findByRole('button', { name: /submit for review/i }));
    expect(await screen.findByText('Submitted 14:02 · 2 students')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /next: 8-b · mathematics/i })).toHaveAttribute('href', '/exams/mark-sheets/next-sheet');
    const call = api.callsTo('/submit')[0]!;
    expect(call.body).toEqual({ revision: 5, rowsHash: 'hash1' });
  });

  it('on a phone the sheet shows one student at a time with Next Student (EXM-UX-11)', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({ matches: query.includes('max-width'), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }) as MediaQueryList);
    renderExams(`/exams/mark-sheets/${SHEET_ID}`, sheetHandlers(markSheet()), 'FACULTY');
    const card = await screen.findByLabelText('Student 1 of 2');
    expect(card).toHaveTextContent('Riya Sharma');
    expect(screen.queryByText('Aman Gill')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /next student/i }));
    expect(await screen.findByLabelText('Student 2 of 2')).toHaveTextContent('Aman Gill');
    await user.click(within(screen.getByRole('group', { name: 'Status: Written for Aman Gill' })).getByRole('button', { name: 'Absent' }));
    expect(within(screen.getByLabelText('Student 2 of 2')).getByRole('button', { name: 'Absent', pressed: true })).toBeInTheDocument();
  });

  it('a reviewer ticks marks and sends back only those, with a reason (EXM-UX-12)', async () => {
    const user = userEvent.setup();
    const submitted = markSheet({ status: 'SUBMITTED', state: 'SUBMITTED', canEdit: false, canReview: true, whyLocked: 'Submitted. It is waiting for review.', rows: markSheet().rows.map((r) => ({ ...r, cells: { W: marks('W', r.studentId === RIYA ? '0' : '72'), INT: marks('INT', '15') } })) });
    const api = renderExams(`/exams/mark-sheets/${SHEET_ID}`, { ...sheetHandlers(submitted), [`POST ${API}/exams/mark-sheets/${SHEET_ID}/return`]: { data: submitted } });
    const riya = await screen.findByRole('row', { name: 'Riya Sharma' });
    expect(within(riya).getByText('Zero')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: 'Aman Gill' })).getByText('Register says absent')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /written for/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /return selected/i })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'Send back Written for Riya Sharma' }));
    await user.click(screen.getByRole('button', { name: /return selected/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Send back 1 mark?');
    await user.type(within(dialog).getByRole('textbox', { name: /what should the teacher check/i }), 'Please check her written paper.');
    await user.click(within(dialog).getByRole('button', { name: 'Return Selected' }));
    await waitFor(() => expect(api.callsTo('/return')).toHaveLength(1));
    expect(api.callsTo('/return')[0]!.body).toEqual({ reason: 'Please check her written paper.', cells: [{ studentId: RIYA, partKey: 'W' }] });
  });
});

describe('Exam-day register (Module 10, Part 4)', () => {
  it('everyone starts as Present; the invigilator marks one Absent and submits the list they saw (EXM-PLN-08)', async () => {
    const user = userEvent.setup();
    const registers: ExamSittingRegistersDTO = {
      examId: EXAM_ID,
      examName: 'Half-Yearly',
      sittingId: 's1',
      paper: 'Class VIII · Mathematics · Written',
      date: '2026-12-21',
      startTime: '09:00',
      endTime: '12:00',
      canMark: true,
      whyNot: null,
      registers: [
        {
          examId: EXAM_ID,
          sittingId: 's1',
          roomId: 'r1',
          roomName: 'Room 101',
          state: 'PENDING',
          version: 0,
          bookletCount: null,
          rosterHash: 'roster1',
          rows: [
            { studentId: RIYA, fullName: 'Riya Sharma', rollNumber: '1', sectionLabel: '8-A', seatNumber: 1, status: null, extraTimeMinutes: 0 },
            { studentId: AMAN, fullName: 'Aman Gill', rollNumber: '2', sectionLabel: '8-A', seatNumber: 2, status: null, extraTimeMinutes: 15 },
          ],
          counts: { students: 2, present: 2, absent: 0, late: 0, leftEarly: 0 },
          submittedAt: null,
          submittedBy: null,
          incidents: [],
          incidentCount: 0,
        },
      ],
    };
    const api = renderExams('/exams/sittings/s1/register', { [`GET ${API}/exams/sittings/s1/register`]: { data: registers }, [`POST ${API}/exams/sittings/s1/register/submit`]: { data: registers } }, 'FACULTY');
    const room = await screen.findByLabelText('Register: Room 101');
    expect(within(room).getByText('Register not submitted')).toBeInTheDocument();
    expect(within(room).getByTestId('register-counts')).toHaveTextContent('Present 2 · Absent 0');
    expect(within(room).getByText(/15 min extra time/)).toBeInTheDocument();
    await user.click(within(room).getByRole('button', { name: 'Absent: Aman Gill' }));
    expect(within(room).getByTestId('register-counts')).toHaveTextContent('Present 1 · Absent 1');
    await user.type(within(room).getByRole('textbox', { name: /answer booklets/i }), '1');
    await user.click(within(room).getByRole('button', { name: 'Submit Register' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Submit Register' }));
    await waitFor(() => expect(api.callsTo('/register/submit')).toHaveLength(1));
    expect(api.callsTo('/register/submit')[0]!.body).toEqual({ roomId: 'r1', version: 0, bookletCount: 1, rosterHash: 'roster1', entries: [{ studentId: RIYA, status: 'PRESENT' }, { studentId: AMAN, status: 'ABSENT' }] });
  });
});

// ═════════════════════════════════════════════════════════════ Part 6 — results, release, corrections, questions and reports

const RUN_ID = 'e4e4e4e4-0000-4000-8000-000000000004';
const CARD_ID = 'e5e5e5e5-0000-4000-8000-000000000005';

const STEPS: ExamResultStep[] = ['MARKS', 'CALCULATE', 'APPROVE', 'REPORT_CARDS', 'RELEASE', 'DONE'];
function section(step: ExamResultStep, over: Partial<ExamResultsSectionDTO> = {}): ExamResultsSectionDTO {
  const after = (s: ExamResultStep) => STEPS.indexOf(step) >= STEPS.indexOf(s);
  return {
    sectionOfferingId: SECTION_A_ID,
    label: '8-A',
    classOfferingId: CLASS_OFFERING_ID,
    students: 2,
    sheets: { expected: 3, approved: step === 'MARKS' ? 2 : 3 },
    studentsMissing: 0,
    listChanged: false,
    remarksMissing: false,
    run: after('APPROVE') ? { runId: RUN_ID, status: after('REPORT_CARDS') ? 'APPROVED' : 'CALCULATED', outOfDate: false, calculatedAt: '2026-12-14T05:00:00.000Z', approvedAt: null, canApprove: step === 'APPROVE', whyNotApprove: null } : null,
    cards: { built: after('RELEASE') ? 2 : 0, toBuild: after('RELEASE') ? 0 : 2 },
    released: step === 'DONE' ? 2 : 0,
    held: 0,
    step,
    ...over,
  };
}
const resultsReadiness = (sections: ExamResultsSectionDTO[], over: Partial<ExamResultsReadinessDTO> = {}): ExamResultsReadinessDTO => ({
  examId: EXAM_ID,
  examName: 'Half-Yearly',
  examStatus: 'RESULTS',
  layoutApproved: true,
  attendanceAvailable: true,
  sections,
  rows: [],
  step: STEPS[Math.min(...sections.map((s) => STEPS.indexOf(s.step)))]!,
  counts: { students: 2, released: 0, held: 0, readyToRelease: 0, blocked: 0 },
  ...over,
});

const maths = (total: string, grade: string, outcome: 'PASS' | 'NOT_MET'): ExamStudentResultDTO['subjects'][number] => ({
  state: 'RESULT',
  total,
  outOf: '100',
  percent: total,
  grade,
  outcome,
  reasons: outcome === 'NOT_MET' ? ['Mathematics 20 of 100 is below its pass mark of 33.'] : [],
  steps: [
    { label: 'Written', detail: `${total} out of 80` },
    { label: 'Total', detail: `${total} out of 100` },
    { label: 'Grade', detail: `${total}% is ${grade}` },
  ],
  subjectId: MATHS,
  subjectName: 'Mathematics',
  inTotal: true,
  parts: [{ partKey: 'W', name: 'Written', kind: 'MARKS', status: 'MARKS', text: total, outOf: '80' }],
  grace: null,
  attempt: null,
  sheetId: SHEET_ID,
});
const student = (studentId: string, fullName: string, roll: string, total: string, grade: string, outcome: 'PASS' | 'NOT_MET'): ExamStudentResultDTO => ({ resultId: `res-${roll}`, runId: RUN_ID, studentId, fullName, rollNumber: roll, subjects: [maths(total, grade, outcome)], total, outOf: '100', percent: total, grade, outcome, outcomeText: outcome === 'PASS' ? 'Pass' : 'Not met: Mathematics', reasons: outcome === 'PASS' ? [] : ['Mathematics is below its pass mark.'], changed: false });
const run = (over: Partial<ExamResultRunDTO> = {}): ExamResultRunDTO => ({
  runId: RUN_ID,
  examId: EXAM_ID,
  examName: 'Half-Yearly',
  sectionOfferingId: SECTION_A_ID,
  sectionLabel: '8-A',
  classOfferingId: CLASS_OFFERING_ID,
  className: 'Class VIII',
  runNumber: 1,
  status: 'CALCULATED',
  outOfDate: false,
  rulesVersion: 1,
  calculatedAt: '2026-12-14T05:00:00.000Z',
  calculatedBy: 'Asha Rao',
  approvedAt: null,
  approvedBy: null,
  canApprove: false,
  whyNotApprove: null,
  counts: { students: 2, pass: 1, notMet: 1, incomplete: 0, notApplicable: 0 },
  subjects: [{ subjectId: MATHS, name: 'Mathematics' }],
  results: [student(RIYA, 'Riya Sharma', '1', '60', 'B', 'PASS'), student(AMAN, 'Aman Gill', '2', '20', 'C', 'NOT_MET')],
  replayed: false,
  ...over,
});
const resultsHandlers = (r: ExamResultsReadinessDTO, sectionRun: ExamResultRunDTO | null = run()): Handlers => ({
  [`GET ${API}/exams/${EXAM_ID}`]: { data: exam({ status: 'RESULTS', marks: { openedAt: '2026-12-01T00:00:00.000Z', sheets: 3, notStarted: 0, inProgress: 0, submitted: 0, returned: 0, approved: 3 } }) },
  [`GET ${API}/exams/${EXAM_ID}/results/readiness`]: { data: r },
  [`GET ${API}/exams/${EXAM_ID}/results`]: { data: sectionRun },
  [`GET ${API}/exams/${EXAM_ID}/report-cards`]: { data: [] },
  [`GET ${API}/exams/rules/${RULES_ID}`]: { data: rules({ status: 'ACTIVE', versionNumber: 1 }) },
});
const reportCard = (over: Partial<ExamReportCardDTO> = {}): ExamReportCardDTO => ({
  reportCardId: CARD_ID,
  examId: EXAM_ID,
  studentId: RIYA,
  fullName: 'Riya Sharma',
  sectionLabel: '8-A',
  versionNumber: 1,
  status: 'RELEASED',
  current: true,
  builtAt: '2026-12-14T06:00:00.000Z',
  releasedAt: '2026-12-14T07:00:00.000Z',
  updatedText: null,
  contentHash: 'h',
  content: {
    schoolName: 'Greenfield Public School',
    title: 'Report card',
    examName: 'Half-Yearly',
    examType: 'Half-yearly',
    dates: '21 – 23 Dec 2026',
    sessionName: '2026-27',
    student: { fullName: 'Riya Sharma', admissionNumber: 'GPS/1', rollNumber: '1', classLabel: '8-A' },
    blocks: { schoolHeader: true, studentDetails: true, marksTable: true, partColumns: true, gradeKey: false, attendance: false, coScholastic: false, remarks: false, outcome: true, signatures: false, footer: false },
    subjects: [{ name: 'Mathematics', parts: [], total: '60', outOf: '100', percent: '60', grade: 'B', result: 'Pass' }],
    total: { total: '60', outOf: '100', percent: '60', grade: 'B' },
    outcome: 'Pass',
    attendance: { note: '' },
    coScholastic: [],
    remarks: null,
    gradeKey: [],
    signatures: [],
    footerText: '',
    assessmentNote: 'School assessment',
  },
  ...over,
});
const impact: ExamCorrectionImpactDTO = {
  lines: ['Mathematics 60 → 66', 'Grade B → A', 'Report card will be updated'],
  before: { total: '60', outOf: '100', grade: 'B', outcome: 'PASS', subjectTotal: '60', subjectGrade: 'B' },
  after: { total: '66', outOf: '100', grade: 'A', outcome: 'PASS', subjectTotal: '66', subjectGrade: 'A' },
  reportCard: 'WILL_UPDATE',
  promotion: null,
};

describe('Results (Module 10, Part 6)', () => {
  it('the main button follows the state: Fix Problems, Calculate, Approve, Make Report Cards, Release (EXM-UX-13)', async () => {
    const user = userEvent.setup();
    const missing = { kind: 'MISSING_MARKS' as const, blocking: true, sectionOfferingId: SECTION_A_ID, sectionLabel: '8-A', message: '8-A Mathematics: 2 marks are missing.', who: 'Priya Nair', fix: { label: 'Open Sheet', to: `/exams/mark-sheets/${SHEET_ID}` }, sheetId: SHEET_ID, studentId: null };
    let step: ExamResultStep = 'MARKS';
    const now = () => resultsReadiness([section(step)], step === 'MARKS' ? { rows: [missing] } : {});
    const api = renderExams(`/exams/${EXAM_ID}/results`, {
      ...resultsHandlers(now()),
      [`GET ${API}/exams/${EXAM_ID}/results/readiness`]: () => ({ data: now() }),
      [`GET ${API}/exams/${EXAM_ID}/results`]: () => ({ data: STEPS.indexOf(step) >= 2 ? run({ status: step === 'APPROVE' ? 'CALCULATED' : 'APPROVED' }) : null }),
      [`POST ${API}/exams/${EXAM_ID}/results/calculate`]: () => ((step = 'APPROVE'), { data: [run()] }),
      [`POST ${API}/exams/result-runs/${RUN_ID}/approve`]: () => ((step = 'REPORT_CARDS'), { data: run() }),
      [`POST ${API}/exams/result-runs/${RUN_ID}/report-cards`]: () => ((step = 'RELEASE'), { data: { runId: RUN_ID, built: 1, unchanged: 0, failed: [{ studentId: AMAN, fullName: 'Aman Gill', message: 'The PDF could not be made.' }], cards: [] } }),
    });
    const next = within(await screen.findByRole('region', { name: 'Next step' }));
    expect(next.getByRole('button', { name: 'Fix Problems' })).toBeInTheDocument();
    expect(next.getByRole('list', { name: 'Result steps' })).toHaveTextContent('2 of 3 sheets approved');
    const attention = screen.getByRole('region', { name: 'Needs attention' });
    expect(attention).toHaveTextContent('8-A Mathematics: 2 marks are missing. Who can fix it: Priya Nair.');
    expect(within(attention).getByRole('link', { name: /^open sheet/i })).toHaveAttribute('href', `/exams/mark-sheets/${SHEET_ID}`);

    // The teacher finishes; the office comes back to the page.
    step = 'CALCULATE';
    window.dispatchEvent(new Event('visibilitychange'));
    await user.click(await next.findByRole('button', { name: 'Calculate Results' }));
    await waitFor(() => expect(api.callsTo('/results/calculate', 'POST')[0]?.body).toEqual({ sectionIds: [SECTION_A_ID] }));
    await user.click(await next.findByRole('button', { name: 'Approve Results' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Approve Results' }));
    await user.click(await next.findByRole('button', { name: 'Make Report Cards' }));
    expect(await next.findByRole('button', { name: 'Release Report Cards' })).toBeInTheDocument();
    // A card that could not be made is named, with Try Again for just that student.
    await user.click(await screen.findByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(api.callsTo('/report-cards', 'POST').at(-1)?.body).toEqual({ studentIds: [AMAN] }));
  });

  it('whoever calculated cannot approve: the page says who must, and shows no Approve button (EXM-UX-13)', async () => {
    const waiting = section('APPROVE');
    waiting.run = { ...waiting.run!, canApprove: false, whyNotApprove: 'You worked out these results. Someone else must approve them.' };
    renderExams(`/exams/${EXAM_ID}/results`, resultsHandlers(resultsReadiness([waiting])));
    expect(await screen.findByTestId('results-next')).toHaveTextContent('You worked out these results. Someone else must approve them.');
    expect(screen.queryByRole('button', { name: 'Approve Results' })).not.toBeInTheDocument();
  });

  it('clicking a result shows every step of how it was worked out; outcomes are words, and Not met filters the table (EXM-UX-14)', async () => {
    const user = userEvent.setup();
    const r = run();
    renderExams(`/exams/${EXAM_ID}/results`, {
      ...resultsHandlers(resultsReadiness([section('APPROVE')]), r),
      [`GET ${API}/exams/student-results/res-2/explain`]: { data: { resultId: 'res-2', runId: RUN_ID, studentId: AMAN, fullName: 'Aman Gill', subject: r.results[1]!.subjects[0], rulesVersion: 1, sheets: [{ sheetId: SHEET_ID, title: 'Mathematics 8-A', approvedAt: '2026-12-13T05:00:00.000Z', approvedBy: 'Meena Iyer' }] } },
    });
    const table = await screen.findByRole('table', { name: 'Results of 8-A' });
    expect(within(table).getByRole('row', { name: 'Riya Sharma' })).toHaveTextContent('Pass');
    expect(within(table).getByRole('row', { name: 'Aman Gill' })).toHaveTextContent('Not met');
    await user.click(screen.getByRole('button', { name: 'Not met (1)' }));
    expect(within(table).queryByRole('row', { name: 'Riya Sharma' })).not.toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: /^Mathematics of Aman Gill: 20 \/ 100/ }));
    const panel = await screen.findByRole('dialog', { name: 'Aman Gill' });
    const steps = within(await within(panel).findByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(steps.map((s) => s.textContent)).toEqual(['1Written20 out of 80', '2Total20 out of 100', '3Grade20% is C']);
    expect(panel).toHaveTextContent('Exam Rules version 1. Marks from Mathematics 8-A (approved by Meena Iyer');
    // Grace marks are off in these rules: the button says why.
    expect(await within(panel).findByText('The Exam Rules of this exam do not allow grace marks.')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Give Grace Marks' })).toBeDisabled();
  });

  it('the release summary counts who is ready, on hold and blocked, and Release Now sends one key (EXM-UX-15)', async () => {
    const user = userEvent.setup();
    const preview = (blocked: boolean): ExamReleasePreviewDTO => ({
      examId: EXAM_ID,
      students: [
        { studentId: RIYA, fullName: 'Riya Sharma', sectionOfferingId: SECTION_A_ID, sectionLabel: '8-A', state: 'READY', reasons: [], reportCardId: CARD_ID, versionNumber: 1 },
        { studentId: AMAN, fullName: 'Aman Gill', sectionOfferingId: SECTION_A_ID, sectionLabel: '8-A', state: 'HELD', reasons: ['On hold'], reportCardId: null, versionNumber: 1 },
        ...(blocked ? [{ studentId: 'x', fullName: 'Zoya Khan', sectionOfferingId: SECTION_B_ID, sectionLabel: '8-B', state: 'BLOCKED' as const, reasons: ['Mathematics is not approved yet.'], reportCardId: null, versionNumber: null }] : []),
      ],
      counts: { ready: 1, updates: 0, alreadyReleased: 0, held: 1, blocked: blocked ? 1 : 0 },
      message: `1 ready, 1 on hold, ${blocked ? 1 : 0} blocked`,
      canRelease: !blocked,
    });
    const api = renderExams(`/exams/${EXAM_ID}/results`, {
      ...resultsHandlers(resultsReadiness([section('RELEASE'), section('MARKS', { sectionOfferingId: SECTION_B_ID, label: '8-B' })])),
      [`POST ${API}/exams/${EXAM_ID}/release/preview`]: ({ body }) => ({ data: preview((body as { sectionIds: string[] }).sectionIds.includes(SECTION_B_ID)) }),
      [`POST ${API}/exams/${EXAM_ID}/release`]: { data: { releaseId: 'rel', examId: EXAM_ID, releaseNumber: 1, releasedAt: '2026-12-14T07:00:00.000Z', releasedBy: 'Asha Rao', students: 1, updates: 0, examStatus: 'RESULTS', message: '1 report card released.', replayed: false } },
    });
    await user.click(await screen.findByRole('button', { name: 'Release Report Cards' }));
    const dialog = await screen.findByRole('dialog', { name: /release report cards/i });
    expect(await within(dialog).findByTestId('release-summary')).toHaveTextContent('1 ready, 1 on hold, 0 blocked');
    expect(dialog).toHaveTextContent('On hold and left out: Aman Gill.');
    // A section with missing marks stops the release and says who and why.
    await user.click(within(dialog).getByRole('checkbox', { name: /8-B/ }));
    expect(await within(dialog).findByText('1 ready, 1 on hold, 1 blocked')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Zoya Khan (8-B): Mathematics is not approved yet.');
    expect(within(dialog).getByRole('button', { name: 'Release Now' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: /8-B/ }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Release Now' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Release Now' }));
    await waitFor(() => expect(api.calls.filter((c) => c.path.endsWith('/release'))).toEqual([expect.objectContaining({ method: 'POST', body: { sectionIds: [SECTION_A_ID] } })]));
  });

  it('a correction shows what will change before it can be sent, and a new value must be checked again (EXM-UX-16)', async () => {
    const user = userEvent.setup();
    const r = run({ status: 'APPROVED' });
    const api = renderExams(`/exams/${EXAM_ID}/results?student=${RIYA}&subject=${MATHS}`, {
      ...resultsHandlers(resultsReadiness([section('DONE')]), r),
      [`GET ${API}/exams/student-results/res-1/explain`]: { data: { resultId: 'res-1', runId: RUN_ID, studentId: RIYA, fullName: 'Riya Sharma', subject: r.results[0]!.subjects[0], rulesVersion: 1, sheets: [] } },
      [`POST ${API}/exams/corrections/preview`]: { data: impact },
      [`POST ${API}/exams/corrections`]: { status: 201, data: {} },
    });
    const panel = await screen.findByRole('dialog', { name: 'Riya Sharma' });
    await user.click(within(panel).getByRole('button', { name: 'Request Correction' }));
    const dialog = await screen.findByRole('dialog', { name: 'Correct a mark of Riya Sharma' });
    expect(within(dialog).queryByRole('button', { name: 'Send For Approval' })).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/^right mark/i), '66');
    await user.click(within(dialog).getByRole('button', { name: 'See What Changes' }));
    const change = await within(dialog).findByRole('region', { name: 'What will change' });
    expect(within(change).getAllByRole('listitem').map((l) => l.textContent)).toEqual(impact.lines);
    await user.type(within(dialog).getByLabelText(/^right mark/i), '{Backspace}5');
    expect(within(dialog).queryByRole('region', { name: 'What will change' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'See What Changes' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Send For Approval' }));
    expect(within(dialog).getByText('Say why the mark is wrong.')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/^why is it wrong/i), 'Page 3 was not added');
    await user.click(within(dialog).getByRole('button', { name: 'Send For Approval' }));
    await waitFor(() => expect(api.calls.find((c) => c.method === 'POST' && c.path.endsWith('/exams/corrections'))?.body).toEqual({ sheetId: SHEET_ID, studentId: RIYA, partKey: 'W', value: '65', reason: 'Page 3 was not added' }));
  });

  it('the approver sees the same impact and rejects only with a reason (EXM-UX-16)', async () => {
    const user = userEvent.setup();
    const c: ExamCorrectionDTO = { correctionId: 'c1', examId: EXAM_ID, examName: 'Half-Yearly', sheetId: SHEET_ID, studentId: RIYA, fullName: 'Riya Sharma', sectionOfferingId: SECTION_A_ID, sectionLabel: '8-A', subjectName: 'Mathematics', partKey: 'W', partName: 'Written', from: '60', to: '66', reason: 'Page 3 was not added', status: 'PENDING', requestedBy: 'Asha Rao', requestedAt: '2026-12-14T05:00:00.000Z', decidedBy: null, decidedAt: null, note: null, impact, canDecide: true, whyNotDecide: null, queryId: 'q1', runId: null };
    const api = renderExams('/exams/corrections', { [`GET ${API}/exams/corrections`]: { data: [c] }, [`POST ${API}/exams/corrections/c1/reject`]: { data: { ...c, status: 'REJECTED' } } });
    const card = await screen.findByRole('region', { name: 'Correction for Riya Sharma' });
    expect(card).toHaveTextContent('Grade B → A');
    expect(card).toHaveTextContent('From a parent’s question');
    await user.click(within(card).getByRole('button', { name: /^reject/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('The parent who asked will read your reason.');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(await within(dialog).findByText('Say why, so the person who asked understands.')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/^reason/i), 'Page 3 was counted');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.callsTo('/corrections/c1/reject', 'POST')[0]?.body).toEqual({ note: 'Page 3 was counted' }));
  });

  it('a parent’s question opens beside the report card; No Change sends the answer (EXM-PAR-08)', async () => {
    const user = userEvent.setup();
    const q: ExamQueryDTO = { queryId: 'q1', examId: EXAM_ID, examName: 'Half-Yearly', studentId: RIYA, fullName: 'Riya Sharma', sectionOfferingId: SECTION_A_ID, sectionLabel: '8-A', reportCardId: CARD_ID, versionNumber: 1, subjectId: null, subjectName: null, category: 'MARKS_ADDED_WRONG', message: 'Page 3 was not added.', status: 'OPEN', decision: null, answer: null, createdAt: '2026-12-14T08:00:00.000Z', decidedAt: null, correctionId: null };
    const api = renderExams('/exams/queries', {
      [`GET ${API}/exams/queries`]: { data: [q] },
      [`GET ${API}/exams/report-cards/${CARD_ID}`]: { data: reportCard() },
      [`GET ${API}/exams/${EXAM_ID}/results`]: { data: run({ status: 'APPROVED' }) },
      [`POST ${API}/exams/queries/q1/decide`]: { data: { ...q, status: 'DECIDED' } },
    });
    await user.click(await screen.findByRole('button', { name: 'Open the question about Riya Sharma' }));
    const panel = await screen.findByRole('dialog', { name: 'Riya Sharma' });
    expect(await within(panel).findByRole('article', { name: 'Report card: Riya Sharma' })).toHaveTextContent('60 / 100');
    // The question is about the whole card, so the office first picks the subject to correct.
    expect(await within(panel).findByText('Choose the subject first.')).toBeInTheDocument();
    await pickOption(user, within(panel).getByRole('combobox', { name: /^subject/i }), 'Mathematics');
    expect(within(panel).getByRole('button', { name: 'Raise Correction' })).toBeEnabled();
    await user.click(within(panel).getByRole('button', { name: 'No Change' }));
    expect(within(panel).getByText('Write what the parent will read.')).toBeInTheDocument();
    await user.type(within(panel).getByLabelText(/^answer to the parent/i), 'We checked again. 60 is right.');
    await user.click(within(panel).getByRole('button', { name: 'No Change' }));
    await waitFor(() => expect(api.callsTo('/queries/q1/decide', 'POST')[0]?.body).toEqual({ decision: 'NO_CHANGE', answer: 'We checked again. 60 is right.' }));
  });

  it('reports say Draft and "No results yet"; Download CSV only shows with the export permission (EXM-SEC-07)', async () => {
    const tab: ExamReportDTO = { type: 'tabulation', title: 'Tabulation sheet · Half-Yearly', columns: [{ key: 'name', label: 'Name' }], rows: [{ name: 'Riya Sharma' }], draft: true, notes: ['Draft: some results are not approved or are out of date.'], empty: null };
    const handlers: Handlers = { [`GET ${API}/exams`]: { data: [exam({ status: 'RESULTS' })] }, [`GET ${API}/exams/reports/tabulation`]: { data: tab } };
    const office = sessionFor('STAFF');
    renderExams('/exams/reports?type=tabulation', { ...handlers, [`GET ${API}/auth/me`]: { data: { ...office, permissions: [...office.permissions, 'exam:view', 'exam:report:view'] } } }, 'STAFF');
    const card = await screen.findByRole('region', { name: tab.title });
    expect(within(card).getByRole('heading')).toHaveTextContent('Draft');
    expect(within(card).queryByRole('button', { name: /download csv/i })).not.toBeInTheDocument();
    expect(card).toHaveTextContent('your login can read reports but not download them');
  });

  it('an admin may download the CSV; an exam without results says so instead of 0% (EXM-SEC-07)', async () => {
    const user = userEvent.setup();
    const base: ExamReportDTO = { type: 'result-analysis', title: 'Result analysis · Half-Yearly', columns: [{ key: 'what', label: 'Subject' }], rows: [], draft: false, notes: [], empty: 'No results yet. Work the results out on the Results screen.' };
    renderExams('/exams/reports?type=result-analysis', { [`GET ${API}/exams`]: { data: [exam({ status: 'OPEN' })] }, [`GET ${API}/exams/reports/result-analysis`]: { data: base }, [`GET ${API}/exams/reports/tabulation`]: { data: { ...base, type: 'tabulation', title: 'Tabulation sheet · Half-Yearly', rows: [{ what: 'Maths' }], empty: null } } });
    expect(await screen.findByText(base.empty!)).toBeInTheDocument();
    expect(screen.queryByText(/0%/)).not.toBeInTheDocument();
    await pickOption(user, screen.getByRole('combobox', { name: /^report/i }), 'Tabulation sheet');
    expect(await screen.findByRole('button', { name: 'Download CSV' })).toBeInTheDocument();
  });
});
