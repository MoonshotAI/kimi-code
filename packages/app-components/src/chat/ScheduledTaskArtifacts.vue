<script setup lang="ts">
import { computed, inject } from 'vue';
import { OpenScheduledTaskKey } from '@moonshot-ai/app-client/contracts';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { parseCronCreateResult, parseCronDeleteResult } from '@moonshot-ai/app-core/lib';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { turnBlocks } from '../chatTurnRendering';
import { taskHeading } from '../task-center/taskPresentation';
import { parseArgRecord, str } from './tool-calls/toolArgs';
import ResultArtifactCard from './ResultArtifactCard.vue';

const props = defineProps<{ turns: readonly ChatTurn[]; sessionId?: string | null }>();
const open = inject(OpenScheduledTaskKey, undefined);
const { t } = useKimiI18n();

const artifacts = computed(() => {
  const cards = new Map<string, { sessionId: string | null | undefined; taskId: string; title: string }>();
  for (const turn of props.turns) {
    if (turn.role !== 'assistant') continue;
    for (const block of turnBlocks(turn)) {
      if (block.kind !== 'tool' || block.tool.status !== 'ok') continue;
      const sessionId = turn.sessionId ?? props.sessionId;
      if (block.tool.name === 'CronDelete') {
        const deleted = parseCronDeleteResult(block.tool.output);
        if (deleted?.id) cards.delete(JSON.stringify([sessionId, deleted.id]));
        continue;
      }
      if (block.tool.name !== 'CronCreate') continue;
      const result = parseCronCreateResult(block.tool.output);
      if (!result?.id?.trim() || !result.cron?.trim()) continue;
      const prompt = str(parseArgRecord(block.tool.arg)?.prompt) ?? '';
      const key = JSON.stringify([sessionId, result.id]);
      cards.delete(key);
      cards.set(key, { sessionId, taskId: result.id, title: taskHeading(prompt).title || t('workspace.taskCenter.cardType') });
    }
  }
  return [...cards].map(([key, artifact]) => ({ key, ...artifact }));
});
</script>

<template>
  <div v-if="artifacts.length" class="scheduled-task-artifacts">
    <ResultArtifactCard
      v-for="artifact in artifacts"
      :key="artifact.key"
      :title="artifact.title"
      :kind="t('workspace.taskCenter.cardType')"
      icon="clock"
      :action="t('workspace.taskCenter.open')"
      :disabled="!open || !artifact.sessionId"
      whole-card
      @open="artifact.sessionId && open?.(artifact.sessionId, artifact.taskId)"
    />
  </div>
</template>

<style scoped>
.scheduled-task-artifacts { display: grid; gap: var(--space-2); margin-top: var(--space-3); }
</style>
