<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AppWorkspaceTask, AppWorkspaceTaskRef, AppWorkspaceTaskRun } from '@moonshot-ai/app-core/api';
import type { TaskCenterTarget } from '@moonshot-ai/app-core/lib';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { Button, Icon, IconButton, Menu, MenuItem, focusMenuContainerItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import '../lib/anchored-menu.css';
import { runStateText } from './runStateText';
import { taskDate, taskHeading } from './taskPresentation';

const props = defineProps<{ tasks: AppWorkspaceTask[]; taskRef?: AppWorkspaceTaskRef; detail?: AppWorkspaceTask; runs: AppWorkspaceTaskRun[];
  names: ReadonlyMap<string, string>; available: boolean; pending: boolean; canRun: (task: AppWorkspaceTask) => boolean }>();
const emit = defineEmits<{ open: [target: TaskCenterTarget]; session: [id: string]; run: [task: AppWorkspaceTask]; cancel: [task: AppWorkspaceTask] }>();
const i18n = useKimiI18n();
const { t } = i18n;
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const selected = ref<AppWorkspaceTaskRef>();
const menuRow = computed(() => [...props.tasks, ...(props.detail ? [props.detail] : [])].find(row => row.sessionId === selected.value?.sessionId && row.taskId === selected.value?.taskId));
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef);
let menuTrigger: HTMLElement | undefined;
watch(() => [props.taskRef, props.available], close);
async function menu(row: AppWorkspaceTask, event: MouseEvent) {
  selected.value = row;
  menuTrigger = event.currentTarget as HTMLElement;
  await toggleAnchored(event, 'right');
  if (open.value) focusMenuContainerItem(menuRef.value?.el, 'Home');
}
function menuKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    menuTrigger?.focus();
  } else if (focusMenuContainerItem(menuRef.value?.el, event.key, event.shiftKey)) {
    event.preventDefault();
    event.stopPropagation();
  }
}
function action(kind: 'run' | 'cancel') {
  const row = menuRow.value;
  close();
  menuTrigger?.focus();
  if (row && kind === 'run') emit('run', row);
  else if (row) emit('cancel', row);
}
function date(value: number, timeZone: string, compact = false) {
  return taskDate(value, i18n.locale, timeZone, compact);
}
</script>

<template>
  <ul v-if="!taskRef" class="tasks">
    <li v-for="row in tasks" :key="JSON.stringify([row.sessionId, row.taskId])" class="task-card">
      <div class="task-card-heading">
        <button class="instruction" :aria-label="row.task.prompt" @click="emit('open', { workspaceId: row.workspaceId, sessionId: row.sessionId, taskId: row.taskId })">{{ taskHeading(row.task.prompt).title }}</button>
        <IconButton :label="t('workspace.taskCenter.actions', { task: taskHeading(row.task.prompt).title })" aria-haspopup="menu" :aria-expanded="open && menuRow === row" @click="menu(row, $event)"><Icon name="dots-horizontal" /></IconButton>
      </div>
      <p class="task-summary">{{ taskHeading(row.task.prompt).summary || t('workspace.taskCenter.conversationResult') }}</p>
      <button class="source-link" :disabled="!available" @click="emit('session', row.sessionId)"><Icon name="chat" size="sm" /><span>{{ names.get(row.sessionId) || row.sessionId }}</span><Icon name="arrow-up-right" size="sm" /></button>
      <p v-if="row.historyIncomplete" class="task-warning">{{ t('workspace.taskCenter.gap') }}</p>
      <p v-if="row.runCondition !== 'idle'" class="task-warning">{{ t('workspace.taskCenter.' + (row.runCondition === 'disabled' ? 'schedulingDisabled' : row.runCondition)) }}</p>
      <p v-if="row.planState === 'active' && !row.sourceLoaded" class="task-warning">{{ t('workspace.taskCenter.openSource') }}</p>
      <p v-if="row.latestExecution && !['finished', 'cancelled'].includes(row.latestExecution.state)" class="task-warning">{{ runStateText(t, row.latestExecution.state, available && row.sourceLoaded) }}</p>
      <div class="task-card-footer">
        <span class="task-time" :title="row.nextFireAt != null ? date(row.nextFireAt, row.timeZone) + ' · ' + row.timeZone : row.timeZone"><Icon name="clock" size="sm" /><span>{{ t('workspace.taskCenter.' + (row.task.recurring === false ? 'oneTime' : 'recurring')) }}<template v-if="row.nextFireAt != null"> · {{ date(row.nextFireAt, row.timeZone, true) }}</template></span></span>
        <span class="task-state" :class="{ 'is-active': row.planState === 'active' }"><span class="state-dot" />{{ t('workspace.taskCenter.' + row.planState) }}</span>
      </div>
    </li>
  </ul>
  <section v-else class="task-detail">
    <template v-if="detail">
      <div class="detail-status"><span>{{ t('workspace.taskCenter.status') }}</span><span class="task-state" :class="{ 'is-active': detail.planState === 'active' }"><span class="state-dot" />{{ t('workspace.taskCenter.' + detail.planState) }}</span></div>
      <div class="detail-field"><h3>{{ t('workspace.taskCenter.requirement') }}</h3><div class="field-value task-prompt">{{ detail.task.prompt }}</div></div>
      <div class="detail-field"><h3>{{ t('workspace.taskCenter.schedule') }}</h3><div class="field-value schedule-info">
        <p>{{ t('workspace.taskCenter.' + (detail.task.recurring === false ? 'oneTime' : 'recurring')) }} · <code>{{ detail.task.cron }}</code> · {{ detail.timeZone }}</p>
        <p v-if="detail.nextFireAt != null">{{ t('workspace.taskCenter.next') }} · {{ date(detail.nextFireAt, detail.timeZone) }}</p>
        <p v-if="detail.endedAt != null">{{ t('workspace.taskCenter.end') }} · {{ date(detail.endedAt, detail.timeZone) }}</p>
        <p v-if="detail.planState === 'active' && detail.task.recurring === false">{{ t('workspace.taskCenter.singleHandoff') }}</p>
        <p v-else-if="detail.staleThresholdAt != null">{{ t('workspace.taskCenter.staleThreshold', { time: date(detail.staleThresholdAt, detail.timeZone) }) }}</p>
        <p v-else-if="detail.planState === 'active' && detail.staleThresholdAt === null">{{ t('workspace.taskCenter.noAgeLimit') }}</p>
        <p>{{ t('workspace.taskCenter.' + (detail.runCondition === 'disabled' ? 'schedulingDisabled' : detail.runCondition)) }}</p>
        <p v-if="detail.planState === 'active' && !detail.sourceLoaded">{{ t('workspace.taskCenter.openSource') }}</p>
        <p v-if="detail.historyIncomplete">{{ t('workspace.taskCenter.gap') }}</p>
        <p v-if="detail.latestExecution">{{ t('workspace.taskCenter.latest') }} · {{ runStateText(t, detail.latestExecution.state, available && detail.sourceLoaded) }}</p>
      </div></div>
    </template>
    <div class="detail-field"><h3>{{ t('workspace.taskCenter.history') }}</h3>
      <ul v-if="runs.length" class="run-list"><li v-for="run in runs" :key="run.executionId"><button class="run-row" :title="run.executionId" @click="emit('open', { ...taskRef, executionId: run.executionId })"><span><span class="run-date">{{ taskDate(run.requestedAt, i18n.locale, detail?.timeZone) }}</span><span class="run-trigger">{{ t('workspace.taskCenter.' + run.trigger) }}</span></span><span class="run-state">{{ runStateText(t, run.state, available && detail?.sourceLoaded === true) }}<Icon name="chevron-right" size="sm" /></span></button></li></ul>
      <p v-else class="field-value no-runs">{{ t('workspace.taskCenter.noRuns') }}</p>
    </div>
    <div class="detail-actions">
      <Button v-if="detail" variant="ghost" :disabled="!available || pending || detail.planState !== 'active' || !detail.sourceLoaded" @click="emit('cancel', detail)">{{ t('workspace.taskCenter.cancel') }}</Button>
      <Button v-if="detail" variant="secondary" :disabled="!available || pending || !canRun(detail)" @click="emit('run', detail)">{{ t('workspace.taskCenter.run') }}</Button>
      <Button :disabled="!available" icon="chat" @click="emit('session', taskRef.sessionId)">{{ t('workspace.taskCenter.openConversation') }}</Button>
    </div>
  </section>
  <Teleport to="body"><Menu v-if="open && menuRow" ref="menuRef" class="ui-menu-floating" :style="menuStyle" @keydown="menuKey">
    <MenuItem :disabled="!available || pending || !canRun(menuRow)" @click="action('run')"><Icon name="play" size="sm" />{{ t('workspace.taskCenter.run') }}</MenuItem>
    <MenuItem danger :disabled="!available || pending || menuRow.planState !== 'active' || !menuRow.sourceLoaded" @click="action('cancel')"><Icon name="close" size="sm" />{{ t('workspace.taskCenter.cancel') }}</MenuItem>
  </Menu></Teleport>
</template>

<style scoped>
.tasks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; list-style: none; padding: 0; margin: 0; }
.task-card { min-width: 0; display: flex; flex-direction: column; padding: 26px 28px 20px; border: 1px solid var(--color-line); border-radius: 24px; background: var(--color-surface-raised); transition: border-color var(--duration-base); }
.task-card:hover { border-color: var(--color-line-strong); }
.task-card-heading { display: flex; align-items: flex-start; gap: 16px; }
.instruction { flex: 1; min-width: 0; padding: 3px 0; border: 0; background: transparent; color: var(--color-text); font: inherit; font-size: 17px; font-weight: 600; line-height: 1.5; text-align: left; cursor: pointer; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.instruction:hover { color: var(--color-text-strong); }
.task-summary { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 48px; margin: 22px 0 12px; color: var(--color-text-muted); font-size: 14px; line-height: 1.75; overflow-wrap: anywhere; }
.source-link { display: inline-flex; align-items: center; gap: 7px; align-self: flex-start; max-width: 100%; background: none; border: 0; padding: 0; color: var(--color-text-muted); font: inherit; font-size: 12px; cursor: pointer; }
.source-link { margin-bottom: 24px; }
.source-link span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-link:hover { color: var(--color-text); }
.source-link :deep(svg) { flex: none; }
.task-warning { margin: 12px 0 0; font-size: 12px; line-height: 1.6; color: var(--color-text-muted); overflow-wrap: anywhere; }
.task-card-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: auto; padding-top: 20px; border-top: 1px solid var(--color-line);  color: var(--color-text-muted); font-size: 12px; }
.task-time { display: flex; align-items: center; gap: 7px; min-width: 0; font-variant-numeric: tabular-nums; }
.task-time :deep(svg), .state-dot { flex: none; }
.task-state { display: inline-flex; align-items: center; gap: 6px; flex: none; font-size: 12px; color: var(--color-text-muted); }
.state-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: .5; }
.is-active .state-dot { background: var(--color-text); opacity: .8; }
.task-detail { display: flex; flex-direction: column; gap: 24px; }
.detail-status { display: flex; align-items: center; justify-content: space-between; font-size: 14px; }
.detail-field h3 { margin: 0 0 10px; font-size: 14px; font-weight: 500; }
.field-value, .run-list { margin: 0; padding: 18px 20px; border-radius: 16px; background: var(--color-fill-1); font-size: 14px; line-height: 1.7; }
.task-prompt { white-space: pre-wrap; overflow-wrap: anywhere; }
.schedule-info { color: var(--color-text-muted); font-size: 13px; }
.schedule-info p { margin: 0; }
.schedule-info p + p { margin-top: 6px; }
.schedule-info code { font-size: 12px; }
.run-list { list-style: none; padding: 0 18px; }
.run-list li + li { border-top: 1px solid var(--color-line); }
.run-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; padding: 17px 0; border: 0; background: transparent; text-align: left; color: var(--color-text); font: inherit; cursor: pointer; }
.run-date, .run-trigger { display: block; }
.run-trigger { color: var(--color-text-muted); font-size: 12px; }
.run-state { display: flex; align-items: center; gap: 10px; color: var(--color-text-muted); font-size: 12px; }
.no-runs { color: var(--color-text-muted); }
.detail-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; padding-top: 4px; }
button:disabled { cursor: default; opacity: .5; }
button:focus-visible { outline: none; box-shadow: var(--p-focus-ring); border-radius: 6px; }
@media (max-width: 900px) { .tasks { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) { .task-card { padding: 20px; border-radius: 20px; } .task-card-footer { align-items: flex-start; } }
</style>
