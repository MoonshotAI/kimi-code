<script setup lang="ts">
import { computed, watch } from 'vue';
import type { ToolCall } from '../../../core/client/types';
import ProjectMessage from '../ProjectMessage.vue';
import { useProjectChatContext } from '../projectChatContext';
import { isCoordinatorAgent, type ProjectMessagePeer, type ProjectMessageView } from '../projectMessageView';
import { sentMessage, sentRecipients } from '../projectTools';

const props = defineProps<{ tool: ToolCall }>();

const context = useProjectChatContext();
const sent = computed(() => sentMessage(props.tool));
const to = computed(() => sentRecipients(props.tool) ?? []);
const peer = computed<ProjectMessagePeer>(() => {
  if (to.value.length === 0) return { kind: 'unknown' };
  const [first = '', ...others] = to.value;
  if (others.length > 0) return { kind: 'threads', count: to.value.length, threadIds: to.value };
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
const open = computed(() => context.unfolded(sent.value.id) === true);
const highlight = computed(() => context.highlightId.value === sent.value.id);
watch(highlight, (on) => { if (on) context.setUnfolded(sent.value.id, true); }, { immediate: true });
</script>

<template>
  <ProjectMessage
    :message="view"
    :open="open"
    :side="context.side.value"
    :thread-titles="context.titles.value"
    :linked="context.linked.value"
    :highlight="highlight"
    @toggle="context.setUnfolded(sent.id, $event)"
    @open-peer="context.openPeer"
    @send-now="context.sendNow"
  />
</template>
