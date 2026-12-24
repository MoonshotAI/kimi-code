import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppProjectSummary } from '@moonshot-ai/app-core/api';
import { safeGetString, safeSetString } from '@moonshot-ai/app-core/lib';
import { clientPinia } from './pinia';
import { projectNewsStore } from './projectNews';

export type ProjectOrder = 'recent' | 'waiting' | 'name' | 'created' | 'manual';
export type ProjectPageOrder = Exclude<ProjectOrder, 'manual'>;

export const PROJECT_PAGE_ORDERS: readonly ProjectPageOrder[] = ['recent', 'waiting', 'name', 'created'];

const PAGE_ORDER_KEY = 'kimi-web.tower-projects-order';

const activityOf = (project: AppProjectSummary): string => project.lastActivityAt ?? project.updatedAt;
const newestFirst = (a: string, b: string): number => (a === b ? 0 : a < b ? 1 : -1);

export function sortProjects(
  list: readonly AppProjectSummary[],
  order: ProjectOrder,
  manualIds: readonly string[] = [],
): AppProjectSummary[] {
  const byRecent = (a: AppProjectSummary, b: AppProjectSummary): number => newestFirst(activityOf(a), activityOf(b));
  if (order === 'name') return list.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (order === 'created') return list.toSorted((a, b) => newestFirst(a.createdAt, b.createdAt));
  if (order === 'waiting') {
    const news = projectNewsStore();
    const fresh = new Set(list.filter((project) => {
      const { waiting, finished } = news.projectNews(project);
      return waiting + finished > 0;
    }));
    return list.toSorted((a, b) => Number(fresh.has(b)) - Number(fresh.has(a)) || byRecent(a, b));
  }
  if (order === 'manual') {
    const place = new Map(manualIds.map((id, index) => [id, index]));
    return list.toSorted((a, b) => (place.get(a.id) ?? -1) - (place.get(b.id) ?? -1) || byRecent(a, b));
  }
  return list.toSorted(byRecent);
}

function storedPageOrder(): ProjectPageOrder {
  const stored = safeGetString(PAGE_ORDER_KEY);
  return PROJECT_PAGE_ORDERS.find((order) => order === stored) ?? 'recent';
}

export const useSidebarOrderStore = defineStore('kimi.sidebarOrder', () => {
  const pageOrder = ref<ProjectPageOrder>(storedPageOrder());

  function setPageOrder(order: ProjectPageOrder): void {
    pageOrder.value = order;
    safeSetString(PAGE_ORDER_KEY, order);
  }

  return { pageOrder, setPageOrder };
});

export function sidebarOrderStore() {
  return useSidebarOrderStore(clientPinia);
}
