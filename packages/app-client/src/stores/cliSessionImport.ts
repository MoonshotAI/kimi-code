import { computed, ref } from 'vue';
import { defineStore } from 'pinia';

import type { AppImportableCliSession, BatchSessionResponse } from '@moonshot-ai/app-core/api';
import { hasDesktopBridge, isDesktop } from '@moonshot-ai/app-core/lib';

import { getClientApi } from '../client/api';
import { clientPinia } from './pinia';

export const useCliSessionImportStore = defineStore('kimi.cliSessionImport', () => {
  const hasHiddenCliSessions = ref(false);
  const candidateCount = ref(0);
  const items = ref<AppImportableCliSession[]>([]);
  const dialogOpen = ref(false);
  const loading = ref(false);
  const importing = ref(false);
  let listRequestSeq = 0;
  let summaryTimer: ReturnType<typeof setTimeout> | undefined;

  const desktopApp = computed(() => isDesktop || hasDesktopBridge());

  async function refreshSummary(): Promise<void> {
    if (!desktopApp.value) return;
    try {
      const [marker, summary] = await Promise.all([
        getClientApi().getHiddenCliSessionsStatus(),
        getClientApi().listImportableCliSessions({ summaryOnly: true }),
      ]);
      hasHiddenCliSessions.value = marker.hasHiddenCliSessions;
      candidateCount.value = summary.count;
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

  async function openDialog(): Promise<void> {
    if (!desktopApp.value) return;
    const seq = ++listRequestSeq;
    dialogOpen.value = true;
    loading.value = true;
    try {
      const data = await getClientApi().listImportableCliSessions();
      if (seq !== listRequestSeq) return;
      items.value = data.items;
      candidateCount.value = data.count;
      if (data.count > 0) hasHiddenCliSessions.value = true;
    } finally {
      if (seq === listRequestSeq) loading.value = false;
    }
  }

  function closeDialog(): void {
    if (importing.value) return;
    listRequestSeq += 1;
    dialogOpen.value = false;
    loading.value = false;
  }

  async function importSessions(ids: string[]): Promise<BatchSessionResponse> {
    if (ids.length === 0 || importing.value) {
      return { results: [], succeeded: 0, failed: 0 };
    }
    importing.value = true;
    try {
      const result = await getClientApi().importCliSessions(ids);
      const succeededIds = new Set(
        result.results.filter((item) => item.ok).map((item) => item.id),
      );
      items.value = items.value.filter((item) => !succeededIds.has(item.id));
      candidateCount.value = Math.max(0, candidateCount.value - succeededIds.size);
      if (succeededIds.size > 0) {
        hasHiddenCliSessions.value = true;
        listRequestSeq += 1;
        dialogOpen.value = false;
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
    listRequestSeq += 1;
    hasHiddenCliSessions.value = false;
    candidateCount.value = 0;
    items.value = [];
    dialogOpen.value = false;
    loading.value = false;
    importing.value = false;
  }

  return {
    desktopApp,
    hasHiddenCliSessions,
    candidateCount,
    items,
    dialogOpen,
    loading,
    importing,
    refreshSummary,
    scheduleSummaryRefresh,
    openDialog,
    closeDialog,
    importSessions,
    reset,
  };
});

export function cliSessionImportStore() {
  return useCliSessionImportStore(clientPinia);
}
