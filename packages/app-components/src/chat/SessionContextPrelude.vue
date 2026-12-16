<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, Input } from '@moonshot-ai/app-ui';
import type { ModelContextSnapshot, ModelContextTool } from '@moonshot-ai/app-core/conversation';
import { formatTokens } from '@moonshot-ai/app-core/lib';
import { useHistoryState } from './historyState';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

interface PromptSection {
  readonly index: number;
  readonly title?: string;
  readonly text: string;
}

const props = defineProps<{
  snapshot: ModelContextSnapshot;
}>();

const { t } = useI18n();

const systemOpen = useHistoryState('context-prelude:system', false);
const toolsOpen = useHistoryState('context-prelude:tools', false);
const openSections = ref<ReadonlySet<number>>(new Set([0]));
const openTools = ref<ReadonlySet<string>>(new Set());
const toolQuery = ref('');

const systemPrompt = computed(() => props.snapshot.system_prompt ?? '');
const tools = computed<readonly ModelContextTool[]>(() => props.snapshot.tools ?? []);

const sections = computed<PromptSection[]>(() => {
  const result: PromptSection[] = [];
  let title: string | undefined;
  let lines: string[] = [];
  let fenced = false;
  const push = (): void => {
    const text = lines.join('\n').trim();
    if (title !== undefined || text.length > 0) result.push({ index: result.length, title, text });
  };
  for (const line of systemPrompt.value.split('\n')) {
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    if (!fenced && line.startsWith('# ')) {
      push();
      title = line.slice(2).trim();
      lines = [];
    } else {
      lines.push(line);
    }
  }
  push();
  return result;
});

const allSectionsOpen = computed(() => sections.value.length > 0 && openSections.value.size >= sections.value.length);
const sectionsLabel = computed(() => t('inspector.debug.sectionsCount', { n: sections.value.length }));
const systemSize = computed(() => charsLabel(systemPrompt.value.length));
const systemPreview = computed(() =>
  sections.value.flatMap((section) => (section.title === undefined ? [] : [section.title])).slice(0, 5).join(' · '),
);

const toolsText = computed(() => JSON.stringify(tools.value, null, 2));
const toolsSize = computed(() => charsLabel(toolsText.value.length));
const toolsPreview = computed(() => {
  const names = tools.value.slice(0, 6).map((tool) => tool.name);
  return tools.value.length > 6 ? `${names.join(', ')}, +${tools.value.length - 6}` : names.join(', ');
});
const filteredTools = computed(() => {
  const needle = toolQuery.value.trim().toLowerCase();
  if (needle.length === 0) return tools.value;
  return tools.value.filter(
    (tool) => tool.name.toLowerCase().includes(needle) || tool.description.toLowerCase().includes(needle),
  );
});

function charsLabel(count: number): string {
  return t('inspector.debug.chars', { n: formatTokens(count) });
}

function toolSchema(tool: ModelContextTool): string {
  return JSON.stringify(tool, null, 2);
}

function toggleSection(index: number): void {
  const next = new Set(openSections.value);
  if (next.has(index)) next.delete(index);
  else next.add(index);
  openSections.value = next;
}

function toggleAllSections(): void {
  openSections.value = allSectionsOpen.value ? new Set() : new Set(sections.value.map((section) => section.index));
}

function toggleTool(name: string): void {
  const next = new Set(openTools.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  openTools.value = next;
}
</script>

<template>
  <div class="context-prelude" data-context-prelude>
    <ToolDisclosure v-if="systemPrompt" status="ok" :open="systemOpen" expandable @toggle="systemOpen = !systemOpen">
      <template #leading>
        <Icon name="sliders" size="sm" />
      </template>
      <span class="tl-name">{{ t('inspector.debug.systemPrompt') }}</span>
      <Badge size="sm" variant="neutral">{{ sectionsLabel }}</Badge>
      <span v-if="systemPreview" class="tl-dim">{{ systemPreview }}</span>
      <template #trailing>
        <span class="tl-chip">{{ systemSize }}</span>
      </template>
      <template #body>
        <ToolPanel :title="t('inspector.debug.systemPrompt')" :meta="`${sectionsLabel} · ${systemSize}`" :copy-text="systemPrompt" compact>
          <template v-if="sections.length > 1" #actions>
            <button type="button" class="cp-act-btn" @click.stop="toggleAllSections">
              {{ allSectionsOpen ? t('inspector.debug.collapseSections') : t('inspector.debug.expandSections') }}
            </button>
          </template>
          <div class="cp-list">
            <div v-for="section in sections" :key="section.index" class="cp-row" :class="{ open: openSections.has(section.index) }">
              <button type="button" class="cp-head" :aria-expanded="openSections.has(section.index)" @click="toggleSection(section.index)">
                <Icon class="cp-caret" name="chevron-right" size="sm" aria-hidden="true" />
                <span class="cp-title">{{ section.title === undefined ? t('inspector.debug.unnamedSection') : `# ${section.title}` }}</span>
                <span class="cp-size">{{ charsLabel(section.text.length) }}</span>
              </button>
              <pre v-if="openSections.has(section.index)" class="tp-pre cp-body">{{ section.text }}</pre>
            </div>
          </div>
        </ToolPanel>
      </template>
    </ToolDisclosure>

    <ToolDisclosure v-if="tools.length > 0" status="ok" :open="toolsOpen" expandable @toggle="toolsOpen = !toolsOpen">
      <template #leading>
        <Icon name="tool" size="sm" />
      </template>
      <span class="tl-name">{{ t('inspector.debug.toolDefinitions') }}</span>
      <Badge size="sm" variant="neutral">{{ tools.length }}</Badge>
      <span class="tl-dim">{{ toolsPreview }}</span>
      <template #trailing>
        <span class="tl-chip">{{ toolsSize }}</span>
      </template>
      <template #body>
        <ToolPanel :title="t('inspector.debug.toolDefinitions')" :meta="`${tools.length} · ${toolsSize}`" :copy-text="toolsText" compact>
          <div class="cp-tools">
            <div @click.stop>
              <Input v-model="toolQuery" size="xs" type="search" :placeholder="t('inspector.debug.filterToolsPlaceholder')" />
            </div>
            <div v-if="filteredTools.length === 0" class="cp-empty">{{ t('inspector.debug.noMatchingTools') }}</div>
            <div v-else class="cp-list">
              <div v-for="tool in filteredTools" :key="tool.name" class="cp-row" :class="{ open: openTools.has(tool.name) }">
                <button type="button" class="cp-head" :aria-expanded="openTools.has(tool.name)" @click="toggleTool(tool.name)">
                  <Icon class="cp-caret" name="chevron-right" size="sm" aria-hidden="true" />
                  <span class="cp-tool-name">{{ tool.name }}</span>
                  <span class="cp-tool-desc">{{ tool.description }}</span>
                  <span class="cp-size">{{ charsLabel(toolSchema(tool).length) }}</span>
                </button>
                <pre v-if="openTools.has(tool.name)" class="tp-pre cp-body">{{ toolSchema(tool) }}</pre>
              </div>
            </div>
          </div>
        </ToolPanel>
      </template>
    </ToolDisclosure>
  </div>
</template>

<style scoped>
.context-prelude {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: var(--space-3);
  margin-bottom: var(--space-1);
  border-bottom: var(--p-hairline) dashed var(--color-line);
}

.cp-act-btn {
  padding: 2px 8px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  cursor: pointer;
}
.cp-act-btn:hover {
  color: var(--color-text);
}

.cp-empty {
  padding: var(--space-2) 0;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
}

.cp-tools {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.cp-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 420px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.cp-row {
  flex-shrink: 0;
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  border: var(--p-hairline) solid var(--color-line);
  overflow: hidden;
}

.cp-head {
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
.cp-head:hover {
  background: var(--color-fill-1);
}

.cp-caret {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.cp-row.open .cp-caret {
  transform: rotate(90deg);
}

.cp-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-medium);
}

.cp-size {
  flex: none;
  color: var(--color-text-faint);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}

.cp-body {
  padding: 8px 10px;
  border-top: var(--p-hairline) solid var(--color-line);
}

.cp-tool-name {
  flex: none;
  color: var(--color-text);
  font-family: var(--font-mono);
  font-weight: var(--weight-medium);
}

.cp-tool-desc {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}
</style>
