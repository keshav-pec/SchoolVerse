import { useMemo, useState } from 'react';
import { Save } from 'lucide-react';
import { SUBJECT_OFFERING_TYPE_LABELS, type ProgrammeDTO, type SectionOfferingDTO, type SubjectOfferingDTO } from '@shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Modal } from '@/components/sv/modal';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { useAcademicMutation, useProgrammes, useSections, useSubjectOfferings } from './api';

/**
 * "Different subjects for different sections" — Class XI-A takes Medical subjects, XI-B Non-Medical, and so on.
 * A grid of subjects × sections: tick the sections that study each subject. Nothing is saved until Save.
 * A subject ticked in every section is stored as "all sections", so a section added later gets it automatically.
 */
export function SectionSubjectsDialog({ classOfferingId, sessionId, locationId, className, onClose }: { classOfferingId: string; sessionId: string; locationId: string; className: string; onClose: () => void }) {
  const sections = useSections(classOfferingId);
  const programmes = useProgrammes(sessionId, locationId);
  const offerings = useSubjectOfferings(classOfferingId);
  if (sections.isLoading || offerings.isLoading) {
    return (
      <Modal open onOpenChange={(o) => !o && onClose()} title="Subjects by section" description={className}>
        <Skeleton className="h-40" role="status" aria-label="Loading sections and subjects" />
      </Modal>
    );
  }
  if (sections.isError || offerings.isError) {
    return (
      <Modal open onOpenChange={(o) => !o && onClose()} title="Subjects by section" description={className}>
        <Alert tone="danger">{messageFor(sections.error ?? offerings.error)}</Alert>
      </Modal>
    );
  }
  return (
    <Grid
      classOfferingId={classOfferingId}
      className={className}
      sections={(sections.data ?? []).filter((s) => s.status === 'ACTIVE')}
      subjects={(offerings.data ?? []).filter((o) => o.status === 'ACTIVE')}
      programmes={programmes.data ?? []}
      onClose={onClose}
    />
  );
}

function Grid({ classOfferingId, className, sections, subjects, programmes, onClose }: { classOfferingId: string; className: string; sections: SectionOfferingDTO[]; subjects: SubjectOfferingDTO[]; programmes: ProgrammeDTO[]; onClose: () => void }) {
  const allIds = useMemo(() => sections.map((s) => s.sectionOfferingId), [sections]);
  // subjectOfferingId → the sections ticked. A subject with no list yet starts in every section.
  const [ticked, setTicked] = useState<Record<string, Set<string>>>(() =>
    Object.fromEntries(subjects.map((o) => [o.subjectOfferingId, new Set(o.sectionOfferingIds ? o.sectionOfferingIds.filter((id) => allIds.includes(id)) : allIds)])),
  );
  const [error, setError] = useState<string | null>(null);

  const save = useAcademicMutation(
    (_: void) =>
      api.put<SubjectOfferingDTO[]>(`/class-offerings/${classOfferingId}/subject-sections`, {
        enabled: true,
        assignments: subjects.map((o) => {
          const set = ticked[o.subjectOfferingId]!;
          return { subjectOfferingId: o.subjectOfferingId, sectionOfferingIds: allIds.every((id) => set.has(id)) ? null : allIds.filter((id) => set.has(id)) };
        }),
      }),
    { quiet: true, success: 'Subjects saved for each section.' },
  );

  const toggle = (subjectId: string, sectionId: string) =>
    setTicked((cur) => {
      const next = new Set(cur[subjectId]);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return { ...cur, [subjectId]: next };
    });
  const setAll = (subjectId: string, on: boolean) => setTicked((cur) => ({ ...cur, [subjectId]: new Set(on ? allIds : []) }));

  // A section that follows a programme can take exactly that programme's subjects in one click.
  const programmeSubjects = (section: SectionOfferingDTO) => {
    const programme = programmes.find((p) => p.programmeId === section.programmeId);
    if (!programme) return null;
    const ids = new Set(programme.subjectRules.map((r) => r.subjectOfferingId));
    const mine = subjects.filter((o) => ids.has(o.subjectOfferingId));
    return { programme, mine };
  };
  const applyProgramme = (section: SectionOfferingDTO) => {
    const found = programmeSubjects(section);
    if (!found) return;
    const wanted = new Set(found.mine.map((o) => o.subjectOfferingId));
    setTicked((cur) =>
      Object.fromEntries(
        subjects.map((o) => {
          const next = new Set(cur[o.subjectOfferingId]);
          if (wanted.has(o.subjectOfferingId)) next.add(section.sectionOfferingId);
          else next.delete(section.sectionOfferingId);
          return [o.subjectOfferingId, next];
        }),
      ),
    );
  };

  const missing = subjects.filter((o) => ticked[o.subjectOfferingId]!.size === 0);
  const countFor = (sectionId: string) => subjects.filter((o) => ticked[o.subjectOfferingId]!.has(sectionId)).length;

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-3xl"
      title="Subjects by section"
      description={`${className}: tick the sections that study each subject. A subject ticked in every section is a common subject, like English.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={subjects.length === 0 || missing.length > 0}
            loading={save.isPending}
            loadingText="Saving…"
            onClick={async () => {
              setError(null);
              try {
                await save.mutateAsync();
                onClose();
              } catch (err) {
                setError(messageFor(err));
              }
            }}
          >
            <Save /> Save Subjects By Section
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {subjects.length === 0 ? (
          <Alert tone="info">This class has no subjects yet. Add its subjects first, then come back to give them to sections.</Alert>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[480px] text-sm" aria-label={`Subjects by section for ${className}`}>
              <thead>
                <tr className="border-b border-line bg-ink/[0.03] text-left">
                  <th scope="col" className="px-3 py-2 font-semibold">Subject</th>
                  {sections.map((s) => (
                    <th key={s.sectionOfferingId} scope="col" className="px-3 py-2 text-center font-semibold">
                      Section {s.sectionCode}
                      <span className="block text-xs font-normal text-muted">{countFor(s.sectionOfferingId)} subject{countFor(s.sectionOfferingId) === 1 ? '' : 's'}</span>
                      {(() => {
                        const found = programmeSubjects(s);
                        if (!found) return null;
                        return (
                          <>
                            <span className="block text-xs font-semibold text-brand">{found.programme.name}</span>
                            {found.mine.length > 0 && (
                              <button type="button" className="mt-0.5 text-xs font-semibold text-brand underline" aria-label={`Use ${found.programme.name} subjects for Section ${s.sectionCode}`} onClick={() => applyProgramme(s)}>
                                Use its subjects
                              </button>
                            )}
                          </>
                        );
                      })()}
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2 text-center font-semibold">All</th>
                </tr>
              </thead>
              <tbody>
                {subjects.map((o) => {
                  const set = ticked[o.subjectOfferingId]!;
                  const all = allIds.every((id) => set.has(id));
                  return (
                    <tr key={o.subjectOfferingId} className="border-b border-line last:border-0">
                      <th scope="row" className="px-3 py-2 text-left font-normal">
                        <span className="font-semibold">{o.subjectName}</span>
                        <span className="block text-xs text-muted">{SUBJECT_OFFERING_TYPE_LABELS[o.offeringType]}</span>
                      </th>
                      {sections.map((s) => (
                        <td key={s.sectionOfferingId} className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            className="size-4 accent-[var(--color-brand)]"
                            aria-label={`${o.subjectName} in Section ${s.sectionCode}`}
                            checked={set.has(s.sectionOfferingId)}
                            onChange={() => toggle(o.subjectOfferingId, s.sectionOfferingId)}
                          />
                        </td>
                      ))}
                      <td className="px-3 py-2 text-center">
                        <input
                          type="checkbox"
                          className="size-4 accent-[var(--color-brand)]"
                          aria-label={`${o.subjectName} in every section`}
                          checked={all}
                          onChange={() => setAll(o.subjectOfferingId, !all)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {missing.length > 0 && (
          <Alert tone="warning">
            Choose at least one section for {missing.map((o) => o.subjectName).join(', ')}. To stop teaching a subject, remove it on the Subjects tab.
          </Alert>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
}
