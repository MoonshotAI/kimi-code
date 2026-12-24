<script setup lang="ts">
import { computed, watch } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import ProjectMessage from '../ProjectMessage.vue';
import { useHistoryState } from '../historyState';
import { useProjectChatContext } from '../projectChatContext';
import { isCoordinatorAgent, type ProjectMessagePeer, type ProjectMessageView } from '../projectMessageView';
import { sentMessage } from '../projectTools';

const props = defineProps<{ tool: ToolCall }>();

const context = useProjectChatContext();
const sent = computed(() => sentMessage(props.tool));
const peer = computed<ProjectMessagePeer>(() => {
  const [first = '', ...others] = sent.value.to;
  if (others.length > 0) return { kind: 'threads', count: sent.value.to.length, threadIds: sent.value.to };
  return isCoordinatorAgent(first) ? { kind: 'coordinator' } : { kind: 'thread', threadId: first, title: context.titleOf(first) };
});
const waiting = computed(() => context.queuedFor(sent.value.id));
const view = computed<ProjectMessageView>(() => ({
  id: sent.value.id,
  direction: 'to',
  peer: peer.value,
  body: sent.value.body,
  queued: peer.value.kind !== 'threads' && waiting.value.length > 0,
  ...(peer.value.kind === 'threads' ? { queuedThreadIds: waiting.value } : {}),
  createdAt: props.tool.startedAt,
}));
const open = useHistoryState(`tool:${props.tool.id}:open`, false);
const highlight = computed(() => context.highlightId.value === sent.value.id);
watch(highlight, (on) => { if (on) open.value = true; }, { immediate: true });
</script>

<template>
  <ProjectMessage
    :message="view"
    :open="open"
    :side="context.side.value"
    :thread-titles="context.titles.value"
    :linked="context.linked.value"
    :highlight="highlight"
    @toggle="open = !open"
    @open-peer="context.openPeer"
    @send-now="context.sendNow"
  />
</template>
