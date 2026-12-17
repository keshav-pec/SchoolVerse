import type { TimetableVersionDTO } from '@shared';

/**
 * A plan can have several drafts. "The draft being worked on" is the one opened last on this device, else the one changed last. The
 * Schedule, Needs Attention and the sidebar number all ask here, so they always mean the same draft.
 */

const KEY = 'sv.timetable.draft';

export const isDraft = (v: Pick<TimetableVersionDTO, 'status'>) => v.status === 'DRAFT' || v.status === 'READY';

/** The drafts, the one changed last first. */
export const draftsOf = (versions: TimetableVersionDTO[]) => versions.filter(isDraft).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.versionNumber - a.versionNumber);

function remembered(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

/** Remembered per campus and year (`yearKey`: its first plan). */
export function rememberDraft(yearKey: string, versionId: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...remembered(), [yearKey]: versionId }));
  } catch {
    // Private window: the draft changed last is used instead.
  }
}

/** `asked` is the version in the address. It wins when it is a draft that can still be opened. */
export function workingDraft(versions: TimetableVersionDTO[], asked?: string | null): TimetableVersionDTO | undefined {
  const drafts = draftsOf(versions);
  const last = new Set(Object.values(remembered()));
  return drafts.find((v) => v.versionId === asked) ?? drafts.find((v) => last.has(v.versionId)) ?? drafts[0];
}

/** The timetable the school follows now, else the next one to start. */
export const publishedOf = (versions: TimetableVersionDTO[]) => versions.find((v) => v.phase === 'ACTIVE') ?? versions.find((v) => v.phase === 'UPCOMING');

export const scheduleUrl = (versionId: string, more: Record<string, string> = {}) => `/timetable/schedule?${new URLSearchParams({ version: versionId, ...more }).toString()}`;
export const setupUrl = (versionId: string, tab: string, more: Record<string, string> = {}) => `/timetable/setup?${new URLSearchParams({ version: versionId, tab, ...more }).toString()}`;
/** A fix link from the server, kept on the version being looked at. Links to other modules are left as they are. */
export const onVersion = (path: string, versionId: string | undefined) => (versionId && path.startsWith('/timetable') ? `${path}${path.includes('?') ? '&' : '?'}version=${versionId}` : path);
export const attentionUrl = (versionId: string) => `/timetable/attention?version=${versionId}`;

/** "Draft · 12 lessons", beside a version's name in a dropdown. */
export function versionHint(v: TimetableVersionDTO): string {
  const what = isDraft(v) ? 'Draft' : v.phase === 'ACTIVE' ? 'In use' : v.phase === 'UPCOMING' ? 'Starts later' : 'Replaced';
  return `${what} · ${v.entryCount} ${v.entryCount === 1 ? 'lesson' : 'lessons'}`;
}
