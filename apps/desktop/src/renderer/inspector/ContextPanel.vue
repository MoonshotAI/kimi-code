<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  ScrollArea,
  SegmentedControl,
  Skeleton,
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
} from '@moonshot-ai/app-core/api';
import ContextCategoryBrowser from './ContextCategoryBrowser.vue';
import ContextDiagnosticsTabs from './ContextDiagnosticsTabs.vue';
import ContextItemDialog from './ContextItemDialog.vue';
import {
  CONTEXT_ROLE_ORDER,
  buildExchangeBriefDigests,
  buildMetricSparkline,
  cacheHitPercent,
  computeArbitraryExchangeDelta,
  computeSessionTelemetrySummary,
  exchangeTps,
  formatDurationMs,
  formatTps,
  truncateBriefSnippet,
  type InspectableEntity,
  type MetricSparklineGeometry,
  type MetricSparklineSample,
} from './contextProfilerHelpers';

type ViewMode = 'visual' | 'delta' | 'wire';
type RightPaneMode = 'delta' | 'wire';

const DUAL_COLUMN_WIDTH = 880;
const RUNNING_REFRESH_MIN_INTERVAL_MS = 350;
const PLOT_HEIGHT = 80;
const PLOT_TOP_PAD = 10;
const PLOT_BOTTOM_Y = 75;
const PLOT_PAD_X = 14;
const WATERFALL_MIN_STEP_PX = 11;
const Y_AXIS_GUTTER_PX = 36;

let chartInstanceSeq = 0;

interface WaterfallChartPoint {
  id: string;
  index: number;
  ex: SessionContextExchangeSummary;
  x: number;
  y: number;
  colLeft: number;
  colRight: number;
  slotWidthPx: number;
  anchorOffsetPx: number;
  isCompacted: boolean;
  isCacheBreak: boolean;
}

interface ChartTurnDivider {
  x: number;
  turnId: number;
  exchangeId: string;
}

interface YAxisTick {
  value: number;
  y: number;
  label: string;
  isZero: boolean;
}

interface WaterfallRoleSeg {
  role: string;
  y: number;
  h: number;
}

interface WaterfallColumn {
  pt: WaterfallChartPoint;
  x: number;
  w: number;
  baseY: number;
  baseH: number;
  deltaY: number;
  deltaH: number;
  kind: 'init' | 'grow' | 'steady' | 'drop';
  markerY: number;
  bridge: { x1: number; x2: number; y: number } | null;
  roleSegs: WaterfallRoleSeg[];
}

const props = defineProps<{
  sessionId: string;
  initialWidth?: number;
}>();

const { t } = useI18n();
const client = useKimiWebClient();
const infoStore = sessionInfoStore();

const rootRef = ref<HTMLElement | null>(null);
const trendBarsRef = ref<HTMLElement | null>(null);
const barHoverRef = ref<HTMLElement | null>(null);
const barHoverPositioned = ref(false);
const barHoverStyle = ref<Record<string, string>>({});
const panelWidth = ref(props.initialWidth ?? 0);
const chartViewportWidth = ref(0);
const chartUid = ++chartInstanceSeq;
const areaCompareGradId = `ctx-diff-grad-${chartUid}`;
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
const rightPaneTab = ref<RightPaneMode>('delta');
const selectedRoles = ref<string[]>([]);
const searchQuery = ref('');
const deltaSearchQuery = ref('');
const wireSearchQuery = ref('');
const customCompareBaseId = ref<string | null>(null);
const compareBaseDetail = shallowRef<SessionContextExchangeDetail | null>(null);
const compareLoading = ref(false);
const dialogState = ref<{ entities: InspectableEntity[]; index: number } | null>(null);

const detailCache = new Map<string, SessionContextExchangeDetail>();
let listReqSeq = 0;
let detailReqSeq = 0;
let compareReqSeq = 0;
let resizeObserver: ResizeObserver | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshInFlight = false;
let refreshQueued = false;
let refreshDeferredForDialog = false;
let lastRefreshCompletedAt = 0;
let skipNextBarAutoScroll = false;

const isDualColumn = computed(() => panelWidth.value >= DUAL_COLUMN_WIDTH);

function cancelScheduledRefresh(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function syncPanelWidth(): void {
  if (trendBarsRef.value && trendBarsRef.value.clientWidth > 0) {
    chartViewportWidth.value = trendBarsRef.value.clientWidth;
  }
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

onMounted(() => {
  syncPanelWidth();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => syncPanelWidth());
    if (rootRef.value) resizeObserver.observe(rootRef.value);
    if (trendBarsRef.value) resizeObserver.observe(trendBarsRef.value);
  }
  window.addEventListener('keydown', handleWindowKeyDown);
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
  }
});

watch(trendBarsRef, (el, prevEl) => {
  if (prevEl && resizeObserver) resizeObserver.unobserve(prevEl);
  if (el) {
    resizeObserver?.observe(el);
    syncPanelWidth();
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeyDown);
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

const compactedExchangeIds = computed<ReadonlySet<string>>(() => {
  const ids = new Set<string>();
  for (const ev of exchangesRes.value?.events ?? []) {
    if (ev.kind === 'compaction' && ev.exchange_id) {
      ids.add(ev.exchange_id);
    }
  }
  return ids;
});

function pickDefaultExchangeId(list: SessionContextExchangesResponse | null): string {
  const listExchanges = list?.exchanges ?? [];
  const nextEx = listExchanges.find((ex) => ex.kind === 'next');
  if (
    nextEx &&
    (list?.events ?? []).some((ev) => ev.kind === 'compaction' && ev.exchange_id === nextEx.id)
  ) {
    return nextEx.id;
  }
  const recorded = listExchanges.filter((ex) => ex.kind !== 'next');
  if (recorded.length > 0) return recorded[recorded.length - 1]!.id;
  return listExchanges[0]?.id ?? 'next';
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

  const api = getKimiWebApi();
  if (typeof api.getSessionContextExchangeDetail !== 'function') return null;

  const det = await api.getSessionContextExchangeDetail(sid, exchangeId, undefined, options);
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

  const api = getKimiWebApi();
  if (typeof api.getSessionContextExchanges !== 'function') {
    unsupportedLedgerEndpoint.value = true;
    exchangesRes.value = null;
    activeDetail.value = null;
    if (seq === listReqSeq) loading.value = false;
    return;
  }

  try {
    const res = await api.getSessionContextExchanges(sid, undefined, options);
    if (seq !== listReqSeq || props.sessionId !== sid) return;

    unsupportedLedgerEndpoint.value = false;
    const hasRecorded = res.exchanges.some((e) => e.kind !== 'next');
    if (res.legacy_history || !hasRecorded) {
      exchangesRes.value = res;
      activeDetail.value = null;
      return;
    }

    const targetId =
      pinnedExchangeId.value && res.exchanges.some((e) => e.id === pinnedExchangeId.value)
        ? pinnedExchangeId.value
        : pickDefaultExchangeId(res);
    const targetSummary = res.exchanges.find((e) => e.id === targetId);
    const det = await resolveExchangeDetail(sid, targetId, targetSummary, options);
    if (seq !== listReqSeq || props.sessionId !== sid) return;
    exchangesRes.value = res;
    if (det && activeDetail.value !== det) {
      activeDetail.value = det;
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

function resetCompareBase(): void {
  compareReqSeq += 1;
  customCompareBaseId.value = null;
  compareBaseDetail.value = null;
  compareLoading.value = false;
}

async function loadCompareBaseDetail(sid: string, baseId: string): Promise<void> {
  const seq = ++compareReqSeq;
  compareLoading.value = true;
  try {
    const summaryItem = exchanges.value.find((e) => e.id === baseId);
    const det = await resolveExchangeDetail(sid, baseId, summaryItem, sessionObservationOptions(sid));
    if (seq !== compareReqSeq || props.sessionId !== sid) return;
    compareBaseDetail.value = det;
  } catch (err) {
    if (seq !== compareReqSeq || props.sessionId !== sid) return;
    if (err instanceof Error && err.name === 'AbortError') return;
    compareBaseDetail.value = null;
  } finally {
    if (seq === compareReqSeq) compareLoading.value = false;
  }
}

function openDeltaView(): void {
  if (isDualColumn.value) {
    rightPaneTab.value = 'delta';
  } else {
    activeView.value = 'delta';
  }
}

function selectExchange(exchangeId: string, options?: { preserveCompareBase?: boolean }): void {
  if (!props.sessionId) return;
  hoveredExchangeId.value = null;
  if (!options?.preserveCompareBase) {
    resetCompareBase();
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
    openDeltaView();
    return;
  }
  customCompareBaseId.value = baseId;
  void loadCompareBaseDetail(props.sessionId, baseId);
  if (targetId !== selectedExchangeId.value) {
    selectExchange(targetId, { preserveCompareBase: true });
  }
  openDeltaView();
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
  if (
    ex.id === selectedExchangeId.value &&
    pinnedExchangeId.value !== null &&
    ex.id !== defaultLiveExchangeId.value
  ) {
    jumpToLive({ preserveScroll: true });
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
      '.ui-dialog:not([inert]), [role="dialog"]:not([inert]), [role="menu"], [role="listbox"]',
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
  const wasFocusedOnBar = Boolean(focusContextEl?.closest('.bar-slot'));
  stepExchange(ev.key === 'ArrowLeft' ? -1 : 1);
  if (wasFocusedOnBar) {
    void nextTick(() => {
      trendBarsRef.value?.querySelector<HTMLButtonElement>('.bar-slot.is-selected')?.focus();
    });
  }
}

function handleSearchInputKeyDown(ev: KeyboardEvent): void {
  if (ev.isComposing || ev.key !== 'Escape') return;
  ev.stopPropagation();
  (ev.currentTarget as HTMLElement | null)?.blur();
  rootRef.value?.focus({ preventScroll: true });
}

function normalizeWheelPixels(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * 36;
  if (deltaMode === 2) return delta * 120;
  return delta;
}

function handleTrendBarsWheel(ev: WheelEvent): void {
  const container = trendBarsRef.value;
  if (!container || container.scrollWidth <= container.clientWidth + 1) return;
  if (Math.abs(ev.deltaX) >= Math.abs(ev.deltaY)) return;
  if (ev.deltaY === 0) return;
  ev.preventDefault();
  container.scrollLeft += normalizeWheelPixels(ev.deltaY, ev.deltaMode);
}

function scrollSelectedBarIntoView(): void {
  if (dialogState.value !== null) return;
  const container = trendBarsRef.value;
  if (!container || container.scrollWidth <= container.clientWidth + 2) return;
  const activeEl = container.querySelector<HTMLElement>('.bar-slot.is-selected');
  activeEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

watch(
  [selectedExchangeId, () => exchanges.value.length],
  () => {
    if (skipNextBarAutoScroll) {
      skipNextBarAutoScroll = false;
      return;
    }
    void nextTick(scrollSelectedBarIntoView);
  },
  { flush: 'post', immediate: true },
);

function jumpToLive(options?: { preserveScroll?: boolean }): void {
  hoveredExchangeId.value = null;
  resetCompareBase();
  if (options?.preserveScroll) {
    skipNextBarAutoScroll = true;
  }
  pinnedExchangeId.value = null;
  if (props.sessionId) {
    void fetchDetail(props.sessionId, defaultLiveExchangeId.value);
  }
}

watch(
  () => props.sessionId,
  () => {
    cancelScheduledRefresh();
    resetCompareBase();
    skipNextBarAutoScroll = false;
    refreshQueued = false;
    refreshDeferredForDialog = false;
    lastRefreshCompletedAt = 0;
    unsupportedLedgerEndpoint.value = false;
    pinnedExchangeId.value = null;
    hoveredLegendRole.value = null;
    selectedRoles.value = [];
    searchQuery.value = '';
    deltaSearchQuery.value = '';
    wireSearchQuery.value = '';
    dialogState.value = null;
    exchangesRes.value = null;
    activeDetail.value = null;
    detailCache.clear();
    void fetchProfiler('reset');
  },
  { immediate: true },
);

const isCustomComparisonActive = computed(() =>
  Boolean(
    customCompareBaseId.value &&
      activeDetail.value &&
      customCompareBaseId.value !== activeDetail.value.exchange.id,
  ),
);

const isDeltaViewVisible = computed(() =>
  isDualColumn.value ? rightPaneTab.value === 'delta' : activeView.value === 'delta',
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

function formatExchangeLabel(ex: SessionContextExchangeSummary): string {
  if (ex.kind === 'next') return t('inspector.profiler.nextPreviewLabel');
  const seq = ex.seq ?? 1;
  if (ex.kind === 'compaction') return `✂ ${t('inspector.profiler.compactionRequest', { seq })}`;
  const base = t('inspector.profiler.requestLabel', { seq });
  if (ex.turn_id !== undefined) {
    const digest = exchangeDigests.value.get(ex.id);
    if ((digest?.turnTotalSteps ?? 1) <= 1 || ex.step === undefined) {
      return `${base} · ${t('inspector.profiler.requestTurnOnly', { turn: ex.turn_id })}`;
    }
    return `${base} · ${t('inspector.profiler.requestTurnStep', { turn: ex.turn_id, step: ex.step })}`;
  }
  return base;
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
    ? `${t('inspector.profiler.cacheBreakBadge')} · ${t(`inspector.profiler.cacheBreakReason.${ex.cache_break.reason}`)}`
    : undefined;
  const baseCard = {
    title,
    tokens,
    ...(metricsText ? { metricsText } : {}),
    ...(cacheBreakText ? { cacheBreakText } : {}),
  };

  if (ex.kind === 'compaction') {
    const compactionText = digest?.outputText ?? digest?.stepEntered;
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

  const userText = digest?.turnPrompt;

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
    const lastMain = recordedExchanges.value.at(-1);
    const lastDigest = lastMain ? exchangeDigests.value.get(lastMain.id) : undefined;
    const sameTurn =
      lastMain &&
      (digest?.turnNumber === undefined || lastMain.turn_id === digest.turnNumber);
    const cachedPrevReply =
      sameTurn && lastMain ? extractCachedAssistantReplyText(lastMain.id) : undefined;
    const prevReply = cachedPrevReply ?? (sameTurn ? lastDigest?.outputText : undefined);
    const prevIsTool =
      Boolean(sameTurn && !cachedPrevReply && lastDigest?.outputKind === 'tool_call');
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
  const track = trendBarsRef.value;
  const card = barHoverRef.value;
  if (!id || !track || !card) {
    barHoverPositioned.value = false;
    return;
  }
  const slotEl = [...track.querySelectorAll<HTMLElement>('.bar-slot')].find(
    (el) => el.dataset.exchangeId === id,
  );
  if (!slotEl) {
    barHoverPositioned.value = false;
    return;
  }
  const barRect = slotEl.getBoundingClientRect();
  const trackRect = track.getBoundingClientRect();
  const cw = card.offsetWidth || 280;
  const ch = card.offsetHeight || 72;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const margin = 8;
  const gap = 6;

  let top = trackRect.bottom + gap;
  if (top + ch > vh - margin && trackRect.top - gap - ch >= margin) {
    top = trackRect.top - gap - ch;
  }

  const minLeft = rootRef.value
    ? Math.max(margin, rootRef.value.getBoundingClientRect().left + 6)
    : margin;
  const maxLeft = Math.max(minLeft, vw - margin - cw);
  const rawAnchorOffset = Number(slotEl.dataset.anchorX);
  const anchorClientX =
    barRect.left + (Number.isFinite(rawAnchorOffset) ? rawAnchorOffset : barRect.width / 2);
  const left = Math.min(Math.max(anchorClientX - cw / 2, minLeft), maxLeft);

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

const windowCapacityFillPct = computed(() =>
  Math.round(windowCapacityRatio.value * 1000) / 10,
);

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

  if (single?.cache_break && agg.cacheHitPct === null) {
    cells.push({
      key: 'cache',
      kind: 'ring',
      valueText: t('inspector.profiler.cacheBreakBadge'),
      tooltip: t(`inspector.profiler.cacheBreakReason.${single.cache_break.reason}`),
      warn: true,
    });
  } else if (agg.cacheHitPct !== null) {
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

const maxChartInput = computed(() =>
  Math.max(1, ...exchanges.value.map((ex) => ex.tokens.input)),
);

function isCompactedExchange(ex: SessionContextExchangeSummary): boolean {
  if (ex.kind === 'compaction') return true;
  if (compactedExchangeIds.value.has(ex.id)) return true;
  if (ex.kind === 'next' || !ex.tokens.measured) return false;
  return (
    (ex.tokens.delta_input ?? 0) < -1000 &&
    ex.groups.some((g) => g.role === 'compaction')
  );
}

function diamondPointsAttr(cx: number, cy: number, r = 3.6): string {
  return `${cx.toFixed(2)},${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)},${cy.toFixed(2)} ${cx.toFixed(2)},${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)},${cy.toFixed(2)}`;
}

function trianglePointsAttr(cx: number, cy: number, r = 3.8): string {
  return `${cx.toFixed(2)},${(cy - r).toFixed(2)} ${(cx + r * 0.92).toFixed(2)},${(cy + r * 0.78).toFixed(2)} ${(cx - r * 0.92).toFixed(2)},${(cy + r * 0.78).toFixed(2)}`;
}

function computeYAxisScale(rawPeakTokens: number): { scaleMax: number; ticks: YAxisTick[] } {
  const usableH = PLOT_BOTTOM_Y - PLOT_TOP_PAD;
  const peak = Math.max(1, rawPeakTokens);
  let stepTokens: number;

  if (peak < 1024) {
    const subSteps = [50, 100, 200, 250, 500, 1024];
    stepTokens = subSteps.find((s) => Math.ceil(peak / s) <= 5) ?? 500;
  } else if (peak < 1024 * 1024) {
    const peakK = peak / 1024;
    const kSteps = [0.5, 1, 2, 5, 10, 15, 20, 25, 50, 75, 100, 150, 200, 250, 500];
    const stepK = kSteps.find((s) => Math.ceil(peakK / s) <= 5) ?? 500;
    stepTokens = Math.round(stepK * 1024);
  } else {
    const peakM = peak / (1024 * 1024);
    const mSteps = [0.25, 0.5, 1, 2, 5, 10];
    const stepM = mSteps.find((s) => Math.ceil(peakM / s) <= 5) ?? Math.ceil(peakM / 4);
    stepTokens = Math.round(stepM * 1024 * 1024);
  }

  const intervals = Math.max(2, Math.ceil(peak / stepTokens));
  const scaleMax = intervals * stepTokens;
  const ticks: YAxisTick[] = [];
  for (let k = intervals; k >= 0; k -= 1) {
    const val = k * stepTokens;
    const y = PLOT_BOTTOM_Y - (k / intervals) * usableH;
    ticks.push({
      value: val,
      y,
      label: val === 0 ? '0' : formatTokens(val),
      isZero: k === 0,
    });
  }
  return { scaleMax, ticks };
}

function orderedExchangeRoleShares(
  ex: SessionContextExchangeSummary,
): { role: string; share: number }[] {
  const byRole = new Map<string, number>();
  for (const g of ex.groups) {
    if (g.tokens > 0) {
      byRole.set(g.role, (byRole.get(g.role) ?? 0) + g.tokens);
    }
  }
  const orderedRoles = [
    ...CONTEXT_ROLE_ORDER.filter((r) => byRole.has(r)),
    ...[...byRole.keys()].filter((r) => !CONTEXT_ROLE_ORDER.includes(r)),
  ];
  const total = orderedRoles.reduce((sum, r) => sum + (byRole.get(r) ?? 0), 0);
  if (total <= 0) {
    return [{ role: 'user', share: 1 }];
  }
  return orderedRoles.map((role) => ({
    role,
    share: (byRole.get(role) ?? 0) / total,
  }));
}

const barDensityClass = computed<'is-sparse' | 'is-medium' | 'is-dense'>(() => {
  const count = exchanges.value.length;
  if (count <= 8) return 'is-sparse';
  if (count <= 28) return 'is-medium';
  return 'is-dense';
});

const areaChartGeometry = computed(() => {
  const list = exchanges.value;
  const count = list.length;
  const fallbackViewport = Math.max(
    200,
    (panelWidth.value > 0 ? panelWidth.value : 440) - 26 - Y_AXIS_GUTTER_PX,
  );
  const viewportW = chartViewportWidth.value > 0 ? chartViewportWidth.value : fallbackViewport;
  const usableH = PLOT_BOTTOM_Y - PLOT_TOP_PAD;
  const { scaleMax, ticks: yTicks } = computeYAxisScale(maxChartInput.value);

  if (count === 0) {
    return {
      svgWidth: viewportW,
      stepX: viewportW,
      yTicks,
      points: [] as WaterfallChartPoint[],
      turnDividers: [] as ChartTurnDivider[],
    };
  }

  if (count === 1) {
    const ex = list[0]!;
    const colLeft = PLOT_PAD_X;
    const colRight = Math.max(colLeft + 4, viewportW - PLOT_PAD_X);
    const cx = (colLeft + colRight) / 2;
    const totalInput = Math.max(0, ex.tokens.input);
    const ratio = scaleMax > 0 ? Math.min(1, totalInput / scaleMax) : 0;
    const totalHeightPx = totalInput > 0 ? Math.max(3, ratio * usableH) : 0;
    const pt: WaterfallChartPoint = {
      id: ex.id,
      index: 0,
      ex,
      x: cx,
      y: PLOT_BOTTOM_Y - totalHeightPx,
      colLeft,
      colRight,
      slotWidthPx: viewportW,
      anchorOffsetPx: cx,
      isCompacted: isCompactedExchange(ex),
      isCacheBreak: Boolean(ex.cache_break),
    };
    return {
      svgWidth: viewportW,
      stepX: viewportW,
      yTicks,
      points: [pt],
      turnDividers: [] as ChartTurnDivider[],
    };
  }

  const minRequiredWidth = PLOT_PAD_X * 2 + count * WATERFALL_MIN_STEP_PX;
  const svgWidth = Math.max(viewportW, Math.ceil(minRequiredWidth));
  const innerW = Math.max(count, svgWidth - PLOT_PAD_X * 2);
  const stepX = innerW / count;

  const points: WaterfallChartPoint[] = list.map((ex, idx) => {
    const colLeft = PLOT_PAD_X + idx * stepX;
    const colRight = PLOT_PAD_X + (idx + 1) * stepX;
    const x = (colLeft + colRight) / 2;
    const totalInput = Math.max(0, ex.tokens.input);
    const ratio = scaleMax > 0 ? Math.min(1, totalInput / scaleMax) : 0;
    const totalHeightPx = totalInput > 0 ? Math.max(3, ratio * usableH) : 0;
    const y = PLOT_BOTTOM_Y - totalHeightPx;
    const hitLeft = idx === 0 ? 0 : colLeft;
    const hitRight = idx === count - 1 ? svgWidth : colRight;

    return {
      id: ex.id,
      index: idx,
      ex,
      x,
      y,
      colLeft,
      colRight,
      slotWidthPx: hitRight - hitLeft,
      anchorOffsetPx: x - hitLeft,
      isCompacted: isCompactedExchange(ex),
      isCacheBreak: Boolean(ex.cache_break),
    };
  });

  const turnDividers: ChartTurnDivider[] = [];
  let prevTurnId: number | undefined;
  let lastTurnDividerX = -Infinity;
  for (const pt of points) {
    if (pt.ex.kind === 'next') continue;
    const tid = pt.ex.turn_id;
    if (tid === undefined) continue;
    if (prevTurnId !== undefined && tid !== prevTurnId && pt.colLeft - lastTurnDividerX >= 8) {
      turnDividers.push({
        x: pt.colLeft,
        turnId: tid,
        exchangeId: pt.id,
      });
      lastTurnDividerX = pt.colLeft;
    }
    prevTurnId = tid;
  }

  return {
    svgWidth,
    stepX,
    yTicks,
    points,
    turnDividers,
  };
});

const selectedAreaPoint = computed<WaterfallChartPoint | null>(
  () => areaChartGeometry.value.points[selectedIndex.value] ?? null,
);

const hoveredAreaPoint = computed<WaterfallChartPoint | null>(() => {
  const hId = hoveredExchangeId.value;
  if (!hId || hId === selectedExchangeId.value) return null;
  return areaChartGeometry.value.points.find((p) => p.id === hId) ?? null;
});

const compareBaseAreaPoint = computed<WaterfallChartPoint | null>(() => {
  if (!isDeltaViewVisible.value || !isCustomComparisonActive.value || !customCompareBaseId.value) {
    return null;
  }
  return areaChartGeometry.value.points.find((p) => p.id === customCompareBaseId.value) ?? null;
});

const compareSpanBand = computed<{ x: number; w: number; leftX: number; rightX: number } | null>(
  () => {
    const basePt = compareBaseAreaPoint.value;
    const targetPt = selectedAreaPoint.value;
    if (!basePt || !targetPt || basePt.index === targetPt.index) return null;
    const loPt = basePt.index < targetPt.index ? basePt : targetPt;
    const hiPt = basePt.index < targetPt.index ? targetPt : basePt;
    return {
      x: loPt.colLeft,
      w: Math.max(4, hiPt.colRight - loPt.colLeft),
      leftX: loPt.x,
      rightX: hiPt.x,
    };
  },
);

const waterfallColumns = computed<WaterfallColumn[]>(() => {
  const pts = areaChartGeometry.value.points;
  const stepX = areaChartGeometry.value.stepX;
  const w = Math.min(20, Math.max(5.6, stepX * 0.64));
  return pts.map((pt, idx) => {
    const x = pt.x - w / 2;
    const totalH = Math.max(0, PLOT_BOTTOM_Y - pt.y);
    const shares = orderedExchangeRoleShares(pt.ex);
    let cursorBottom = PLOT_BOTTOM_Y;
    const roleSegs: WaterfallRoleSeg[] =
      totalH > 0
        ? shares.map((s, sIdx) => {
            const segH =
              sIdx === shares.length - 1 ? Math.max(0, cursorBottom - pt.y) : s.share * totalH;
            const segY = cursorBottom - segH;
            cursorBottom = segY;
            return { role: s.role, y: segY, h: Math.max(0.5, segH) };
          })
        : [];

    if (idx === 0) {
      const deltaH = Math.max(3, PLOT_BOTTOM_Y - pt.y);
      const deltaY = PLOT_BOTTOM_Y - deltaH;
      return {
        pt,
        x,
        w,
        baseY: PLOT_BOTTOM_Y,
        baseH: 0,
        deltaY,
        deltaH,
        kind: 'init',
        markerY: Math.max(4.4, deltaY - 4.5),
        bridge: null,
        roleSegs,
      };
    }

    const prev = pts[idx - 1]!;
    const tokenDiff = pt.ex.tokens.input - prev.ex.tokens.input;
    if (tokenDiff < 0 && pt.isCompacted) {
      const baseY = pt.y;
      const baseH = Math.max(0, PLOT_BOTTOM_Y - baseY);
      const deltaH = Math.max(3, pt.y - prev.y);
      const deltaY = Math.min(prev.y, PLOT_BOTTOM_Y - deltaH);
      return {
        pt,
        x,
        w,
        baseY,
        baseH,
        deltaY,
        deltaH,
        kind: 'drop',
        markerY: Math.max(4.4, deltaY - 4.5),
        bridge: {
          x1: prev.x + w / 2,
          x2: x,
          y: prev.y,
        },
        roleSegs,
      };
    }

    if (tokenDiff <= 0) {
      const deltaH = 2;
      const deltaY = Math.min(pt.y, PLOT_BOTTOM_Y - deltaH);
      const baseY = deltaY + deltaH;
      const baseH = Math.max(0, PLOT_BOTTOM_Y - baseY);
      return {
        pt,
        x,
        w,
        baseY,
        baseH,
        deltaY,
        deltaH,
        kind: 'steady',
        markerY: Math.max(4.4, deltaY - 4.5),
        bridge: {
          x1: prev.x + w / 2,
          x2: x,
          y: prev.y,
        },
        roleSegs,
      };
    }

    const rawGrowH = Math.max(0, prev.y - pt.y);
    const deltaH = Math.max(2.6, rawGrowH);
    const deltaY = Math.max(PLOT_TOP_PAD, Math.min(pt.y, prev.y - deltaH));
    const baseY = deltaY + deltaH;
    const baseH = Math.max(0, PLOT_BOTTOM_Y - baseY);
    return {
      pt,
      x,
      w,
      baseY,
      baseH,
      deltaY,
      deltaH,
      kind: 'grow',
      markerY: Math.max(4.4, deltaY - 4.5),
      bridge: {
        x1: prev.x + w / 2,
        x2: x,
        y: prev.y,
      },
      roleSegs,
    };
  });
});

const hasAnyCompactedPoint = computed(() =>
  areaChartGeometry.value.points.some((p) => p.isCompacted),
);

const hasAnyCacheBreakPoint = computed(() =>
  areaChartGeometry.value.points.some((p) => p.isCacheBreak && !p.isCompacted),
);

const isRoleFocusActive = computed(
  () =>
    hoveredLegendRole.value !== null ||
    ((isDualColumn.value || activeView.value === 'visual') && selectedRoles.value.length > 0),
);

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

const visibleTickIndices = computed<Set<number>>(() => {
  const list = exchanges.value;
  const count = list.length;
  const visible = new Set<number>();
  if (count === 0) return visible;

  const slotPx = Math.max(1, areaChartGeometry.value.stepX);

  if (slotPx >= 30) {
    for (let i = 0; i < count; i += 1) visible.add(i);
    return visible;
  }

  const minGapPx = count >= 80 ? 54 : 40;
  const rawStride = Math.ceil(minGapPx / slotPx);
  const stride =
    rawStride <= 2 && count <= 20
      ? 2
      : rawStride <= 5
        ? 5
        : rawStride <= 10
          ? 10
          : rawStride <= 20
            ? 20
            : rawStride <= 50
              ? 50
              : 100;
  const clearanceSlots = Math.max(1, Math.ceil(28 / slotPx));

  const pinned: number[] = [];
  if (selectedIndex.value >= 0) {
    visible.add(selectedIndex.value);
    pinned.push(selectedIndex.value);
  }
  if (hoveredExchangeId.value) {
    const hIdx = list.findIndex((ex) => ex.id === hoveredExchangeId.value);
    if (hIdx >= 0 && !visible.has(hIdx)) {
      visible.add(hIdx);
      pinned.push(hIdx);
    }
  }

  const anchors = [...pinned];
  const nextIdx = list.findIndex((ex) => ex.kind === 'next');
  if (nextIdx >= 0 && !visible.has(nextIdx)) {
    const blockedByPinned = pinned.some((p) => Math.abs(p - nextIdx) <= clearanceSlots);
    if (!blockedByPinned) {
      visible.add(nextIdx);
      anchors.push(nextIdx);
    }
  }

  if (!visible.has(0) && !anchors.some((a) => Math.abs(a - 0) <= clearanceSlots)) {
    visible.add(0);
    anchors.push(0);
  }

  for (let i = 0; i < count; i += 1) {
    if (visible.has(i)) continue;
    const ex = list[i]!;
    if (ex.kind === 'next') continue;
    if (ex.seq === undefined || ex.seq % stride !== 0) continue;
    if (anchors.some((a) => Math.abs(a - i) <= clearanceSlots)) continue;
    visible.add(i);
    anchors.push(i);
  }

  return visible;
});

const viewTabOptions = computed(() => [
  { value: 'visual' as const, label: t('inspector.profiler.tabVisual') },
  { value: 'delta' as const, label: t('inspector.profiler.tabDelta') },
  { value: 'wire' as const, label: t('inspector.profiler.tabWire') },
]);

const rightPaneOptions = computed(() => [
  { value: 'delta' as const, label: t('inspector.profiler.tabDelta') },
  { value: 'wire' as const, label: t('inspector.profiler.tabWire') },
]);

const activeSearchQuery = computed({
  get: () => {
    if (activeView.value === 'wire') return wireSearchQuery.value;
    if (activeView.value === 'delta') return deltaSearchQuery.value;
    return searchQuery.value;
  },
  set: (val: string) => {
    if (activeView.value === 'wire') {
      wireSearchQuery.value = val;
    } else if (activeView.value === 'delta') {
      deltaSearchQuery.value = val;
    } else {
      searchQuery.value = val;
    }
  },
});

const rightSearchQuery = computed({
  get: () => {
    if (rightPaneTab.value === 'wire') return wireSearchQuery.value;
    return deltaSearchQuery.value;
  },
  set: (val: string) => {
    if (rightPaneTab.value === 'wire') {
      wireSearchQuery.value = val;
    } else {
      deltaSearchQuery.value = val;
    }
  },
});

function selectView(val: string): void {
  if (val === 'visual' || val === 'delta' || val === 'wire') {
    activeView.value = val;
    if (val === 'delta' || val === 'wire') {
      rightPaneTab.value = val;
    }
  }
}

function selectRightPane(val: string): void {
  if (val === 'delta' || val === 'wire') {
    rightPaneTab.value = val;
  }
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
</script>

<template>
  <section
    ref="rootRef"
    tabindex="-1"
    class="context-profiler"
    :class="{ 'is-dual': isDualColumn }"
    :aria-label="t('inspector.title')"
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
      <Skeleton width="100%" height="96px" />
      <Skeleton width="100%" height="8px" />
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
            <div class="primary-usage">
              <span class="usage-title">{{ t('inspector.profiler.usageTitle') }}</span>
              <span class="usage-used">{{ formatTokens(currentSummary.tokens.input) }}</span>
              <span v-if="windowMax > 0" class="usage-max">/ {{ formatTokens(windowMax) }}</span>
              <span
                v-if="windowMax > 0"
                class="usage-meter"
                :class="windowCapacityTone"
                data-testid="usage-capacity-meter"
                aria-hidden="true"
              >
                <span
                  class="usage-meter-fill"
                  :class="{ 'is-nonzero': currentSummary.tokens.input > 0 }"
                  :style="{ width: `${windowCapacityFillPct}%` }"
                />
                <span class="usage-meter-threshold" />
              </span>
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

              <template v-if="exchanges.length > 1">
                <span v-if="hasAnyCompactedPoint" class="area-legend-marker is-compaction">
                  <span class="area-legend-glyph" aria-hidden="true">◆</span>
                  <span>{{ t('inspector.profiler.briefCompaction') }}</span>
                </span>

                <span v-if="hasAnyCacheBreakPoint" class="area-legend-marker is-cache-break">
                  <span class="area-legend-glyph" aria-hidden="true">▲</span>
                  <span>{{ t('inspector.profiler.cacheBreakBadge') }}</span>
                </span>
              </template>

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
                      <span class="perf-val" :class="{ 'is-warn': cell.warn }">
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
            v-if="exchanges.length > 1 || orderedRoleSegments.length > 0"
            class="overview-visuals"
          >
            <div v-if="exchanges.length > 1" class="timeline-card trend-box">
            <div class="chart-y-axis" aria-hidden="true">
              <span
                v-for="tick in areaChartGeometry.yTicks"
                :key="tick.value"
                class="y-axis-tick"
                :class="{ 'is-zero': tick.isZero }"
                :style="{ top: `${tick.y}px` }"
              >
                {{ tick.label }}
              </span>
            </div>

            <div
              ref="trendBarsRef"
              class="trend-bars"
              :class="barDensityClass"
              role="list"
              @wheel="handleTrendBarsWheel"
              @scroll.passive="hoveredExchangeId = null"
              @mouseleave="hoveredExchangeId = null"
            >
              <div
                class="area-track"
                :style="{ width: `${areaChartGeometry.svgWidth}px` }"
              >
                <svg
                  class="area-plot-svg"
                  :width="areaChartGeometry.svgWidth"
                  :height="PLOT_HEIGHT"
                  :viewBox="`0 0 ${areaChartGeometry.svgWidth} ${PLOT_HEIGHT}`"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient :id="areaCompareGradId" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" class="area-diff-stop-top" />
                      <stop offset="100%" class="area-diff-stop-bottom" />
                    </linearGradient>
                  </defs>

                  <line
                    v-for="tick in areaChartGeometry.yTicks"
                    :key="`grid-${tick.value}`"
                    x1="0"
                    :y1="tick.y"
                    :x2="areaChartGeometry.svgWidth"
                    :y2="tick.y"
                    :class="tick.isZero ? 'area-baseline' : 'area-grid-line'"
                  />

                  <template v-for="pt in areaChartGeometry.points" :key="`xtick-${pt.id}`">
                    <line
                      v-if="visibleTickIndices.has(pt.index)"
                      :x1="pt.x"
                      :y1="PLOT_BOTTOM_Y"
                      :x2="pt.x"
                      :y2="PLOT_BOTTOM_Y + 3"
                      class="area-x-tick"
                    />
                  </template>

                  <line
                    v-for="div in areaChartGeometry.turnDividers"
                    :key="`turn-${div.exchangeId}`"
                    :x1="div.x"
                    :y1="PLOT_TOP_PAD - 2"
                    :x2="div.x"
                    :y2="PLOT_BOTTOM_Y"
                    :data-turn-id="div.turnId"
                    class="area-turn-divider"
                  />

                  <rect
                    v-if="hoveredAreaPoint"
                    :x="hoveredAreaPoint.colLeft"
                    y="2"
                    :width="Math.max(2, hoveredAreaPoint.colRight - hoveredAreaPoint.colLeft)"
                    :height="PLOT_BOTTOM_Y - 2"
                    rx="3"
                    class="area-slice-band is-hovered"
                  />
                  <rect
                    v-if="compareBaseAreaPoint"
                    :x="compareBaseAreaPoint.colLeft"
                    y="2"
                    :width="Math.max(2, compareBaseAreaPoint.colRight - compareBaseAreaPoint.colLeft)"
                    :height="PLOT_BOTTOM_Y - 2"
                    rx="3"
                    class="area-slice-band is-compare-base"
                  />
                  <rect
                    v-if="selectedAreaPoint"
                    :x="selectedAreaPoint.colLeft"
                    y="2"
                    :width="Math.max(2, selectedAreaPoint.colRight - selectedAreaPoint.colLeft)"
                    :height="PLOT_BOTTOM_Y - 2"
                    rx="3"
                    class="area-slice-band is-selected"
                  />

                  <rect
                    v-if="compareSpanBand"
                    :x="compareSpanBand.x"
                    y="2"
                    :width="compareSpanBand.w"
                    :height="PLOT_BOTTOM_Y - 2"
                    :fill="`url(#${areaCompareGradId})`"
                    class="area-compare-band"
                  />

                  <g
                    v-for="col in waterfallColumns"
                    :key="`wf-${col.pt.id}`"
                    class="waterfall-col"
                  >
                    <line
                      v-if="col.bridge"
                      :x1="col.bridge.x1"
                      :y1="col.bridge.y"
                      :x2="col.bridge.x2"
                      :y2="col.bridge.y"
                      class="wf-bridge"
                    />
                    <rect
                      v-if="col.baseH > 0.5"
                      :x="col.x"
                      :y="col.baseY"
                      :width="col.w"
                      :height="col.baseH"
                      rx="1.5"
                      class="wf-base"
                      :class="{
                        'is-selected': col.pt.id === selectedExchangeId,
                        'is-role-focus-bg': isRoleFocusActive,
                      }"
                    />
                    <rect
                      :x="col.x"
                      :y="col.deltaY"
                      :width="col.w"
                      :height="col.deltaH"
                      rx="1.8"
                      class="wf-delta"
                      :class="[
                        `is-${col.kind}`,
                        {
                          'is-preview': col.pt.ex.kind === 'next',
                          'is-cache-break': col.pt.isCacheBreak && !col.pt.isCompacted,
                          'is-selected': col.pt.id === selectedExchangeId,
                          'is-compare-base':
                            compareBaseAreaPoint !== null && col.pt.id === compareBaseAreaPoint.id,
                          'is-role-focus-bg': isRoleFocusActive,
                        },
                      ]"
                    />
                    <rect
                      v-for="seg in col.roleSegs"
                      :key="seg.role"
                      :x="col.x"
                      :y="seg.y"
                      :width="col.w"
                      :height="seg.h"
                      rx="1.2"
                      :data-context-role="seg.role"
                      class="wf-role-seg"
                      :class="{
                        'is-visible': isRoleFocusActive && !isAreaBandDimmed(seg.role),
                        'is-dim': isAreaBandDimmed(seg.role),
                        'is-highlighted': hoveredLegendRole === seg.role,
                      }"
                    />
                    <polygon
                      v-if="col.pt.isCompacted"
                      :points="diamondPointsAttr(col.pt.x, col.markerY, 3.2)"
                      :data-exchange-id="col.pt.id"
                      class="compaction-mark"
                    />
                    <polygon
                      v-else-if="col.pt.isCacheBreak"
                      :points="trianglePointsAttr(col.pt.x, col.markerY, 3.3)"
                      :data-exchange-id="col.pt.id"
                      class="cache-break-mark"
                    />
                  </g>
                </svg>

                <div class="area-hit-grid">
                  <button
                    v-for="pt in areaChartGeometry.points"
                    :key="pt.id"
                    type="button"
                    class="bar-slot"
                    :data-exchange-id="pt.id"
                    :data-anchor-x="pt.anchorOffsetPx.toFixed(2)"
                    :aria-pressed="pt.id === selectedExchangeId"
                    :style="{ width: `${pt.slotWidthPx}px` }"
                    :class="{
                      'is-selected': pt.id === selectedExchangeId,
                      'is-compare-base':
                        isDeltaViewVisible &&
                        isCustomComparisonActive &&
                        pt.id === customCompareBaseId,
                      'is-hovered': pt.id === hoveredExchangeId && pt.id !== selectedExchangeId,
                      'is-preview': pt.ex.kind === 'next',
                      'is-compaction': pt.isCompacted,
                      'is-cache-break': pt.isCacheBreak,
                      'is-last': pt.index === areaChartGeometry.points.length - 1,
                    }"
                    :aria-label="formatExchangeLabel(pt.ex)"
                    @mouseenter="hoveredExchangeId = pt.id"
                    @mouseleave="hoveredExchangeId === pt.id && (hoveredExchangeId = null)"
                    @focus="($event.currentTarget as HTMLElement | null)?.matches(':focus-visible') && (hoveredExchangeId = pt.id)"
                    @blur="hoveredExchangeId === pt.id && (hoveredExchangeId = null)"
                    @click="handleBarClick($event, pt.ex)"
                  >
                    <span
                      class="bar-tick"
                      :style="{ left: `${pt.anchorOffsetPx}px` }"
                      :class="{
                        'is-tick-hidden':
                          !visibleTickIndices.has(pt.index) &&
                          !(
                            isDeltaViewVisible &&
                            isCustomComparisonActive &&
                            pt.id === customCompareBaseId
                          ),
                      }"
                    >
                      {{ pt.ex.kind === 'next' ? t('inspector.profiler.nextPreviewShort') : `#${pt.ex.seq ?? ''}` }}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            v-if="orderedRoleSegments.length > 0"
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
              type="button"
              class="role-chip"
              data-role-chip="all"
              :aria-pressed="(isDualColumn || activeView === 'visual') && selectedRoles.length === 0"
              @mouseenter="hoveredLegendRole = null"
              @click="clearRoleFilters"
            >
              <span class="chip-name">{{ t('inspector.all') }}</span>
              <span class="chip-tok">{{ formatTokens(currentSummary.tokens.input) }}</span>
            </button>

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
                <span class="dual-col-label">{{ t('inspector.profiler.tabVisual') }}</span>
                <label class="ctx-search">
                  <Icon name="search" size="sm" class="ctx-search-icon" />
                  <input
                    v-model="searchQuery"
                    type="text"
                    class="ctx-search-input"
                    :placeholder="t('inspector.profiler.searchUnifiedPlaceholder')"
                    @keydown="handleSearchInputKeyDown"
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
              <ScrollArea class="dual-scroll">
                <ContextCategoryBrowser
                  v-model:selected-roles="selectedRoles"
                  v-model:search-query="searchQuery"
                  :items="activeDetail.items"
                  :role-summaries="activeDetail.exchange.groups"
                  :tools-audit="activeDetail.tools_audit"
                  :tools="activeDetail.tools"
                  :delta="activeDetail.delta"
                  :cache-break="activeDetail.exchange.cache_break"
                  :models="client.models?.value"
                  :show-call-counts="recordedExchanges.length > 0"
                  :total-input-tokens="activeDetail.exchange.tokens.input"
                  :window-max="windowMax"
                  :is-compacted="isCompactedExchange(activeDetail.exchange)"
                  @inspect="handleInspect"
                />
              </ScrollArea>
            </div>

            <div class="dual-col dual-right">
              <div class="dual-col-head">
                <SegmentedControl
                  :model-value="rightPaneTab"
                  size="xs"
                  class="right-pane-switch"
                  :options="rightPaneOptions"
                  @update:model-value="selectRightPane"
                />
                <label class="ctx-search">
                  <Icon name="search" size="sm" class="ctx-search-icon" />
                  <input
                    v-model="rightSearchQuery"
                    type="text"
                    class="ctx-search-input"
                    :placeholder="
                      rightPaneTab === 'wire'
                        ? t('inspector.profiler.searchWirePlaceholder')
                        : t('inspector.profiler.searchDeltaPlaceholder')
                    "
                    @keydown="handleSearchInputKeyDown"
                  />
                  <button
                    v-if="rightSearchQuery"
                    type="button"
                    class="ctx-search-clear"
                    :aria-label="t('inspector.clearSearch')"
                    @click.prevent="rightSearchQuery = ''"
                  >
                    <Icon name="close" size="sm" />
                  </button>
                </label>
              </div>
              <ScrollArea class="dual-scroll">
                <ContextDiagnosticsTabs
                  v-model:search-query="rightSearchQuery"
                  :tab="rightPaneTab"
                  :detail="effectiveDiagnosticsDetail ?? activeDetail"
                  :exchanges="exchanges"
                  :compare-base-id="isCustomComparisonActive ? customCompareBaseId : null"
                  :is-custom-compare="isCustomComparisonActive"
                  :compare-loading="compareLoading"
                  @inspect="handleInspect"
                  @jump-exchange="selectExchange"
                  @select-compare-pair="handleSelectComparePair"
                  @reset-compare-base="resetCompareBase"
                />
              </ScrollArea>
            </div>
          </div>

          <div v-else class="single-workbench">
            <div class="detail-switch-bar">
              <label class="ctx-search">
                <Icon name="search" size="sm" class="ctx-search-icon" />
                <input
                  v-model="activeSearchQuery"
                  type="text"
                  class="ctx-search-input"
                  :placeholder="
                    activeView === 'wire'
                      ? t('inspector.profiler.searchWirePlaceholder')
                      : activeView === 'delta'
                        ? t('inspector.profiler.searchDeltaPlaceholder')
                        : t('inspector.profiler.searchUnifiedPlaceholder')
                  "
                  @keydown="handleSearchInputKeyDown"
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

              <SegmentedControl
                :model-value="activeView"
                size="xs"
                class="profiler-tabs view-mode-switch"
                :options="viewTabOptions"
                @update:model-value="selectView"
              />
            </div>

            <ScrollArea class="single-scroll">
              <ContextCategoryBrowser
                v-if="activeView === 'visual'"
                v-model:selected-roles="selectedRoles"
                v-model:search-query="searchQuery"
                :items="activeDetail.items"
                :role-summaries="activeDetail.exchange.groups"
                :tools-audit="activeDetail.tools_audit"
                :tools="activeDetail.tools"
                :delta="activeDetail.delta"
                :cache-break="activeDetail.exchange.cache_break"
                :models="client.models?.value"
                :show-call-counts="recordedExchanges.length > 0"
                :total-input-tokens="activeDetail.exchange.tokens.input"
                :window-max="windowMax"
                :is-compacted="isCompactedExchange(activeDetail.exchange)"
                @inspect="handleInspect"
              />
              <ContextDiagnosticsTabs
                v-else
                v-model:search-query="activeSearchQuery"
                :tab="activeView"
                :detail="effectiveDiagnosticsDetail ?? activeDetail"
                :exchanges="exchanges"
                :compare-base-id="isCustomComparisonActive ? customCompareBaseId : null"
                :is-custom-compare="isCustomComparisonActive"
                :compare-loading="compareLoading"
                @inspect="handleInspect"
                @jump-exchange="selectExchange"
                @select-compare-pair="handleSelectComparePair"
                @reset-compare-base="resetCompareBase"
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
              ⚠ {{ hoveredBarCard.cacheBreakText }}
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
.comp-seg:focus-visible {
  box-shadow: var(--p-focus-ring);
}

.bar-slot:focus-visible .bar-tick {
  box-shadow: var(--p-focus-ring-strong);
}

.context-profiler :deep([data-context-role]),
.context-profiler [data-context-role] {
  --role-ink: var(--context-color, var(--color-text-muted));
  --role-swatch: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 86%, var(--color-bg));
  --role-fill-strong: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 18%, var(--color-bg));
  --role-fill-soft: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 6%, var(--color-bg));
  --role-bd: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 26%, transparent);
}

.context-profiler :deep([data-context-role="system"]),
.context-profiler [data-context-role="system"] {
  --role-ink: var(--color-text-muted);
  --role-swatch: color-mix(in srgb, var(--color-text-muted) 76%, var(--color-bg));
  --role-fill-strong: color-mix(in srgb, var(--color-text-muted) 15%, var(--color-bg));
  --role-fill-soft: color-mix(in srgb, var(--color-text-muted) 5%, var(--color-bg));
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
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
}

.overview-visuals {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.zoom-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-1-5) var(--space-3);
  min-height: 24px;
  min-width: 0;
}

.zoom-header-meta {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-1-5) var(--space-2);
  min-width: 0;
  margin-left: auto;
}

.primary-usage {
  flex: none;
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-1-5);
}

.usage-title {
  font-size: var(--text-base);
  line-height: var(--leading-tight);
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.usage-used {
  font-size: var(--text-base);
  line-height: var(--leading-tight);
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.usage-max {
  margin-left: -2px;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}

.usage-meter {
  position: relative;
  align-self: center;
  flex: none;
  width: 42px;
  height: 5.5px;
  margin-left: 2px;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-text) 11%, transparent);
  overflow: hidden;
}

.usage-meter-fill {
  display: block;
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--color-accent);
  transition:
    width var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.usage-meter-fill.is-nonzero {
  min-width: 3px;
}

.usage-meter.is-warn .usage-meter-fill {
  background: var(--color-warning);
}

.usage-meter.is-danger .usage-meter-fill {
  background: var(--color-danger);
}

.usage-meter-threshold {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 85%;
  width: 1px;
  background: color-mix(in srgb, var(--color-bg) 70%, var(--color-text));
  opacity: 0.45;
  pointer-events: none;
}

.usage-pct {
  flex: none;
  margin-left: -1px;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  cursor: default;
}

.usage-pct.is-warn {
  color: var(--color-warning);
  font-weight: var(--weight-medium);
}

.usage-pct.is-danger {
  color: var(--color-danger);
  font-weight: var(--weight-medium);
}

.bar-hover-card {
  position: fixed;
  z-index: var(--z-tooltip);
  width: max-content;
  max-width: 310px;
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
  white-space: nowrap;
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
  align-items: center;
  height: 22px;
  padding: 0;
  border: none;
  background: transparent;
  max-width: 100%;
}

.perf-divider {
  flex: none;
  width: 1px;
  height: 10px;
  margin: 0 8px;
  background: color-mix(in srgb, var(--color-text) 12%, transparent);
}

.perf-cell {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 3px;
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
  height: 10px;
  border-radius: 5px;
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
  gap: 5px;
}

.role-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out),
    opacity var(--duration-fast) var(--ease-out);
}

.role-chip.is-dim {
  opacity: 0.45;
}

.role-chip:hover {
  background: var(--color-fill-1);
}

.role-chip[aria-pressed="true"] {
  border-color: var(--role-ink, var(--color-line-strong));
  background: var(--role-fill-soft, var(--color-fill-2));
  font-weight: var(--weight-medium);
}

.role-chip[data-role-chip="all"][aria-pressed="true"] {
  border-color: var(--color-line-strong);
  background: var(--color-fill-2);
}

.chip-swatch {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 2px;
  background: var(--role-swatch, var(--context-color));
}

.chip-name {
  color: var(--color-text);
}

.chip-tok {
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
}

.timeline-card {
  display: flex;
  flex-direction: row;
  align-items: stretch;
  height: 98px;
  border: none;
  border-radius: 0;
  background: transparent;
  overflow: hidden;
}

.chart-y-axis {
  position: relative;
  flex: none;
  width: 36px;
  height: 98px;
  border: none;
  background: transparent;
  user-select: none;
  pointer-events: none;
}

.y-axis-tick {
  position: absolute;
  right: 6px;
  transform: translateY(-50%);
  font-family: var(--font-ui);
  font-variant-numeric: proportional-nums;
  font-size: 9.5px;
  line-height: 1;
  color: var(--color-text-faint);
  white-space: nowrap;
}

.y-axis-tick.is-zero {
  opacity: 0.72;
}

.trend-bars {
  position: relative;
  display: block;
  flex: 1;
  min-width: 0;
  height: 98px;
  padding: 0;
  background: transparent;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--color-text) 18%, transparent) transparent;
  user-select: none;
  touch-action: pan-x;
}

.trend-bars::-webkit-scrollbar {
  height: 4px;
}

.trend-bars::-webkit-scrollbar-track {
  background: transparent;
}

.trend-bars::-webkit-scrollbar-thumb {
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-text) 18%, transparent);
}

.area-track {
  position: relative;
  height: 100%;
  min-width: 100%;
}

.area-plot-svg {
  position: absolute;
  left: 0;
  top: 0;
  display: block;
  pointer-events: none;
  z-index: 1;
}

.area-diff-stop-top {
  stop-color: var(--color-warning);
  stop-opacity: 0.28;
}

.area-diff-stop-bottom {
  stop-color: var(--color-warning);
  stop-opacity: 0.05;
}

.area-grid-line {
  stroke: color-mix(in srgb, var(--color-text) 6.5%, transparent);
  stroke-width: 1;
  stroke-dasharray: 2 3.5;
}

.area-baseline {
  stroke: color-mix(in srgb, var(--color-text) 16%, transparent);
  stroke-width: 1;
}

.area-x-tick {
  stroke: color-mix(in srgb, var(--color-text) 16%, transparent);
  stroke-width: 1;
}

.area-slice-band {
  pointer-events: none;
}

.area-slice-band.is-hovered {
  fill: color-mix(in srgb, var(--color-text) 4.5%, transparent);
}

.area-slice-band.is-compare-base {
  fill: color-mix(in srgb, var(--color-warning) 12%, transparent);
}

.area-slice-band.is-selected {
  fill: color-mix(in srgb, var(--color-text) 6%, transparent);
}

.area-turn-divider {
  stroke: color-mix(in srgb, var(--color-text) 14%, transparent);
  stroke-width: 1;
  stroke-dasharray: 2 3;
  shape-rendering: crispEdges;
}

.compaction-mark {
  fill: var(--insp-milestone);
  stroke: var(--color-bg);
  stroke-width: 1.25;
}

.cache-break-mark {
  fill: var(--color-warning);
  stroke: var(--color-bg);
  stroke-width: 1.25;
}

.wf-bridge {
  stroke: color-mix(in srgb, var(--color-text) 24%, transparent);
  stroke-width: 1;
  stroke-dasharray: 1.5 2;
}

.wf-base {
  fill: color-mix(in srgb, var(--color-text) 11%, var(--color-bg));
  transition:
    fill var(--duration-fast) var(--ease-out),
    opacity var(--duration-fast) var(--ease-out);
}

.wf-base.is-selected {
  fill: color-mix(in srgb, var(--color-text) 18%, var(--color-bg));
}

.wf-base.is-role-focus-bg {
  opacity: 0.4;
}

.wf-delta {
  transition:
    fill var(--duration-fast) var(--ease-out),
    opacity var(--duration-fast) var(--ease-out);
}

.wf-delta.is-role-focus-bg {
  opacity: 0.18;
}

.wf-delta.is-init {
  fill: color-mix(in srgb, var(--color-text) 46%, var(--color-bg));
}

.wf-delta.is-grow {
  fill: color-mix(in srgb, var(--color-text) 52%, var(--color-bg));
}

.wf-delta.is-steady {
  fill: color-mix(in srgb, var(--color-text) 36%, var(--color-bg));
}

.wf-delta.is-init.is-selected,
.wf-delta.is-grow.is-selected,
.wf-delta.is-steady.is-selected {
  fill: color-mix(in srgb, var(--color-text) 82%, var(--color-bg));
}

.wf-delta.is-grow.is-cache-break,
.wf-delta.is-steady.is-cache-break {
  fill: var(--color-warning);
}

.wf-delta.is-drop {
  fill: color-mix(in srgb, var(--insp-milestone) 14%, var(--color-bg));
  stroke: var(--insp-milestone);
  stroke-width: 1;
  stroke-dasharray: 2 2;
}

.wf-delta.is-preview {
  fill: color-mix(in srgb, var(--color-text) 16%, var(--color-bg));
  stroke: color-mix(in srgb, var(--color-text) 46%, transparent);
  stroke-width: 1;
  stroke-dasharray: 2 1.5;
}

.wf-delta.is-drop.is-preview {
  fill: color-mix(in srgb, var(--insp-milestone) 20%, var(--color-bg));
  stroke: var(--insp-milestone);
}

.wf-delta.is-compare-base {
  stroke: var(--color-warning);
  stroke-width: 1.35;
}

.wf-role-seg {
  fill: var(--role-swatch, var(--context-color));
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.wf-role-seg.is-visible {
  opacity: 0.9;
}

.wf-role-seg.is-visible.is-highlighted {
  opacity: 1;
}

.wf-role-seg.is-dim {
  opacity: 0;
}

.area-hit-grid {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: stretch;
  width: 100%;
  height: 100%;
  gap: 0;
}

.bar-slot {
  position: relative;
  flex: none;
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  overflow: visible;
}

.bar-tick {
  position: absolute;
  top: 79px;
  transform: translateX(-50%);
  z-index: 3;
  height: 15px;
  padding: 0 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-full);
  font-family: var(--font-ui);
  font-size: 9.5px;
  font-weight: var(--weight-medium);
  line-height: 1;
  color: var(--color-text-faint);
  white-space: nowrap;
  pointer-events: none;
}

.bar-tick.is-tick-hidden {
  visibility: hidden;
}

.bar-slot.is-hovered .bar-tick {
  z-index: 5;
  background: var(--color-fill-2);
  color: var(--color-text);
  font-weight: var(--weight-section-label);
}

.bar-slot.is-selected .bar-tick {
  z-index: 6;
  background: var(--color-text);
  color: var(--color-bg);
  font-weight: var(--weight-section-label);
}

.bar-slot.is-compare-base .bar-tick {
  z-index: 6;
  background: var(--color-warning-soft);
  color: var(--color-warning);
  border: var(--p-hairline) solid var(--color-warning-bd);
  font-weight: var(--weight-section-label);
}

.area-legend-marker {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  line-height: 1;
  color: var(--color-text-muted);
  white-space: nowrap;
}

.area-legend-glyph {
  font-size: 9px;
  line-height: 1;
}

.area-legend-marker.is-compaction .area-legend-glyph {
  color: var(--insp-milestone);
}

.area-legend-marker.is-cache-break .area-legend-glyph {
  color: var(--color-warning);
}

.right-pane-switch {
  flex: none;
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
  gap: var(--space-1-5);
  flex-wrap: wrap;
  padding: var(--space-2) var(--space-3);
}

.view-mode-switch {
  margin-left: auto;
  flex: none;
}

.ctx-search {
  flex: 1 1 130px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  height: 24px;
  padding: 0 var(--space-2);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  color: var(--color-text-faint);
  transition:
    background var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.ctx-search:hover {
  background: var(--color-fill-2);
}

.ctx-search:focus-within {
  background: var(--color-bg);
  border-color: var(--color-line-strong);
}

.ctx-search-icon {
  flex: none;
  color: var(--color-text-faint);
}

.ctx-search:focus-within .ctx-search-icon {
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

.dual-workbench {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(340px, 50%) minmax(340px, 50%);
}

.dual-col {
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.dual-col-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 36px;
  padding: var(--space-1) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
}

.dual-col-label {
  flex: none;
  font-size: var(--text-xs);
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.dual-left {
  border-right: var(--p-hairline) solid var(--insp-card-bd);
}

.dual-scroll {
  flex: 1;
  min-height: 0;
}
</style>
