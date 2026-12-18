<script setup lang="ts">
import { computed, inject, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import type { OpenMediaRequest, ToolCall } from '@moonshot-ai/app-core/client/types';
import { useHistoryState } from '../historyState';
import { browserToolView } from './browserToolView';
import ToolDisclosure from './ToolDisclosure.vue';
import BrowserToolDetails from './browser/BrowserToolDetails.vue';
import BrowserRowReceipt from './browser/BrowserRowReceipt.vue';
import { useBrowserToolSummary } from './browser/useBrowserToolSummary';
import BrowserToolSummary from './browser/BrowserToolSummary.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });
const emit = defineEmits<{ openMedia: [payload: OpenMediaRequest] }>();
const { t } = useI18n();
const { context, presentation, glyph, receiptId } = useBrowserToolSummary(() => props.tool);
const open = useHistoryState(`tool:${props.tool.id}:open`, props.tool.defaultExpanded === true);
const view = computed(() => open.value ? browserToolView(props.tool, context.value) : undefined);
watch(() => props.tool.defaultExpanded, (expanded) => {
  if (expanded) open.value = true;
});
</script>

<template>
  <ToolDisclosure :status="presentation.status" :open="open" expandable @toggle="open = !open">
    <template #leading><Icon :name="glyph.icon" size="sm" /></template>
    <BrowserToolSummary :quiet="glyph.quiet" :label="presentation.label" :detail="presentation.detail" />
    <template #status>
      <span v-if="presentation.status === 'error' && !/失败|failed|couldn['’]t|could not/i.test(`${presentation.label} ${presentation.detail ?? ''}`)" class="tl-status-err">· {{ t('tools.agent.status.error') }}</span>
    </template>
    <template #trailing>
      <BrowserRowReceipt :session-id="context.sessionId" :receipt-id="receiptId" @open-media="emit('openMedia', $event)" />
    </template>
    <template #body>
      <BrowserToolDetails
        v-if="open"
        :tool="tool"
        :session-id="context.sessionId"
        :view="view"
        :running="presentation.status === 'running'"
        @open-media="emit('openMedia', $event)"
      />
    </template>
  </ToolDisclosure>
</template>
