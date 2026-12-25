<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Link, Spinner } from '../../../ui';
import type { AppProjectWorktree } from '../../../core/api';
import { sizeText } from './format';
import { worktreeTitle, type WorktreeStatus } from './worktreeView';

const props = defineProps<{
  worktree: AppProjectWorktree;
  status: WorktreeStatus;
  menuOpen?: boolean;
}>();
const emit = defineEmits<{ link: []; menu: [event: MouseEvent] }>();

const { t } = useI18n();
const spare = computed(() => props.worktree.state === 'spare');
const under = computed(() => {
  if (!spare.value) return props.worktree.branch ?? '';
  const title = props.worktree.lastThreadTitle;
  return title === undefined ? '' : t('projectWorktrees.list.lastUsedBy', { title });
});
</script>

<template>
  <div class="worktree" :data-worktree="worktree.id">
    <div class="ps-main">
      <div class="ps-title" :data-hint="worktreeTitle(worktree, t)">{{ worktreeTitle(worktree, t) }}</div>
      <div class="under" :class="{ 'is-branch': !spare }">{{ under }}</div>
    </div>
    <span class="ps-status" :class="{ 'is-you': status.waiting }">
      <Spinner v-if="status.busy" size="xs" />
      {{ status.text }}
      <Link v-if="status.link" class="ps-link" @click="emit('link')">{{ t(`projectWorktrees.list.${status.link}`) }}</Link>
    </span>
    <span class="ps-size">{{ sizeText(worktree.sizeBytes) }}</span>
    <span v-if="worktree.state === 'removing'" class="no-menu" />
    <IconButton
      v-else
      size="sm"
      :label="t('projectWorktrees.list.more')"
      :data-hint="t('projectWorktrees.list.more')"
      :pressed="menuOpen ? true : undefined"
      aria-haspopup="menu"
      :aria-expanded="menuOpen === true"
      @click="emit('menu', $event)"
    >
      <Icon name="dots-horizontal" size="sm" />
    </IconButton>
  </div>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.worktree { display: flex; align-items: center; gap: var(--space-3); min-height: 52px; padding: 7px var(--space-3) 7px var(--space-4); }
.worktree:hover { background: var(--color-hover); }
.worktree:last-child { border-radius: 0 0 var(--radius-xl) var(--radius-xl); }
.under { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--text-xs); line-height: 17px; color: var(--color-text-muted); }
.under.is-branch { font-family: var(--font-mono); font-variant-ligatures: none; font-size: 11.5px; }
.worktree :deep(.ui-icon-button svg) { width: 14px; height: 14px; }
.no-menu { flex: none; width: var(--icon-button-sm); }
@media (max-width: 640px) {
  .ps-size { display: none; }
  .ps-status { flex: 0 1 auto; min-width: 0; }
}
</style>
