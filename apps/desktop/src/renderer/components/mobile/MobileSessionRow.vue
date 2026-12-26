<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { Session } from '../../types';
import { Icon } from '../../ui';

withDefaults(
  defineProps<{
    session: Session;
    active?: boolean;
    showProject?: boolean;
  }>(),
  {
    active: false,
    showProject: true,
  },
);

const emit = defineEmits<{
  select: [sessionId: string];
  menu: [session: Session];
}>();

const { t } = useI18n();
</script>

<template>
  <div class="s-item" :class="{ cur: active }">
    <button
      type="button"
      class="s-row-btn"
      @click="emit('select', session.id)"
    >
      <span class="s-top">
        <span class="s-title">{{ session.title }}</span>
        <span v-if="session.status === 'awaiting-approval'" class="s-tag tag-warn">{{ t('workspace.awaitingPermission') }}</span>
        <span v-else-if="session.status === 'awaiting-question'" class="s-tag tag-info">{{ t('workspace.awaitingAnswer') }}</span>
        <span v-else-if="session.status === 'running'" class="tag-run" :aria-label="t('mobile.runningLabel')" :title="t('mobile.runningLabel')"><i class="mini-spin" aria-hidden="true" /></span>
        <span v-else-if="session.status === 'aborted'" class="s-tag tag-danger">{{ t('workspace.aborted') }}</span>
        <span v-else-if="session.status === 'unread'" class="s-unread" aria-hidden="true"><i class="s-unread-dot" /></span>
        <span v-else class="s-time">{{ session.time }}</span>
      </span>
      <span v-if="showProject || session.lastPrompt?.trim()" class="s-sub">
        <span v-if="showProject" class="srow-sub m-ellipsis">{{ session.workspaceName ?? session.cwdLabel ?? '-' }}</span>
        <span v-if="session.lastPrompt?.trim()" class="s-prev m-ellipsis">{{ session.lastPrompt.trim() }}</span>
      </span>
    </button>
    <button
      type="button"
      class="s-more"
      :aria-label="t('sidebar.options')"
      :title="t('sidebar.options')"
      @click.stop="emit('menu', session)"
    >
      <Icon name="dots-horizontal" size="lg" />
    </button>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.s-item {
  position: relative;
  display: flex;
  align-items: center;
  border-bottom: var(--p-hairline) solid var(--color-line);
}
.s-item:last-child {
  border-bottom-color: transparent;
}
.s-item.cur {
  background: var(--color-accent-soft);
  border-radius: var(--radius-lg);
  border-bottom-color: transparent;
  margin: 2px -8px;
  padding: 0 6px 0 8px;
}
.s-row-btn {
  flex: 1;
  min-width: 0;
  display: block;
  padding: 11px 0;
  background: none;
  border: none;
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
  user-select: none;
  box-sizing: border-box;
}
.s-item.cur .s-row-btn {
  padding-left: 4px;
}
.s-more {
  position: absolute;
  top: 8px;
  right: 2px;
  width: 34px;
  height: 30px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 1;
}
.s-more:active {
  background: var(--color-hover);
}
.s-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding-right: 36px;
}
.s-title {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: 500;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.s-item.cur .s-title {
  color: var(--color-accent-hover);
}
.s-time {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.s-unread {
  flex: none;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.s-unread-dot {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--color-accent);
}
.s-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  min-width: 0;
}
.srow-sub {
  flex: none;
  max-width: 110px;
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--color-surface-sunken);
  color: var(--color-text-muted);
  font-size: 11px;
  line-height: 16px;
}
.s-item.cur .srow-sub {
  background: var(--color-bg);
}
.s-prev {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}
.s-tag {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  line-height: 15px;
}
.tag-warn {
  color: var(--color-warning);
  background: var(--color-warning-soft);
}
.tag-info {
  color: var(--color-link);
  background: var(--color-accent-soft);
}
.tag-danger {
  color: var(--color-danger);
  background: var(--color-danger-soft);
}
.tag-run {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  color: var(--color-accent);
}
.mini-spin {
  width: 14px;
  height: 14px;
  border-radius: var(--radius-full);
  border: 1.5px solid var(--color-accent-bd);
  border-top-color: var(--color-accent);
  animation: msrSpin 0.85s linear infinite;
}
@keyframes msrSpin {
  to { transform: rotate(360deg); }
}
</style>
