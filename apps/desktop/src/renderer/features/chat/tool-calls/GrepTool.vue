<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '../../../ui';
import OutputPanel from './OutputPanel.vue';
import { parseGrepMatches, parseGrepToolArgs, type GrepMatch } from './toolArgs';
import { useToolCard, useToolCardExpansion, type ToolCardProps } from './useToolCard';
import ToolDisclosure from './ToolDisclosure.vue';
import ToolPanel from './ToolPanel.vue';

const props = withDefaults(defineProps<ToolCardProps>(), { mobile: false });
const { t } = useI18n();
const { panelApi, status, kind, args, argText } = useToolCard(props, t);
const isContentSearch = computed(() => kind.value === 'grep');
const parsedArgs = computed(() => parseGrepToolArgs(args.value));
const pattern = computed(() => parsedArgs.value.pattern);
const scope = computed(() => parsedArgs.value.scope);

const matches = computed<GrepMatch[]>(() => parseGrepMatches(props.tool.output));

const resultCount = computed(() => matches.value.length);
const canExpand = computed(() => resultCount.value > 0);
const { open } = useToolCardExpansion(props, canExpand);

function openMatch(match: GrepMatch): void {
  if (!match.path) return;
  panelApi?.openFile({ path: match.path, line: match.line });
}
</script>

<template>
  <ToolDisclosure :status="status" :open="open" :expandable="canExpand" @toggle="open = !open">
    <template #leading><Icon name="search" size="sm" /></template>
    <span class="tl-name">{{ t(isContentSearch ? 'tools.label.grep' : 'tools.label.search') }}</span>
    <span v-if="pattern" class="tl-mono">{{ pattern }}</span>
    <span v-else-if="argText" class="tl-dim">{{ argText }}</span>
    <span v-if="scope" class="tl-faint">{{ scope }}</span>
    <template #trailing>
      <span v-if="resultCount > 0" class="tl-chip">{{ t('tools.chip.results', { count: resultCount }) }}</span>
    </template>
    <template #body>
      <ToolPanel scroll>
        <div v-if="isContentSearch" class="match-list">
          <button
            v-for="(match, i) in matches"
            :key="i"
            class="match-row tp-mono-row"
            :class="{ link: match.path }"
            type="button"
            :data-file-path="match.path || undefined"
            @click="openMatch(match)"
          >
            <span v-if="match.path" class="mref">{{ match.path }}:{{ match.line }}</span>
            <span class="mtext">{{ match.text }}</span>
          </button>
        </div>
        <OutputPanel v-else :lines="tool.output" />
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.tp:has(.match-list) {
  padding-left: var(--space-2);
  padding-right: var(--space-2);
}
.match-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.match-row {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  width: 100%;
  cursor: default;
}
.match-row.link {
  cursor: pointer;
}
.match-row.link:hover {
  background: var(--color-fill-2);
}
.match-row.link:hover .mtext,
.match-row.link:hover .mref {
  color: var(--color-text);
}
.match-row:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.mref {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-faint);
}
.mtext {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
