<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { tasksStore } from '@moonshot-ai/app-client/stores';
import { Badge, Button, Dialog, EmptyState } from '@moonshot-ai/app-ui';

const MAIN_AGENT_ID = 'main';

const props = defineProps<{
  open: boolean;
  sessionId: string | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const store = tasksStore();

const tasks = computed(() => (props.sessionId ? store.tasksOf(props.sessionId, MAIN_AGENT_ID) : []));
</script>

<template>
  <Dialog :open="open" :title="t('settings.toolsDialogs.tasksTitle')" @close="emit('close')">
    <div class="tasks-dialog">
      <EmptyState v-if="tasks.length === 0" :title="t('settings.toolsDialogs.tasksEmpty')" />
      <div v-else class="tasks-dialog__list">
        <div v-for="task in tasks" :key="task.taskId" class="tasks-dialog__row">
          <div class="tasks-dialog__info">
            <div class="tasks-dialog__head">
              <Badge>{{ task.kind }}</Badge>
              <Badge>{{ task.state }}</Badge>
              <span class="tasks-dialog__desc">{{ task.description || task.command || task.taskId }}</span>
            </div>
            <span v-if="task.resultSummary || task.stateReason" class="tasks-dialog__meta">
              {{ task.resultSummary || task.stateReason }}
            </span>
          </div>
          <div v-if="task.state === 'running' && task.parentToolCallId" class="tasks-dialog__actions">
            <Button
              v-if="!task.detached"
              size="sm"
              variant="secondary"
              @click="store.detachTask(task.parentToolCallId)"
            >
              {{ t('settings.toolsDialogs.taskBackground') }}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              @click="store.cancelTask(task.parentToolCallId)"
            >
              {{ t('settings.toolsDialogs.taskStop') }}
            </Button>
          </div>
        </div>
      </div>
    </div>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('settings.toolsDialogs.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.tasks-dialog { display: flex; flex-direction: column; gap: var(--space-3); min-width: 440px; }
.tasks-dialog__list { display: flex; flex-direction: column; gap: var(--space-2); max-height: 360px; overflow-y: auto; }
.tasks-dialog__row { display: flex; justify-content: space-between; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); flex-wrap: wrap; }
.tasks-dialog__info { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; flex: 1 1 auto; }
.tasks-dialog__head { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.tasks-dialog__desc { font-size: var(--text-sm); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.tasks-dialog__meta { font-size: var(--text-xs); color: var(--color-text-muted); overflow-wrap: anywhere; }
.tasks-dialog__actions { display: flex; gap: var(--space-2); }
</style>
