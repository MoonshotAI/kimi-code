<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  Icon,
  IconButton,
  ScrollArea,
  SegmentedControl,
  Skeleton,
  Spinner,
} from '@moonshot-ai/app-ui';
import { Markdown } from '@moonshot-ai/app-markdown';
import {
  copyTextToClipboard,
  formatTokenEstimate,
  modelDisplayName,
} from '@moonshot-ai/app-core/lib';
import type { AppModel } from '@moonshot-ai/app-core/api';
import ContextPartView from './ContextPartView.vue';
import JsonTree from './JsonTree.vue';
import { contextPartText } from './contextCopy';
import {
  formatCompactArgValue,
  formatDurationMs,
  presentProfilerItem,
  type InspectableEntity,
} from './contextProfilerHelpers';

const props = defineProps<{
  entity: InspectableEntity;
  index: number;
  total: number;
  hydrating?: boolean;
  models?: readonly AppModel[];
}>();

const emit = defineEmits<{
  close: [];
  navigate: [direction: -1 | 1];
  jumpExchange: [exchangeId: string];
}>();

const { t } = useI18n();
const mode = ref<'readable' | 'markdown' | 'source'>('readable');
const messageRoot = ref<HTMLElement>();
const bodyScrollRef = ref<{ viewport: HTMLElement | null } | null>(null);
const copyState = ref<'idle' | 'copied' | 'failed'>('idle');
let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
let lastKeyNavigation = 0;

const roleName = computed(() =>
  props.entity.kind === 'tool' ? 'definition' : props.entity.item.role,
);

const entityTokens = computed(() =>
  props.entity.kind === 'tool' ? props.entity.tool.tokens : props.entity.item.tokens,
);

const resolvedModel = computed(() => {
  if (props.entity.kind !== 'item') return undefined;
  const raw = props.entity.item.model;
  if (!raw) return undefined;
  return modelDisplayName(raw, props.models) ?? raw;
});

const hasMarkdownCandidate = computed(() => {
  if (props.entity.kind !== 'item') return false;
  const { item } = props.entity;
  if (item.segment === 'tool_call') return false;
  return item.parts.some((p) => p.kind === 'text' || p.kind === 'think');
});

const modeOptions = computed(() => {
  const opts = [{ value: 'readable', label: t('inspector.profiler.viewReadable') }];
  if (hasMarkdownCandidate.value) {
    opts.push({ value: 'markdown', label: t('inspector.profiler.viewMarkdown') });
  }
  opts.push({ value: 'source', label: t('inspector.sourceCode') });
  return opts;
});

const effectiveMode = computed(() => {
  if (mode.value === 'markdown' && !hasMarkdownCandidate.value) return 'readable';
  return mode.value;
});

const dialogTitle = computed(() => {
  if (props.entity.kind === 'tool') {
    return `${t('inspector.role.definition')} · ${props.entity.tool.name}`;
  }
  const { item } = props.entity;
  const roleLabel =
    item.role === 'assistant' && item.segment
      ? t(`inspector.segment.${item.segment}`, t(`inspector.role.${item.role}`, item.role))
      : t(`inspector.role.${item.role}`, item.role);
  const pres = presentProfilerItem(item, (key, params) =>
    typeof params === 'string' ? t(key, params) : t(key, params ?? {}),
  );
  const detailSuffix =
    item.role === 'system'
      ? ''
      : (pres.codeLabel
          ? pres.secondaryText
            ? `${pres.codeLabel} · ${pres.secondaryText}`
            : pres.codeLabel
          : '');
  return [roleLabel, detailSuffix].filter(Boolean).join(' · ');
});

const argEntries = computed(() => {
  if (props.entity.kind !== 'item') return [];
  const args = props.entity.item.tool_meta?.args;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  return Object.entries(args as Record<string, unknown>).map(([key, val]) => ({
    key,
    value: formatCompactArgValue(val),
  }));
});

const isArgsOnlyCall = computed(() => {
  if (props.entity.kind !== 'item') return false;
  const { item } = props.entity;
  return (
    item.segment === 'tool_call' &&
    argEntries.value.length > 0 &&
    item.parts.every((p) => p.kind === 'function')
  );
});

const readableText = computed(() => {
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

const sourcePayload = computed<unknown>(() => {
  if (props.entity.kind === 'tool') {
    const { tool } = props.entity;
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
  effectiveMode.value === 'source' ? sourceJson.value : readableText.value,
);

const copyLabel = computed(() =>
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
    void nextTick(() => {
      const target = messageRoot.value?.querySelector<HTMLElement>(`[data-part-idx="${idx}"]`);
      target?.scrollIntoView({ block: 'start' });
    });
    return;
  }
  void nextTick(() => {
    if (bodyScrollRef.value?.viewport) {
      bodyScrollRef.value.viewport.scrollTop = 0;
    }
  });
}

watch(
  [
    () => props.entity.kind,
    () => (props.entity.kind === 'tool' ? props.entity.tool.id : props.entity.item.id),
    () => (props.entity.kind === 'item' ? props.entity.partIndex : undefined),
  ],
  () => {
    resetCopyState();
    syncScrollPosition();
  },
  { immediate: true },
);

watch(
  () => props.hydrating,
  (isHydrating, wasHydrating) => {
    if (wasHydrating && !isHydrating && props.entity.kind === 'item' && props.entity.partIndex !== undefined) {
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
});

function sourceLabel(source: 'builtin' | 'mcp' | 'user'): string {
  if (source === 'mcp') return t('inspector.profiler.sourceMcp');
  if (source === 'user') return t('inspector.profiler.sourceUser');
  return t('inspector.profiler.sourceBuiltin');
}
</script>

<template>
  <Dialog
    open
    :aria-label="dialogTitle"
    size="lg"
    height="fixed"
    :padded="false"
    initial-focus=".context-message"
    @close="emit('close')"
  >
    <section
      ref="messageRoot"
      class="context-message"
      :data-context-role="roleName"
      tabindex="-1"
    >
      <header class="message-header">
        <span class="role-marker" />
        <h2 class="message-title">{{ dialogTitle }}</h2>
        <span v-if="total > 0 && index >= 0" class="message-position">
          {{ index + 1 }} / {{ total }}
        </span>
        <IconButton
          v-if="total > 1"
          size="sm"
          :label="t('inspector.previousItem')"
          :tooltip="t('inspector.previousItem')"
          :disabled="index <= 0"
          @click="emit('navigate', -1)"
        >
          <Icon name="chevron-left" size="sm" />
        </IconButton>
        <IconButton
          v-if="total > 1"
          size="sm"
          :label="t('inspector.nextItem')"
          :tooltip="t('inspector.nextItem')"
          :disabled="index < 0 || index >= total - 1"
          @click="emit('navigate', 1)"
        >
          <Icon name="chevron-right" size="sm" />
        </IconButton>
        <IconButton
          size="sm"
          :label="t('inspector.closeDetail')"
          :tooltip="t('inspector.closeDetail')"
          @click="emit('close')"
        >
          <Icon name="close" size="sm" />
        </IconButton>
      </header>

      <div class="message-toolbar">
        <SegmentedControl
          :model-value="effectiveMode"
          :options="modeOptions"
          size="xs"
          :aria-label="dialogTitle"
          @update:model-value="(v) => (mode = v as 'readable' | 'markdown' | 'source')"
        />

        <div class="message-actions">
          <Spinner v-if="hydrating" size="sm" />

          <template v-if="entity.kind === 'item'">
            <Badge v-if="entity.item.is_error" size="sm" variant="danger">
              {{ t('inspector.profiler.statusError') }}
            </Badge>
            <button
              v-if="entity.item.entered_seq !== undefined && entity.item.entered_exchange_id"
              type="button"
              class="meta-jump-btn"
              @click="emit('jumpExchange', entity.item.entered_exchange_id)"
            >
              #{{ entity.item.entered_seq }}
            </button>
            <span v-if="resolvedModel" class="meta-model">{{ resolvedModel }}</span>
            <span v-if="entity.item.line_count && entity.item.line_count > 1" class="meta-faint">
              {{ t('inspector.profiler.linesCount', { n: entity.item.line_count }) }}
            </span>
            <span v-if="entity.item.tool_meta?.duration_ms !== undefined" class="meta-faint">
              {{ formatDurationMs(entity.item.tool_meta.duration_ms) }}
            </span>
          </template>

          <template v-else>
            <span class="meta-faint">{{ sourceLabel(entity.tool.source) }}</span>
            <span v-if="entity.tool.call_count > 0" class="meta-faint">
              {{ t('inspector.profiler.callCount', { n: entity.tool.call_count }) }}
            </span>
          </template>

          <span class="message-tokens">{{ formatTokenEstimate(entityTokens) }}</span>

          <Button size="xs" variant="text" :disabled="!copyText" @click="copyCurrentView">
            <Icon
              :name="copyState === 'copied' ? 'check' : copyState === 'failed' ? 'close' : 'copy'"
              size="sm"
            />
            {{ copyLabel }}
          </Button>
        </div>
      </div>

      <ScrollArea v-if="effectiveMode === 'readable'" ref="bodyScrollRef" class="message-body">
        <div v-if="isAwaitingSystemHydration" class="dialog-hydrating" role="status">
          <Skeleton width="92%" height="8px" />
          <Skeleton width="100%" height="8px" />
          <Skeleton width="84%" height="8px" />
          <Skeleton width="60%" height="8px" />
        </div>

        <div v-else-if="entity.kind === 'tool'" class="tool-view">
          <div v-if="entity.tool.description" class="tool-section">
            <div class="prose">{{ entity.tool.description }}</div>
          </div>
          <div v-if="entity.tool.params.length > 0" class="tool-section">
            <div class="section-title">
              {{ t('inspector.toolParameters') }} · {{ entity.tool.params.length }}
            </div>
            <div
              v-for="param in entity.tool.params"
              :key="param.name"
              class="parameter-row"
            >
              <div class="parameter-head">
                <code>{{ param.name }}</code>
                <span class="parameter-type">{{ param.type }}</span>
                <Badge size="sm" :variant="param.required ? 'info' : 'neutral'">
                  {{ t(param.required ? 'inspector.requiredParameter' : 'inspector.optionalParameter') }}
                </Badge>
              </div>
              <div v-if="param.description" class="parameter-description">
                {{ param.description }}
              </div>
            </div>
          </div>
          <EmptyState
            v-else-if="!entity.tool.description && !hydrating"
            :title="t('inspector.emptyMessage')"
          />
        </div>

        <div v-else class="part-list">
          <div v-if="argEntries.length > 0" class="tool-section">
            <div class="section-title">{{ t('inspector.toolParameters') }}</div>
            <div class="args-table">
              <div v-for="entry in argEntries" :key="entry.key" class="arg-row">
                <code class="arg-key">{{ entry.key }}</code>
                <span class="arg-val">{{ entry.value }}</span>
              </div>
            </div>
          </div>

          <template v-if="!isArgsOnlyCall">
            <template v-if="entity.item.parts.length > 1 || entity.item.role === 'system'">
              <div
                v-for="(part, idx) in entity.item.parts"
                :key="idx"
                :data-part-idx="idx"
                class="part-anchor"
                :class="{ 'is-focused': entity.partIndex === idx }"
              >
                <ContextPartView :part="part" :role="entity.item.role" />
              </div>
            </template>
            <div v-else-if="entity.item.parts.length === 1 && entity.item.parts[0]!.kind === 'function'" class="tool-section">
              <div class="tree-pad">
                <JsonTree :value="entity.item.parts[0]!.data" root />
              </div>
            </div>
            <div v-else-if="readableText" class="dialog-prose">{{ readableText }}</div>
            <EmptyState v-else :title="t('inspector.emptyMessage')" />
          </template>
        </div>
      </ScrollArea>

      <ScrollArea v-else-if="effectiveMode === 'markdown'" ref="bodyScrollRef" class="message-body">
        <div class="md-container">
          <Markdown v-if="readableText" :text="readableText" />
          <EmptyState v-else :title="t('inspector.emptyMessage')" />
        </div>
      </ScrollArea>

      <ScrollArea v-else ref="bodyScrollRef" class="message-body" orientation="both">
        <div v-if="typeof sourcePayload === 'object' && sourcePayload !== null" class="tree-pad">
          <JsonTree :value="sourcePayload" root />
        </div>
        <pre v-else class="source-pre">{{ sourceJson }}</pre>
      </ScrollArea>
    </section>
  </Dialog>
</template>

<style scoped>
.context-message {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  font-family: var(--font-ui);
  font-variant-numeric: proportional-nums;
  font-size: var(--text-xs);
  color: var(--color-text);
}

.context-message:focus {
  outline: none;
}

.message-header {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
}

.role-marker {
  width: var(--space-2);
  height: var(--space-2);
  background: var(--context-color, var(--color-text-muted));
  border-radius: var(--radius-context-segment);
  flex: none;
}

.message-title {
  margin: 0;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
}

.message-position {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.message-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding: var(--space-1-5) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: var(--color-fill-1);
}

.message-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-left: auto;
}

.meta-jump-btn {
  padding: 0 var(--space-1-5);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xs);
  background: var(--color-bg);
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  cursor: pointer;
}

.meta-jump-btn:hover {
  color: var(--color-text);
  border-color: var(--color-line-strong);
}

.meta-model {
  color: var(--color-text-muted);
  font-size: 11px;
}

.meta-faint {
  color: var(--color-text-faint);
  font-size: 11px;
}

.message-tokens {
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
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

.part-list,
.tool-view {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
}

.part-anchor.is-focused :deep(.part-box) {
  border-color: var(--color-accent-bd);
}

.tool-section {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--color-bg);
}

.section-title {
  padding: var(--space-1) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: 11px;
}

.prose {
  padding: var(--space-3);
  color: var(--color-text);
  font: var(--text-xs) var(--font-ui);
  line-height: var(--leading-relaxed);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.dialog-prose {
  padding: var(--space-1) var(--space-1);
  color: var(--color-text);
  font: var(--text-xs) var(--font-ui);
  line-height: var(--leading-relaxed);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.args-table {
  display: flex;
  flex-direction: column;
}

.arg-row {
  display: grid;
  grid-template-columns: minmax(76px, max-content) minmax(0, 1fr);
  gap: var(--space-3);
  padding: var(--space-1-5) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
  font-size: 11.5px;
  user-select: text;
}

.arg-row:last-child {
  border-bottom: none;
}

.arg-key {
  font-family: var(--font-mono);
  color: var(--color-text-muted);
}

.arg-val {
  font-family: var(--font-mono);
  color: var(--color-text);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.parameter-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
  user-select: text;
}

.parameter-row:last-child {
  border-bottom: 0;
}

.parameter-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.parameter-head code {
  color: var(--color-text);
  font-family: var(--font-mono);
}

.parameter-type {
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}

.parameter-description {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.md-container {
  padding: var(--space-3) var(--space-4);
  user-select: text;
}

.tree-pad {
  padding: var(--space-3);
  user-select: text;
}

.source-pre {
  margin: 0;
  padding: var(--space-3);
  font: var(--text-xs) var(--font-mono);
  line-height: var(--leading-relaxed);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  color: var(--color-text);
}
</style>
