<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon } from '@moonshot-ai/app-ui';
import { useHistoryState } from './historyState';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';
import ToolPanel from './tool-calls/ToolPanel.vue';

const props = defineProps<{
  toolId: string;
  toolName: string;
  note: string;
}>();

const { t } = useI18n();

const open = useHistoryState(`tool-note:${props.toolId}`, false);
const preview = computed(() => props.note.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim());
const panelTitle = computed(() => `${t('inspector.debug.toolNote')} · ${props.toolName}`);

function toggle(): void {
  open.value = !open.value;
}
</script>

<template>
  <ToolDisclosure class="tool-note-row" status="ok" :open="open" expandable @toggle="toggle">
    <template #leading>
      <Icon name="message" size="sm" />
    </template>
    <span class="tl-name">{{ t('inspector.debug.toolNote') }}</span>
    <Badge size="sm" variant="neutral">{{ toolName }}</Badge>
    <span class="tl-dim">{{ preview }}</span>
    <template #body>
      <ToolPanel :title="panelTitle" :copy-text="note" scroll compact>
        <pre class="tp-pre">{{ note }}</pre>
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>
