<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, SegmentedControl } from '@moonshot-ai/app-ui';
import {
  formatTokenEstimate,
  formatTokens,
  modelDisplayName,
} from '@moonshot-ai/app-core/lib';
import type {
  AppModel,
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextGroup,
  SessionContextItemSegment,
  SessionContextProfilerItem,
  SessionContextToolAuditItem,
  SessionContextToolsAuditSummary,
} from '@moonshot-ai/app-core/api';
import {
  formatSignedTokens,
  presentProfilerItem,
  type InspectableEntity,
  type PresentedProfilerItem,
} from './contextProfilerHelpers';

const props = defineProps<{
  items: SessionContextProfilerItem[];
  roleSummaries?: readonly SessionContextGroup[];
  toolsAudit: SessionContextToolsAuditSummary;
  tools: SessionContextToolAuditItem[];
  delta?: SessionContextExchangeDetail['delta'];
  cacheBreak?: SessionContextExchangeSummary['cache_break'];
  isCompacted?: boolean;
  models?: readonly AppModel[];
  showCallCounts?: boolean;
  totalInputTokens: number;
  windowMax?: number;
  selectedRoles: readonly string[];
  searchQuery: string;
}>();

const emit = defineEmits<{
  'update:selectedRoles': [roles: string[]];
  'update:searchQuery': [val: string];
  inspect: [entities: InspectableEntity[], index: number];
}>();

const { t } = useI18n();
const seqToolsOpen = ref(false);
const showRemovedInline = ref(false);

const toolSort = ref<'size' | 'calls' | 'name'>('size');
const toolSource = ref<'all' | 'mcp' | 'builtin' | 'user'>('all');
const assistantFilter = ref<'all' | SessionContextItemSegment>('all');

const normalizedQuery = computed(() => props.searchQuery.trim().toLowerCase());

const isOnlyDefinition = computed(
  () => props.selectedRoles.length === 1 && props.selectedRoles[0] === 'definition',
);

const isOnlySystem = computed(
  () => props.selectedRoles.length === 1 && props.selectedRoles[0] === 'system',
);

const isOnlyAssistant = computed(
  () => props.selectedRoles.length === 1 && props.selectedRoles[0] === 'assistant',
);

function includesRole(role: string): boolean {
  return props.selectedRoles.length === 0 || props.selectedRoles.includes(role);
}

function resolveModelLabel(rawModel: string | undefined): string | undefined {
  if (!rawModel) return undefined;
  return modelDisplayName(rawModel, props.models) ?? rawModel;
}

const distinctAssistantModels = computed(() => {
  const set = new Set<string>();
  for (const item of props.items) {
    if (item.role !== 'assistant') continue;
    const label = resolveModelLabel(item.model);
    if (label) set.add(label);
  }
  return set;
});

function matchesItem(item: SessionContextProfilerItem, q: string): boolean {
  if (!q) return true;
  if (item.title.toLowerCase().includes(q)) return true;
  if (item.subtitle?.toLowerCase().includes(q)) return true;
  if (item.preview.toLowerCase().includes(q)) return true;
  if (item.name?.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.tool_name.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.file_path?.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.command?.toLowerCase().includes(q)) return true;
  const modelLabel = resolveModelLabel(item.model);
  if (modelLabel?.toLowerCase().includes(q)) return true;
  if (item.parts.some((p) => p.name?.toLowerCase().includes(q) || p.text?.toLowerCase().includes(q))) {
    return true;
  }
  return false;
}

function matchesTool(tool: SessionContextToolAuditItem, q: string): boolean {
  if (!q) return true;
  return (
    tool.name.toLowerCase().includes(q) ||
    tool.description.toLowerCase().includes(q)
  );
}

const systemDeltaTokens = computed(() => {
  const sc = props.delta?.system_changed;
  if (!sc) return 0;
  return sc.after_tokens - sc.before_tokens;
});

const cacheBreakSummaryText = computed(() => {
  const cb = props.cacheBreak;
  if (!cb) return '';
  const prevTotal = props.delta?.previous_input_tokens ?? 0;
  const currTotal = props.totalInputTokens;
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

const addedToolNames = computed(
  () => new Set((props.delta?.tools_added ?? []).map((entry) => entry.name)),
);

const filteredTools = computed<SessionContextToolAuditItem[]>(() => {
  const q = normalizedQuery.value;
  const list = props.tools.filter((tl) => {
    if (toolSource.value !== 'all' && tl.source !== toolSource.value) return false;
    return matchesTool(tl, q);
  });
  if (toolSort.value === 'calls') {
    return list.toSorted((a, b) => b.call_count - a.call_count || b.tokens - a.tokens);
  }
  if (toolSort.value === 'name') {
    return list.toSorted((a, b) => a.name.localeCompare(b.name));
  }
  return list.toSorted((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
});

const allSystemItems = computed(() => props.items.filter((it) => it.role === 'system'));

const hasGlobalToolsSlot = computed(
  () =>
    (props.roleSummaries?.some((g) => g.role === 'definition' && g.count > 0) ?? false) ||
    props.toolsAudit.total_count > 0 ||
    props.tools.length > 0,
);

const toolsSequenceIndex = computed(() => allSystemItems.value.length + 1);

const systemItems = computed(() =>
  allSystemItems.value.filter((it) => matchesItem(it, normalizedQuery.value)),
);

const visibleSystemItems = computed(() => (includesRole('system') ? systemItems.value : []));

const rawSequenceStreamItems = computed(() =>
  props.items.filter((it) => it.role !== 'system' && (props.tools.length > 0 || it.role !== 'definition')),
);

const sequenceIndexById = computed(() => {
  const map = new Map<string, number>();
  allSystemItems.value.forEach((it, idx) => {
    map.set(it.id, idx + 1);
  });
  const streamOffset = allSystemItems.value.length + (hasGlobalToolsSlot.value ? 1 : 0);
  rawSequenceStreamItems.value.forEach((it, idx) => {
    map.set(it.id, streamOffset + idx + 1);
  });
  return map;
});

const visibleStreamItems = computed(() =>
  rawSequenceStreamItems.value.filter(
    (it) => includesRole(it.role) && matchesItem(it, normalizedQuery.value),
  ),
);

const sequenceToolsSummary = computed(() => {
  if (!includesRole('definition')) return null;
  const q = normalizedQuery.value;
  const matching = props.tools.filter((tl) => matchesTool(tl, q));
  const summaryGroup = !q ? props.roleSummaries?.find((g) => g.role === 'definition') : undefined;
  const count = !q
    ? (summaryGroup?.count ?? (props.toolsAudit.total_count || matching.length))
    : matching.length;
  const tokens = !q
    ? (summaryGroup?.tokens ?? (props.toolsAudit.total_tokens || matching.reduce((s, tl) => s + tl.tokens, 0)))
    : matching.reduce((s, tl) => s + tl.tokens, 0);
  if (count === 0 && matching.length === 0) return null;
  const countLabel = t('inspector.profiler.itemsUnit', { n: count });
  const mcpCount = !q
    ? props.toolsAudit.mcp_count
    : matching.filter((tl) => tl.source === 'mcp').length;
  const summaryText =
    mcpCount > 0
      ? `${countLabel} · ${t('inspector.profiler.sourceMcp')} ${mcpCount}`
      : countLabel;
  return {
    count,
    tokens,
    summaryText,
    hasExpandableTools: matching.length > 0,
  };
});

const isToolsDrawerOpen = computed(
  () => (seqToolsOpen.value || Boolean(normalizedQuery.value)) && filteredTools.value.length > 0,
);

const singleAssistantItems = computed(() => {
  if (!isOnlyAssistant.value) return [];
  const q = normalizedQuery.value;
  let list = props.items.filter((it) => it.role === 'assistant' && matchesItem(it, q));
  if (assistantFilter.value !== 'all') {
    list = list.filter((it) => it.segment === assistantFilter.value);
  }
  return list;
});

const assistantFilterOptions = computed(() => {
  const allAsst = props.items.filter((it) => it.role === 'assistant');
  const present = new Set(allAsst.map((it) => it.segment).filter(Boolean));
  if (present.size <= 1) return [];
  const opts: { value: string; label: string }[] = [{ value: 'all', label: t('inspector.all') }];
  if (present.has('thinking')) opts.push({ value: 'thinking', label: t('inspector.segment.thinking') });
  if (present.has('tool_call')) opts.push({ value: 'tool_call', label: t('inspector.segment.tool_call') });
  if (present.has('reply')) opts.push({ value: 'reply', label: t('inspector.segment.reply') });
  return opts;
});

const hasCompactionFold = computed(() =>
  Boolean(
    props.isCompacted &&
      props.delta &&
      props.delta.removed_items.length > 0 &&
      !isOnlySystem.value &&
      !isOnlyDefinition.value &&
      !isOnlyAssistant.value,
  ),
);

const compactionAnchorItemId = computed<string | null>(() => {
  if (!hasCompactionFold.value) return null;
  return (
    visibleStreamItems.value.find((it) => it.role === 'compaction')?.id ??
    visibleStreamItems.value[0]?.id ??
    null
  );
});

const deltaRemovedItems = computed(() => {
  const base = props.delta?.removed_items ?? [];
  const q = normalizedQuery.value;
  return base.filter((it) => includesRole(it.role) && matchesItem(it, q));
});

const hasActiveFilters = computed(
  () => props.selectedRoles.length > 0 || Boolean(normalizedQuery.value),
);

function resetAllFilters(): void {
  if (props.searchQuery) emit('update:searchQuery', '');
  if (props.selectedRoles.length > 0) emit('update:selectedRoles', []);
}

const hasMcpTools = computed(() => props.tools.some((tl) => tl.source === 'mcp'));
const hasUserTools = computed(() => props.tools.some((tl) => tl.source === 'user'));
const hasCallCounts = computed(() => Boolean(props.showCallCounts) || props.tools.some((tl) => tl.call_count > 0));

const toolSortOptions = computed(() => [
  { value: 'size', label: t('inspector.profiler.sortSize') },
  ...(hasCallCounts.value ? [{ value: 'calls', label: t('inspector.profiler.sortCalls') }] : []),
  { value: 'name', label: t('inspector.profiler.sortName') },
]);

const toolSourceOptions = computed(() => {
  const opts = [
    { value: 'all', label: t('inspector.profiler.sourceAll') },
    { value: 'builtin', label: t('inspector.profiler.sourceBuiltin') },
  ];
  if (hasMcpTools.value) opts.push({ value: 'mcp', label: t('inspector.profiler.sourceMcp') });
  if (hasUserTools.value) opts.push({ value: 'user', label: t('inspector.profiler.sourceUser') });
  return opts;
});

function systemRowPreview(sysItem: SessionContextProfilerItem): string {
  if (sysItem.parts.length > 1) {
    const names = sysItem.parts
      .map((p) => p.name?.trim())
      .filter((name): name is string => Boolean(name));
    if (names.length > 0) return names.join(' · ');
  }
  return sysItem.preview || t('inspector.promptText');
}

function shouldShowSequenceModel(list: readonly SessionContextProfilerItem[], idx: number): string | undefined {
  const item = list[idx];
  if (!item || item.role !== 'assistant') return undefined;
  const model = resolveModelLabel(item.model);
  if (!model) return undefined;

  if (item.segment === 'reply' || !item.segment) {
    return model;
  }

  let prevAssistantModel: string | undefined;
  for (let i = idx - 1; i >= 0; i--) {
    const prev = list[i]!;
    if (prev.role === 'assistant') {
      prevAssistantModel = resolveModelLabel(prev.model);
      break;
    }
  }
  if (prevAssistantModel && prevAssistantModel !== model) {
    return model;
  }

  const hasAnyReply = list.some((it) => it.role === 'assistant' && (it.segment === 'reply' || !it.segment));
  if (hasAnyReply) return undefined;

  for (let i = idx + 1; i < list.length; i++) {
    if (list[i]!.role === 'assistant') return undefined;
  }
  return model;
}

function shouldShowCategoryModel(item: SessionContextProfilerItem): string | undefined {
  if (item.role !== 'assistant') return undefined;
  const model = resolveModelLabel(item.model);
  if (!model) return undefined;
  if (item.segment === 'reply' || !item.segment) return model;
  if (distinctAssistantModels.value.size > 1) return model;
  return undefined;
}

function sequenceKindLabel(item: SessionContextProfilerItem): string {
  if (item.role === 'assistant') {
    if (item.segment === 'thinking') return t('inspector.segment.thinking');
    if (item.segment === 'tool_call') return t('inspector.segment.tool_call');
    return t('inspector.segment.reply');
  }
  if (item.role === 'user') return t('inspector.role.user');
  if (item.role === 'tool') return t('inspector.role.tool');
  if (item.role === 'reminder') return t('inspector.role.reminder');
  if (item.role === 'skill') return t('inspector.role.skill');
  if (item.role === 'compaction') return t('inspector.role.compaction');
  if (item.role === 'system') return t('inspector.role.system');
  if (item.role === 'definition') return t('inspector.role.definition');
  return t(`inspector.role.${item.role}`, item.role);
}

function openItemFromList(list: readonly SessionContextProfilerItem[], idx: number): void {
  const entities: InspectableEntity[] = list.map((it) => ({ kind: 'item', item: it }));
  emit('inspect', entities, idx);
}

function openSequenceItem(item: SessionContextProfilerItem): void {
  const all = [...visibleSystemItems.value, ...visibleStreamItems.value];
  const entities: InspectableEntity[] = all.map((it) => ({ kind: 'item', item: it }));
  const idx = all.findIndex((it) => it.id === item.id);
  emit('inspect', entities, Math.max(0, idx));
}

function openSystemPart(item: SessionContextProfilerItem, partIdx: number): void {
  const entities: InspectableEntity[] = item.parts.map((_, idx) => ({
    kind: 'item',
    item,
    partIndex: idx,
  }));
  emit('inspect', entities, partIdx);
}

function openToolDetail(idx: number): void {
  const list = filteredTools.value;
  const entities: InspectableEntity[] = list.map((tl) => ({ kind: 'tool', tool: tl }));
  emit('inspect', entities, idx);
}

function sourceLabel(source: SessionContextToolAuditItem['source']): string {
  if (source === 'mcp') return t('inspector.profiler.sourceMcp');
  if (source === 'user') return t('inspector.profiler.sourceUser');
  return t('inspector.profiler.sourceBuiltin');
}

function rowPresentation(item: SessionContextProfilerItem): PresentedProfilerItem {
  return presentProfilerItem(item, (key, params) =>
    typeof params === 'string' ? t(key, params) : t(key, params ?? {}),
  );
}

function formatSeqNum(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function itemKey(prefix: string, item: SessionContextProfilerItem, idx: number): string {
  return `${prefix}-${item.id}-${idx}`;
}
</script>

<template>
  <div class="browser-root">
    <div v-if="cacheBreak" class="anomaly-bar is-warn">
      <Icon name="warning" size="sm" class="anomaly-icon" />
      <span>{{ cacheBreakSummaryText }}</span>
      <span class="anomaly-muted">
        · {{ t(`inspector.profiler.cacheBreakReason.${cacheBreak.reason}`) }}
      </span>
    </div>

    <template v-if="isOnlyDefinition">
      <div v-if="filteredTools.length === 0" class="browser-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div v-else class="category-card" data-context-role="definition">
        <div v-if="filteredTools.length >= 6 || toolSourceOptions.length > 2" class="sub-toolbar is-standalone">
          <SegmentedControl
            v-if="toolSourceOptions.length > 2"
            v-model="toolSource"
            size="xs"
            :options="toolSourceOptions"
          />
          <SegmentedControl
            v-if="filteredTools.length >= 6"
            v-model="toolSort"
            size="xs"
            class="sub-toolbar-right"
            :options="toolSortOptions"
          />
        </div>
        <div class="item-rows is-padded">
          <button
            v-for="(tool, tIdx) in filteredTools"
            :key="tool.name"
            type="button"
            class="item-row tool-row"
            :class="{ 'is-unused': hasCallCounts && tool.call_count === 0 }"
            @click="openToolDetail(tIdx)"
          >
            <code class="tool-name">{{ tool.name }}</code>
            <code v-if="addedToolNames.has(tool.name)" class="diff-chip is-added">+</code>
            <span class="source-pill" :data-source="tool.source">{{ sourceLabel(tool.source) }}</span>
            <span
              v-if="hasCallCounts"
              class="call-pill"
              :class="{ 'is-active': tool.call_count > 0 }"
            >
              {{ t('inspector.profiler.callCount', { n: tool.call_count }) }}
            </span>
            <span class="row-tokens">{{ formatTokenEstimate(tool.tokens) }}</span>
          </button>
        </div>
      </div>
    </template>

    <template v-else-if="isOnlySystem">
      <div v-if="systemItems.length === 0" class="browser-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div
        v-else-if="systemItems.length === 1 && systemItems[0]!.parts.length > 1"
        class="seq-card"
        data-context-role="system"
      >
        <button
          v-for="(part, pIdx) in systemItems[0]!.parts"
          :key="pIdx"
          type="button"
          class="seq-row"
          data-context-role="system"
          @click="openSystemPart(systemItems[0]!, pIdx)"
        >
          <span class="seq-index">{{ formatSeqNum(pIdx + 1) }}</span>
          <span class="item-primary">{{ part.name || t('inspector.promptText') }}</span>
          <span v-if="part.tokens !== undefined" class="row-tokens">
            {{ formatTokenEstimate(part.tokens) }}
          </span>
        </button>
      </div>
      <div v-else class="seq-card" data-context-role="system">
        <button
          v-for="(sysItem, sIdx) in systemItems"
          :key="sysItem.id"
          type="button"
          class="seq-row"
          data-context-role="system"
          @click="openItemFromList(systemItems, sIdx)"
        >
          <span class="seq-kind">{{ t('inspector.role.system') }}</span>
          <span class="item-primary">{{ sysItem.preview || t('inspector.promptText') }}</span>
          <span class="row-tokens">{{ formatTokenEstimate(sysItem.tokens) }}</span>
        </button>
      </div>
    </template>

    <template v-else-if="isOnlyAssistant">
      <div v-if="assistantFilterOptions.length > 0" class="sub-toolbar">
        <SegmentedControl
          v-model="assistantFilter"
          size="xs"
          :options="assistantFilterOptions"
        />
      </div>

      <div v-if="singleAssistantItems.length === 0" class="browser-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div v-else class="seq-card" data-context-role="assistant">
        <button
          v-for="(item, idx) in singleAssistantItems"
          :key="item.id"
          type="button"
          class="seq-row item-row"
          data-context-role="assistant"
          @click="openItemFromList(singleAssistantItems, idx)"
        >
          <span v-if="sequenceIndexById.get(item.id)" class="seq-index">
            {{ formatSeqNum(sequenceIndexById.get(item.id)!) }}
          </span>
          <span v-if="item.segment === 'thinking'" class="seg-tag">
            {{ t('inspector.segment.thinking') }}
          </span>
          <template v-for="pres in [rowPresentation(item)]" :key="item.id">
            <code v-if="pres.codeLabel" class="item-code">{{ pres.codeLabel }}</code>
            <span
              v-if="pres.primaryText"
              class="item-primary"
              :class="{ 'is-thinking': item.segment === 'thinking' }"
            >{{ pres.primaryText }}</span>
            <span v-if="pres.secondaryText" class="item-sub">{{ pres.secondaryText }}</span>
          </template>

          <span class="item-right">
            <Badge v-if="item.is_error" size="sm" variant="danger">
              {{ t('inspector.profiler.statusError') }}
            </Badge>
            <template v-for="catModel in [shouldShowCategoryModel(item)]" :key="item.id">
              <span v-if="catModel" class="row-model">{{ catModel }}</span>
            </template>
            <span class="row-tokens">{{ formatTokenEstimate(item.tokens) }}</span>
          </span>
        </button>
      </div>
    </template>

    <template v-else>
      <div
        v-if="
          visibleSystemItems.length === 0 &&
          !sequenceToolsSummary &&
          visibleStreamItems.length === 0 &&
          !hasCompactionFold
        "
        class="browser-empty"
      >
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>

      <div v-else class="seq-card">
        <button
          v-for="sysItem in visibleSystemItems"
          :key="sysItem.id"
          type="button"
          class="seq-row item-row"
          data-context-role="system"
          @click="openSequenceItem(sysItem)"
        >
          <span class="seq-index">{{ formatSeqNum(sequenceIndexById.get(sysItem.id) ?? 1) }}</span>
          <span class="seq-kind">{{ t('inspector.role.system') }}</span>
          <span class="item-primary">{{ systemRowPreview(sysItem) }}</span>
          <span class="item-right">
            <code
              v-if="delta?.system_changed"
              class="diff-chip"
              :class="systemDeltaTokens >= 0 ? 'is-added' : 'is-removed'"
            >
              {{ formatSignedTokens(systemDeltaTokens) }}
            </code>
            <span v-if="sysItem.parts.length > 1" class="line-pill">
              {{ t('inspector.profiler.sectionsCount', { n: sysItem.parts.length }) }}
            </span>
            <span class="row-tokens">{{ formatTokenEstimate(sysItem.tokens) }}</span>
          </span>
        </button>

        <template v-if="sequenceToolsSummary">
          <button
            type="button"
            class="seq-row item-row"
            data-context-role="definition"
            :disabled="!sequenceToolsSummary.hasExpandableTools"
            :aria-expanded="sequenceToolsSummary.hasExpandableTools ? isToolsDrawerOpen : undefined"
            @click="seqToolsOpen = !seqToolsOpen"
          >
            <span class="seq-index">{{ formatSeqNum(toolsSequenceIndex) }}</span>
            <span class="seq-kind">{{ t('inspector.role.definition') }}</span>
            <span class="item-primary">{{ sequenceToolsSummary.summaryText }}</span>
            <span class="item-right">
              <template v-if="delta && delta.tools_added.length > 0">
                <template v-if="delta.tools_added.length <= 2">
                  <code v-for="entry in delta.tools_added" :key="entry.name" class="diff-chip is-added">
                    +{{ entry.name }}
                  </code>
                </template>
                <code v-else class="diff-chip is-added">+{{ delta.tools_added.length }}</code>
              </template>
              <template v-if="delta && delta.tools_removed.length > 0">
                <template v-if="delta.tools_removed.length <= 2">
                  <code v-for="entry in delta.tools_removed" :key="entry.name" class="diff-chip is-removed">
                    −{{ entry.name }}
                  </code>
                </template>
                <code v-else class="diff-chip is-removed">−{{ delta.tools_removed.length }}</code>
              </template>
              <span class="row-tokens">{{ formatTokenEstimate(sequenceToolsSummary.tokens) }}</span>
              <Icon
                v-if="sequenceToolsSummary.hasExpandableTools"
                :name="isToolsDrawerOpen ? 'chevron-down' : 'chevron-right'"
                size="sm"
                class="seq-chevron"
              />
            </span>
          </button>

          <div
            v-if="isToolsDrawerOpen"
            class="seq-tools-drawer"
            data-context-role="definition"
          >
            <div v-if="filteredTools.length >= 6 || toolSourceOptions.length > 2" class="sub-toolbar">
              <SegmentedControl
                v-if="toolSourceOptions.length > 2"
                v-model="toolSource"
                size="xs"
                :options="toolSourceOptions"
              />
              <SegmentedControl
                v-if="filteredTools.length >= 6"
                v-model="toolSort"
                size="xs"
                class="sub-toolbar-right"
                :options="toolSortOptions"
              />
            </div>
            <div class="item-rows">
              <button
                v-for="(tool, tIdx) in filteredTools"
                :key="tool.name"
                type="button"
                class="item-row tool-row"
                :class="{ 'is-unused': hasCallCounts && tool.call_count === 0 }"
                @click="openToolDetail(tIdx)"
              >
                <code class="tool-name">{{ tool.name }}</code>
                <code v-if="addedToolNames.has(tool.name)" class="diff-chip is-added">+</code>
                <span class="source-pill" :data-source="tool.source">{{ sourceLabel(tool.source) }}</span>
                <span
                  v-if="hasCallCounts && tool.call_count > 0"
                  class="call-pill is-active"
                >
                  {{ t('inspector.profiler.callCount', { n: tool.call_count }) }}
                </span>
                <span class="row-tokens">{{ formatTokenEstimate(tool.tokens) }}</span>
              </button>
            </div>
          </div>
        </template>

        <template v-for="(item, idx) in visibleStreamItems" :key="item.id">
          <template v-if="hasCompactionFold && delta && compactionAnchorItemId === item.id">
            <div class="seq-fold-bar">
              <span class="anomaly-mark" aria-hidden="true">✂</span>
              <span>
                {{ t('inspector.profiler.compactedBanner', { n: delta.removed_items.length }) }}
              </span>
              <button
                type="button"
                class="anomaly-link-btn"
                @click="showRemovedInline = !showRemovedInline"
              >
                {{
                  showRemovedInline
                    ? t('inspector.profiler.hideRemovedItems')
                    : t('inspector.profiler.showRemovedItems', { n: delta.removed_items.length })
                }}
              </button>
            </div>
            <div v-if="showRemovedInline && deltaRemovedItems.length > 0" class="seq-fold-removed">
              <button
                v-for="(remItem, rIdx) in deltaRemovedItems"
                :key="itemKey('inline-rem', remItem, rIdx)"
                type="button"
                class="seq-row item-row is-removed-row"
                :data-context-role="remItem.role"
                @click="openItemFromList(deltaRemovedItems, rIdx)"
              >
                <span class="seq-index seq-index-removed" aria-hidden="true">−</span>
                <span class="seq-kind">{{ sequenceKindLabel(remItem) }}</span>
                <template v-for="pres in [rowPresentation(remItem)]" :key="remItem.id">
                  <code v-if="pres.codeLabel" class="item-code">{{ pres.codeLabel }}</code>
                  <span v-if="pres.primaryText" class="item-primary">{{ pres.primaryText }}</span>
                  <span v-if="pres.secondaryText" class="item-sub">{{ pres.secondaryText }}</span>
                </template>
                <span class="item-right">
                  <span class="delta-row-tok is-removed">−{{ formatTokens(remItem.tokens) }}</span>
                </span>
              </button>
            </div>
          </template>

          <button
            type="button"
            class="seq-row item-row"
            :data-context-role="item.role"
            @click="openSequenceItem(item)"
          >
            <span class="seq-index">{{ formatSeqNum(sequenceIndexById.get(item.id) ?? (idx + 1)) }}</span>
            <span class="seq-kind">{{ sequenceKindLabel(item) }}</span>

            <template v-for="pres in [rowPresentation(item)]" :key="item.id">
              <code v-if="pres.codeLabel" class="item-code">{{ pres.codeLabel }}</code>
              <span
                v-if="pres.primaryText"
                class="item-primary"
                :class="{ 'is-thinking': item.segment === 'thinking' }"
              >{{ pres.primaryText }}</span>
              <span v-if="pres.secondaryText" class="item-sub">{{ pres.secondaryText }}</span>
            </template>

            <span class="item-right">
              <Badge v-if="item.is_error" size="sm" variant="danger">
                {{ t('inspector.profiler.statusError') }}
              </Badge>
              <template v-for="modelText in [shouldShowSequenceModel(visibleStreamItems, idx)]" :key="item.id">
                <span v-if="modelText" class="row-model">{{ modelText }}</span>
              </template>
              <span v-if="item.line_count && item.line_count > 1 && item.role === 'tool'" class="line-pill">
                {{ t('inspector.profiler.linesCount', { n: item.line_count }) }}
              </span>
              <span class="row-tokens">{{ formatTokenEstimate(item.tokens) }}</span>
            </span>
          </button>
        </template>

        <template v-if="hasCompactionFold && delta && compactionAnchorItemId === null">
          <div class="seq-fold-bar">
            <span class="anomaly-mark" aria-hidden="true">✂</span>
            <span>
              {{ t('inspector.profiler.compactedBanner', { n: delta.removed_items.length }) }}
            </span>
            <button
              type="button"
              class="anomaly-link-btn"
              @click="showRemovedInline = !showRemovedInline"
            >
              {{
                showRemovedInline
                  ? t('inspector.profiler.hideRemovedItems')
                  : t('inspector.profiler.showRemovedItems', { n: delta.removed_items.length })
              }}
            </button>
          </div>
          <div v-if="showRemovedInline && deltaRemovedItems.length > 0" class="seq-fold-removed">
            <button
              v-for="(remItem, rIdx) in deltaRemovedItems"
              :key="itemKey('inline-rem', remItem, rIdx)"
              type="button"
              class="seq-row item-row is-removed-row"
              :data-context-role="remItem.role"
              @click="openItemFromList(deltaRemovedItems, rIdx)"
            >
              <span class="seq-index seq-index-removed" aria-hidden="true">−</span>
              <span class="seq-kind">{{ sequenceKindLabel(remItem) }}</span>
              <template v-for="pres in [rowPresentation(remItem)]" :key="remItem.id">
                <code v-if="pres.codeLabel" class="item-code">{{ pres.codeLabel }}</code>
                <span v-if="pres.primaryText" class="item-primary">{{ pres.primaryText }}</span>
                <span v-if="pres.secondaryText" class="item-sub">{{ pres.secondaryText }}</span>
              </template>
              <span class="item-right">
                <span class="delta-row-tok is-removed">−{{ formatTokens(remItem.tokens) }}</span>
              </span>
            </button>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.browser-root {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: var(--space-2) var(--space-3) max(var(--space-4), var(--pfc-host-h, 0px));
}

.browser-root button:focus,
.browser-root button:focus-visible {
  outline: none;
}

.browser-root button:focus-visible {
  box-shadow: inset var(--p-focus-ring);
}

.anomaly-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  padding: var(--space-1-5) var(--space-2);
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-fill-1);
  font-size: 11px;
  color: var(--color-text);
}

.anomaly-bar.is-warn {
  border-color: var(--color-warning-bd);
  background: var(--color-warning-soft);
}

.anomaly-icon {
  color: var(--color-warning);
  flex: none;
}

.anomaly-mark {
  color: var(--insp-ruby, var(--color-done));
  font-weight: var(--weight-medium);
}

.anomaly-muted {
  color: var(--color-text-muted);
}

.anomaly-link-btn {
  margin-left: auto;
  border: none;
  background: transparent;
  padding: 0 var(--space-1);
  color: var(--color-accent);
  font-family: var(--font-ui);
  font-size: 11px;
  font-weight: var(--weight-medium);
  cursor: pointer;
}

.anomaly-link-btn:hover {
  text-decoration: underline;
}

.diff-chip {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-xs);
  font-family: var(--font-ui);
  font-size: 10px;
  line-height: 1.5;
  white-space: nowrap;
}

.diff-chip.is-added {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.diff-chip.is-removed {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.delta-row-tok {
  font-family: var(--font-ui);
  font-size: 11px;
}

.delta-row-tok.is-removed {
  color: var(--color-danger);
}

.is-removed-row {
  opacity: 0.84;
  background: color-mix(in srgb, var(--color-danger) 3%, transparent);
}

.browser-empty {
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

.seq-card {
  border: var(--p-hairline) solid var(--insp-card-bd, var(--color-line));
  border-radius: var(--radius-md);
  background: var(--color-bg);
  overflow: hidden;
}

.seq-row {
  width: 100%;
  min-height: 32px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1-5) var(--space-3);
  border: none;
  border-bottom: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-xs);
  cursor: pointer;
  text-align: left;
  min-width: 0;
}

.seq-row:disabled {
  cursor: default;
}

.seq-row:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-text) 2.5%, transparent);
}

.seq-index {
  flex: none;
  width: 20px;
  font-family: var(--font-ui);
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.seq-index-removed {
  color: var(--color-danger);
}

.seq-kind {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 56px;
  padding: 1px 6px;
  border-radius: 5px;
  border: var(--p-hairline) solid var(--role-bd, var(--insp-card-bd));
  background: var(--role-fill-soft, var(--color-fill-1));
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  color: var(--role-ink, var(--color-text-muted));
  white-space: nowrap;
}

.seq-chevron {
  flex: none;
  color: var(--color-text-faint);
}

.seq-tools-drawer {
  padding: var(--space-1-5) var(--space-2) var(--space-2) calc(var(--space-3) + 20px + var(--space-2));
  background: color-mix(in srgb, var(--color-fill-1) 55%, var(--color-bg));
  border-bottom: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}

.seq-fold-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  padding: var(--space-1-5) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--insp-ruby-bd, var(--color-done-bd));
  background: var(--insp-ruby-soft, var(--color-done-soft));
  font-size: 11px;
  color: var(--color-text);
}

.seq-fold-removed {
  border-bottom: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
}

.seq-fold-removed > .seq-row:last-child {
  border-bottom: none;
}

.seq-card > :last-child {
  border-bottom: none;
}

.category-card {
  border: var(--p-hairline) solid var(--role-bd, var(--insp-card-bd));
  border-radius: var(--radius-md);
  background: var(--color-bg);
  overflow: hidden;
}

.sub-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  padding: var(--space-05) var(--space-1);
}

.sub-toolbar.is-standalone {
  padding: var(--space-2) var(--space-2) var(--space-1);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
}

.sub-toolbar-right {
  margin-left: auto;
}

.item-rows {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.item-rows.is-padded {
  padding: var(--space-1-5);
}

.item-row {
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

.seq-card > .item-row,
.seq-fold-removed > .item-row {
  border-radius: 0;
  padding: var(--space-1-5) var(--space-3);
  gap: var(--space-2);
}

.item-row:hover:not(:disabled) {
  background: color-mix(in srgb, var(--role-ink, var(--color-text)) 6%, transparent);
}

.tool-row.is-unused .tool-name {
  color: var(--color-text-muted);
}

.tool-name {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-pill {
  flex: none;
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  border: var(--p-hairline) solid var(--color-line);
  color: var(--color-text-faint);
  font-size: 10px;
  line-height: 1.3;
}

.source-pill[data-source="mcp"] {
  color: var(--color-accent);
  border-color: var(--color-accent-bd);
  background: var(--color-accent-soft);
}

.call-pill {
  flex: none;
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-full);
  font-family: var(--font-ui);
  font-size: 10.5px;
  color: var(--color-text-faint);
  background: transparent;
}

.call-pill.is-active {
  color: var(--color-success);
  background: var(--color-success-soft);
  font-weight: var(--weight-medium);
}

.seg-tag {
  flex: none;
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: 10px;
  white-space: nowrap;
}

.item-code {
  flex: none;
  max-width: 42%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--color-text);
}

.item-primary {
  flex: 1;
  min-width: 0;
  color: var(--color-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.item-primary.is-thinking {
  color: var(--color-text-muted);
}

.item-sub {
  flex: 1;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.item-right {
  margin-left: auto;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding-left: var(--space-2);
}

.row-model {
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.line-pill {
  font-family: var(--font-ui);
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.row-tokens {
  margin-left: auto;
  flex: none;
  min-width: 38px;
  text-align: right;
  font-family: var(--font-ui);
  font-size: 11px;
  color: var(--color-text-muted);
}
</style>
