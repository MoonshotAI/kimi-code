<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  IconButton,
  ScrollArea,
  Skeleton,
  Tooltip,
} from '@moonshot-ai/app-ui';
import { sessionObservationOptions, useKimiWebClient } from '@moonshot-ai/app-client/client';
import { sessionInfoStore } from '@moonshot-ai/app-client/stores';
import {
  formatTokenEstimate,
  formatTokenShare,
  formatTokens,
  isFindKeyEvent,
  modelDisplayName,
} from '@moonshot-ai/app-core/lib';
import type {
  ReadRequestOptions,
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextExchangesResponse,
} from '@moonshot-ai/app-core/api';
import ContextCategoryBrowser from './ContextCategoryBrowser.vue';
import ContextDiagnosticsTabs from './ContextDiagnosticsTabs.vue';
import ContextItemDialog from './ContextItemDialog.vue';
import {
  CONTEXT_ROLE_ORDER,
  buildContextPages,
  buildContextTimelineChapters,
  buildExchangeBriefDigests,
  buildMetricSparkline,
  cacheHitPercent,
  useContextExchangeClient,
  computeSessionTelemetrySummary,
  exchangeModelId,
  exchangeTps,
  formatDurationMs,
  formatExchangeScope,
  formatSignedTokens,
  formatTps,
  multiStepTurnIds,
  truncateBriefSnippet,
  type ContextPage,
  type ContextTimelineChapter,
  type ContextTocAnchor,
  type InspectableEntity,
  type MetricSparklineGeometry,
  type MetricSparklineSample,
  type TranslateFn,
} from './contextProfilerHelpers';

type ViewMode = 'visual' | 'wire';

const DUAL_COLUMN_WIDTH = 880;
const RUNNING_REFRESH_MIN_INTERVAL_MS = 350;

const props = defineProps<{
  sessionId: string;
  initialWidth?: number;
}>();

const { t } = useI18n();
const translate: TranslateFn = (key, params) =>
  typeof params === 'string' ? t(key, params) : t(key, params ?? {});
const client = useKimiWebClient();
const exchangeClient = useContextExchangeClient();
const infoStore = sessionInfoStore();

const rootRef = ref<HTMLElement | null>(null);
const barHoverRef = ref<HTMLElement | null>(null);
const barHoverPositioned = ref(false);
const barHoverStyle = ref<Record<string, string>>({});
const panelWidth = ref(props.initialWidth ?? 0);
const loading = ref(false);
const detailLoading = ref(false);
const error = ref('');

const unsupportedLedgerEndpoint = ref(false);
const exchangesRes = shallowRef<SessionContextExchangesResponse | null>(null);
const activeDetail = shallowRef<SessionContextExchangeDetail | null>(null);
const pinnedExchangeId = ref<string | null>(null);
const hoveredExchangeId = ref<string | null>(null);
const hoveredLegendRole = ref<string | null>(null);

const activeView = ref<ViewMode>('visual');
const focusedTocAnchor = shallowRef<ContextTocAnchor | null>(null);
const scrollSpyChapterId = ref<string | null>(null);
const tocPopoverOpen = ref(false);
const collapsedChapterIds = ref<Set<string>>(new Set());
const wireStepFilter = ref<{ label: string; exchangeIds: string[] } | null>(null);
const selectedRoles = ref<string[]>([]);
const searchQuery = ref('');
const wireSearchQuery = ref('');
const dialogState = ref<{ entities: InspectableEntity[]; index: number } | null>(null);
const panelHasRecentInteraction = ref(false);

const detailCache = new Map<string, SessionContextExchangeDetail>();
let listReqSeq = 0;
let detailReqSeq = 0;
let resizeObserver: ResizeObserver | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshInFlight = false;
let refreshQueued = false;
let refreshDeferredForDialog = false;
let lastRefreshCompletedAt = 0;
let programmaticTocScrollUntil = 0;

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

function isEditableTarget(el: Element | null): boolean {
  if (!el) return false;
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return true;
  }
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return Boolean(
    el.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], .xterm',
    ),
  );
}

function isExternalInteractiveFocus(el: Element | null, root: HTMLElement): boolean {
  if (!el || el === document.body || el === document.documentElement) return false;
  if (root.contains(el)) return false;
  return Boolean(
    el.closest(
      'button, a[href], summary, [role="tab"], [role="switch"], [role="radio"], [role="slider"], [role="separator"], [role="menuitem"], [role="option"], [role="listbox"], [tabindex]:not([tabindex="-1"])',
    ),
  );
}

function handleWindowPointerDown(ev: PointerEvent): void {
  const target = ev.target instanceof Element ? ev.target : null;
  const root = rootRef.value;
  panelHasRecentInteraction.value = Boolean(root && target && root.contains(target));
  if (!tocPopoverOpen.value) return;
  if (target?.closest('.toc-popover-wrap')) return;
  tocPopoverOpen.value = false;
  hoveredExchangeId.value = null;
}

function shouldHandlePanelFind(ev: KeyboardEvent): boolean {
  if (!(isFindKeyEvent(ev, true) || isFindKeyEvent(ev, false))) return false;
  if (dialogState.value !== null) return false;
  const root = rootRef.value;
  if (!root || !root.isConnected || root.closest('[inert], [hidden], [aria-hidden="true"]')) {
    return false;
  }
  if (
    document.querySelector(
      '.ui-dialog:not([inert]), [role="dialog"]:not([inert]), [role="listbox"]',
    )
  ) {
    return false;
  }
  const eventEl = ev.target instanceof Element ? ev.target : null;
  const activeEl = document.activeElement;
  if ((eventEl && root.contains(eventEl)) || (activeEl && root.contains(activeEl))) {
    return true;
  }
  if (
    panelHasRecentInteraction.value &&
    !isEditableTarget(activeEl) &&
    !isExternalInteractiveFocus(activeEl, root)
  ) {
    return true;
  }
  return false;
}

function focusActivePanelSearch(): void {
  const root = rootRef.value;
  if (!root) return;
  tocPopoverOpen.value = false;
  hoveredExchangeId.value = null;

  let input: HTMLInputElement | null = null;
  if (isDualColumn.value) {
    const activeEl = document.activeElement;
    const inRight = Boolean(activeEl && root.querySelector('.dual-right')?.contains(activeEl));
    input = root.querySelector<HTMLInputElement>(
      inRight ? '.dual-right .ctx-search-input' : '.dual-left .ctx-search-input',
    );
  } else {
    input = root.querySelector<HTMLInputElement>('.single-workbench .ctx-search-input');
  }
  if (!input) {
    input = root.querySelector<HTMLInputElement>('.ctx-search-input');
  }
  if (!input) return;
  input.focus({ preventScroll: true });
  input.select();
}

function handleWindowCaptureKeyDown(ev: KeyboardEvent): void {
  if (ev.defaultPrevented || ev.isComposing) return;
  if (shouldHandlePanelFind(ev)) {
    ev.preventDefault();
    ev.stopPropagation();
    focusActivePanelSearch();
  }
}

onMounted(() => {
  syncPanelWidth();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => syncPanelWidth());
    if (rootRef.value) resizeObserver.observe(rootRef.value);
  }
  window.addEventListener('keydown', handleWindowCaptureKeyDown, true);
  window.addEventListener('keydown', handleWindowKeyDown);
  window.addEventListener('pointerdown', handleWindowPointerDown);
  const active = document.activeElement;
  const isKeyboardTabFocus =
    active instanceof HTMLElement &&
    active.getAttribute('role') === 'tab' &&
    active.matches(':focus-visible');
  if (
    !isEditableTarget(active) &&
    !isKeyboardTabFocus &&
    !document.querySelector(
      '.ui-dialog:not([inert]), [role="dialog"]:not([inert]), [role="menu"], [role="listbox"]',
    )
  ) {
    rootRef.value?.focus({ preventScroll: true });
    panelHasRecentInteraction.value = true;
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowCaptureKeyDown, true);
  window.removeEventListener('keydown', handleWindowKeyDown);
  window.removeEventListener('pointerdown', handleWindowPointerDown);
  cancelScheduledRefresh();
  resizeObserver?.disconnect();
  resizeObserver = null;
});

const exchanges = computed<SessionContextExchangeSummary[]>(() => exchangesRes.value?.exchanges ?? []);

const recordedExchanges = computed(() =>
  exchanges.value.filter((ex) => ex.kind !== 'next'),
);

const isUnrecordedSession = computed(
  () => unsupportedLedgerEndpoint.value || Boolean(exchangesRes.value?.legacy_history),
);

function pickDefaultExchangeId(list: SessionContextExchangesResponse | null): string {
  const listExchanges = list?.exchanges ?? [];
  const latest = listExchanges.at(-1);
  if (!latest) return 'next';
  const lastTurn = listExchanges.findLast((ex) => ex.kind === 'turn' && ex.epoch === latest.epoch);
  return lastTurn?.id ?? latest.id;
}

const defaultLiveExchangeId = computed<string>(() =>
  pickDefaultExchangeId(exchangesRes.value),
);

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

function resolveModelName(rawModel: string | undefined): string | undefined {
  if (!rawModel) return undefined;
  return modelDisplayName(rawModel, client.models?.value) ?? rawModel;
}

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
  const cacheable = isCacheableExchange(summaryItem);
  if (cacheable && detailCache.has(cacheKey)) {
    return detailCache.get(cacheKey)!;
  }

  const det = await exchangeClient.getExchangeDetail(sid, exchangeId, options);
  if (!det) return null;
  if (cacheable) detailCache.set(cacheKey, det);
  return det;
}

async function fetchDetail(sid: string, exchangeId: string, options?: ReadRequestOptions): Promise<void> {
  const cacheKey = `${sid}:${exchangeId}`;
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

async function fetchProfiler(mode: 'reset' | 'refresh', options?: ReadRequestOptions): Promise<void> {
  const sid = props.sessionId;
  if (!sid) {
    exchangesRes.value = null;
    activeDetail.value = null;
    unsupportedLedgerEndpoint.value = false;
    loading.value = false;
    error.value = '';
    return;
  }

  const seq = ++listReqSeq;
  if (mode === 'reset') loading.value = true;
  error.value = '';

  if (!exchangeClient.hasExchangeEndpoints()) {
    unsupportedLedgerEndpoint.value = true;
    exchangesRes.value = null;
    activeDetail.value = null;
    if (seq === listReqSeq) loading.value = false;
    return;
  }

  try {
    const res = await exchangeClient.listExchanges(sid, options);
    if (seq !== listReqSeq || props.sessionId !== sid) return;

    unsupportedLedgerEndpoint.value = false;
    const hasRecorded = res.exchanges.some((e) => e.kind !== 'next');
    if (res.legacy_history || !hasRecorded) {
      exchangesRes.value = res;
      activeDetail.value = null;
      return;
    }

    const defaultId = pickDefaultExchangeId(res);
    const targetId =
      pinnedExchangeId.value && res.exchanges.some((e) => e.id === pinnedExchangeId.value)
        ? pinnedExchangeId.value
        : defaultId;
    const targetSummary = res.exchanges.find((e) => e.id === targetId);
    const det = await resolveExchangeDetail(sid, targetId, targetSummary, options);
    if (seq !== listReqSeq || props.sessionId !== sid) return;
    exchangesRes.value = res;
    if (det && activeDetail.value !== det) {
      activeDetail.value = det;
    }
    if (targetId !== defaultId) {
      const liveSummary = res.exchanges.find((e) => e.id === defaultId);
      void resolveExchangeDetail(sid, defaultId, liveSummary, options);
    }
  } catch (err) {
    if (seq !== listReqSeq || props.sessionId !== sid) return;
    if (err instanceof Error && err.name === 'AbortError') return;
    if (isNotFoundOrUnsupported(err)) {
      unsupportedLedgerEndpoint.value = true;
      exchangesRes.value = null;
      activeDetail.value = null;
      return;
    }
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

function handleInspect(entities: InspectableEntity[], index: number): void {
  const target = entities[index];
  if (!target) return;
  dialogState.value = { entities: [...entities], index };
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
}

const activeDialogEntity = computed<InspectableEntity | null>(() => {
  const cur = dialogState.value;
  if (!cur) return null;
  return cur.entities[cur.index] ?? null;
});

function selectExchange(exchangeId: string): void {
  if (!props.sessionId) return;
  hoveredExchangeId.value = null;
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

function handleRequestChipClick(ex: SessionContextExchangeSummary): void {
  if (
    ex.id === selectedExchangeId.value &&
    pinnedExchangeId.value !== null &&
    ex.id !== defaultLiveExchangeId.value
  ) {
    jumpToLive();
    return;
  }
  selectExchange(ex.id);
}

function stepExchange(dir: -1 | 1): void {
  if (selectedIndex.value < 0) return;
  const nextIdx = selectedIndex.value + dir;
  const target = exchanges.value[nextIdx];
  if (target) selectExchange(target.id);
}

function handleWindowKeyDown(ev: KeyboardEvent): void {
  if (ev.defaultPrevented || ev.isComposing) return;
  if (ev.key === 'Escape' && tocPopoverOpen.value) {
    ev.preventDefault();
    tocPopoverOpen.value = false;
    hoveredExchangeId.value = null;
    return;
  }
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
  if (
    isUnrecordedSession.value ||
    recordedExchanges.value.length === 0 ||
    exchanges.value.length <= 1 ||
    dialogState.value !== null
  ) {
    return;
  }

  const root = rootRef.value;
  if (!root || !root.isConnected || root.closest('[inert], [hidden], [aria-hidden="true"]')) {
    return;
  }
  if (
    document.querySelector(
      '.ui-dialog:not([inert]), [role="dialog"]:not([inert]), [role="listbox"]',
    )
  ) {
    return;
  }

  const eventEl = ev.target instanceof Element ? ev.target : null;
  const activeEl = document.activeElement;
  if (isEditableTarget(eventEl) || isEditableTarget(activeEl)) return;

  const focusContextEl =
    eventEl && eventEl !== document.body && eventEl !== document.documentElement
      ? eventEl
      : activeEl;
  if (isExternalInteractiveFocus(focusContextEl, root)) return;

  ev.preventDefault();
  stepExchange(ev.key === 'ArrowLeft' ? -1 : 1);
}

function handleSearchInputKeyDown(ev: KeyboardEvent, target: 'browser' | 'wire' | 'single'): void {
  if (ev.isComposing || ev.key !== 'Escape') return;
  ev.preventDefault();
  ev.stopPropagation();
  if (target === 'wire') {
    if (wireSearchQuery.value) {
      wireSearchQuery.value = '';
      return;
    }
  } else if (target === 'browser') {
    if (searchQuery.value) {
      searchQuery.value = '';
      return;
    }
  } else if (activeSearchQuery.value) {
    activeSearchQuery.value = '';
    return;
  }
  (ev.currentTarget as HTMLElement | null)?.blur();
  rootRef.value?.focus({ preventScroll: true });
}

function focusSearchLabel(ev: MouseEvent): void {
  const target = ev.target instanceof Element ? ev.target : null;
  if (target?.closest('.ctx-search-clear')) return;
  const label = ev.currentTarget instanceof HTMLElement ? ev.currentTarget : null;
  label?.querySelector<HTMLInputElement>('.ctx-search-input')?.focus();
}

function jumpToLive(): void {
  hoveredExchangeId.value = null;
  pinnedExchangeId.value = null;
  if (props.sessionId) {
    void fetchDetail(props.sessionId, defaultLiveExchangeId.value);
  }
}

watch(
  () => props.sessionId,
  () => {
    cancelScheduledRefresh();
    refreshQueued = false;
    refreshDeferredForDialog = false;
    lastRefreshCompletedAt = 0;
    unsupportedLedgerEndpoint.value = false;
    pinnedExchangeId.value = null;
    hoveredExchangeId.value = null;
    hoveredLegendRole.value = null;
    focusedTocAnchor.value = null;
    scrollSpyChapterId.value = null;
    tocPopoverOpen.value = false;
    collapsedChapterIds.value = new Set();
    wireStepFilter.value = null;
    selectedRoles.value = [];
    searchQuery.value = '';
    wireSearchQuery.value = '';
    dialogState.value = null;
    exchangesRes.value = null;
    activeDetail.value = null;
    detailCache.clear();
    void fetchProfiler('reset');
  },
  { immediate: true },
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

const exchangeDigests = computed(() => buildExchangeBriefDigests(exchanges.value));
const multiStepTurns = computed(() => multiStepTurnIds(exchanges.value));

function formatExchangeLabel(ex: SessionContextExchangeSummary): string {
  if (ex.kind === 'next') return t('inspector.profiler.nextPreviewLabel');
  const seq = ex.seq ?? 1;
  if (ex.kind === 'compaction') return `✂ ${t('inspector.profiler.compactionRequest', { seq })}`;
  const base = t('inspector.profiler.requestLabel', { seq });
  const scope = formatExchangeScope(ex, multiStepTurns.value, translate);
  return scope ? `${base} · ${scope}` : base;
}

function formatExchangeShortTag(ex: SessionContextExchangeSummary): string {
  if (ex.kind === 'next') return t('inspector.profiler.nextPreviewShort');
  const seq = ex.seq ?? 1;
  return ex.kind === 'compaction' ? `✂ #${seq}` : `#${seq}`;
}

interface BarHoverCardData {
  title: string;
  tokens: string;
  metricsText?: string;
  userText?: string;
  replyRole: 'assistant' | 'compaction' | 'danger';
  replyLabel?: string;
  replyText?: string;
  cacheBreakText?: string;
}

function buildExchangeHoverMetrics(ex: SessionContextExchangeSummary): string | undefined {
  if (ex.kind === 'next') return undefined;
  const parts: string[] = [];
  const modelLabel = resolveModelName(exchangeModelId(ex));
  if (modelLabel) {
    parts.push(modelLabel);
  }
  const pct = cacheHitPercent(ex);
  if (pct !== null) {
    parts.push(`${t('inspector.profiler.chartCache')} ${pct}%`);
  }
  if (ex.timing?.ttft_ms !== undefined) {
    parts.push(t('inspector.profiler.ttftMetric', { ms: formatDurationMs(ex.timing.ttft_ms) }));
  }
  const tps = exchangeTps(ex);
  if (tps !== null) {
    parts.push(t('inspector.profiler.tpsMetric', { tps: formatTps(tps) }));
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function extractCachedAssistantReplyText(exchangeId: string): string | undefined {
  const sidPrefix = props.sessionId ? `${props.sessionId}:${exchangeId}` : exchangeId;
  const det =
    (activeDetail.value?.exchange.id === exchangeId ? activeDetail.value : undefined) ??
    detailCache.get(sidPrefix) ??
    detailCache.get(exchangeId);
  const rawMsg = det?.response_meta?.assistant_message;
  if (!rawMsg || typeof rawMsg !== 'object' || Array.isArray(rawMsg)) return undefined;
  const content = (rawMsg as Record<string, unknown>)['content'];
  if (typeof content !== 'string') return undefined;
  const trimmed = content.trim();
  return trimmed.length > 0 ? truncateBriefSnippet(trimmed, 96) : undefined;
}

const hoveredBarCard = computed<BarHoverCardData | null>(() => {
  const id = hoveredExchangeId.value;
  if (!id) return null;
  const ex = exchanges.value.find((e) => e.id === id);
  if (!ex) return null;

  const title = formatExchangeLabel(ex);
  const tokens = formatTokens(ex.tokens.input);
  const metricsText = buildExchangeHoverMetrics(ex);
  const digest = exchangeDigests.value.get(ex.id);
  const cacheBreakText = ex.cache_break
    ? t(`inspector.profiler.cacheBreakReason.${ex.cache_break.reason}`)
    : undefined;
  const baseCard = {
    title,
    tokens,
    ...(metricsText ? { metricsText } : {}),
    ...(cacheBreakText ? { cacheBreakText } : {}),
  };

  if (ex.kind === 'compaction') {
    const compactionText = digest?.outputText ?? digest?.entered;
    return {
      ...baseCard,
      replyRole: 'compaction',
      ...(compactionText
        ? {
            replyLabel: t('inspector.profiler.briefCompactionOut'),
            replyText: compactionText,
          }
        : {}),
    };
  }

  const userText = digest?.prompt;

  if (ex.kind === 'next') {
    if (ex.status === 'in_flight' || client.activity.value === 'running') {
      return {
        title,
        tokens,
        ...(userText ? { userText } : {}),
        replyRole: 'assistant',
        replyLabel: t('inspector.profiler.briefReplyShort'),
        replyText: t('inspector.profiler.briefRunningDetail'),
      };
    }
    const lastTurn = recordedExchanges.value.findLast((entry) => entry.kind === 'turn');
    const lastDigest = lastTurn ? exchangeDigests.value.get(lastTurn.id) : undefined;
    const cachedPrevReply = lastTurn ? extractCachedAssistantReplyText(lastTurn.id) : undefined;
    const prevReply = cachedPrevReply ?? lastDigest?.outputText;
    const prevIsTool = !cachedPrevReply && lastDigest?.outputKind === 'tool_call';
    return {
      title,
      tokens,
      ...(userText ? { userText } : {}),
      replyRole: 'assistant',
      ...(prevReply
        ? {
            replyLabel: prevIsTool
              ? t('inspector.profiler.briefToolShort')
              : t('inspector.profiler.briefReplyShort'),
            replyText: prevReply,
          }
        : {}),
    };
  }

  const cachedReplyText = extractCachedAssistantReplyText(ex.id);
  if (cachedReplyText) {
    return {
      ...baseCard,
      ...(userText ? { userText } : {}),
      replyRole: 'assistant',
      replyLabel: t('inspector.profiler.briefReplyShort'),
      replyText: cachedReplyText,
    };
  }

  if (digest?.outputKind === 'reply' && digest.outputText) {
    return {
      ...baseCard,
      ...(userText ? { userText } : {}),
      replyRole: 'assistant',
      replyLabel: t('inspector.profiler.briefReplyShort'),
      replyText: digest.outputText,
    };
  }

  if (digest?.outputKind === 'tool_call' && digest.outputText) {
    return {
      ...baseCard,
      ...(userText ? { userText } : {}),
      replyRole: 'assistant',
      replyLabel: t('inspector.profiler.briefToolShort'),
      replyText: digest.outputText,
    };
  }

  if (digest?.outputKind === 'failed' || ex.status === 'failed') {
    return {
      ...baseCard,
      ...(userText ? { userText } : {}),
      replyRole: 'danger',
      replyLabel: t('inspector.profiler.failedBadge'),
      replyText: digest?.outputText || t('inspector.profiler.briefFailedDetail'),
    };
  }

  return {
    ...baseCard,
    ...(userText ? { userText } : {}),
    replyRole: 'assistant',
  };
});

function positionBarHoverCard(): void {
  const id = hoveredExchangeId.value;
  const root = rootRef.value;
  const card = barHoverRef.value;
  if (!id || !root || !card) {
    barHoverPositioned.value = false;
    return;
  }
  const slotEl = [...root.querySelectorAll<HTMLElement>('.toc-req-chip')].find(
    (el) => el.dataset.exchangeId === id,
  );
  if (!slotEl) {
    barHoverPositioned.value = false;
    return;
  }
  const barRect = slotEl.getBoundingClientRect();
  const cw = card.offsetWidth || 260;
  const ch = card.offsetHeight || 72;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const margin = 8;
  const gap = 8;

  const popEl = slotEl.closest<HTMLElement>('.toc-popover-card');
  if (popEl) {
    const popRect = popEl.getBoundingClientRect();
    const leftCandidate = popRect.left - cw - gap;
    if (leftCandidate >= margin) {
      const top = Math.min(Math.max(barRect.top - 4, margin), Math.max(margin, vh - margin - ch));
      barHoverStyle.value = {
        top: `${Math.round(top)}px`,
        left: `${Math.round(leftCandidate)}px`,
      };
      barHoverPositioned.value = true;
      return;
    }
    let top = popRect.bottom + gap;
    if (top + ch > vh - margin && popRect.top - gap - ch >= margin) {
      top = popRect.top - gap - ch;
    }
    const minLeft = Math.max(margin, root.getBoundingClientRect().left + 6);
    const maxLeft = Math.max(minLeft, vw - margin - cw);
    const left = Math.min(Math.max(popRect.right - cw, minLeft), maxLeft);
    barHoverStyle.value = {
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
    };
    barHoverPositioned.value = true;
    return;
  }

  const top = Math.min(Math.max(barRect.bottom + gap, margin), Math.max(margin, vh - margin - ch));
  const minLeft = Math.max(margin, root.getBoundingClientRect().left + 6);
  const maxLeft = Math.max(minLeft, vw - margin - cw);
  const left = Math.min(Math.max(barRect.left + barRect.width / 2 - cw / 2, minLeft), maxLeft);
  barHoverStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  };
  barHoverPositioned.value = true;
}

watch(
  hoveredExchangeId,
  (id) => {
    if (!id) {
      barHoverPositioned.value = false;
      return;
    }
    void nextTick(positionBarHoverCard);
  },
  { flush: 'post' },
);

const windowMax = computed(() => {
  const ex = currentSummary.value;
  return ex?.tokens.max ?? client.status.value?.ctxMax ?? 0;
});

const windowShareLabel = computed(() => {
  const ex = currentSummary.value;
  if (!ex || windowMax.value <= 0) return '';
  return formatTokenShare(ex.tokens.input, windowMax.value);
});

const windowCapacityRatio = computed(() => {
  const ex = currentSummary.value;
  if (!ex || windowMax.value <= 0) return 0;
  return Math.max(0, Math.min(1, ex.tokens.input / windowMax.value));
});

const windowCapacityTone = computed<'' | 'is-warn' | 'is-danger'>(() => {
  const r = windowCapacityRatio.value;
  if (r >= 0.9) return 'is-danger';
  if (r >= 0.75) return 'is-warn';
  return '';
});

const orderedRoleSegments = computed(() => {
  const ex = currentSummary.value;
  if (!ex) return [];
  const groupSum = ex.groups.reduce((s, g) => s + g.tokens, 0);
  const scale = Math.max(1, groupSum > 0 ? groupSum : ex.tokens.input);
  const byRole = new Map(ex.groups.map((g) => [g.role, g.tokens]));
  const roles = [
    ...CONTEXT_ROLE_ORDER,
    ...ex.groups.map((g) => g.role).filter((r) => !CONTEXT_ROLE_ORDER.includes(r)),
  ];
  const out: { role: string; roleName: string; tokens: number; width: string; label: string }[] = [];
  for (const role of roles) {
    const tok = byRole.get(role) ?? 0;
    if (tok <= 0) continue;
    const roleName = t(`inspector.role.${role}`, role);
    const pct = Math.round((tok / scale) * 100);
    out.push({
      role,
      roleName,
      tokens: tok,
      width: `${(tok / scale) * 100}%`,
      label: `${roleName} · ${formatTokenEstimate(tok)} (${pct}%)`,
    });
  }
  return out;
});

const PERF_RING_RADIUS = 5;
const PERF_RING_CIRCUMFERENCE = 2 * Math.PI * PERF_RING_RADIUS;

const sessionTelemetry = computed(() =>
  computeSessionTelemetrySummary(exchanges.value),
);

const focusedPerfExchange = computed<SessionContextExchangeSummary | null>(() => {
  const hId = hoveredExchangeId.value;
  if (hId) {
    const hovered = recordedExchanges.value.find((ex) => ex.id === hId);
    if (hovered) return hovered;
  }
  const cur = currentSummary.value;
  if (cur && cur.kind !== 'next') return cur;
  return recordedExchanges.value.at(-1) ?? null;
});

function formatScopeShortTag(ex: SessionContextExchangeSummary): string {
  const seq = ex.seq ?? 1;
  return ex.kind === 'compaction' ? `✂ #${seq}` : `#${seq}`;
}

const ttftSparkline = computed<MetricSparklineGeometry | null>(() => {
  const samples: MetricSparklineSample[] = [];
  for (const ex of recordedExchanges.value) {
    if (ex.status !== 'completed') continue;
    const ttft = ex.timing?.ttft_ms;
    if (ttft !== undefined && Number.isFinite(ttft) && ttft >= 0) {
      samples.push({ id: ex.id, value: ttft });
    }
  }
  return buildMetricSparkline(samples, focusedPerfExchange.value?.id);
});

const tpsSparkline = computed<MetricSparklineGeometry | null>(() => {
  const samples: MetricSparklineSample[] = [];
  for (const ex of recordedExchanges.value) {
    if (ex.status !== 'completed') continue;
    const tps = exchangeTps(ex);
    if (tps !== null) {
      samples.push({ id: ex.id, value: tps });
    }
  }
  return buildMetricSparkline(samples, focusedPerfExchange.value?.id);
});

interface PerfCapsuleCell {
  key: 'cache' | 'ttft' | 'tps';
  kind: 'ring' | 'spark';
  prefixLabel?: string;
  valueText: string;
  unitLabel?: string;
  ringDashArray?: string;
  sparkline?: MetricSparklineGeometry | null;
  tooltip: string | null;
  warn?: boolean;
}

const perfCapsuleCells = computed<PerfCapsuleCell[]>(() => {
  const agg = sessionTelemetry.value;
  const cells: PerfCapsuleCell[] = [];
  const isMulti = recordedExchanges.value.length > 1;
  const single = !isMulti ? recordedExchanges.value[0] : undefined;
  const focusEx = isMulti ? focusedPerfExchange.value : null;

  if (agg.cacheHitPct !== null) {
    const pct = agg.cacheHitPct;
    const arcLen = (Math.max(0, Math.min(100, pct)) / 100) * PERF_RING_CIRCUMFERENCE;
    const tipParts: string[] = [
      isMulti
        ? t('inspector.profiler.summaryCacheMetric', { pct })
        : t('inspector.profiler.cacheHitMetric', { pct }),
      t('inspector.profiler.tipCacheSummary', {
        read: formatTokens(agg.totalCacheRead),
        input: formatTokens(agg.totalCacheEligibleInput),
      }),
    ];
    if (agg.totalCacheCreation > 0) {
      tipParts.push(
        t('inspector.profiler.tipCacheWrite', {
          write: formatTokens(agg.totalCacheCreation),
        }),
      );
    }
    if (agg.cacheBreakCount > 0) {
      tipParts.push(t('inspector.profiler.tipCacheBreaks', { n: agg.cacheBreakCount }));
    }
    const focusCachePct = focusEx ? cacheHitPercent(focusEx) : null;
    if (focusEx && focusCachePct !== null) {
      tipParts.push(
        t('inspector.profiler.tipPointCurrent', {
          scope: formatScopeShortTag(focusEx),
          val: `${focusCachePct}%`,
        }),
      );
    }

    cells.push({
      key: 'cache',
      kind: 'ring',
      prefixLabel: t('inspector.profiler.chartCache'),
      valueText: `${pct}%`,
      ...(arcLen > 0
        ? { ringDashArray: `${arcLen.toFixed(2)} ${PERF_RING_CIRCUMFERENCE.toFixed(2)}` }
        : {}),
      tooltip: tipParts.join(' · '),
      warn: Boolean(single?.cache_break) || pct < 25,
    });
  }

  if (agg.avgTtftMs !== null) {
    const avgLabel = formatDurationMs(agg.avgTtftMs);
    const tipParts: string[] = [
      isMulti
        ? t('inspector.profiler.summaryTtftMetric', { ms: avgLabel })
        : t('inspector.profiler.ttftMetric', { ms: avgLabel }),
    ];
    if (
      agg.ttftSampleCount > 1 &&
      agg.minTtftMs !== null &&
      agg.maxTtftMs !== null &&
      agg.minTtftMs !== agg.maxTtftMs
    ) {
      tipParts.push(
        t('inspector.profiler.tipTtftSummary', {
          min: formatDurationMs(agg.minTtftMs),
          max: formatDurationMs(agg.maxTtftMs),
        }),
      );
    }
    if (focusEx && focusEx.timing?.ttft_ms !== undefined) {
      tipParts.push(
        t('inspector.profiler.tipPointCurrent', {
          scope: formatScopeShortTag(focusEx),
          val: formatDurationMs(focusEx.timing.ttft_ms),
        }),
      );
    }

    cells.push({
      key: 'ttft',
      kind: 'spark',
      prefixLabel: t('inspector.profiler.perfLabelTtft'),
      valueText: avgLabel,
      sparkline: ttftSparkline.value,
      tooltip: tipParts.join(' · '),
    });
  }

  if (agg.avgTps !== null) {
    const avgLabel = formatTps(agg.avgTps);
    const tipParts: string[] = [
      isMulti
        ? t('inspector.profiler.summaryTpsMetric', { tps: avgLabel })
        : t('inspector.profiler.tpsMetric', { tps: avgLabel }),
    ];
    if (
      agg.tpsSampleCount > 1 &&
      agg.minTps !== null &&
      agg.maxTps !== null &&
      agg.minTps !== agg.maxTps
    ) {
      tipParts.push(
        t('inspector.profiler.tipTpsSummary', {
          min: formatTps(agg.minTps),
          max: formatTps(agg.maxTps),
        }),
      );
    }
    const focusTps = focusEx ? exchangeTps(focusEx) : null;
    if (focusEx && focusTps !== null) {
      tipParts.push(
        t('inspector.profiler.tipPointCurrent', {
          scope: formatScopeShortTag(focusEx),
          val: `${formatTps(focusTps)} tok/s`,
        }),
      );
    }

    cells.push({
      key: 'tps',
      kind: 'spark',
      valueText: avgLabel,
      unitLabel: 'tok/s',
      sparkline: tpsSparkline.value,
      tooltip: tipParts.join(' · '),
    });
  }

  return cells;
});

function isAreaBandDimmed(role: string): boolean {
  if (hoveredLegendRole.value) {
    return hoveredLegendRole.value !== role;
  }
  return (
    (isDualColumn.value || activeView.value === 'visual') &&
    selectedRoles.value.length > 0 &&
    !isRoleSelected(role)
  );
}

watch(orderedRoleSegments, (segs) => {
  const role = hoveredLegendRole.value;
  if (!role) return;
  if (!segs.some((s) => s.role === role)) {
    hoveredLegendRole.value = null;
  }
});

const viewTabOptions = computed(() => [
  { value: 'visual' as const, label: t('inspector.profiler.tabVisual') },
  { value: 'wire' as const, label: t('inspector.profiler.tabWire') },
]);

const activeSearchQuery = computed({
  get: () => (activeView.value === 'wire' ? wireSearchQuery.value : searchQuery.value),
  set: (val: string) => {
    if (activeView.value === 'wire') {
      wireSearchQuery.value = val;
    } else {
      searchQuery.value = val;
    }
  },
});

function selectView(val: string): void {
  tocPopoverOpen.value = false;
  hoveredExchangeId.value = null;
  if (val === 'visual' || val === 'wire') {
    activeView.value = val;
  }
}

function handleInspectChapterSteps(chapter: ContextTimelineChapter): void {
  tocPopoverOpen.value = false;
  hoveredExchangeId.value = null;
  wireStepFilter.value = { label: chapter.label, exchangeIds: [...chapter.exchangeIds] };
  const firstStepId = chapter.exchangeIds[0];
  if (firstStepId && !chapter.exchangeIds.includes(selectedExchangeId.value)) {
    selectExchange(firstStepId);
  }
  if (!isDualColumn.value) {
    activeView.value = 'wire';
  }
}

function handleWireStepSelect(exchangeId: string): void {
  if (exchangeId === defaultLiveExchangeId.value) {
    jumpToLive();
    return;
  }
  selectExchange(exchangeId);
}

function isRoleSelected(role: string): boolean {
  return selectedRoles.value.includes(role);
}

function clearRoleFilters(): void {
  selectedRoles.value = [];
  activeView.value = 'visual';
}

function toggleRoleFilter(role: string): void {
  activeView.value = 'visual';
  const cur = selectedRoles.value;
  if (cur.includes(role)) {
    selectedRoles.value = cur.filter((r) => r !== role);
    return;
  }
  const next = [...cur, role];
  const allAvailable = orderedRoleSegments.value.map((s) => s.role);
  if (allAvailable.length > 0 && allAvailable.every((r) => next.includes(r))) {
    selectedRoles.value = [];
    return;
  }
  selectedRoles.value = next;
}

function buildChaptersForDetail(det: SessionContextExchangeDetail | null): ContextTimelineChapter[] {
  if (!det) return [];
  const sysItems = det.items.filter((it) => it.role === 'system');
  const defGroup = det.exchange.groups.find((g) => g.role === 'definition');
  const toolsTokens =
    defGroup?.tokens ??
    (det.tools_audit.total_tokens || det.tools.reduce((s, tl) => s + tl.tokens, 0));
  const toolsCount = defGroup?.count ?? (det.tools_audit.total_count || det.tools.length);
  const streamItems = det.items.filter(
    (it) => it.role !== 'system' && (det.tools.length > 0 || it.role !== 'definition'),
  );

  return buildContextTimelineChapters({
    systemItems: sysItems,
    toolsTokens,
    toolsCount,
    streamItems,
    exchanges: exchanges.value,
    epoch: det.exchange.epoch,
    totalInputTokens: det.exchange.tokens.input,
    labels: {
      prefix: t('inspector.profiler.tocPrefixTitle'),
      ...(toolsCount > 0 ? { prefixSub: t('inspector.profiler.tocPrefixSub', { n: toolsCount }) } : {}),
      handoff: t('inspector.profiler.tocHandoffTitle'),
      handoffSub: (n) => t('inspector.profiler.tocHandoffSub', { n }),
      compaction: t('inspector.profiler.tocCompactionRequest'),
      next: t('inspector.profiler.tocNextTitle'),
      nextShort: t('inspector.profiler.nextPreviewShort'),
      turn: (turn) => t('inspector.profiler.requestTurnOnly', { turn }),
      turnContinued: (turn) => t('inspector.profiler.turnContinued', { turn }),
      turnShort: (turn) => t('inspector.profiler.tocTurnShort', { turn }),
    },
  });
}

const browserChapters = computed<ContextTimelineChapter[]>(() =>
  buildChaptersForDetail(activeDetail.value),
);

const contextPages = computed<ContextPage[]>(() => buildContextPages(exchanges.value));

const currentPageIndex = computed(() => {
  const epoch = currentSummary.value?.epoch;
  const idx = contextPages.value.findIndex((page) => page.epoch === epoch);
  return idx === -1 ? contextPages.value.length - 1 : idx;
});

const currentPage = computed<ContextPage | undefined>(() => contextPages.value[currentPageIndex.value]);

const isLatestPage = computed(() => currentPageIndex.value >= contextPages.value.length - 1);

const currentPageRangeLabel = computed(() => {
  const pageExchanges = currentPage.value?.exchanges ?? [];
  const firstSeq = pageExchanges.find((ex) => ex.seq !== undefined)?.seq;
  const last = pageExchanges.at(-1);
  if (firstSeq === undefined || !last) return '';
  const start = `#${firstSeq}`;
  const end = last.kind === 'next' ? t('inspector.profiler.nextPreviewShort') : `#${last.seq ?? firstSeq}`;
  return start === end ? start : `${start} – ${end}`;
});

const currentPageTooltip = computed(() =>
  isLatestPage.value
    ? currentPageRangeLabel.value
    : `${currentPageRangeLabel.value} · ${t('inspector.profiler.pageCompacted')}`,
);

const currentPageGroupLabel = computed(
  () =>
    `${t('inspector.profiler.pageLabel', { n: currentPageIndex.value + 1, total: contextPages.value.length })} · ${currentPageTooltip.value}`,
);

const pendingChapterFocus = ref<string | null>(null);

function selectPage(index: number): void {
  const page = contextPages.value[index];
  if (!page || index === currentPageIndex.value) return;
  if (index === contextPages.value.length - 1) {
    jumpToLive();
    return;
  }
  const closing = page.exchanges.at(-1);
  if (closing) selectExchange(closing.id);
}

function openNextPageHandoff(): void {
  pendingChapterFocus.value = 'handoff';
  selectPage(currentPageIndex.value + 1);
}

watch(
  () => currentPage.value?.epoch,
  (epoch, prevEpoch) => {
    if (prevEpoch === undefined || epoch === prevEpoch) return;
    collapsedChapterIds.value = new Set();
    focusedTocAnchor.value = null;
    scrollSpyChapterId.value = null;
  },
);

watch(
  browserChapters,
  (chapters) => {
    const chapterId = pendingChapterFocus.value;
    if (chapterId === null || !chapters.some((chapter) => chapter.id === chapterId)) return;
    pendingChapterFocus.value = null;
    const anchor: ContextTocAnchor = { kind: 'chapter', chapterId };
    focusedTocAnchor.value = anchor;
    scrollSpyChapterId.value = chapterId;
    void nextTick(() => scrollTocTargetIntoView(anchor));
  },
  { flush: 'post' },
);

const showFoldAllButton = computed(
  () =>
    (isDualColumn.value || activeView.value === 'visual') &&
    selectedRoles.value.length === 0 &&
    !searchQuery.value.trim() &&
    browserChapters.value.length > 0,
);

const allChaptersCollapsed = computed(
  () =>
    browserChapters.value.length > 0 &&
    browserChapters.value.every((ch) => collapsedChapterIds.value.has(ch.id)),
);

function toggleFoldAllChapters(): void {
  if (allChaptersCollapsed.value) {
    collapsedChapterIds.value = new Set();
  } else {
    collapsedChapterIds.value = new Set(browserChapters.value.map((ch) => ch.id));
  }
}

interface TocStepEntry {
  ex: SessionContextExchangeSummary;
  shortTag: string;
  deltaTokens: number;
  hasCacheBreak: boolean;
}

interface TocChapterMenuEntry {
  chapter: ContextTimelineChapter;
  steps: TocStepEntry[];
}

const tocMenuData = computed<{
  entries: TocChapterMenuEntry[];
  trailingSteps: TocStepEntry[];
}>(() => {
  const pageExchanges = currentPage.value?.exchanges ?? exchanges.value;
  const pageExchangeById = new Map(pageExchanges.map((ex) => [ex.id, ex]));
  const claimedIds = new Set<string>();
  const toStepEntry = (ex: SessionContextExchangeSummary): TocStepEntry => ({
    ex,
    shortTag: formatExchangeShortTag(ex),
    deltaTokens: ex.kind === 'next' || ex.tokens.measured ? (ex.tokens.delta_input ?? 0) : 0,
    hasCacheBreak: Boolean(ex.cache_break),
  });

  const entries = browserChapters.value
    .filter((chapter) => chapter.kind !== 'compaction')
    .map((chapter): TocChapterMenuEntry => {
      const steps: TocStepEntry[] = [];
      for (const id of chapter.exchangeIds) {
        const ex = pageExchangeById.get(id);
        if (!ex || claimedIds.has(id)) continue;
        claimedIds.add(id);
        steps.push(toStepEntry(ex));
      }
      return { chapter, steps };
    });

  const trailingSteps = pageExchanges
    .filter((ex) => ex.kind !== 'compaction' && !claimedIds.has(ex.id))
    .map(toStepEntry);
  return { entries, trailingSteps };
});

const showTocPopover = computed(
  () => browserChapters.value.length > 1 || (currentPage.value?.exchanges.length ?? 0) > 1,
);

const activeTocSummaryLabel = computed(() => {
  if (
    currentSummary.value &&
    (pinnedExchangeId.value !== null || (!isDualColumn.value && activeView.value !== 'visual'))
  ) {
    return formatExchangeShortTag(currentSummary.value);
  }
  const anchor = focusedTocAnchor.value;
  if (anchor?.kind === 'chapter') {
    const ch = browserChapters.value.find((c) => c.id === anchor.chapterId);
    if (ch) return ch.shortLabel;
  }
  if (anchor?.kind === 'seq') {
    return `#${anchor.seq}`;
  }
  if (scrollSpyChapterId.value) {
    const spied = browserChapters.value.find((c) => c.id === scrollSpyChapterId.value);
    if (spied) return spied.shortLabel;
  }
  const lastTurn = browserChapters.value.toReversed().find((c) => c.kind === 'turn');
  if (lastTurn) return lastTurn.shortLabel;
  return browserChapters.value.at(-1)?.shortLabel ?? `${exchanges.value.length}`;
});

function handleBrowserScroll(ev: Event): void {
  if (Date.now() < programmaticTocScrollUntil) return;
  const viewport = ev.target instanceof HTMLElement ? ev.target : null;
  if (!viewport || !viewport.querySelector('.browser-root')) return;
  const sections = [...viewport.querySelectorAll<HTMLElement>('.chapter-section[data-chapter-id]')];
  if (sections.length === 0) return;

  if (viewport.scrollTop <= 6) {
    const topId = sections[0]!.dataset.chapterId ?? null;
    scrollSpyChapterId.value = topId;
    focusedTocAnchor.value = null;
    return;
  }
  if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 8) {
    const bottomId = sections.at(-1)!.dataset.chapterId ?? null;
    scrollSpyChapterId.value = bottomId;
    focusedTocAnchor.value = null;
    return;
  }

  const threshold = viewport.getBoundingClientRect().top + 44;
  let activeId = sections[0]!.dataset.chapterId ?? null;
  for (const sec of sections) {
    if (sec.getBoundingClientRect().top <= threshold) {
      activeId = sec.dataset.chapterId ?? activeId;
    } else {
      break;
    }
  }
  scrollSpyChapterId.value = activeId;
  focusedTocAnchor.value = null;
}

function scrollTocTargetIntoView(anchor: ContextTocAnchor): void {
  const root = rootRef.value;
  if (!root) return;
  let targetEl: HTMLElement | null = null;
  if (anchor.kind === 'chapter') {
    targetEl = root.querySelector<HTMLElement>(
      `.browser-root [data-chapter-id="${anchor.chapterId}"]`,
    );
  } else if (anchor.kind === 'seq') {
    const matchingChap = browserChapters.value.find(
      (ch) =>
        ch.seqStart !== undefined &&
        ch.seqEnd !== undefined &&
        anchor.seq >= ch.seqStart &&
        anchor.seq <= ch.seqEnd,
    );
    const scopeRoot = matchingChap
      ? (root.querySelector<HTMLElement>(
          `.browser-root [data-chapter-id="${matchingChap.id}"]`,
        )?.closest<HTMLElement>('.chapter-section') ?? root)
      : root;
    targetEl =
      scopeRoot.querySelector<HTMLElement>(`[data-entered-seq="${anchor.seq}"]`) ??
      root.querySelector<HTMLElement>(`.browser-root [data-entered-seq="${anchor.seq}"]`) ??
      root.querySelector<HTMLElement>(
        `.browser-root [data-entered-exchange="${anchor.exchangeId}"]`,
      );
  } else {
    targetEl = root.querySelector<HTMLElement>(
      `.browser-root [data-entered-exchange="${anchor.exchangeId}"]`,
    );
  }
  if (!targetEl && anchor.kind !== 'chapter') {
    const fallbackChap = browserChapters.value.find((ch) =>
      anchor.kind === 'seq'
        ? ch.seqStart !== undefined &&
          ch.seqEnd !== undefined &&
          anchor.seq >= ch.seqStart &&
          anchor.seq <= ch.seqEnd
        : ch.exchangeIds.includes(anchor.exchangeId),
    );
    if (fallbackChap) {
      targetEl = root.querySelector<HTMLElement>(
        `.browser-root [data-chapter-id="${fallbackChap.id}"]`,
      );
    }
  }
  programmaticTocScrollUntil = Date.now() + 450;
  targetEl?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function handleTocChapterClick(chapter: ContextTimelineChapter): void {
  tocPopoverOpen.value = false;
  hoveredExchangeId.value = null;
  if (!isDualColumn.value && activeView.value !== 'visual') {
    if (chapter.targetExchangeId) {
      selectExchange(chapter.targetExchangeId);
    }
    return;
  }
  if (selectedRoles.value.length > 0) {
    selectedRoles.value = [];
  }
  const anchor: ContextTocAnchor = { kind: 'chapter', chapterId: chapter.id };
  focusedTocAnchor.value = anchor;
  scrollSpyChapterId.value = chapter.id;
  if (pinnedExchangeId.value !== null && selectedExchangeId.value !== defaultLiveExchangeId.value) {
    jumpToLive();
    void nextTick(() => {
      void nextTick(() => scrollTocTargetIntoView(anchor));
    });
    return;
  }
  void nextTick(() => scrollTocTargetIntoView(anchor));
}

function handleTocExchangeClick(ex: SessionContextExchangeSummary): void {
  tocPopoverOpen.value = false;
  hoveredExchangeId.value = null;
  handleRequestChipClick(ex);
  if (isDualColumn.value || activeView.value === 'visual') {
    const anchor: ContextTocAnchor =
      ex.seq !== undefined
        ? { kind: 'seq', seq: ex.seq, exchangeId: ex.id }
        : { kind: 'exchange', exchangeId: ex.id };
    focusedTocAnchor.value = anchor;
    void nextTick(() => {
      void nextTick(() => scrollTocTargetIntoView(anchor));
    });
  }
}

function isChapterNodeActive(chapter: ContextTimelineChapter): boolean {
  if (pinnedExchangeId.value !== null || (!isDualColumn.value && activeView.value !== 'visual')) {
    return chapter.exchangeIds.includes(selectedExchangeId.value);
  }
  const anchor = focusedTocAnchor.value;
  if (anchor) {
    if (anchor.kind === 'chapter') return anchor.chapterId === chapter.id;
    if (anchor.kind === 'seq') {
      return (
        chapter.seqStart !== undefined &&
        chapter.seqEnd !== undefined &&
        anchor.seq >= chapter.seqStart &&
        anchor.seq <= chapter.seqEnd
      );
    }
    return chapter.exchangeIds.includes(anchor.exchangeId);
  }
  if (scrollSpyChapterId.value) {
    return scrollSpyChapterId.value === chapter.id;
  }
  const lastTurn = browserChapters.value.toReversed().find((c) => c.kind === 'turn');
  return lastTurn ? lastTurn.id === chapter.id : false;
}
</script>

<template>
  <section
    ref="rootRef"
    tabindex="-1"
    class="context-profiler"
    :class="{ 'is-dual': isDualColumn }"
    :aria-label="t('inspector.title')"
    @focusin="panelHasRecentInteraction = true"
    @scroll.capture.passive="handleBrowserScroll"
  >
    <EmptyState v-if="!sessionId" :title="t('inspector.selectSession')" />

    <div
      v-else-if="loading && !exchangesRes && !unsupportedLedgerEndpoint"
      class="profiler-skeleton"
      role="status"
    >
      <div class="profiler-skeleton-head">
        <Skeleton width="42%" height="14px" />
        <Skeleton width="26%" height="8px" />
      </div>
      <Skeleton width="100%" height="10px" />
      <div class="profiler-skeleton-rows">
        <div v-for="w in ['54%', '40%', '48%', '36%', '44%']" :key="w" class="profiler-skeleton-row">
          <Skeleton width="8px" height="8px" />
          <Skeleton :width="w" height="8px" />
          <span class="profiler-skeleton-spacer" />
          <Skeleton width="48px" height="8px" />
        </div>
      </div>
    </div>

    <div
      v-else-if="error && !exchangesRes && !unsupportedLedgerEndpoint"
      class="profiler-state is-error"
    >
      <span>{{ error }}</span>
      <Button size="sm" variant="ghost" @click="fetchProfiler('reset')">
        {{ t('inspector.retry') }}
      </Button>
    </div>

    <EmptyState
      v-else-if="isUnrecordedSession"
      :title="t('inspector.profiler.noLedgerTitle')"
      :hint="t('inspector.profiler.noLedgerHint')"
    />

    <EmptyState
      v-else-if="recordedExchanges.length === 0"
      :title="t('inspector.profiler.emptyRequestsTitle')"
      :hint="t('inspector.profiler.emptyRequestsHint')"
    />

    <template v-else-if="currentSummary">
      <div class="context-detail-host">
        <div class="context-overview-head headline-block">
          <div class="zoom-header headline-numbers">
            <div
              class="primary-usage"
              role="group"
              :aria-label="t('inspector.profiler.usageTitle')"
            >
              <span class="usage-used">{{ formatTokens(currentSummary.tokens.input) }}</span>
              <span v-if="windowMax > 0" class="usage-max">/ {{ formatTokens(windowMax) }}</span>
              <span v-if="windowShareLabel" class="usage-pct" :class="windowCapacityTone">
                {{ windowShareLabel }}
              </span>
            </div>

            <div class="zoom-header-meta">
              <Badge
                v-if="currentSummary.status === 'failed'"
                size="sm"
                variant="danger"
              >
                {{ t('inspector.profiler.failedBadge') }}
              </Badge>

              <div
                v-if="perfCapsuleCells.length > 0"
                class="perf-capsule"
                data-testid="perf-capsule"
              >
                <template v-for="(cell, idx) in perfCapsuleCells" :key="cell.key">
                  <span v-if="idx > 0" class="perf-divider" aria-hidden="true" />
                  <Tooltip :text="cell.tooltip" placement="bottom" :max-width="300">
                    <div class="perf-cell" :data-perf-metric="cell.key">
                      <svg
                        v-if="cell.kind === 'ring'"
                        class="perf-ring-svg"
                        width="13"
                        height="13"
                        viewBox="0 0 14 14"
                        aria-hidden="true"
                      >
                        <circle
                          cx="7"
                          cy="7"
                          :r="PERF_RING_RADIUS"
                          fill="none"
                          class="perf-ring-track"
                        />
                        <circle
                          v-if="cell.ringDashArray"
                          cx="7"
                          cy="7"
                          :r="PERF_RING_RADIUS"
                          fill="none"
                          :stroke-dasharray="cell.ringDashArray"
                          transform="rotate(-90 7 7)"
                          class="perf-ring-arc"
                          :class="{ 'is-warn': cell.warn }"
                        />
                      </svg>

                      <svg
                        v-else-if="cell.sparkline"
                        class="perf-spark-svg"
                        :width="cell.sparkline.width"
                        :height="cell.sparkline.height"
                        :viewBox="`0 0 ${cell.sparkline.width} ${cell.sparkline.height}`"
                        aria-hidden="true"
                      >
                        <path :d="cell.sparkline.areaPath" class="perf-spark-area" />
                        <path :d="cell.sparkline.linePath" class="perf-spark-line" />
                        <circle
                          v-if="cell.sparkline.activePoint"
                          :cx="cell.sparkline.activePoint.x"
                          :cy="cell.sparkline.activePoint.y"
                          r="1.65"
                          class="perf-spark-dot"
                        />
                      </svg>

                      <span v-if="cell.prefixLabel" class="perf-label">{{ cell.prefixLabel }}</span>
                      <span
                        class="perf-val"
                        :class="{ 'is-warn': cell.warn, 'is-hoverable': Boolean(cell.tooltip) }"
                      >
                        {{ cell.valueText }}
                      </span>
                      <span v-if="cell.unitLabel" class="perf-unit">{{ cell.unitLabel }}</span>
                    </div>
                  </Tooltip>
                </template>
              </div>
            </div>
          </div>

          <div
            v-if="orderedRoleSegments.length > 0"
            class="overview-visuals"
          >
            <div
              class="composition-bar window-bar"
              :aria-label="t('inspector.composition')"
              @mouseleave="hoveredLegendRole = null"
            >
              <Tooltip v-for="seg in orderedRoleSegments" :key="seg.role" :text="seg.label">
                <button
                  type="button"
                  class="comp-seg window-seg"
                  :class="{
                    'is-dim': isAreaBandDimmed(seg.role),
                    'is-highlighted': hoveredLegendRole === seg.role,
                  }"
                  :data-context-role="seg.role"
                  :style="{ width: seg.width }"
                  :aria-label="seg.label"
                  :aria-pressed="(isDualColumn || activeView === 'visual') && isRoleSelected(seg.role)"
                  @mouseenter="hoveredLegendRole = seg.role"
                  @mouseleave="hoveredLegendRole === seg.role && (hoveredLegendRole = null)"
                  @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredLegendRole = seg.role)"
                  @blur="hoveredLegendRole === seg.role && (hoveredLegendRole = null)"
                  @click="toggleRoleFilter(seg.role)"
                />
              </Tooltip>
            </div>
          </div>

          <div
            v-if="orderedRoleSegments.length > 0"
            class="role-filter-chips"
            role="group"
            :aria-label="t('inspector.composition')"
            @mouseleave="hoveredLegendRole = null"
          >
            <button
              v-for="seg in orderedRoleSegments"
              :key="seg.role"
              type="button"
              class="role-chip"
              :class="{
                'is-dim': isAreaBandDimmed(seg.role),
              }"
              :data-context-role="seg.role"
              :data-role-chip="seg.role"
              :aria-pressed="(isDualColumn || activeView === 'visual') && isRoleSelected(seg.role)"
              @mouseenter="hoveredLegendRole = seg.role"
              @mouseleave="hoveredLegendRole === seg.role && (hoveredLegendRole = null)"
              @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredLegendRole = seg.role)"
              @blur="hoveredLegendRole === seg.role && (hoveredLegendRole = null)"
              @click="toggleRoleFilter(seg.role)"
            >
              <span class="chip-swatch" aria-hidden="true" />
              <span class="chip-name">{{ seg.roleName }}</span>
              <span class="chip-tok">{{ formatTokens(seg.tokens) }}</span>
            </button>

            <button
              v-if="(isDualColumn || activeView === 'visual') && selectedRoles.length > 0"
              type="button"
              class="role-chip is-reset-chip"
              data-role-chip="all"
              :aria-pressed="false"
              @mouseenter="hoveredLegendRole = null"
              @click="clearRoleFilters"
            >
              <span class="chip-reset-mark" aria-hidden="true">×</span>
              <span class="chip-name">{{ t('inspector.all') }}</span>
            </button>
          </div>
        </div>

        <div v-if="!activeDetail && detailLoading" class="profiler-detail-skeleton" role="status">
          <div class="profiler-skeleton-rows">
            <div v-for="w in ['52%', '38%', '46%', '34%', '42%']" :key="w" class="profiler-skeleton-row">
              <Skeleton width="8px" height="8px" />
              <Skeleton :width="w" height="8px" />
              <span class="profiler-skeleton-spacer" />
              <Skeleton width="48px" height="8px" />
            </div>
          </div>
        </div>

        <template v-else-if="activeDetail">
          <div v-if="isDualColumn" class="dual-workbench">
            <div class="dual-col dual-left">
              <div class="dual-col-head">
                <div class="dual-head-main">
                  <span class="underline-tab is-static is-active dual-col-label">
                    {{ t('inspector.profiler.tabVisual') }}
                  </span>
                  <div class="workbench-req-capsule">
                    <button
                      v-if="exchanges.length > 1"
                      type="button"
                      class="req-step-btn"
                      :disabled="selectedIndex <= 0"
                      :aria-label="t('inspector.profiler.prevRequest')"
                      @click="stepExchange(-1)"
                    >
                      <Icon name="chevron-left" size="sm" />
                    </button>
                    <span
                      class="req-active-label"
                      :class="{
                        'is-preview': currentSummary.kind === 'next',
                        'is-compaction': currentSummary.kind === 'compaction',
                      }"
                    >
                      {{ formatExchangeLabel(currentSummary) }}
                    </span>
                    <button
                      v-if="exchanges.length > 1"
                      type="button"
                      class="req-step-btn"
                      :disabled="selectedIndex < 0 || selectedIndex >= exchanges.length - 1"
                      :aria-label="t('inspector.profiler.nextRequest')"
                      @click="stepExchange(1)"
                    >
                      <Icon name="chevron-right" size="sm" />
                    </button>
                  </div>
                  <button
                    v-if="pinnedExchangeId !== null && selectedExchangeId !== defaultLiveExchangeId"
                    type="button"
                    class="workbench-reset-live"
                    @click="jumpToLive()"
                  >
                    {{ t('inspector.profiler.jumpLive') }}
                  </button>
                </div>

                <div class="switch-bar-right">
                  <div
                    v-if="contextPages.length > 1"
                    class="page-pill"
                    role="group"
                    :aria-label="currentPageGroupLabel"
                    data-testid="context-page-pill"
                  >
                    <button
                      type="button"
                      class="req-step-btn"
                      :disabled="currentPageIndex <= 0"
                      :aria-label="t('inspector.profiler.prevPage')"
                      @click="selectPage(currentPageIndex - 1)"
                    >
                      <Icon name="chevron-left" size="sm" />
                    </button>
                    <Tooltip :text="currentPageTooltip" placement="bottom">
                      <span class="page-pill-label">
                        {{ t('inspector.profiler.pagePill', { n: currentPageIndex + 1, total: contextPages.length }) }}
                      </span>
                    </Tooltip>
                    <button
                      type="button"
                      class="req-step-btn"
                      :disabled="isLatestPage"
                      :aria-label="t('inspector.profiler.nextPage')"
                      @click="selectPage(currentPageIndex + 1)"
                    >
                      <Icon name="chevron-right" size="sm" />
                    </button>
                  </div>
                  <div v-if="showTocPopover" class="toc-popover-wrap">
                    <button
                      type="button"
                      class="toc-popover-trigger"
                      :class="{ 'is-open': tocPopoverOpen }"
                      :aria-expanded="tocPopoverOpen"
                      data-testid="toc-popover-trigger"
                      @click="tocPopoverOpen = !tocPopoverOpen"
                    >
                      <span class="toc-trigger-copy">
                        <span class="toc-trigger-label">{{ t('inspector.profiler.tocOutlineLabel') }}</span>
                        <span class="toc-trigger-val">{{ activeTocSummaryLabel }}</span>
                      </span>
                      <Icon class="toc-trigger-caret" name="chevron-down" size="sm" />
                    </button>

                    <div
                      v-if="tocPopoverOpen"
                      class="toc-popover-card"
                      role="menu"
                      @mouseleave="hoveredExchangeId = null"
                    >
                      <button
                        v-if="pinnedExchangeId !== null && selectedExchangeId !== defaultLiveExchangeId"
                        type="button"
                        role="menuitem"
                        class="toc-epoch-banner is-live-return"
                        @click="tocPopoverOpen = false; jumpToLive()"
                      >
                        {{ t('inspector.profiler.jumpLive') }}
                      </button>

                      <div
                        v-for="entry in tocMenuData.entries"
                        :key="`dual-pop-${entry.chapter.id}`"
                        class="toc-pop-item"
                      >
                        <div
                          class="toc-pop-head"
                          :class="{ 'is-active': isChapterNodeActive(entry.chapter) }"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            class="toc-pop-row"
                            :class="{ 'is-active': isChapterNodeActive(entry.chapter) }"
                            @click="handleTocChapterClick(entry.chapter)"
                          >
                            <span class="toc-pop-title">{{ entry.chapter.label }}</span>
                            <span v-if="entry.chapter.hasCacheBreak" class="toc-pop-warn-dot" aria-hidden="true" />
                            <span v-if="entry.chapter.promptSnippet" class="toc-pop-sub">
                              {{ entry.chapter.promptSnippet }}
                            </span>
                          </button>

                          <button
                            v-if="entry.steps.length === 1"
                            type="button"
                            class="toc-req-chip"
                            :class="{
                              'is-selected': entry.steps[0]!.ex.id === selectedExchangeId,
                              'is-warn': entry.steps[0]!.hasCacheBreak,
                            }"
                            :data-exchange-id="entry.steps[0]!.ex.id"
                            :aria-pressed="entry.steps[0]!.ex.id === selectedExchangeId"
                            :aria-label="formatExchangeLabel(entry.steps[0]!.ex)"
                            @mouseenter="hoveredExchangeId = entry.steps[0]!.ex.id"
                            @mouseleave="hoveredExchangeId === entry.steps[0]!.ex.id && (hoveredExchangeId = null)"
                            @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredExchangeId = entry.steps[0]!.ex.id)"
                            @blur="hoveredExchangeId === entry.steps[0]!.ex.id && (hoveredExchangeId = null)"
                            @click="handleTocExchangeClick(entry.steps[0]!.ex)"
                          >
                            {{ entry.steps[0]!.shortTag }}
                          </button>
                          <span v-else-if="entry.chapter.seqRangeLabel" class="toc-pop-seq">
                            {{ entry.chapter.seqRangeLabel }}
                          </span>

                          <span class="toc-pop-tok" @click="handleTocChapterClick(entry.chapter)">
                            {{
                              entry.chapter.kind === 'prefix'
                                ? formatTokens(entry.chapter.tokens)
                                : `+${formatTokens(entry.chapter.tokens)}`
                            }}
                          </span>
                        </div>

                        <div v-if="entry.steps.length > 1" class="toc-pop-steps">
                          <button
                            v-for="step in entry.steps"
                            :key="`dual-step-${step.ex.id}`"
                            type="button"
                            class="toc-req-chip"
                            :class="{
                              'is-selected': step.ex.id === selectedExchangeId,
                              'is-warn': step.hasCacheBreak,
                            }"
                            :data-exchange-id="step.ex.id"
                            :aria-pressed="step.ex.id === selectedExchangeId"
                            :aria-label="formatExchangeLabel(step.ex)"
                            @mouseenter="hoveredExchangeId = step.ex.id"
                            @mouseleave="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                            @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredExchangeId = step.ex.id)"
                            @blur="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                            @click="handleTocExchangeClick(step.ex)"
                          >
                            <span>{{ step.shortTag }}</span>
                            <span v-if="step.deltaTokens !== 0" class="toc-req-delta">
                              {{ formatSignedTokens(step.deltaTokens) }}
                            </span>
                          </button>
                        </div>
                      </div>

                      <div v-if="tocMenuData.trailingSteps.length > 0" class="toc-pop-steps is-trailing">
                        <button
                          v-for="step in tocMenuData.trailingSteps"
                          :key="`dual-orphan-${step.ex.id}`"
                          type="button"
                          class="toc-req-chip"
                          :class="{
                            'is-selected': step.ex.id === selectedExchangeId,
                            'is-warn': step.hasCacheBreak,
                          }"
                          :data-exchange-id="step.ex.id"
                          :aria-pressed="step.ex.id === selectedExchangeId"
                          :aria-label="formatExchangeLabel(step.ex)"
                          @mouseenter="hoveredExchangeId = step.ex.id"
                          @mouseleave="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                          @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredExchangeId = step.ex.id)"
                          @blur="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                          @click="handleTocExchangeClick(step.ex)"
                        >
                          <span>{{ step.shortTag }}</span>
                          <span v-if="step.deltaTokens !== 0" class="toc-req-delta">
                            {{ formatSignedTokens(step.deltaTokens) }}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <span
                    v-if="showTocPopover"
                    class="switch-bar-divider"
                    aria-hidden="true"
                  />

                  <IconButton
                    v-if="showFoldAllButton"
                    size="xs"
                    class="chapter-fold-btn"
                    data-testid="toggle-all-chapters"
                    :label="allChaptersCollapsed ? t('inspector.profiler.expandAll') : t('inspector.profiler.collapseAll')"
                    :tooltip="allChaptersCollapsed ? t('inspector.profiler.expandAll') : t('inspector.profiler.collapseAll')"
                    @click="toggleFoldAllChapters"
                  >
                    <Icon :name="allChaptersCollapsed ? 'expand' : 'collapse'" size="sm" />
                  </IconButton>

                  <label
                    class="ctx-search is-dual-search"
                    :class="{ 'is-active': Boolean(searchQuery) }"
                    @click="focusSearchLabel"
                  >
                    <Icon name="search" size="sm" class="ctx-search-icon" />
                    <input
                      v-model="searchQuery"
                      type="text"
                      class="ctx-search-input"
                      :placeholder="t('inspector.profiler.searchUnifiedPlaceholder')"
                      @keydown="handleSearchInputKeyDown($event, 'browser')"
                    />
                    <button
                      v-if="searchQuery"
                      type="button"
                      class="ctx-search-clear"
                      :aria-label="t('inspector.clearSearch')"
                      @click.prevent="searchQuery = ''"
                    >
                      <Icon name="close" size="sm" />
                    </button>
                  </label>
                </div>
              </div>
              <ScrollArea class="dual-scroll">
                <ContextCategoryBrowser
                  v-model:selected-roles="selectedRoles"
                  v-model:search-query="searchQuery"
                  v-model:collapsed-chapter-ids="collapsedChapterIds"
                  :items="activeDetail.items"
                  :exchanges="exchanges"
                  :role-summaries="activeDetail.exchange.groups"
                  :tools-audit="activeDetail.tools_audit"
                  :tools="activeDetail.tools"
                  :delta="activeDetail.delta"
                  :active-model="exchangeModelId(activeDetail.exchange)"
                  :models="client.models?.value"
                  :show-call-counts="recordedExchanges.length > 0"
                  :total-input-tokens="activeDetail.exchange.tokens.input"
                  :window-max="windowMax"
                  :in-dual-column="true"
                  :enable-chapters="true"
                  :chapters="browserChapters"
                  :focused-anchor="focusedTocAnchor"
                  @inspect-chapter-steps="handleInspectChapterSteps"
                  @inspect="handleInspect"
                >
                  <template v-if="!isLatestPage" #footer>
                    <button type="button" class="page-continue" data-testid="page-continue" @click="openNextPageHandoff">
                      <span>{{ t('inspector.profiler.pageContinue', { n: currentPageIndex + 2 }) }}</span>
                      <Icon name="chevron-right" size="sm" />
                    </button>
                  </template>
                </ContextCategoryBrowser>
              </ScrollArea>
            </div>

            <div class="dual-col dual-right">
              <div class="dual-col-head">
                <div class="dual-head-main">
                  <span class="underline-tab is-static is-active dual-col-label">
                    {{ t('inspector.profiler.tabWire') }}
                  </span>
                </div>

                <div class="switch-bar-right">
                  <label
                    class="ctx-search is-dual-search"
                    :class="{ 'is-active': Boolean(wireSearchQuery) }"
                    @click="focusSearchLabel"
                  >
                    <Icon name="search" size="sm" class="ctx-search-icon" />
                    <input
                      v-model="wireSearchQuery"
                      type="text"
                      class="ctx-search-input"
                      :placeholder="t('inspector.profiler.searchWirePlaceholder')"
                      @keydown="handleSearchInputKeyDown($event, 'wire')"
                    />
                    <button
                      v-if="wireSearchQuery"
                      type="button"
                      class="ctx-search-clear"
                      :aria-label="t('inspector.clearSearch')"
                      @click.prevent="wireSearchQuery = ''"
                    >
                      <Icon name="close" size="sm" />
                    </button>
                  </label>
                </div>
              </div>
              <ScrollArea class="dual-scroll">
                <ContextDiagnosticsTabs
                  v-model:search-query="wireSearchQuery"
                  v-model:step-filter="wireStepFilter"
                  :detail="activeDetail"
                  :exchanges="exchanges"
                  :selected-exchange-id="selectedExchangeId"
                  :in-dual-column="true"
                  @select-exchange="handleWireStepSelect"
                />
              </ScrollArea>
            </div>
          </div>

          <div v-else class="single-workbench">
            <div class="detail-switch-bar">
              <div role="tablist" class="underline-tabs profiler-tabs view-mode-switch">
                <button
                  v-for="opt in viewTabOptions"
                  :key="opt.value"
                  type="button"
                  role="tab"
                  class="underline-tab"
                  :class="{ 'is-active': activeView === opt.value }"
                  :aria-selected="activeView === opt.value"
                  @click="selectView(opt.value)"
                >
                  {{ opt.label }}
                </button>
              </div>

              <div class="switch-bar-right">
                <div
                  v-if="activeView === 'visual' && contextPages.length > 1"
                  class="page-pill"
                  role="group"
                  :aria-label="currentPageGroupLabel"
                  data-testid="context-page-pill"
                >
                  <button
                    type="button"
                    class="req-step-btn"
                    :disabled="currentPageIndex <= 0"
                    :aria-label="t('inspector.profiler.prevPage')"
                    @click="selectPage(currentPageIndex - 1)"
                  >
                    <Icon name="chevron-left" size="sm" />
                  </button>
                  <Tooltip :text="currentPageTooltip" placement="bottom">
                    <span class="page-pill-label">
                      {{ t('inspector.profiler.pagePill', { n: currentPageIndex + 1, total: contextPages.length }) }}
                    </span>
                  </Tooltip>
                  <button
                    type="button"
                    class="req-step-btn"
                    :disabled="isLatestPage"
                    :aria-label="t('inspector.profiler.nextPage')"
                    @click="selectPage(currentPageIndex + 1)"
                  >
                    <Icon name="chevron-right" size="sm" />
                  </button>
                </div>
                <div v-if="activeView === 'visual' && showTocPopover" class="toc-popover-wrap">
                  <button
                    type="button"
                    class="toc-popover-trigger"
                    :class="{ 'is-open': tocPopoverOpen }"
                    :aria-expanded="tocPopoverOpen"
                    data-testid="toc-popover-trigger"
                    @click="tocPopoverOpen = !tocPopoverOpen"
                  >
                    <span class="toc-trigger-copy">
                      <span class="toc-trigger-label">{{ t('inspector.profiler.tocOutlineLabel') }}</span>
                      <span class="toc-trigger-val">{{ activeTocSummaryLabel }}</span>
                    </span>
                    <Icon class="toc-trigger-caret" name="chevron-down" size="sm" />
                  </button>

                  <div
                    v-if="tocPopoverOpen"
                    class="toc-popover-card"
                    role="menu"
                    @mouseleave="hoveredExchangeId = null"
                  >
                    <button
                      v-if="pinnedExchangeId !== null && selectedExchangeId !== defaultLiveExchangeId"
                      type="button"
                      role="menuitem"
                      class="toc-epoch-banner is-live-return"
                      @click="tocPopoverOpen = false; jumpToLive()"
                    >
                      {{ t('inspector.profiler.jumpLive') }}
                    </button>

                    <div
                      v-for="entry in tocMenuData.entries"
                      :key="`pop-${entry.chapter.id}`"
                      class="toc-pop-item"
                    >
                      <div
                        class="toc-pop-head"
                        :class="{ 'is-active': isChapterNodeActive(entry.chapter) }"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          class="toc-pop-row"
                          :class="{ 'is-active': isChapterNodeActive(entry.chapter) }"
                          @click="handleTocChapterClick(entry.chapter)"
                        >
                          <span class="toc-pop-title">{{ entry.chapter.label }}</span>
                          <span v-if="entry.chapter.hasCacheBreak" class="toc-pop-warn-dot" aria-hidden="true" />
                          <span v-if="entry.chapter.promptSnippet" class="toc-pop-sub">
                            {{ entry.chapter.promptSnippet }}
                          </span>
                        </button>

                        <button
                          v-if="entry.steps.length === 1"
                          type="button"
                          class="toc-req-chip"
                          :class="{
                            'is-selected': entry.steps[0]!.ex.id === selectedExchangeId,
                            'is-warn': entry.steps[0]!.hasCacheBreak,
                          }"
                          :data-exchange-id="entry.steps[0]!.ex.id"
                          :aria-pressed="entry.steps[0]!.ex.id === selectedExchangeId"
                          :aria-label="formatExchangeLabel(entry.steps[0]!.ex)"
                          @mouseenter="hoveredExchangeId = entry.steps[0]!.ex.id"
                          @mouseleave="hoveredExchangeId === entry.steps[0]!.ex.id && (hoveredExchangeId = null)"
                          @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredExchangeId = entry.steps[0]!.ex.id)"
                          @blur="hoveredExchangeId === entry.steps[0]!.ex.id && (hoveredExchangeId = null)"
                          @click="handleTocExchangeClick(entry.steps[0]!.ex)"
                        >
                          {{ entry.steps[0]!.shortTag }}
                        </button>
                        <span v-else-if="entry.chapter.seqRangeLabel" class="toc-pop-seq">
                          {{ entry.chapter.seqRangeLabel }}
                        </span>

                        <span class="toc-pop-tok" @click="handleTocChapterClick(entry.chapter)">
                          {{
                            entry.chapter.kind === 'prefix'
                              ? formatTokens(entry.chapter.tokens)
                              : `+${formatTokens(entry.chapter.tokens)}`
                          }}
                        </span>
                      </div>

                      <div v-if="entry.steps.length > 1" class="toc-pop-steps">
                        <button
                          v-for="step in entry.steps"
                          :key="`step-${step.ex.id}`"
                          type="button"
                          class="toc-req-chip"
                          :class="{
                            'is-selected': step.ex.id === selectedExchangeId,
                            'is-warn': step.hasCacheBreak,
                          }"
                          :data-exchange-id="step.ex.id"
                          :aria-pressed="step.ex.id === selectedExchangeId"
                          :aria-label="formatExchangeLabel(step.ex)"
                          @mouseenter="hoveredExchangeId = step.ex.id"
                          @mouseleave="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                          @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredExchangeId = step.ex.id)"
                          @blur="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                          @click="handleTocExchangeClick(step.ex)"
                        >
                          <span>{{ step.shortTag }}</span>
                          <span v-if="step.deltaTokens !== 0" class="toc-req-delta">
                            {{ formatSignedTokens(step.deltaTokens) }}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div v-if="tocMenuData.trailingSteps.length > 0" class="toc-pop-steps is-trailing">
                      <button
                        v-for="step in tocMenuData.trailingSteps"
                        :key="`orphan-${step.ex.id}`"
                        type="button"
                        class="toc-req-chip"
                        :class="{
                          'is-selected': step.ex.id === selectedExchangeId,
                          'is-warn': step.hasCacheBreak,
                        }"
                        :data-exchange-id="step.ex.id"
                        :aria-pressed="step.ex.id === selectedExchangeId"
                        :aria-label="formatExchangeLabel(step.ex)"
                        @mouseenter="hoveredExchangeId = step.ex.id"
                        @mouseleave="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                        @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredExchangeId = step.ex.id)"
                        @blur="hoveredExchangeId === step.ex.id && (hoveredExchangeId = null)"
                        @click="handleTocExchangeClick(step.ex)"
                      >
                        <span>{{ step.shortTag }}</span>
                        <span v-if="step.deltaTokens !== 0" class="toc-req-delta">
                          {{ formatSignedTokens(step.deltaTokens) }}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>

                <span
                  v-if="activeView === 'visual' && showTocPopover"
                  class="switch-bar-divider"
                  aria-hidden="true"
                />

                <IconButton
                  v-if="showFoldAllButton"
                  size="xs"
                  class="chapter-fold-btn"
                  data-testid="toggle-all-chapters"
                  :label="allChaptersCollapsed ? t('inspector.profiler.expandAll') : t('inspector.profiler.collapseAll')"
                  :tooltip="allChaptersCollapsed ? t('inspector.profiler.expandAll') : t('inspector.profiler.collapseAll')"
                  @click="toggleFoldAllChapters"
                >
                  <Icon :name="allChaptersCollapsed ? 'expand' : 'collapse'" size="sm" />
                </IconButton>

                <label
                  class="ctx-search"
                  :class="{ 'is-active': Boolean(activeSearchQuery) }"
                  @click="focusSearchLabel"
                >
                  <Icon name="search" size="sm" class="ctx-search-icon" />
                  <input
                    v-model="activeSearchQuery"
                    type="text"
                    class="ctx-search-input"
                    :placeholder="
                      activeView === 'wire'
                        ? t('inspector.profiler.searchWirePlaceholder')
                        : t('inspector.profiler.searchUnifiedPlaceholder')
                    "
                    @keydown="handleSearchInputKeyDown($event, 'single')"
                  />
                  <button
                    v-if="activeSearchQuery"
                    type="button"
                    class="ctx-search-clear"
                    :aria-label="t('inspector.clearSearch')"
                    @click.prevent="activeSearchQuery = ''"
                  >
                    <Icon name="close" size="sm" />
                  </button>
                </label>
              </div>
            </div>

            <ScrollArea class="single-scroll">
              <ContextCategoryBrowser
                v-if="activeView === 'visual'"
                v-model:selected-roles="selectedRoles"
                v-model:search-query="searchQuery"
                v-model:collapsed-chapter-ids="collapsedChapterIds"
                :items="activeDetail.items"
                :exchanges="exchanges"
                :role-summaries="activeDetail.exchange.groups"
                :tools-audit="activeDetail.tools_audit"
                :tools="activeDetail.tools"
                :delta="activeDetail.delta"
                :active-model="exchangeModelId(activeDetail.exchange)"
                :models="client.models?.value"
                :show-call-counts="recordedExchanges.length > 0"
                :total-input-tokens="activeDetail.exchange.tokens.input"
                :window-max="windowMax"
                :enable-chapters="true"
                :chapters="browserChapters"
                :focused-anchor="focusedTocAnchor"
                @inspect-chapter-steps="handleInspectChapterSteps"
                @inspect="handleInspect"
              >
                <template v-if="!isLatestPage" #footer>
                  <button type="button" class="page-continue" data-testid="page-continue" @click="openNextPageHandoff">
                    <span>{{ t('inspector.profiler.pageContinue', { n: currentPageIndex + 2 }) }}</span>
                    <Icon name="chevron-right" size="sm" />
                  </button>
                </template>
              </ContextCategoryBrowser>
              <ContextDiagnosticsTabs
                v-else
                v-model:search-query="wireSearchQuery"
                v-model:step-filter="wireStepFilter"
                :detail="activeDetail"
                :exchanges="exchanges"
                :selected-exchange-id="selectedExchangeId"
                @select-exchange="handleWireStepSelect"
              />
            </ScrollArea>
          </div>
        </template>
      </div>

      <Teleport to="body">
        <div
          v-if="hoveredBarCard && !dialogState"
          ref="barHoverRef"
          class="bar-hover-card"
          :class="{ 'is-positioned': barHoverPositioned }"
          :style="barHoverStyle"
          role="tooltip"
        >
          <div class="bar-tip-head">
            <span class="bar-tip-title">{{ hoveredBarCard.title }}</span>
            <span class="bar-tip-tokens">{{ hoveredBarCard.tokens }}</span>
          </div>

          <div v-if="hoveredBarCard.metricsText" class="bar-tip-metrics">
            {{ hoveredBarCard.metricsText }}
          </div>

          <div
            v-if="hoveredBarCard.userText || hoveredBarCard.replyText || hoveredBarCard.cacheBreakText"
            class="bar-tip-body"
          >
            <div v-if="hoveredBarCard.userText" class="bar-tip-row">
              <span class="bar-tip-tag" data-context-role="user">
                <span class="bar-tip-dot" aria-hidden="true" />
                <span>{{ t('inspector.profiler.briefUserShort') }}</span>
              </span>
              <span class="bar-tip-text">{{ hoveredBarCard.userText }}</span>
            </div>

            <div v-if="hoveredBarCard.replyText" class="bar-tip-row">
              <span
                class="bar-tip-tag"
                :class="{ 'is-danger': hoveredBarCard.replyRole === 'danger' }"
                :data-context-role="hoveredBarCard.replyRole === 'danger' ? undefined : hoveredBarCard.replyRole"
              >
                <span class="bar-tip-dot" aria-hidden="true" />
                <span>{{ hoveredBarCard.replyLabel }}</span>
              </span>
              <span class="bar-tip-text is-secondary">{{ hoveredBarCard.replyText }}</span>
            </div>

            <div v-if="hoveredBarCard.cacheBreakText" class="bar-tip-warn">
              {{ hoveredBarCard.cacheBreakText }}
            </div>
          </div>
        </div>
      </Teleport>

      <ContextItemDialog
        v-if="dialogState && activeDialogEntity"
        :entity="activeDialogEntity"
        :index="dialogState.index"
        :total="dialogState.entities.length"
        :models="client.models?.value"
        :total-input-tokens="activeDetail?.exchange.tokens.input"
        :delta="activeDetail?.delta"
        @close="closeDialog"
        @navigate="navigateDialog"
        @jump-exchange="selectExchange"
      />
    </template>
  </section>
</template>

<style scoped>
.context-profiler {
  --insp-grid-line: color-mix(in srgb, var(--color-text) 8%, transparent);
  --insp-grid-col: color-mix(in srgb, var(--color-text) 5.5%, transparent);
  --insp-card-bd: color-mix(in srgb, var(--color-text) 12%, transparent);
  --insp-card-bd-hover: color-mix(in srgb, var(--color-text) 20%, transparent);
  --insp-today-blue: var(--color-accent);
  --insp-today-line: color-mix(in srgb, var(--color-accent) 65%, transparent);
  --insp-ruby: var(--color-context-compaction);
  --insp-ruby-soft: color-mix(in srgb, var(--color-context-compaction) 12%, var(--color-bg));
  --insp-ruby-bd: color-mix(in srgb, var(--color-context-compaction) 42%, transparent);
  --insp-milestone: var(--color-done);
  --insp-milestone-soft: var(--color-done-soft);

  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-variant-numeric: proportional-nums;
  font-size: var(--text-xs);
  -webkit-app-region: no-drag;
}

.context-profiler:focus,
.context-profiler:focus-visible,
.context-profiler button:focus,
.context-profiler button:focus-visible {
  outline: none;
}

.role-chip:focus-visible,
.comp-seg:focus-visible,
.toc-popover-trigger:focus-visible,
.chapter-fold-btn:focus-visible,
.toc-pop-row:focus-visible,
.toc-req-chip:focus-visible {
  box-shadow: var(--p-focus-ring);
}

.context-profiler :deep([data-context-role]),
.context-profiler [data-context-role] {
  --role-ink: var(--context-color, var(--color-text-muted));
  --role-swatch: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 86%, var(--color-bg));
  --role-fill-strong: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 16%, var(--color-bg));
  --role-fill-soft: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 7%, var(--color-bg));
  --role-bd: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 26%, transparent);
}

.context-profiler :deep([data-context-role="system"]),
.context-profiler [data-context-role="system"] {
  --role-ink: var(--color-text-muted);
  --role-swatch: color-mix(in srgb, var(--color-text-muted) 76%, var(--color-bg));
  --role-fill-strong: color-mix(in srgb, var(--color-text-muted) 14%, var(--color-bg));
  --role-fill-soft: color-mix(in srgb, var(--color-text-muted) 6%, var(--color-bg));
  --role-bd: color-mix(in srgb, var(--color-text-muted) 22%, transparent);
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

.profiler-skeleton,
.profiler-detail-skeleton {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

.profiler-skeleton :deep(.ui-skeleton),
.profiler-detail-skeleton :deep(.ui-skeleton) {
  background: var(--color-fill-2);
}

.profiler-skeleton-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.profiler-skeleton-rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.profiler-skeleton-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 22px;
}

.profiler-skeleton-spacer {
  flex: 1;
}

.context-detail-host {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.context-overview-head {
  container-type: inline-size;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  padding-bottom: var(--space-1-5);
}

.overview-visuals {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.zoom-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
  min-height: 22px;
  min-width: 0;
}

.zoom-header-meta {
  display: inline-flex;
  align-items: baseline;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
  min-width: 0;
  margin-left: auto;
}

.primary-usage {
  flex: 0 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}

.usage-used {
  font-size: var(--text-lg);
  line-height: var(--leading-solid);
  letter-spacing: -0.015em;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.usage-max {
  font-size: var(--text-xs);
  line-height: var(--leading-solid);
  color: var(--color-text-faint);
}

.usage-pct {
  flex: none;
  display: inline-flex;
  align-items: baseline;
  padding: 2.5px 6px;
  margin-left: 2px;
  border-radius: var(--radius-full);
  border: var(--p-hairline) solid transparent;
  background: var(--color-fill-2);
  font-size: 11px;
  line-height: var(--leading-solid);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
  cursor: default;
}

.usage-pct.is-warn {
  background: var(--color-warning-soft);
  border-color: var(--color-warning-bd);
  color: var(--color-warning);
}

.usage-pct.is-danger {
  background: var(--color-danger-soft);
  border-color: var(--color-danger-bd);
  color: var(--color-danger);
}

.bar-hover-card {
  position: fixed;
  z-index: var(--z-tooltip);
  width: max-content;
  max-width: 320px;
  min-width: 190px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-lg);
  font-family: var(--font-ui);
  font-variant-numeric: proportional-nums;
  font-size: var(--text-xs);
  line-height: 1.4;
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.bar-hover-card.is-positioned {
  opacity: 1;
}

.bar-tip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: 11px;
}

.bar-tip-title {
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.bar-tip-tokens {
  color: var(--color-text-muted);
  font-weight: var(--weight-medium);
  white-space: nowrap;
}

.bar-tip-metrics {
  margin-top: 3px;
  font-size: 11px;
  line-height: 1.35;
  color: var(--color-text-muted);
}

.bar-tip-body {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: var(--p-hairline) solid var(--color-line);
}

.bar-tip-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: 7px;
}

.bar-tip-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--color-text-muted);
  white-space: nowrap;
}

.bar-tip-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--context-color, var(--color-text-muted));
  flex: none;
}

.bar-tip-tag.is-danger,
.bar-tip-tag.is-danger .bar-tip-dot {
  color: var(--color-danger);
}

.bar-tip-tag.is-danger .bar-tip-dot {
  background: var(--color-danger);
}

.bar-tip-text {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  color: var(--color-text);
  font-size: var(--text-xs);
  line-height: 1.4;
}

.bar-tip-text.is-secondary {
  color: var(--color-text-muted);
}

.bar-tip-warn {
  font-size: 11px;
  line-height: 1.35;
  color: var(--color-warning);
  font-weight: var(--weight-medium);
}

.perf-capsule {
  display: inline-flex;
  align-items: baseline;
  padding: 0;
  border: none;
  background: transparent;
  max-width: 100%;
}

.perf-divider {
  flex: none;
  align-self: center;
  width: 1px;
  height: 10px;
  margin: 0 6px;
  background: color-mix(in srgb, var(--color-text) 12%, transparent);
}

.perf-cell {
  display: inline-flex;
  align-items: baseline;
  gap: 3.5px;
  padding: 2px 3px;
  margin: 0 -3px;
  border-radius: var(--radius-xs);
  white-space: nowrap;
  cursor: default;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.perf-cell:hover {
  background: var(--color-hover);
}

.perf-ring-svg,
.perf-spark-svg {
  flex: none;
  display: block;
  align-self: center;
}

@container (max-width: 430px) {
  .perf-spark-svg {
    display: none;
  }
}

.perf-ring-track {
  stroke: color-mix(in srgb, var(--color-text) 13%, transparent);
  stroke-width: 2;
}

.perf-ring-arc {
  stroke: var(--color-accent);
  stroke-width: 2;
  stroke-linecap: round;
}

.perf-ring-arc.is-warn {
  stroke: var(--color-warning);
}

.perf-spark-area {
  fill: color-mix(in srgb, var(--color-accent) 14%, transparent);
}

.perf-spark-line {
  fill: none;
  stroke: color-mix(in srgb, var(--color-accent) 82%, var(--color-text));
  stroke-width: 1.25;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.perf-spark-dot {
  fill: var(--color-accent);
  stroke: var(--color-bg);
  stroke-width: 0.9;
}

.perf-label {
  font-size: 10.5px;
  line-height: 1;
  color: var(--color-text-muted);
}

.perf-val {
  font-size: 11.5px;
  line-height: 1;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.perf-val.is-hoverable {
  text-decoration-line: underline;
  text-decoration-style: dashed;
  text-decoration-color: color-mix(in srgb, currentColor 42%, transparent);
  text-underline-offset: 2.5px;
  text-decoration-thickness: 1px;
}

.perf-cell:hover .perf-val.is-hoverable {
  text-decoration-color: currentColor;
}

.perf-val.is-warn {
  color: var(--color-warning);
}

.perf-unit {
  font-size: 10.5px;
  line-height: 1;
  color: var(--color-text-muted);
}

.composition-bar {
  display: flex;
  gap: 1.5px;
  height: 8px;
  border-radius: 4px;
  background: var(--color-fill-1);
  overflow: hidden;
}

.comp-seg {
  display: block;
  height: 100%;
  flex: none;
  min-width: 4px;
  border: 0;
  border-radius: 2px;
  padding: 0;
  background: var(--role-swatch, var(--context-color));
  cursor: pointer;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.comp-seg.is-dim {
  opacity: 0.26;
}

.role-filter-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 8px;
  margin: 0 -4px;
}

.role-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  height: 20px;
  padding: 2px 5px;
  border-radius: var(--radius-xs);
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out),
    opacity var(--duration-fast) var(--ease-out);
}

.role-chip.is-dim {
  opacity: 0.38;
}

.role-chip:hover {
  background: var(--color-hover);
}

.role-chip:hover .chip-name {
  color: var(--color-text);
}

.role-chip[aria-pressed="true"] {
  background: var(--role-fill-strong, var(--color-fill-2));
}

.role-chip[aria-pressed="true"] .chip-name,
.role-chip[aria-pressed="true"] .chip-tok {
  color: var(--role-ink, var(--color-text));
}

.chip-swatch {
  flex: none;
  align-self: center;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--role-swatch, var(--context-color));
}

.chip-name {
  font-size: 10.5px;
  line-height: 1;
  color: var(--color-text-muted);
  transition: color var(--duration-fast) var(--ease-out);
}

.chip-tok {
  font-size: 11.5px;
  line-height: 1;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.role-chip.is-reset-chip {
  color: var(--color-accent);
}

.role-chip.is-reset-chip .chip-name,
.chip-reset-mark {
  font-size: 10.5px;
  line-height: 1;
  font-weight: var(--weight-medium);
  color: var(--color-accent);
}

.single-workbench {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.detail-switch-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: 30px;
  margin: 0 var(--space-3);
  padding: 0;
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
}

.underline-tabs {
  display: inline-flex;
  align-items: stretch;
  gap: var(--space-4);
  align-self: stretch;
  min-width: 0;
}

.view-mode-switch {
  flex: none;
}

.underline-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-height: 30px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}

.underline-tab.is-static {
  cursor: default;
}

.underline-tab:hover:not(.is-active):not(.is-static) {
  color: var(--color-text);
}

.underline-tab.is-active {
  color: var(--color-text);
  font-weight: var(--weight-section-label);
}

.underline-tab.is-active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(-1 * var(--p-hairline));
  height: 1.5px;
  border-radius: var(--radius-full);
  background: var(--color-text);
}

.underline-tab:focus-visible {
  border-radius: var(--radius-xs);
  box-shadow: var(--p-focus-ring);
}

.ctx-search {
  position: relative;
  margin-left: auto;
  flex: 0 0 24px;
  width: 24px;
  min-width: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0;
  height: 24px;
  padding: 0;
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-faint);
  cursor: pointer;
  overflow: hidden;
  transition:
    flex-basis var(--duration-base) var(--ease-out),
    width var(--duration-base) var(--ease-out),
    padding var(--duration-base) var(--ease-out),
    background var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.ctx-search:hover:not(:focus-within):not(.is-active) {
  background: var(--color-hover);
  color: var(--color-text-muted);
}

.ctx-search:focus-within,
.ctx-search.is-active {
  flex: 0 1 196px;
  width: 196px;
  min-width: 96px;
  justify-content: flex-start;
  gap: var(--space-1-5);
  padding: 0 var(--space-2);
  background: var(--color-bg);
  border-color: var(--insp-card-bd);
  cursor: text;
}

.ctx-search:focus-within {
  border-color: var(--color-line-strong);
}

.ctx-search-icon {
  flex: none;
  display: block;
  color: currentColor;
}

.ctx-search:focus-within .ctx-search-icon,
.ctx-search.is-active .ctx-search-icon {
  color: var(--color-text-muted);
}

.ctx-search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  padding: 0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text);
}

.ctx-search:not(:focus-within):not(.is-active) .ctx-search-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.ctx-search-input:focus,
.ctx-search-input:focus-visible {
  outline: none;
  box-shadow: none;
}

.ctx-search-input::placeholder {
  color: var(--color-text-faint);
}

.ctx-search-clear {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-faint);
  cursor: pointer;
}

.ctx-search-clear:hover {
  color: var(--color-text);
  background: var(--color-hover);
}

.single-scroll {
  flex: 1;
  min-height: 0;
}

.page-continue {
  display: flex;
  align-items: center;
  gap: 2px;
  width: calc(100% + 12px);
  margin: 8px -6px 0;
  padding: 8px 6px 4px;
  border: none;
  border-top: var(--p-hairline) solid var(--insp-grid-line);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}

.page-continue:hover {
  color: var(--color-accent);
}

.page-continue:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.dual-workbench {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(380px, 1.08fr) minmax(350px, 0.92fr);
  border-top: var(--p-hairline) solid var(--insp-grid-line);
}

.dual-col {
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.dual-col-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: 32px;
  padding: 0 var(--space-4);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
}

.dual-head-main {
  display: flex;
  align-items: center;
  align-self: stretch;
  gap: var(--space-2);
  min-width: 0;
  flex: 1 1 auto;
}

.dual-col-label {
  flex: none;
}

.workbench-req-capsule,
.page-pill {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  height: 20px;
  padding: 0 2px;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-text) 4.5%, var(--color-bg));
  min-width: 0;
}

.page-pill {
  flex: none;
  margin-right: var(--space-1-5);
}

.req-step-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.req-step-btn:hover:not(:disabled) {
  color: var(--color-text);
  background: var(--color-hover);
}

.req-step-btn:disabled {
  opacity: 0.32;
  cursor: default;
}

.req-step-btn:focus-visible,
.workbench-reset-live:focus-visible {
  box-shadow: var(--p-focus-ring);
}

.req-active-label,
.page-pill-label {
  padding: 0 4px;
  font-size: 11px;
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.req-active-label.is-compaction {
  color: var(--insp-ruby);
}

.req-active-label.is-preview {
  color: var(--color-accent);
}

.workbench-reset-live {
  flex: none;
  padding: 0 var(--space-1);
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-accent);
  font-family: var(--font-ui);
  font-size: 11px;
  font-weight: var(--weight-medium);
  cursor: pointer;
  white-space: nowrap;
}

.workbench-reset-live:hover {
  text-decoration: underline;
}

.ctx-search.is-dual-search:focus-within,
.ctx-search.is-dual-search.is-active {
  flex: 0 1 220px;
  width: 220px;
}

.context-profiler.is-dual .context-overview-head {
  padding-inline: var(--space-4);
}

.dual-left {
  border-right: var(--p-hairline) solid var(--insp-grid-line);
}

.dual-scroll {
  flex: 1;
  min-height: 0;
}

.switch-bar-right {
  margin-left: auto;
  margin-right: -4px;
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.switch-bar-right .ctx-search {
  margin-left: 0;
}

.switch-bar-right .ctx-search:focus-within,
.switch-bar-right .ctx-search.is-active {
  margin-right: 4px;
}

.switch-bar-divider {
  flex: none;
  align-self: center;
  width: 1px;
  height: 12px;
  margin: 0 2px;
  background: color-mix(in srgb, var(--color-text) 12%, transparent);
}

.switch-bar-right .chapter-fold-btn {
  width: 24px;
  height: 24px;
  color: var(--color-text-faint);
}

.switch-bar-right .chapter-fold-btn:hover:not(:disabled) {
  color: var(--color-text-muted);
}

.toc-popover-wrap {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 24px;
}

.toc-popover-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 5px;
  border-radius: var(--radius-xs);
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.toc-popover-trigger:hover,
.toc-popover-trigger.is-open {
  background: var(--color-hover);
}

.toc-trigger-copy {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.toc-trigger-label {
  color: var(--color-text-muted);
  font-weight: var(--weight-regular);
}

.toc-trigger-val {
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.toc-trigger-caret {
  flex: none;
  display: block;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}

.toc-popover-trigger.is-open .toc-trigger-caret {
  transform: rotate(180deg);
  color: var(--color-text-muted);
}

.toc-popover-card {
  position: absolute;
  top: calc(100% + 5px);
  right: 0;
  z-index: var(--z-tooltip);
  width: 280px;
  max-height: 300px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-lg);
}

.toc-epoch-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 24px;
  margin-bottom: 2px;
  padding: 2px 8px;
  border-radius: var(--radius-xs);
  border: var(--p-hairline) solid var(--insp-ruby-bd);
  background: var(--insp-ruby-soft);
  color: var(--insp-ruby);
  font-family: var(--font-ui);
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  cursor: pointer;
}

.toc-epoch-banner.is-live-return {
  border-color: var(--color-accent-bd);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.toc-pop-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.toc-pop-head {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 5px 0 0;
  border-radius: var(--radius-xs);
  transition: background-color var(--duration-fast) var(--ease-out);
}

.toc-pop-head:hover {
  background: var(--color-hover);
}

.toc-pop-head.is-active {
  background: var(--color-accent-soft);
}

.toc-pop-row {
  flex: 1 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 27px;
  padding: 3px 4px 3px 7px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.toc-pop-title {
  flex: none;
  font-size: 11.5px;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.toc-pop-row.is-active .toc-pop-title {
  color: var(--color-accent);
}

.toc-pop-warn-dot {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: var(--radius-full);
  background: var(--color-warning);
}

.toc-pop-sub {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
  font-size: 10.5px;
}

.toc-pop-seq {
  flex: none;
  font-size: 10.5px;
  color: var(--color-text-faint);
  white-space: nowrap;
}

.toc-pop-tok {
  flex: none;
  min-width: 38px;
  text-align: right;
  font-size: 11px;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
  cursor: pointer;
}

.toc-pop-steps {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px;
  padding: 1px 6px 4px 14px;
}

.toc-pop-steps.is-leading {
  margin-bottom: 2px;
  padding: 2px 6px 4px;
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
}

.toc-pop-steps.is-trailing {
  margin-top: 2px;
  padding: 4px 6px 2px;
  border-top: var(--p-hairline) solid var(--insp-grid-line);
}

.toc-req-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 19px;
  padding: 0 5px;
  border-radius: var(--radius-xs);
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: 10.5px;
  line-height: 1;
  font-weight: var(--weight-medium);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.toc-req-chip:hover {
  background: var(--color-fill-2);
  color: var(--color-text);
}

.toc-req-chip.is-warn {
  color: var(--color-warning);
}

.toc-req-chip.is-selected {
  background: var(--color-fill-2);
  color: var(--color-text);
  font-weight: var(--weight-section-label);
}

.toc-req-delta {
  font-size: 10px;
  color: var(--color-text-muted);
}
</style>
