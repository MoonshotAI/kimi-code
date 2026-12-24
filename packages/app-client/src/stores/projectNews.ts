import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppProjectSummary, AppProjectThread } from '@moonshot-ai/app-core/api';
import { clientPinia } from './pinia';

export interface ProjectNews {
  waiting: number;
  finished: number;
}

export const useProjectNewsStore = defineStore('kimi.projectNews', () => {
  const start = ref(Date.now());
  const seenByThread = ref<Record<string, number>>({});

  function seenAt(threadId: string): number {
    return seenByThread.value[threadId] ?? start.value;
  }

  function markSeen(threadId: string): void {
    seenByThread.value = { ...seenByThread.value, [threadId]: Date.now() };
  }

  function threadHasNews(thread: AppProjectThread): boolean {
    if (thread.status === 'waiting_on_you') return true;
    return thread.lastTurn !== undefined && Date.parse(thread.lastTurn.at) > seenAt(thread.id);
  }

  function projectNews(summary: AppProjectSummary): ProjectNews {
    const finished = new Set(
      (summary.recentFinishes ?? [])
        .filter((finish) => Date.parse(finish.at) > seenAt(finish.threadId))
        .map((finish) => finish.threadId),
    );
    return { waiting: summary.threadCounts?.waitingOnYou ?? 0, finished: finished.size };
  }

  return { seenAt, markSeen, threadHasNews, projectNews };
});

export function projectNewsStore() {
  return useProjectNewsStore(clientPinia);
}
