<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton } from '@moonshot-ai/app-ui';
import { copyTextToClipboard, formatTokens } from '@moonshot-ai/app-core/lib';
import type {
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
} from '@moonshot-ai/app-core/api';
import JsonTree from './JsonTree.vue';
import {
  cacheHitPercent,
  exchangeTps,
  formatDurationMs,
  formatExchangeScope,
  formatTps,
  multiStepTurnIds,
  splitHighlightSegments,
  type HighlightSegment,
  type TranslateFn,
} from './contextProfilerHelpers';

type WireSide = 'headers' | 'request' | 'response';

interface WireStepFilter {
  label: string;
  exchangeIds: string[];
}

const props = withDefaults(
  defineProps<{
    detail: SessionContextExchangeDetail;
    exchanges?: readonly SessionContextExchangeSummary[];
    selectedExchangeId?: string;
    stepFilter?: WireStepFilter | null;
    searchQuery?: string;
    inDualColumn?: boolean;
  }>(),
  {
    exchanges: () => [],
    selectedExchangeId: undefined,
    stepFilter: null,
    searchQuery: '',
    inDualColumn: false,
  },
);

const emit = defineEmits<{
  'update:searchQuery': [val: string];
  'update:stepFilter': [filter: WireStepFilter | null];
  selectExchange: [exchangeId: string];
}>();

const { t } = useI18n();
const translate: TranslateFn = (key, params) =>
  typeof params === 'string' ? t(key, params) : t(key, params ?? {});

const wireSide = ref<WireSide>('headers');
const wireCopyState = ref<'idle' | 'copied'>('idle');
const stepsOpen = ref(false);
const stepPopoverWrapRef = ref<HTMLElement | null>(null);
const collapsedSections = ref<Set<'general' | 'response' | 'request'>>(new Set());
let copyTimer: ReturnType<typeof setTimeout> | undefined;

watch(
  () => props.stepFilter,
  (filter) => {
    if (filter) stepsOpen.value = true;
  },
  { immediate: true },
);

const normalizedQuery = computed(() => props.searchQuery.trim().toLowerCase());

function hl(text: string | undefined): HighlightSegment[] {
  return splitHighlightSegments(text ?? '', props.searchQuery);
}

function toggleSection(section: 'general' | 'response' | 'request'): void {
  const next = new Set(collapsedSections.value);
  if (next.has(section)) {
    next.delete(section);
  } else {
    next.add(section);
  }
  collapsedSections.value = next;
}

interface StepRowViewModel {
  ex: SessionContextExchangeSummary;
  seqLabel: string;
  scopeLabel: string;
  pageLabel?: string;
  switchedModel?: string;
  statusTone: 'ok' | 'warn' | 'danger' | 'live' | 'preview';
  inputText: string;
  outputText?: string;
  durationMs?: number;
  hoverable: boolean;
}

const recordedCount = computed(
  () => props.exchanges.filter((ex) => ex.kind !== 'next').length,
);

const allStepRows = computed<StepRowViewModel[]>(() => {
  const list = props.exchanges;
  if (list.length === 0) return [];

  const multiStepTurns = multiStepTurnIds(list);
  const pageCount = new Set(list.map((ex) => ex.epoch)).size;
  let prevRecordedModel: string | undefined;
  let pageNumber = 0;

  return list.map((ex, idx) => {
    const seqLabel = ex.kind === 'next' ? 'Next' : `#${ex.seq ?? idx + 1}`;
    const scopeLabel = ex.kind === 'next' ? 'Preview' : formatExchangeScope(ex, multiStepTurns, translate);
    const opensPage = idx === 0 || list[idx - 1]!.epoch !== ex.epoch;
    if (opensPage) pageNumber += 1;
    const pageLabel =
      opensPage && pageCount > 1
        ? t('inspector.profiler.pageLabel', { n: pageNumber, total: pageCount })
        : undefined;

    let switchedModel: string | undefined;
    if (ex.kind !== 'next' && ex.model) {
      if (prevRecordedModel && prevRecordedModel !== ex.model) {
        switchedModel = ex.model;
      }
      prevRecordedModel = ex.model;
    }

    let statusTone: StepRowViewModel['statusTone'] = 'ok';
    if (ex.kind === 'next') statusTone = 'preview';
    else if (ex.status === 'in_flight') statusTone = 'live';
    else if (ex.status === 'failed') statusTone = 'danger';
    else if (ex.status === 'aborted' || ex.cache_break) statusTone = 'warn';

    const ttft = ex.timing?.ttft_ms ?? 0;
    const stream = ex.timing?.stream_ms ?? 0;
    const dur = ex.timing?.duration_ms ?? (ttft + stream > 0 ? ttft + stream : undefined);

    const hasTelemetry =
      ex.kind !== 'next' &&
      Boolean(
        ex.model ||
          ((ex.seq ?? 2) > 1 && cacheHitPercent(ex) !== null) ||
          ex.timing?.ttft_ms !== undefined ||
          (ex.timing?.stream_ms !== undefined && ex.timing.stream_ms > 0) ||
          exchangeTps(ex) !== null ||
          ex.cache_break ||
          ex.error,
      );

    return {
      ex,
      seqLabel,
      scopeLabel,
      ...(pageLabel ? { pageLabel } : {}),
      ...(switchedModel ? { switchedModel } : {}),
      statusTone,
      inputText: formatTokens(ex.tokens.input),
      ...(ex.tokens.output !== undefined && ex.tokens.output > 0
        ? { outputText: `+${formatTokens(ex.tokens.output)}` }
        : {}),
      ...(dur !== undefined && dur > 0 ? { durationMs: dur } : {}),
      hoverable: hasTelemetry,
    };
  });
});

const visibleStepRows = computed<StepRowViewModel[]>(() => {
  const filterIds = props.stepFilter?.exchangeIds;
  if (!filterIds || filterIds.length === 0) return allStepRows.value;
  const matched = allStepRows.value.filter((r) => filterIds.includes(r.ex.id));
  return matched.length > 0 ? matched : allStepRows.value;
});

const activeExchangeId = computed(
  () => props.selectedExchangeId ?? props.detail.exchange.id,
);

const activeStepRow = computed<StepRowViewModel | undefined>(() =>
  allStepRows.value.find((r) => r.ex.id === activeExchangeId.value),
);

const activeVisibleIdx = computed(() =>
  visibleStepRows.value.findIndex((r) => r.ex.id === activeExchangeId.value),
);

const canStepPrev = computed(() => activeVisibleIdx.value > 0);
const canStepNext = computed(
  () =>
    activeVisibleIdx.value >= 0 &&
    activeVisibleIdx.value < visibleStepRows.value.length - 1,
);

function stepAdjacent(delta: -1 | 1): void {
  const nextRow = visibleStepRows.value[activeVisibleIdx.value + delta];
  if (nextRow) {
    emit('selectExchange', nextRow.ex.id);
  }
}

const wireBodyObj = computed<Record<string, unknown> | null>(() => {
  const wb = props.detail.wire_body;
  return wb && typeof wb === 'object' && !Array.isArray(wb)
    ? (wb as Record<string, unknown>)
    : null;
});

const wireRequestModel = computed<string | null>(() => {
  const model = wireBodyObj.value?.['model'] ?? props.detail.exchange.model;
  return typeof model === 'string' && model.trim() ? model.trim() : null;
});

const wireResponseFinishReason = computed<string | null>(() => {
  const fr = props.detail.response_meta?.finish_reason ?? props.detail.exchange.finish_reason;
  return typeof fr === 'string' && fr.trim() ? fr.trim() : null;
});

const wireResponseRequestId = computed<string | null>(() => {
  const id = props.detail.response_meta?.request_id ?? props.detail.exchange.request_id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
});

const httpMethod = computed(() => props.detail.http?.method ?? 'POST');
const httpUrl = computed(() => props.detail.http?.url ?? null);

const statusDisplay = computed<{
  text: string;
  tone: 'ok' | 'warn' | 'danger' | 'live' | 'preview';
}>(() => {
  const ex = props.detail.exchange;
  const code = props.detail.http?.status_code ?? ex.error?.status_code;
  const statusText = props.detail.http?.status_text;
  if (ex.kind === 'next' || ex.status === 'preview') {
    return { text: t('inspector.profiler.wireStatusPreview'), tone: 'preview' };
  }
  if (ex.status === 'in_flight') {
    return {
      text: code ? `${code} · ${t('inspector.profiler.wireStatusInFlight')}` : t('inspector.profiler.wireStatusInFlight'),
      tone: 'live',
    };
  }
  if (ex.status === 'aborted') {
    return { text: t('inspector.profiler.wireStatusAborted'), tone: 'warn' };
  }
  if (ex.status === 'failed') {
    const label = code
      ? `${code}${statusText ? ` ${statusText}` : ''}`
      : t('inspector.profiler.wireStatusFailed');
    return { text: label, tone: 'danger' };
  }
  const okCode = code ?? 200;
  const okText = statusText ?? (okCode === 200 ? 'OK' : '');
  return { text: okText ? `${okCode} ${okText}` : String(okCode), tone: 'ok' };
});

interface HeaderRowEntry {
  key: string;
  value: string;
  monoValue?: boolean;
}

const generalRows = computed<HeaderRowEntry[]>(() => {
  const ex = props.detail.exchange;
  const rows: HeaderRowEntry[] = [];
  if (httpUrl.value) {
    rows.push({ key: t('inspector.profiler.wireFieldUrl'), value: httpUrl.value, monoValue: true });
  }
  rows.push({
    key: t('inspector.profiler.wireFieldMethod'),
    value: httpMethod.value,
    monoValue: true,
  });
  rows.push({
    key: t('inspector.profiler.wireFieldStatus'),
    value: statusDisplay.value.text,
    monoValue: true,
  });

  if (wireResponseRequestId.value) {
    rows.push({
      key: t('inspector.profiler.wireFieldRequestId'),
      value: wireResponseRequestId.value,
      monoValue: true,
    });
  }

  const modelParts = [
    wireRequestModel.value,
    ex.thinking_effort && ex.thinking_effort !== 'off' ? `thinking:${ex.thinking_effort}` : undefined,
  ].filter((x): x is string => Boolean(x));
  if (modelParts.length > 0) {
    rows.push({
      key: t('inspector.profiler.wireFieldModel'),
      value: modelParts.join(' · '),
      monoValue: true,
    });
  }

  if (ex.attempt > 1) {
    rows.push({
      key: t('inspector.profiler.wireFieldScope'),
      value: ex.recovery_projection
        ? `Attempt ${ex.attempt} (${ex.recovery_projection})`
        : `Attempt ${ex.attempt}`,
      monoValue: true,
    });
  }

  if (ex.timing && (ex.timing.duration_ms !== undefined || ex.timing.ttft_ms !== undefined)) {
    const totalMs =
      ex.timing.duration_ms ?? ((ex.timing.ttft_ms ?? 0) + (ex.timing.stream_ms ?? 0));
    const timingParts: string[] = [formatDurationMs(totalMs)];
    if (ex.timing.ttft_ms !== undefined) {
      timingParts.push(`TTFT ${formatDurationMs(ex.timing.ttft_ms)}`);
    }
    if (ex.timing.stream_ms !== undefined && ex.timing.stream_ms > 0) {
      timingParts.push(`Stream ${formatDurationMs(ex.timing.stream_ms)}`);
    }
    const tps = exchangeTps(ex);
    if (tps !== null) {
      timingParts.push(`${formatTps(tps)} tok/s`);
    }
    rows.push({
      key: t('inspector.profiler.wireFieldTiming'),
      value: timingParts.join(' · '),
      monoValue: true,
    });
  }

  const tok = ex.tokens;
  if (tok.input > 0 || (tok.output ?? 0) > 0) {
    const usageParts: string[] = [`${formatTokens(tok.input)} in`];
    if ((ex.seq ?? 2) > 1 && tok.cache_read !== undefined && tok.cache_read > 0) {
      usageParts.push(`${formatTokens(tok.cache_read)} cached`);
    }
    if (tok.output !== undefined && tok.output > 0) {
      usageParts.push(`${formatTokens(tok.output)} out`);
    }
    if (tok.cache_creation && tok.cache_creation > 0) {
      usageParts.push(`+${formatTokens(tok.cache_creation)} cache_write`);
    }
    rows.push({
      key: t('inspector.profiler.wireFieldUsage'),
      value: usageParts.join(' · '),
      monoValue: true,
    });
  }

  return rows;
});

const responseHeaderRows = computed<HeaderRowEntry[]>(() => {
  const raw = props.detail.http?.response_headers;
  if (!raw) return [];
  return Object.entries(raw)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value }));
});

const requestHeaderRows = computed<HeaderRowEntry[]>(() => {
  const raw = props.detail.http?.request_headers;
  if (!raw || Object.keys(raw).length === 0) {
    return [
      { key: 'content-type', value: 'application/json' },
      { key: 'accept', value: 'text/event-stream' },
    ];
  }
  return Object.entries(raw)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, value }));
});

function filterHeaderRows(rows: readonly HeaderRowEntry[], q: string): HeaderRowEntry[] {
  if (!q) return [...rows];
  return rows.filter(
    (r) => r.key.toLowerCase().includes(q) || r.value.toLowerCase().includes(q),
  );
}

const filteredGeneralRows = computed(() => filterHeaderRows(generalRows.value, normalizedQuery.value));
const filteredResponseHeaderRows = computed(() =>
  filterHeaderRows(responseHeaderRows.value, normalizedQuery.value),
);
const filteredRequestHeaderRows = computed(() =>
  filterHeaderRows(requestHeaderRows.value, normalizedQuery.value),
);

const hasHeadersMatch = computed(
  () =>
    !normalizedQuery.value ||
    filteredGeneralRows.value.length > 0 ||
    filteredResponseHeaderRows.value.length > 0 ||
    filteredRequestHeaderRows.value.length > 0,
);

const activeWireValue = computed<unknown>(() => {
  if (wireSide.value === 'response') {
    return props.detail.response_meta ?? null;
  }
  return wireBodyObj.value ?? props.detail.wire_body ?? null;
});

function filterJsonNode(node: unknown, q: string): { matched: boolean; value: unknown } {
  if (node === null || node === undefined) {
    return { matched: String(node).toLowerCase().includes(q), value: node };
  }
  if (typeof node !== 'object') {
    return { matched: String(node).toLowerCase().includes(q), value: node };
  }
  if (Array.isArray(node)) {
    const indexed: Record<string, unknown> = {};
    let anyMatch = false;
    node.forEach((item, idx) => {
      const res = filterJsonNode(item, q);
      if (res.matched) {
        indexed[`[${idx}]`] = res.value;
        anyMatch = true;
      }
    });
    return { matched: anyMatch, value: indexed };
  }
  const out: Record<string, unknown> = {};
  let anyMatch = false;
  for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
    if (key.toLowerCase().includes(q)) {
      out[key] = val;
      anyMatch = true;
      continue;
    }
    const res = filterJsonNode(val, q);
    if (res.matched) {
      out[key] = res.value;
      anyMatch = true;
    }
  }
  return { matched: anyMatch, value: out };
}

const filteredWireResult = computed(() => {
  const base = activeWireValue.value;
  if (!base) return { hasPayload: false, matched: false, value: null as unknown };
  const q = normalizedQuery.value;
  if (!q) return { hasPayload: true, matched: true, value: base };
  const res = filterJsonNode(base, q);
  return { hasPayload: true, matched: res.matched, value: res.value };
});

function buildHeadersCopyText(): string {
  const lines: string[] = [];
  lines.push(`# ${t('inspector.profiler.wireGeneralSection')}`);
  for (const row of generalRows.value) {
    lines.push(`${row.key}: ${row.value}`);
  }
  if (responseHeaderRows.value.length > 0) {
    lines.push('', `# ${t('inspector.profiler.wireResponseHeadersSection')}`);
    for (const row of responseHeaderRows.value) {
      lines.push(`${row.key}: ${row.value}`);
    }
  }
  if (requestHeaderRows.value.length > 0) {
    lines.push('', `# ${t('inspector.profiler.wireRequestHeadersSection')}`);
    for (const row of requestHeaderRows.value) {
      lines.push(`${row.key}: ${row.value}`);
    }
  }
  return lines.join('\n');
}

const canCopyCurrentTab = computed(() => {
  if (wireSide.value === 'headers') return true;
  return Boolean(activeWireValue.value);
});

const copyButtonLabel = computed(() => {
  if (wireCopyState.value === 'copied') return t('inspector.copied');
  return wireSide.value === 'headers'
    ? t('inspector.profiler.copyHeaders')
    : t('inspector.copyJson');
});

async function copyActiveContent(): Promise<void> {
  let content = '';
  if (wireSide.value === 'headers') {
    content = buildHeadersCopyText();
  } else {
    const target = filteredWireResult.value.matched
      ? filteredWireResult.value.value
      : activeWireValue.value;
    if (!target) return;
    content = JSON.stringify(target, null, 2);
  }
  const ok = await copyTextToClipboard(content);
  if (!ok) return;
  wireCopyState.value = 'copied';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    wireCopyState.value = 'idle';
  }, 1500);
}

function handleDocumentPointerDown(ev: PointerEvent): void {
  if (!stepsOpen.value) return;
  const target = ev.target instanceof Node ? ev.target : null;
  if (target && stepPopoverWrapRef.value?.contains(target)) return;
  stepsOpen.value = false;
  closeStepHover();
}

function handleWindowKeyDown(ev: KeyboardEvent): void {
  if (ev.key === 'Escape' && stepsOpen.value) {
    ev.stopPropagation();
    stepsOpen.value = false;
    closeStepHover();
  }
}

onMounted(() => {
  window.addEventListener('scroll', closeStepHover, true);
  document.addEventListener('pointerdown', handleDocumentPointerDown);
  window.addEventListener('keydown', handleWindowKeyDown);
});

onBeforeUnmount(() => {
  clearTimeout(copyTimer);
  window.removeEventListener('scroll', closeStepHover, true);
  document.removeEventListener('pointerdown', handleDocumentPointerDown);
  window.removeEventListener('keydown', handleWindowKeyDown);
});

const diagRootRef = ref<HTMLElement | null>(null);
const stepHoverRef = ref<HTMLElement | null>(null);
const hoveredStepRow = ref<StepRowViewModel | null>(null);
const hoveredStepAnchor = ref<HTMLElement | null>(null);
const stepHoverPositioned = ref(false);
const stepHoverStyle = ref<Record<string, string>>({});

interface StepHoverCardRow {
  label: string;
  value: string;
  subValue?: string;
  warn?: boolean;
}

const activeStepHoverCard = computed(() => {
  const row = hoveredStepRow.value;
  if (!row || row.ex.kind === 'next') return null;
  const ex = row.ex;
  const rows: StepHoverCardRow[] = [];

  if (ex.model) {
    rows.push({
      label: t('inspector.profiler.wireFieldModel'),
      value: ex.model,
    });
  }

  const hitPct = (ex.seq ?? 2) > 1 ? cacheHitPercent(ex) : null;
  if (hitPct !== null) {
    const subValue =
      ex.tokens.cache_read !== undefined && ex.tokens.input > 0
        ? `(${formatTokens(ex.tokens.cache_read)} / ${formatTokens(ex.tokens.input)})`
        : undefined;
    rows.push({
      label: 'Cache',
      value: `${hitPct}%`,
      ...(subValue ? { subValue } : {}),
      ...(ex.cache_break ? { warn: true } : {}),
    });
  }

  if (ex.timing?.ttft_ms !== undefined) {
    rows.push({
      label: 'TTFT',
      value: formatDurationMs(ex.timing.ttft_ms),
    });
  }

  if (ex.timing?.stream_ms !== undefined && ex.timing.stream_ms > 0) {
    rows.push({
      label: 'Stream',
      value: formatDurationMs(ex.timing.stream_ms),
    });
  }

  const tps = exchangeTps(ex);
  if (tps !== null) {
    rows.push({
      label: 'Throughput',
      value: `${formatTps(tps)} tok/s`,
    });
  }

  if (rows.length === 0 && !ex.cache_break && !ex.error) return null;

  const footerNote = ex.error?.message
    ? ex.error.message
    : ex.cache_break
      ? `${t('inspector.profiler.cacheBreakBadge')} · ${t(`inspector.profiler.cacheBreakReason.${ex.cache_break.reason}`)}`
      : undefined;

  return {
    title: row.seqLabel,
    ...(row.scopeLabel ? { subTitle: row.scopeLabel } : {}),
    tokensText: row.outputText ? `${row.inputText} ${row.outputText}` : row.inputText,
    rows,
    ...(footerNote
      ? { footerNote, footerTone: ex.error ? ('danger' as const) : ('warn' as const) }
      : {}),
  };
});

function positionStepHover(): void {
  const anchorEl = hoveredStepAnchor.value;
  const card = stepHoverRef.value;
  if (!anchorEl || !anchorEl.isConnected || !card) {
    stepHoverPositioned.value = false;
    return;
  }
  const anchorRect = anchorEl.getBoundingClientRect();
  const rootRect = diagRootRef.value?.getBoundingClientRect();
  const cw = card.offsetWidth || 228;
  const ch = card.offsetHeight || 104;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const margin = 8;
  const gap = 6;

  let top = anchorRect.bottom + gap;
  if (top + ch > vh - margin && anchorRect.top - gap - ch >= margin) {
    top = anchorRect.top - gap - ch;
  }

  const minLeft = rootRect ? Math.max(margin, rootRect.left + 8) : margin;
  const maxRightEdge = rootRect ? Math.min(vw - margin, rootRect.right - 8) : vw - margin;
  const maxLeft = Math.max(minLeft, maxRightEdge - cw);
  const left = Math.min(Math.max(anchorRect.right - cw, minLeft), maxLeft);

  stepHoverStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  };
  stepHoverPositioned.value = true;
}

function openStepHover(row: StepRowViewModel, ev: MouseEvent): void {
  if (row.ex.kind === 'next') {
    closeStepHover();
    return;
  }
  hoveredStepRow.value = row;
  hoveredStepAnchor.value = ev.currentTarget instanceof HTMLElement ? ev.currentTarget : null;
  stepHoverPositioned.value = false;
  void nextTick(() => {
    positionStepHover();
  });
}

function closeStepHover(): void {
  if (hoveredStepRow.value === null) return;
  hoveredStepRow.value = null;
  hoveredStepAnchor.value = null;
  stepHoverPositioned.value = false;
}
</script>

<template>
  <div ref="diagRootRef" class="diag-root" :class="{ 'is-dual': inDualColumn }">
    <div class="wire-bar">
      <div class="wire-side-switch" role="tablist">
        <button
          type="button"
          role="tab"
          class="wire-side-btn is-first"
          :class="{ 'is-active': wireSide === 'headers' }"
          :aria-selected="wireSide === 'headers'"
          @click="wireSide = 'headers'"
        >
          {{ t('inspector.profiler.wireHeadersTab') }}
        </button>
        <button
          type="button"
          role="tab"
          class="wire-side-btn"
          :class="{ 'is-active': wireSide === 'request' }"
          :aria-selected="wireSide === 'request'"
          @click="wireSide = 'request'"
        >
          {{ t('inspector.profiler.wireRequestTab') }}
        </button>
        <button
          type="button"
          role="tab"
          class="wire-side-btn"
          :class="{ 'is-active': wireSide === 'response' }"
          :aria-selected="wireSide === 'response'"
          @click="wireSide = 'response'"
        >
          {{ t('inspector.profiler.wireResponseTab') }}
        </button>
      </div>

      <span
        v-if="wireSide === 'response' && wireResponseFinishReason"
        class="wire-finish-hint"
      >
        {{ t('inspector.profiler.wireFinishBadge', { reason: wireResponseFinishReason }) }}
      </span>

      <div class="wire-bar-right">
        <div
          v-if="recordedCount > 0"
          ref="stepPopoverWrapRef"
          class="wire-step-popover-wrap"
        >
          <button
            v-if="stepFilter"
            type="button"
            class="wire-turn-filter-chip"
            data-testid="wire-clear-turn-filter"
            @click="emit('update:stepFilter', null)"
          >
            <span>
              {{ stepFilter.label }} · {{ t('inspector.profiler.stepsBadge', { n: visibleStepRows.length }) }}
            </span>
            <Icon name="close" size="sm" />
          </button>

          <button
            type="button"
            class="wire-steps-toggle"
            data-testid="wire-steps-toggle"
            :class="{ 'is-open': stepsOpen }"
            :aria-expanded="stepsOpen"
            @click="stepsOpen = !stepsOpen"
          >
            <span
              v-if="activeStepRow"
              class="step-dot"
              :data-tone="activeStepRow.statusTone"
              aria-hidden="true"
            />
            <span class="wire-meta-seq">
              {{ activeStepRow?.seqLabel ?? t('inspector.profiler.wireStepsTitle') }}
            </span>
            <span v-if="activeStepRow?.scopeLabel" class="wire-active-step-scope">
              {{ activeStepRow.scopeLabel }}
            </span>
            <Icon
              name="chevron-down"
              size="sm"
              class="wire-steps-caret"
              :class="{ 'is-open': stepsOpen }"
            />
          </button>

          <div v-if="stepsOpen" class="wire-steps-popover" role="listbox">
            <template v-for="row in visibleStepRows" :key="row.ex.id">
              <div v-if="row.pageLabel && !stepFilter" class="wire-page-divider" role="presentation">
                {{ row.pageLabel }}
              </div>
              <button
                type="button"
                role="option"
                class="wire-step-row"
                data-testid="wire-step-row"
                :data-exchange-id="row.ex.id"
                :class="{ 'is-selected': row.ex.id === activeExchangeId }"
                :aria-selected="row.ex.id === activeExchangeId"
                @click="emit('selectExchange', row.ex.id)"
              >
                <span class="step-row-left">
                  <span class="step-dot" :data-tone="row.statusTone" aria-hidden="true" />
                  <span class="step-seq">{{ row.seqLabel }}</span>
                  <span v-if="row.scopeLabel" class="step-scope">{{ row.scopeLabel }}</span>
                  <span v-if="row.switchedModel" class="step-model-tag">{{ row.switchedModel }}</span>
                </span>
                <span
                  class="step-right-metrics"
                  :class="{ 'is-hoverable': row.hoverable }"
                  @mouseenter="openStepHover(row, $event)"
                  @mouseleave="closeStepHover"
                >
                  <span class="step-metric-text">
                    {{
                      row.durationMs !== undefined
                        ? `${row.inputText} · ${formatDurationMs(row.durationMs)}`
                        : row.inputText
                    }}
                  </span>
                </span>
              </button>
            </template>
          </div>
        </div>

        <div v-if="visibleStepRows.length > 1" class="wire-step-arrows">
          <button
            type="button"
            class="wire-step-arrow"
            :disabled="!canStepPrev"
            :aria-label="t('inspector.profiler.prevRequest')"
            @click="stepAdjacent(-1)"
          >
            <Icon name="chevron-left" size="sm" />
          </button>
          <button
            type="button"
            class="wire-step-arrow"
            :disabled="!canStepNext"
            :aria-label="t('inspector.profiler.nextRequest')"
            @click="stepAdjacent(1)"
          >
            <Icon name="chevron-right" size="sm" />
          </button>
        </div>

        <IconButton
          v-if="canCopyCurrentTab"
          size="xs"
          class="wire-copy-btn"
          :class="{ 'is-copied': wireCopyState === 'copied' }"
          :label="copyButtonLabel"
          :tooltip="copyButtonLabel"
          @click="copyActiveContent"
        >
          <Icon :name="wireCopyState === 'copied' ? 'check' : 'copy'" size="sm" />
        </IconButton>
      </div>
    </div>

    <template v-if="wireSide === 'headers'">
      <div v-if="!hasHeadersMatch" class="diag-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button
          type="button"
          class="reset-filter-btn"
          @click="emit('update:searchQuery', '')"
        >
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div v-else class="devtools-headers">
        <section v-if="filteredGeneralRows.length > 0" class="hdr-section">
          <button
            type="button"
            class="hdr-section-head"
            :aria-expanded="!collapsedSections.has('general')"
            @click="toggleSection('general')"
          >
            <Icon
              name="chevron-right"
              size="sm"
              class="hdr-chevron"
              :class="{ 'is-open': !collapsedSections.has('general') }"
            />
            <span>{{ t('inspector.profiler.wireGeneralSection') }}</span>
          </button>
          <div v-if="!collapsedSections.has('general')" class="hdr-kv-list">
            <div v-for="row in filteredGeneralRows" :key="row.key" class="hdr-kv-row">
              <span class="hdr-key">
                <template v-for="(seg, idx) in hl(row.key)" :key="idx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
              <span class="hdr-val" :class="{ 'is-mono': row.monoValue }">
                <span
                  v-if="row.key === t('inspector.profiler.wireFieldStatus')"
                  class="step-dot is-inline-dot"
                  :data-tone="statusDisplay.tone"
                  aria-hidden="true"
                />
                <template v-for="(seg, idx) in hl(row.value)" :key="idx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
            </div>
          </div>
        </section>

        <section v-if="filteredResponseHeaderRows.length > 0" class="hdr-section">
          <button
            type="button"
            class="hdr-section-head"
            :aria-expanded="!collapsedSections.has('response')"
            @click="toggleSection('response')"
          >
            <Icon
              name="chevron-right"
              size="sm"
              class="hdr-chevron"
              :class="{ 'is-open': !collapsedSections.has('response') }"
            />
            <span>{{ t('inspector.profiler.wireResponseHeadersSection') }}</span>
            <span class="hdr-count">({{ responseHeaderRows.length }})</span>
          </button>
          <div v-if="!collapsedSections.has('response')" class="hdr-kv-list">
            <div v-for="row in filteredResponseHeaderRows" :key="row.key" class="hdr-kv-row">
              <span class="hdr-key is-mono">
                <template v-for="(seg, idx) in hl(row.key)" :key="idx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
              <span class="hdr-val is-mono">
                <template v-for="(seg, idx) in hl(row.value)" :key="idx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
            </div>
          </div>
        </section>

        <section v-if="filteredRequestHeaderRows.length > 0" class="hdr-section">
          <button
            type="button"
            class="hdr-section-head"
            :aria-expanded="!collapsedSections.has('request')"
            @click="toggleSection('request')"
          >
            <Icon
              name="chevron-right"
              size="sm"
              class="hdr-chevron"
              :class="{ 'is-open': !collapsedSections.has('request') }"
            />
            <span>{{ t('inspector.profiler.wireRequestHeadersSection') }}</span>
            <span class="hdr-count">({{ requestHeaderRows.length }})</span>
          </button>
          <div v-if="!collapsedSections.has('request')" class="hdr-kv-list">
            <div v-for="row in filteredRequestHeaderRows" :key="row.key" class="hdr-kv-row">
              <span class="hdr-key is-mono">
                <template v-for="(seg, idx) in hl(row.key)" :key="idx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
              <span class="hdr-val is-mono">
                <template v-for="(seg, idx) in hl(row.value)" :key="idx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
            </div>
          </div>
        </section>
      </div>
    </template>

    <template v-else>
      <div v-if="!filteredWireResult.hasPayload" class="diag-empty">
        <span>
          {{
            wireSide === 'request'
              ? t('inspector.profiler.wireNoBody')
              : t('inspector.profiler.wireNoResponse')
          }}
        </span>
      </div>
      <div v-else-if="!filteredWireResult.matched" class="diag-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button
          type="button"
          class="reset-filter-btn"
          @click="emit('update:searchQuery', '')"
        >
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div v-else class="wire-tree-body">
        <JsonTree
          :value="filteredWireResult.value"
          :force-open="Boolean(normalizedQuery)"
          :search-query="searchQuery"
          root
        />
      </div>
    </template>

    <Teleport to="body">
      <div
        v-if="activeStepHoverCard"
        ref="stepHoverRef"
        class="step-hover-card"
        :class="{ 'is-positioned': stepHoverPositioned }"
        :style="stepHoverStyle"
        role="tooltip"
      >
        <div class="step-tip-head">
          <span class="step-tip-title-group">
            <span class="step-tip-title">{{ activeStepHoverCard.title }}</span>
            <span v-if="activeStepHoverCard.subTitle" class="step-tip-scope">
              {{ activeStepHoverCard.subTitle }}
            </span>
          </span>
          <span class="step-tip-tokens">{{ activeStepHoverCard.tokensText }}</span>
        </div>

        <div v-if="activeStepHoverCard.rows.length > 0" class="step-tip-rows">
          <div v-for="r in activeStepHoverCard.rows" :key="r.label" class="step-tip-row">
            <span class="step-tip-label">{{ r.label }}</span>
            <span class="step-tip-val" :class="{ 'is-warn': r.warn }">
              <span>{{ r.value }}</span>
              <span v-if="r.subValue" class="step-tip-sub">{{ r.subValue }}</span>
            </span>
          </div>
        </div>

        <div
          v-if="activeStepHoverCard.footerNote"
          class="step-tip-footer"
          :class="{ 'is-danger': activeStepHoverCard.footerTone === 'danger' }"
        >
          {{ activeStepHoverCard.footerNote }}
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.diag-root {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px var(--space-3) max(var(--space-4), var(--pfc-host-h, 0px));
  min-width: 0;
}

.diag-root.is-dual {
  padding-inline: var(--space-4);
}

.diag-root button:focus,
.diag-root button:focus-visible {
  outline: none;
}

.wire-side-btn:focus-visible,
.wire-steps-toggle:focus-visible,
.wire-step-row:focus-visible,
.wire-step-arrow:focus-visible,
.wire-turn-filter-chip:focus-visible,
.hdr-section-head:focus-visible,
.reset-filter-btn:focus-visible {
  box-shadow: inset var(--p-focus-ring);
}

.ctx-hl {
  background: var(--color-search-match);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
}

.wire-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 26px;
  padding-bottom: 5px;
  border-bottom: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
  min-width: 0;
}

.wire-side-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.wire-side-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 6px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  font-weight: var(--weight-regular);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.wire-side-btn.is-first {
  margin-left: -6px;
}

.wire-side-btn:hover {
  color: var(--color-text);
  background: var(--color-hover);
}

.wire-side-btn.is-active {
  background: color-mix(in srgb, var(--color-text) 7%, transparent);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.wire-finish-hint {
  font-size: 10.5px;
  color: var(--color-text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wire-bar-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}

.wire-step-popover-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.wire-steps-toggle {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 5px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 11px;
  cursor: pointer;
  min-width: 0;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.wire-steps-toggle:hover,
.wire-steps-toggle.is-open {
  background: var(--color-hover);
}

.wire-meta-seq {
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.wire-active-step-scope {
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wire-steps-caret {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}

.wire-steps-caret.is-open {
  transform: rotate(180deg);
  color: var(--color-text-muted);
}

.wire-turn-filter-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 20px;
  padding: 0 5px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-family: var(--font-ui);
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  cursor: pointer;
  white-space: nowrap;
}

.wire-steps-popover {
  position: absolute;
  top: calc(100% + 5px);
  right: 0;
  z-index: var(--z-tooltip);
  width: 268px;
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 4px;
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-lg);
}

.wire-page-divider {
  padding: 6px 7px 2px;
  font-family: var(--font-ui);
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  color: var(--color-text-faint);
}

.wire-page-divider:not(:first-child) {
  margin-top: 3px;
  border-top: var(--p-hairline) solid var(--color-line);
}

.wire-step-row {
  appearance: none;
  width: 100%;
  min-height: 26px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 3px 7px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.wire-step-row:hover {
  background: var(--color-hover);
}

.wire-step-row.is-selected {
  background: var(--color-accent-soft);
}

.step-row-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.step-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--color-success);
}

.step-dot[data-tone="warn"] {
  background: var(--color-warning);
}

.step-dot[data-tone="danger"] {
  background: var(--color-danger);
}

.step-dot[data-tone="live"] {
  background: var(--color-accent);
}

.step-dot[data-tone="preview"] {
  background: transparent;
  box-shadow: inset 0 0 0 1.25px var(--color-text-faint);
}

.step-dot.is-inline-dot {
  display: inline-block;
  margin-right: 5px;
  vertical-align: middle;
}

.step-seq {
  flex: none;
  min-width: 22px;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.wire-step-row.is-selected .step-seq {
  color: var(--color-accent);
}

.step-scope {
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}

.step-model-tag {
  font-size: 10.5px;
  color: var(--color-accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.step-right-metrics {
  flex: none;
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}

.step-right-metrics.is-hoverable .step-metric-text {
  text-decoration-line: underline;
  text-decoration-style: dashed;
  text-decoration-color: color-mix(in srgb, currentColor 42%, transparent);
  text-underline-offset: 2.5px;
  text-decoration-thickness: 1px;
}

.step-right-metrics.is-hoverable:hover .step-metric-text {
  text-decoration-color: currentColor;
  color: var(--color-text);
}

.wire-step-arrows {
  display: inline-flex;
  align-items: center;
  flex: none;
}

.wire-step-arrow {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.wire-step-arrow:hover:not(:disabled) {
  background: var(--color-hover);
  color: var(--color-text);
}

.wire-step-arrow:disabled {
  opacity: 0.3;
  cursor: default;
}

.wire-copy-btn.is-copied {
  color: var(--color-success);
}

.devtools-headers {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hdr-section {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 6px;
  border-bottom: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
}

.hdr-section:last-child {
  border-bottom: none;
  padding-bottom: 0;
}

.hdr-section-head {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: calc(100% + 12px);
  margin-inline: -6px;
  min-height: 24px;
  padding: 2px 6px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 11.5px;
  font-weight: var(--weight-section-label);
  text-align: left;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.hdr-section-head:hover {
  background: var(--color-hover);
}

.hdr-chevron {
  flex: none;
  margin-left: -2px;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}

.hdr-chevron.is-open {
  transform: rotate(90deg);
}

.hdr-count {
  font-size: 10.5px;
  font-weight: var(--weight-regular);
  color: var(--color-text-faint);
}

.hdr-kv-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 2px 0 2px 14px;
}

.hdr-kv-row {
  display: grid;
  grid-template-columns: minmax(104px, 140px) minmax(0, 1fr);
  align-items: baseline;
  column-gap: 10px;
  font-size: 11.5px;
  line-height: 1.45;
}

.hdr-key {
  color: var(--color-text-muted);
  font-weight: var(--weight-medium);
  overflow-wrap: anywhere;
}

.hdr-val {
  color: var(--color-text);
  overflow-wrap: anywhere;
  user-select: text;
}

.hdr-key.is-mono,
.hdr-val.is-mono {
  font-family: var(--font-mono);
  font-size: 11px;
}

.wire-tree-body {
  margin-inline: calc(var(--space-2) * -1);
  overflow-x: auto;
}

.diag-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-6) var(--space-3);
  text-align: center;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.reset-filter-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: var(--radius-xs);
  border: none;
  background: color-mix(in srgb, var(--color-text) 6%, transparent);
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  cursor: pointer;
}

.reset-filter-btn:hover {
  color: var(--color-text);
  background: color-mix(in srgb, var(--color-text) 10%, transparent);
}

.step-hover-card {
  position: fixed;
  z-index: var(--z-tooltip);
  width: max-content;
  min-width: 196px;
  max-width: 296px;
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

.step-hover-card.is-positioned {
  opacity: 1;
}

.step-tip-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: 11.5px;
}

.step-tip-title-group {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}

.step-tip-title {
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.step-tip-scope {
  font-size: 10.5px;
  color: var(--color-text-faint);
  white-space: nowrap;
}

.step-tip-tokens {
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.step-tip-rows {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: var(--p-hairline) solid var(--color-line);
}

.step-tip-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: 11px;
}

.step-tip-label {
  color: var(--color-text-muted);
  white-space: nowrap;
}

.step-tip-val {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  color: var(--color-text);
  font-weight: var(--weight-medium);
  text-align: right;
  white-space: nowrap;
}

.step-tip-val.is-warn {
  color: var(--color-warning);
}

.step-tip-sub {
  font-size: 10.5px;
  font-weight: var(--weight-regular);
  color: var(--color-text-faint);
}

.step-tip-footer {
  margin-top: 6px;
  padding-top: 5px;
  border-top: var(--p-hairline) solid var(--color-line);
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  color: var(--color-warning);
  max-width: 270px;
  overflow-wrap: anywhere;
}

.step-tip-footer.is-danger {
  color: var(--color-danger);
}
</style>
