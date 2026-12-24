<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { buildApprovalBlock } from '@moonshot-ai/app-core/client';
import { isProjectChatRequest, projectRequestThread, useApprovalActions } from '@moonshot-ai/app-client/composables';
import { approvalsStore } from '@moonshot-ai/app-client/stores';
import {
  FreeSpaceDialog,
  MergeCard,
  ProjectChatNotices,
  QuestionStrip,
  toUiQuestion,
  type WaitingThreadQuestion,
} from '@moonshot-ai/app-components';
import { ProjectShellKey } from './useProjectShell';

const shell = inject(ProjectShellKey, null);
const { t } = useI18n();
const { respondQuestion, respondApproval, dismissQuestion } = useApprovalActions();
const index = ref(0);
const freeingSpace = ref(false);

type DockRequest = WaitingThreadQuestion & { agentId: string };
const waiting = computed<DockRequest[]>(() => {
  const sessionId = shell?.sessionId.value;
  if (!shell || sessionId === undefined) return [];
  const from = (request: { agentId?: string; threadId?: string }): { threadId: string; title: string } => {
    const id = projectRequestThread(sessionId, request.threadId ?? request.agentId!);
    const title = shell.threads.value.find((thread) => thread.id === id)?.title;
    return id === undefined || title === undefined
      ? { threadId: 'main', title: t('panel.helper') }
      : { threadId: id, title };
  };
  const questions = (approvalsStore().questionsBySession[sessionId] ?? []).flatMap((request): DockRequest[] =>
    isProjectChatRequest(request.agentId)
      ? []
      : [{ ...from(request), agentId: request.agentId!, interaction: { kind: 'question', question: toUiQuestion(request) } }]);
  const approvals = (approvalsStore().approvalsBySession[sessionId] ?? []).flatMap((request): DockRequest[] =>
    isProjectChatRequest(request.agentId)
      ? []
      : [{ ...from(request), agentId: request.agentId!, interaction: { kind: 'approval', approvalId: request.approvalId, block: buildApprovalBlock(request) } }]);
  return [...questions, ...approvals];
});
const shown = computed(() => waiting.value.filter((item) => item.threadId !== shell?.besideThreadId.value));
const busyIds = computed(() => [
  ...Object.keys(approvalsStore().pendingQuestionActions),
  ...Object.keys(approvalsStore().pendingApprovalActions),
]);
</script>

<template>
  <div v-if="shell && shell.projectId.value && shell.sessionId.value" class="project-dock">
    <ProjectChatNotices :session-id="shell.sessionId.value" @free-up-space="freeingSpace = true" />
    <MergeCard
      :project-id="shell.projectId.value"
      @open-thread="shell.openThread($event)"
      @view-changes="shell.showChanges($event)"
    />
    <QuestionStrip
      v-if="shown.length > 0"
      :questions="shown"
      :index="index"
      :other="shown.length < waiting.length"
      :busy-ids="busyIds"
      @update:index="index = $event"
      @answer="(id, response) => void respondQuestion(id, response)"
      @approve="(id, response) => void respondApproval(id, response)"
      @dismiss="void dismissQuestion($event)"
      @open-thread="(id, focusComposer) => shell?.openThread(id, undefined, focusComposer)"
    />
    <FreeSpaceDialog v-if="freeingSpace" :project-id="shell.projectId.value" @done="freeingSpace = false" @close="freeingSpace = false" />
  </div>
</template>

<style scoped>
.project-dock {
  display: flex;
  flex-direction: column;
  padding: 0 var(--dock-inline-right, var(--space-4)) 0 var(--dock-inline-left, var(--space-4));
}
.project-dock > * {
  margin-bottom: var(--space-2);
}
</style>
