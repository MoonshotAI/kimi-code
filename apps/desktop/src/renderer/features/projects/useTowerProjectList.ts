import { computed, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '../../core/api';
import { basename, nativePath } from '../../core/lib';
import {
  projectNewsStore,
  projectsStore,
  sidebarOrderStore,
  sortProjects,
  type ProjectNews,
  type ProjectOrder,
  type ProjectPageOrder,
} from '../../client/stores';
import { projectActions } from '../../client/composables/projectActions';

const TOOLS_FROM = 4;
const CLOCK_MS = 30_000;

export const PROJECT_ORDER_LABELS: Record<ProjectPageOrder, string> = {
  recent: 'sidebar.sortRecent',
  waiting: 'sidebar.sortWaiting',
  name: 'sidebar.sortName',
  created: 'sidebar.sortCreated',
};

export type ProjectMenuKind = 'project' | 'folder-missing' | 'archived';

export function projectMenuKind(projects: readonly AppProjectSummary[], id: string): ProjectMenuKind {
  const project = projects.find((item) => item.id === id);
  if (project?.archivedAt !== undefined) return 'archived';
  return project?.folderMissing ? 'folder-missing' : 'project';
}

export function useTowerProjectList(active: () => boolean) {
  const { locale } = useI18n();
  const store = projectsStore();
  const news = projectNewsStore();
  const orders = sidebarOrderStore();

  const query = ref('');
  const archive = ref(false);
  const failed = ref(false);
  const now = ref(Date.now());
  let clock: ReturnType<typeof setInterval> | undefined;

  const needle = computed(() => query.value.trim().toLowerCase());
  const current = computed(() => store.projects.filter((project) => project.archivedAt === undefined));
  const archived = computed(() => store.projects.filter((project) => project.archivedAt !== undefined));
  const all = computed(() => (archive.value ? archived.value : current.value));
  const shown = computed(() => {
    if (!active()) return [];
    if (archive.value) {
      return withNews(matching(archived.value)).toSorted((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''));
    }
    return sortProjects(withNews(matching(current.value)), orders.pageOrder, [], locale.value);
  });
  const archivedMatches = computed(() => (archive.value ? 0 : matching(archived.value).length));
  const hasTools = computed(() => all.value.length >= TOOLS_FROM || query.value !== '');

  function matching(list: AppProjectSummary[]): AppProjectSummary[] {
    if (needle.value === '') return list;
    return list.filter((project) =>
      [project.name, project.description, basename(nativePath(project.workspacePath ?? ''))]
        .some((text) => text.toLowerCase().includes(needle.value)));
  }

  function withNews(list: AppProjectSummary[]): (AppProjectSummary & ProjectNews)[] {
    return list.map((project) => ({ ...project, ...news.projectNews(project) }));
  }

  async function load(): Promise<void> {
    failed.value = false;
    try {
      await projectActions().loadProjects({ background: true });
    } catch {
      failed.value = true;
    }
  }

  watch(active, (on) => {
    clearInterval(clock);
    if (!on) return;
    now.value = Date.now();
    clock = setInterval(() => { now.value = Date.now(); }, CLOCK_MS);
    if (!store.listLoaded) void load();
  }, { immediate: true });
  onScopeDispose(() => clearInterval(clock));

  watch(() => archive.value && archived.value.length === 0 && query.value === '', (left) => {
    if (left) archive.value = false;
  });

  function show(page: 'all' | 'archive'): void {
    archive.value = page === 'archive';
  }

  function menuKind(id: string): ProjectMenuKind {
    return projectMenuKind(store.projects, id);
  }

  function chooseOrder(order: ProjectOrder): void {
    if (order !== 'manual') orders.setPageOrder(order);
  }

  return {
    store,
    orders,
    query,
    needle,
    archive,
    failed,
    now,
    current,
    all,
    shown,
    archivedMatches,
    hasTools,
    load,
    show,
    menuKind,
    chooseOrder,
  };
}
