<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import type { ContextCue } from '@moonshot-ai/app-core/client/types';
import { formatTokens } from '@moonshot-ai/app-core/lib';
import { useHistoryState } from './historyState';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

const props = defineProps<{
  cue: ContextCue;
}>();

const { t } = useI18n();

const open = useHistoryState(`context-cue:${props.cue.id}`, false);

const ICONS: Record<ContextCue['kind'], IconName> = {
  reminder: 'bell',
  skill: 'bolt',
  command: 'bolt',
  hook: 'plugin',
  trigger: 'refresh',
  tool_schema: 'mcp',
  note: 'message',
};

const label = computed(() => t(`inspector.debug.cue.${props.cue.kind}`));
const body = computed(() =>
  props.cue.tools === undefined ? props.cue.text : [props.cue.text, JSON.stringify(props.cue.tools, null, 2)].filter(Boolean).join('\n\n'),
);
const preview = computed(() => props.cue.text.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim());
const size = computed(() => t('inspector.debug.chars', { n: formatTokens(body.value.length) }));
const panelTitle = computed(() => [label.value, props.cue.name].filter(Boolean).join(' · '));

function toggle(): void {
  open.value = !open.value;
}
</script>

<template>
  <ToolDisclosure class="context-cue-row" :data-cue-kind="cue.kind" status="ok" :open="open" expandable @toggle="toggle">
    <template #leading>
      <Icon :name="ICONS[cue.kind]" size="sm" />
    </template>
    <span class="tl-name">{{ label }}</span>
    <Badge v-if="cue.name" size="sm" variant="neutral">{{ cue.name }}</Badge>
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
