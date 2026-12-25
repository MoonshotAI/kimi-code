<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectModelFallback, AppProjectThread } from '../../core/api';
import type { OpenMediaRequest } from '../../core/client/types';
import { useProjectPane } from '../../client/composables';
import { modelsStore, projectsStore, projectWorktreesStore, warningsStore } from '../../client/stores';
import ProjectThreadHost from './ProjectThreadHost.vue';
import ThreadList from './ThreadList.vue';
import { useLossChecks } from './settings/useLossChecks';
import type { ThreadMenuAction } from './ThreadMenu.vue';
import { provideLimitContinues } from './limitContinues';
import { useThreadActions } from './useThreadActions';
import { projectActions } from '../../client/composables/projectActions';
import { projectWorktreeActions } from '../../client/composables/projectWorktreeActions';

const props = defineProps<{ sessionId: string; projectId: string }>();
const emit = defineEmits<{
  openMedia: [payload: OpenMediaRequest];
  openFile: [path: string];
  openBrowserTab: [browserId: string];
}>();

const { t } = useI18n();
const store = projectsStore();
const worktreesStore = projectWorktreesStore();
const pane = useProjectPane(computed(() => props.sessionId));
const actions = useThreadActions(() => props.sessionId);
const creating = ref(false);
provideLimitContinues(() => props.sessionId);

const threads = computed(() => store.threadsFor(props.sessionId));
const loaded = computed(() => store.threadsBySession[props.sessionId] !== undefined);
const openThreadId = computed(() => {
  const id = pane.state.value.threadId;
  return id !== undefined && threads.value.some((thread) => thread.id === id) ? id : undefined;
});
const usesWorktrees = computed(() => threads.value.some((thread) => thread.workspace?.kind === 'worktree'));

onMounted(() => {
  if (!loaded.value) void projectActions().loadSessionThreads(props.sessionId);
  if (store.detailById[props.projectId] === undefined) void projectActions().loadProject(props.projectId);
});
watch([usesWorktrees, () => props.projectId], ([uses, projectId]) => {
  if (uses && worktreesStore.inventoryById[projectId] === undefined) void projectWorktreeActions().load(projectId);
}, { immediate: true });
const losses = useLossChecks(() => props.projectId);
const inventory = computed(() => worktreesStore.inventoryById[props.projectId]?.items);
const uncounted = computed(() =>
  (inventory.value ?? []).filter((item) => item.state === 'kept' && item.keptReason === 'uncommitted' && item.loss === undefined));
const worktrees = computed(() =>
  inventory.value?.map((item) => {
    const loss = item.loss ?? losses.checks.value[item.id];
    return loss === undefined ? item : { ...item, loss };
  }));
watch(() => uncounted.value.map((item) => `${item.id} ${item.updatedAt}`).join('\n'), (key) => {
  if (key !== '') void losses.load(uncounted.value.map((item) => item.id));
}, { immediate: true });
watch([loaded, () => pane.state.value.threadId, openThreadId], ([ready, wanted, found]) => {
  if (ready && wanted !== undefined && found === undefined) pane.closeThread();
});

function act(action: ThreadMenuAction, threadId: string): void {
  const thread = threads.value.find((item: AppProjectThread) => item.id === threadId);
  if (thread !== undefined) void actions.act(action, thread);
}

function modelName(id: string): string {
  const model = modelsStore().models.find((item) => item.id === id || item.model === id);
  return model?.displayName ?? model?.model ?? id;
}

function reportFallback(fallback: AppProjectModelFallback): void {
  const { requested, used, droppedThinking } = fallback;
  const text = used === undefined
    ? t('projects.thread.modelGone', { model: modelName(requested) })
    : used !== requested
      ? t('projects.thread.modelReplaced', { model: modelName(requested), used: modelName(used) })
      : droppedThinking === undefined ? '' : t('projects.thread.effortDropped', { model: modelName(used), effort: droppedThinking });
  if (text !== '') warningsStore().pushWarning({ severity: 'warning', title: text });
}

async function create(): Promise<void> {
  if (creating.value) return;
  creating.value = true;
  await actions.run('createThread', async () => {
    const title = t('projects.list.newTitle');
    const created = await projectActions().createThread(props.sessionId, { title, brief: title, autoStart: false });
    if (created.modelFallback !== undefined) reportFallback(created.modelFallback);
    pane.openThread(created.id, { focus: true });
  });
  creating.value = false;
}
</script>

<template>
  <ProjectThreadHost
    v-if="openThreadId"
    :session-id="sessionId"
    :project-id="projectId"
    :thread-id="openThreadId"
    :expanded="false"
    @open-media="emit('openMedia', $event)"
    @open-file="emit('openFile', $event)"
    @open-browser-tab="emit('openBrowserTab', $event)"
  />
  <ThreadList
    v-else
    :threads="threads"
    :roles="store.detailById[projectId]?.roles ?? []"
    :search="pane.state.value.search"
    :folded="pane.state.value.listFolded"
    :active-thread-id="pane.state.value.expandedThreadId"
    :worktrees="worktrees"
    :main-folder-users="store.mainFolderUsersBySession[sessionId]"
    :creating="creating"
    @open="pane.openThread($event)"
    @open-browser="emit('openBrowserTab', $event)"
    @update:search="pane.state.value.search = $event"
    @update:folded="pane.state.value.listFolded = $event"
    @new="create"
    @continue-all="actions.continueAll()"
    @continue="act('continue', $event)"
    @retry="act('retry', $event)"
    @stop="act('stop', $event)"
    @mark-done="act('markDone', $event)"
    @reopen="act('reopen', $event)"
    @delete="act('delete', $event)"
  />
</template>
