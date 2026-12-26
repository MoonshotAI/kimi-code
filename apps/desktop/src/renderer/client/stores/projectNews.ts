import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppProjectThread, AppThreadTurnEnd } from '../../core/api';
import { safeGetJson, safeSetJson } from '../../core/lib';
import { clientPinia } from './pinia';

export const PROJECT_NEWS_STORAGE_KEY = 'kimi-web.project-threads-seen';

const KEPT = 2000;
const FINISHED: ReadonlySet<AppThreadTurnEnd['outcome']> = new Set(['completed', 'failed', 'interrupted']);
const NOTHING_TO_READ: ReadonlySet<AppProjectThread['status']> = new Set(['working', 'queued', 'waiting_on_you', 'done']);

type NewsThread = Pick<AppProjectThread, 'id' | 'status' | 'lastTurn'>;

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
    remember({ [threadId]: at });
  }

  function remember(seen: Record<string, number>): void {
    const stored = readSeen();
    state.value = trimmed({
      since: Math.max(stored.since, state.value.since),
      seen: { ...state.value.seen, ...stored.seen, ...seen },
    });
    safeSetJson(PROJECT_NEWS_STORAGE_KEY, state.value);
  }

  function markDoneSeen(threads: readonly NewsThread[]): void {
    const seen: Record<string, number> = {};
    for (const { id, status, lastTurn } of threads) {
      if (status === 'done' && lastTurn !== undefined && isNew({ threadId: id, at: lastTurn.at })) seen[id] = Date.parse(lastTurn.at);
    }
    if (Object.keys(seen).length > 0) remember(seen);
  }

  function isNew({ threadId, at }: ProjectThreadFinish): boolean {
    return Date.parse(at) > seenAt(threadId);
  }

  function threadHasNews(thread: NewsThread): boolean {
    const { lastTurn } = thread;
    if (lastTurn === undefined || NOTHING_TO_READ.has(thread.status) || !FINISHED.has(lastTurn.outcome)) return false;
    return isNew({ threadId: thread.id, at: lastTurn.at });
  }

  function projectNews(summary: ProjectNewsSource): ProjectNews {
    return {
      waiting: summary.waiting ?? summary.threadCounts?.waitingOnYou ?? 0,
      finished: new Set((summary.recentFinishes ?? []).filter(isNew).map((finish) => finish.threadId)).size,
    };
  }

  function threadsNews(threads: readonly NewsThread[]): ProjectNews {
    return {
      waiting: threads.filter((thread) => thread.status === 'waiting_on_you').length,
      finished: threads.filter(threadHasNews).length,
    };
  }

  function reloadSeen(): void {
    state.value = readSeen();
  }

  return { seenAt, markSeen, markDoneSeen, threadHasNews, projectNews, threadsNews, reloadSeen };
});

export function projectNewsStore() {
  return useProjectNewsStore(clientPinia);
}
