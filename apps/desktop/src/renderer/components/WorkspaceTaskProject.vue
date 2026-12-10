<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, ref, shallowRef, watch } from 'vue';
import type { AppSession, AppWorkspaceTaskResultRef, TaskSessionSource } from '@moonshot-ai/app-core/api';
import type { TaskCenterTarget } from '@moonshot-ai/app-core/lib';
import { ResolveImageKey } from '@moonshot-ai/app-core/contracts';
import { useKimiWebClient } from '@moonshot-ai/app-client/client';
import { OpenWithDefaultAppKey } from '@moonshot-ai/app-client/contracts';
import { taskSessionPages, canRunWorkspaceTask, useTaskHostCapability, useTaskResultPreview, useTaskSessionNames, useWorkspaceTasks } from '@moonshot-ai/app-client/composables';
import { connectionStore, hostsStore, sessionsStore, formatTime, workspacesStore } from '@moonshot-ai/app-client/stores';
import { FilePreview, MarketCardEvidence, SearchSessionsDialog, TaskRunDetail, WorkspaceTaskCenter } from '@moonshot-ai/app-components';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { Button, Dialog, Icon } from '@moonshot-ai/app-ui';

const props = defineProps<{ workspaceId: string; dialogTarget?: Extract<TaskCenterTarget, { taskId: string }> }>();
const emit = defineEmits<{
  conversation: [source: TaskSessionSource, target?: { turnNumber?: number; toolId?: string; compose?: boolean }];
  open: [target: TaskCenterTarget];
  close: [];
}>();
const client = useKimiWebClient();
const projects = workspacesStore();
const i18n = useKimiI18n();
const { t } = i18n;
const project = computed(() => projects.workspaceById.get(props.workspaceId));
const projectHostId = computed(() => project.value?.hostId ?? null);
const selected = computed(() => {
  if (props.dialogTarget) return props.dialogTarget;
  const page = client.taskCenterTarget.value;
  return page && 'workspaceId' in page && page.workspaceId === props.workspaceId ? page : undefined;
});
const target = computed<TaskCenterTarget>(() => selected.value ?? { workspaceId: props.workspaceId, expectedHostId: projectHostId.value });
const detailTitle = ref<HTMLElement>();
watch(target, (next, previous) => {
  if (next?.taskId && previous?.taskId && next.workspaceId === previous.workspaceId && next.expectedHostId === previous.expectedHostId &&
      (next.sessionId !== previous.sessionId || next.taskId !== previous.taskId || next.executionId !== previous.executionId)) {
    detailTitle.value?.parentElement?.querySelector<HTMLButtonElement>('.ui-dialog__close')?.focus({ preventScroll: true });
  }
}, { flush: 'post' });
watch([target, project], ([page, workspace]) => {
  if (!props.dialogTarget && page && workspace && page.expectedHostId === undefined) client.openTaskCenter({ ...page, expectedHostId: workspace.hostId ?? null }, 'replace');
}, { immediate: true, flush: 'sync' });
const hostId = computed(() => target.value?.expectedHostId ?? undefined);
const hostName = computed(() => hostId.value ? hostsStore().hostLabel(hostId.value, t) : '');
const hostChanged = computed(() => !!project.value && project.value.hostId !== hostId.value);
function selectWorkspace(workspaceId: string) {
  const workspace = projects.workspaceById.get(workspaceId);
  if (workspace) client.openTaskCenter({ workspaceId, expectedHostId: workspace.hostId ?? null });
}
function openTarget(page: TaskCenterTarget) {
  const next = { ...page, expectedHostId: target.value.expectedHostId };
  if (props.dialogTarget) emit('open', next);
  else client.openTaskCenter(next);
}
function closeDetail() {
  if (props.dialogTarget) emit('close');
  else client.openTaskCenter();
}
const connected = computed(() => connectionStore().connection === 'connected' && ['local', 'ready'].includes(hostsStore().displayState(hostId.value)));
const visible = ref(!document.hidden);
function visibility() { visible.value = !document.hidden; }
onMounted(() => document.addEventListener('visibilitychange', visibility));
onUnmounted(() => document.removeEventListener('visibilitychange', visibility));
const readable = computed(() => connected.value && visible.value && !!project.value && !hostChanged.value && target.value?.expectedHostId !== undefined);
const { supported, probeError, retryProbe } = useTaskHostCapability(hostId, computed(() => project.value?.id), readable);
const available = computed(() => supported.value === true && readable.value);
const context = computed(() => ({ target: target.value, hostId: hostId.value, enabled: available.value }));
const { tasks, runs, run, detail, sourceLoaded, incomplete, updatedAt, loading, notice, accepted, pending, error, actionError, reload, runNow, cancelSchedule } = useWorkspaceTasks(context);
const sourceSessions = computed(() => sessionsStore().sessions.filter(s => s.hostId === hostId.value && project.value && projects.sessionBelongsToWorkspace(s, project.value.id)));
const { names, sessionNamesError, retryNames } = useTaskSessionNames(context, tasks, computed(() => new Map(sourceSessions.value.map(s => [s.id, s.title]))));
const picker = ref(false);
const pickerRows = shallowRef<Array<AppSession & { time: string }>>([]);
const pickerError = ref('');
let pickerRequest: AbortController | undefined;
onUnmounted(() => pickerRequest?.abort());
const noSession = ref(false);
const result = shallowRef<AppWorkspaceTaskResultRef>();
watch(context, () => { pickerRequest?.abort(); pickerError.value = ''; result.value = undefined; picker.value = false; noSession.value = false; }, { flush: 'sync' });
async function createInChat() {
  if (!target.value || !available.value) return;
  pickerRequest?.abort();
  const request = new AbortController();
  pickerRequest = request;
  pickerError.value = '';
  noSession.value = false;
  const items: AppSession[] = [];
  try {
    for await (const page of taskSessionPages(hostId.value, { workspaceId: target.value.workspaceId, archived: false }, request.signal)) items.push(...page);
    request.signal.throwIfAborted();
    const selectable = items.filter(item => !item.archived && !item.parentSessionId);
    const active = selectable.find(item => item.id === client.activeSessionId.value);
    if (active) { conversation(active.id, { compose: true }); return; }
    pickerRows.value = selectable.map(row => ({ ...row, time: formatTime(t, row.updatedAt) }));
    picker.value = pickerRows.value.length > 0;
    noSession.value = !picker.value;
  } catch (cause) {
    if (!request.signal.aborted) pickerError.value = cause instanceof Error ? cause.message : String(cause);
  }
}
function conversation(sessionId: string, anchor?: { turnNumber?: number; toolId?: string; compose?: boolean }) {
  const page = target.value;
  if (!available.value || !page || page.expectedHostId === undefined) return;
  emit('conversation', { workspaceId: page.workspaceId, sessionId, expectedHostId: page.expectedHostId }, anchor);
}
function locate(anchor: { turnNumber?: number; toolId?: string }) {
  if (target.value?.sessionId) conversation(target.value.sessionId, anchor);
}
function showResult(value: AppWorkspaceTaskResultRef) {
  if (value.kind === 'session') locate({ turnNumber: value.turnNumber });
  else result.value = value;
}
provide(OpenWithDefaultAppKey, undefined);
const { blob, file, url, fileError, market } = useTaskResultPreview(context, result, id => {
  const workspace = projects.workspaceById.get(id);
  return !!workspace && workspace.hostId === hostId.value;
}, () => t('workspace.taskCenter.tooLarge'));
provide(ResolveImageKey, async src => result.value?.kind === 'file' && (src === url.value || src === 'kimi-file://' + result.value.artifactId) ? url.value : '');
</script>

<template>
  <section class="task-project" :data-workspace-id="workspaceId">
    <template v-if="!dialogTarget">
      <header class="project-header">
        <div><h2>{{ project?.name }}</h2><span v-if="hostName" class="project-host">{{ hostName }}</span></div>
        <Button v-if="project && supported !== false" class="create-task" variant="secondary" icon="plus" :disabled="!available" @click="createInChat">{{ t('workspace.taskCenter.create') }}</Button>
      </header>
      <p v-if="!project" class="page-message">{{ t('workspace.taskCenter.missing') }}</p>
      <p v-else-if="hostChanged" role="alert">{{ t('workspace.taskCenter.workspaceHostChanged') }} <Button variant="text" @click="selectWorkspace(target.workspaceId)">{{ t('workspace.taskCenter.reload') }}</Button></p>
      <template v-else>
        <p v-if="!connected" class="page-message">{{ t('workspace.taskCenter.offline') }} <span v-if="updatedAt !== undefined">{{ t('workspace.taskCenter.cache', { time: new Date(updatedAt).toLocaleString(i18n.locale === 'zh' ? 'zh-CN' : i18n.locale, { hour12: false }) }) }}</span></p>
        <p v-else-if="supported === false" class="page-message">{{ t('workspace.taskCenter.unsupported') }}</p>
        <p v-if="probeError || (available && error)" role="alert">{{ probeError || error }} <Button variant="text" @click="probeError ? retryProbe() : reload()">{{ t('workspace.taskCenter.reload') }}</Button></p>
        <template v-if="supported !== false">
          <div v-if="connected && !updatedAt && !error && !probeError && (loading || supported === undefined) && !tasks.length" class="task-loading" role="status"><span>{{ t('workspace.taskCenter.loading') }}</span><div class="skeleton-grid"><div v-for="index in 2" :key="index" class="skeleton-card" /></div></div>
          <p v-if="pickerError" role="alert">{{ pickerError }} <Button variant="text" @click="createInChat">{{ t('workspace.taskCenter.reload') }}</Button></p>
          <p v-if="noSession" class="page-message">{{ t('workspace.taskCenter.noSession') }}</p>
          <p v-if="sessionNamesError" role="alert">{{ sessionNamesError }} <Button variant="text" @click="retryNames">{{ t('workspace.taskCenter.reload') }}</Button></p>
          <p v-if="incomplete.length" role="alert">{{ t('workspace.taskCenter.partial') }} · {{ incomplete.join(', ') }}</p>
          <p v-if="actionError && !target.taskId" role="alert">{{ actionError }}</p>
          <p v-if="notice && !target.taskId" class="page-message" role="status">{{ t('workspace.taskCenter.' + (notice === 'accepted' ? 'accepted' : 'cancelledNotice')) }} <Button v-if="accepted" variant="text" @click="openTarget(accepted)">{{ t('workspace.taskCenter.executionDetails') }}</Button></p>
          <WorkspaceTaskCenter :tasks="tasks" :runs="[]" :available="available" :pending="pending" :names="names" :can-run="canRunWorkspaceTask" @open="openTarget" @session="conversation" @run="runNow" @cancel="cancelSchedule" />
          <div v-if="!target.taskId && updatedAt !== undefined && !tasks.length && !incomplete.length && !error" class="empty-tasks"><Icon name="clock" size="lg" /><h3>{{ t('workspace.taskCenter.empty') }}</h3><p>{{ t('workspace.taskCenter.emptyHint') }}</p></div>
        </template>
      </template>
    </template>
    <Dialog v-if="target.taskId && (dialogTarget || (project && !hostChanged && supported !== false))" :open="true" :title="t('workspace.taskCenter.' + (target.executionId ? 'executionDetails' : 'details'))" size="lg" panel-class="task-detail-dialog" :panel-style="{ borderRadius: 'var(--task-detail-radius)' }" @close="closeDetail">
      <template #head><h2 ref="detailTitle" class="detail-title">{{ t('workspace.taskCenter.' + (target.executionId ? 'executionDetails' : 'details')) }}</h2></template>
      <Button v-if="target.executionId" class="detail-back" variant="ghost" size="sm" icon="arrow-left" @click="openTarget({ workspaceId: target.workspaceId, sessionId: target.sessionId, taskId: target.taskId })">{{ t('workspace.taskCenter.history') }}</Button>
      <p v-if="!project" role="alert">{{ t('workspace.taskCenter.missing') }}</p>
      <p v-else-if="hostChanged" role="alert">{{ t('workspace.taskCenter.workspaceHostChanged') }}</p>
      <p v-else-if="supported === false" role="alert">{{ t('workspace.taskCenter.unsupported') }}</p>
      <p v-if="probeError" role="alert">{{ probeError }} <Button variant="text" @click="retryProbe">{{ t('workspace.taskCenter.reload') }}</Button></p>
      <p v-if="!connected">{{ t('workspace.taskCenter.offline') }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="incomplete.length" role="alert">{{ t('workspace.taskCenter.partial') }} · {{ incomplete.join(', ') }}</p>
      <p v-if="actionError" role="alert">{{ actionError }}</p>
      <p v-if="notice" role="status">{{ t('workspace.taskCenter.' + (notice === 'accepted' ? 'accepted' : 'cancelledNotice')) }} <Button v-if="accepted" variant="text" @click="openTarget(accepted)">{{ t('workspace.taskCenter.executionDetails') }}</Button></p>
      <p v-if="loading && !detail && !run">{{ t('workspace.taskCenter.loading') }}</p>
      <p v-if="target.sessionId" class="detail-source"><Button variant="text" :disabled="!available" @click="conversation(target.sessionId)">{{ names.get(target.sessionId) || target.sessionId }}</Button></p>
      <TaskRunDetail v-if="run" :run="run" :available="available" :source-loaded="sourceLoaded" @result="showResult" @locate="locate" />
      <WorkspaceTaskCenter v-else-if="!target.executionId" :task-ref="target" :tasks="[]" :detail="detail" :runs="runs" :available="available" :pending="pending" :names="names" :can-run="canRunWorkspaceTask" @open="openTarget" @session="conversation" @run="runNow" @cancel="cancelSchedule" />
    </Dialog>
    <SearchSessionsDialog v-if="picker" :sessions="pickerRows" :workspaces="[]" :active-id="client.activeSessionId.value ?? ''" @close="picker = false" @select="conversation($event, { compose: true })" />
    <Dialog v-if="result" :open="true" :title="t('workspace.taskCenter.results')" size="xl" @close="result = undefined">
      <MarketCardEvidence v-if="market" :key="JSON.stringify([hostId, market.workspaceId, market.cardId, market.runId])" v-bind="market" mode="evidence" @close="result = undefined" />
      <p v-else-if="result.kind === 'market'" role="alert">{{ t('workspace.taskCenter.missing') }}</p>
      <FilePreview v-if="result.kind === 'file'" :file="file ?? null" :loading="!file && !fileError" :error="fileError" :media-url="url" :document-blob="blob" :external-actions="false" closable @close="result = undefined" />
    </Dialog>
  </section>
</template>

<style scoped>
.task-project { min-width: 0; }
.project-header { display: flex; align-items: center; justify-content: space-between; gap: 20px; margin-bottom: 20px; }
h2 { margin: 0; font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
.project-host { display: block; margin-top: 6px; color: var(--color-text-muted); font-size: 12px; }
.empty-tasks { padding: 28px; border: 1px dashed var(--color-line); border-radius: 16px; color: var(--color-text-muted); }
.empty-tasks > :deep(svg) { display: none; }
.empty-tasks h3 { margin: 0 0 8px; color: var(--color-text); font-size: 14px; font-weight: 500; }
.empty-tasks p { margin: 0; font-size: 13px; line-height: 1.7; }
.create-task { flex: none; border-radius: 12px; }
.page-message, [role="alert"] { padding: 12px 16px; border-radius: 12px; background: var(--color-fill-1); font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; }
.skeleton-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin: 16px 0; }
.skeleton-card { height: 240px; border-radius: 24px; background: var(--color-fill-1); }
.task-loading { color: var(--color-text-muted); font-size: 13px; }
.detail-source { margin: 0 0 24px; color: var(--color-text-muted); font-size: 13px; }
.detail-back { margin-bottom: 16px; }
.detail-title { flex: 1; margin: 0; font-size: 22px; font-weight: 600; }
:global(.task-detail-dialog) { --task-detail-radius: 24px; --dialog-pad-x: 32px; }
:global(.task-detail-dialog .ui-dialog__head) { padding-top: 28px; padding-bottom: 24px; }
@media (max-width: 900px) { .skeleton-grid { grid-template-columns: 1fr; } }
@media (max-width: 640px) { .project-header { align-items: flex-start; flex-direction: column; gap: 12px; } :global(.task-detail-dialog) { --task-detail-radius: 24px 24px 0 0; --dialog-pad-x: 20px; } }
</style>
