<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import type { QuestionResponse } from '@moonshot-ai/app-core/api';
import { useApprovalActions } from '@moonshot-ai/app-client/composables';
import { approvalsStore } from '@moonshot-ai/app-client/stores';
import { DiskFullCard, FreeSpaceDialog, MergeCard, ProjectChatNotices, QuestionStrip } from './parts';
import { ProjectShellKey } from './useProjectShell';

const shell = inject(ProjectShellKey, null);
const { respondQuestion, dismissQuestion } = useApprovalActions();
const index = ref(0);
const freeingSpace = ref(false);

const questions = computed(() => {
  const sessionId = shell?.sessionId.value;
  if (!shell || sessionId === undefined) return [];
  const beside = shell.besideThreadId.value;
  return (approvalsStore().questionsBySession[sessionId] ?? []).flatMap((interaction) => {
    const thread = shell.threads.value.find((item) => item.id === interaction.agentId);
    return thread === undefined || thread.id === beside ? [] : [{ threadId: thread.id, title: thread.title, interaction }];
  });
});
watch(() => questions.value.length, (length) => {
  if (index.value >= length) index.value = Math.max(0, length - 1);
});

function answer(questionId: string, response: QuestionResponse): void {
  void respondQuestion(questionId, response);
}
</script>

<template>
  <div v-if="shell && shell.projectId.value && shell.sessionId.value" class="project-dock">
    <ProjectChatNotices :session-id="shell.sessionId.value" @free-up-space="freeingSpace = true" />
    <DiskFullCard :project-id="shell.projectId.value" />
    <MergeCard :project-id="shell.projectId.value" @open-thread="(id: string) => shell?.openThread(id)" />
    <QuestionStrip
      v-if="questions.length > 0"
      :questions="questions"
      :index="index"
      @update:index="index = $event"
      @answer="answer"
      @dismiss="(id: string) => void dismissQuestion(id)"
      @open-thread="(id: string) => shell?.openThread(id)"
    />
    <FreeSpaceDialog v-if="freeingSpace" :project-id="shell.projectId.value" @done="freeingSpace = false" @close="freeingSpace = false" />
  </div>
</template>

<style scoped>
.project-dock {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 0 var(--dock-inline-right, var(--space-4)) var(--space-2) var(--dock-inline-left, var(--space-4));
}
.project-dock:not(:has(> *)) {
  padding-bottom: 0;
}
</style>
