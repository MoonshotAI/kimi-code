<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  IconButton,
  ScrollArea,
  SegmentedControl,
  Select,
  Spinner,
  Tabs,
  Tooltip,
} from '@moonshot-ai/app-ui';
import { getKimiWebApi, sessionObservationOptions, useKimiWebClient } from '@moonshot-ai/app-client/client';
import { sessionInfoStore } from '@moonshot-ai/app-client/stores';
import {
  formatTokenEstimate,
  formatTokenShare,
  formatTokens,
} from '@moonshot-ai/app-core/lib';
import type {
  ReadRequestOptions,
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextExchangesResponse,
  SessionContextItemDetail,
  SessionContextItemsResponse,
} from '@moonshot-ai/app-core/api';
import ContextCategoryBrowser from './ContextCategoryBrowser.vue';
import ContextDiagnosticsTabs from './ContextDiagnosticsTabs.vue';
import ContextItemDialog from './ContextItemDialog.vue';
import {
  CONTEXT_ROLE_ORDER,
  cacheHitPercent,
  computeArbitraryExchangeDelta,
  computeCacheBreakdownByExchange,
  enrichEntityWithFallbackItem,
  enrichFallbackDetailWithItem,
  expandUnrecordedSessionTimeline,
  formatDurationMs,
  formatSignedTokens,
  synthesizeFallbackFromItems,
  type CacheBarBreakdown,
  type InspectableEntity,
} from './contextProfilerHelpers';

type SubTab = 'sequence' | 'category' | 'delta' | 'events' | 'files' | 'wire';
type BrowseMode = 'sequence' | 'category';
type DiagTab = 'delta' | 'events' | 'files' | 'wire';

const DUAL_COLUMN_WIDTH = 880;
const RUNNING_REFRESH_MIN_INTERVAL_MS = 350;

interface CachedFallbackEntry {
  preview: string;
  detail: SessionContextItemDetail;
}

const props = defineProps<{
  sessionId: string;
  initialWidth?: number;
}>();

const { t } = useI18n();
const client = useKimiWebClient();
const infoStore = sessionInfoStore();

const rootRef = ref<HTMLElement | null>(null);
const panelWidth = ref(props.initialWidth ?? 0);
const loading = ref(false);
const detailLoading = ref(false);
const error = ref('');

const includeAuxiliary = ref(false);
const isLegacyFallbackMode = ref(false);
const exchangesRes = shallowRef<SessionContextExchangesResponse | null>(null);
const activeDetail = shallowRef<SessionContextExchangeDetail | null>(null);
const pinnedExchangeId = ref<string | null>(null);
const hoveredExchangeId = ref<string | null>(null);
const hydratingFallbackIds = ref<Set<string>>(new Set());
const hydratedFallbackCache = new Map<string, CachedFallbackEntry>();

const chartMetric = ref<'total' | 'delta'>('total');
const chartColorMode = ref<'mix' | 'cache'>('mix');
const activeTab = ref<SubTab>('sequence');
const leftBrowseMode = ref<BrowseMode>('sequence');
const activeDiagTab = ref<DiagTab>('delta');
const focusedRole = ref<string | null>(null);
const dialogState = ref<{ entities: InspectableEntity[]; index: number } | null>(null);
const customCompareBaseId = ref<string | null>(null);
const compareBaseDetail = shallowRef<SessionContextExchangeDetail | null>(null);
const compareLoading = ref(false);

const detailCache = new Map<string, SessionContextExchangeDetail>();
const unrecordedDetailsById = new Map<string, SessionContextExchangeDetail>();
let listReqSeq = 0;
let detailReqSeq = 0;
let compareReqSeq = 0;
let resizeObserver: ResizeObserver | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshInFlight = false;
let refreshQueued = false;
let refreshDeferredForDialog = false;
let lastRefreshCompletedAt = 0;

const isDualColumn = computed(() => panelWidth.value >= DUAL_COLUMN_WIDTH);

function cancelScheduledRefresh(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function syncPanelWidth(): void {
  if (props.initialWidth !== undefined && (!rootRef.value || rootRef.value.clientWidth === 0)) {
    panelWidth.value = props.initialWidth;
    return;
  }
  if (rootRef.value) {
    panelWidth.value = rootRef.value.clientWidth;
  }
}

onMounted(() => {
  syncPanelWidth();
  if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
    resizeObserver = new ResizeObserver(() => syncPanelWidth());
    resizeObserver.observe(rootRef.value);
  }
});

onBeforeUnmount(() => {
  cancelScheduledRefresh();
  resizeObserver?.disconnect();
  resizeObserver = null;
});

const exchanges = computed<SessionContextExchangeSummary[]>(() => exchangesRes.value?.exchanges ?? []);

const recordedExchanges = computed(() =>
  exchanges.value.filter((ex) => ex.kind !== 'next'),
);

const isUnrecordedTimeline = computed(
  () => isLegacyFallbackMode.value || Boolean(exchangesRes.value?.legacy_history),
);

const defaultLiveExchangeId = computed<string>(() => {
  if (isUnrecordedTimeline.value) {
    const nextEx = exchanges.value.find((ex) => ex.kind === 'next');
    if (nextEx) return nextEx.id;
  }
  const recorded = recordedExchanges.value;
  if (recorded.length > 0) return recorded[recorded.length - 1]!.id;
  return exchanges.value[0]?.id ?? 'next';
});

const selectedExchangeId = computed<string>(() => {
  const pinned = pinnedExchangeId.value;
  if (pinned && exchanges.value.some((ex) => ex.id === pinned)) {
    return pinned;
  }
  return defaultLiveExchangeId.value;
});

const selectedIndex = computed(() =>
  exchanges.value.findIndex((ex) => ex.id === selectedExchangeId.value),
);

const currentSummary = computed<SessionContextExchangeSummary | null>(() => {
  if (activeDetail.value && activeDetail.value.exchange.id === selectedExchangeId.value) {
    return activeDetail.value.exchange;
  }
  return exchanges.value[selectedIndex.value] ?? null;
});

const isPinnedHistorical = computed(
  () => pinnedExchangeId.value !== null && selectedExchangeId.value !== defaultLiveExchangeId.value,
);

function isNotFoundOrUnsupported(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: unknown }).status;
  if (status === 404 || status === 501) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('404') || msg.includes('Not Found');
}

function isCacheableExchange(summaryItem: SessionContextExchangeSummary | undefined): boolean {
  return (
    summaryItem?.status === 'completed' ||
    summaryItem?.status === 'failed' ||
    summaryItem?.status === 'aborted'
  );
}

async function resolveExchangeDetail(
  sid: string,
  exchangeId: string,
  summaryItem: SessionContextExchangeSummary | undefined,
  options?: ReadRequestOptions,
): Promise<SessionContextExchangeDetail | null> {
  const cacheKey = `${sid}:${exchangeId}`;
  const unrecorded = unrecordedDetailsById.get(cacheKey);
  if (unrecorded) {
    return isLegacyFallbackMode.value ? applyHydratedFallbackCache(unrecorded) : unrecorded;
  }

  const cacheable = isCacheableExchange(summaryItem);
  if (cacheable && detailCache.has(cacheKey)) {
    return detailCache.get(cacheKey)!;
  }

  const api = getKimiWebApi();
  if (typeof api.getSessionContextExchangeDetail !== 'function') return null;

  const det = await api.getSessionContextExchangeDetail(sid, exchangeId, undefined, options);
  if (cacheable) detailCache.set(cacheKey, det);
  return det;
}

async function fetchDetail(sid: string, exchangeId: string, options?: ReadRequestOptions): Promise<void> {
  const cacheKey = `${sid}:${exchangeId}`;
  const unrecorded = unrecordedDetailsById.get(cacheKey);
  if (unrecorded) {
    const hydrated = isLegacyFallbackMode.value ? applyHydratedFallbackCache(unrecorded) : unrecorded;
    if (activeDetail.value !== hydrated) activeDetail.value = hydrated;
    return;
  }

  const summaryItem = exchanges.value.find((e) => e.id === exchangeId);
  if (isCacheableExchange(summaryItem) && detailCache.has(cacheKey)) {
    const cached = detailCache.get(cacheKey)!;
    if (activeDetail.value !== cached) activeDetail.value = cached;
    return;
  }

  const seq = ++detailReqSeq;
  detailLoading.value = true;
  try {
    const det = await resolveExchangeDetail(sid, exchangeId, summaryItem, options);
    if (seq !== detailReqSeq || props.sessionId !== sid || !det) return;
    if (activeDetail.value !== det) activeDetail.value = det;
  } catch (err) {
    if (seq !== detailReqSeq || props.sessionId !== sid) return;
    if (err instanceof Error && err.name === 'AbortError') return;
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === detailReqSeq) detailLoading.value = false;
  }
}

function previewOfFallbackEntity(detail: SessionContextExchangeDetail, entityId: string): string | undefined {
  const item = detail.items.find((it) => it.id === entityId);
  if (item) return item.preview;
  const tool = detail.tools.find((tl) => tl.id === entityId);
  return tool?.description;
}

function applyHydratedFallbackCache(detail: SessionContextExchangeDetail): SessionContextExchangeDetail {
  if (hydratedFallbackCache.size === 0) return detail;
  let next = detail;
  for (const item of detail.items) {
    const cached = hydratedFallbackCache.get(item.id);
    if (cached && cached.preview === item.preview) {
      next = enrichFallbackDetailWithItem(next, cached.detail);
    }
  }
  for (const tool of detail.tools) {
    const cached = hydratedFallbackCache.get(tool.id);
    if (cached && cached.preview === tool.description) {
      next = enrichFallbackDetailWithItem(next, cached.detail);
    }
  }
  return next;
}

async function fetchAllLegacyItems(
  sid: string,
  options?: ReadRequestOptions,
): Promise<SessionContextItemsResponse> {
  const api = getKimiWebApi();
  const pageSize = 500;
  const firstPage = await api.getSessionContextItems(sid, { offset: 0, limit: pageSize }, options);
  if (!firstPage.has_more || firstPage.items.length === 0) return firstPage;

  const allItems = [...firstPage.items];
  let offset = firstPage.items.length;
  let pages = 1;
  while (offset < firstPage.total && pages < 20) {
    const page = await api.getSessionContextItems(sid, { offset, limit: pageSize }, options);
    if (page.items.length === 0) break;
    allItems.push(...page.items);
    offset += page.items.length;
    pages += 1;
    if (!page.has_more) break;
  }
  return {
    ...firstPage,
    items: allItems,
    has_more: offset < firstPage.total,
  };
}

function storeUnrecordedDetails(
  sid: string,
  detailsById: Readonly<Record<string, SessionContextExchangeDetail>>,
): void {
  for (const key of unrecordedDetailsById.keys()) {
    if (key.startsWith(`${sid}:`)) unrecordedDetailsById.delete(key);
  }
  for (const [id, det] of Object.entries(detailsById)) {
    unrecordedDetailsById.set(`${sid}:${id}`, det);
  }
}

async function fetchProfiler(mode: 'reset' | 'refresh', options?: ReadRequestOptions): Promise<void> {
  const sid = props.sessionId;
  if (!sid) {
    exchangesRes.value = null;
    activeDetail.value = null;
    isLegacyFallbackMode.value = false;
    loading.value = false;
    error.value = '';
    return;
  }

  const seq = ++listReqSeq;
  if (mode === 'reset') loading.value = true;
  error.value = '';

  const api = getKimiWebApi();
  try {
    if (!isLegacyFallbackMode.value && typeof api.getSessionContextExchanges === 'function') {
      try {
        const res = await api.getSessionContextExchanges(
          sid,
          { includeAuxiliary: includeAuxiliary.value },
          options,
        );
        if (seq !== listReqSeq || props.sessionId !== sid) return;

        if (res.legacy_history && res.exchanges.length === 1) {
          const singleSummary = res.exchanges[0]!;
          const rawNextDet =
            typeof api.getSessionContextExchangeDetail === 'function'
              ? await api.getSessionContextExchangeDetail(sid, singleSummary.id, undefined, options)
              : null;
          if (seq !== listReqSeq || props.sessionId !== sid) return;
          isLegacyFallbackMode.value = false;
          if (rawNextDet) {
            const expanded = expandUnrecordedSessionTimeline(res, rawNextDet);
            storeUnrecordedDetails(sid, expanded.detailsById);
            const targetId =
              pinnedExchangeId.value && expanded.detailsById[pinnedExchangeId.value]
                ? pinnedExchangeId.value
                : expanded.detail.exchange.id;
            exchangesRes.value = expanded.list;
            activeDetail.value = expanded.detailsById[targetId] ?? expanded.detail;
          } else {
            exchangesRes.value = res;
          }
          return;
        }

        for (const key of unrecordedDetailsById.keys()) {
          if (key.startsWith(`${sid}:`)) unrecordedDetailsById.delete(key);
        }
        const targetId =
          pinnedExchangeId.value && res.exchanges.some((e) => e.id === pinnedExchangeId.value)
            ? pinnedExchangeId.value
            : (res.exchanges.filter((e) => e.kind !== 'next').at(-1)?.id ?? res.exchanges[0]?.id ?? 'next');
        const targetSummary = res.exchanges.find((e) => e.id === targetId);
        const det = await resolveExchangeDetail(sid, targetId, targetSummary, options);
        if (seq !== listReqSeq || props.sessionId !== sid) return;
        isLegacyFallbackMode.value = false;
        exchangesRes.value = res;
        if (det && activeDetail.value !== det) {
          activeDetail.value = det;
        }
        return;
      } catch (innerErr) {
        if (!isNotFoundOrUnsupported(innerErr)) throw innerErr;
      }
    }

    const legacyItems = await fetchAllLegacyItems(sid, options);
    if (seq !== listReqSeq || props.sessionId !== sid) return;
    isLegacyFallbackMode.value = true;
    const fallback = synthesizeFallbackFromItems(legacyItems);
    storeUnrecordedDetails(sid, fallback.detailsById);
    const targetId =
      pinnedExchangeId.value && fallback.detailsById[pinnedExchangeId.value]
        ? pinnedExchangeId.value
        : fallback.detail.exchange.id;
    const chosenDetail = fallback.detailsById[targetId] ?? fallback.detail;
    exchangesRes.value = fallback.list;
    activeDetail.value = applyHydratedFallbackCache(chosenDetail);
  } catch (err) {
    if (seq !== listReqSeq || props.sessionId !== sid) return;
    if (err instanceof Error && err.name === 'AbortError') return;
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === listReqSeq) loading.value = false;
  }
}

function scheduleBackgroundRefresh(delayMs: number): void {
  if (refreshTimer !== null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void runBackgroundRefresh();
  }, delayMs);
}

function computeNextRefreshDelay(immediate: boolean): number {
  if (immediate || client.activity.value === 'idle') return 0;
  const elapsed = Date.now() - lastRefreshCompletedAt;
  if (elapsed >= RUNNING_REFRESH_MIN_INTERVAL_MS) return 0;
  return RUNNING_REFRESH_MIN_INTERVAL_MS - elapsed;
}

function requestBackgroundRefresh(immediate = false): void {
  if (!props.sessionId) return;
  if (dialogState.value !== null) {
    refreshDeferredForDialog = true;
    return;
  }
  if (refreshInFlight) {
    refreshQueued = true;
    return;
  }
  const delay = computeNextRefreshDelay(immediate);
  if (delay === 0 && refreshTimer !== null) {
    cancelScheduledRefresh();
  }
  scheduleBackgroundRefresh(delay);
}

async function runBackgroundRefresh(): Promise<void> {
  const sid = props.sessionId;
  if (!sid) return;
  if (dialogState.value !== null) {
    refreshDeferredForDialog = true;
    return;
  }
  if (refreshInFlight) {
    refreshQueued = true;
    return;
  }
  refreshInFlight = true;
  try {
    await fetchProfiler('refresh', sessionObservationOptions(sid));
  } finally {
    refreshInFlight = false;
    lastRefreshCompletedAt = Date.now();
    if (refreshQueued && props.sessionId === sid) {
      refreshQueued = false;
      if (dialogState.value !== null) {
        refreshDeferredForDialog = true;
      } else {
        scheduleBackgroundRefresh(computeNextRefreshDelay(false));
      }
    }
  }
}

async function ensureEntityHydrated(entityId: string): Promise<void> {
  const sid = props.sessionId;
  if (!isLegacyFallbackMode.value || !sid || !activeDetail.value) return;
  const currentPreview = previewOfFallbackEntity(activeDetail.value, entityId);
  const existingCached = hydratedFallbackCache.get(entityId);
  if (existingCached && currentPreview !== undefined && existingCached.preview === currentPreview) {
    if (dialogState.value) {
      dialogState.value = {
        index: dialogState.value.index,
        entities: dialogState.value.entities.map((ent) => enrichEntityWithFallbackItem(ent, existingCached.detail)),
      };
    }
    return;
  }
  if (hydratingFallbackIds.value.has(entityId)) return;

  const api = getKimiWebApi();
  if (typeof api.getSessionContextItem !== 'function') return;

  const nextHydrating = new Set(hydratingFallbackIds.value);
  nextHydrating.add(entityId);
  hydratingFallbackIds.value = nextHydrating;
  try {
    const itemDetail = await api.getSessionContextItem(sid, entityId);
    if (props.sessionId !== sid || !itemDetail || !Array.isArray(itemDetail.parts)) return;
    if (activeDetail.value) {
      const latestPreview = previewOfFallbackEntity(activeDetail.value, entityId) ?? '';
      hydratedFallbackCache.set(entityId, { preview: latestPreview, detail: itemDetail });
      activeDetail.value = enrichFallbackDetailWithItem(activeDetail.value, itemDetail);
    }
    if (dialogState.value) {
      dialogState.value = {
        index: dialogState.value.index,
        entities: dialogState.value.entities.map((ent) => enrichEntityWithFallbackItem(ent, itemDetail)),
      };
    }
  } catch {} finally {
    const done = new Set(hydratingFallbackIds.value);
    done.delete(entityId);
    hydratingFallbackIds.value = done;
  }
}

function entityIdOf(entity: InspectableEntity): string {
  return entity.kind === 'tool' ? entity.tool.id : entity.item.id;
}

function handleInspect(entities: InspectableEntity[], index: number): void {
  const target = entities[index];
  if (!target) return;
  dialogState.value = { entities: [...entities], index };
  void ensureEntityHydrated(entityIdOf(target));
}

function closeDialog(): void {
  dialogState.value = null;
  if (refreshDeferredForDialog) {
    refreshDeferredForDialog = false;
    requestBackgroundRefresh(true);
  }
}

function navigateDialog(dir: -1 | 1): void {
  const cur = dialogState.value;
  if (!cur) return;
  const nextIdx = cur.index + dir;
  const target = cur.entities[nextIdx];
  if (!target) return;
  dialogState.value = { entities: cur.entities, index: nextIdx };
  void ensureEntityHydrated(entityIdOf(target));
}

const activeDialogEntity = computed<InspectableEntity | null>(() => {
  const cur = dialogState.value;
  if (!cur) return null;
  return cur.entities[cur.index] ?? null;
});

const isDialogHydrating = computed(() => {
  const ent = activeDialogEntity.value;
  if (!ent) return false;
  return hydratingFallbackIds.value.has(entityIdOf(ent));
});

function resetCompareBase(): void {
  ++compareReqSeq;
  customCompareBaseId.value = null;
  compareBaseDetail.value = null;
  compareLoading.value = false;
}

function openDeltaTab(): void {
  activeDiagTab.value = 'delta';
  if (!isDualColumn.value) {
    activeTab.value = 'delta';
  }
}

async function loadCompareBaseDetail(sid: string, baseId: string): Promise<void> {
  const summaryItem = exchanges.value.find((e) => e.id === baseId);
  const seq = ++compareReqSeq;
  compareLoading.value = true;
  try {
    const det = await resolveExchangeDetail(sid, baseId, summaryItem, sessionObservationOptions(sid));
    if (seq !== compareReqSeq || props.sessionId !== sid) return;
    compareBaseDetail.value = det;
  } catch {
    if (seq === compareReqSeq) compareBaseDetail.value = null;
  } finally {
    if (seq === compareReqSeq) compareLoading.value = false;
  }
}

function selectExchange(exchangeId: string, options?: { preserveCompareBase?: boolean }): void {
  if (!props.sessionId) return;
  if (!options?.preserveCompareBase) {
    resetCompareBase();
  }
  if (chartMetric.value === 'delta') {
    openDeltaTab();
  }
  const hadDeferredRefresh = refreshDeferredForDialog;
  dialogState.value = null;
  refreshDeferredForDialog = false;
  pinnedExchangeId.value = exchangeId === defaultLiveExchangeId.value ? null : exchangeId;
  if (hadDeferredRefresh) {
    requestBackgroundRefresh(true);
    return;
  }
  void fetchDetail(props.sessionId, exchangeId);
}

function handleSelectComparePair(baseId: string | null, targetId: string): void {
  if (!props.sessionId) return;
  if (!baseId) {
    selectExchange(targetId);
    openDeltaTab();
    return;
  }
  customCompareBaseId.value = baseId;
  void loadCompareBaseDetail(props.sessionId, baseId);
  if (targetId !== selectedExchangeId.value) {
    selectExchange(targetId, { preserveCompareBase: true });
  }
  openDeltaTab();
}

function handleBarClick(ev: MouseEvent, ex: SessionContextExchangeSummary): void {
  if (ev.shiftKey && exchanges.value.length > 1) {
    const clickedIdx = exchanges.value.findIndex((item) => item.id === ex.id);
    const currIdx = selectedIndex.value;
    if (clickedIdx >= 0 && currIdx >= 0 && clickedIdx !== currIdx) {
      const earlier = clickedIdx < currIdx ? ex : exchanges.value[currIdx]!;
      const later = clickedIdx < currIdx ? exchanges.value[currIdx]! : ex;
      handleSelectComparePair(earlier.id, later.id);
      return;
    }
  }
  selectExchange(ex.id);
}

function handleChartMetricChange(val: string): void {
  if (val !== 'total' && val !== 'delta') return;
  chartMetric.value = val;
  if (val === 'delta') {
    resetCompareBase();
    openDeltaTab();
  }
}

function stepExchange(dir: -1 | 1): void {
  const nextIdx = selectedIndex.value + dir;
  const target = exchanges.value[nextIdx];
  if (target) selectExchange(target.id);
}

function jumpToLive(): void {
  resetCompareBase();
  pinnedExchangeId.value = null;
  if (props.sessionId) {
    void fetchDetail(props.sessionId, defaultLiveExchangeId.value);
  }
}

function toggleAuxiliary(): void {
  includeAuxiliary.value = !includeAuxiliary.value;
  cancelScheduledRefresh();
  refreshQueued = false;
  void fetchProfiler('refresh');
}

watch(
  () => props.sessionId,
  () => {
    cancelScheduledRefresh();
    refreshQueued = false;
    refreshDeferredForDialog = false;
    lastRefreshCompletedAt = 0;
    isLegacyFallbackMode.value = false;
    resetCompareBase();
    pinnedExchangeId.value = null;
    dialogState.value = null;
    exchangesRes.value = null;
    activeDetail.value = null;
    detailCache.clear();
    unrecordedDetailsById.clear();
    hydratedFallbackCache.clear();
    hydratingFallbackIds.value = new Set();
    void fetchProfiler('reset');
  },
  { immediate: true },
);

const isWireViewVisible = computed(() =>
  isDualColumn.value ? activeDiagTab.value === 'wire' : activeTab.value === 'wire',
);

watch(
  [isWireViewVisible, () => activeDetail.value?.exchange.id, isLegacyFallbackMode],
  ([visible, , legacy]) => {
    if (!visible || !legacy || !activeDetail.value) return;
    if (activeDetail.value.items.some((it) => it.id === 'system')) {
      void ensureEntityHydrated('system');
    }
  },
);

watch(
  [
    () => client.status.value?.ctxUsed,
    () => client.status.value?.ctxMax,
    () => client.status.value?.modelId,
    () => client.activity.value,
    () => client.compaction?.value?.status,
    () => infoStore.contextRevision(props.sessionId),
  ],
  (
    [used, max, model, activity, compactStatus, revision],
    [prevUsed, prevMax, prevModel, prevActivity, prevCompactStatus, prevRevision],
  ) => {
    const sid = props.sessionId;
    if (!sid) return;
    if (revision !== prevRevision) {
      requestBackgroundRefresh(true);
      return;
    }
    const activeSid = client.activeSessionId?.value;
    if (activeSid && activeSid !== sid) return;
    const compactSettled = prevCompactStatus === 'running' && compactStatus !== 'running';
    const turnSettled = prevActivity !== 'idle' && activity === 'idle';
    const turnStarted = prevActivity === 'idle' && activity === 'running';
    if (compactSettled || turnSettled) {
      requestBackgroundRefresh(true);
      return;
    }
    if (used !== prevUsed || max !== prevMax || model !== prevModel || turnStarted) {
      requestBackgroundRefresh(false);
    }
  },
);

function formatExchangeLabel(ex: SessionContextExchangeSummary): string {
  if (ex.kind === 'next') return t('inspector.profiler.nextPreviewLabel');
  const seq = ex.seq ?? 1;
  if (ex.kind === 'compaction') return `✂ ${t('inspector.profiler.compactionRequest', { seq })}`;
  if (!ex.main_line) return t('inspector.profiler.auxiliaryRequest', { seq });
  const base = t('inspector.profiler.requestLabel', { seq });
  if (ex.turn_id !== undefined && ex.step !== undefined) {
    return `${base} · ${t('inspector.profiler.requestTurnStep', { turn: ex.turn_id, step: ex.step })}`;
  }
  return base;
}

const exchangeSelectOptions = computed(() =>
  exchanges.value.map((ex) => ({
    value: ex.id,
    label: formatExchangeLabel(ex),
  })),
);

const hasAuxiliaryToggle = computed(
  () => (exchangesRes.value?.auxiliary_count ?? 0) > 0 || includeAuxiliary.value,
);

const hasStepperControls = computed(
  () => exchanges.value.length > 1 || hasAuxiliaryToggle.value,
);

const windowMax = computed(() => {
  const ex = currentSummary.value;
  return ex?.tokens.max ?? client.status.value?.ctxMax ?? 0;
});

const remainingWindowTokens = computed(() => {
  const ex = currentSummary.value;
  if (!ex || windowMax.value <= 0) return null;
  return Math.max(0, windowMax.value - ex.tokens.input);
});

const windowShareLabel = computed(() => {
  const ex = currentSummary.value;
  if (!ex || windowMax.value <= 0) return '';
  return formatTokenShare(ex.tokens.input, windowMax.value);
});

const windowUsageTooltip = computed(() => {
  const ex = currentSummary.value;
  if (!ex || windowMax.value <= 0 || remainingWindowTokens.value === null) return '';
  const pctNum = ((ex.tokens.input / windowMax.value) * 100).toFixed(1).replace(/\.0$/, '');
  return t('inspector.ringTooltipWithMax', {
    used: formatTokens(ex.tokens.input),
    remaining: formatTokens(remainingWindowTokens.value),
    max: formatTokens(windowMax.value),
    pct: pctNum,
  });
});

const orderedRoleSegments = computed(() => {
  const ex = currentSummary.value;
  if (!ex) return [];
  const scale = windowMax.value > 0
    ? windowMax.value
    : Math.max(1, ex.groups.reduce((s, g) => s + g.tokens, 0));
  const byRole = new Map(ex.groups.map((g) => [g.role, g.tokens]));
  const roles = [
    ...CONTEXT_ROLE_ORDER,
    ...ex.groups.map((g) => g.role).filter((r) => !CONTEXT_ROLE_ORDER.includes(r)),
  ];
  const out: { role: string; tokens: number; width: string; label: string }[] = [];
  for (const role of roles) {
    const tok = byRole.get(role) ?? 0;
    if (tok <= 0) continue;
    const roleName = t(`inspector.role.${role}`, role);
    out.push({
      role,
      tokens: tok,
      width: `${(tok / scale) * 100}%`,
      label: `${roleName} · ${formatTokenEstimate(tok)}`,
    });
  }
  return out;
});

const currentCachePct = computed(() =>
  currentSummary.value ? cacheHitPercent(currentSummary.value) : null,
);

const maxChartInput = computed(() =>
  Math.max(1, ...exchanges.value.map((ex) => ex.tokens.input)),
);

const maxAbsDelta = computed(() =>
  Math.max(1, ...exchanges.value.map((ex) => Math.abs(ex.tokens.delta_input ?? 0))),
);

const hoveredSummary = computed(() => {
  if (!hoveredExchangeId.value || hoveredExchangeId.value === selectedExchangeId.value) {
    return null;
  }
  return exchanges.value.find((e) => e.id === hoveredExchangeId.value) ?? null;
});

const cacheBreakdownMap = computed(() => computeCacheBreakdownByExchange(exchanges.value));

const hasMeasuredCacheTelemetry = computed(() =>
  exchanges.value.some((ex) => ex.kind !== 'next' && ex.tokens.cache_read !== undefined),
);

const hasAnyMeasuredCacheWrite = computed(() =>
  [...cacheBreakdownMap.value.values()].some((b) => b.measured && b.writeTokens > 0),
);

const inspectedCacheSummary = computed<SessionContextExchangeSummary | null>(() => {
  if (hoveredExchangeId.value) {
    const found = exchanges.value.find((e) => e.id === hoveredExchangeId.value);
    if (found) return found;
  }
  return currentSummary.value;
});

const inspectedCacheBreakdown = computed<CacheBarBreakdown | null>(() => {
  const ex = inspectedCacheSummary.value;
  if (!ex) return null;
  return cacheBreakdownMap.value.get(ex.id) ?? null;
});

const isCustomComparisonActive = computed(() =>
  Boolean(
    customCompareBaseId.value &&
      activeDetail.value &&
      customCompareBaseId.value !== activeDetail.value.exchange.id,
  ),
);

const isDeltaViewVisible = computed(() =>
  isDualColumn.value ? activeDiagTab.value === 'delta' : activeTab.value === 'delta',
);

const effectiveDiagnosticsDetail = computed<SessionContextExchangeDetail | null>(() => {
  const curr = activeDetail.value;
  if (!curr) return null;
  if (
    customCompareBaseId.value &&
    compareBaseDetail.value &&
    compareBaseDetail.value.exchange.id !== curr.exchange.id
  ) {
    return {
      ...curr,
      delta: computeArbitraryExchangeDelta(compareBaseDetail.value, curr),
    };
  }
  return curr;
});

function isCompactedExchange(ex: SessionContextExchangeSummary): boolean {
  if (ex.kind === 'compaction') return true;
  if (ex.kind === 'next') return false;
  return (ex.tokens.delta_input ?? 0) < -1000;
}

function barScalePct(ex: SessionContextExchangeSummary): number {
  if (ex.tokens.input <= 0) return 4;
  return Math.max(8, (ex.tokens.input / maxChartInput.value) * 100);
}

function barRoleStack(ex: SessionContextExchangeSummary): { role: string; heightPct: number }[] {
  const total = Math.max(1, ex.tokens.input);
  const map = new Map(ex.groups.map((g) => [g.role, g.tokens]));
  const out: { role: string; heightPct: number }[] = [];
  for (const role of CONTEXT_ROLE_ORDER) {
    const tok = map.get(role) ?? 0;
    if (tok <= 0) continue;
    out.push({ role, heightPct: (tok / total) * 100 });
  }
  return out;
}

function barCacheStack(
  ex: SessionContextExchangeSummary,
): { kind: 'read' | 'write' | 'miss' | 'init' | 'appended'; heightPct: number }[] {
  const total = Math.max(1, ex.tokens.input);
  const b = cacheBreakdownMap.value.get(ex.id);
  if (!b) return [{ kind: 'miss', heightPct: 100 }];
  if (b.isInitialPrefix) return [{ kind: 'init', heightPct: 100 }];

  const out: { kind: 'read' | 'write' | 'miss' | 'init' | 'appended'; heightPct: number }[] = [];
  if (b.hitTokens > 0) {
    out.push({ kind: 'read', heightPct: (b.hitTokens / total) * 100 });
  }
  if (b.writeTokens > 0) {
    out.push({ kind: 'write', heightPct: (b.writeTokens / total) * 100 });
  }
  if (b.missTokens > 0) {
    out.push({
      kind: b.measured ? 'miss' : 'appended',
      heightPct: (b.missTokens / total) * 100,
    });
  }
  return out.length > 0 ? out : [{ kind: 'miss', heightPct: 100 }];
}

const chartMetricOptions = computed(() => [
  { value: 'total', label: t('inspector.profiler.chartTotal') },
  { value: 'delta', label: t('inspector.profiler.chartDelta') },
]);

const chartColorOptions = computed(() => [
  { value: 'mix', label: t('inspector.profiler.chartComposition') },
  { value: 'cache', label: t('inspector.profiler.chartCache') },
]);

const leftBrowseTabOptions = computed(() => [
  { value: 'sequence' as const, label: t('inspector.profiler.tabSequence') },
  { value: 'category' as const, label: t('inspector.profiler.tabCategory') },
]);

const diagTabOptions = computed(() => {
  const evCount = exchangesRes.value?.events.length ?? 0;
  return [
    { value: 'delta' as const, label: t('inspector.profiler.tabDelta') },
    {
      value: 'events' as const,
      label: evCount > 0 ? `${t('inspector.profiler.tabEvents')} ${evCount}` : t('inspector.profiler.tabEvents'),
    },
    { value: 'files' as const, label: t('inspector.profiler.tabFiles') },
    { value: 'wire' as const, label: t('inspector.profiler.tabWire') },
  ];
});

const narrowTabOptions = computed(() => [
  ...leftBrowseTabOptions.value,
  ...diagTabOptions.value,
]);

function selectNarrowTab(val: string): void {
  const tab = val as SubTab;
  activeTab.value = tab;
  if (tab === 'sequence' || tab === 'category') {
    leftBrowseMode.value = tab;
  } else {
    activeDiagTab.value = tab;
  }
}

function selectLeftBrowseTab(val: string): void {
  if (val === 'sequence' || val === 'category') {
    leftBrowseMode.value = val;
    activeTab.value = val;
  }
}

function selectRightDiagTab(val: string): void {
  if (val === 'delta' || val === 'events' || val === 'files' || val === 'wire') {
    activeDiagTab.value = val;
    activeTab.value = val;
  }
}

function handleRoleBarClick(role: string): void {
  focusedRole.value = role;
  leftBrowseMode.value = 'category';
  activeTab.value = 'category';
}
</script>

<template>
  <section
    ref="rootRef"
    class="context-profiler"
    :class="{ 'is-dual': isDualColumn }"
    :aria-label="t('inspector.title')"
  >
    <EmptyState v-if="!sessionId" :title="t('inspector.selectSession')" />

    <div v-else-if="loading && !exchangesRes" class="profiler-state">
      <Spinner size="md" />
    </div>

    <div v-else-if="error && !exchangesRes" class="profiler-state is-error">
      <span>{{ error }}</span>
      <Button size="sm" variant="ghost" @click="fetchProfiler('reset')">
        {{ t('inspector.retry') }}
      </Button>
    </div>

    <template v-else-if="currentSummary">
      <div class="pinned-overview">
        <div v-if="exchanges.length > 1" class="trend-box">
          <div class="trend-head">
            <div class="trend-caption">
              <span class="trend-title">{{ t('inspector.profiler.trendTitle') }}</span>
              <span class="trend-count">{{ t('inspector.profiler.trendCount', { n: recordedExchanges.length }) }}</span>

              <button
                v-if="hasAuxiliaryToggle"
                type="button"
                class="aux-pill"
                :class="{ 'is-on': includeAuxiliary }"
                @click="toggleAuxiliary"
              >
                {{ t('inspector.profiler.auxiliaryToggle', { n: exchangesRes?.auxiliary_count ?? 0 }) }}
              </button>

              <span v-if="hoveredSummary" class="hover-readout">
                · {{ formatExchangeLabel(hoveredSummary) }} · {{ formatTokens(hoveredSummary.tokens.input) }}
                <template v-if="hoveredSummary.tokens.delta_input !== undefined">
                  ({{ formatSignedTokens(hoveredSummary.tokens.delta_input) }})
                </template>
              </span>
            </div>

            <div class="trend-switches">
              <SegmentedControl
                v-if="chartMetric === 'total'"
                v-model="chartColorMode"
                size="xs"
                :options="chartColorOptions"
              />
              <SegmentedControl
                :model-value="chartMetric"
                size="xs"
                :options="chartMetricOptions"
                @update:model-value="handleChartMetricChange"
              />
            </div>
          </div>

          <div class="trend-bars" role="list">
            <button
              v-for="ex in exchanges"
              :key="ex.id"
              type="button"
              class="bar-slot"
              :class="{
                'is-selected': ex.id === selectedExchangeId,
                'is-compare-base': isDeltaViewVisible && isCustomComparisonActive && ex.id === customCompareBaseId,
                'is-preview': ex.kind === 'next',
                'is-compaction': isCompactedExchange(ex),
              }"
              :aria-label="formatExchangeLabel(ex)"
              @mouseenter="hoveredExchangeId = ex.id"
              @mouseleave="hoveredExchangeId = null"
              @click="handleBarClick($event, ex)"
            >
              <div v-if="chartMetric === 'total'" class="bar-column">
                <span
                  v-if="isCompactedExchange(ex)"
                  class="compaction-mark"
                  aria-hidden="true"
                >
                  ✂
                </span>
                <div class="bar-fill" :style="{ height: `${barScalePct(ex)}%` }">
                  <template v-if="chartColorMode === 'mix'">
                    <span
                      v-for="seg in barRoleStack(ex)"
                      :key="seg.role"
                      class="bar-seg"
                      :data-context-role="seg.role"
                      :style="{ height: `${seg.heightPct}%` }"
                    />
                  </template>
                  <template v-else>
                    <span
                      v-for="seg in barCacheStack(ex)"
                      :key="seg.kind"
                      class="bar-seg"
                      :data-cache-kind="seg.kind"
                      :style="{ height: `${seg.heightPct}%` }"
                    />
                  </template>
                </div>
              </div>

              <div v-else class="delta-column">
                <div class="delta-pos-half">
                  <span
                    v-if="(ex.tokens.delta_input ?? 0) > 0"
                    class="delta-bar is-pos"
                    :style="{ height: `${Math.max(8, (Math.abs(ex.tokens.delta_input ?? 0) / maxAbsDelta) * 100)}%` }"
                  />
                </div>
                <div class="delta-zero-line" />
                <div class="delta-neg-half">
                  <span
                    v-if="(ex.tokens.delta_input ?? 0) < 0"
                    class="delta-bar is-neg"
                    :style="{ height: `${Math.max(8, (Math.abs(ex.tokens.delta_input ?? 0) / maxAbsDelta) * 100)}%` }"
                  />
                </div>
              </div>

              <span class="bar-tick">
                {{ ex.kind === 'next' ? 'Next' : `#${ex.seq ?? ''}` }}
              </span>
            </button>
          </div>

          <div
            v-if="chartMetric === 'total' && chartColorMode === 'cache' && inspectedCacheBreakdown"
            class="cache-legend-row"
          >
            <div class="cache-legend-items">
              <template v-if="hasMeasuredCacheTelemetry && inspectedCacheBreakdown.measured">
                <span class="legend-item">
                  <span class="legend-dot" data-cache-kind="read" />
                  <span>{{ t('inspector.profiler.cacheRead') }}</span>
                  <strong class="legend-val">
                    {{ formatTokens(inspectedCacheBreakdown.hitTokens) }}
                    <template v-if="inspectedCacheBreakdown.hitPct !== null">
                      ({{ inspectedCacheBreakdown.hitPct }}%)
                    </template>
                  </strong>
                </span>

                <span v-if="hasAnyMeasuredCacheWrite || inspectedCacheBreakdown.writeTokens > 0" class="legend-item">
                  <span class="legend-dot" data-cache-kind="write" />
                  <span>{{ t('inspector.profiler.cacheWrite') }}</span>
                  <strong class="legend-val">{{ formatTokens(inspectedCacheBreakdown.writeTokens) }}</strong>
                </span>

                <span class="legend-item">
                  <span class="legend-dot" data-cache-kind="miss" />
                  <span>{{ t('inspector.profiler.cacheMiss') }}</span>
                  <strong class="legend-val">{{ formatTokens(inspectedCacheBreakdown.missTokens) }}</strong>
                </span>
              </template>

              <template v-else>
                <span class="legend-item">
                  <span class="legend-dot" data-cache-kind="read" />
                  <span>{{ t('inspector.profiler.cachePrefixReuse') }}</span>
                  <strong class="legend-val">
                    {{ formatTokens(inspectedCacheBreakdown.hitTokens) }}
                    <template v-if="inspectedCacheBreakdown.hitPct !== null && !inspectedCacheBreakdown.isInitialPrefix">
                      ({{ inspectedCacheBreakdown.hitPct }}%)
                    </template>
                  </strong>
                </span>

                <span v-if="inspectedCacheBreakdown.isInitialPrefix" class="legend-item">
                  <span class="legend-dot" data-cache-kind="init" />
                  <span>{{ t('inspector.profiler.cacheInitPrefix') }}</span>
                  <strong class="legend-val">{{ formatTokens(inspectedCacheBreakdown.writeTokens) }}</strong>
                </span>
                <span v-else class="legend-item">
                  <span class="legend-dot" data-cache-kind="appended" />
                  <span>{{ t('inspector.profiler.cacheAppended') }}</span>
                  <strong class="legend-val">{{ formatTokens(inspectedCacheBreakdown.missTokens) }}</strong>
                </span>
              </template>
            </div>

            <Tooltip
              v-if="!hasMeasuredCacheTelemetry || !inspectedCacheBreakdown.measured"
              :text="t('inspector.profiler.cacheEstimatedHint')"
            >
              <span class="cache-est-badge">{{ t('inspector.profiler.cacheEstimatedBadge') }}</span>
            </Tooltip>
          </div>
        </div>

        <div class="headline-block">
          <div class="headline-numbers">
            <div class="primary-usage">
              <span class="usage-used">{{ formatTokens(currentSummary.tokens.input) }}</span>
              <span v-if="windowMax > 0" class="usage-max">/ {{ formatTokens(windowMax) }}</span>

              <Tooltip v-if="windowShareLabel && windowUsageTooltip" :text="windowUsageTooltip">
                <span class="usage-pct">· {{ windowShareLabel }}</span>
              </Tooltip>
              <span v-else-if="windowShareLabel" class="usage-pct">· {{ windowShareLabel }}</span>

              <span
                v-if="currentSummary.tokens.delta_input !== undefined && currentSummary.tokens.delta_input !== 0"
                class="delta-pill"
                :class="{ 'is-compacted': currentSummary.tokens.delta_input < 0 }"
              >
                {{
                  currentSummary.tokens.delta_input < 0
                    ? `✂ ${formatSignedTokens(currentSummary.tokens.delta_input)}`
                    : formatSignedTokens(currentSummary.tokens.delta_input)
                }}
              </span>

              <Badge
                v-if="currentSummary.status === 'failed'"
                size="sm"
                variant="danger"
              >
                {{ t('inspector.profiler.failedBadge') }}
              </Badge>
            </div>

            <div v-if="hasStepperControls" class="stepper-row">
              <template v-if="exchanges.length > 1">
                <div class="stepper-controls">
                  <IconButton
                    size="sm"
                    class="step-nav-btn"
                    :disabled="selectedIndex <= 0"
                    :label="t('inspector.profiler.prevRequest')"
                    :tooltip="t('inspector.profiler.prevRequest')"
                    @click="stepExchange(-1)"
                  >
                    <Icon name="arrow-left" size="sm" />
                  </IconButton>

                  <Select
                    size="sm"
                    class="exchange-picker"
                    :model-value="selectedExchangeId"
                    :options="exchangeSelectOptions"
                    :aria-label="t('inspector.profiler.trendTitle')"
                    @update:model-value="selectExchange"
                  />

                  <IconButton
                    size="sm"
                    class="step-nav-btn"
                    :disabled="selectedIndex < 0 || selectedIndex >= exchanges.length - 1"
                    :label="t('inspector.profiler.nextRequest')"
                    :tooltip="t('inspector.profiler.nextRequest')"
                    @click="stepExchange(1)"
                  >
                    <Icon name="arrow-right" size="sm" />
                  </IconButton>

                  <button
                    v-if="isPinnedHistorical"
                    type="button"
                    class="live-pill-btn"
                    @click="jumpToLive"
                  >
                    {{ t('inspector.profiler.jumpLive') }}
                  </button>
                </div>
              </template>

              <button
                v-else-if="hasAuxiliaryToggle"
                type="button"
                class="aux-pill"
                :class="{ 'is-on': includeAuxiliary }"
                @click="toggleAuxiliary"
              >
                {{ t('inspector.profiler.auxiliaryToggle', { n: exchangesRes?.auxiliary_count ?? 0 }) }}
              </button>
            </div>
          </div>

          <div class="window-bar" :aria-label="t('inspector.composition')">
            <Tooltip v-for="seg in orderedRoleSegments" :key="seg.role" :text="seg.label">
              <button
                type="button"
                class="window-seg"
                :data-context-role="seg.role"
                :style="{ width: seg.width }"
                :aria-label="seg.label"
                @click="handleRoleBarClick(seg.role)"
              />
            </Tooltip>
            <span class="window-free" />
          </div>

          <div
            v-if="
              currentSummary.tokens.output !== undefined ||
              currentCachePct !== null ||
              currentSummary.cache_break ||
              currentSummary.timing?.ttft_ms !== undefined ||
              currentSummary.timing?.duration_ms !== undefined
            "
            class="secondary-metrics"
          >
            <span v-if="currentSummary.tokens.output !== undefined" class="sec-metric">
              {{ t('inspector.profiler.outputMetric', { n: formatTokens(currentSummary.tokens.output) }) }}
            </span>

            <span
              v-if="currentSummary.cache_break"
              class="sec-metric is-warn"
            >
              ⚠ {{ t('inspector.profiler.cacheBreakBadge') }}
              <template v-if="currentCachePct !== null">({{ currentCachePct }}%)</template>
            </span>
            <span v-else-if="currentCachePct !== null" class="sec-metric">
              {{
                t('inspector.profiler.cacheHitMetric', {
                  pct: currentCachePct,
                  n: formatTokens(currentSummary.tokens.cache_read ?? 0),
                })
              }}
            </span>

            <span v-if="currentSummary.timing?.ttft_ms !== undefined" class="sec-metric">
              {{ t('inspector.profiler.ttftMetric', { ms: formatDurationMs(currentSummary.timing.ttft_ms) }) }}
            </span>
            <span v-else-if="currentSummary.timing?.duration_ms !== undefined" class="sec-metric">
              {{ t('inspector.profiler.durationMetric', { ms: formatDurationMs(currentSummary.timing.duration_ms) }) }}
            </span>
          </div>
        </div>
      </div>

      <div v-if="!activeDetail && detailLoading" class="profiler-state">
        <Spinner size="sm" />
      </div>

      <template v-else-if="activeDetail && effectiveDiagnosticsDetail">
        <div v-if="isDualColumn" class="dual-workbench">
          <div class="dual-col dual-left">
            <Tabs
              class="profiler-tabs"
              :model-value="leftBrowseMode"
              :options="leftBrowseTabOptions"
              @update:model-value="selectLeftBrowseTab"
            />
            <ScrollArea class="dual-scroll">
              <ContextCategoryBrowser
                :mode="leftBrowseMode"
                :items="activeDetail.items"
                :role-summaries="activeDetail.exchange.groups"
                :tools-audit="activeDetail.tools_audit"
                :tools="activeDetail.tools"
                :models="client.models?.value"
                :show-call-counts="!isLegacyFallbackMode && recordedExchanges.length > 0"
                :total-input-tokens="activeDetail.exchange.tokens.input"
                :window-max="windowMax"
                :focused-role="focusedRole"
                @clear-focus-role="focusedRole = null"
                @inspect="handleInspect"
              />
            </ScrollArea>
          </div>

          <div class="dual-col dual-right">
            <Tabs
              class="profiler-tabs"
              :model-value="activeDiagTab"
              :options="diagTabOptions"
              @update:model-value="selectRightDiagTab"
            />
            <ScrollArea class="dual-scroll">
              <ContextDiagnosticsTabs
                :tab="activeDiagTab"
                :detail="effectiveDiagnosticsDetail"
                :events="exchangesRes?.events ?? []"
                :exchanges="exchanges"
                :compare-base-id="customCompareBaseId"
                :is-custom-compare="isCustomComparisonActive"
                :compare-loading="compareLoading"
                @jump-exchange="selectExchange"
                @inspect="handleInspect"
                @select-compare-pair="handleSelectComparePair"
                @reset-compare-base="resetCompareBase"
              />
            </ScrollArea>
          </div>
        </div>

        <div v-else class="single-workbench">
          <Tabs
            :model-value="activeTab"
            class="profiler-tabs"
            :options="narrowTabOptions"
            @update:model-value="selectNarrowTab"
          />
          <ScrollArea class="single-scroll">
            <ContextCategoryBrowser
              v-if="activeTab === 'sequence' || activeTab === 'category'"
              :mode="activeTab"
              :items="activeDetail.items"
              :role-summaries="activeDetail.exchange.groups"
              :tools-audit="activeDetail.tools_audit"
              :tools="activeDetail.tools"
              :models="client.models?.value"
              :show-call-counts="!isLegacyFallbackMode && recordedExchanges.length > 0"
              :total-input-tokens="activeDetail.exchange.tokens.input"
              :window-max="windowMax"
              :focused-role="focusedRole"
              @clear-focus-role="focusedRole = null"
              @inspect="handleInspect"
            />
            <ContextDiagnosticsTabs
              v-else
              :tab="activeTab"
              :detail="effectiveDiagnosticsDetail"
              :events="exchangesRes?.events ?? []"
              :exchanges="exchanges"
              :compare-base-id="customCompareBaseId"
              :is-custom-compare="isCustomComparisonActive"
              :compare-loading="compareLoading"
              @jump-exchange="selectExchange"
              @inspect="handleInspect"
              @select-compare-pair="handleSelectComparePair"
              @reset-compare-base="resetCompareBase"
            />
          </ScrollArea>
        </div>
      </template>

      <ContextItemDialog
        v-if="dialogState && activeDialogEntity"
        :entity="activeDialogEntity"
        :index="dialogState.index"
        :total="dialogState.entities.length"
        :hydrating="isDialogHydrating"
        :models="client.models?.value"
        @close="closeDialog"
        @navigate="navigateDialog"
        @jump-exchange="selectExchange"
      />
    </template>
  </section>
</template>

<style scoped>
.context-profiler {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  -webkit-app-region: no-drag;
}

.aux-pill {
  height: 22px;
  padding: 0 var(--space-2);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: 11px;
  font-family: var(--font-ui);
  cursor: pointer;
}

.aux-pill.is-on {
  background: var(--color-selected);
  color: var(--color-text);
  border-color: var(--color-line-strong);
}

.profiler-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-6);
  color: var(--color-text-muted);
}

.profiler-state.is-error {
  color: var(--color-danger);
}

.pinned-overview {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2-5);
  padding: var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
}

.stepper-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
}

.stepper-controls {
  display: flex;
  align-items: center;
  gap: var(--space-05);
  min-width: 0;
}

.step-nav-btn {
  flex: none;
}

.exchange-picker {
  width: auto;
  min-width: 0;
  max-width: 190px;
  flex: 0 1 auto;
  height: 24px;
}

.exchange-picker :deep(.ui-select__trigger) {
  padding: 0 var(--space-2);
  border-radius: var(--radius-xs);
  border-color: var(--color-line);
  background: var(--color-fill-1);
  font-size: 11.5px;
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
}

.exchange-picker :deep(.ui-select__trigger:hover:not(:disabled)) {
  background: var(--color-hover);
  border-color: var(--color-line-strong);
}

.live-pill-btn {
  flex: none;
  height: 22px;
  padding: 0 var(--space-2);
  border: var(--p-hairline) solid var(--color-accent-bd);
  border-radius: var(--radius-full);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: 11px;
  font-family: var(--font-ui);
  font-weight: var(--weight-medium);
  cursor: pointer;
}

.headline-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}

.headline-numbers {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
  font-variant-numeric: tabular-nums;
}

.primary-usage {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  min-width: 0;
}

.usage-used {
  font-size: 18px;
  line-height: 1.2;
  font-weight: var(--weight-section-label);
  letter-spacing: -0.02em;
  color: var(--color-text);
}

.usage-max {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}

.delta-pill {
  padding: 1px var(--space-2);
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
}

.delta-pill.is-compacted {
  background: var(--color-success-soft);
  color: var(--color-success);
  font-weight: var(--weight-medium);
}

.usage-pct {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  cursor: default;
}

.window-bar {
  display: flex;
  gap: 1px;
  height: var(--space-1-5);
  overflow: hidden;
}

.window-seg,
.window-free {
  display: block;
  height: 100%;
  border-radius: var(--radius-context-segment);
}

.window-seg {
  flex: none;
  min-width: var(--space-1);
  border: 0;
  padding: 0;
  background: var(--context-color, var(--color-text-faint));
  cursor: pointer;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.window-seg:hover {
  opacity: 0.8;
}

.window-free {
  flex: 1;
  min-width: 0;
  background: var(--color-fill-2);
}

.secondary-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.sec-metric {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.sec-metric + .sec-metric::before {
  content: '·';
  margin-right: var(--space-1);
  color: var(--color-text-faint);
}

.sec-metric.is-warn {
  color: var(--color-warning);
  font-weight: var(--weight-medium);
}

.trend-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  padding-bottom: var(--space-2);
  border-bottom: var(--p-hairline) solid var(--color-line);
}

.trend-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: 22px;
}

.trend-caption {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
  font-variant-numeric: tabular-nums;
}

.trend-title {
  flex: none;
  font-size: 11.5px;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.trend-count {
  flex: none;
  font-size: 11px;
  color: var(--color-text-faint);
}

.hover-readout {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.trend-switches {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.trend-bars {
  display: flex;
  align-items: stretch;
  gap: 3px;
  height: 76px;
  padding: var(--space-1-5) var(--space-1) var(--space-05);
  border-radius: var(--radius-sm);
  background: var(--color-fill-1);
  border: var(--p-hairline) solid var(--color-line);
  overflow-x: auto;
  overflow-y: hidden;
}

.bar-slot {
  position: relative;
  flex: 1 1 0;
  min-width: 16px;
  max-width: 34px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: var(--space-05) 1px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  cursor: pointer;
}

.bar-slot:hover {
  background: var(--color-hover);
}

.bar-slot.is-selected {
  background: var(--color-selected);
  box-shadow: inset 0 0 0 1px var(--color-accent-bd);
}

.bar-slot.is-compare-base {
  background: var(--color-warning-soft);
  box-shadow: inset 0 0 0 1px var(--color-warning-bd);
}

.bar-slot.is-compare-base .bar-tick {
  color: var(--color-warning);
  font-weight: var(--weight-section-label);
}

.bar-column {
  flex: 1;
  width: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
}

.compaction-mark {
  flex: none;
  font-size: 9px;
  line-height: 1;
  margin-bottom: 1px;
  color: var(--color-success);
}

.bar-fill {
  width: 100%;
  min-height: 3px;
  display: flex;
  flex-direction: column-reverse;
  justify-content: flex-start;
  border-radius: 2px 2px 0 0;
  overflow: hidden;
  box-sizing: border-box;
}

.bar-slot.is-preview .bar-fill {
  opacity: 0.72;
  border: 1px dashed var(--color-line-strong);
}

.bar-seg {
  width: 100%;
  background: var(--context-color, var(--color-accent));
}

.bar-seg[data-cache-kind="read"],
.legend-dot[data-cache-kind="read"] {
  background: color-mix(in srgb, var(--color-success) 78%, var(--color-bg));
}

.bar-seg[data-cache-kind="write"],
.legend-dot[data-cache-kind="write"] {
  background: var(--color-warning);
}

.bar-seg[data-cache-kind="init"],
.legend-dot[data-cache-kind="init"] {
  background: color-mix(in srgb, var(--color-accent) 42%, var(--color-fill-2));
}

.bar-seg[data-cache-kind="appended"],
.legend-dot[data-cache-kind="appended"] {
  background: var(--color-accent);
}

.bar-seg[data-cache-kind="miss"],
.legend-dot[data-cache-kind="miss"] {
  background: color-mix(in srgb, var(--color-text-muted) 42%, transparent);
}

.cache-legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: 2px var(--space-05) 0;
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.cache-legend-items {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  flex: none;
}

.legend-val {
  font-family: var(--font-mono);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.cache-est-badge {
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-xs);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-fill-1);
  color: var(--color-text-faint);
  font-size: 10.5px;
  cursor: default;
}

.delta-column {
  flex: 1;
  width: 100%;
  display: flex;
  flex-direction: column;
}

.delta-pos-half {
  flex: 1;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.delta-zero-line {
  height: 1px;
  width: 100%;
  background: var(--color-line-strong);
}

.delta-neg-half {
  flex: 1;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}

.delta-bar {
  width: 82%;
  border-radius: 2px;
}

.delta-bar.is-pos {
  background: var(--color-accent);
}

.delta-bar.is-neg {
  background: var(--color-success);
}

.bar-tick {
  font-family: var(--font-mono);
  font-size: 9.5px;
  line-height: 1;
  color: var(--color-text-faint);
  white-space: nowrap;
}

.bar-slot.is-selected .bar-tick {
  color: var(--color-text);
  font-weight: var(--weight-section-label);
}

.single-workbench {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.profiler-tabs {
  flex: none;
  padding: 0 var(--space-3);
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}

.profiler-tabs::-webkit-scrollbar {
  display: none;
}

.profiler-tabs :deep(.ui-tabs__item) {
  flex: none;
  white-space: nowrap;
  padding: var(--space-2) var(--space-2);
  font-size: var(--text-xs);
}

.single-scroll {
  flex: 1;
  min-height: 0;
}

.dual-workbench {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(340px, 46%) minmax(360px, 54%);
}

.dual-col {
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.dual-left {
  border-right: var(--p-hairline) solid var(--color-line);
}

.dual-scroll {
  flex: 1;
  min-height: 0;
}
</style>
