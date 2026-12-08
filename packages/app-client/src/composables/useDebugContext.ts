import {
  computed,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type InjectionKey,
} from 'vue';
import type {
  ReadRequestOptions,
  SessionContextItemDetail,
  SessionContextItemSummary,
  SessionContextSummary,
} from '@moonshot-ai/app-core/api';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import {
  mergeDebugContextIntoTurns,
  type DebugSessionPrelude,
} from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import { sessionObservationOptions } from '../client/observationScope';
import { useKimiWebClient } from '../client/useKimiWebClient';
import { isDebugModeEnabled } from '../lib/trace';

export const DebugContextEnsureDetailKey: InjectionKey<(itemId: string) => void> = Symbol(
  'DebugContextEnsureDetail',
);

const inlineOverlayVisible = shallowRef(true);
const activeMainHiddenCount = shallowRef(0);

const PAGE_SIZE = 500;
const DETAIL_CONCURRENCY = 6;
const REFRESH_DEBOUNCE_MS = 120;
const MAX_SIGNATURE_CACHE_ENTRIES = 500;

const sharedSignatureCache = new Map<string, SessionContextItemDetail>();

watch(isDebugModeEnabled, (enabled) => {
  if (!enabled) {
    sharedSignatureCache.clear();
    inlineOverlayVisible.value = true;
    activeMainHiddenCount.value = 0;
  }
});

function getCachedDetail(key: string): SessionContextItemDetail | undefined {
  const cached = sharedSignatureCache.get(key);
  if (cached !== undefined) {
    sharedSignatureCache.delete(key);
    sharedSignatureCache.set(key, cached);
  }
  return cached;
}

function setCachedDetail(key: string, detail: SessionContextItemDetail): void {
  if (sharedSignatureCache.has(key)) {
    sharedSignatureCache.delete(key);
  } else if (sharedSignatureCache.size >= MAX_SIGNATURE_CACHE_ENTRIES) {
    const oldest = sharedSignatureCache.keys().next().value;
    if (oldest !== undefined) sharedSignatureCache.delete(oldest);
  }
  sharedSignatureCache.set(key, detail);
}

export function useDebugContextOverlay() {
  const debugModeEnabled = computed(() => isDebugModeEnabled());
  const showDebugContext = computed(() => debugModeEnabled.value && inlineOverlayVisible.value);
  const hiddenCueCount = computed(() => (showDebugContext.value ? activeMainHiddenCount.value : 0));

  function setDebugContextVisible(visible: boolean): void {
    inlineOverlayVisible.value = visible;
  }

  function toggleDebugContext(): void {
    inlineOverlayVisible.value = !inlineOverlayVisible.value;
  }

  return {
    debugModeEnabled,
    showDebugContext,
    hiddenCueCount,
    setDebugContextVisible,
    toggleDebugContext,
  };
}

function itemCacheKey(
  sessionId: string,
  agentId: string,
  item: SessionContextItemSummary,
): string {
  return [
    sessionId,
    agentId,
    item.id,
    item.role,
    item.segment ?? '',
    item.name ?? '',
    item.preview,
    item.has_media ? '1' : '0',
  ].join('\0');
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export interface InlineDebugContextOptions {
  readonly sessionId: () => string | null | undefined;
  readonly agentId?: () => string | undefined;
  readonly turns: () => readonly ChatTurn[];
}

export function useInlineDebugContext(options: InlineDebugContextOptions) {
  const client = useKimiWebClient();
  const { showDebugContext } = useDebugContextOverlay();

  const summary = shallowRef<SessionContextSummary | null>(null);
  const tools = shallowRef<SessionContextItemSummary[]>([]);
  const items = shallowRef<SessionContextItemSummary[]>([]);
  const detailsById = shallowRef<ReadonlyMap<string, SessionContextItemDetail>>(new Map());
  const loadingDetailIds = shallowRef<ReadonlySet<string>>(new Set());
  const loading = ref(false);

  const inflightKeys = new Map<string, Promise<SessionContextItemDetail | undefined>>();
  let requestSeq = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  const sessionId = computed(() => options.sessionId() ?? '');
  const agentId = computed(() => options.agentId?.() || 'main');

  onBeforeUnmount(() => {
    clearTimeout(refreshTimer);
    if (agentId.value === 'main') activeMainHiddenCount.value = 0;
  });

  function setDetail(id: string, detail: SessionContextItemDetail): void {
    const next = new Map(detailsById.value);
    next.set(id, detail);
    detailsById.value = next;
  }

  function markDetailLoading(id: string, active: boolean): void {
    const next = new Set(loadingDetailIds.value);
    if (active) next.add(id);
    else next.delete(id);
    loadingDetailIds.value = next;
  }

  async function ensureItemDetail(
    item: SessionContextItemSummary,
    sid = sessionId.value,
    aid = agentId.value,
  ): Promise<SessionContextItemDetail | undefined> {
    if (!sid) return undefined;
    const key = itemCacheKey(sid, aid, item);
    const cached = getCachedDetail(key);
    if (cached) {
      if (detailsById.value.get(item.id) !== cached) setDetail(item.id, cached);
      return cached;
    }
    const existing = inflightKeys.get(key);
    if (existing) return existing;

    markDetailLoading(item.id, true);
    const promise = getClientApi()
      .getSessionContextItem(sid, item.id, aid)
      .then((detail) => {
        setCachedDetail(key, detail);
        if (sessionId.value === sid && agentId.value === aid) {
          setDetail(item.id, detail);
        }
        return detail;
      })
      .catch(() => undefined)
      .finally(() => {
        inflightKeys.delete(key);
        if (sessionId.value === sid && agentId.value === aid) {
          markDetailLoading(item.id, false);
        }
      });
    inflightKeys.set(key, promise);
    return promise;
  }

  function ensureItemDetailById(itemId: string): void {
    if (!itemId) return;
    const target =
      items.value.find((entry) => entry.id === itemId) ??
      tools.value.find((entry) => entry.id === itemId);
    if (target) void ensureItemDetail(target);
  }

  async function loadBatchDetails(
    batch: readonly SessionContextItemSummary[],
    sid: string,
    aid: string,
    seq: number,
  ): Promise<void> {
    const queue = batch.filter((item) => !sharedSignatureCache.has(itemCacheKey(sid, aid, item)));
    if (queue.length === 0) return;
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < queue.length) {
        if (seq !== requestSeq || sessionId.value !== sid || agentId.value !== aid) return;
        const target = queue[cursor++];
        if (target) await ensureItemDetail(target, sid, aid);
      }
    };
    const workers = Array.from(
      { length: Math.min(DETAIL_CONCURRENCY, queue.length) },
      () => worker(),
    );
    await Promise.all(workers);
  }

  async function fetchAllPages(
    sid: string,
    aid: string,
    reqOptions?: ReadRequestOptions,
  ): Promise<{
    summary: SessionContextSummary;
    tools: SessionContextItemSummary[];
    items: SessionContextItemSummary[];
  }> {
    const collected: SessionContextItemSummary[] = [];
    let offset = 0;
    let latestSummary: SessionContextSummary | undefined;
    let latestTools: SessionContextItemSummary[] = [];

    for (;;) {
      const page = await getClientApi().getSessionContextItems(
        sid,
        { agentId: aid, offset, limit: PAGE_SIZE },
        reqOptions,
      );
      latestSummary = page.summary;
      latestTools = page.tools;
      collected.push(...page.items);
      if (!page.has_more || page.items.length === 0) break;
      offset += page.items.length;
    }

    return {
      summary: latestSummary!,
      tools: latestTools,
      items: collected,
    };
  }

  function resetState(): void {
    summary.value = null;
    tools.value = [];
    items.value = [];
    detailsById.value = new Map();
    loadingDetailIds.value = new Set();
    loading.value = false;
  }

  async function fetchContext(reqOptions?: ReadRequestOptions): Promise<void> {
    const sid = sessionId.value;
    const aid = agentId.value;
    const seq = ++requestSeq;
    if (!sid || !showDebugContext.value) {
      resetState();
      return;
    }

    loading.value = true;
    try {
      const result = await fetchAllPages(sid, aid, reqOptions);
      if (seq !== requestSeq || sessionId.value !== sid || agentId.value !== aid) return;
      summary.value = result.summary;
      tools.value = result.tools;
      items.value = result.items;

      const hydrated = new Map<string, SessionContextItemDetail>();
      for (const entry of [...result.items, ...result.tools]) {
        const cached = getCachedDetail(itemCacheKey(sid, aid, entry));
        if (cached) hydrated.set(entry.id, cached);
      }
      detailsById.value = hydrated;

      void loadBatchDetails(result.items, sid, aid, seq);
    } catch (err) {
      if (seq !== requestSeq || sessionId.value !== sid || agentId.value !== aid) return;
      if (isAbortError(err)) return;
    } finally {
      if (seq === requestSeq) loading.value = false;
    }
  }

  function scheduleRefresh(sid: string): void {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (sessionId.value === sid && showDebugContext.value) {
        void fetchContext(sessionObservationOptions(sid));
      }
    }, REFRESH_DEBOUNCE_MS);
  }

  watch(
    [showDebugContext, sessionId, agentId],
    ([enabled, sid], [prevEnabled, prevSid, prevAid]) => {
      clearTimeout(refreshTimer);
      if (!enabled || !sid) {
        requestSeq += 1;
        resetState();
        return;
      }
      if (sid !== prevSid || agentId.value !== prevAid) {
        resetState();
      }
      if (!prevEnabled || sid !== prevSid || agentId.value !== prevAid) {
        void fetchContext(sessionObservationOptions(sid));
      }
    },
    { immediate: true },
  );

  watch(
    [
      () => client.status?.value?.ctxUsed,
      () => client.status?.value?.modelId,
      () => client.activity?.value,
      () => options.turns().length,
      () => client.compaction?.value?.status,
    ],
    (
      [used, model, activity, turnCount, compactStatus],
      [prevUsed, prevModel, prevActivity, prevTurnCount, prevCompactStatus],
    ) => {
      const sid = sessionId.value;
      if (!sid || !showDebugContext.value) return;
      const settled = prevCompactStatus === 'running' && compactStatus !== 'running';
      if (
        used !== prevUsed ||
        model !== prevModel ||
        activity !== prevActivity ||
        turnCount !== prevTurnCount ||
        settled
      ) {
        scheduleRefresh(sid);
      }
    },
  );

  const merged = computed<{
    prelude: DebugSessionPrelude | null;
    turns: ChatTurn[];
    hiddenCueCount: number;
  }>(() => {
    const rawTurns = options.turns();
    if (!showDebugContext.value) {
      return {
        prelude: null,
        turns: rawTurns as ChatTurn[],
        hiddenCueCount: 0,
      };
    }
    return mergeDebugContextIntoTurns({
      turns: rawTurns,
      summary: summary.value,
      tools: tools.value,
      items: items.value,
      details: detailsById.value,
      loadingIds: loadingDetailIds.value,
    });
  });

  watch(
    () => [agentId.value, merged.value.hiddenCueCount] as const,
    ([aid, count]) => {
      if (aid === 'main') activeMainHiddenCount.value = count;
    },
    { immediate: true },
  );

  return {
    showDebugContext,
    prelude: computed(() => merged.value.prelude),
    turns: computed(() => merged.value.turns),
    hiddenCueCount: computed(() => merged.value.hiddenCueCount),
    loading,
    ensureItemDetailById,
  };
}
