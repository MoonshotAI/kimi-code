<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { TaskItem } from '../../../core/client/types';
import { Icon, IconButton, Spinner, StatusDot, Tooltip } from '../../../ui';
import { useTaskList, type TaskListEmits, type TaskListProps } from './useTaskList';

const props = defineProps<TaskListProps>();

function hasDetail(task: TaskItem): boolean {
  return Boolean((task.output && task.output.length > 0) || task.meta);
}

function handleClick(task: TaskItem): void {
  if (!isClickable(task)) return;
  panelApi?.openAgent(task.agentId ?? task.id);
}

function isClickable(task: TaskItem): boolean {
  return task.kind === 'subagent' || task.kind === 'tool' || hasDetail(task);
}

function taskModel(task: TaskItem): string | undefined {
  if (task.kind !== 'subagent') return undefined;
  return modelDisplay?.(task.model);
}
function taskEffort(task: TaskItem): string | undefined {
  if (task.kind !== 'subagent') return undefined;
  return subagentEffort?.(task.thinkingEffort);
}

const { t, locale } = useI18n();
const { panelApi, modelDisplay, subagentEffort, isCancelling, stateLabel, durationLabel } = useTaskList(props, t, locale);
const emit = defineEmits<TaskListEmits>();
</script>

<template>
  <div class="taskspane">
    <div class="tp-list">
      <div v-if="tasks.length === 0" class="tp-empty">{{ t('tasks.emptyTasks') }}</div>

      <template v-else>
        <Tooltip v-for="task in tasks" :key="task.id" :text="task.name">
        <div
          class="tp-row"
          :class="{ fail: task.state === 'fail', expandable: isClickable(task) }"
        >
          <div class="tp-main">
            <button
              v-if="isClickable(task)"
              type="button"
              class="tp-open"
              :aria-label="task.name"
              @click="handleClick(task)"
            />
            <span class="tp-glyph" role="img" :aria-label="stateLabel(task.state)">
              <StatusDot v-if="task.state === 'run'" status="running" />
              <Icon v-else-if="task.state === 'done'" class="tp-done" name="circle-check" size="sm" />
              <Icon v-else-if="task.state === 'cancelled'" class="tp-cancelled" name="stop" size="sm" />
              <Icon v-else class="tp-fail" name="close" size="sm" />
            </span>
            <span class="tp-name">{{ task.name }}</span>
            <span v-if="task.meta" class="tp-meta">{{ task.meta }}</span>
            <span v-if="taskModel(task)" class="tp-model">{{ taskModel(task) }}</span>
            <span v-if="taskEffort(task)" class="tp-model">{{ taskEffort(task) }}</span>
            <span v-if="durationLabel(task)" class="tp-time">{{ durationLabel(task) }}</span>
            <Tooltip v-if="task.state === 'run'" :text="t('tasks.stop')">
              <IconButton
                class="tp-stop"
                size="sm"
                :label="t('tasks.stop')"
                :disabled="isCancelling(task)"
                @click.stop="emit('cancel', task.id)"
              >
                <Spinner v-if="isCancelling(task)" size="sm" />
                <Icon v-else name="stop" size="sm" />
              </IconButton>
            </Tooltip>
            <Icon v-if="isClickable(task)" class="tp-chevron" name="chevron-right" size="sm" />
          </div>
        </div>
        </Tooltip>
      </template>
    </div>
  </div>
</template>

<style scoped>
.taskspane {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.tp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
}

.tp-row {
  padding: var(--space-1) 0;
}
.tp-row.fail .tp-name {
  color: var(--color-danger);
}

.tp-main {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-base);
}
.tp-row.expandable > .tp-main {
  position: relative;
  border-radius: var(--radius-lg);
  padding: var(--space-1) var(--space-2);
  margin: calc(-1 * var(--space-1)) 0;
}
.tp-row.expandable > .tp-main:hover {
  background: var(--color-hover);
}
.tp-row:not(.expandable) {
  cursor: not-allowed;
}
.tp-open {
  position: absolute;
  inset: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-lg);
  background: transparent;
  cursor: pointer;
}
.tp-open:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.tp-chevron {
  flex: none;
  color: var(--color-text-faint);
}

.tp-name {
  color: var(--color-text);
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tp-meta {
  flex: 1 1 0%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}

.tp-glyph {
  flex: none;
  width: var(--p-ic-md);
  height: var(--p-ic-md);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.tp-done {
  color: var(--color-success);
  transform: scale(0.91);
}
.tp-cancelled { color: var(--color-text-muted); }
.tp-fail { color: var(--color-danger); }

.tp-time {
  flex: none;
  font-size: var(--text-base);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
  text-autospace: normal;
}

.tp-model {
  flex: 0 1 auto;
  min-width: 0;
  font-size: var(--text-base);
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tp-stop {
  position: relative;
  flex: none;
  color: var(--color-text-muted);
}
.tp-stop:hover:not(:disabled) { color: var(--color-danger); }
@media (hover: none) {
  .tp-stop {
    width: var(--touch-target-min);
    height: var(--touch-target-min);
  }
  .tp-row.expandable > .tp-main {
    min-height: var(--touch-target-min);
  }
}

.tp-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-quaternary);
  font-size: var(--text-sm);
  user-select: none;
}

@media (max-width: 640px), (hover: none) {
  .tp-main {
    display: grid;
    grid-template-columns: var(--p-ic-md) minmax(0, 1fr) auto auto;
    align-items: center;
    column-gap: var(--space-2);
    row-gap: var(--space-1);
  }
  .tp-glyph { grid-column: 1; grid-row: 1; }
  .tp-name {
    grid-column: 2;
    grid-row: 1;
    font-size: var(--text-sm);
    line-height: var(--leading-caption);
    white-space: normal;
    text-overflow: clip;
    overflow-wrap: anywhere;
  }
  .tp-stop { grid-column: 3; grid-row: 1; }
  .tp-chevron { grid-column: 4; grid-row: 1; }
  .tp-model { grid-column: 2 / -1; grid-row: 3; }
  .tp-meta {
    grid-column: 2;
    grid-row: 2;
    font-size: var(--text-xs);
    line-height: var(--leading-caption);
    white-space: normal;
    text-overflow: clip;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .tp-time {
    grid-column: 3 / -1;
    grid-row: 2;
    justify-self: end;
    align-self: start;
    font-size: var(--text-xs);
    white-space: nowrap;
  }
  .tp-main:not(:has(.tp-meta)) .tp-time {
    grid-column: 3 / -1;
    grid-row: 1;
    align-self: center;
  }
  .tp-stop {
    width: var(--touch-target-min);
    height: var(--touch-target-min);
    border-radius: var(--radius-md);
    background: var(--color-hover);
  }
  .tp-stop :deep(svg) {
    width: var(--p-ic-dock);
    height: var(--p-ic-dock);
  }
  .tp-row + .tp-row {
    border-top: var(--p-hairline) solid var(--color-line);
    padding-top: var(--space-2);
  }
}
</style>
