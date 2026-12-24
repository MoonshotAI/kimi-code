import { ref } from 'vue';
import { safeGetJson, safeSetJson } from '@moonshot-ai/app-core/lib';

export const DETAILS_VIEW_KEY = 'kimi-web.project-details.v1';

export type FilesKind = 'files' | 'made';
export type FilesView = 'gallery' | 'list';
export type DetailsSectionName = 'instructions' | FilesKind | 'roles' | 'memory';

interface ProjectDetailsView {
  folded?: DetailsSectionName[];
  lists?: FilesKind[];
}

function read(): Record<string, ProjectDetailsView> {
  const stored = safeGetJson<unknown>(DETAILS_VIEW_KEY);
  return typeof stored === 'object' && stored !== null && !Array.isArray(stored)
    ? (stored as Record<string, ProjectDetailsView>)
    : {};
}

const views = ref(read());

export function reloadDetailsViews(): void {
  views.value = read();
}

function toggled<T>(list: readonly T[] | undefined, item: T, on: boolean): T[] {
  const others = (Array.isArray(list) ? list : []).filter((known) => known !== item);
  return on ? [...others, item] : others;
}

export function useDetailsView(projectId: () => string): {
  isFolded: (section: DetailsSectionName) => boolean;
  setFolded: (section: DetailsSectionName, folded: boolean) => void;
  viewOf: (kind: FilesKind) => FilesView;
  setView: (kind: FilesKind, view: FilesView) => void;
} {
  const has = <T>(list: readonly T[] | undefined, item: T): boolean => Array.isArray(list) && list.includes(item);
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
