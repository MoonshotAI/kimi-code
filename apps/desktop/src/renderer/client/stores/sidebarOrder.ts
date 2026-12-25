import { ref } from 'vue';
import { defineStore } from 'pinia';
import { moveInOrder, safeGetJson, safeSetJson, type DropPosition } from '../../core/lib';
import { clientPinia } from './pinia';

export const SIDEBAR_ORDER_STORAGE_KEY = 'kimi-web.sidebar-order';

export const PROJECT_ORDERS = ['recent', 'waiting', 'name', 'created', 'manual'] as const;
export type ProjectOrder = (typeof PROJECT_ORDERS)[number];
export type ProjectPageOrder = Exclude<ProjectOrder, 'manual'>;
export type WorkspaceExtraOrder = Exclude<ProjectOrder, 'manual' | 'recent'>;
export type SidebarOrderList = 'projects' | 'sessions';

const MANUAL_KEPT = 2000;

export interface SortableProject {
  readonly id: string;
  readonly name: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly lastActivityAt?: string;
  readonly threadCounts?: { readonly waitingOnYou: number };
  readonly waiting?: number;
  readonly finished?: number;
}

function timeOf(iso: string | undefined): number {
  const at = iso === undefined ? Number.NaN : Date.parse(iso);
  return Number.isNaN(at) ? 0 : at;
}

const collators = new Map<string, Intl.Collator>();
function collatorOf(locale: string | undefined): Intl.Collator {
  const key = locale ?? '';
  let found = collators.get(key);
  if (found === undefined) {
    found = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    collators.set(key, found);
  }
  return found;
}

function manually<T extends SortableProject>(recent: readonly T[], manualIds: readonly string[]): T[] {
  const place = new Map(manualIds.map((id, index) => [id, index]));
  const placed = recent.filter((item) => place.has(item.id)).toSorted((a, b) => place.get(a.id)! - place.get(b.id)!);
  const newest = Math.max(0, ...placed.map((item) => timeOf(item.createdAt)));
  const others = recent.filter((item) => !place.has(item.id));
  return [
    ...others.filter((item) => timeOf(item.createdAt) > newest),
    ...placed,
    ...others.filter((item) => timeOf(item.createdAt) <= newest),
  ];
}

export function sortProjects<T extends SortableProject>(
  list: readonly T[],
  order: ProjectOrder,
  manualIds: readonly string[] = [],
  locale?: string,
): T[] {
  const activity = new Map(list.map((item) => [item.id, timeOf(item.lastActivityAt ?? item.updatedAt)]));
  const recent = list.toSorted((a, b) => activity.get(b.id)! - activity.get(a.id)!);
  switch (order) {
    case 'recent':
      return recent;
    case 'waiting': {
      const rank = (item: T): number =>
        (item.waiting ?? item.threadCounts?.waitingOnYou ?? 0) > 0 ? 0 : (item.finished ?? 0) > 0 ? 1 : 2;
      return recent.toSorted((a, b) => rank(a) - rank(b));
    }
    case 'name': {
      const { compare } = collatorOf(locale);
      return recent.toSorted((a, b) => compare(a.name, b.name));
    }
    case 'created':
      return recent.toSorted((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
    case 'manual':
      return manually(recent, manualIds);
  }
}

interface StoredOrder {
  projects?: ProjectOrder;
  sessions?: ProjectOrder;
  page?: ProjectPageOrder;
  workspaces?: WorkspaceExtraOrder;
  projectIds?: string[];
  sessionIds?: string[];
  hintDismissed?: boolean;
  projectsCollapsed?: boolean;
}

function orderOf(value: unknown): ProjectOrder | undefined {
  return PROJECT_ORDERS.find((order) => order === value);
}

function idsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

export const useSidebarOrderStore = defineStore('kimi.sidebarOrder', () => {
  const projectOrder = ref<ProjectOrder>('recent');
  const sessionOrder = ref<ProjectOrder>('recent');
  const pageOrder = ref<ProjectPageOrder>('recent');
  const workspaceOrder = ref<WorkspaceExtraOrder>();
  const projectIds = ref<string[]>([]);
  const sessionIds = ref<string[]>([]);
  const projectsHintDismissed = ref(false);
  const projectsCollapsed = ref(false);

  function reloadOrder(): void {
    const stored = safeGetJson<StoredOrder>(SIDEBAR_ORDER_STORAGE_KEY) ?? {};
    const page = orderOf(stored.page);
    const workspaces = orderOf(stored.workspaces);
    projectOrder.value = orderOf(stored.projects) ?? 'recent';
    sessionOrder.value = orderOf(stored.sessions) ?? 'recent';
    pageOrder.value = page === undefined || page === 'manual' ? 'recent' : page;
    workspaceOrder.value = workspaces === 'manual' || workspaces === 'recent' ? undefined : workspaces;
    projectIds.value = idsOf(stored.projectIds);
    sessionIds.value = idsOf(stored.sessionIds);
    projectsHintDismissed.value = stored.hintDismissed === true;
    projectsCollapsed.value = stored.projectsCollapsed === true;
  }
  reloadOrder();

  function save(): void {
    const stored: StoredOrder = {
      projects: projectOrder.value,
      sessions: sessionOrder.value,
      page: pageOrder.value,
      workspaces: workspaceOrder.value,
      projectIds: projectIds.value,
      sessionIds: sessionIds.value,
      hintDismissed: projectsHintDismissed.value,
      projectsCollapsed: projectsCollapsed.value,
    };
    safeSetJson(SIDEBAR_ORDER_STORAGE_KEY, stored);
  }

  function setIds(list: SidebarOrderList, shownIds: readonly string[]): void {
    const ids = list === 'projects' ? projectIds : sessionIds;
    const shown = new Set(shownIds);
    ids.value = [...shownIds, ...ids.value.filter((id) => !shown.has(id))].slice(0, MANUAL_KEPT);
  }

  function setOrder(list: SidebarOrderList, order: ProjectOrder, shownIds: readonly string[] = []): void {
    (list === 'projects' ? projectOrder : sessionOrder).value = order;
    if (order === 'manual') setIds(list, shownIds);
    save();
  }

  function setPageOrder(order: ProjectPageOrder): void {
    pageOrder.value = order;
    save();
  }

  function setWorkspaceOrder(order: WorkspaceExtraOrder | undefined): void {
    workspaceOrder.value = order;
    save();
  }

  function dismissProjectsHint(): void {
    projectsHintDismissed.value = true;
    save();
  }

  function setProjectsCollapsed(collapsed: boolean): void {
    if (projectsCollapsed.value === collapsed) return;
    projectsCollapsed.value = collapsed;
    save();
  }

  function move(
    list: SidebarOrderList,
    shownIds: readonly string[],
    id: string,
    targetId: string,
    position: DropPosition,
  ): void {
    if (id === targetId || !shownIds.includes(id) || !shownIds.includes(targetId)) return;
    setOrder(list, 'manual', moveInOrder([...shownIds], id, targetId, position));
  }

  return {
    projectOrder,
    sessionOrder,
    pageOrder,
    workspaceOrder,
    projectIds,
    sessionIds,
    projectsHintDismissed,
    projectsCollapsed,
    dismissProjectsHint,
    setProjectsCollapsed,
    setOrder,
    setPageOrder,
    setWorkspaceOrder,
    move,
    reloadOrder,
  };
});

export function sidebarOrderStore() {
  return useSidebarOrderStore(clientPinia);
}
