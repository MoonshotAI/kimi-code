import { computed, ref } from 'vue';
import { defineStore } from 'pinia';

import type {
  AppClientKind,
  AppImportableSessionGroup,
  AppVisibilityClientKind,
  BatchSessionResponse,
} from '@moonshot-ai/app-core/api';
import { hasDesktopBridge, isDesktop, parseSessionIdOrLink } from '@moonshot-ai/app-core/lib';

import { getClientApi } from '../client/api';
import { clientPinia } from './pinia';

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 200;
const IMPORT_TARGET: AppVisibilityClientKind = 'desktop';
const IMPORT_CLIENT_KINDS: AppClientKind[] = ['cli'];

interface CandidateQuery {
  readonly q?: string;
  readonly sessionId?: string;
}

function queryOfInput(raw: string): CandidateQuery {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return {};
  if (trimmed.includes('://') || trimmed.startsWith('/sessions/')) {
    const id = parseSessionIdOrLink(trimmed);
    return id === undefined ? { q: trimmed } : { sessionId: id };
  }
  return { q: trimmed };
}

export const useCliSessionImportStore = defineStore('kimi.cliSessionImport', () => {
  const hasHiddenCliSessions = ref(false);
  const candidateCount = ref(0);
  const groups = ref<AppImportableSessionGroup[]>([]);
  const nextCursor = ref<string | undefined>(undefined);
  const dialogOpen = ref(false);
  const loading = ref(false);
  const loadingMore = ref(false);
  const loadError = ref(false);
  const loadMoreError = ref(false);
  const importing = ref(false);
  let listRequestSeq = 0;
  let summaryTimer: ReturnType<typeof setTimeout> | undefined;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let activeQuery: CandidateQuery = {};
  let lastSearchInput = '';

  const desktopApp = computed(() => isDesktop || hasDesktopBridge());

  async function refreshSummary(): Promise<void> {
    if (!desktopApp.value) return;
    try {
      const hint = await getClientApi().getSessionImportHint(IMPORT_TARGET);
      hasHiddenCliSessions.value = hint.clientKinds.includes('cli');
    } catch {}
  }

  function scheduleSummaryRefresh(): void {
    if (!desktopApp.value) return;
    if (summaryTimer !== undefined) clearTimeout(summaryTimer);
    summaryTimer = setTimeout(() => {
      summaryTimer = undefined;
      void refreshSummary();
    }, 500);
  }

  async function fetchFirstPage(query: CandidateQuery): Promise<void> {
    const seq = ++listRequestSeq;
    activeQuery = query;
    loading.value = true;
    loadError.value = false;
    loadMoreError.value = false;
    try {
      const data = await getClientApi().listImportableSessions({
        target: IMPORT_TARGET,
        clientKinds: IMPORT_CLIENT_KINDS,
        ...query,
        limit: PAGE_SIZE,
      });
      if (seq !== listRequestSeq) return;
      groups.value = data.groups;
      candidateCount.value = data.total;
      nextCursor.value = data.nextCursor;
      if (data.total > 0) hasHiddenCliSessions.value = true;
    } catch {
      if (seq === listRequestSeq) loadError.value = true;
    } finally {
      if (seq === listRequestSeq) loading.value = false;
    }
  }

  async function openDialog(): Promise<void> {
    if (!desktopApp.value) return;
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = undefined;
    lastSearchInput = '';
    groups.value = [];
    nextCursor.value = undefined;
    dialogOpen.value = true;
    await fetchFirstPage({});
  }

  function search(raw: string): void {
    if (!dialogOpen.value || raw.trim() === lastSearchInput) return;
    lastSearchInput = raw.trim();
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    const query = queryOfInput(raw);
    loading.value = true;
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      void fetchFirstPage(query);
    }, SEARCH_DEBOUNCE_MS);
  }

  async function loadMore(): Promise<void> {
    const cursor = nextCursor.value;
    if (cursor === undefined || loading.value || loadingMore.value || importing.value) return;
    const seq = listRequestSeq;
    loadingMore.value = true;
    loadMoreError.value = false;
    try {
      const data = await getClientApi().listImportableSessions({
        target: IMPORT_TARGET,
        clientKinds: IMPORT_CLIENT_KINDS,
        ...activeQuery,
        limit: PAGE_SIZE,
        cursor,
      });
      if (seq !== listRequestSeq) return;
      const merged = groups.value.map((group) => ({ ...group, items: [...group.items] }));
      for (const incoming of data.groups) {
        const last = merged.at(-1);
        if (last !== undefined && last.key === incoming.key) {
          last.items.push(...incoming.items);
          last.total = incoming.total;
        } else {
          merged.push({ ...incoming, items: [...incoming.items] });
        }
      }
      groups.value = merged;
      candidateCount.value = data.total;
      nextCursor.value = data.nextCursor;
    } catch {
      if (seq === listRequestSeq) loadMoreError.value = true;
    } finally {
      if (seq === listRequestSeq) loadingMore.value = false;
    }
  }

  function closeDialog(): void {
    if (importing.value) return;
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = undefined;
    listRequestSeq += 1;
    dialogOpen.value = false;
    loading.value = false;
    loadingMore.value = false;
  }

  async function importSessions(ids: string[]): Promise<BatchSessionResponse> {
    if (ids.length === 0 || importing.value) {
      return { results: [], succeeded: 0, failed: 0 };
    }
    importing.value = true;
    try {
      const result = await getClientApi().importSessions(ids, IMPORT_TARGET);
      const succeededIds = new Set(
        result.results.filter((item) => item.ok).map((item) => item.id),
      );
      groups.value = groups.value
        .map((group) => ({
          ...group,
          items: group.items.filter((item) => !succeededIds.has(item.id)),
        }))
        .filter((group) => group.items.length > 0);
      candidateCount.value = Math.max(0, candidateCount.value - succeededIds.size);
      if (succeededIds.size > 0) {
        hasHiddenCliSessions.value = true;
        if (searchTimer !== undefined) clearTimeout(searchTimer);
        searchTimer = undefined;
        listRequestSeq += 1;
        dialogOpen.value = false;
        loading.value = false;
        loadingMore.value = false;
      }
      scheduleSummaryRefresh();
      return result;
    } finally {
      importing.value = false;
    }
  }

  function reset(): void {
    if (summaryTimer !== undefined) clearTimeout(summaryTimer);
    summaryTimer = undefined;
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = undefined;
    listRequestSeq += 1;
    activeQuery = {};
    lastSearchInput = '';
    hasHiddenCliSessions.value = false;
    candidateCount.value = 0;
    groups.value = [];
    nextCursor.value = undefined;
    dialogOpen.value = false;
    loading.value = false;
    loadingMore.value = false;
    loadError.value = false;
    loadMoreError.value = false;
    importing.value = false;
  }

  return {
    desktopApp,
    hasHiddenCliSessions,
    candidateCount,
    groups,
    nextCursor,
    dialogOpen,
    loading,
    loadingMore,
    loadError,
    loadMoreError,
    importing,
    refreshSummary,
    scheduleSummaryRefresh,
    openDialog,
    search,
    loadMore,
    closeDialog,
    importSessions,
    reset,
  };
});

export function cliSessionImportStore() {
  return useCliSessionImportStore(clientPinia);
}
