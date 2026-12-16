<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { WorkspaceGroup } from '../../types';
import { Icon } from '@moonshot-ai/app-ui';

const props = defineProps<{
  groups: WorkspaceGroup[];
}>();

const emit = defineEmits<{
  openProject: [workspaceId: string];
  menu: [workspaceId: string];
}>();

const { t } = useI18n();
const query = ref('');

const visibleGroups = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return props.groups;
  return props.groups.filter(
    (g) => g.workspace.name.toLowerCase().includes(q) || g.workspace.root.toLowerCase().includes(q),
  );
});

function sessionCountOf(g: WorkspaceGroup): number {
  return g.workspace.sessionCount ?? g.sessions.length;
}
</script>

<template>
  <div class="mpv">
    <div class="mpv-search-wrap">
      <label class="mpv-search">
        <Icon name="search" size="sm" class="mpv-search-icon" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          class="m-search-input"
          :placeholder="t('mobile.searchProjects')"
          :aria-label="t('mobile.searchProjects')"
        />
      </label>
    </div>
    <div class="mpv-scroll">
      <div class="mpv-meta">
        <span>{{ t('mobile.projectTotalCount', { n: groups.length }, groups.length) }}</span>
      </div>
      <div v-if="visibleGroups.length === 0" class="mpv-empty">{{ t('workspace.noWorkspace') }}</div>
      <div class="mpv-list">
        <div
          v-for="g in visibleGroups"
          :key="g.workspace.id"
          class="mpv-card"
        >
          <button type="button" class="mpv-open" @click="emit('openProject', g.workspace.id)">
            <span class="mpv-icon"><Icon name="folder-closed" size="lg" /></span>
            <span class="mpv-body">
              <span class="mpv-name">{{ g.workspace.name }}</span>
              <span class="mpv-path">{{ g.workspace.shortPath || g.workspace.root }}</span>
            </span>
            <span class="mpv-count">{{ t('mobile.chatCountLabel', { n: sessionCountOf(g) }, sessionCountOf(g)) }}</span>
          </button>
          <button
            type="button"
            class="mpv-more"
            :aria-label="t('sidebar.options')"
            @click.stop="emit('menu', g.workspace.id)"
          >
            <Icon name="dots-horizontal" size="lg" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.mpv {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  background: var(--color-bg);
}
.mpv-search-wrap {
  flex: none;
  padding: var(--space-3) var(--space-4) var(--space-2);
}
.mpv-search {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 38px;
  padding: 0 var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
}
.mpv-search-icon {
  flex: none;
  color: var(--color-text-faint);
}
.mpv-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 0 0 var(--space-4);
}
.mpv-meta {
  padding: 0 var(--space-5) var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.mpv-empty {
  padding: var(--space-6) var(--space-4);
  text-align: center;
  font-size: var(--text-sm);
  color: var(--color-text-faint);
}
.mpv-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 0 var(--space-4);
}
.mpv-card {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 68px;
  padding: 0 var(--space-2) 0 0;
  border-radius: var(--radius-xl);
  background: var(--color-surface-sunken);
  box-sizing: border-box;
}
.mpv-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) 0 var(--space-3) var(--space-3);
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
}
.mpv-more {
  flex: none;
  width: 36px;
  height: 40px;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.mpv-more:active {
  background: var(--color-hover);
}
.mpv-icon {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-lg);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
.mpv-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.mpv-name {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mpv-path {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mpv-count {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.mpv-chev {
  flex: none;
  color: var(--color-text-faint);
}
</style>
