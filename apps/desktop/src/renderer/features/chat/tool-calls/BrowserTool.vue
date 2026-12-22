<script setup lang="ts">
import { computed, watch } from 'vue';
import type { OpenMediaRequest, ToolCall } from '@moonshot-ai/app-core/client/types';
import { useHistoryState } from '../historyState';
import { useBrowserToolContext } from './browserToolContext';
import { browserToolView } from './browserToolView';
import BrowserToolDetails from './browser/BrowserToolDetails.vue';
import BrowserToolDisclosure from './browser/BrowserToolDisclosure.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });
const emit = defineEmits<{ openMedia: [payload: OpenMediaRequest] }>();
const context = useBrowserToolContext(() => props.tool);
const open = useHistoryState(`tool:${props.tool.id}:open`, props.tool.defaultExpanded === true);
const view = computed(() => open.value ? browserToolView(props.tool, context.value) : undefined);
watch(() => props.tool.defaultExpanded, (expanded) => {
  if (expanded) open.value = true;
});
</script>

<template>
  <BrowserToolDisclosure :tool="tool" :open="open" @toggle="open = !open" @open-media="emit('openMedia', $event)">
    <template #trailing>
      <span v-if="tool.timing" class="tl-chip">{{ tool.timing }}</span>
    </template>
    <template #body="{ status }">
      <BrowserToolDetails
        v-if="open"
        :tool="tool"
        :session-id="context.sessionId"
        :view="view"
        :running="status === 'running'"
        @open-media="emit('openMedia', $event)"
      />
    </template>
  </BrowserToolDisclosure>
</template>
