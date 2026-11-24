<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, SegmentedControl, Select, Spinner } from '@moonshot-ai/app-ui';
import { basename, copyTextToClipboard, formatTokenEstimate, formatTokens } from '@moonshot-ai/app-core/lib';
import type {
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextLifecycleEvent,
  SessionContextProfilerItem,
} from '@moonshot-ai/app-core/api';
import JsonTree from './JsonTree.vue';
import {
  formatDurationMs,
  formatSignedTokens,
  localizeLifecycleEvent,
  presentProfilerItem,
  type InspectableEntity,
  type PresentedProfilerItem,
} from './contextProfilerHelpers';

const props = defineProps<{
  tab: 'delta' | 'events' | 'files' | 'wire';
  detail: SessionContextExchangeDetail;
  events: SessionContextLifecycleEvent[];
  exchanges?: SessionContextExchangeSummary[];
  compareBaseId?: string | null;
  isCustomCompare?: boolean;
  compareLoading?: boolean;
}>();

const emit = defineEmits<{
  jumpExchange: [exchangeId: string];
  inspect: [entities: InspectableEntity[], index: number];
  selectComparePair: [baseId: string | null, targetId: string];
  resetCompareBase: [];
}>();

const { t } = useI18n();

const eventFilter = ref<'all' | 'compaction' | 'injection' | 'skill' | 'tools_model' | 'cache_retry'>('all');
const wireSide = ref<'request' | 'response'>('request');
const wireFocus = ref<'all' | 'params' | 'messages' | 'tools'>('all');
const wireCopyState = ref<'idle' | 'copied'>('idle');
let copyTimer: ReturnType<typeof setTimeout> | undefined;

function openDeltaItem(items: readonly SessionContextProfilerItem[], idx: number): void {
  const entities: InspectableEntity[] = items.map((item) => ({ kind: 'item', item }));
  emit('inspect', entities, idx);
}

function deltaItemLabel(item: SessionContextProfilerItem): PresentedProfilerItem {
  return presentProfilerItem(item, (key, params) =>
    typeof params === 'string' ? t(key, params) : t(key, params ?? {}),
  );
}

function localizedEvent(ev: SessionContextLifecycleEvent): { title: string; detail?: string } {
  return localizeLifecycleEvent(ev, (key, params) =>
    typeof params === 'string' ? t(key, params) : t(key, params ?? {}),
  );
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

const NONE_COMPARE_VALUE = '__none__';

function formatCompareOptionLabel(ex: SessionContextExchangeSummary): string {
  if (ex.kind === 'next') return `${t('inspector.profiler.nextPreviewShort')} · ${formatTokens(ex.tokens.input)}`;
  const seq = ex.seq ?? 1;
  const tag =
    ex.turn_id !== undefined && ex.step !== undefined
      ? `#${seq} · ${t('inspector.profiler.requestTurnStep', { turn: ex.turn_id, step: ex.step })}`
      : `#${seq}`;
  return `${tag} · ${formatTokens(ex.tokens.input)}`;
}

const exchangeList = computed(() => props.exchanges ?? []);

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

const eventFilterOptions = computed(() => [
  { value: 'all', label: t('inspector.profiler.eventAll') },
  { value: 'compaction', label: t('inspector.profiler.eventCompaction') },
  { value: 'injection', label: t('inspector.profiler.eventInjection') },
  { value: 'skill', label: t('inspector.profiler.eventSkill') },
  { value: 'tools_model', label: t('inspector.profiler.eventToolsModel') },
  { value: 'cache_retry', label: t('inspector.profiler.eventCacheRetry') },
]);

const filteredEvents = computed(() => {
  const f = eventFilter.value;
  if (f === 'all') return props.events;
  return props.events.filter((ev) => {
    if (f === 'compaction') return ev.kind === 'compaction';
    if (f === 'injection') return ev.kind === 'injection';
    if (f === 'skill') return ev.kind === 'skill';
    if (f === 'tools_model') return ev.kind === 'tools_changed' || ev.kind === 'model_switched';
    return ev.kind === 'cache_break' || ev.kind === 'retry_or_recovery';
  });
});

function eventBadgeVariant(kind: SessionContextLifecycleEvent['kind']): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (kind === 'compaction') return 'success';
  if (kind === 'cache_break') return 'warning';
  if (kind === 'retry_or_recovery') return 'danger';
  if (kind === 'skill') return 'info';
  return 'neutral';
}

const maxFileTokens = computed(() =>
  Math.max(1, ...props.detail.files.map((f) => f.tokens)),
);

function dirPrefix(filePath: string): string {
  const base = basename(filePath);
  if (filePath.length <= base.length) return '';
  return filePath.slice(0, filePath.length - base.length);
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

async function copyWireJson(): Promise<void> {
  const target = focusedWireValue.value;
  if (!target) return;
  const ok = await copyTextToClipboard(JSON.stringify(target, null, 2));
  if (!ok) return;
  wireCopyState.value = 'copied';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    wireCopyState.value = 'idle';
  }, 1500);
}

function itemKey(prefix: string, item: SessionContextProfilerItem, idx: number): string {
  return `${prefix}-${item.id}-${idx}`;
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

        <section v-if="baselineConversationItems.length > 0" class="delta-section">
          <div class="delta-sec-head is-added">
            <span>{{ t('inspector.profiler.initialItemsTitle', { n: baselineConversationItems.length }) }}</span>
            <span class="delta-sec-sum">
              +{{ formatTokens(baselineMessagesTokens) }}
            </span>
          </div>
          <div class="delta-rows">
            <button
              v-for="(item, idx) in baselineConversationItems"
              :key="itemKey('init', item, idx)"
              type="button"
              class="delta-item-row"
              :data-context-role="item.role"
              @click="openDeltaItem(baselineConversationItems, idx)"
            >
              <span class="role-dot" />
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
            <span>
              {{
                t('inspector.profiler.cacheBreakSummary', {
                  prev: formatTokens(detail.exchange.cache_break.prev_cache_read),
                  curr: formatTokens(detail.exchange.cache_break.curr_cache_read),
                })
              }}
            </span>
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

        <section v-if="detail.delta.added_items.length > 0" class="delta-section">
          <div class="delta-sec-head is-added">
            <span>+ {{ t('inspector.profiler.addedItemsTitle', { n: detail.delta.added_items.length }) }}</span>
            <span class="delta-sec-sum">
              +{{ formatTokens(detail.delta.added_items.reduce((s, i) => s + i.tokens, 0)) }}
            </span>
          </div>
          <div class="delta-rows">
            <button
              v-for="(item, idx) in detail.delta.added_items"
              :key="itemKey('add', item, idx)"
              type="button"
              class="delta-item-row"
              :data-context-role="item.role"
              @click="openDeltaItem(detail.delta.added_items, idx)"
            >
              <span class="role-dot" />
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

        <section v-if="detail.delta.removed_items.length > 0" class="delta-section">
          <div class="delta-sec-head is-removed">
            <span>− {{ t('inspector.profiler.removedItemsTitle', { n: detail.delta.removed_items.length }) }}</span>
            <span class="delta-sec-sum">
              −{{ formatTokens(detail.delta.removed_items.reduce((s, i) => s + i.tokens, 0)) }}
            </span>
          </div>
          <div class="delta-rows">
            <button
              v-for="(item, idx) in detail.delta.removed_items"
              :key="itemKey('rem', item, idx)"
              type="button"
              class="delta-item-row is-removed-row"
              :data-context-role="item.role"
              @click="openDeltaItem(detail.delta.removed_items, idx)"
            >
              <span class="role-dot" />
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

    <template v-else-if="tab === 'events'">
      <div v-if="events.length >= 4" class="events-toolbar">
        <SegmentedControl v-model="eventFilter" size="xs" :options="eventFilterOptions" />
      </div>

      <div v-if="filteredEvents.length === 0" class="diag-empty">
        {{ t('inspector.profiler.noEvents') }}
      </div>

      <div v-else class="event-list">
        <button
          v-for="ev in filteredEvents"
          :key="ev.id"
          type="button"
          class="event-card"
          :class="{ 'is-current': ev.exchange_id === detail.exchange.id }"
          @click="emit('jumpExchange', ev.exchange_id)"
        >
          <template v-for="loc in [localizedEvent(ev)]" :key="ev.id">
            <div class="event-top">
              <Badge size="sm" :variant="eventBadgeVariant(ev.kind)">
                {{ loc.title }}
              </Badge>
              <span v-if="ev.seq !== undefined" class="event-seq">#{{ ev.seq }}</span>
              <span
                v-if="ev.tokens_delta !== undefined && ev.tokens_delta !== 0"
                class="event-delta"
                :class="{ 'is-neg': ev.tokens_delta < 0 }"
              >
                {{ formatSignedTokens(ev.tokens_delta) }}
              </span>
            </div>
            <div v-if="loc.detail" class="event-detail">{{ loc.detail }}</div>
          </template>
        </button>
      </div>
    </template>

    <template v-else-if="tab === 'files'">
      <div v-if="detail.files.length === 0 && detail.commands.length === 0" class="diag-empty">
        {{ t('inspector.profiler.noFilesOrCommands') }}
      </div>

      <section v-if="detail.files.length > 0" class="leaderboard-sec">
        <div class="sec-caption">{{ t('inspector.profiler.filesTitle', { n: detail.files.length }) }}</div>
        <div class="file-list">
          <div v-for="file in detail.files" :key="file.path" class="file-row">
            <div class="file-main">
              <div class="file-name-line">
                <span class="file-base">{{ basename(file.path) }}</span>
                <span v-if="dirPrefix(file.path)" class="file-dir">{{ dirPrefix(file.path) }}</span>
              </div>
              <div class="file-ops">
                <span v-if="file.read_count > 0" class="op-tag">{{ t('inspector.profiler.opRead', { n: file.read_count }) }}</span>
                <span v-if="file.write_count > 0" class="op-tag is-write">{{ t('inspector.profiler.opWrite', { n: file.write_count }) }}</span>
                <span v-if="file.search_count > 0" class="op-tag">{{ t('inspector.profiler.opSearch', { n: file.search_count }) }}</span>
                <span class="file-tok">{{ formatTokenEstimate(file.tokens) }}</span>
              </div>
            </div>
            <div class="file-bar-track">
              <div
                class="file-bar-fill"
                :style="{ width: `${Math.max(4, Math.round((file.tokens / maxFileTokens) * 100))}%` }"
              />
            </div>
          </div>
        </div>
      </section>

      <section v-if="detail.commands.length > 0" class="leaderboard-sec">
        <div class="sec-caption">{{ t('inspector.profiler.commandsTitle', { n: detail.commands.length }) }}</div>
        <div class="cmd-list">
          <button
            v-for="(cmd, idx) in detail.commands"
            :key="`${cmd.exchange_id}-${idx}`"
            type="button"
            class="cmd-row"
            @click="emit('jumpExchange', cmd.exchange_id)"
          >
            <code class="cmd-text">{{ cmd.command }}</code>
            <div class="cmd-meta">
              <Badge v-if="cmd.is_error" size="sm" variant="danger">
                {{ t('inspector.profiler.statusError') }}
              </Badge>
              <span v-if="cmd.duration_ms !== undefined" class="cmd-dur">{{ formatDurationMs(cmd.duration_ms) }}</span>
              <span v-if="cmd.seq !== undefined" class="cmd-seq">#{{ cmd.seq }}</span>
              <span class="cmd-tok">{{ formatTokenEstimate(cmd.tokens) }}</span>
            </div>
          </button>
        </div>
      </section>
    </template>

    <template v-else-if="tab === 'wire'">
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
          v-else-if="wireFocusOptions.length > 1"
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

      <div v-if="hasResponseMeta && wireSide === 'request' && wireFocusOptions.length > 1" class="wire-subbar">
        <SegmentedControl v-model="wireFocus" size="xs" :options="wireFocusOptions" />
      </div>

      <div v-if="!focusedWireValue" class="diag-empty">
        {{
          wireSide === 'request'
            ? t('inspector.profiler.wireNoBody')
            : t('inspector.profiler.wireNoResponse')
        }}
      </div>
      <div v-else class="wire-tree-box">
        <JsonTree :value="focusedWireValue" root />
      </div>
    </template>
  </div>
</template>

<style scoped>
.diag-root {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-3) max(var(--space-4), var(--pfc-host-h, 0px));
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
  padding: var(--space-2) var(--space-2-5);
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
  max-width: 176px;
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
  font-variant-numeric: tabular-nums;
}

.compare-arrow {
  color: var(--color-text-faint);
  font-family: var(--font-mono);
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
  font-variant-numeric: tabular-nums;
}

.eq-label {
  font-size: 10.5px;
  color: var(--color-text-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.eq-val {
  font-family: var(--font-mono);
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
  font-family: var(--font-mono);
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
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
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
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.diag-empty {
  padding: var(--space-6) var(--space-3);
  text-align: center;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.events-toolbar {
  display: flex;
  align-items: center;
}

.event-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.event-card {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.event-card:hover {
  background: var(--color-hover);
}

.event-card.is-current {
  border-color: var(--color-accent-bd);
  background: color-mix(in srgb, var(--color-accent-soft) 35%, var(--color-bg));
}

.event-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.event-seq {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-faint);
}

.event-delta {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.event-delta.is-neg {
  color: var(--color-success);
}

.event-detail {
  font-size: 11.5px;
  color: var(--color-text-muted);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.leaderboard-sec {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.sec-caption {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.file-list,
.cmd-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}

.file-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  padding: var(--space-2) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
}

.file-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-width: 0;
}

.file-name-line {
  display: flex;
  align-items: baseline;
  gap: var(--space-1-5);
  min-width: 0;
  flex: 1;
}

.file-base {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: var(--weight-medium);
  color: var(--color-text);
  white-space: nowrap;
}

.file-dir {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-ops {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  font-variant-numeric: tabular-nums;
}

.op-tag {
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-xs);
  background: var(--color-fill-2);
  color: var(--color-text-muted);
  font-size: 10px;
}

.op-tag.is-write {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.file-tok,
.cmd-tok {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text);
}

.file-bar-track {
  height: 3px;
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  overflow: hidden;
}

.file-bar-fill {
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--color-accent);
}

.cmd-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.cmd-row:hover {
  background: var(--color-hover);
}

.cmd-text {
  flex: 1;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cmd-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  font-variant-numeric: tabular-nums;
}

.cmd-dur,
.cmd-seq {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.wire-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.wire-subbar {
  display: flex;
  align-items: center;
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
