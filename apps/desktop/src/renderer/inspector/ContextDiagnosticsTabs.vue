<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, SegmentedControl, Select, Spinner } from '@moonshot-ai/app-ui';
import { copyTextToClipboard, formatTokens } from '@moonshot-ai/app-core/lib';
import type {
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextProfilerItem,
} from '@moonshot-ai/app-core/api';
import JsonTree from './JsonTree.vue';
import {
  formatSignedTokens,
  presentProfilerItem,
  type InspectableEntity,
  type PresentedProfilerItem,
} from './contextProfilerHelpers';

const NONE_COMPARE_VALUE = '__none__';

const props = withDefaults(
  defineProps<{
    tab?: 'delta' | 'wire';
    detail: SessionContextExchangeDetail;
    exchanges?: readonly SessionContextExchangeSummary[];
    compareBaseId?: string | null;
    isCustomCompare?: boolean;
    compareLoading?: boolean;
    searchQuery?: string;
  }>(),
  {
    tab: 'wire',
    compareBaseId: null,
    isCustomCompare: false,
    compareLoading: false,
    searchQuery: '',
  },
);

const emit = defineEmits<{
  inspect: [entities: InspectableEntity[], index: number];
  jumpExchange: [exchangeId: string];
  selectComparePair: [baseId: string | null, targetId: string];
  resetCompareBase: [];
  'update:searchQuery': [val: string];
}>();

const { t } = useI18n();

const wireSide = ref<'request' | 'response'>('request');
const wireFocus = ref<'all' | 'params' | 'messages' | 'tools'>('all');
const wireCopyState = ref<'idle' | 'copied'>('idle');
let copyTimer: ReturnType<typeof setTimeout> | undefined;

const normalizedQuery = computed(() => props.searchQuery.trim().toLowerCase());

function deltaItemLabel(item: SessionContextProfilerItem): PresentedProfilerItem {
  return presentProfilerItem(item, (key, params) =>
    typeof params === 'string' ? t(key, params) : t(key, params ?? {}),
  );
}

function itemKey(prefix: string, item: SessionContextProfilerItem, idx: number): string {
  return `${prefix}:${idx}:${item.id}:${item.hash}`;
}

function openDeltaItem(list: readonly SessionContextProfilerItem[], idx: number): void {
  emit(
    'inspect',
    list.map((item) => ({ kind: 'item' as const, item })),
    idx,
  );
}

function matchesDeltaItem(item: SessionContextProfilerItem, q: string): boolean {
  if (!q) return true;
  const roleLabel = t(`inspector.role.${item.role}`, item.role).toLowerCase();
  if (item.role.toLowerCase().includes(q) || roleLabel.includes(q)) return true;
  if (item.title.toLowerCase().includes(q) || item.preview.toLowerCase().includes(q)) return true;
  if (item.name && item.name.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.file_path?.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.command?.toLowerCase().includes(q)) return true;
  const pres = deltaItemLabel(item);
  if (pres.codeLabel?.toLowerCase().includes(q)) return true;
  if (pres.primaryText?.toLowerCase().includes(q)) return true;
  if (pres.secondaryText?.toLowerCase().includes(q)) return true;
  return false;
}

const systemDeltaTokens = computed(() => {
  const sc = props.detail.delta?.system_changed;
  if (!sc) return 0;
  return sc.after_tokens - sc.before_tokens;
});

const baselineConversationItems = computed(() =>
  props.detail.items.filter((it) => it.role !== 'system' && it.role !== 'definition'),
);

const baselinePrefixTokens = computed(() => {
  const sysTok = props.detail.exchange.groups
    .filter((g) => g.role === 'system' || g.role === 'definition')
    .reduce((s, g) => s + g.tokens, 0);
  if (sysTok > 0) return sysTok;
  const sysItemTok = props.detail.items
    .filter((it) => it.role === 'system')
    .reduce((s, it) => s + it.tokens, 0);
  return sysItemTok + props.detail.tools_audit.total_tokens;
});

const baselineMessagesTokens = computed(() =>
  baselineConversationItems.value.reduce((s, it) => s + it.tokens, 0),
);

const filteredBaselineItems = computed(() => {
  const q = normalizedQuery.value;
  if (!q) return baselineConversationItems.value;
  return baselineConversationItems.value.filter((item) => matchesDeltaItem(item, q));
});

const filteredAddedItems = computed(() => {
  const list = props.detail.delta?.added_items ?? [];
  const q = normalizedQuery.value;
  if (!q) return list;
  return list.filter((item) => matchesDeltaItem(item, q));
});

const filteredRemovedItems = computed(() => {
  const list = props.detail.delta?.removed_items ?? [];
  const q = normalizedQuery.value;
  if (!q) return list;
  return list.filter((item) => matchesDeltaItem(item, q));
});

const exchangeList = computed(() => props.exchanges ?? []);

const turnStepCounts = computed(() => {
  const counts = new Map<number, number>();
  for (const ex of exchangeList.value) {
    if (ex.kind === 'next' || ex.kind === 'compaction' || ex.turn_id === undefined) {
      continue;
    }
    counts.set(ex.turn_id, (counts.get(ex.turn_id) ?? 0) + 1);
  }
  return counts;
});

function formatCompareOptionLabel(ex: SessionContextExchangeSummary): string {
  if (ex.kind === 'next') {
    return `${t('inspector.profiler.nextPreviewShort')} · ${formatTokens(ex.tokens.input)}`;
  }
  const seq = ex.seq ?? 1;
  let tag = `#${seq}`;
  if (ex.turn_id !== undefined) {
    const turnSteps = turnStepCounts.value.get(ex.turn_id) ?? 1;
    const loc =
      turnSteps <= 1 || ex.step === undefined
        ? t('inspector.profiler.requestTurnOnly', { turn: ex.turn_id })
        : t('inspector.profiler.requestTurnStep', { turn: ex.turn_id, step: ex.step });
    tag = `#${seq} · ${loc}`;
  }
  return `${tag} · ${formatTokens(ex.tokens.input)}`;
}

const targetExchangeIndex = computed(() =>
  exchangeList.value.findIndex((ex) => ex.id === props.detail.exchange.id),
);

const defaultPrevExchangeId = computed<string | null>(() => {
  const idx = targetExchangeIndex.value;
  if (idx <= 0) return null;
  return exchangeList.value[idx - 1]?.id ?? null;
});

const compareBaseSelectValue = computed<string>(() => {
  if (props.compareBaseId) return props.compareBaseId;
  if (props.detail.delta?.previous_exchange_id) return props.detail.delta.previous_exchange_id;
  return defaultPrevExchangeId.value ?? NONE_COMPARE_VALUE;
});

const compareBaseOptions = computed(() => {
  const list = exchangeList.value;
  const targetId = props.detail.exchange.id;
  const prevId = defaultPrevExchangeId.value;
  const opts: { value: string; label: string }[] = [];

  if (targetExchangeIndex.value <= 0) {
    opts.push({ value: NONE_COMPARE_VALUE, label: t('inspector.profiler.compareNoneOption') });
  }

  for (const ex of list) {
    if (ex.id === targetId) continue;
    const baseLabel = formatCompareOptionLabel(ex);
    opts.push({
      value: ex.id,
      label: ex.id === prevId ? `${baseLabel}${t('inspector.profiler.comparePrevSuffix')}` : baseLabel,
    });
  }
  return opts;
});

const compareTargetOptions = computed(() =>
  exchangeList.value.map((ex) => ({
    value: ex.id,
    label: formatCompareOptionLabel(ex),
  })),
);

const compareStepSpan = computed(() => {
  const list = exchangeList.value;
  const baseId = props.detail.delta?.previous_exchange_id;
  if (!baseId) return 1;
  const bIdx = list.findIndex((ex) => ex.id === baseId);
  const tIdx = targetExchangeIndex.value;
  if (bIdx >= 0 && tIdx > bIdx) return tIdx - bIdx;
  return 1;
});

const cacheBreakSummaryText = computed(() => {
  const cb = props.detail.exchange.cache_break;
  if (!cb) return '';
  const prevTotal = props.detail.delta?.previous_input_tokens ?? 0;
  const currTotal = props.detail.exchange.tokens.input;
  if (prevTotal > 0 && currTotal > 0) {
    const prevPct = Math.min(100, Math.round((cb.prev_cache_read / prevTotal) * 100));
    const currPct = Math.min(100, Math.round((cb.curr_cache_read / currTotal) * 100));
    return t('inspector.profiler.cacheBreakRateSummary', {
      prevPct,
      currPct,
      curr: formatTokens(cb.curr_cache_read),
      total: formatTokens(currTotal),
    });
  }
  return t('inspector.profiler.cacheBreakSummary', {
    prev: formatTokens(cb.prev_cache_read),
    curr: formatTokens(cb.curr_cache_read),
  });
});

function handleCompareBaseChange(val: string): void {
  if (val === NONE_COMPARE_VALUE) {
    emit('resetCompareBase');
    return;
  }
  const list = exchangeList.value;
  const targetId = props.detail.exchange.id;
  const pickedIdx = list.findIndex((ex) => ex.id === val);
  const currIdx = targetExchangeIndex.value;
  if (pickedIdx < 0 || val === targetId) return;

  if (currIdx >= 0 && pickedIdx > currIdx) {
    emit('selectComparePair', targetId, val);
    return;
  }
  if (val === defaultPrevExchangeId.value) {
    emit('resetCompareBase');
    return;
  }
  emit('selectComparePair', val, targetId);
}

function handleCompareTargetChange(val: string): void {
  const targetId = props.detail.exchange.id;
  if (val === targetId) return;
  const list = exchangeList.value;
  const newTargetIdx = list.findIndex((ex) => ex.id === val);

  if (props.isCustomCompare && props.compareBaseId) {
    const baseIdx = list.findIndex((ex) => ex.id === props.compareBaseId);
    if (baseIdx >= 0 && newTargetIdx > baseIdx) {
      emit('selectComparePair', props.compareBaseId, val);
      return;
    }
    if (baseIdx > newTargetIdx && newTargetIdx >= 0) {
      emit('selectComparePair', val, props.compareBaseId);
      return;
    }
  }
  emit('selectComparePair', null, val);
}

const hasResponseMeta = computed(() => Boolean(props.detail.response_meta));

const wireSideOptions = computed(() => [
  { value: 'request', label: t('inspector.profiler.wireRequestTab') },
  { value: 'response', label: t('inspector.profiler.wireResponseTab') },
]);

const wireBodyObj = computed<Record<string, unknown> | null>(() => {
  const wb = props.detail.wire_body;
  return wb && typeof wb === 'object' && !Array.isArray(wb) ? (wb as Record<string, unknown>) : null;
});

const wireMessagesKey = computed(() => {
  const wb = wireBodyObj.value;
  if (!wb) return null;
  if (Array.isArray(wb['messages'])) return 'messages';
  if (Array.isArray(wb['input'])) return 'input';
  if (Array.isArray(wb['contents'])) return 'contents';
  return null;
});

const wireFocusOptions = computed(() => {
  const wb = wireBodyObj.value;
  if (!wb) return [];
  const msgKey = wireMessagesKey.value;
  const msgCount = msgKey && Array.isArray(wb[msgKey]) ? (wb[msgKey] as unknown[]).length : 0;
  const toolsArr = Array.isArray(wb['tools']) ? (wb['tools'] as unknown[]) : [];
  return [
    { value: 'all', label: t('inspector.all') },
    { value: 'params', label: t('inspector.profiler.wireTopParams') },
    ...(msgKey ? [{ value: 'messages', label: t('inspector.profiler.wireMessagesCount', { n: msgCount }) }] : []),
    ...(toolsArr.length > 0 ? [{ value: 'tools', label: t('inspector.profiler.wireToolsCount', { n: toolsArr.length }) }] : []),
  ];
});

const focusedWireValue = computed<unknown>(() => {
  if (wireSide.value === 'response' && hasResponseMeta.value) return props.detail.response_meta ?? null;
  const wb = wireBodyObj.value;
  if (!wb) return props.detail.wire_body ?? null;
  if (wireFocus.value === 'messages' && wireMessagesKey.value) {
    return wb[wireMessagesKey.value];
  }
  if (wireFocus.value === 'tools') {
    return wb['tools'] ?? null;
  }
  if (wireFocus.value === 'params') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(wb)) {
      if (k === 'messages' || k === 'input' || k === 'contents' || k === 'tools') continue;
      out[k] = v;
    }
    return out;
  }
  return wb;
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
      const keyLabel = `[${idx}]`;
      if (keyLabel.includes(q)) {
        indexed[keyLabel] = item;
        anyMatch = true;
        return;
      }
      const res = filterJsonNode(item, q);
      if (res.matched) {
        indexed[keyLabel] = res.value;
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
  const base = focusedWireValue.value;
  if (!base) return { hasPayload: false, matched: false, value: null as unknown };
  const q = normalizedQuery.value;
  if (!q) return { hasPayload: true, matched: true, value: base };
  const res = filterJsonNode(base, q);
  return { hasPayload: true, matched: res.matched, value: res.value };
});

async function copyWireJson(): Promise<void> {
  const target = filteredWireResult.value.matched ? filteredWireResult.value.value : focusedWireValue.value;
  if (!target) return;
  const ok = await copyTextToClipboard(JSON.stringify(target, null, 2));
  if (!ok) return;
  wireCopyState.value = 'copied';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    wireCopyState.value = 'idle';
  }, 1500);
}

onBeforeUnmount(() => clearTimeout(copyTimer));
</script>

<template>
  <div class="diag-root">
    <template v-if="tab === 'delta'">
      <div v-if="exchangeList.length > 1" class="delta-compare-bar">
        <div class="compare-pickers">
          <span class="compare-field-label">{{ t('inspector.profiler.compareBaseLabel') }}</span>
          <Select
            size="sm"
            class="compare-select"
            :model-value="compareBaseSelectValue"
            :options="compareBaseOptions"
            :aria-label="t('inspector.profiler.compareBaseLabel')"
            @update:model-value="handleCompareBaseChange"
          />
          <span class="compare-arrow" aria-hidden="true">→</span>
          <span class="compare-field-label">{{ t('inspector.profiler.compareTargetLabel') }}</span>
          <Select
            size="sm"
            class="compare-select"
            :model-value="detail.exchange.id"
            :options="compareTargetOptions"
            :aria-label="t('inspector.profiler.compareTargetLabel')"
            @update:model-value="handleCompareTargetChange"
          />
          <Spinner v-if="compareLoading" size="xs" />
        </div>

        <button
          v-if="isCustomCompare"
          type="button"
          class="compare-reset-btn"
          @click="emit('resetCompareBase')"
        >
          {{ t('inspector.profiler.compareResetPrev') }}
        </button>
        <span v-else-if="exchangeList.length > 2" class="compare-hint">
          {{ t('inspector.profiler.compareShiftHint') }}
        </span>
      </div>

      <template v-if="!detail.delta">
        <div class="diag-card equation-card">
          <div class="equation-top">
            <Badge size="sm" variant="neutral">
              {{ t('inspector.profiler.deltaBaselineBadge') }}
            </Badge>
          </div>

          <div class="equation-grid is-three">
            <div class="eq-cell">
              <span class="eq-label">{{ t('inspector.profiler.deltaBasePrefix') }}</span>
              <span class="eq-val">{{ formatTokens(baselinePrefixTokens) }}</span>
            </div>
            <div class="eq-cell">
              <span class="eq-label">{{ t('inspector.profiler.deltaInitialMessages') }}</span>
              <span class="eq-val" :class="{ 'is-pos': baselineMessagesTokens > 0 }">
                {{ baselineMessagesTokens > 0 ? `+${formatTokens(baselineMessagesTokens)}` : '0' }}
              </span>
            </div>
            <div class="eq-cell">
              <span class="eq-label">{{ t('inspector.profiler.deltaCurrInput') }}</span>
              <span class="eq-val is-strong">{{ formatTokens(detail.exchange.tokens.input) }}</span>
            </div>
          </div>
        </div>

        <section v-if="filteredBaselineItems.length > 0" class="delta-section">
          <div class="delta-sec-head is-added">
            <span>{{ t('inspector.profiler.initialItemsTitle', { n: filteredBaselineItems.length }) }}</span>
            <span class="delta-sec-sum">
              +{{ formatTokens(filteredBaselineItems.reduce((s, i) => s + i.tokens, 0)) }}
            </span>
          </div>
          <div class="delta-rows">
            <button
              v-for="(item, idx) in filteredBaselineItems"
              :key="itemKey('init', item, idx)"
              type="button"
              class="delta-item-row"
              :data-context-role="item.role"
              @click="openDeltaItem(filteredBaselineItems, idx)"
            >
              <span class="role-dot" aria-hidden="true" />
              <span class="delta-role">{{ t(`inspector.role.${item.role}`, item.role) }}</span>
              <template v-for="pres in [deltaItemLabel(item)]" :key="item.id">
                <code v-if="pres.codeLabel" class="delta-code">{{ pres.codeLabel }}</code>
                <span v-if="pres.primaryText" class="delta-title">{{ pres.primaryText }}</span>
                <span v-if="pres.secondaryText" class="delta-sub">{{ pres.secondaryText }}</span>
              </template>
              <span class="delta-tokens">+{{ formatTokens(item.tokens) }}</span>
            </button>
          </div>
        </section>

        <div v-else-if="normalizedQuery && baselineConversationItems.length > 0" class="diag-empty">
          <span>{{ t('inspector.noMatches') }}</span>
          <button
            type="button"
            class="reset-filter-btn"
            @click="emit('update:searchQuery', '')"
          >
            {{ t('inspector.clearFilter') }}
          </button>
        </div>

        <div v-else class="diag-empty">
          {{ t('inspector.profiler.noDeltaItems') }}
        </div>
      </template>

      <template v-else>
        <div class="diag-card equation-card">
          <div class="equation-top">
            <Badge
              size="sm"
              :variant="detail.delta.prefix_intact ? 'info' : 'success'"
            >
              {{
                detail.delta.prefix_intact
                  ? t('inspector.profiler.prefixPreserved')
                  : `✂ ${t('inspector.profiler.prefixRewritten')}`
              }}
            </Badge>
            <button
              v-if="detail.delta.previous_seq !== undefined"
              type="button"
              class="prev-jump-btn"
              @click="emit('jumpExchange', detail.delta.previous_exchange_id)"
            >
              {{ t('inspector.profiler.jumpToExchange', { seq: detail.delta.previous_seq }) }}
            </button>
          </div>

          <div class="equation-grid">
            <div class="eq-cell">
              <span class="eq-label">
                {{
                  isCustomCompare
                    ? t('inspector.profiler.deltaBaseInput')
                    : t('inspector.profiler.deltaPrevInput')
                }}
              </span>
              <span class="eq-val">{{ formatTokens(detail.delta.previous_input_tokens) }}</span>
            </div>
            <div v-if="isCustomCompare && compareStepSpan > 1" class="eq-cell">
              <span class="eq-label">{{ t('inspector.profiler.deltaStepSpan') }}</span>
              <span class="eq-val">{{ t('inspector.profiler.deltaStepSpanVal', { n: compareStepSpan }) }}</span>
            </div>
            <div v-else class="eq-cell">
              <span class="eq-label">{{ t('inspector.profiler.deltaPrevOutput') }}</span>
              <span class="eq-val">+{{ formatTokens(detail.delta.previous_output_tokens) }}</span>
            </div>
            <div class="eq-cell">
              <span class="eq-label">{{ t('inspector.profiler.deltaNetChange') }}</span>
              <span
                class="eq-val"
                :class="{
                  'is-neg': detail.delta.net_delta_tokens < 0,
                  'is-pos': detail.delta.net_delta_tokens > 0,
                }"
              >
                {{ formatSignedTokens(detail.delta.net_delta_tokens) }}
              </span>
            </div>
            <div class="eq-cell">
              <span class="eq-label">
                {{
                  isCustomCompare
                    ? t('inspector.profiler.deltaTargetInput')
                    : t('inspector.profiler.deltaCurrInput')
                }}
              </span>
              <span class="eq-val is-strong">{{ formatTokens(detail.delta.current_input_tokens) }}</span>
            </div>
          </div>
        </div>

        <div v-if="detail.exchange.cache_break && !isCustomCompare" class="diag-card cache-break-card">
          <div class="cb-head">
            <Icon name="warning" size="sm" class="cb-icon" />
            <span>{{ cacheBreakSummaryText }}</span>
            <span class="cb-reason">
              · {{ t(`inspector.profiler.cacheBreakReason.${detail.exchange.cache_break.reason}`) }}
            </span>
          </div>
        </div>

        <div
          v-if="
            detail.delta.system_changed ||
            detail.delta.tools_added.length > 0 ||
            detail.delta.tools_removed.length > 0
          "
          class="diag-card schema-diff-card"
        >
          <div v-if="detail.delta.system_changed" class="schema-diff-row">
            <Badge size="sm" variant="warning">
              {{
                t('inspector.profiler.systemChangedBadge', {
                  delta: formatSignedTokens(systemDeltaTokens),
                })
              }}
            </Badge>
          </div>
          <div v-if="detail.delta.tools_added.length > 0" class="schema-diff-row">
            <span class="diff-label">{{ t('inspector.profiler.toolsAddedLabel') }}:</span>
            <code
              v-for="entry in detail.delta.tools_added"
              :key="entry.name"
              class="diff-chip is-added"
            >
              +{{ entry.name }}
            </code>
          </div>
          <div v-if="detail.delta.tools_removed.length > 0" class="schema-diff-row">
            <span class="diff-label">{{ t('inspector.profiler.toolsRemovedLabel') }}:</span>
            <code
              v-for="entry in detail.delta.tools_removed"
              :key="entry.name"
              class="diff-chip is-removed"
            >
              −{{ entry.name }}
            </code>
          </div>
        </div>

        <section v-if="filteredAddedItems.length > 0" class="delta-section">
          <div class="delta-sec-head is-added">
            <span>+ {{ t('inspector.profiler.addedItemsTitle', { n: filteredAddedItems.length }) }}</span>
            <span class="delta-sec-sum">
              +{{ formatTokens(filteredAddedItems.reduce((s, i) => s + i.tokens, 0)) }}
            </span>
          </div>
          <div class="delta-rows">
            <button
              v-for="(item, idx) in filteredAddedItems"
              :key="itemKey('add', item, idx)"
              type="button"
              class="delta-item-row"
              :data-context-role="item.role"
              @click="openDeltaItem(filteredAddedItems, idx)"
            >
              <span class="role-dot" aria-hidden="true" />
              <span class="delta-role">{{ t(`inspector.role.${item.role}`, item.role) }}</span>
              <template v-for="pres in [deltaItemLabel(item)]" :key="item.id">
                <code v-if="pres.codeLabel" class="delta-code">{{ pres.codeLabel }}</code>
                <span v-if="pres.primaryText" class="delta-title">{{ pres.primaryText }}</span>
                <span v-if="pres.secondaryText" class="delta-sub">{{ pres.secondaryText }}</span>
              </template>
              <span class="delta-tokens">+{{ formatTokens(item.tokens) }}</span>
            </button>
          </div>
        </section>

        <section v-if="filteredRemovedItems.length > 0" class="delta-section">
          <div class="delta-sec-head is-removed">
            <span>− {{ t('inspector.profiler.removedItemsTitle', { n: filteredRemovedItems.length }) }}</span>
            <span class="delta-sec-sum">
              −{{ formatTokens(filteredRemovedItems.reduce((s, i) => s + i.tokens, 0)) }}
            </span>
          </div>
          <div class="delta-rows">
            <button
              v-for="(item, idx) in filteredRemovedItems"
              :key="itemKey('rem', item, idx)"
              type="button"
              class="delta-item-row is-removed-row"
              :data-context-role="item.role"
              @click="openDeltaItem(filteredRemovedItems, idx)"
            >
              <span class="role-dot" aria-hidden="true" />
              <span class="delta-role">{{ t(`inspector.role.${item.role}`, item.role) }}</span>
              <template v-for="pres in [deltaItemLabel(item)]" :key="item.id">
                <code v-if="pres.codeLabel" class="delta-code">{{ pres.codeLabel }}</code>
                <span v-if="pres.primaryText" class="delta-title">{{ pres.primaryText }}</span>
                <span v-if="pres.secondaryText" class="delta-sub">{{ pres.secondaryText }}</span>
              </template>
              <span class="delta-tokens">−{{ formatTokens(item.tokens) }}</span>
            </button>
          </div>
        </section>

        <div
          v-if="
            normalizedQuery &&
            filteredAddedItems.length === 0 &&
            filteredRemovedItems.length === 0 &&
            (detail.delta.added_items.length > 0 || detail.delta.removed_items.length > 0)
          "
          class="diag-empty"
        >
          <span>{{ t('inspector.noMatches') }}</span>
          <button
            type="button"
            class="reset-filter-btn"
            @click="emit('update:searchQuery', '')"
          >
            {{ t('inspector.clearFilter') }}
          </button>
        </div>

        <div
          v-else-if="
            detail.delta.added_items.length === 0 &&
            detail.delta.removed_items.length === 0 &&
            !detail.delta.system_changed &&
            detail.delta.tools_added.length === 0 &&
            detail.delta.tools_removed.length === 0
          "
          class="diag-empty"
        >
          {{ t('inspector.profiler.noDeltaItems') }}
        </div>
      </template>
    </template>

    <template v-else>
      <div
        v-if="hasResponseMeta || wireFocusOptions.length > 1 || focusedWireValue"
        class="wire-toolbar"
      >
        <SegmentedControl
          v-if="hasResponseMeta"
          v-model="wireSide"
          size="xs"
          :options="wireSideOptions"
        />
        <SegmentedControl
          v-if="wireSide === 'request' && wireFocusOptions.length > 1"
          v-model="wireFocus"
          size="xs"
          :options="wireFocusOptions"
        />
        <button
          v-if="focusedWireValue"
          type="button"
          class="wire-copy-btn"
          @click="copyWireJson"
        >
          <Icon :name="wireCopyState === 'copied' ? 'check' : 'copy'" size="sm" />
          <span>{{ wireCopyState === 'copied' ? t('inspector.copied') : t('inspector.copyJson') }}</span>
        </button>
      </div>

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
      <div v-else class="wire-tree-box">
        <JsonTree
          :value="filteredWireResult.value"
          :force-open="Boolean(normalizedQuery)"
          :search-query="searchQuery"
          root
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.diag-root {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3) max(var(--space-4), var(--pfc-host-h, 0px));
  min-width: 0;
}

.diag-root button:focus,
.diag-root button:focus-visible {
  outline: none;
}

.wire-copy-btn:focus-visible,
.reset-filter-btn:focus-visible,
.compare-reset-btn:focus-visible,
.prev-jump-btn:focus-visible,
.delta-item-row:focus-visible {
  box-shadow: var(--p-focus-ring);
}

.diag-card {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  padding: var(--space-3);
}

.delta-compare-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: var(--space-1-5) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
}

.compare-pickers {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  min-width: 0;
  flex: 1 1 auto;
}

.compare-field-label {
  font-size: 11px;
  color: var(--color-text-muted);
  font-weight: var(--weight-medium);
}

.compare-select {
  width: auto;
  min-width: 0;
  max-width: 184px;
  flex: 0 1 auto;
  height: 24px;
}

.compare-select :deep(.ui-select__trigger) {
  padding: 0 var(--space-2);
  border-radius: var(--radius-xs);
  border-color: var(--color-line);
  background: var(--color-bg);
  font-size: 11.5px;
  font-weight: var(--weight-medium);
}

.compare-arrow {
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: 11px;
}

.compare-reset-btn {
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

.compare-reset-btn:hover {
  opacity: 0.88;
}

.compare-hint {
  flex: none;
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.equation-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.equation-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.prev-jump-btn {
  padding: var(--space-05) var(--space-2);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: 11px;
  font-family: var(--font-ui);
  cursor: pointer;
}

.prev-jump-btn:hover {
  color: var(--color-text);
  border-color: var(--color-line-strong);
}

.equation-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-1-5);
}

.equation-grid.is-three {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.eq-cell {
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
  padding: var(--space-1-5) var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-fill-1);
}

.eq-label {
  font-size: 10.5px;
  color: var(--color-text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.eq-val {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.eq-val.is-strong {
  font-weight: var(--weight-section-label);
}

.eq-val.is-neg {
  color: var(--color-success);
}

.eq-val.is-pos {
  color: var(--color-accent);
}

.cache-break-card {
  background: var(--color-warning-soft);
  border-color: var(--color-warning-bd);
  padding: var(--space-2) var(--space-3);
}

.cb-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.cb-icon {
  flex: none;
  color: var(--color-warning);
}

.cb-reason {
  font-weight: var(--weight-regular);
  font-size: 11px;
  color: var(--color-text-muted);
}

.schema-diff-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}

.schema-diff-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  font-size: 11px;
}

.diff-label {
  color: var(--color-text-muted);
}

.diff-chip {
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-xs);
  font-family: var(--font-ui);
  font-size: 11px;
}

.diff-chip.is-added {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.diff-chip.is-removed {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.delta-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}

.delta-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.delta-sec-head.is-added {
  color: var(--color-text);
}

.delta-sec-head.is-removed {
  color: var(--color-success);
}

.delta-sec-sum {
  font-family: var(--font-ui);
}

.delta-rows {
  display: flex;
  flex-direction: column;
  gap: 1px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  padding: var(--space-1);
  background: var(--color-bg);
}

.delta-item-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-height: 28px;
  padding: var(--space-1) var(--space-2);
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-xs);
  cursor: pointer;
  text-align: left;
  min-width: 0;
}

.delta-item-row:hover {
  background: var(--color-hover);
}

.is-removed-row .delta-title {
  color: var(--color-text-muted);
}

.role-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--radius-context-segment);
  background: var(--context-color, var(--color-text-faint));
}

.delta-role {
  flex: none;
  font-size: 11px;
  color: var(--color-text-faint);
}

.delta-code {
  flex: none;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--color-text);
}

.delta-title,
.delta-sub {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.delta-sub {
  color: var(--color-text-muted);
  font-size: 11px;
}

.delta-tokens {
  margin-left: auto;
  flex: none;
  font-family: var(--font-ui);
  font-size: 11px;
  color: var(--color-text-muted);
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
  height: 24px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 11px;
  cursor: pointer;
}

.reset-filter-btn:hover {
  background: var(--color-fill-1);
}

.wire-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex-wrap: wrap;
}

.wire-copy-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 24px;
  padding: 0 var(--space-2);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  color: var(--color-text-muted);
  font-size: 11px;
  font-family: var(--font-ui);
  cursor: pointer;
}

.wire-copy-btn:hover {
  color: var(--color-text);
  background: var(--color-hover);
}

.wire-tree-box {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  padding: var(--space-2);
  overflow-x: auto;
}
</style>
