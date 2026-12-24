<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Spinner } from '@moonshot-ai/app-ui';
import type { AppProjectWorktree, AppWorktree } from '@moonshot-ai/app-core/api';
import { sizeText } from '../projects/settings/format';
import { worktreeTitle, type WorktreeStatus } from '../projects/settings/worktreeView';

const props = defineProps<{ worktree: AppWorktree; record?: AppProjectWorktree; status?: WorktreeStatus }>();
const { t } = useI18n();

const state = computed(() => props.worktree.project?.state ?? 'in_use');
const spare = computed(() => props.record?.state === 'spare');
const title = computed(() =>
  props.record === undefined ? props.worktree.project?.threadTitle ?? props.worktree.name : worktreeTitle(props.record, t));
const under = computed(() => {
  if (!spare.value) return props.worktree.branch ?? '';
  const last = props.record?.lastThreadTitle;
  return last === undefined ? '' : t('projectWorktrees.list.lastUsedBy', { title: last });
});
const waiting = computed(() => props.status?.waiting ?? (state.value === 'kept' || state.value === 'attention'));
const statusText = computed(() =>
  props.status?.text ?? (state.value === 'spare' ? t('projectWorktrees.list.spare') : t(`projectWorktrees.state.${state.value}`)),
);
</script>

<template>
  <div class="project-worktree" :data-path="worktree.path">
    <div class="main">
      <div class="title" :title="worktree.path">{{ title }}</div>
      <div class="branch" :class="{ 'is-text': spare }">{{ under }}</div>
    </div>
    <span class="status" :class="{ 'is-waiting': waiting }"><Spinner v-if="status?.busy" size="xs" />{{ statusText }}</span>
    <span class="size">{{ sizeText(worktree.sizeBytes) }}</span>
  </div>
</template>

<style scoped>
.project-worktree { display: flex; align-items: center; gap: var(--space-3); min-height: 52px; padding: 7px var(--space-3) 7px var(--space-4); }
.main { flex: 1; min-width: 0; }
.title, .branch { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.title { font-size: var(--text-sm); font-weight: var(--weight-option-label); line-height: 20px; color: var(--color-text); }
.branch { font-family: var(--font-mono); font-variant-ligatures: none; font-size: 11.5px; line-height: 17px; color: var(--color-text-muted); }
.branch.is-text { font-family: inherit; font-size: var(--text-xs); }
.status { flex: none; display: inline-flex; align-items: center; gap: var(--space-1-5); font-size: var(--text-xs); line-height: 18px; color: var(--color-text-muted); }
.status.is-waiting { font-weight: var(--weight-medium); color: var(--color-warning); }
.size { flex: none; width: 52px; font-size: var(--text-xs); text-align: right; color: var(--color-text-muted); }
</style>
