<script setup lang="ts">
import { computed, inject, nextTick, provide, ref, watch } from 'vue';
import type { OpenMediaRequest } from '../../core/client/types';
import { OpenThreadLinkKey } from '../../core/contracts';
import { sessionObservationOptions, turnFileChangesFetcher } from '../../client/client';
import { FetchTurnFileChangesKey } from '../../client/contracts';
import { panelApiKey } from '../../client/panel';
import { phoneStepBack, useProjectPane } from '../../client/composables';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';
import { projectsStore, projectWorktreesStore } from '../../client/stores';
import ThreadView from './ThreadView.vue';
import { useThreadConversation } from './useThreadConversation';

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
  openDiff: (options) => panelApi.openDiff({ ...options, agentId: props.threadId, root: threadFolder() }),
  openAgent: (id, cwd) => panelApi.openAgent(id, cwd ?? thread.value?.workspace?.path),
});
const viewRef = ref<InstanceType<typeof ThreadView>>();

function insertPathMention(path: string, kind: 'file' | 'folder'): boolean {
  return viewRef.value?.insertPathMention(path, kind) ?? false;
}

function addFiles(files: File[]): boolean {
  return viewRef.value?.addFiles(files) ?? false;
}

defineExpose({ insertPathMention, addFiles });

function threadFolder(): string | undefined {
  const workspace = thread.value?.workspace;
  return workspace?.kind === 'main' || workspace?.kind === 'folder' || workspace?.link === 'attached' ? workspace.path : undefined;
}

const thread = computed(() => store.threadsFor(props.sessionId).find((item) => item.id === props.threadId));
const project = computed(() => store.detailById[props.projectId]);
const worktree = computed(() => {
  const workspace = thread.value?.workspace;
  if (workspace?.kind !== 'worktree') return undefined;
  return projectWorktreesStore().inventoryById[props.projectId]?.items.find((item) => item.id === workspace.worktreeId);
});
// Beside the chat, the list of sub-sessions loads this.
watch(() => props.expanded && thread.value?.workspace?.kind === 'worktree', (wanted) => {
  if (wanted && projectWorktreesStore().inventoryById[props.projectId] === undefined) {
    void projectWorktreeActions().load(props.projectId).catch(() => undefined);
  }
}, { immediate: true });
const request = computed(() => (pane.request.value?.threadId === props.threadId ? pane.request.value : undefined));

watch(request, async (next) => {
  if (next?.focus !== true) return;
  await nextTick();
  viewRef.value?.focusComposer();
  if (next.messageId === undefined) pane.clearRequest();
}, { immediate: true, flush: 'post' });

function onBack(): void {
  if (!phoneStepBack()) pane.closeThread();
}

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
    @back="onBack"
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
