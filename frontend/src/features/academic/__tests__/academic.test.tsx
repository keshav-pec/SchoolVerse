import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AcademicSessionDTO, ClassOfferingDTO, ValidationResultDTO } from '@shared';
import { API, mockApi, pickOption, renderWithApp } from '@/test/utils';
import { AcademicStructurePage } from '../academic-structure-page';
import { LifecycleButtons } from '../lifecycle-buttons';
import { SubjectsPage } from '../subjects-page';
import { ClassesTab } from '../tabs/classes-tab';
import { OverviewTab } from '../tabs/overview-tab';
import { RulesTab } from '../tabs/rules-tab';
import { CopySubjectsDialog } from '../copy-subjects-dialog';
import { ProgrammesTab } from '../tabs/programmes-tab';
import { SubjectsTab } from '../tabs/subjects-tab';
import { SectionSubjectsDialog } from '../section-subjects-dialog';

const SID = '55555555-5555-4555-8555-555555555555';
const LOC = '22222222-2222-4222-8222-222222222222';
const GO = '66666666-6666-4666-8666-666666666666';

function session(overrides: Partial<AcademicSessionDTO> = {}): AcademicSessionDTO {
  return {
    academicSessionId: SID,
    schoolId: 's1',
    name: 'Academic Year 2026-27',
    code: '2026-27',
    startDate: '2026-04-01',
    endDate: '2027-03-31',
    status: 'DRAFT',
    isCurrent: false,
    locations: [{ locationId: LOC, locationCode: 'MOH', locationName: 'Mohali Campus', boardId: 'b1', boardCode: 'CBSE', boardName: 'CBSE', boardRuleVersionId: 'v1', ruleVersionName: '2026-27', affiliationNumber: null }],
    previousSessionId: null,
    warnings: [],
    deletable: true,
    lastValidation: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const schoolClass: ClassOfferingDTO = {
  classOfferingId: GO,
  academicSessionId: SID,
  locationId: LOC,
  classId: 'g8',
  canonicalCode: 'G08',
  displayName: 'Class VIII',
  displayCode: 'VIII',
  medium: null,
  capacity: null,
  sequenceOrder: 10,
  status: 'ACTIVE',
  sectionCount: 1,
  subjectCount: 3,
  subjectsBySection: false,
};

describe('validation panel', () => {
  it('lists errors, warnings and suggestions with links, and disables Publish while errors exist', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/overview`]: { data: { academicSessionId: SID, status: 'DRAFT', counts: {}, boards: [], checklist: [{ key: 'classes', label: 'Classes', status: 'pending', detail: 'Add classes' }], lastValidation: null } },
    });
    const result: ValidationResultDTO = {
      academicSessionId: SID,
      validatedAt: '2026-11-15T00:00:00.000Z',
      summary: { errors: 1, warnings: 1, info: 1 },
      canPublish: false,
      issues: [
        { level: 'ERROR', code: 'CLASS_WITHOUT_SECTIONS', message: 'Class VIII at Mohali Campus has no sections.', entityType: 'class_offering', entityId: GO },
        { level: 'WARNING', code: 'CLASS_WITHOUT_TERMS', message: 'Class VIII at Mohali Campus has no terms.', entityType: 'class_offering', entityId: GO },
        { level: 'INFO', code: 'NO_TERMS', message: 'No terms are set up yet.', entityType: 'academic_session', entityId: SID },
      ],
    };
    const goTo = vi.fn();
    renderWithApp(<OverviewTab session={session()} readOnly={false} validation={result} onValidated={vi.fn()} onGoTo={goTo} />);

    const errors = await screen.findByRole('region', { name: 'Errors' });
    expect(within(errors).getByText('Class VIII at Mohali Campus has no sections.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Warnings' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Suggestions' })).toBeInTheDocument();

    expect(await screen.findByRole('button', { name: /^publish$/i })).toBeDisabled();
    expect(screen.getByText(/fix 1 validation error to publish/i)).toBeInTheDocument();

    await userEvent.click(within(errors).getByRole('button', { name: /go to classes & sections/i }));
    expect(goTo).toHaveBeenCalledWith('classes');
  });

  it('enables Publish once validation has no errors', async () => {
    mockApi('SCHOOL_ADMIN', { [`GET ${API}/academic-sessions/${SID}/overview`]: { data: { academicSessionId: SID, status: 'DRAFT', counts: {}, boards: [], checklist: [], lastValidation: null } } });
    const clean: ValidationResultDTO = { academicSessionId: SID, validatedAt: '2026-11-15T00:00:00.000Z', summary: { errors: 0, warnings: 0, info: 0 }, canPublish: true, issues: [] };
    renderWithApp(<OverviewTab session={session()} readOnly={false} validation={clean} onValidated={vi.fn()} onGoTo={vi.fn()} />);
    expect(await screen.findByText(/everything checks out/i)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^publish$/i })).toBeEnabled();
  });
});

describe('bulk section add', () => {
  it('shows the server’s duplicate-code error next to the input', async () => {
    const mock = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] },
      [`GET ${API}/classes`]: { data: [] },
      [`GET ${API}/academic-programmes`]: { data: [] },
      [`POST ${API}/class-offerings/${GO}/sections`]: { status: 409, error: { code: 'SECTION_CODE_TAKEN', message: 'Section A already exists for this class.', details: { codes: ['A'] } } },
    });
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);

    await userEvent.click(await screen.findByRole('button', { name: /show sections of class viii/i }));
    const input = await screen.findByLabelText(/add sections to class viii/i);
    await userEvent.type(input, 'a, B');
    await userEvent.click(screen.getByRole('button', { name: /add sections/i }));

    expect(await screen.findByText('Section A already exists for this class.')).toBeInTheDocument();
    // Codes were normalised to upper case and split on commas before they were sent.
    expect(mock.callsTo(`/class-offerings/${GO}/sections`, 'POST')[0]?.body).toEqual({ codes: ['A', 'B'] });
  });
});

describe('sections for all classes', () => {
  it('sends the codes once for the whole location and says what changed', async () => {
    const mock = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass, { ...schoolClass, classOfferingId: 'go2', classId: 'g9', displayName: 'Class IX' }] },
      [`GET ${API}/classes`]: { data: [] },
      [`POST ${API}/academic-sessions/${SID}/class-offerings/sections`]: { status: 201, data: { classes: 2, classesChanged: 2, sectionsAdded: 5, sectionsSkipped: 1 } },
    });
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);
    await userEvent.type(await screen.findByLabelText(/sections to add to all classes/i), 'a, b c');
    await userEvent.click(screen.getByRole('button', { name: /apply to all 2 classes/i }));
    await waitFor(() => expect(mock.callsTo(`/academic-sessions/${SID}/class-offerings/sections`, 'POST')).toHaveLength(1));
    expect(mock.callsTo(`/academic-sessions/${SID}/class-offerings/sections`, 'POST')[0]?.body).toEqual({ locationId: LOC, codes: ['A', 'B', 'C'] });
  });

  it('is hidden when the session is read-only or there are no classes yet', async () => {
    mockApi('FACULTY', { [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] } });
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly status="ACTIVE" />);
    await screen.findByText('Class VIII');
    expect(screen.queryByLabelText(/sections to add to all classes/i)).not.toBeInTheDocument();
  });
});

describe('add classes', () => {
  const master = ['pn', 'kg', 'lkg'].map((id, i) => ({ classId: id, canonicalCode: id.toUpperCase(), canonicalName: { pn: 'Pre-Nursery', kg: 'KG', lkg: 'LKG' }[id]!, shortCode: id.toUpperCase(), sequenceNumber: i + 1, educationStage: 'FOUNDATIONAL', isPrePrimary: true, isBoardClass: false }));

  it('Select all ticks every class that is not added yet, Clear unticks them', async () => {
    mockApi('SCHOOL_ADMIN', { [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [] }, [`GET ${API}/classes`]: { data: master } });
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);
    await userEvent.click(await screen.findByRole('button', { name: /^select all$/i }));
    expect(screen.getByRole('button', { name: /add 3 classes/i })).toBeEnabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'KG' }));
    expect(screen.getByRole('button', { name: /add 2 classes/i })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: /^clear$/i }));
    expect(screen.getByRole('button', { name: /^add\s+classes$/i })).toBeDisabled();
  });

  it('sends only the classes the school renamed', async () => {
    const mock = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [] },
      [`GET ${API}/classes`]: { data: master },
      [`POST ${API}/academic-sessions/${SID}/class-offerings`]: { status: 201, data: [] },
    });
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Pre-Nursery' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'KG' }));
    const name = screen.getByLabelText('Name for Pre-Nursery');
    await userEvent.clear(name);
    await userEvent.type(name, 'Playgroup');
    await userEvent.click(screen.getByRole('button', { name: /add 2 classes/i }));
    await waitFor(() => expect(mock.callsTo(`/academic-sessions/${SID}/class-offerings`, 'POST')).toHaveLength(1));
    expect(mock.callsTo(`/academic-sessions/${SID}/class-offerings`, 'POST')[0]?.body).toMatchObject({ classIds: ['pn', 'kg'], labels: { pn: { displayName: 'Playgroup', displayCode: 'PN' } } });
    expect((mock.callsTo(`/academic-sessions/${SID}/class-offerings`, 'POST')[0]?.body as { labels: object }).labels).not.toHaveProperty('kg');
  });
});

describe('plain-language help', () => {
  it('Subject Choice Rules says it is optional, and the "i" card explains a choice group on tap', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] },
      [`GET ${API}/class-offerings/${GO}/choice-groups`]: { data: [] },
      [`GET ${API}/class-offerings/${GO}/constraints`]: { data: [] },
      [`GET ${API}/class-offerings/${GO}/subjects`]: { data: [] },
    });
    renderWithApp(<RulesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);

    const intro = screen.getByRole('complementary', { name: 'About Subject Choice Rules' });
    expect(within(intro).getByText('Optional')).toBeInTheDocument();
    expect(await screen.findByText(/that’s fine if every student in this class studies all of its subjects/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'What is a choice group?' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/do i need one\?/i);
  });
});

describe('Subject Choice Rules: mandatory subjects', () => {
  const offering = (id: string, name: string, offeringType: string) => ({
    subjectOfferingId: id, classOfferingId: GO, academicSessionId: SID, locationId: LOC, subjectId: `s-${id}`, subjectCode: name.slice(0, 3).toUpperCase(), subjectName: name,
    category: 'OTHER', offeringType, boardSubjectDefinitionId: null, boardSubjectCode: null, boardSubjectName: null, sectionOfferingIds: null, status: 'ACTIVE',
  });
  const subjects = [offering('o-math', 'Mathematics', 'MANDATORY'), offering('o-hin', 'Hindi', 'LANGUAGE'), offering('o-pun', 'Punjabi', 'LANGUAGE')];
  const subject = (o: ReturnType<typeof offering>) => ({ subjectOfferingId: o.subjectOfferingId, subjectCode: o.subjectCode, subjectName: o.subjectName, status: 'ACTIVE' });

  it('has no "Take all" rule, and refuses a mandatory subject in a new group with a way to fix it', async () => {
    const onGoTo = vi.fn();
    const mock = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] },
      [`GET ${API}/class-offerings/${GO}/choice-groups`]: { data: [] },
      [`GET ${API}/class-offerings/${GO}/constraints`]: { data: [] },
      [`GET ${API}/class-offerings/${GO}/subjects`]: { data: subjects },
    });
    const user = userEvent.setup();
    renderWithApp(<RulesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" onGoTo={onGoTo} />);

    await user.click(await screen.findByRole('combobox', { name: /^how many can a student take/i }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose one', 'Choose a number', 'Optional']);
    await user.keyboard('{Escape}');

    await user.type(screen.getByLabelText(/^group name/i), 'Language 1');
    await user.click(screen.getByLabelText(/^Hindi/));
    await user.click(screen.getByLabelText(/^Mathematics/));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mathematics is a mandatory subject. Mandatory subjects can’t be part of a choice rule');
    expect(screen.getByRole('button', { name: /add group/i })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /go to subjects/i }));
    expect(onGoTo).toHaveBeenCalledWith('subjects');

    // Untick it: the error goes and the group can be saved.
    await user.click(screen.getByLabelText(/^Mathematics/));
    await user.click(screen.getByLabelText(/^Punjabi/));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add group/i }));
    await waitFor(() => expect(mock.callsTo(`/class-offerings/${GO}/choice-groups`, 'POST')[0]?.body).toMatchObject({ name: 'Language 1', ruleType: 'CHOOSE_ONE', subjectOfferingIds: ['o-hin', 'o-pun'] }));
  });

  it('flags a saved group that holds a mandatory subject', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] },
      [`GET ${API}/class-offerings/${GO}/choice-groups`]: {
        data: [{ choiceGroupId: 'g1', classOfferingId: GO, academicSessionId: SID, name: 'Extras', ruleType: 'OPTIONAL', min: 0, max: 1, sequence: 1, status: 'ACTIVE', subjects: [subject(subjects[0]!), subject(subjects[1]!)], summary: 'Optionally choose up to 1 of Mathematics, Hindi' }],
      },
      [`GET ${API}/class-offerings/${GO}/constraints`]: { data: [] },
      [`GET ${API}/class-offerings/${GO}/subjects`]: { data: subjects },
    });
    renderWithApp(<RulesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Mathematics is a mandatory subject. Mandatory subjects shouldn’t be part of a choice rule.');
  });
});

describe('read-only roles', () => {
  it('Faculty sees the structure and no controls to change it', async () => {
    mockApi('FACULTY', {
      [`GET ${API}/academic-sessions`]: { data: [session({ status: 'ACTIVE', isCurrent: true })] },
      [`GET ${API}/academic-context`]: { data: { academicSessionId: SID, locationId: LOC, sessionStatus: 'ACTIVE', board: { boardId: 'b1', boardCode: 'CBSE', boardRuleVersionId: 'v1', ruleVersionName: '2026-27' }, classes: [schoolClass] } },
    });
    renderWithApp(<AcademicStructurePage />);
    expect(await screen.findByRole('heading', { name: 'Academic Structure' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /class viii/i })).toBeInTheDocument();
    expect(screen.getByText(/limited, read-only view/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add|create|publish|delete|edit|activate|close/i })).toBeNull();
  });

  it('the subject master hides add and edit for Faculty', async () => {
    mockApi('FACULTY', {
      [`GET ${API}/subjects`]: { data: { items: [{ subjectId: 'x', subjectCode: 'MATH', name: 'Mathematics', shortName: null, category: 'MATHEMATICS', languageCode: null, hasTheory: true, hasPractical: false, hasProject: false, hasInternalAssessment: false, status: 'ACTIVE', boardCodes: [], createdAt: '', updatedAt: '' }], page: 1, pageSize: 20, total: 1 } },
      [`GET ${API}/classes`]: { data: [] },
    });
    renderWithApp(<SubjectsPage />);
    expect(await screen.findByText('MATH')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add subject|edit/i })).toBeNull();
  });

  it('ClassesTab hides add and delete controls when read-only', async () => {
    mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] },
    });
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly status="CLOSED" />);
    expect(await screen.findByText('Class VIII')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add .*class|delete|edit|deactivate/i })).toBeNull();
  });
});

describe('lifecycle dialogs', () => {
  it('Close explains that the session becomes read-only before confirming', async () => {
    const mock = mockApi('SCHOOL_ADMIN', {
      [`POST ${API}/academic-sessions/${SID}/close`]: { data: session({ status: 'CLOSED' }) },
    });
    renderWithApp(<LifecycleButtons session={session({ status: 'ACTIVE', isCurrent: true })} validationErrors={0} />);

    await userEvent.click(await screen.findByRole('button', { name: /close session/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/read-only/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/nothing in it can be changed/i)).toBeInTheDocument();
    expect(mock.callsTo('/close')).toHaveLength(0); // nothing happens until it is confirmed

    await userEvent.click(within(dialog).getByRole('button', { name: /^close session$/i }));
    await waitFor(() => expect(mock.callsTo('/close', 'POST')).toHaveLength(1));
  });

  it('Activate warns that another active session must be closed first, with a link to it', async () => {
    const other = session({ academicSessionId: '77777777-7777-4777-8777-777777777777', name: 'Academic Year 2025-26', status: 'ACTIVE', isCurrent: true });
    mockApi('SCHOOL_ADMIN', { [`GET ${API}/academic-sessions`]: { data: [other] } });
    renderWithApp(<LifecycleButtons session={session({ status: 'PUBLISHED' })} validationErrors={0} />);
    await userEvent.click(await screen.findByRole('button', { name: /^activate$/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/another active session has to be closed first/i)).toBeInTheDocument();
    expect(await within(dialog).findByRole('link', { name: 'Academic Year 2025-26' })).toHaveAttribute('href', '/academics/sessions/77777777-7777-4777-8777-777777777777');
  });
});

describe('copy subjects from another class', () => {
  const SRC = '77777777-7777-4777-8777-777777777777';
  const offering = (id: string, name: string, subjectId: string, offeringType = 'MANDATORY') => ({ subjectOfferingId: id, classOfferingId: SRC, subjectId, subjectName: name, subjectCode: name.slice(0, 3).toUpperCase(), offeringType, status: 'ACTIVE', boardSubjectDefinitionId: null, boardSubjectCode: null });

  it('shows the other class’s subjects, lets some be removed, and saves only the rest', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const mock = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass, { ...schoolClass, classOfferingId: SRC, displayName: 'Class VII' }] },
      [`GET ${API}/class-offerings/${GO}/subjects`]: { data: [] },
      [`GET ${API}/class-offerings/${SRC}/subjects`]: { data: [offering('o1', 'Maths', 'sub1'), offering('o2', 'Science', 'sub2'), offering('o3', 'Hindi', 'sub3', 'LANGUAGE')] },
      [`POST ${API}/class-offerings/${GO}/subjects/copy-from/${SRC}`]: { status: 201, data: { created: [{}, {}], skipped: 0 } },
    });
    renderWithApp(<CopySubjectsDialog classOfferingId={GO} sessionId={SID} locationId={LOC} onClose={onClose} />);

    await pickOption(user, await screen.findByRole('combobox', { name: /copy from/i }), /class vii/i);
    expect(await screen.findByText('Maths')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /remove hindi/i }));
    await user.click(screen.getByRole('button', { name: /save 2 subjects/i }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mock.callsTo(`/class-offerings/${GO}/subjects/copy-from/${SRC}`, 'POST')[0]?.body).toEqual({ subjectOfferingIds: ['o1', 'o2'] });
  });

  it('cancel closes without copying', async () => {
    const onClose = vi.fn();
    const mock = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] },
      [`GET ${API}/class-offerings/${GO}/subjects`]: { data: [] },
    });
    renderWithApp(<CopySubjectsDialog classOfferingId={GO} sessionId={SID} locationId={LOC} onClose={onClose} />);
    await userEvent.click(await screen.findByRole('button', { name: /^cancel$/i }));
    expect(onClose).toHaveBeenCalled();
    expect(mock.callsTo(`/class-offerings/${GO}/subjects/copy-from/x`, 'POST')).toHaveLength(0);
  });
});

describe('different subjects for different sections (AS-07)', () => {
  const secA = 'a0000000-0000-4000-8000-00000000000a';
  const secB = 'b0000000-0000-4000-8000-00000000000b';
  const section = (id: string, code: string) => ({ sectionOfferingId: id, classOfferingId: GO, academicSessionId: SID, locationId: LOC, sectionCode: code, displayName: code, capacity: null, sequenceOrder: 1, status: 'ACTIVE' });
  const subject = (id: string, name: string, sections: string[] | null = null) => ({
    subjectOfferingId: id, classOfferingId: GO, academicSessionId: SID, locationId: LOC, subjectId: `s-${id}`, subjectCode: name.slice(0, 3).toUpperCase(), subjectName: name,
    category: 'OTHER', offeringType: 'MANDATORY', boardSubjectDefinitionId: null, boardSubjectCode: null, boardSubjectName: null, sectionOfferingIds: sections, status: 'ACTIVE',
  });
  const baseHandlers = (cls: Partial<ClassOfferingDTO>, sections = [section(secA, 'A'), section(secB, 'B')], subjects = [subject('o-eng', 'English'), subject('o-phy', 'Physics'), subject('o-bio', 'Biology')]) => ({
    [`GET ${API}/academic-sessions/${SID}`]: { data: session() },
    [`GET ${API}/subjects`]: { data: { items: [{ subjectId: 'spare', subjectCode: 'CHE', name: 'Chemistry', status: 'ACTIVE', boardCodes: [] }], page: 1, pageSize: 200, total: 1 } },
    [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [{ ...schoolClass, ...cls }] },
    [`GET ${API}/class-offerings/${GO}/sections`]: { data: sections },
    [`GET ${API}/class-offerings/${GO}/subjects`]: { data: subjects },
  });

  it('ticking the box opens a grid; unticking Biology in B and saving sends the lists, with common subjects as "all"', async () => {
    const user = userEvent.setup();
    const mock = mockApi('SCHOOL_ADMIN', { ...baseHandlers({ sectionCount: 2 }), [`PUT ${API}/class-offerings/${GO}/subject-sections`]: { data: [] } });
    renderWithApp(<SubjectsTab sessionId={SID} status="DRAFT" locationId={LOC} readOnly={false} />);

    const box = await screen.findByRole('checkbox', { name: /different subjects for different sections/i });
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).not.toBeChecked();
    await user.click(box);

    await screen.findByRole('table', { name: /subjects by section/i }); // the dialog is replaced once the data arrives
    const dialog = screen.getByRole('dialog', { name: /subjects by section/i });
    // Starts with every subject in every section, so there is nothing to lose by opening it.
    expect(within(dialog).getByRole('checkbox', { name: 'Biology in Section B' })).toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Biology in Section B' }));
    expect(within(dialog).getByRole('checkbox', { name: 'Biology in every section' })).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: /save subjects by section/i }));

    await waitFor(() => expect(mock.callsTo('/subject-sections', 'PUT')).toHaveLength(1));
    expect(mock.callsTo('/subject-sections', 'PUT')[0]?.body).toEqual({
      enabled: true,
      assignments: [
        { subjectOfferingId: 'o-eng', sectionOfferingIds: null },
        { subjectOfferingId: 'o-phy', sectionOfferingIds: null },
        { subjectOfferingId: 'o-bio', sectionOfferingIds: [secA] },
      ],
    });
  });

  it('cancelling the grid saves nothing, and a subject with no section blocks Save', async () => {
    const user = userEvent.setup();
    const mock = mockApi('SCHOOL_ADMIN', baseHandlers({ sectionCount: 2 }));
    renderWithApp(<SubjectsTab sessionId={SID} status="DRAFT" locationId={LOC} readOnly={false} />);
    const box = await screen.findByRole('checkbox', { name: /different subjects for different sections/i });
    await waitFor(() => expect(box).toBeEnabled());
    await user.click(box);
    await screen.findByRole('table', { name: /subjects by section/i }); // the dialog is replaced once the data arrives
    const dialog = screen.getByRole('dialog', { name: /subjects by section/i });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Physics in every section' }));
    expect(within(dialog).getByText(/choose at least one section for physics/i)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /save subjects by section/i })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /^cancel$/i }));
    expect(mock.callsTo('/subject-sections', 'PUT')).toHaveLength(0);
    expect(box).not.toBeChecked();
  });

  it('a class with one section cannot use it, and says how to fix that', async () => {
    mockApi('SCHOOL_ADMIN', baseHandlers({ sectionCount: 1 }, [section(secA, 'A')]));
    renderWithApp(<SubjectsTab sessionId={SID} status="DRAFT" locationId={LOC} readOnly={false} onGoTo={vi.fn()} />);
    const box = await screen.findByRole('checkbox', { name: /different subjects for different sections/i });
    expect(await screen.findByText(/only one section/i)).toBeInTheDocument();
    expect(box).toBeDisabled();
    expect(screen.getByRole('button', { name: /go to classes & sections/i })).toBeInTheDocument();
  });

  it('when it is on, each subject shows its sections, and unticking asks first then switches it off', async () => {
    const user = userEvent.setup();
    const mock = mockApi('SCHOOL_ADMIN', {
      ...baseHandlers({ sectionCount: 2, subjectsBySection: true }, undefined, [subject('o-eng', 'English'), subject('o-bio', 'Biology', [secA])]),
      [`PUT ${API}/class-offerings/${GO}/subject-sections`]: { data: [] },
    });
    renderWithApp(<SubjectsTab sessionId={SID} status="DRAFT" locationId={LOC} readOnly={false} />);
    expect(await screen.findByText(/All sections/)).toBeInTheDocument();
    expect(screen.getByText(/Section A$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /edit subjects by section/i })).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /different subjects for different sections/i }));
    const confirm = await screen.findByRole('alertdialog');
    expect(mock.callsTo('/subject-sections', 'PUT')).toHaveLength(0); // nothing happens until it is confirmed
    await user.click(within(confirm).getByRole('button', { name: /use same subjects/i }));
    await waitFor(() => expect(mock.callsTo('/subject-sections', 'PUT')[0]?.body).toEqual({ enabled: false }));
  });

  it('read-only users cannot change it', async () => {
    mockApi('SCHOOL_ADMIN', baseHandlers({ sectionCount: 2, subjectsBySection: true }));
    renderWithApp(<SubjectsTab sessionId={SID} status="CLOSED" locationId={LOC} readOnly />);
    expect(await screen.findByRole('checkbox', { name: /different subjects for different sections/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /edit subjects by section/i })).not.toBeInTheDocument();
  });
});

describe('editing a programme', () => {
  const PROG = '99999999-9999-4999-8999-999999999999';
  const G11 = 'class-11';
  const G12 = 'class-12';
  const OFF = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const classMaster = (classId: string, code: string, name: string, sequenceNumber: number) => ({ classId, canonicalCode: code, canonicalName: name, sequenceNumber, educationStage: 'SECONDARY', isBoardClass: false, isPrePrimary: false });
  const programme = {
    programmeId: PROG, academicSessionId: SID, locationId: LOC, name: 'Science', code: 'SCI', kind: 'STREAM', classFromId: G11, classToId: G12, boardId: null,
    subjectRules: [{ subjectOfferingId: 'o-phy', subjectId: 's-phy', subjectCode: 'PHY', subjectName: 'Physics', requirement: 'REQUIRED', status: 'ACTIVE' }], choiceMin: null, choiceMax: null, status: 'ACTIVE',
  };
  const handlers = () => ({
    [`GET ${API}/academic-programmes`]: { data: [programme] },
    [`GET ${API}/classes`]: { data: [classMaster(G11, 'G11', 'Class 11', 14), classMaster(G12, 'G12', 'Class 12', 15)] },
    [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [{ ...schoolClass, classOfferingId: OFF, classId: G11, displayName: 'Class XI' }] },
    [`GET ${API}/class-offerings/${OFF}/subjects`]: {
      data: [
        { subjectOfferingId: 'o-phy', subjectName: 'Physics', subjectCode: 'PHY', status: 'ACTIVE' },
        { subjectOfferingId: 'o-bio', subjectName: 'Biology', subjectCode: 'BIO', status: 'ACTIVE' },
      ],
    },
    [`PATCH ${API}/academic-programmes/${PROG}`]: { data: programme },
  });

  it('opens a form with the saved values, keeps the code fixed, and saves the changes', async () => {
    const user = userEvent.setup();
    const mock = mockApi('SCHOOL_ADMIN', handlers());
    renderWithApp(<ProgrammesTab sessionId={SID} status="DRAFT" locationId={LOC} readOnly={false} />);

    await user.click(await screen.findByRole('button', { name: 'Edit Science' }));
    const dialog = await screen.findByRole('dialog', { name: /edit science/i });
    expect(within(dialog).getByLabelText(/^name/i)).toHaveValue('Science');
    expect(within(dialog).getByLabelText(/^code/i)).toBeDisabled();
    expect(await within(dialog).findByRole('combobox', { name: 'Requirement for Physics' })).toHaveTextContent(/required/i);

    await user.clear(within(dialog).getByLabelText(/^name/i));
    await user.type(within(dialog).getByLabelText(/^name/i), 'Science (Medical)');
    await pickOption(user, within(dialog).getByRole('combobox', { name: 'Requirement for Biology' }), /choice/i);
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(mock.callsTo(`/academic-programmes/${PROG}`, 'PATCH')).toHaveLength(1));
    expect(mock.callsTo(`/academic-programmes/${PROG}`, 'PATCH')[0]?.body).toEqual({
      name: 'Science (Medical)',
      kind: 'STREAM',
      classFromId: G11,
      classToId: G12,
      subjectRules: [
        { subjectOfferingId: 'o-phy', requirement: 'REQUIRED' },
        { subjectOfferingId: 'o-bio', requirement: 'CHOICE' },
      ],
      choiceMin: 1,
      choiceMax: 1,
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /edit science/i })).not.toBeInTheDocument());
  });

  it('shows the server’s reason inside the form and stays open', async () => {
    const user = userEvent.setup();
    mockApi('SCHOOL_ADMIN', { ...handlers(), [`PATCH ${API}/academic-programmes/${PROG}`]: { status: 400, error: { code: 'VALIDATION_FAILED', message: 'The last class cannot come before the first class.' } } });
    renderWithApp(<ProgrammesTab sessionId={SID} status="DRAFT" locationId={LOC} readOnly={false} />);
    await user.click(await screen.findByRole('button', { name: 'Edit Science' }));
    const dialog = await screen.findByRole('dialog', { name: /edit science/i });
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));
    expect(await within(dialog).findByText(/cannot come before the first class/i)).toBeInTheDocument();
  });

  it('lists a subject taught in both classes once, without a class tag, and its choice covers both classes', async () => {
    const user = userEvent.setup();
    const OFF12 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const mock = mockApi('SCHOOL_ADMIN', {
      ...handlers(),
      [`GET ${API}/academic-programmes`]: {
        data: [{ ...programme, subjectRules: [...programme.subjectRules, { ...programme.subjectRules[0], subjectOfferingId: 'o12-phy' }] }],
      },
      [`GET ${API}/academic-sessions/${SID}/class-offerings`]: {
        data: [{ ...schoolClass, classOfferingId: OFF, classId: G11, displayName: 'Class XI' }, { ...schoolClass, classOfferingId: OFF12, classId: G12, displayName: 'Class XII' }],
      },
      [`GET ${API}/class-offerings/${OFF12}/subjects`]: {
        data: [
          { subjectOfferingId: 'o12-phy', subjectId: 's-phy', subjectName: 'Physics', subjectCode: 'PHY', status: 'ACTIVE' },
          { subjectOfferingId: 'o12-bio', subjectId: 's-bio', subjectName: 'Biology', subjectCode: 'BIO', status: 'ACTIVE' },
        ],
      },
      [`GET ${API}/class-offerings/${OFF}/subjects`]: {
        data: [
          { subjectOfferingId: 'o-phy', subjectId: 's-phy', subjectName: 'Physics', subjectCode: 'PHY', status: 'ACTIVE' },
          { subjectOfferingId: 'o-bio', subjectId: 's-bio', subjectName: 'Biology', subjectCode: 'BIO', status: 'ACTIVE' },
        ],
      },
    });
    renderWithApp(<ProgrammesTab sessionId={SID} status="DRAFT" locationId={LOC} readOnly={false} />);

    // The card names Physics once, though the programme keeps a rule for each class.
    const card = within(await screen.findByRole('list', { name: 'Programmes' }));
    expect(card.getByText('Physics')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit Science' }));
    const dialog = await screen.findByRole('dialog', { name: /edit science/i });
    await waitFor(() => expect(within(dialog).getAllByRole('combobox', { name: /^requirement for/i })).toHaveLength(2));
    expect(within(dialog).getByRole('combobox', { name: 'Requirement for Physics' })).toHaveTextContent(/required/i);
    expect(within(dialog).queryByText(/class xi/i)).not.toBeInTheDocument();

    await pickOption(user, within(dialog).getByRole('combobox', { name: 'Requirement for Biology' }), /choice/i);
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(mock.callsTo(`/academic-programmes/${PROG}`, 'PATCH')).toHaveLength(1));
    expect(mock.callsTo(`/academic-programmes/${PROG}`, 'PATCH')[0]?.body).toMatchObject({
      subjectRules: [
        { subjectOfferingId: 'o-phy', requirement: 'REQUIRED' },
        { subjectOfferingId: 'o12-phy', requirement: 'REQUIRED' },
        { subjectOfferingId: 'o-bio', requirement: 'CHOICE' },
        { subjectOfferingId: 'o12-bio', requirement: 'CHOICE' },
      ],
      choiceMin: 1,
      choiceMax: 1,
    });
  });

  it('read-only sessions have no edit button', async () => {
    mockApi('SCHOOL_ADMIN', handlers());
    renderWithApp(<ProgrammesTab sessionId={SID} status="CLOSED" locationId={LOC} readOnly />);
    expect(await screen.findByText('Science')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Science' })).not.toBeInTheDocument();
  });
});

describe('sections follow a programme (AS-10)', () => {
  const PROG = '99999999-9999-4999-8999-999999999999';
  const secA = 'a0000000-0000-4000-8000-00000000000a';
  const secB = 'b0000000-0000-4000-8000-00000000000b';
  const section = (id: string, code: string, programmeId: string | null = null) => ({ sectionOfferingId: id, classOfferingId: GO, academicSessionId: SID, locationId: LOC, sectionCode: code, displayName: code, capacity: null, sequenceOrder: 1, programmeId, status: 'ACTIVE' });
  const master = (classId: string, code: string, sequenceNumber: number) => ({ classId, canonicalCode: code, canonicalName: code, sequenceNumber, educationStage: 'SECONDARY', isBoardClass: false, isPrePrimary: false });
  const programme = (overrides: Record<string, unknown> = {}) => ({
    programmeId: PROG, academicSessionId: SID, locationId: LOC, name: 'Science', code: 'SCI', kind: 'STREAM', classFromId: 'g8', classToId: 'g9', boardId: null, choiceMin: null, choiceMax: null, status: 'ACTIVE',
    subjectRules: [{ subjectOfferingId: 'o-phy', subjectId: 's-phy', subjectCode: 'PHY', subjectName: 'Physics', requirement: 'REQUIRED', status: 'ACTIVE' }], ...overrides,
  });
  const subject = (id: string, name: string) => ({ subjectOfferingId: id, classOfferingId: GO, academicSessionId: SID, locationId: LOC, subjectId: `s-${id}`, subjectCode: name.slice(0, 3).toUpperCase(), subjectName: name, category: 'OTHER', offeringType: 'MANDATORY', boardSubjectDefinitionId: null, boardSubjectCode: null, boardSubjectName: null, sectionOfferingIds: null, status: 'ACTIVE' });

  const classesHandlers = (programmes: unknown[]) => ({
    [`GET ${API}/academic-sessions/${SID}/class-offerings`]: { data: [schoolClass] },
    [`GET ${API}/classes`]: { data: [master('g8', 'G08', 10), master('g9', 'G09', 11), master('g1', 'G01', 1)] },
    [`GET ${API}/academic-programmes`]: { data: programmes },
    [`GET ${API}/class-offerings/${GO}/sections`]: { data: [section(secA, 'A', PROG), section(secB, 'B')] },
    [`PATCH ${API}/sections/${secB}`]: { data: section(secB, 'B', PROG) },
  });

  it('each section can pick a programme that covers its class, and shows the one it follows', async () => {
    const user = userEvent.setup();
    const mock = mockApi('SCHOOL_ADMIN', classesHandlers([programme(), programme({ programmeId: 'other', name: 'Primary Mix', code: 'PM', classFromId: 'g1', classToId: 'g1' })]));
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);
    await user.click(await screen.findByRole('button', { name: /show sections of class viii/i }));

    expect(await screen.findByRole('combobox', { name: 'Programme for section A' })).toHaveTextContent('Science');
    expect(screen.getByRole('combobox', { name: 'Programme for section B' })).toHaveTextContent('No programme');
    await user.click(screen.getByRole('combobox', { name: 'Programme for section B' }));
    expect(screen.queryByRole('option', { name: /primary mix/i })).not.toBeInTheDocument(); // covers Class 1 only
    await user.click(await screen.findByRole('option', { name: /science/i }));

    await waitFor(() => expect(mock.callsTo(`/sections/${secB}`, 'PATCH')).toHaveLength(1));
    expect(mock.callsTo(`/sections/${secB}`, 'PATCH')[0]?.body).toEqual({ programmeId: PROG });
  });

  it('with no programme covering the class, the section row stays as it was', async () => {
    mockApi('SCHOOL_ADMIN', { ...classesHandlers([]), [`GET ${API}/class-offerings/${GO}/sections`]: { data: [section(secA, 'A'), section(secB, 'B')] } });
    renderWithApp(<ClassesTab sessionId={SID} locationId={LOC} readOnly={false} status="DRAFT" />);
    await userEvent.click(await screen.findByRole('button', { name: /show sections of class viii/i }));
    expect(await screen.findByText('VIII-A')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /programme for section/i })).not.toBeInTheDocument();
  });

  it('in the subjects grid, “Use its subjects” ticks only that programme’s subjects for the section', async () => {
    const user = userEvent.setup();
    const mock = mockApi('SCHOOL_ADMIN', {
      [`GET ${API}/class-offerings/${GO}/sections`]: { data: [section(secA, 'A', PROG), section(secB, 'B')] },
      [`GET ${API}/class-offerings/${GO}/subjects`]: { data: [subject('o-eng', 'English'), subject('o-phy', 'Physics'), subject('o-acc', 'Accountancy')] },
      [`GET ${API}/academic-programmes`]: { data: [programme()] },
      [`PUT ${API}/class-offerings/${GO}/subject-sections`]: { data: [] },
    });
    renderWithApp(<SectionSubjectsDialog classOfferingId={GO} sessionId={SID} locationId={LOC} className="Class VIII" onClose={vi.fn()} />);
    await screen.findByRole('table', { name: /subjects by section/i }); // the dialog is replaced once the data arrives
    const dialog = screen.getByRole('dialog', { name: /subjects by section/i });
    await within(dialog).findByText('Science');
    expect(within(dialog).queryByRole('button', { name: /for section b/i })).not.toBeInTheDocument(); // B follows nothing

    await user.click(within(dialog).getByRole('button', { name: 'Use Science subjects for Section A' }));
    expect(within(dialog).getByRole('checkbox', { name: 'Physics in Section A' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'English in Section A' })).not.toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Accountancy in Section A' })).not.toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'English in Section B' })).toBeChecked(); // the other section is untouched

    await user.click(within(dialog).getByRole('button', { name: /save subjects by section/i }));
    await waitFor(() => expect(mock.callsTo('/subject-sections', 'PUT')).toHaveLength(1));
    expect(mock.callsTo('/subject-sections', 'PUT')[0]?.body).toEqual({
      enabled: true,
      assignments: [
        { subjectOfferingId: 'o-eng', sectionOfferingIds: [secB] },
        { subjectOfferingId: 'o-phy', sectionOfferingIds: null },
        { subjectOfferingId: 'o-acc', sectionOfferingIds: [secB] },
      ],
    });
  });
});
