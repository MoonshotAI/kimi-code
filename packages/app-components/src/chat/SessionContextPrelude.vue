<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, Input } from '@moonshot-ai/app-ui';
import { DebugContextEnsureDetailKey } from '@moonshot-ai/app-client/composables';
import {
  formatTokenEstimate,
  type DebugSessionPrelude,
  type DebugToolDefinitionItem,
} from '@moonshot-ai/app-core/lib';
import { useHistoryState } from './historyState';
import ContextCueRow from './ContextCueRow.vue';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

const props = defineProps<{
  prelude: DebugSessionPrelude;
}>();

const { t } = useI18n();
const ensureDetail = inject(DebugContextEnsureDetailKey, undefined);

const sysOpen = useHistoryState('debug-prelude:system', false);
const toolsOpen = useHistoryState('debug-prelude:tools', false);
const openSections = ref<Set<number>>(new Set([0]));
const openToolIds = ref<Set<string>>(new Set());
const toolQuery = ref('');

function tokenEstimateLabel(tokens: number | undefined): string {
  return tokens !== undefined && tokens > 0 ? formatTokenEstimate(tokens) : '';
}

const systemSectionsLabel = computed(() => {
  const count = props.prelude.systemPrompt?.sectionCount ?? 0;
  return count > 0 ? t('inspector.debug.sectionsCount', { n: count }) : '';
});

const systemTokensLabel = computed(() => tokenEstimateLabel(props.prelude.systemPrompt?.tokens));
const toolsTokensLabel = computed(() => tokenEstimateLabel(props.prelude.tools?.tokens));

const allSectionsOpen = computed(() => {
  const total = props.prelude.systemPrompt?.sections.length ?? 0;
  return total > 0 && openSections.value.size >= total;
});

const filteredTools = computed<readonly DebugToolDefinitionItem[]>(() => {
  const list = props.prelude.tools?.items ?? [];
  const needle = toolQuery.value.trim().toLowerCase();
  if (!needle) return list;
  return list.filter(
    (entry) =>
      entry.name.toLowerCase().includes(needle) ||
      entry.description.toLowerCase().includes(needle),
  );
});

function toggleSystem(): void {
  const next = !sysOpen.value;
  sysOpen.value = next;
  if (next && props.prelude.systemPrompt) {
    ensureDetail?.(props.prelude.systemPrompt.itemId);
  }
}

function toggleTools(): void {
  toolsOpen.value = !toolsOpen.value;
}

function toggleSection(index: number): void {
  const next = new Set(openSections.value);
  if (next.has(index)) next.delete(index);
  else next.add(index);
  openSections.value = next;
}

function toggleAllSections(): void {
  const sections = props.prelude.systemPrompt?.sections ?? [];
  if (allSectionsOpen.value) {
    openSections.value = new Set();
  } else {
    openSections.value = new Set(sections.map((section) => section.index));
  }
}

function toggleToolSchema(tool: DebugToolDefinitionItem): void {
  const next = new Set(openToolIds.value);
  if (next.has(tool.id)) {
    next.delete(tool.id);
  } else {
    next.add(tool.id);
    if (!tool.schemaText) ensureDetail?.(tool.id);
  }
  openToolIds.value = next;
}
</script>

<template>
  <div class="debug-prelude" data-debug-prelude>
    <ToolDisclosure
      v-if="prelude.systemPrompt"
      status="ok"
      :open="sysOpen"
      expandable
      @toggle="toggleSystem"
    >
      <template #leading>
        <Icon name="sliders" size="sm" />
      </template>
      <span class="tl-name">{{ t('inspector.debug.systemPrompt') }}</span>
      <Badge v-if="systemSectionsLabel" size="sm" variant="neutral">{{ systemSectionsLabel }}</Badge>
      <span v-if="prelude.systemPrompt.preview" class="tl-dim">{{ prelude.systemPrompt.preview }}</span>
      <template #trailing>
        <span v-if="systemTokensLabel" class="tl-chip">{{ systemTokensLabel }}</span>
      </template>
      <template #body>
        <ToolPanel
          :title="t('inspector.debug.systemPrompt')"
          :meta="[systemSectionsLabel, systemTokensLabel].filter(Boolean).join(' · ')"
          :copy-text="prelude.systemPrompt.rawText"
          compact
        >
          <template v-if="prelude.systemPrompt.sections.length > 1" #actions>
            <button type="button" class="dp-act-btn" @click.stop="toggleAllSections">
              {{
                allSectionsOpen
                  ? t('inspector.debug.collapseSections')
                  : t('inspector.debug.expandSections')
              }}
            </button>
          </template>
          <div v-if="prelude.systemPrompt.loading && prelude.systemPrompt.sections.length === 0" class="dp-loading">
            {{ t('inspector.debug.loadingDetail') }}
          </div>
          <div v-else-if="prelude.systemPrompt.sections.length > 0" class="dp-sections">
            <div
              v-for="section in prelude.systemPrompt.sections"
              :key="section.index"
              class="dp-sec"
              :class="{ open: openSections.has(section.index) }"
            >
              <button
                type="button"
                class="dp-sec-head"
                :aria-expanded="openSections.has(section.index)"
                @click="toggleSection(section.index)"
              >
                <Icon class="dp-sec-car" name="chevron-right" size="sm" aria-hidden="true" />
                <span class="dp-sec-title">
                  {{ section.title ? `# ${section.title}` : t('inspector.debug.unnamedSection') }}
                </span>
                <span v-if="section.tokens" class="dp-sec-tok">{{ formatTokenEstimate(section.tokens) }}</span>
              </button>
              <pre v-if="openSections.has(section.index)" class="tp-pre dp-sec-body">{{ section.text }}</pre>
            </div>
          </div>
          <pre v-else class="tp-pre dp-scroll">{{ prelude.systemPrompt.rawText }}</pre>
        </ToolPanel>
      </template>
    </ToolDisclosure>

    <ToolDisclosure
      v-if="prelude.tools"
      status="ok"
      :open="toolsOpen"
      expandable
      @toggle="toggleTools"
    >
      <template #leading>
        <Icon name="tool" size="sm" />
      </template>
      <span class="tl-name">{{ t('inspector.debug.toolDefinitions') }}</span>
      <Badge size="sm" variant="neutral">{{ prelude.tools.count }}</Badge>
      <span v-if="prelude.tools.preview" class="tl-dim">{{ prelude.tools.preview }}</span>
      <template #trailing>
        <span v-if="toolsTokensLabel" class="tl-chip">{{ toolsTokensLabel }}</span>
      </template>
      <template #body>
        <ToolPanel
          :title="t('inspector.debug.toolDefinitions')"
          :meta="[String(prelude.tools.count), toolsTokensLabel].filter(Boolean).join(' · ')"
          compact
        >
          <div class="dp-tools-wrap">
            <div @click.stop>
              <Input
                v-model="toolQuery"
                size="xs"
                type="search"
                :placeholder="t('inspector.debug.filterToolsPlaceholder')"
              />
            </div>
            <div v-if="filteredTools.length === 0" class="dp-empty">
              {{ t('inspector.debug.noMatchingTools') }}
            </div>
            <div v-else class="dp-tools-list">
              <div
                v-for="tool in filteredTools"
                :key="tool.id"
                class="dp-tool-item"
                :class="{ open: openToolIds.has(tool.id) }"
              >
                <button
                  type="button"
                  class="dp-tool-head"
                  :aria-expanded="openToolIds.has(tool.id)"
                  @click="toggleToolSchema(tool)"
                >
                  <Icon class="dp-sec-car" name="chevron-right" size="sm" aria-hidden="true" />
                  <span class="dp-tool-name">{{ tool.name }}</span>
                  <span class="dp-tool-desc">{{ tool.description }}</span>
                  <span v-if="tool.tokens > 0" class="dp-sec-tok">{{ formatTokenEstimate(tool.tokens) }}</span>
                </button>
                <div v-if="openToolIds.has(tool.id)" class="dp-tool-body">
                  <div v-if="tool.loading && !tool.schemaText" class="dp-loading">
                    {{ t('inspector.debug.loadingDetail') }}
                  </div>
                  <ToolPanel
                    v-else-if="tool.schemaText"
                    :title="tool.name"
                    :meta="tokenEstimateLabel(tool.tokens)"
                    :copy-text="tool.schemaText"
                    compact
                  >
                    <pre class="tp-pre">{{ tool.schemaText }}</pre>
                  </ToolPanel>
                </div>
              </div>
            </div>
          </div>
        </ToolPanel>
      </template>
    </ToolDisclosure>

    <ContextCueRow
      v-for="cue in prelude.orphanCues"
      :key="cue.id"
      :cue="cue"
    />
  </div>
</template>

<style scoped>
.debug-prelude {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: var(--space-3);
  margin-bottom: var(--space-1);
  border-bottom: var(--p-hairline) dashed var(--color-line);
}

.dp-act-btn {
  padding: 2px 8px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  cursor: pointer;
}
.dp-act-btn:hover {
  color: var(--color-text);
}

.dp-loading,
.dp-empty {
  padding: var(--space-2) 0;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
}

.dp-sections {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 420px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.dp-sec,
.dp-tool-item {
  flex-shrink: 0;
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  border: var(--p-hairline) solid var(--color-line);
  overflow: hidden;
}

.dp-sec-head,
.dp-tool-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  text-align: left;
  cursor: pointer;
}
.dp-sec-head:hover,
.dp-tool-head:hover {
  background: var(--color-fill-1);
}

.dp-sec-car {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.dp-sec.open .dp-sec-car,
.dp-tool-item.open .dp-sec-car {
  transform: rotate(90deg);
}

.dp-sec-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-medium);
}

.dp-sec-tok {
  flex: none;
  color: var(--color-text-faint);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}

.dp-sec-body {
  padding: 8px 10px;
  border-top: var(--p-hairline) solid var(--color-line);
}

.dp-tool-body {
  padding: var(--space-1-5);
  border-top: var(--p-hairline) solid var(--color-line);
}

.dp-scroll {
  max-height: 360px;
  overflow-y: auto;
}

.dp-tools-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.dp-tools-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 360px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.dp-tool-name {
  flex: none;
  color: var(--color-text);
  font-family: var(--font-mono);
  font-weight: var(--weight-medium);
}

.dp-tool-desc {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}
</style>
