<script setup lang="ts">
import { computed, inject, nextTick, provide, ref, watch } from 'vue';
import type { OpenMediaRequest } from '@moonshot-ai/app-core/client/types';
import { OpenThreadLinkKey } from '@moonshot-ai/app-core/contracts';
import { sessionObservationOptions, turnFileChangesFetcher } from '@moonshot-ai/app-client/client';
import { FetchTurnFileChangesKey } from '@moonshot-ai/app-client/contracts';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import { useProjectPane } from '@moonshot-ai/app-client/composables';
import { projectsStore, projectWorktreesStore } from '@moonshot-ai/app-client/stores';
import ThreadView from './ThreadView.vue';
import { useThreadConversation } from './useThreadConversation';
import { useThreadSeen } from './useThreadSeen';

const props = defineProps<{ sessionId: string; projectId: string; threadId: string; expanded: boolean }>();
const emit = defineEmits<{
  openMedia: [payload: OpenMediaRequest];
  openFile: [path: string];
  openBrowserTab: [browserId: string];
}>();

const store = projectsStore();
const pane = useProjectPane(computed(() => props.sessionId));
const conversation = useThreadConversation(() => props.sessionId, () => props.threadId);
const resolveThreadLink = inject(OpenThreadLinkKey, undefined);
provide(FetchTurnFileChangesKey, turnFileChangesFetcher(
  () => props.sessionId,
  () => sessionObservationOptions(props.sessionId),
  () => props.threadId,
));
const panelApi = inject(panelApiKey, undefined);
provide(panelApiKey, panelApi && {
  ...panelApi,
  openTurnDiff: (payload) => panelApi.openTurnDiff({ ...payload, sessionId: props.sessionId, agentId: props.threadId }),
  openAgent: (id, cwd) => panelApi.openAgent(id, cwd ?? thread.value?.workspace?.path),
});
const viewRef = ref<InstanceType<typeof ThreadView>>();

const thread = computed(() => store.threadsFor(props.sessionId).find((item) => item.id === props.threadId));
useThreadSeen(() => thread.value, () => viewRef.value?.$el as HTMLElement | undefined);
const project = computed(() => store.detailById[props.projectId]);
const worktree = computed(() => {
  const workspace = thread.value?.workspace;
  if (workspace?.kind !== 'worktree') return undefined;
  return projectWorktreesStore().inventoryById[props.projectId]?.items.find((item) => item.id === workspace.worktreeId);
});
const request = computed(() => (pane.request.value?.threadId === props.threadId ? pane.request.value : undefined));

watch(request, async (next) => {
  if (next?.focus !== true) return;
  await nextTick();
  viewRef.value?.focusComposer();
  if (next.messageId === undefined) pane.clearRequest();
}, { immediate: true, flush: 'post' });

function onSwitch(threadId: string): void {
  if (props.expanded) pane.expandThread(threadId);
  else pane.openThread(threadId);
}

function onOpenMessage(id?: string): void {
  resolveThreadLink?.()?.('main', id);
}
</script>

<template>
  <ThreadView
    v-if="thread"
    ref="viewRef"
    :key="thread.id"
    :session-id="sessionId"
    :thread="thread"
    :expanded="expanded"
    :turns="conversation.turns.value"
    :running="conversation.running.value"
    :loading="conversation.loading.value"
    :has-more="conversation.hasMore.value"
    :loading-more="conversation.loadingMore.value"
    :load-more-error="conversation.loadMoreError.value"
    :highlight-message-id="request?.messageId"
    :project-name="project?.name"
    :roles="project?.roles"
    :worktree="worktree"
    :main-folder-users="store.mainFolderUsersBySession[sessionId]"
    @back="pane.closeThread()"
    @expand="pane.expandThread(thread.id)"
    @collapse="pane.collapseThread()"
    @switch="onSwitch"
    @open-message="onOpenMessage"
    @open-media="emit('openMedia', $event)"
    @open-browser-tab="emit('openBrowserTab', $event)"
    @load-older="conversation.loadOlder()"
    @revealed="pane.clearRequest()"
  ><template #header-end><slot name="header-end" /></template></ThreadView>
</template>
