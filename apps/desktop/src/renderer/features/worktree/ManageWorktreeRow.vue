<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Checkbox, Icon, IconButton, Spinner, Tooltip } from '../../ui';
import { worktreeFailureText, worktreeSizeText, type WorktreeManageRow } from '../../client/lib';
import { ExpandToggle, StatusLabel } from '../settings/ui';
import WorktreeOutput from './WorktreeOutput.vue';

const props = defineProps<{
  row: WorktreeManageRow;
  batchMode: boolean;
  selected: boolean;
  outputOpen: boolean;
  pending?: boolean;
  risk?: { text: string; waiting: boolean };
}>();

const emit = defineEmits<{
  toggleSelect: [];
  openSession: [sessionId: string];
  delete: [];
  toggleOutput: [];
}>();

const { t } = useI18n();
const tr = (key: string, params?: Record<string, unknown>): string => (params === undefined ? t(key) : t(key, params));

const size = computed(() => worktreeSizeText(props.row, tr));

const note = computed(() => {
  const row = props.row;
  if (row.noSession) return t('worktreeManage.noSession');
  return row.sessionsInUse > 1 ? t('worktreeManage.sessionsInUse', { n: row.sessionsInUse }) : '';
});

const blockedHint = computed(() => (props.row.busy ? t('worktreeManage.sessionRunning') : null));

const failure = computed(() =>
  props.row.status === 'failed' ? worktreeFailureText(props.row.failureReason, tr) : null,
);

function onDelete(): void {
  if (!props.row.deletable || props.pending) return;
  emit('delete');
}

function onSelect(): void {
  if (props.row.deletable) emit('toggleSelect');
}
</script>

<template>
  <div
    class="manage-row"
    :class="{ 'is-project': risk !== undefined, 'is-deleting': row.status === 'deleting' }"
    :data-path="row.path"
  >
    <div class="manage-row__top">
      <Tooltip v-if="batchMode" :text="blockedHint">
        <span class="manage-row__check">
          <Checkbox
            :model-value="selected && row.deletable"
            :disabled="!row.deletable"
            :label="t('worktreeManage.selectWorktree', { name: row.title })"
            @update:model-value="onSelect"
          />
        </span>
      </Tooltip>
      <div class="manage-row__main">
        <div class="manage-row__title">
          <span class="manage-row__name" :class="{ 'is-directory': row.titleIsDirectory }">{{ row.title }}</span>
          <StatusLabel
            v-if="row.label"
            status="muted"
            :label="t(row.label === 'deleted' ? 'worktreeManage.labelDeleted' : 'worktreeManage.labelArchived')"
          />
        </div>
        <div class="manage-row__meta">
          <span v-if="row.branch !== undefined" class="manage-row__branch">{{ row.branch }}</span>
          <span v-if="row.branch !== undefined && note" class="manage-row__sep" aria-hidden="true">｜</span>
          <span v-if="note" class="manage-row__note">{{ note }}</span>
        </div>
      </div>
      <span
        v-if="risk !== undefined"
        class="manage-row__risk"
        :class="{ 'is-waiting': risk.waiting }"
      >{{ risk.text }}</span>
      <div class="manage-row__trail" :class="{ 'has-size': size !== '' && row.status !== 'deleting' }">
        <span v-if="size !== '' && row.status !== 'deleting'" class="manage-row__size">{{ size }}</span>
        <div class="manage-row__actions">
          <span v-if="row.status === 'deleting'" class="manage-row__deleting">
            <Spinner size="xs" />
            <span>{{ t('worktreeManage.deleting') }}</span>
          </span>
          <template v-else-if="!batchMode">
            <IconButton
              v-if="row.openSessionId"
              class="manage-row__open"
              size="sm"
              :label="t('worktreeManage.openSession')"
              :tooltip="t('worktreeManage.openSession')"
              @click="emit('openSession', row.openSessionId)"
            >
              <Icon name="message" size="md" />
            </IconButton>
            <IconButton
              class="manage-row__delete"
              :class="{ 'is-unavailable': !row.deletable }"
              size="sm"
              :label="t('worktreeManage.delete')"
              :tooltip="blockedHint ?? t('worktreeManage.delete')"
              :aria-disabled="!row.deletable"
              @click="onDelete"
            >
              <Icon name="trash" size="md" />
            </IconButton>
          </template>
        </div>
      </div>
    </div>
    <div v-if="failure !== null" class="manage-row__failure">
      <span class="manage-row__failure-message">
        <Icon name="alert-triangle" size="md" />
        <span>{{ failure }}</span>
      </span>
      <ExpandToggle
        v-if="row.output"
        :expanded="outputOpen"
        :label="outputOpen ? t('worktreeManage.hideOutput') : t('worktreeManage.viewOutput')"
        @update:expanded="emit('toggleOutput')"
      />
    </div>
    <WorktreeOutput v-if="failure !== null && outputOpen && row.output" class="manage-row__output" :text="row.output" />
  </div>
</template>

<style scoped>
.manage-row {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 10px var(--space-3) 10px var(--space-4);
  font-family: var(--font-ui);
}
.manage-row__top {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}
.manage-row.is-project { min-height: 52px; margin: 0; padding: 7px var(--space-3) 7px var(--space-4); }
.is-project .manage-row__name { font-weight: var(--weight-option-label); line-height: 20px; }
.is-project .manage-row__meta { margin-top: 0; font-size: 11.5px; line-height: 17px; color: var(--color-text-muted); }
.manage-row__risk { flex: none; font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.manage-row__risk.is-waiting { font-weight: var(--weight-medium); color: var(--color-warning); }
.manage-row__check {
  display: inline-flex;
  flex: none;
}
.manage-row__main {
  flex: 1;
  min-width: 0;
}
.manage-row__title {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
}
.manage-row__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
}
.manage-row__meta {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-muted);
}
.manage-row__sep,
.manage-row__note {
  color: var(--color-text-faint);
}
.manage-row__failure {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-1);
  font-size: var(--text-xs);
  line-height: 18px;
}
.manage-row__failure-message {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  color: var(--color-danger);
}
.manage-row__failure-message :deep(svg) {
  flex: none;
}
.manage-row__output {
  margin-top: var(--space-2);
}
.manage-row__trail {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex: none;
}
.manage-row__size {
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-muted);
  white-space: nowrap;
  pointer-events: none;
}
.manage-row__actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: 2px;
}
.manage-row__trail.has-size .manage-row__actions {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.manage-row:hover .manage-row__trail.has-size .manage-row__actions,
.manage-row:focus-within .manage-row__trail.has-size .manage-row__actions {
  opacity: 1;
}
.manage-row:hover .manage-row__trail.has-size .manage-row__size,
.manage-row:focus-within .manage-row__trail.has-size .manage-row__size {
  opacity: 0;
}
.manage-row__deleting {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.manage-row.is-deleting .manage-row__main { opacity: 0.6; }
.manage-row__delete.is-unavailable {
  opacity: 0.4;
  cursor: not-allowed;
}
.manage-row__delete.is-unavailable:hover {
  background: transparent;
  color: var(--color-text-muted);
}
</style>
