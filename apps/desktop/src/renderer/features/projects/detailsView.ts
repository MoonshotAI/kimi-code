import { ref } from 'vue';
import { safeGetJson, safeSetJson } from '../../core/lib';

export const DETAILS_VIEW_KEY = 'kimi-web.project-details.v1';

export type FilesKind = 'files' | 'made';
export type FilesView = 'gallery' | 'list';
export type DetailsSectionName = 'not-in-main' | 'instructions' | FilesKind | 'roles' | 'memory';

interface ProjectDetailsView {
  folded?: DetailsSectionName[];
  lists?: FilesKind[];
}

const SECTIONS: readonly DetailsSectionName[] = ['not-in-main', 'instructions', 'files', 'made', 'roles', 'memory'];
const KINDS: readonly FilesKind[] = ['files', 'made'];

function known<T extends string>(value: unknown, names: readonly T[]): T[] {
  return Array.isArray(value) ? names.filter((name) => value.includes(name)) : [];
}

function read(): Record<string, ProjectDetailsView> {
  const stored = safeGetJson<Record<string, Partial<Record<keyof ProjectDetailsView, unknown>> | null> | null>(DETAILS_VIEW_KEY);
  if (typeof stored !== 'object' || stored === null) return {};
  return Object.fromEntries(
    Object.entries(stored).map(([id, view]) => [id, { folded: known(view?.folded, SECTIONS), lists: known(view?.lists, KINDS) }]),
  );
}

const views = ref(read());

export function reloadDetailsViews(): void {
  views.value = read();
}

function toggled<T>(list: readonly T[] | undefined, item: T, on: boolean): T[] {
  const others = (list ?? []).filter((known) => known !== item);
  return on ? [...others, item] : others;
}

export function useDetailsView(projectId: () => string): {
  isFolded: (section: DetailsSectionName) => boolean;
  setFolded: (section: DetailsSectionName, folded: boolean) => void;
  viewOf: (kind: FilesKind) => FilesView;
  setView: (kind: FilesKind, view: FilesView) => void;
} {
  const has = <T>(list: readonly T[] | undefined, item: T): boolean => list?.includes(item) === true;
  const mine = (): ProjectDetailsView => views.value[projectId()] ?? {};

  function save(change: ProjectDetailsView): void {
    const stored = read();
    const next = { ...stored[projectId()], ...change };
    const { [projectId()]: _old, ...others } = stored;
    const plain = (next.folded ?? []).length === 0 && (next.lists ?? []).length === 0;
    views.value = plain ? others : { ...others, [projectId()]: next };
    safeSetJson(DETAILS_VIEW_KEY, views.value);
  }

  return {
    isFolded: (section) => has(mine().folded, section),
    setFolded: (section, folded) => save({ folded: toggled(mine().folded, section, folded) }),
    viewOf: (kind) => (has(mine().lists, kind) ? 'list' : 'gallery'),
    setView: (kind, view) => save({ lists: toggled(mine().lists, kind, view === 'list') }),
  };
}
