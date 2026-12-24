import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppProjectThread, AppThreadTurnEnd } from '@moonshot-ai/app-core/api';
import { safeGetJson, safeSetJson } from '@moonshot-ai/app-core/lib';
import { clientPinia } from './pinia';

export const PROJECT_NEWS_STORAGE_KEY = 'kimi-web.project-threads-seen';

const KEPT = 2000;
const FINISHED: ReadonlySet<AppThreadTurnEnd['outcome']> = new Set(['completed', 'failed', 'interrupted']);
const BUSY: ReadonlySet<AppProjectThread['status']> = new Set(['working', 'queued', 'waiting_on_you']);

export interface ProjectThreadFinish {
  threadId: string;
  at: string;
}

export interface ProjectNews {
  waiting: number;
  finished: number;
}

export interface ProjectNewsSource {
  readonly threadCounts?: { readonly waitingOnYou: number };
  readonly waiting?: number;
  readonly recentFinishes?: readonly ProjectThreadFinish[];
}

interface SeenState {
  since: number;
  seen: Record<string, number>;
}

function readSeen(): SeenState {
  const stored = safeGetJson<Partial<SeenState>>(PROJECT_NEWS_STORAGE_KEY);
  if (typeof stored?.since !== 'number' || !Number.isFinite(stored.since)) {
    const first = { since: Date.now(), seen: {} };
    safeSetJson(PROJECT_NEWS_STORAGE_KEY, first);
    return first;
  }
  const seen = Object.entries(stored.seen ?? {}).filter((entry) => typeof entry[1] === 'number');
  return { since: stored.since, seen: Object.fromEntries(seen) };
}

function trimmed({ since, seen }: SeenState): SeenState {
  const entries = Object.entries(seen).filter(([, at]) => at > since);
  if (entries.length <= KEPT) return { since, seen: Object.fromEntries(entries) };
  entries.sort((a, b) => b[1] - a[1]);
  return { since: entries[KEPT]![1], seen: Object.fromEntries(entries.slice(0, KEPT)) };
}

export const useProjectNewsStore = defineStore('kimi.projectNews', () => {
  const state = ref<SeenState>(readSeen());

  function seenAt(threadId: string): number {
    return state.value.seen[threadId] ?? state.value.since;
  }

  function markSeen(threadId: string, finishedAt?: string): void {
    const finished = finishedAt === undefined ? Number.NaN : Date.parse(finishedAt);
    const at = Number.isNaN(finished) ? Date.now() : Math.max(Date.now(), finished);
    if (at <= seenAt(threadId)) return;
    const stored = readSeen();
    state.value = trimmed({
      since: Math.max(stored.since, state.value.since),
      seen: { ...state.value.seen, ...stored.seen, [threadId]: at },
    });
    safeSetJson(PROJECT_NEWS_STORAGE_KEY, state.value);
  }

  function isNew({ threadId, at }: ProjectThreadFinish): boolean {
    return Date.parse(at) > seenAt(threadId);
  }

  function threadHasNews(thread: Pick<AppProjectThread, 'id' | 'status' | 'lastTurn'>): boolean {
    const { lastTurn } = thread;
    if (lastTurn === undefined || BUSY.has(thread.status) || !FINISHED.has(lastTurn.outcome)) return false;
    return isNew({ threadId: thread.id, at: lastTurn.at });
  }

  function projectNews(summary: ProjectNewsSource): ProjectNews {
    return {
      waiting: summary.waiting ?? summary.threadCounts?.waitingOnYou ?? 0,
      finished: new Set((summary.recentFinishes ?? []).filter(isNew).map((finish) => finish.threadId)).size,
    };
  }

  function reloadSeen(): void {
    state.value = readSeen();
  }

  return { seenAt, markSeen, threadHasNews, projectNews, reloadSeen };
});

export function projectNewsStore() {
  return useProjectNewsStore(clientPinia);
}
