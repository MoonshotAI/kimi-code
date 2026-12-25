<script setup lang="ts">
import { computed, inject } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import ActivityLine from '../ActivityLine.vue';
import { useHistoryState } from '../historyState';
import { useProjectChatContext } from '../projectChatContext';
import { previewText } from '../projectMessageView';
import { projectOutputName } from '../projectTools';
import { argFilePath, parseArgRecord, str } from './toolArgs';

const props = defineProps<{ tool: ToolCall }>();

const panelApi = inject(panelApiKey, undefined);
const context = useProjectChatContext();
const args = computed(() => parseArgRecord(props.tool.arg));
const name = computed(() => projectOutputName(props.tool, context.scope.value) ?? '');
const path = computed(() => argFilePath(args.value));
const summary = computed(() => {
  if (!/\.(?:md|markdown|txt)$/i.test(name.value)) return '';
  const text = str(args.value?.content) ?? '';
  const paragraph = text.split(/\n\s*\n/).find((part) => part.trim() !== '' && !/^\s*(?:#|---|```)/.test(part)) ?? '';
  return previewText(paragraph).slice(0, 280);
});
const open = useHistoryState(`tool:${props.tool.id}:open`, false);

function openFile(): void {
  if (path.value !== undefined) panelApi?.openFile?.({ path: path.value });
}
</script>

<template>
  <ActivityLine v-if="summary" kind="file" icon="tower-made-by-threads" title="projects.activity.made" :name="name" :target="panelApi ? name : undefined" :status="tool.status === 'running' ? 'running' : undefined" :open="open" @toggle="open = !open" @open="openFile">
    {{ summary }}
  </ActivityLine>
  <ActivityLine v-else kind="file" icon="tower-made-by-threads" title="projects.activity.made" :name="name" :target="panelApi ? name : undefined" :status="tool.status === 'running' ? 'running' : undefined" @open="openFile" />
</template>
