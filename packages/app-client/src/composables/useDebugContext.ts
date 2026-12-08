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

interface ContextHistoryMark {
  readonly epoch: number;
  readonly length: number;
  readonly latestPromptId?: string;
  readonly compactionId?: string;
}

const sharedSignatureCache = new Map<string, SessionContextItemDetail>();
const historyMarks = new Map<string, ContextHistoryMark>();

watch(isDebugModeEnabled, (enabled) => {
  if (!enabled) {
    sharedSignatureCache.clear();
    historyMarks.clear();
    inlineOverlayVisible.value = true;
    activeMainHiddenCount.value = 0;
  }
});

function setRecent<V>(map: Map<string, V>, key: string, value: V): string | undefined {
  map.delete(key);
  let evicted: string | undefined;
  if (map.size >= MAX_SIGNATURE_CACHE_ENTRIES) {
    evicted = map.keys().next().value;
    if (evicted !== undefined) map.delete(evicted);
  }
  map.set(key, value);
  return evicted;
}

function getCachedDetail(key: string): SessionContextItemDetail | undefined {
  const cached = sharedSignatureCache.get(key);
  if (cached !== undefined) setRecent(sharedSignatureCache, key, cached);
  return cached;
}

function setCachedDetail(key: string, detail: SessionContextItemDetail): void {
  setRecent(sharedSignatureCache, key, detail);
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

function scopeKeyOf(sessionId: string, agentId: string): string {
  return `${sessionId}\0${agentId}`;
}

function itemSignature(item: SessionContextItemSummary): string {
  return [
    item.id,
    item.role,
    item.segment ?? '',
    item.name ?? '',
    item.preview,
    item.has_media ? '1' : '0',
  ].join('\0');
}

function itemCacheKey(
  sessionId: string,
  agentId: string,
  item: SessionContextItemSummary,
): string {
  const scope = scopeKeyOf(sessionId, agentId);
  return `${scope}\0${historyMarks.get(scope)?.epoch ?? 0}\0${itemSignature(item)}`;
}

function latestPromptIdOf(turns: readonly ChatTurn[]): string | undefined {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const promptId = turns[index]!.promptIds?.at(-1);
    if (promptId !== undefined) return promptId;
  }
  return undefined;
}

function latestCompactionIdOf(turns: readonly ChatTurn[]): string | undefined {
  return turns.findLast((turn) => turn.role === 'compaction' && turn.compaction?.error === undefined)?.id;
}

function historyRewritten(
  mark: ContextHistoryMark,
  items: readonly SessionContextItemSummary[],
  turns: readonly ChatTurn[],
): boolean {
  if (items.length < mark.length) return true;
  if (turns.length === 0) return false;
  const compactionId = latestCompactionIdOf(turns);
  if (compactionId !== undefined && compactionId !== mark.compactionId) return true;
  const promptId = mark.latestPromptId;
  return promptId !== undefined && !turns.some((turn) => turn.promptIds?.includes(promptId) === true);
}

function forgetCachedScope(scope: string): void {
  const prefix = `${scope}\0`;
  for (const key of sharedSignatureCache.keys()) {
    if (key.startsWith(prefix)) sharedSignatureCache.delete(key);
  }
}

function trackContextHistory(
  sessionId: string,
  agentId: string,
  items: readonly SessionContextItemSummary[],
  turns: readonly ChatTurn[],
): void {
  const scope = scopeKeyOf(sessionId, agentId);
  const mark = historyMarks.get(scope);
  const rewritten = mark !== undefined && historyRewritten(mark, items, turns);
  if (rewritten) forgetCachedScope(scope);
  const turnsKnown = turns.length > 0;
  const evicted = setRecent(historyMarks, scope, {
    epoch: (mark?.epoch ?? 0) + (rewritten ? 1 : 0),
    length: items.length,
    latestPromptId: turnsKnown ? latestPromptIdOf(turns) : mark?.latestPromptId,
    compactionId: turnsKnown ? latestCompactionIdOf(turns) : mark?.compactionId,
  });
  if (evicted !== undefined) forgetCachedScope(evicted);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export interface InlineDebugContextOptions {
  readonly sessionId: () => string | null | undefined;
  readonly agentId?: () => string | undefined;
  readonly turns: () => readonly ChatTurn[];
  readonly working?: () => boolean;
  readonly historyTruncated?: () => boolean;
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
  const loadedDetails = new Map<string, SessionContextItemDetail>();
  const lifetime = new AbortController();
  let requestSeq = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  const sessionId = computed(() => options.sessionId() ?? '');
  const agentId = computed(() => options.agentId?.() || 'main');
  const isMainAgent = computed(() => agentId.value === 'main');

  onBeforeUnmount(() => {
    requestSeq += 1;
    lifetime.abort();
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
    const cached = loadedDetails.get(key) ?? getCachedDetail(key);
    if (cached) {
      if (detailsById.value.get(item.id) !== cached) setDetail(item.id, cached);
      return cached;
    }
    const existing = inflightKeys.get(key);
    if (existing) return existing;

    markDetailLoading(item.id, true);
    const promise = getClientApi()
      .getSessionContextItem(sid, item.id, aid, { signal: lifetime.signal })
      .then((detail) => {
        if (itemCacheKey(sid, aid, item) !== key) return undefined;
        setCachedDetail(key, detail);
        if (sessionId.value === sid && agentId.value === aid) {
          loadedDetails.set(key, detail);
          setDetail(item.id, detail);
        }
        return detail;
      })
      .catch(() => undefined)
      .finally(() => {
        inflightKeys.delete(key);
        if (
          sessionId.value === sid &&
          agentId.value === aid &&
          !inflightKeys.has(itemCacheKey(sid, aid, item))
        ) {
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
    const ordered = options.historyTruncated?.() ? batch.toReversed() : batch;
    const queue = ordered.filter((item) => {
      const key = itemCacheKey(sid, aid, item);
      return !loadedDetails.has(key) && !sharedSignatureCache.has(key);
    });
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
    loadedDetails.clear();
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
      const observed = reqOptions?.signal;
      const result = await fetchAllPages(sid, aid, {
        ...reqOptions,
        signal: observed === undefined ? lifetime.signal : AbortSignal.any([observed, lifetime.signal]),
      });
      if (seq !== requestSeq || sessionId.value !== sid || agentId.value !== aid) return;
      trackContextHistory(sid, aid, result.items, options.turns());
      summary.value = result.summary;
      tools.value = result.tools;
      items.value = result.items;

      const currentKeys = new Set<string>();
      const hydrated = new Map<string, SessionContextItemDetail>();
      for (const entry of [...result.items, ...result.tools]) {
        const key = itemCacheKey(sid, aid, entry);
        currentKeys.add(key);
        const cached = loadedDetails.get(key) ?? getCachedDetail(key);
        if (cached === undefined) continue;
        hydrated.set(entry.id, cached);
        loadedDetails.set(key, cached);
      }
      for (const key of loadedDetails.keys()) {
        if (!currentKeys.has(key)) loadedDetails.delete(key);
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
      () => (isMainAgent.value ? client.status?.value?.ctxUsed : undefined),
      () => (isMainAgent.value ? client.status?.value?.modelId : undefined),
      () => (isMainAgent.value ? client.activity?.value : undefined),
      () => options.turns().length,
      () => (isMainAgent.value ? client.compaction?.value?.status : undefined),
      () => options.turns().at(-1)?.blocks?.length ?? 0,
      () => options.working?.() ?? false,
    ],
    (
      [used, model, activity, turnCount, compactStatus, lastTurnBlocks, working],
      [prevUsed, prevModel, prevActivity, prevTurnCount, prevCompactStatus, prevLastTurnBlocks, prevWorking],
    ) => {
      const sid = sessionId.value;
      if (!sid || !showDebugContext.value) return;
      const settled = prevCompactStatus === 'running' && compactStatus !== 'running';
      if (
        used !== prevUsed ||
        model !== prevModel ||
        activity !== prevActivity ||
        turnCount !== prevTurnCount ||
        lastTurnBlocks !== prevLastTurnBlocks ||
        working !== prevWorking ||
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
      historyTruncated: options.historyTruncated?.() ?? false,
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
