<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Dialog,
  EmptyState,
  Icon,
  IconButton,
  ScrollArea,
  Skeleton,
  Spinner,
  Tooltip,
} from '@moonshot-ai/app-ui';
import { Markdown } from '@moonshot-ai/app-markdown';
import {
  copyTextToClipboard,
  formatTokens,
  modelDisplayName,
} from '@moonshot-ai/app-core/lib';
import type {
  AppModel,
  SessionContextExchangeDelta,
  SessionContextItemPart,
  SessionContextToolAuditItem,
} from '@moonshot-ai/app-core/api';
import ContextPartView from './ContextPartView.vue';
import JsonTree from './JsonTree.vue';
import { contextPartText } from './contextCopy';
import {
  analyzeOutputLines,
  buildToolResultProvenance,
  classifyToolCallPayload,
  formatDurationMs,
  presentProfilerItem,
  splitDisplayPath,
  unwrapContextEnvelope,
  type InspectableEntity,
  type StructuredArgField,
} from './contextProfilerHelpers';

const props = defineProps<{
  entity: InspectableEntity;
  index: number;
  total: number;
  hydrating?: boolean;
  models?: readonly AppModel[];
  totalInputTokens?: number;
  delta?: SessionContextExchangeDelta | null;
}>();

const emit = defineEmits<{
  close: [];
  navigate: [direction: -1 | 1];
  jumpExchange: [exchangeId: string];
}>();

type DialogViewMode = 'readable' | 'raw' | 'source';
type ToolQuickFilter = 'all' | 'mcp' | 'builtin' | 'user' | 'used' | 'unused' | 'added';

const { t } = useI18n();
const mode = ref<DialogViewMode>('readable');
const messageRoot = ref<HTMLElement>();
const bodyScrollRef = ref<{ viewport: HTMLElement | null } | null>(null);
const copyState = ref<'idle' | 'copied' | 'failed'>('idle');
const sectionCopyIdx = ref<number | null>(null);

const toolQuery = ref('');
const toolFilter = ref<ToolQuickFilter>('all');
const expandedToolIds = ref<Set<string>>(new Set());

const collapsedSysParts = ref<Set<number>>(new Set());
const activeSysPartIdx = ref<number | null>(null);

const showExtraResultArgs = ref(false);

let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
let secCopyResetTimer: ReturnType<typeof setTimeout> | undefined;
let lastKeyNavigation = 0;

const roleName = computed(() =>
  props.entity.kind === 'tool' || props.entity.kind === 'tools'
    ? 'definition'
    : props.entity.item.role,
);

const entityTokens = computed(() => {
  if (props.entity.kind === 'tools') return props.entity.totalTokens;
  if (props.entity.kind === 'tool') return props.entity.tool.tokens;
  return props.entity.item.tokens;
});

const windowSharePct = computed<number | null>(() => {
  const denom = props.totalInputTokens;
  if (!denom || denom <= 0 || entityTokens.value <= 0) return null;
  const rawPct = (entityTokens.value / denom) * 100;
  if (rawPct < 1) return Math.max(0.1, Math.round(rawPct * 10) / 10);
  return Math.min(100, Math.round(rawPct));
});

const entityIdentityKey = computed(() => {
  if (props.entity.kind === 'tools') {
    return `tools:${props.entity.tools.length}:${props.entity.totalTokens}`;
  }
  if (props.entity.kind === 'tool') return `tool:${props.entity.tool.id}`;
  return `item:${props.entity.item.id}`;
});

type Archetype =
  | 'tools_catalog'
  | 'single_tool'
  | 'system'
  | 'tool_call'
  | 'tool_result'
  | 'thinking'
  | 'reply'
  | 'user'
  | 'compaction'
  | 'skill'
  | 'reminder'
  | 'generic';

const archetype = computed<Archetype>(() => {
  if (props.entity.kind === 'tools') return 'tools_catalog';
  if (props.entity.kind === 'tool') return 'single_tool';
  const { item } = props.entity;
  if (item.role === 'system') return 'system';
  if (item.role === 'assistant') {
    if (item.segment === 'tool_call') return 'tool_call';
    if (item.segment === 'thinking') return 'thinking';
    return 'reply';
  }
  if (item.role === 'tool') return 'tool_result';
  if (item.role === 'user') return 'user';
  if (item.role === 'compaction') return 'compaction';
  if (item.role === 'skill') return 'skill';
  if (item.role === 'reminder') return 'reminder';
  return 'generic';
});

const supportsRawTextMode = computed(
  () =>
    archetype.value === 'system' ||
    archetype.value === 'thinking' ||
    archetype.value === 'reply' ||
    archetype.value === 'user' ||
    archetype.value === 'compaction' ||
    archetype.value === 'skill' ||
    archetype.value === 'reminder',
);

const modeOptions = computed(() => {
  const arch = archetype.value;
  let primaryLabel = t('inspector.profiler.viewPreview');
  if (arch === 'system' && props.entity.kind === 'item' && props.entity.item.parts.length > 1) {
    primaryLabel = t('inspector.profiler.viewSections');
  } else if (arch === 'tools_catalog') {
    primaryLabel = t('inspector.profiler.viewTools');
  } else if (arch === 'single_tool') {
    primaryLabel = t('inspector.profiler.viewSchema');
  } else if (arch === 'tool_call') {
    primaryLabel = t('inspector.profiler.viewCall');
  } else if (arch === 'tool_result') {
    primaryLabel = t('inspector.profiler.viewOutput');
  }

  if (supportsRawTextMode.value) {
    return [
      { value: 'readable' as DialogViewMode, label: primaryLabel },
      { value: 'raw' as DialogViewMode, label: t('inspector.profiler.viewRawText') },
    ];
  }
  return [
    { value: 'readable' as DialogViewMode, label: primaryLabel },
    { value: 'source' as DialogViewMode, label: t('inspector.profiler.viewJson') },
  ];
});

const effectiveMode = computed<DialogViewMode>(() => {
  if (supportsRawTextMode.value && mode.value === 'source') return 'raw';
  if (!supportsRawTextMode.value && mode.value === 'raw') return 'readable';
  return mode.value;
});

const roleBadgeLabel = computed(() => {
  if (props.entity.kind === 'tools' || props.entity.kind === 'tool') {
    return t('inspector.role.definition');
  }
  const { item } = props.entity;
  if (item.role === 'assistant' && item.segment) {
    return t(`inspector.segment.${item.segment}`, t(`inspector.role.${item.role}`, item.role));
  }
  return t(`inspector.role.${item.role}`, item.role);
});

const headerIdentity = computed<{
  codeTitle?: string;
  ariaLabel: string;
}>(() => {
  const badge = roleBadgeLabel.value;
  if (props.entity.kind === 'tools') {
    return { ariaLabel: badge };
  }
  if (props.entity.kind === 'tool') {
    return {
      codeTitle: props.entity.tool.name,
      ariaLabel: `${badge} · ${props.entity.tool.name}`,
    };
  }
  const { item } = props.entity;
  if (item.role === 'system' || item.role === 'compaction') {
    return { ariaLabel: badge };
  }
  if (item.role === 'assistant' && item.segment !== 'tool_call') {
    return { ariaLabel: badge };
  }
  if (item.role === 'user') {
    if (item.name) {
      return { codeTitle: item.name, ariaLabel: `${badge} · ${item.name}` };
    }
    return { ariaLabel: badge };
  }
  const pres = presentProfilerItem(item, (key, params) =>
    typeof params === 'string' ? t(key, params) : t(key, params ?? {}),
  );
  if (item.segment === 'tool_call' || item.role === 'tool') {
    const code = pres.codeLabel || item.tool_meta?.tool_name || item.name;
    return {
      ...(code ? { codeTitle: code } : {}),
      ariaLabel: [badge, code, pres.secondaryText].filter(Boolean).join(' · '),
    };
  }
  if (item.name) {
    return {
      codeTitle: item.name,
      ariaLabel: `${badge} · ${item.name}`,
    };
  }
  return { ariaLabel: badge };
});

const resolvedModel = computed(() => {
  if (props.entity.kind !== 'item') return undefined;
  const raw = props.entity.item.model;
  if (!raw) return undefined;
  return modelDisplayName(raw, props.models) ?? raw;
});

function firstLinePreview(text: string): string {
  const line = text
    .split('\n')
    .map((s) => s.trim().replace(/^#+\s*/, ''))
    .find(Boolean);
  return line ?? '';
}

const systemSections = computed(() => {
  if (props.entity.kind !== 'item' || props.entity.item.role !== 'system') return [];
  return props.entity.item.parts.map((part, idx) => {
    const bodyText = part.text ?? contextPartText(part);
    return {
      idx,
      title: part.name || t('inspector.promptText'),
      preview: firstLinePreview(bodyText),
      text: bodyText,
      tokens: part.tokens,
    };
  });
});

function isSysSectionCollapsed(idx: number): boolean {
  return collapsedSysParts.value.has(idx);
}

function toggleSysSection(idx: number): void {
  const next = new Set(collapsedSysParts.value);
  if (next.has(idx)) next.delete(idx);
  else next.add(idx);
  collapsedSysParts.value = next;
}

async function copySysSection(idx: number, text: string): Promise<void> {
  if (!text) return;
  if (await copyTextToClipboard(text)) {
    sectionCopyIdx.value = idx;
    clearTimeout(secCopyResetTimer);
    secCopyResetTimer = setTimeout(() => {
      sectionCopyIdx.value = null;
    }, 1500);
  }
}

const hasCollectionCallCounts = computed(() => {
  if (props.entity.kind !== 'tools') return false;
  return Boolean(props.entity.showCallCounts) || props.entity.tools.some((tl) => tl.call_count > 0);
});

const toolsStats = computed(() => {
  if (props.entity.kind !== 'tools') return null;
  const list = props.entity.tools;
  let builtinCount = 0;
  let mcpCount = 0;
  let mcpTok = 0;
  let userCount = 0;
  let usedCount = 0;
  let unusedCount = 0;
  let unusedTok = 0;
  let addedCount = 0;

  for (const tl of list) {
    if (tl.source === 'mcp') {
      mcpCount += 1;
      mcpTok += tl.tokens;
    } else if (tl.source === 'user') {
      userCount += 1;
    } else {
      builtinCount += 1;
    }
    if (tl.call_count > 0) {
      usedCount += 1;
    } else {
      unusedCount += 1;
      unusedTok += tl.tokens;
    }
    if (props.entity.addedToolNames?.has(tl.name)) {
      addedCount += 1;
    }
  }

  return {
    totalCount: list.length,
    builtinCount,
    mcpCount,
    mcpTok,
    userCount,
    usedCount,
    unusedCount,
    unusedTok,
    addedCount,
    hasMixedSources: [builtinCount > 0, mcpCount > 0, userCount > 0].filter(Boolean).length > 1,
  };
});

const filteredDialogTools = computed<SessionContextToolAuditItem[]>(() => {
  if (props.entity.kind !== 'tools') return [];
  const q = toolQuery.value.trim().toLowerCase();
  const f = toolFilter.value;
  const addedSet = props.entity.addedToolNames;
  const list = props.entity.tools.filter((tl) => {
    if (f === 'mcp' && tl.source !== 'mcp') return false;
    if (f === 'builtin' && tl.source !== 'builtin') return false;
    if (f === 'user' && tl.source !== 'user') return false;
    if (f === 'used' && tl.call_count === 0) return false;
    if (f === 'unused' && tl.call_count > 0) return false;
    if (f === 'added' && !addedSet?.has(tl.name)) return false;
    if (!q) return true;
    if (tl.name.toLowerCase().includes(q) || tl.description.toLowerCase().includes(q)) return true;
    return tl.params.some(
      (p) => p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q),
    );
  });
  return list.toSorted((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
});

function selectToolQuickFilter(next: ToolQuickFilter): void {
  toolFilter.value = toolFilter.value === next ? 'all' : next;
}

function isToolExpanded(id: string): boolean {
  return expandedToolIds.value.has(id);
}

function toggleToolExpanded(id: string): void {
  const next = new Set(expandedToolIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedToolIds.value = next;
}

function onToolSearchKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.key !== 'Escape') return;
  if (toolQuery.value) {
    event.stopPropagation();
    event.preventDefault();
    toolQuery.value = '';
  }
}

const classifiedCall = computed(() => {
  if (props.entity.kind !== 'item' || archetype.value !== 'tool_call') return null;
  return classifyToolCallPayload(props.entity.item);
});

const diffLineCounts = computed(() => {
  if (classifiedCall.value?.kind !== 'diff') return null;
  const { oldText, newText } = classifiedCall.value;
  return {
    delLines: oldText.length > 0 ? oldText.split('\n').length : 0,
    addLines: newText.length > 0 ? newText.split('\n').length : 0,
  };
});

const resultProvenance = computed(() => {
  if (props.entity.kind !== 'item' || archetype.value !== 'tool_result') return null;
  return buildToolResultProvenance(props.entity.item);
});

const mediaParts = computed<SessionContextItemPart[]>(() => {
  if (props.entity.kind !== 'item') return [];
  return props.entity.item.parts.filter((p) => p.kind === 'media');
});

const rawWireText = computed(() => {
  if (props.entity.kind === 'tools') {
    return filteredDialogTools.value
      .map((tl) => {
        const head = `${tl.name} (${sourceLabel(tl.source)}, ${formatTokens(tl.tokens)})`;
        const paramsText = tl.params
          .map(
            (p) =>
              `  - ${p.name}${p.required ? '' : '?'}: ${p.type}${p.description ? ` — ${p.description}` : ''}`,
          )
          .join('\n');
        return [head, tl.description, paramsText].filter(Boolean).join('\n');
      })
      .join('\n\n');
  }
  if (props.entity.kind === 'tool') {
    return props.entity.tool.description || props.entity.tool.name;
  }
  const { item } = props.entity;
  if (item.parts.length > 0) {
    const joined = item.parts
      .map((part) => contextPartText(part))
      .filter(Boolean)
      .join('\n\n');
    if (joined) return joined;
  }
  return item.preview;
});

const primaryTextBody = computed(() => {
  if (props.entity.kind !== 'item') return '';
  const { item } = props.entity;
  const textParts = item.parts
    .filter((p) => p.kind === 'text' || p.kind === 'think')
    .map((p) => p.text ?? '')
    .filter((s) => s.length > 0);
  if (textParts.length > 0) return textParts.join('\n\n');
  return item.preview;
});

const unwrappedArtifact = computed(() => {
  if (archetype.value !== 'skill' && archetype.value !== 'reminder') {
    return { body: primaryTextBody.value };
  }
  return unwrapContextEnvelope(primaryTextBody.value);
});

const outputAnalysis = computed(() => {
  if (archetype.value !== 'tool_result') {
    return { lines: [], hasNativeLineNumbers: false, formattedText: '' };
  }
  return analyzeOutputLines(primaryTextBody.value);
});

const writeLinesAnalysis = computed(() => {
  if (classifiedCall.value?.kind !== 'write') {
    return { lines: [], hasNativeLineNumbers: false, formattedText: '' };
  }
  return analyzeOutputLines(classifiedCall.value.content);
});

function serializeToolSchema(tool: SessionContextToolAuditItem): unknown {
  const raw = tool.raw_schema;
  if (raw && typeof raw === 'object' && Object.keys(raw as object).length > 0) {
    return raw;
  }
  return {
    name: tool.name,
    source: tool.source,
    description: tool.description,
    parameters: tool.params,
  };
}

const sourcePayload = computed<unknown>(() => {
  if (props.entity.kind === 'tools') {
    return filteredDialogTools.value.map(serializeToolSchema);
  }
  if (props.entity.kind === 'tool') {
    return serializeToolSchema(props.entity.tool);
  }
  const { item } = props.entity;
  if (item.parts.length === 1 && item.parts[0]?.data !== undefined) {
    return item.parts[0].data;
  }
  return {
    role: item.role,
    ...(item.segment ? { segment: item.segment } : {}),
    ...(item.name ? { name: item.name } : {}),
    ...(item.model ? { model: item.model } : {}),
    ...(item.tool_meta ? { tool_meta: item.tool_meta } : {}),
    parts: item.parts,
  };
});

const sourceJson = computed(() =>
  typeof sourcePayload.value === 'string'
    ? sourcePayload.value
    : (JSON.stringify(sourcePayload.value, null, 2) ?? ''),
);

const copyText = computed(() =>
  effectiveMode.value === 'source' ? sourceJson.value : rawWireText.value,
);

const copyTooltip = computed(() =>
  t(
    copyState.value === 'copied'
      ? 'inspector.copied'
      : copyState.value === 'failed'
        ? 'inspector.copyFailed'
        : effectiveMode.value === 'source'
          ? 'inspector.copyJson'
          : 'inspector.copyText',
  ),
);

function resetCopyState(): void {
  copyState.value = 'idle';
  clearTimeout(copyResetTimer);
}

async function copyCurrentView(): Promise<void> {
  if (!copyText.value) return;
  copyState.value = (await copyTextToClipboard(copyText.value)) ? 'copied' : 'failed';
  clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    copyState.value = 'idle';
  }, 1500);
}

const isAwaitingSystemHydration = computed(
  () =>
    Boolean(props.hydrating) &&
    props.entity.kind === 'item' &&
    props.entity.item.role === 'system' &&
    props.entity.item.parts.length <= 1,
);

function syncScrollPosition(): void {
  if (props.entity.kind === 'item' && props.entity.partIndex !== undefined) {
    const idx = props.entity.partIndex;
    activeSysPartIdx.value = idx;
    void nextTick(() => {
      const target = messageRoot.value?.querySelector<HTMLElement>(`[data-part-idx="${idx}"]`);
      target?.scrollIntoView({ block: 'start' });
    });
    return;
  }
  activeSysPartIdx.value = null;
  void nextTick(() => {
    if (bodyScrollRef.value?.viewport) {
      bodyScrollRef.value.viewport.scrollTop = 0;
    }
  });
}

watch(
  [
    entityIdentityKey,
    () => (props.entity.kind === 'item' ? props.entity.partIndex : undefined),
  ],
  () => {
    resetCopyState();
    sectionCopyIdx.value = null;
    showExtraResultArgs.value = false;
    if (props.entity.kind === 'item' && props.entity.item.role === 'system') {
      const len = props.entity.item.parts.length;
      if (len > 4) {
        const focusIdx = props.entity.partIndex ?? 0;
        const collapsed = new Set<number>();
        for (let i = 0; i < len; i += 1) {
          if (i !== focusIdx) collapsed.add(i);
        }
        collapsedSysParts.value = collapsed;
      } else {
        collapsedSysParts.value = new Set();
      }
    } else {
      collapsedSysParts.value = new Set();
    }
    if (props.entity.kind === 'tools') {
      toolQuery.value = '';
      toolFilter.value = 'all';
      expandedToolIds.value =
        props.entity.tools.length <= 3
          ? new Set(props.entity.tools.map((tl) => tl.id))
          : new Set();
    }
    syncScrollPosition();
  },
  { immediate: true },
);

watch(
  () => props.hydrating,
  (isHydrating, wasHydrating) => {
    if (
      wasHydrating &&
      !isHydrating &&
      props.entity.kind === 'item' &&
      props.entity.partIndex !== undefined
    ) {
      syncScrollPosition();
    }
  },
);

watch(effectiveMode, resetCopyState);

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const dialog = messageRoot.value?.closest<HTMLElement>('.ui-dialog');
  if (!dialog || dialog.inert) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement) {
    if (!dialog.contains(active) && active !== document.body) return;
    if (active.closest('input, textarea, [contenteditable="true"]')) return;
  }
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const now = Date.now();
  if (now - lastKeyNavigation < 140) return;
  lastKeyNavigation = now;
  if (event.key === 'ArrowLeft' && props.index > 0) {
    emit('navigate', -1);
  } else if (event.key === 'ArrowRight' && props.index >= 0 && props.index < props.total - 1) {
    emit('navigate', 1);
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  clearTimeout(copyResetTimer);
  clearTimeout(secCopyResetTimer);
});

function sourceLabel(source: 'builtin' | 'mcp' | 'user'): string {
  if (source === 'mcp') return t('inspector.profiler.sourceMcp');
  if (source === 'user') return t('inspector.profiler.sourceUser');
  return t('inspector.profiler.sourceBuiltin');
}

function splitPath(raw: string | undefined): { dir: string; base: string } {
  return splitDisplayPath(raw ?? '');
}

function hasInlineFields(fields: readonly StructuredArgField[]): boolean {
  return fields.some((f) => f.kind === 'scalar' || f.kind === 'path');
}

function inlineFieldsOf(fields: readonly StructuredArgField[]): StructuredArgField[] {
  return fields.filter((f) => f.kind === 'scalar' || f.kind === 'path');
}

function blockFieldsOf(fields: readonly StructuredArgField[]): StructuredArgField[] {
  return fields.filter((f) => f.kind === 'multiline' || f.kind === 'json');
}
</script>

<template>
  <Dialog
    open
    :aria-label="headerIdentity.ariaLabel"
    size="xl"
    height="fixed"
    level="grouped"
    :padded="false"
    panel-class="ctx-inspector-dialog"
    initial-focus=".context-message"
    @close="emit('close')"
  >
    <section
      ref="messageRoot"
      class="context-message"
      :data-context-role="roleName"
      :data-archetype="archetype"
      tabindex="-1"
    >
      <header class="message-header">
        <div class="header-identity">
          <template v-if="headerIdentity.codeTitle">
            <span class="dlg-role-pill">{{ roleBadgeLabel }}</span>
            <h2 class="message-title is-code">{{ headerIdentity.codeTitle }}</h2>
          </template>
          <h2 v-else class="message-title dlg-role-pill">{{ roleBadgeLabel }}</h2>

          <template v-if="entity.kind === 'tool'">
            <span
              v-if="entity.tool.source !== 'builtin'"
              class="tool-source-pill"
              :data-source="entity.tool.source"
            >
              {{ sourceLabel(entity.tool.source) }}
            </span>
            <span v-if="entity.tool.call_count > 0" class="tool-call-pill">
              {{ t('inspector.profiler.callCount', { n: entity.tool.call_count }) }}
            </span>
          </template>

          <template v-else-if="entity.kind === 'item'">
            <Badge
              v-if="entity.item.is_error"
              size="sm"
              variant="danger"
            >
              {{ t('inspector.profiler.statusError') }}
            </Badge>
            <span v-if="resolvedModel" class="header-model-label">{{ resolvedModel }}</span>
          </template>
        </div>

        <div class="header-controls">
          <Spinner v-if="hydrating" size="sm" />

          <Tooltip
            v-if="windowSharePct !== null"
            :text="t('inspector.profiler.shareOfWindow', { pct: windowSharePct })"
          >
            <span class="dlg-token-val is-hoverable">{{ formatTokens(entityTokens) }}</span>
          </Tooltip>
          <span v-else class="dlg-token-val">{{ formatTokens(entityTokens) }}</span>

          <div class="dlg-mode-switch" role="tablist" :aria-label="headerIdentity.ariaLabel">
            <button
              v-for="opt in modeOptions"
              :key="opt.value"
              type="button"
              role="tab"
              class="dlg-mode-btn"
              :class="{ 'is-active': effectiveMode === opt.value }"
              :aria-selected="effectiveMode === opt.value"
              @click="mode = opt.value"
            >
              {{ opt.label }}
            </button>
          </div>

          <IconButton
            size="xs"
            class="dlg-copy-icon"
            :class="{ 'is-copied': copyState === 'copied' }"
            :label="copyTooltip"
            :tooltip="copyTooltip"
            :disabled="!copyText"
            @click="copyCurrentView"
          >
            <Icon
              :name="copyState === 'copied' ? 'check' : copyState === 'failed' ? 'close' : 'copy'"
              size="sm"
            />
          </IconButton>

          <div v-if="total > 0" class="dlg-nav-group">
            <IconButton
              v-if="total > 1"
              size="xs"
              :label="t('inspector.previousItem')"
              :tooltip="t('inspector.previousItem')"
              :disabled="index <= 0"
              @click="emit('navigate', -1)"
            >
              <Icon name="chevron-left" size="sm" />
            </IconButton>
            <span v-if="index >= 0" class="message-position">
              {{ index + 1 }} / {{ total }}
            </span>
            <IconButton
              v-if="total > 1"
              size="xs"
              :label="t('inspector.nextItem')"
              :tooltip="t('inspector.nextItem')"
              :disabled="index < 0 || index >= total - 1"
              @click="emit('navigate', 1)"
            >
              <Icon name="chevron-right" size="sm" />
            </IconButton>
          </div>

          <IconButton
            size="xs"
            :label="t('inspector.closeDetail')"
            :tooltip="t('inspector.closeDetail')"
            @click="emit('close')"
          >
            <Icon name="close" size="sm" />
          </IconButton>
        </div>
      </header>

      <ScrollArea v-if="effectiveMode === 'readable'" ref="bodyScrollRef" class="message-body">
        <div v-if="isAwaitingSystemHydration" class="dialog-hydrating" role="status">
          <Skeleton width="92%" height="8px" />
          <Skeleton width="100%" height="8px" />
          <Skeleton width="84%" height="8px" />
          <Skeleton width="60%" height="8px" />
        </div>

        <div v-else-if="archetype === 'system' && entity.kind === 'item'" class="bespoke-body">
          <div v-if="systemSections.length > 1" class="sys-sections-stack">
            <article
              v-for="sec in systemSections"
              :key="sec.idx"
              :data-part-idx="sec.idx"
              class="sys-sec-item"
              :class="{ 'is-focused': activeSysPartIdx === sec.idx }"
            >
              <div class="sys-sec-head" @click="toggleSysSection(sec.idx)">
                <Icon
                  name="chevron-right"
                  size="sm"
                  class="sys-sec-chevron"
                  :class="{ 'is-open': !isSysSectionCollapsed(sec.idx) }"
                />
                <span class="sys-sec-title">{{ sec.title }}</span>
                <span
                  v-if="isSysSectionCollapsed(sec.idx) && sec.preview"
                  class="sys-sec-preview"
                >
                  {{ sec.preview }}
                </span>
                <span class="sys-sec-right">
                  <span v-if="sec.tokens !== undefined" class="sys-sec-tok">
                    {{ formatTokens(sec.tokens) }}
                  </span>
                  <IconButton
                    v-if="sec.text"
                    size="xs"
                    class="sys-sec-copy"
                    :label="t(sectionCopyIdx === sec.idx ? 'inspector.copied' : 'inspector.copyPart')"
                    :tooltip="t(sectionCopyIdx === sec.idx ? 'inspector.copied' : 'inspector.copyPart')"
                    @click.stop="copySysSection(sec.idx, sec.text)"
                  >
                    <Icon :name="sectionCopyIdx === sec.idx ? 'check' : 'copy'" size="sm" />
                  </IconButton>
                </span>
              </div>
              <div v-if="!isSysSectionCollapsed(sec.idx)" class="sys-sec-body">
                <Markdown v-if="sec.text" :text="sec.text" />
              </div>
            </article>
          </div>

          <div v-else class="editorial-doc">
            <Markdown v-if="primaryTextBody" :text="primaryTextBody" />
            <EmptyState v-else :title="t('inspector.emptyMessage')" />
          </div>
        </div>

        <div
          v-else-if="archetype === 'tools_catalog' && entity.kind === 'tools'"
          class="bespoke-body"
        >
          <div v-if="entity.tools.length > 1 && toolsStats" class="tools-toolbar">
            <div class="tools-quick-chips">
              <button
                type="button"
                class="quick-chip"
                :aria-pressed="toolFilter === 'all'"
                @click="toolFilter = 'all'"
              >
                <span>{{ t('inspector.profiler.sourceAll') }}</span>
                <span class="quick-chip-count">{{ toolsStats.totalCount }}</span>
              </button>

              <button
                v-if="toolsStats.mcpCount > 0"
                type="button"
                class="quick-chip is-mcp"
                :aria-pressed="toolFilter === 'mcp'"
                @click="selectToolQuickFilter('mcp')"
              >
                <span>{{ t('inspector.profiler.sourceMcp') }}</span>
                <span class="quick-chip-count">
                  {{ toolsStats.mcpCount }} · {{ formatTokens(toolsStats.mcpTok) }}
                </span>
              </button>

              <button
                v-if="toolsStats.hasMixedSources && toolsStats.builtinCount > 0"
                type="button"
                class="quick-chip"
                :aria-pressed="toolFilter === 'builtin'"
                @click="selectToolQuickFilter('builtin')"
              >
                <span>{{ t('inspector.profiler.sourceBuiltin') }}</span>
                <span class="quick-chip-count">{{ toolsStats.builtinCount }}</span>
              </button>

              <button
                v-if="toolsStats.userCount > 0"
                type="button"
                class="quick-chip"
                :aria-pressed="toolFilter === 'user'"
                @click="selectToolQuickFilter('user')"
              >
                <span>{{ t('inspector.profiler.sourceUser') }}</span>
                <span class="quick-chip-count">{{ toolsStats.userCount }}</span>
              </button>

              <button
                v-if="hasCollectionCallCounts && toolsStats.usedCount > 0"
                type="button"
                class="quick-chip is-used"
                :aria-pressed="toolFilter === 'used'"
                @click="selectToolQuickFilter('used')"
              >
                <span>
                  {{ t('inspector.profiler.usedToolsChip', { n: toolsStats.usedCount }) }}
                </span>
              </button>

              <button
                v-if="hasCollectionCallCounts && toolsStats.unusedCount > 0"
                type="button"
                class="quick-chip"
                :aria-pressed="toolFilter === 'unused'"
                @click="selectToolQuickFilter('unused')"
              >
                <span>
                  {{ t('inspector.profiler.unusedToolsChip', { n: toolsStats.unusedCount }) }}
                </span>
                <span class="quick-chip-count">{{ formatTokens(toolsStats.unusedTok) }}</span>
              </button>

              <button
                v-if="toolsStats.addedCount > 0"
                type="button"
                class="quick-chip is-added"
                :aria-pressed="toolFilter === 'added'"
                @click="selectToolQuickFilter('added')"
              >
                <span>
                  {{ t('inspector.profiler.addedToolsChip', { n: toolsStats.addedCount }) }}
                </span>
              </button>
            </div>

            <label class="tools-search-box">
              <Icon name="search" size="sm" class="tools-search-icon" />
              <input
                v-model="toolQuery"
                type="text"
                class="tools-search-input"
                :placeholder="t('inspector.profiler.searchToolsPlaceholder')"
                @keydown="onToolSearchKeydown"
              />
              <button
                v-if="toolQuery"
                type="button"
                class="tools-search-clear"
                :aria-label="t('inspector.clearSearch')"
                @click.prevent="toolQuery = ''"
              >
                <Icon name="close" size="sm" />
              </button>
            </label>
          </div>

          <EmptyState
            v-if="filteredDialogTools.length === 0"
            :title="t('inspector.noMatches')"
          />

          <div v-else class="tools-card-list">
            <div
              v-for="tool in filteredDialogTools"
              :key="tool.id"
              class="tool-card-box"
              :class="{ 'is-open': isToolExpanded(tool.id) }"
              :data-tool-id="tool.id"
              :data-tool-name="tool.name"
            >
              <button
                type="button"
                class="tool-card-head"
                :aria-expanded="isToolExpanded(tool.id)"
                @click="toggleToolExpanded(tool.id)"
              >
                <Icon
                  name="chevron-right"
                  size="sm"
                  class="tool-card-chevron"
                  :class="{ 'is-open': isToolExpanded(tool.id) }"
                />
                <code
                  class="tool-card-name"
                  :class="{ 'is-unused': hasCollectionCallCounts && tool.call_count === 0 }"
                >{{ tool.name }}</code>
                <code
                  v-if="entity.addedToolNames?.has(tool.name)"
                  class="diff-chip is-added"
                >+</code>
                <span
                  v-if="tool.source !== 'builtin'"
                  class="tool-source-pill"
                  :data-source="tool.source"
                >
                  {{ sourceLabel(tool.source) }}
                </span>
                <span
                  v-if="hasCollectionCallCounts && tool.call_count > 0"
                  class="tool-call-pill"
                >
                  {{ t('inspector.profiler.callCount', { n: tool.call_count }) }}
                </span>
                <span
                  v-if="!isToolExpanded(tool.id) && tool.description"
                  class="tool-card-summary"
                >
                  {{ firstLinePreview(tool.description) }}
                </span>
                <span class="tool-card-right">
                  <span class="tool-card-tokens">{{ formatTokens(tool.tokens) }}</span>
                </span>
              </button>

              <div v-if="isToolExpanded(tool.id)" class="tool-card-detail">
                <div v-if="tool.description" class="tool-desc-md">
                  <Markdown :text="tool.description" />
                </div>
                <div v-if="tool.params.length > 0" class="param-spec-section">
                  <div class="param-spec-title">
                    {{ t('inspector.profiler.paramsHeader', { n: tool.params.length }) }}
                  </div>
                  <div class="param-spec-list">
                    <div
                      v-for="param in tool.params"
                      :key="param.name"
                      class="param-spec-row"
                    >
                      <div class="param-sig-line">
                        <code class="param-sig-name">
                          {{ param.name }}<span v-if="!param.required" class="param-sig-opt">?</span>
                        </code>
                        <code class="param-sig-type">{{ param.type }}</code>
                        <span v-if="param.required" class="param-sig-req">
                          {{ t('inspector.requiredParameter') }}
                        </span>
                      </div>
                      <div v-if="param.description" class="param-sig-desc">
                        {{ param.description }}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div
          v-else-if="archetype === 'single_tool' && entity.kind === 'tool'"
          class="bespoke-body"
        >
          <div v-if="entity.tool.description" class="editorial-doc is-compact">
            <Markdown :text="entity.tool.description" />
          </div>

          <div v-if="entity.tool.params.length > 0" class="param-spec-card">
            <div class="param-spec-title">
              {{ t('inspector.profiler.paramsHeader', { n: entity.tool.params.length }) }}
            </div>
            <div class="param-spec-list">
              <div
                v-for="param in entity.tool.params"
                :key="param.name"
                class="param-spec-row"
              >
                <div class="param-sig-line">
                  <code class="param-sig-name">
                    {{ param.name }}<span v-if="!param.required" class="param-sig-opt">?</span>
                  </code>
                  <code class="param-sig-type">{{ param.type }}</code>
                  <span v-if="param.required" class="param-sig-req">
                    {{ t('inspector.requiredParameter') }}
                  </span>
                </div>
                <div v-if="param.description" class="param-sig-desc">
                  {{ param.description }}
                </div>
              </div>
            </div>
          </div>

          <EmptyState
            v-if="!entity.tool.description && entity.tool.params.length === 0 && !hydrating"
            :title="t('inspector.emptyMessage')"
          />
        </div>

        <div
          v-else-if="archetype === 'tool_call' && classifiedCall"
          class="bespoke-body"
        >
          <template v-if="classifiedCall.kind === 'shell'">
            <div v-if="classifiedCall.description" class="call-intent-caption">
              {{ classifiedCall.description }}
            </div>
            <div class="call-terminal-well">
              <span class="terminal-prompt" aria-hidden="true">$</span>
              <pre class="terminal-cmd-text">{{ classifiedCall.command }}</pre>
            </div>
            <div
              v-if="hasInlineFields(classifiedCall.restFields)"
              class="call-inline-pills"
            >
              <span
                v-for="f in inlineFieldsOf(classifiedCall.restFields)"
                :key="f.key"
                class="call-kv-pill"
              >
                <code class="kv-key">{{ f.key }}</code>
                <span class="kv-val">{{ f.scalarText }}</span>
              </span>
            </div>
            <div
              v-for="bf in blockFieldsOf(classifiedCall.restFields)"
              :key="bf.key"
              class="call-block-field"
            >
              <div class="call-block-label">
                <code>{{ bf.key }}</code>
              </div>
              <pre v-if="bf.kind === 'multiline'" class="code-plain-pre">{{ bf.blockText }}</pre>
              <div v-else class="tree-pad">
                <JsonTree :value="bf.jsonValue" root />
              </div>
            </div>
          </template>

          <template v-else-if="classifiedCall.kind === 'diff'">
            <div v-if="classifiedCall.filePath || diffLineCounts" class="call-target-banner">
              <template v-if="classifiedCall.filePath">
                <Icon name="file-text" size="sm" class="target-icon" />
                <code class="target-path">
                  <span class="path-dir">{{ splitPath(classifiedCall.filePath).dir }}</span><span class="path-base">{{ splitPath(classifiedCall.filePath).base }}</span>
                </code>
              </template>
              <span class="target-right-group">
                <span v-if="classifiedCall.replaceAll" class="target-flag-pill">
                  {{ t('inspector.profiler.replaceAllBadge') }}
                </span>
                <code v-if="diffLineCounts && diffLineCounts.delLines > 0" class="diff-chip is-removed">
                  −{{ diffLineCounts.delLines }}
                </code>
                <code v-if="diffLineCounts && diffLineCounts.addLines > 0" class="diff-chip is-added">
                  +{{ diffLineCounts.addLines }}
                </code>
              </span>
            </div>

            <div class="call-diff-stack">
              <div v-if="classifiedCall.oldText.length > 0" class="diff-pane is-del">
                <div class="diff-pane-head">
                  <span class="diff-sign">−</span>
                  <span>{{ t('inspector.profiler.diffRemoved') }}</span>
                </div>
                <pre class="diff-pane-code">{{ classifiedCall.oldText }}</pre>
              </div>
              <div v-if="classifiedCall.newText.length > 0" class="diff-pane is-add">
                <div class="diff-pane-head">
                  <span class="diff-sign">+</span>
                  <span>{{ t('inspector.profiler.diffAdded') }}</span>
                </div>
                <pre class="diff-pane-code">{{ classifiedCall.newText }}</pre>
              </div>
            </div>

            <div
              v-if="hasInlineFields(classifiedCall.restFields)"
              class="call-inline-pills"
            >
              <span
                v-for="f in inlineFieldsOf(classifiedCall.restFields)"
                :key="f.key"
                class="call-kv-pill"
              >
                <code class="kv-key">{{ f.key }}</code>
                <span class="kv-val">{{ f.scalarText }}</span>
              </span>
            </div>
          </template>

          <template v-else-if="classifiedCall.kind === 'write'">
            <div class="call-target-banner">
              <Icon name="file-text" size="sm" class="target-icon" />
              <code class="target-path">
                <span class="path-dir">{{ splitPath(classifiedCall.filePath).dir }}</span><span class="path-base">{{ splitPath(classifiedCall.filePath).base }}</span>
              </code>
              <span
                v-if="writeLinesAnalysis.lines.length > 1"
                class="meta-faint target-right"
              >
                {{ t('inspector.profiler.linesCount', { n: writeLinesAnalysis.lines.length }) }}
              </span>
            </div>

            <div class="code-well is-wrapped">
              <div
                v-if="writeLinesAnalysis.lines.length > 1"
                class="code-lines"
                :class="{ 'has-gutter': !writeLinesAnalysis.hasNativeLineNumbers }"
              >
                <div
                  v-for="(line, lIdx) in writeLinesAnalysis.lines"
                  :key="lIdx"
                  class="code-line"
                >{{ line || '\n' }}</div>
              </div>
              <pre v-else class="code-plain-pre">{{ classifiedCall.content }}</pre>
            </div>
          </template>

          <template v-else>
            <div v-if="classifiedCall.targetField" class="call-target-banner">
              <code class="target-key">{{ classifiedCall.targetField.key }}</code>
              <code v-if="classifiedCall.targetField.kind === 'path'" class="target-path">
                <span class="path-dir">{{ splitPath(classifiedCall.targetField.scalarText).dir }}</span><span class="path-base">{{ splitPath(classifiedCall.targetField.scalarText).base }}</span>
              </code>
              <code v-else class="target-scalar">{{ classifiedCall.targetField.scalarText }}</code>
            </div>

            <div
              v-if="hasInlineFields(classifiedCall.fields)"
              class="call-arg-sheet"
            >
              <div
                v-for="f in inlineFieldsOf(classifiedCall.fields)"
                :key="f.key"
                class="call-arg-row"
              >
                <code class="call-arg-key">{{ f.key }}</code>
                <code v-if="f.kind === 'path'" class="call-arg-val">
                  <span class="path-dir">{{ splitPath(f.scalarText).dir }}</span><span class="path-base">{{ splitPath(f.scalarText).base }}</span>
                </code>
                <code v-else class="call-arg-val">{{ f.scalarText }}</code>
              </div>
            </div>

            <div
              v-for="bf in blockFieldsOf(classifiedCall.fields)"
              :key="bf.key"
              class="call-block-field"
            >
              <div class="call-block-label">
                <code>{{ bf.key }}</code>
              </div>
              <div v-if="bf.kind === 'multiline'" class="call-multiline-body">
                <Markdown :text="bf.blockText ?? ''" />
              </div>
              <div v-else class="tree-pad">
                <JsonTree :value="bf.jsonValue" root />
              </div>
            </div>

            <div
              v-if="classifiedCall.rawFallback !== undefined"
              class="call-block-field"
            >
              <div class="tree-pad">
                <JsonTree :value="classifiedCall.rawFallback" root />
              </div>
            </div>

            <EmptyState
              v-if="
                !classifiedCall.targetField &&
                classifiedCall.fields.length === 0 &&
                classifiedCall.rawFallback === undefined
              "
              :title="t('inspector.profiler.noParams')"
            />
          </template>
        </div>

        <div
          v-else-if="archetype === 'tool_result' && entity.kind === 'item'"
          class="bespoke-body"
        >
          <div class="tool-output-card" :class="{ 'is-error': entity.item.is_error }">
            <div
              v-if="
                resultProvenance &&
                (resultProvenance.command ||
                  resultProvenance.inlineFields.length > 0 ||
                  resultProvenance.extraFields.length > 0 ||
                  entity.item.tool_meta?.duration_ms !== undefined ||
                  (entity.item.line_count && entity.item.line_count > 1))
              "
              class="tool-output-head"
            >
              <div class="output-prov-left">
                <code v-if="resultProvenance.command" class="prov-cmd">
                  <span class="prov-dollar" aria-hidden="true">$</span>
                  {{ resultProvenance.command }}
                </code>
                <template v-else-if="resultProvenance.inlineFields.length > 0">
                  <span
                    v-for="f in resultProvenance.inlineFields"
                    :key="f.key"
                    class="prov-kv"
                  >
                    <code class="prov-key">{{ f.key }}</code>
                    <code v-if="f.kind === 'path'" class="prov-val">
                      <span class="path-dir">{{ splitPath(f.scalarText).dir }}</span><span class="path-base">{{ splitPath(f.scalarText).base }}</span>
                    </code>
                    <code v-else class="prov-val">{{ f.scalarText }}</code>
                  </span>
                </template>

                <button
                  v-if="resultProvenance.extraFields.length > 0"
                  type="button"
                  class="prov-extra-btn"
                  :aria-expanded="showExtraResultArgs"
                  @click="showExtraResultArgs = !showExtraResultArgs"
                >
                  {{ t('inspector.profiler.argsToggle', { n: resultProvenance.extraFields.length }) }}
                </button>
              </div>

              <div class="output-prov-right">
                <span v-if="entity.item.tool_meta?.duration_ms !== undefined" class="meta-faint">
                  {{ formatDurationMs(entity.item.tool_meta.duration_ms) }}
                </span>
                <span v-if="entity.item.line_count && entity.item.line_count > 1" class="meta-faint">
                  {{ t('inspector.profiler.linesCount', { n: entity.item.line_count }) }}
                </span>
              </div>
            </div>

            <div
              v-if="showExtraResultArgs && resultProvenance && resultProvenance.extraFields.length > 0"
              class="output-extra-args"
            >
              <div
                v-for="ef in resultProvenance.extraFields"
                :key="ef.key"
                class="extra-arg-item"
              >
                <code class="prov-key">{{ ef.key }}</code>
                <pre v-if="ef.kind === 'multiline'" class="code-plain-pre">{{ ef.blockText }}</pre>
                <code v-else-if="ef.scalarText !== undefined" class="prov-val">{{ ef.scalarText }}</code>
                <JsonTree v-else :value="ef.jsonValue" root />
              </div>
            </div>

            <div v-if="outputAnalysis.formattedText" class="code-well is-flush is-wrapped">
              <div
                v-if="outputAnalysis.lines.length > 1"
                class="code-lines"
                :class="{ 'has-gutter': !outputAnalysis.hasNativeLineNumbers }"
              >
                <div
                  v-for="(line, lIdx) in outputAnalysis.lines"
                  :key="lIdx"
                  class="code-line"
                >{{ line || '\n' }}</div>
              </div>
              <pre v-else class="code-plain-pre">{{ outputAnalysis.formattedText }}</pre>
            </div>

            <div v-if="mediaParts.length > 0" class="media-parts-list">
              <div v-for="(mp, mIdx) in mediaParts" :key="mIdx" class="media-part-card">
                <div class="media-part-head">
                  <span>{{ t('inspector.attachmentData') }}</span>
                  <code v-if="mp.name">{{ mp.name }}</code>
                  <span class="meta-faint">{{ t('inspector.mediaHint') }}</span>
                </div>
                <div class="tree-pad">
                  <JsonTree :value="mp.data" root />
                </div>
              </div>
            </div>

            <EmptyState
              v-if="!outputAnalysis.formattedText && mediaParts.length === 0"
              :title="t('inspector.emptyMessage')"
            />
          </div>
        </div>

        <div v-else-if="archetype === 'thinking'" class="bespoke-body">
          <div v-if="primaryTextBody" class="thinking-rail-surface">
            <Markdown :text="primaryTextBody" />
          </div>
          <EmptyState v-else :title="t('inspector.emptyMessage')" />
        </div>

        <div
          v-else-if="(archetype === 'reply' || archetype === 'user') && entity.kind === 'item'"
          class="bespoke-body"
        >
          <div v-if="primaryTextBody" class="editorial-doc">
            <Markdown :text="primaryTextBody" />
          </div>
          <div v-if="mediaParts.length > 0" class="media-parts-list">
            <div v-for="(mp, mIdx) in mediaParts" :key="mIdx" class="media-part-card">
              <div class="media-part-head">
                <span>{{ t('inspector.attachmentData') }}</span>
                <code v-if="mp.name">{{ mp.name }}</code>
                <span v-if="archetype === 'user'" class="meta-faint">{{ t('inspector.mediaHint') }}</span>
              </div>
              <div class="tree-pad">
                <JsonTree :value="mp.data" root />
              </div>
            </div>
          </div>
          <EmptyState
            v-if="!primaryTextBody && mediaParts.length === 0"
            :title="t('inspector.emptyMessage')"
          />
        </div>

        <div
          v-else-if="
            (archetype === 'compaction' || archetype === 'skill' || archetype === 'reminder') &&
            entity.kind === 'item'
          "
          class="bespoke-body"
        >
          <div
            v-if="archetype === 'compaction'"
            class="artifact-banner is-compaction"
          >
            <span class="artifact-glyph" aria-hidden="true">✂</span>
            <span class="artifact-label">
              {{ t('inspector.profiler.compactionCheckpoint') }}
            </span>
            <span
              v-if="delta && delta.removed_items.length > 0"
              class="artifact-note"
            >
              · {{ t('inspector.profiler.compactionReplaced', { n: delta.removed_items.length }) }}
            </span>
          </div>

          <div v-if="unwrappedArtifact.body" class="editorial-doc">
            <Markdown :text="unwrappedArtifact.body" />
          </div>
          <EmptyState v-else :title="t('inspector.emptyMessage')" />
        </div>

        <div v-else-if="entity.kind === 'item'" class="bespoke-body">
          <template v-if="entity.item.parts.length > 0">
            <div
              v-for="(part, idx) in entity.item.parts"
              :key="idx"
              :data-part-idx="idx"
              class="part-anchor"
            >
              <ContextPartView :part="part" :role="entity.item.role" />
            </div>
          </template>
          <div v-else-if="rawWireText" class="editorial-doc">
            <Markdown :text="rawWireText" />
          </div>
          <EmptyState v-else :title="t('inspector.emptyMessage')" />
        </div>
      </ScrollArea>

      <ScrollArea v-else-if="effectiveMode === 'raw'" ref="bodyScrollRef" class="message-body">
        <div class="bespoke-body">
          <pre v-if="rawWireText" class="raw-wire-pre">{{ rawWireText }}</pre>
          <EmptyState v-else :title="t('inspector.emptyMessage')" />
        </div>
      </ScrollArea>

      <ScrollArea v-else ref="bodyScrollRef" class="message-body" orientation="both">
        <div v-if="typeof sourcePayload === 'object' && sourcePayload !== null" class="tree-pad">
          <JsonTree :value="sourcePayload" root />
        </div>
        <pre v-else class="raw-wire-pre">{{ sourceJson }}</pre>
      </ScrollArea>
    </section>
  </Dialog>
</template>

<style scoped>
:global(.ui-dialog.ctx-inspector-dialog) {
  width: min(760px, calc(100vw - var(--space-8)));
  height: min(680px, calc(100vh - var(--space-10)));
}

.context-message {
  --insp-grid-line: color-mix(in srgb, var(--color-text) 8%, transparent);
  --insp-card-bd: color-mix(in srgb, var(--color-text) 10%, transparent);
  --insp-ruby: var(--color-context-compaction);
  --insp-ruby-soft: color-mix(in srgb, var(--color-context-compaction) 10%, var(--color-bg));
  --insp-ruby-bd: color-mix(in srgb, var(--color-context-compaction) 30%, transparent);
  --role-ink: var(--context-color, var(--color-text-muted));
  --role-fill-soft: color-mix(in srgb, var(--context-color, var(--color-text-muted)) 8%, var(--color-bg));

  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--color-bg);
  font-family: var(--font-ui);
  font-variant-numeric: proportional-nums;
  font-size: var(--text-xs);
  color: var(--color-text);
}

.context-message[data-context-role="system"] {
  --role-ink: var(--color-text-muted);
  --role-fill-soft: var(--color-fill-1);
}

.context-message:focus {
  outline: none;
}

.message-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 42px;
  padding: var(--space-1-5) var(--space-3) var(--space-1-5) var(--space-4);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  background: var(--color-bg);
}

.header-identity {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.dlg-role-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  border: none;
  background: var(--role-fill-soft);
  color: var(--role-ink);
  font-size: 11px;
  font-weight: var(--weight-medium);
  line-height: 1.35;
  white-space: nowrap;
}

.message-title.is-code {
  margin: 0;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.header-model-label {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--color-text-faint);
}

.header-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
}

.dlg-token-val {
  color: var(--color-text-muted);
  font-size: 11.5px;
  font-weight: var(--weight-section-label);
  white-space: nowrap;
}

.dlg-token-val.is-hoverable {
  text-decoration-line: underline;
  text-decoration-style: dashed;
  text-decoration-color: color-mix(in srgb, currentColor 42%, transparent);
  text-underline-offset: 2.5px;
  text-decoration-thickness: 1px;
}

.dlg-token-val.is-hoverable:hover {
  color: var(--color-text);
  text-decoration-color: currentColor;
}

.dlg-mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding-inline: 2px;
}

.dlg-mode-btn {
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
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.dlg-mode-btn:hover {
  color: var(--color-text);
  background: var(--color-hover);
}

.dlg-mode-btn.is-active {
  background: color-mix(in srgb, var(--color-text) 7%, transparent);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.dlg-mode-btn:focus-visible {
  outline: none;
  box-shadow: inset var(--p-focus-ring);
}

.dlg-copy-icon.is-copied {
  color: var(--color-success);
}

.dlg-nav-group {
  display: inline-flex;
  align-items: center;
  gap: 1px;
}

.message-position {
  padding-inline: 3px;
  color: var(--color-text-faint);
  font-size: 10.5px;
  white-space: nowrap;
}

.meta-faint {
  color: var(--color-text-faint);
  font-size: 11px;
}

.diff-chip {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-xs);
  font-family: var(--font-ui);
  font-size: 10.5px;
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

.message-body {
  flex: 1;
  min-height: 0;
}

.dialog-hydrating {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-5);
}

.dialog-hydrating :deep(.ui-skeleton) {
  background: var(--color-fill-2);
}

.bespoke-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  min-width: 0;
}

.sys-sections-stack {
  display: flex;
  flex-direction: column;
}

.sys-sec-item {
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
}

.sys-sec-item:last-child {
  border-bottom: none;
}

.sys-sec-head {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-height: 30px;
  margin-inline: -6px;
  padding: 4px 6px;
  border-radius: var(--radius-xs);
  cursor: pointer;
  user-select: none;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.sys-sec-head:hover {
  background: var(--color-hover);
}

.sys-sec-item.is-focused > .sys-sec-head {
  background: var(--color-accent-soft);
}

.sys-sec-chevron {
  flex: none;
  margin-left: -2px;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}

.sys-sec-chevron.is-open {
  transform: rotate(90deg);
}

.sys-sec-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.sys-sec-preview {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-faint);
  font-size: 11px;
}

.sys-sec-right {
  margin-left: auto;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
}

.sys-sec-tok {
  color: var(--color-text-muted);
  font-size: 11px;
}

.sys-sec-copy {
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.sys-sec-head:hover .sys-sec-copy,
.sys-sec-copy:focus-visible {
  opacity: 1;
}

.sys-sec-body {
  padding: var(--space-2) 0 var(--space-3) var(--space-4);
  user-select: text;
}

.tools-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-bottom: var(--space-2);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
}

.tools-quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.quick-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: var(--radius-xs);
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.quick-chip:hover {
  background: var(--color-hover);
  color: var(--color-text);
}

.quick-chip[aria-pressed="true"] {
  background: color-mix(in srgb, var(--color-text) 8%, transparent);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.quick-chip.is-mcp[aria-pressed="true"] {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}

.quick-chip.is-used[aria-pressed="true"],
.quick-chip.is-added[aria-pressed="true"] {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.quick-chip-count {
  color: var(--color-text-faint);
  font-size: 10.5px;
}

.tools-search-box {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  width: 180px;
  max-width: 100%;
  height: 24px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
}

.tools-search-box:focus-within {
  box-shadow: var(--p-focus-ring);
}

.tools-search-icon {
  flex: none;
  color: var(--color-text-faint);
}

.tools-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: 11px;
}

.tools-search-input::placeholder {
  color: var(--color-text-faint);
}

.tools-search-clear {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  cursor: pointer;
}

.tools-search-clear:hover {
  color: var(--color-text);
}

.tools-card-list {
  display: flex;
  flex-direction: column;
}

.tool-card-box {
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
}

.tool-card-box:last-child {
  border-bottom: none;
}

.tool-card-head {
  width: calc(100% + 12px);
  margin-inline: -6px;
  min-height: 29px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px 6px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-xs);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.tool-card-head:hover {
  background: var(--color-hover);
}

.tool-card-head:focus {
  outline: none;
}

.tool-card-head:focus-visible {
  box-shadow: inset var(--p-focus-ring);
}

.tool-card-chevron {
  flex: none;
  margin-left: -2px;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}

.tool-card-chevron.is-open {
  transform: rotate(90deg);
}

.tool-card-name {
  flex: none;
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.tool-card-name.is-unused {
  color: var(--color-text-muted);
  font-weight: var(--weight-regular);
}

.tool-source-pill {
  flex: none;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-faint);
  font-size: 10px;
  line-height: 1.35;
}

.tool-source-pill[data-source="mcp"] {
  color: var(--color-accent);
  background: var(--color-accent-soft);
}

.tool-call-pill {
  flex: none;
  padding: 1px 5px;
  border-radius: var(--radius-full);
  background: var(--color-success-soft);
  color: var(--color-success);
  font-family: var(--font-ui);
  font-size: 10px;
  font-weight: var(--weight-medium);
}

.tool-card-summary {
  flex: 1;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tool-card-right {
  margin-left: auto;
  flex: none;
  padding-left: var(--space-2);
}

.tool-card-tokens {
  min-width: 38px;
  text-align: right;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
}

.tool-card-detail {
  padding: var(--space-1) 0 var(--space-3) var(--space-4);
}

.tool-desc-md {
  padding-bottom: var(--space-2);
  user-select: text;
}

.param-spec-section {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  overflow: hidden;
}

.param-spec-card {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  overflow: hidden;
  background: var(--color-bg);
}

.param-spec-title {
  padding: var(--space-1) var(--space-3);
  background: var(--color-fill-1);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: var(--weight-medium);
}

.param-spec-list {
  display: flex;
  flex-direction: column;
}

.param-spec-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-1-5) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  user-select: text;
}

.param-spec-row:last-child {
  border-bottom: none;
}

.param-sig-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.param-sig-name {
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.param-sig-opt {
  color: var(--color-text-faint);
  font-weight: var(--weight-regular);
}

.param-sig-type {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-accent);
}

.param-sig-req {
  font-size: 10.5px;
  color: var(--color-warning);
  font-weight: var(--weight-medium);
}

.param-sig-desc {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.call-intent-caption {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}

.call-terminal-well {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-fill-1);
  tab-size: 2;
  user-select: text;
}

.terminal-prompt {
  flex: none;
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  line-height: var(--leading-normal);
  color: var(--color-accent);
  user-select: none;
}

.terminal-cmd-text {
  margin: 0;
  flex: 1;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  line-height: var(--leading-normal);
  color: var(--color-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.call-inline-pills {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1-5);
}

.call-kv-pill {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-1-5);
  padding: 2px var(--space-2);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  font-size: 11px;
  user-select: text;
}

.kv-key {
  font-family: var(--font-mono);
  color: var(--color-text-muted);
}

.kv-val {
  font-family: var(--font-mono);
  color: var(--color-text);
  overflow-wrap: anywhere;
}

.call-target-banner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: var(--space-1-5) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-fill-1);
  user-select: text;
}

.target-icon {
  flex: none;
  color: var(--color-text-muted);
}

.target-key {
  flex: none;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background: var(--color-bg);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-muted);
}

.target-path,
.target-scalar {
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  color: var(--color-text);
  overflow-wrap: anywhere;
}

.path-dir {
  color: var(--color-text-muted);
}

.path-base {
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.target-right-group {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
}

.target-flag-pill {
  padding: 1px 6px;
  border-radius: var(--radius-xs);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: 10.5px;
}

.target-right {
  margin-left: auto;
}

.call-diff-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.diff-pane {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  overflow: hidden;
  tab-size: 2;
  user-select: text;
}

.diff-pane.is-del {
  border-color: var(--color-danger-bd);
  background: var(--color-diff-del-bg);
}

.diff-pane.is-add {
  border-color: var(--color-success-bd);
  background: var(--color-diff-add-bg);
}

.diff-pane-head {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  padding: 3px var(--space-3);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  font-size: 11px;
  font-weight: var(--weight-medium);
  user-select: none;
}

.diff-pane.is-del .diff-pane-head {
  color: var(--color-danger);
}

.diff-pane.is-add .diff-pane-head {
  color: var(--color-success);
}

.diff-sign {
  font-family: var(--font-mono);
  font-weight: var(--weight-semibold);
}

.diff-pane-code {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  line-height: var(--leading-normal);
  color: var(--color-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.call-arg-sheet {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  background: var(--color-bg);
  overflow: hidden;
}

.call-arg-row {
  display: grid;
  grid-template-columns: minmax(96px, max-content) minmax(0, 1fr);
  gap: var(--space-3);
  padding: var(--space-1-5) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  font-size: var(--code-font-size);
  user-select: text;
}

.call-arg-row:last-child {
  border-bottom: none;
}

.call-arg-key {
  font-family: var(--font-mono);
  color: var(--color-text-muted);
}

.call-arg-val {
  font-family: var(--font-mono);
  color: var(--color-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.call-block-field {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  background: var(--color-bg);
  overflow: hidden;
}

.call-block-label {
  padding: var(--space-1) var(--space-3);
  background: var(--color-fill-1);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-muted);
}

.call-multiline-body {
  padding: var(--space-3);
  user-select: text;
}

.tool-output-card {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  background: var(--color-well);
  overflow: hidden;
}

.tool-output-card.is-error {
  border-color: var(--color-danger-bd);
}

.tool-output-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: var(--space-1-5) var(--space-3);
  background: var(--color-bg);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
}

.tool-output-card.is-error .tool-output-head {
  background: var(--color-danger-soft);
  border-bottom-color: var(--color-danger-bd);
}

.output-prov-left {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  user-select: text;
}

.prov-cmd {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--color-text);
  overflow-wrap: anywhere;
}

.prov-dollar {
  margin-right: 4px;
  color: var(--color-accent);
  user-select: none;
}

.prov-kv {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.prov-key {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-text-faint);
}

.prov-val {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--color-text);
  overflow-wrap: anywhere;
}

.prov-extra-btn {
  height: 20px;
  padding: 0 6px;
  border-radius: var(--radius-xs);
  border: none;
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 10.5px;
  cursor: pointer;
}

.prov-extra-btn:hover {
  color: var(--color-text);
  background: var(--color-hover);
}

.output-prov-right {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.output-extra-args {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--color-bg);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  user-select: text;
}

.extra-arg-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.code-well {
  border-radius: var(--radius-sm);
  background: var(--color-fill-1);
  overflow-x: auto;
  tab-size: 2;
  user-select: text;
}

.code-well.is-flush {
  border-radius: 0;
  background: transparent;
}

.code-lines {
  counter-reset: ctxline;
  padding: var(--space-2) 0;
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  line-height: var(--leading-normal);
}

.code-line {
  padding: 0 var(--space-3);
  white-space: pre;
}

.code-well.is-wrapped .code-line {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.code-lines.has-gutter .code-line {
  counter-increment: ctxline;
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: var(--space-2);
  padding-left: var(--space-2);
}

.code-lines.has-gutter .code-line::before {
  content: counter(ctxline);
  text-align: right;
  color: var(--color-text-faint);
  font-size: 10.5px;
  user-select: none;
}

.code-plain-pre {
  margin: 0;
  padding: var(--space-3);
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  line-height: var(--leading-normal);
  color: var(--color-text);
  tab-size: 2;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.thinking-rail-surface {
  padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3);
  border-left: 2px solid var(--color-line);
  color: color-mix(in srgb, var(--color-text) 86%, transparent);
  user-select: text;
}

.editorial-doc {
  user-select: text;
}

.editorial-doc :deep(.md-code-block) {
  border-color: var(--insp-grid-line);
  background: var(--color-fill-1);
  box-shadow: none;
}

.editorial-doc :deep(.md-code-header) {
  background: transparent;
  border-bottom-color: var(--insp-grid-line);
}

.artifact-banner.is-compaction {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  padding: var(--space-1-5) var(--space-3);
  border-radius: var(--radius-xs);
  border: var(--p-hairline) solid var(--insp-ruby-bd);
  background: var(--insp-ruby-soft);
  font-size: 11px;
}

.artifact-glyph {
  flex: none;
  color: var(--insp-ruby);
  font-weight: var(--weight-semibold);
}

.artifact-label {
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.artifact-note {
  color: var(--color-text-muted);
}

.media-parts-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.media-part-card {
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--insp-card-bd);
  background: var(--color-bg);
  overflow: hidden;
}

.media-part-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  background: var(--color-fill-1);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  font-size: 11px;
  color: var(--color-text-muted);
}

.tree-pad {
  padding: var(--space-3);
  user-select: text;
}

.raw-wire-pre {
  margin: 0;
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-fill-1);
  font: var(--code-font-size) var(--font-mono);
  line-height: var(--leading-relaxed);
  tab-size: 2;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  color: var(--color-text);
}
</style>
