<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Textarea } from '@moonshot-ai/app-ui';
import type { AppUpcomingGoal } from '@moonshot-ai/app-core/api';

const props = defineProps<{
  open: boolean;
  goals: readonly AppUpcomingGoal[];
  busy: boolean;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  move: [goalId: string, direction: 'up' | 'down'];
  remove: [goalId: string];
  edit: [goalId: string, objective: string];
}>();

const { t } = useI18n();
const editingId = ref<string | null>(null);
const draft = ref('');

const canMoveUp = computed(() => (index: number) => index > 0);
const canMoveDown = computed(() => (index: number) => index < props.goals.length - 1);

watch(
  () => props.open,
  (open) => {
    if (open) return;
    editingId.value = null;
    draft.value = '';
  },
);

function startEdit(goal: AppUpcomingGoal): void {
  editingId.value = goal.id;
  draft.value = goal.objective;
}

function cancelEdit(): void {
  editingId.value = null;
  draft.value = '';
}

function saveEdit(): void {
  const id = editingId.value;
  const objective = draft.value.trim();
  if (id === null || objective.length === 0) return;
  editingId.value = null;
  draft.value = '';
  emit('edit', id, objective);
}

function close(): void {
  emit('update:open', false);
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('commands.goal.queue.title')"
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <p v-if="goals.length === 0" class="goal-queue-empty">
      {{ t('commands.goal.queue.empty') }}
    </p>
    <ul v-else class="goal-queue-list">
      <li v-for="(goal, index) in goals" :key="goal.id" class="goal-queue-item">
        <div v-if="editingId === goal.id" class="goal-queue-edit">
          <Textarea
            v-model="draft"
            :aria-label="t('commands.goal.queue.objectiveLabel')"
            :rows="4"
          />
          <div class="goal-queue-actions">
            <Button variant="ghost" :disabled="busy" @click="cancelEdit()">
              {{ t('commands.goal.queue.cancel') }}
            </Button>
            <Button variant="primary" :disabled="busy || draft.trim().length === 0" @click="saveEdit()">
              {{ t('commands.goal.queue.save') }}
            </Button>
          </div>
        </div>
        <template v-else>
          <p class="goal-queue-objective">{{ goal.objective }}</p>
          <p class="goal-queue-position">
            {{ t('commands.goal.queue.position', { index: index + 1, total: goals.length }) }}
          </p>
          <div class="goal-queue-actions">
            <Button
              variant="ghost"
              :disabled="busy || !canMoveUp(index)"
              @click="emit('move', goal.id, 'up')"
            >
              {{ t('commands.goal.queue.moveUp') }}
            </Button>
            <Button
              variant="ghost"
              :disabled="busy || !canMoveDown(index)"
              @click="emit('move', goal.id, 'down')"
            >
              {{ t('commands.goal.queue.moveDown') }}
            </Button>
            <Button variant="ghost" :disabled="busy" @click="startEdit(goal)">
              {{ t('commands.goal.queue.edit') }}
            </Button>
            <Button variant="ghost" :disabled="busy" @click="emit('remove', goal.id)">
              {{ t('commands.goal.queue.delete') }}
            </Button>
          </div>
        </template>
      </li>
    </ul>
    <template #foot>
      <Button variant="ghost" @click="close()">{{ t('commands.goal.queue.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.goal-queue-empty {
  margin: 0;
  color: var(--text-secondary);
}

.goal-queue-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.goal-queue-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
}

.goal-queue-objective {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.goal-queue-position {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
}

.goal-queue-edit {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.goal-queue-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
