<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '../../ui';
import type { ContextCue } from '../../core/client/types';
import { formatTokens } from '../../core/lib';
import { contextCueLabel, contextCuePreview } from './contextCuePresentation';
import { useHistoryState } from './historyState';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

const props = defineProps<{
  cue: ContextCue;
}>();

const { t } = useI18n();

const open = useHistoryState(`context-cue:${props.cue.id}`, false);

const label = computed(() => contextCueLabel(props.cue, t));
const body = computed(() =>
  props.cue.tools === undefined ? props.cue.text : [props.cue.text, JSON.stringify(props.cue.tools, null, 2)].filter(Boolean).join('\n\n'),
);
const preview = computed(() => contextCuePreview(props.cue));
const size = computed(() => t('inspector.debug.chars', { n: formatTokens(body.value.length) }));
const panelTitle = computed(() => [label.value, props.cue.name].filter(Boolean).join(' · '));

function toggle(): void {
  open.value = !open.value;
}
</script>

<template>
  <ToolDisclosure class="context-cue-row" :data-cue-kind="cue.kind" status="ok" :open="open" expandable @toggle="toggle">
    <template #leading>
      <Icon name="bug" size="sm" />
    </template>
    <span class="tl-name">{{ label }}</span>
    <span v-if="cue.name" class="cue-tag">{{ cue.name }}</span>
    <span v-if="preview" class="tl-dim">{{ preview }}</span>
    <template #trailing>
      <span class="tl-chip">{{ size }}</span>
    </template>
    <template #body>
      <ToolPanel :title="panelTitle" :meta="cue.path ?? size" :copy-text="body" scroll compact>
        <pre class="tp-pre">{{ body }}</pre>
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.cue-tag {
  flex: none;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  padding: 1px 4px;
  color: inherit;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 16px;
}
</style>
