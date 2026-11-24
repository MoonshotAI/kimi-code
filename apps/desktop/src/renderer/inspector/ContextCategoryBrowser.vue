<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, SegmentedControl } from '@moonshot-ai/app-ui';
import {
  formatTokenEstimate,
  formatTokenShare,
  modelDisplayName,
} from '@moonshot-ai/app-core/lib';
import type {
  AppModel,
  SessionContextGroup,
  SessionContextItemSegment,
  SessionContextProfilerItem,
  SessionContextToolAuditItem,
  SessionContextToolsAuditSummary,
} from '@moonshot-ai/app-core/api';
import {
  CONTEXT_ROLE_ORDER,
  presentProfilerItem,
  type InspectableEntity,
  type PresentedProfilerItem,
} from './contextProfilerHelpers';

const props = defineProps<{
  mode: 'sequence' | 'category';
  items: SessionContextProfilerItem[];
  roleSummaries?: readonly SessionContextGroup[];
  toolsAudit: SessionContextToolsAuditSummary;
  tools: SessionContextToolAuditItem[];
  models?: readonly AppModel[];
  showCallCounts?: boolean;
  totalInputTokens: number;
  windowMax?: number;
  focusedRole?: string | null;
}>();

const emit = defineEmits<{
  clearFocusRole: [];
  inspect: [entities: InspectableEntity[], index: number];
}>();

const { t } = useI18n();
const query = ref('');
const openRoles = ref<Set<string>>(new Set(['user', 'assistant', 'tool']));
const seqToolsOpen = ref(false);

const toolSort = ref<'size' | 'calls' | 'name'>('size');
const toolSource = ref<'all' | 'mcp' | 'builtin' | 'user'>('all');
const assistantFilter = ref<'all' | SessionContextItemSegment>('all');
const roleSort = ref<Record<string, 'order' | 'size'>>({});

watch(
  () => props.focusedRole,
  (role) => {
    if (!role) return;
    const next = new Set(openRoles.value);
    next.add(role);
    openRoles.value = next;
    emit('clearFocusRole');
  },
);

const normalizedQuery = computed(() => query.value.trim().toLowerCase());

const shareDenominator = computed(() =>
  props.windowMax && props.windowMax > 0
    ? props.windowMax
    : Math.max(1, props.totalInputTokens),
);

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

const systemItems = computed(() =>
  props.items.filter((it) => it.role === 'system' && matchesItem(it, normalizedQuery.value)),
);

const sequenceStreamItems = computed(() =>
  props.items.filter(
    (it) => it.role !== 'system' && it.role !== 'definition' && matchesItem(it, normalizedQuery.value),
  ),
);

const sequenceToolsSummary = computed(() => {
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
  return {
    count,
    tokens,
    share: shareDenominator.value > 0 ? formatTokenShare(tokens, shareDenominator.value) : '',
    hasExpandableTools: matching.length > 0,
  };
});

const isSequenceEmpty = computed(
  () =>
    systemItems.value.length === 0 &&
    !sequenceToolsSummary.value &&
    sequenceStreamItems.value.length === 0,
);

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
  return t(`inspector.role.${item.role}`, item.role);
}

interface RoleGroup {
  role: string;
  tokens: number;
  share: string;
  count: number;
  items: SessionContextProfilerItem[];
}

const groups = computed<RoleGroup[]>(() => {
  const q = normalizedQuery.value;
  const denom = shareDenominator.value;
  const byRole = new Map<string, SessionContextProfilerItem[]>();
  const summaryByRole = new Map<string, SessionContextGroup>();
  if (!q && props.roleSummaries) {
    for (const g of props.roleSummaries) {
      summaryByRole.set(g.role, g);
    }
  }

  for (const item of props.items) {
    if (item.role === 'definition') continue;
    if (!matchesItem(item, q)) continue;
    const bucket = byRole.get(item.role);
    if (bucket) bucket.push(item);
    else byRole.set(item.role, [item]);
  }

  const extraRoles = new Set<string>([
    ...byRole.keys(),
    ...summaryByRole.keys(),
  ]);
  const orderedRoles = [
    ...CONTEXT_ROLE_ORDER,
    ...[...extraRoles].filter((r) => !CONTEXT_ROLE_ORDER.includes(r)),
  ];

  const out: RoleGroup[] = [];
  for (const role of orderedRoles) {
    if (role === 'definition') {
      const matchingTools = props.tools.filter((tl) => matchesTool(tl, q));
      const summary = summaryByRole.get(role);
      const count = !q
        ? (summary?.count ?? (props.toolsAudit.total_count || matchingTools.length))
        : matchingTools.length;
      if (count === 0 && matchingTools.length === 0) continue;
      const tokens = !q
        ? (summary?.tokens ?? (props.toolsAudit.total_tokens || matchingTools.reduce((s, tl) => s + tl.tokens, 0)))
        : matchingTools.reduce((s, tl) => s + tl.tokens, 0);
      out.push({
        role,
        tokens,
        share: denom > 0 ? formatTokenShare(tokens, denom) : '',
        count,
        items: [],
      });
      continue;
    }
    const list = byRole.get(role) ?? [];
    const summary = summaryByRole.get(role);
    if (list.length === 0 && (!summary || summary.count === 0)) continue;
    const tokens = !q && summary ? summary.tokens : list.reduce((s, it) => s + it.tokens, 0);
    const count = list.length > 0 ? list.length : (summary?.count ?? 0);
    out.push({
      role,
      tokens,
      share: denom > 0 ? formatTokenShare(tokens, denom) : '',
      count,
      items: list,
    });
  }
  return out;
});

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

function assistantFilterOptionsFor(group: RoleGroup): { value: string; label: string }[] {
  const present = new Set(group.items.map((it) => it.segment).filter(Boolean));
  if (present.size <= 1) return [];
  const opts: { value: string; label: string }[] = [{ value: 'all', label: t('inspector.all') }];
  if (present.has('thinking')) opts.push({ value: 'thinking', label: t('inspector.segment.thinking') });
  if (present.has('tool_call')) opts.push({ value: 'tool_call', label: t('inspector.segment.tool_call') });
  if (present.has('reply')) opts.push({ value: 'reply', label: t('inspector.segment.reply') });
  return opts;
}

function shouldShowGroupToolbar(group: RoleGroup): boolean {
  if (group.role === 'assistant') {
    return group.items.length >= 6 && assistantFilterOptionsFor(group).length > 0;
  }
  return group.items.length >= 8;
}

const itemSortOptions = computed(() => [
  { value: 'order', label: t('inspector.profiler.sortOrder') },
  { value: 'size', label: t('inspector.profiler.sortSize') },
]);

function isDirectModalGroup(group: RoleGroup): boolean {
  if (group.role !== 'system') return false;
  return group.items.length === 1 && group.items[0]!.parts.length <= 1;
}

function isMultiPartSystemGroup(group: RoleGroup): boolean {
  return group.role === 'system' && group.items.length === 1 && group.items[0]!.parts.length > 1;
}

function isRoleOpen(role: string): boolean {
  if (normalizedQuery.value) return true;
  return openRoles.value.has(role);
}

function handleCategoryHeadClick(group: RoleGroup): void {
  if (isDirectModalGroup(group)) {
    const sysItem = group.items[0];
    if (sysItem) {
      emit('inspect', [{ kind: 'item', item: sysItem }], 0);
    }
    return;
  }
  const next = new Set(openRoles.value);
  if (next.has(group.role)) next.delete(group.role);
  else next.add(group.role);
  openRoles.value = next;
}

function getRoleSort(role: string): 'order' | 'size' {
  return roleSort.value[role] ?? 'order';
}

function setRoleSort(role: string, val: string): void {
  roleSort.value = { ...roleSort.value, [role]: val === 'size' ? 'size' : 'order' };
}

function displayedItemsForGroup(group: RoleGroup): SessionContextProfilerItem[] {
  let list = group.items;
  if (group.role === 'assistant' && assistantFilter.value !== 'all') {
    list = list.filter((it) => it.segment === assistantFilter.value);
  }
  if (getRoleSort(group.role) === 'size') {
    return list.toSorted((a, b) => b.tokens - a.tokens);
  }
  return list;
}

function openSequenceItem(item: SessionContextProfilerItem): void {
  const all = [...systemItems.value, ...sequenceStreamItems.value];
  const entities: InspectableEntity[] = all.map((it) => ({ kind: 'item', item: it }));
  const idx = all.findIndex((it) => it.id === item.id);
  emit('inspect', entities, Math.max(0, idx));
}

function openGroupItem(group: RoleGroup, idx: number): void {
  const list = displayedItemsForGroup(group);
  const entities: InspectableEntity[] = list.map((it) => ({ kind: 'item', item: it }));
  emit('inspect', entities, idx);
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
</script>

<template>
  <div class="browser-root">
    <label class="ctx-search">
      <Icon name="search" size="sm" class="ctx-search-icon" />
      <input
        v-model="query"
        type="text"
        class="ctx-search-input"
        :placeholder="t('inspector.searchPlaceholder')"
      />
      <button
        v-if="query"
        type="button"
        class="ctx-search-clear"
        :aria-label="t('inspector.clearSearch')"
        @click.prevent="query = ''"
      >
        <Icon name="close" size="sm" />
      </button>
    </label>

    <template v-if="mode === 'sequence'">
      <div v-if="isSequenceEmpty" class="browser-empty">
        {{ t('inspector.noMatches') }}
      </div>

      <template v-else>
        <div v-if="systemItems.length > 0 || sequenceToolsSummary" class="prefix-card">
          <button
            v-for="sysItem in systemItems"
            :key="sysItem.id"
            type="button"
            class="prefix-row"
            data-context-role="system"
            @click="openSequenceItem(sysItem)"
          >
            <span class="role-swatch" />
            <span class="prefix-title">{{ t('inspector.role.system') }}</span>
            <span v-if="sysItem.parts.length > 1" class="prefix-meta">
              {{ t('inspector.profiler.sectionsCount', { n: sysItem.parts.length }) }}
            </span>
            <div class="prefix-right">
              <span class="role-tokens">{{ formatTokenEstimate(sysItem.tokens) }}</span>
              <span class="role-share">
                {{ formatTokenShare(sysItem.tokens, shareDenominator) }}
              </span>
            </div>
          </button>

          <template v-if="sequenceToolsSummary">
            <button
              type="button"
              class="prefix-row"
              data-context-role="definition"
              :disabled="!sequenceToolsSummary.hasExpandableTools"
              @click="seqToolsOpen = !seqToolsOpen"
            >
              <span class="role-swatch" />
              <span class="prefix-title">{{ t('inspector.role.definition') }}</span>
              <span class="prefix-meta">
                {{ t('inspector.profiler.itemsUnit', { n: sequenceToolsSummary.count }) }}
              </span>
              <div class="prefix-right">
                <span class="role-tokens">{{ formatTokenEstimate(sequenceToolsSummary.tokens) }}</span>
                <span v-if="sequenceToolsSummary.share" class="role-share">
                  {{ sequenceToolsSummary.share }}
                </span>
                <Icon
                  v-if="sequenceToolsSummary.hasExpandableTools"
                  :name="seqToolsOpen || Boolean(normalizedQuery) ? 'chevron-down' : 'chevron-right'"
                  size="sm"
                  class="role-chevron"
                />
              </div>
            </button>

            <div
              v-if="(seqToolsOpen || Boolean(normalizedQuery)) && filteredTools.length > 0"
              class="prefix-tools-body"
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
        </div>

        <div v-if="sequenceStreamItems.length > 0" class="seq-card">
          <button
            v-for="(item, idx) in sequenceStreamItems"
            :key="item.id"
            type="button"
            class="seq-row"
            :data-context-role="item.role"
            @click="openSequenceItem(item)"
          >
            <span class="seq-index">{{ formatSeqNum(idx + 1) }}</span>
            <span class="role-swatch is-small" />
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
              <template v-for="modelText in [shouldShowSequenceModel(sequenceStreamItems, idx)]" :key="item.id">
                <span v-if="modelText" class="row-model">{{ modelText }}</span>
              </template>
              <span class="row-tokens">{{ formatTokenEstimate(item.tokens) }}</span>
            </span>
          </button>
        </div>
      </template>
    </template>

    <template v-else>
      <div v-if="groups.length === 0" class="browser-empty">
        {{ t('inspector.noMatches') }}
      </div>

      <div v-else class="category-list">
        <section
          v-for="group in groups"
          :key="group.role"
          class="category-card"
          :data-context-role="group.role"
        >
          <button
            type="button"
            class="category-head"
            :aria-expanded="isDirectModalGroup(group) ? undefined : isRoleOpen(group.role)"
            @click="handleCategoryHeadClick(group)"
          >
            <span class="role-swatch" />
            <span class="role-title">{{ t(`inspector.role.${group.role}`, group.role) }}</span>
            <span class="role-count">
              {{
                isMultiPartSystemGroup(group)
                  ? t('inspector.profiler.sectionsCount', { n: group.items[0]!.parts.length })
                  : t('inspector.profiler.itemsUnit', { n: group.count })
              }}
            </span>

            <div class="role-right">
              <span class="role-tokens">{{ formatTokenEstimate(group.tokens) }}</span>
              <span v-if="group.share" class="role-share">{{ group.share }}</span>
              <Icon
                v-if="!isDirectModalGroup(group)"
                :name="isRoleOpen(group.role) ? 'chevron-down' : 'chevron-right'"
                size="sm"
                class="role-chevron"
              />
            </div>
          </button>

          <div v-if="!isDirectModalGroup(group) && isRoleOpen(group.role)" class="category-body">
            <template v-if="group.role === 'definition'">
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
            </template>

            <template v-else-if="isMultiPartSystemGroup(group)">
              <div class="item-rows">
                <button
                  v-for="(part, pIdx) in group.items[0]!.parts"
                  :key="pIdx"
                  type="button"
                  class="item-row"
                  @click="openSystemPart(group.items[0]!, pIdx)"
                >
                  <span class="item-primary">
                    {{ part.name || t('inspector.promptText') }}
                  </span>
                  <span v-if="part.tokens !== undefined" class="row-tokens">
                    {{ formatTokenEstimate(part.tokens) }}
                  </span>
                </button>
              </div>
            </template>

            <template v-else>
              <div v-if="shouldShowGroupToolbar(group)" class="sub-toolbar">
                <SegmentedControl
                  v-if="group.role === 'assistant' && assistantFilterOptionsFor(group).length > 0"
                  v-model="assistantFilter"
                  size="xs"
                  :options="assistantFilterOptionsFor(group)"
                />
                <SegmentedControl
                  :model-value="getRoleSort(group.role)"
                  size="xs"
                  class="sub-toolbar-right"
                  :options="itemSortOptions"
                  @update:model-value="(v) => setRoleSort(group.role, v)"
                />
              </div>

              <div class="item-rows">
                <button
                  v-for="(item, idx) in displayedItemsForGroup(group)"
                  :key="item.id"
                  type="button"
                  class="item-row"
                  @click="openGroupItem(group, idx)"
                >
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
                    <Badge
                      v-if="item.is_error"
                      size="sm"
                      variant="danger"
                    >
                      {{ t('inspector.profiler.statusError') }}
                    </Badge>
                    <template v-for="catModel in [shouldShowCategoryModel(item)]" :key="item.id">
                      <span v-if="catModel" class="row-model">{{ catModel }}</span>
                    </template>
                    <span v-if="item.line_count && item.line_count > 1 && item.role === 'tool'" class="line-pill">
                      {{ t('inspector.profiler.linesCount', { n: item.line_count }) }}
                    </span>
                    <span v-if="item.entered_seq !== undefined" class="seq-pill">#{{ item.entered_seq }}</span>
                    <span class="row-tokens">{{ formatTokenEstimate(item.tokens) }}</span>
                  </span>
                </button>
              </div>
            </template>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.browser-root {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-3) max(var(--space-4), var(--pfc-host-h, 0px));
}

.ctx-search {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  height: 28px;
  padding: 0 var(--space-2) 0 var(--space-2);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-sm);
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
  width: 20px;
  height: 20px;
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

.browser-empty {
  padding: var(--space-6) var(--space-3);
  text-align: center;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.prefix-card,
.seq-card {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  overflow: hidden;
}

.prefix-row {
  width: 100%;
  min-height: 32px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border: none;
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  cursor: pointer;
  text-align: left;
}

.prefix-row:last-child {
  border-bottom: none;
}

.prefix-row:hover:not(:disabled) {
  background: var(--color-hover);
}

.prefix-row:disabled {
  cursor: default;
}

.prefix-title {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  white-space: nowrap;
}

.prefix-meta {
  font-size: 11px;
  color: var(--color-text-faint);
  white-space: nowrap;
}

.prefix-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-variant-numeric: tabular-nums;
}

.prefix-tools-body {
  padding: var(--space-2);
  background: var(--color-fill-1);
  border-top: var(--p-hairline) solid var(--color-line);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.seq-row {
  width: 100%;
  min-height: 30px;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  padding: var(--space-1) var(--space-2);
  border: none;
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-xs);
  cursor: pointer;
  text-align: left;
  min-width: 0;
}

.seq-row:last-child {
  border-bottom: none;
}

.seq-row:hover {
  background: var(--color-hover);
}

.seq-index {
  flex: none;
  min-width: 18px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}

.seq-kind {
  flex: none;
  font-size: 11px;
  color: var(--color-text-muted);
  white-space: nowrap;
}

.category-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.category-card {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  overflow: hidden;
}

.category-head {
  width: 100%;
  min-height: 34px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1-5) var(--space-3);
  border: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  cursor: pointer;
  text-align: left;
}

.category-head:hover {
  background: var(--color-hover);
}

.role-swatch {
  flex: none;
  width: var(--space-2);
  height: var(--space-2);
  border-radius: var(--radius-context-segment);
  background: var(--context-color, var(--color-text-faint));
}

.role-swatch.is-small {
  width: 6px;
  height: 6px;
}

.role-title {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  white-space: nowrap;
}

.role-count {
  font-size: 11px;
  color: var(--color-text-faint);
  white-space: nowrap;
}

.role-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-variant-numeric: tabular-nums;
}

.role-tokens {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}

.role-share {
  min-width: 38px;
  text-align: right;
  font-size: var(--text-xs);
  color: var(--color-text);
}

.role-chevron {
  flex: none;
  color: var(--color-text-faint);
}

.category-body {
  border-top: var(--p-hairline) solid var(--color-line);
  padding: var(--space-1-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  background: var(--color-bg);
}

.sub-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  padding: var(--space-05) var(--space-1);
}

.sub-toolbar-right {
  margin-left: auto;
}

.item-rows {
  display: flex;
  flex-direction: column;
  gap: 1px;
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

.item-row:hover {
  background: var(--color-hover);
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
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-text-faint);
  background: transparent;
  font-variant-numeric: tabular-nums;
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
  gap: var(--space-1-5);
  padding-left: var(--space-1);
  font-variant-numeric: tabular-nums;
}

.row-model {
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.line-pill,
.seq-pill {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.row-tokens {
  margin-left: auto;
  flex: none;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
</style>
