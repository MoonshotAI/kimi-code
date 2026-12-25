<script setup lang="ts">
import { computed } from 'vue';
import type { ToolCall } from '../../../core/client/types';
import ProjectMessage from '../ProjectMessage.vue';
import { useProjectChatContext } from '../projectChatContext';
import type { ProjectMessageView } from '../projectMessageView';
import { sentMessage } from '../projectTools';

const props = defineProps<{ tool: ToolCall }>();

const context = useProjectChatContext();
const sent = computed(() => sentMessage(props.tool));
const view = computed<ProjectMessageView | undefined>(() => {
  const { to } = sent.value;
  const [threadId] = to;
  if (threadId === undefined || sent.value.note === undefined) return undefined;
  return {
    id: `${sent.value.id}:note`,
    direction: 'to',
    peer: to.length > 1
      ? { kind: 'threads', count: to.length, threadIds: to }
      : { kind: 'thread', threadId, title: context.titleOf(threadId) },
    body: sent.value.note,
    withYourMessage: true,
    createdAt: props.tool.startedAt,
  };
});
</script>

<template>
  <ProjectMessage
    v-if="view"
    :message="view"
    :open="context.unfolded(view.id) === true"
    :side="context.side.value"
    :thread-titles="context.titles.value"
    :linked="context.linked.value"
    @toggle="context.setUnfolded(view.id, $event)"
    @open-peer="(threadId) => context.openPeer(threadId, sent.id)"
  />
</template>
