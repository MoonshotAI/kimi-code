<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppSession } from '../../../api/types';
import { useSessionToasts, useWorkspaceViews } from '../../../client/composables';
import { hostsStore, projectsStore, sessionListStore, workspacesStore } from '../../../client/stores';
import { useHostProfile } from '../../../core/composables';
import { logWarn, nativePath, workspaceRootKey } from '../../../core/lib';
import { Button, Icon, SegmentedControl, Select } from '../../../ui';
import ArchivedProjects from '../../../components/settings/ArchivedProjects.vue';
import ProjectEmpty from '../../projects/empty/ProjectEmpty.vue';
import { projectActions } from '../../../client/composables/projectActions';

const props = defineProps<{
  active: boolean;
}>();

const { t } = useI18n();
const { workspaceById } = useWorkspaceViews();
const { restoreSession, loadArchivedSessions, hasDeletedTombstone } = sessionListStore();
const { deleteSessionWithToast } = useSessionToasts();

const archivedItems = ref<AppSession[]>([]);
const archivedLoading = ref(false);
const archivedLoaded = ref(false);
const archiveQuery = ref('');
const archiveWsFilter = ref<string>('all');
const archiveSort = ref<'archived-desc' | 'created-desc' | 'name-asc'>('archived-desc');

async function loadAllArchived(): Promise<void> {
  if (archivedLoading.value || archivedLoaded.value) return;
  archivedLoading.value = true;
  try {
    archivedItems.value = await loadArchivedSessions();
    archivedLoaded.value = true;
  } catch (err) {
    logWarn('loadAllArchived failed', err);
  } finally {
    archivedLoading.value = false;
  }
}

watch(
  () => props.active,
  (active) => {
    if (!active) return;
    void projectActions().loadProjects({ background: true }).catch(() => undefined);
    if (!archivedLoaded.value) void loadAllArchived();
  },
  { immediate: true },
);

function archiveWorkspaceOf(session: AppSession): { id: string; label: string; path?: string } {
  const id = workspacesStore().workspaceIdForSession(session);
  const workspace = workspacesStore().workspaces.find((w) => w.id === id);
  if (workspace === undefined) return { id: workspaceRootKey(session.cwd), label: nativePath(session.cwd) };
  const shortPath = workspaceById.value.get(id)?.shortPath ?? nativePath(workspace.root);
  return { id, label: workspace.name, path: hostsStore().workspacePathLabel({ shortPath, hostId: workspace.hostId }, t) };
}

const archiveWorkspaces = computed(() => {
  const workspaces = new Map(archivedItems.value.map(archiveWorkspaceOf).map((workspace) => [workspace.id, workspace]));
  return Array.from(workspaces.values(), ({ id, label, path }) => ({ value: id, label, description: path }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
});
const archiveWorkspaceSelectOptions = computed(() => [
  { value: 'all', label: t('settings.archivedAllWorkspaces') },
  ...archiveWorkspaces.value,
]);

const filteredArchived = computed<AppSession[]>(() => {
  const q = archiveQuery.value.trim().toLowerCase();
  let rows = archivedItems.value.filter((s) => s.archived === true && !hasDeletedTombstone(s.id));
  if (archiveWsFilter.value !== 'all') {
    rows = rows.filter((s) => archiveWorkspaceOf(s).id === archiveWsFilter.value);
  }
  if (q) rows = rows.filter((s) => s.title.toLowerCase().includes(q));
  rows = rows.slice();
  if (archiveSort.value === 'archived-desc') {
    rows.sort((a, b) =>
      (b.archivedAt ?? b.updatedAt).localeCompare(a.archivedAt ?? a.updatedAt),
    );
  } else if (archiveSort.value === 'created-desc') {
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } else {
    rows.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  }
  return rows;
});

const { towerProjectsAvailable } = useHostProfile();
const towerProjects = computed(() => (towerProjectsAvailable.value ? projectsStore().projects : []));

const archivedProjects = computed(() => {
  if (archiveWsFilter.value !== 'all') return [];
  const q = archiveQuery.value.trim().toLowerCase();
  const list = towerProjects.value.filter(
    (project) => project.archivedAt !== undefined && (q === '' || project.name.toLowerCase().includes(q)),
  );
  return list.toSorted((a, b) =>
    archiveSort.value === 'name-asc'
      ? a.name.localeCompare(b.name, 'zh')
      : archiveSort.value === 'created-desc'
        ? b.createdAt.localeCompare(a.createdAt)
        : (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''),
  );
});
const nothingArchived = computed(
  () => archivedItems.value.length === 0 && towerProjects.value.every((project) => project.archivedAt === undefined),
);

const groupedArchived = computed<{ id: string; label: string; path?: string; items: AppSession[] }[]>(() => {
  const map = new Map<string, { id: string; label: string; path?: string; items: AppSession[] }>();
  for (const s of filteredArchived.value) {
    const workspace = archiveWorkspaceOf(s);
    const group = map.get(workspace.id) ?? { ...workspace, items: [] };
    group.items.push(s);
    map.set(workspace.id, group);
  }
  return Array.from(map.values());
});

async function onRestore(id: string): Promise<void> {
  const ok = await restoreSession(id);
  if (ok) {
    archivedItems.value = archivedItems.value.filter((s) => s.id !== id);
  }
}

async function onDeleteArchived(s: AppSession): Promise<void> {
  await deleteSessionWithToast(s.id, { title: s.title, worktree: s.worktree });
  if (hasDeletedTombstone(s.id)) {
    archivedItems.value = archivedItems.value.filter((x) => x.id !== s.id);
  }
}

function archiveTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <h4 class="panel-title">{{ t('settings.archivedTitle') }}</h4>
      <p class="panel-desc">{{ t('settings.archivedDesc') }}</p>
    </div>

    <div class="archive-toolbar">
      <label class="archive-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
        <input v-model="archiveQuery" :placeholder="t('settings.archivedSearch')" />
      </label>
      <Select
        :model-value="archiveWsFilter"
        :options="archiveWorkspaceSelectOptions"
        size="sm"
        :aria-label="t('settings.archivedAllWorkspaces')"
        @update:model-value="archiveWsFilter = $event as string"
      />
      <SegmentedControl
        size="sm"
        :model-value="archiveSort"
        :options="[
          { value: 'archived-desc', label: t('settings.archivedSortArchived'), icon: 'clock' },
          { value: 'created-desc', label: t('settings.archivedSortCreated'), icon: 'calendar-schedule' },
          { value: 'name-asc', label: t('settings.archivedSortName'), icon: 'sort' },
        ]"
        @update:model-value="archiveSort = $event as 'archived-desc' | 'created-desc' | 'name-asc'"
      />
    </div>

    <ArchivedProjects v-if="archivedProjects.length > 0" :projects="archivedProjects" :format-time="archiveTime" />
    <div v-if="archivedLoading" class="archive-empty">
      {{ t('settings.archivedLoadingAll') }}
    </div>

    <template v-else>
      <div v-if="groupedArchived.length > 0" class="archive-list">
        <section v-for="g in groupedArchived" :key="g.id" class="archive-card">
          <div class="archive-workspace">
            <Icon name="folder-closed" size="md" />
            <span class="path">{{ g.label }}</span>
            <span v-if="g.path" class="path hint">{{ g.path }}</span>
            <span class="count">{{ t('settings.archivedSessionsCount', { count: g.items.length }) }}</span>
          </div>
          <div class="setting-card">
            <div v-for="s in g.items" :key="s.id" class="archive-row">
              <div class="archive-meta">
                <div class="archive-name">{{ s.title }}</div>
                <div class="archive-time">{{ t('settings.archivedAt', { time: archiveTime(s.archivedAt ?? s.updatedAt) }) }}</div>
              </div>
              <Button variant="secondary" @click="onRestore(s.id)">
                <Icon name="undo" size="sm" />
                <span>{{ t('settings.archivedRestore') }}</span>
              </Button>
              <Button variant="secondary" danger @click="onDeleteArchived(s)">
                <Icon name="trash" size="sm" />
                <span>{{ t('admin.delete') }}</span>
              </Button>
            </div>
          </div>
        </section>
      </div>
      <ProjectEmpty v-else-if="nothingArchived && towerProjects.length > 0" kind="archive" size="lg" />
      <div v-else-if="archivedProjects.length === 0" class="archive-empty">
        {{ nothingArchived ? t('settings.archivedEmpty') : t('settings.archivedNoMatch') }}
      </div>
    </template>
  </section>
</template>

<style scoped src="./panel-common.css"></style>

<style scoped>
.setting-card { border-radius: var(--radius-xl); overflow: hidden; background: var(--color-surface); }
.panel-head { margin-bottom: var(--space-4); }
.panel-title { margin: 0 0 var(--space-2); font-family: var(--font-ui); font-size: var(--text-base); font-weight: var(--weight-medium); letter-spacing: 0; color: var(--color-text); }
.panel-desc { margin: 0; font-family: var(--font-ui); font-size: var(--text-xs); line-height: var(--leading-normal); color: var(--color-text-muted); max-width: 560px; }
.archive-toolbar { display: flex; align-items: center; gap: var(--space-3); margin-bottom: var(--space-4); flex-wrap: wrap; }
.archive-search { flex: 1; min-width: 200px; height: 36px; display: flex; align-items: center; gap: var(--space-2); padding: 0 var(--space-3); border-radius: var(--radius-md); border: var(--p-hairline) solid var(--color-line); color: var(--color-text-faint); font-size: var(--text-xs); background: var(--color-surface-overlay); transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out); }
.archive-search:focus-within { border-color: var(--color-accent); box-shadow: var(--p-focus-ring); color: var(--color-text-muted); }
.archive-search svg { width: 15px; height: 15px; flex: none; }
.archive-search input { width: 100%; border: none; outline: none; background: transparent; font: inherit; color: var(--color-text); user-select: text; }
.archive-list { display: flex; flex-direction: column; gap: var(--space-4); }
.archive-card .setting-card { margin-bottom: 0; }
.archive-workspace { display: flex; align-items: center; gap: var(--space-2); margin: 0 2px var(--space-2); color: var(--color-text-muted); font-size: var(--text-xs); font-weight: var(--weight-medium); }
.archive-workspace svg { width: 16px; height: 16px; color: var(--color-text-faint); flex: none; }
.archive-workspace .path { font-family: var(--font-ui); font-size: var(--text-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.archive-workspace .count { margin-left: auto; color: var(--color-text-faint); font-weight: var(--weight-medium); font-size: var(--text-xs); flex: none; }
.archive-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: var(--space-3); align-items: center; padding: var(--space-3) var(--space-4); border-top: var(--p-hairline) solid var(--color-line); }
.archive-row:first-child { border-top: none; }
.archive-row:hover { background: var(--color-hover); }
.archive-meta { min-width: 0; }
.archive-name { font-size: var(--text-sm); font-weight: var(--weight-medium); color: var(--color-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.archive-time { margin-top: 2px; font-size: var(--text-xs); color: var(--color-text-faint); font-family: var(--font-ui); }
.archive-draining { margin-bottom: var(--space-3); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); background: var(--color-accent-soft); color: var(--color-accent-hover); font-size: var(--text-xs); }
.archive-empty { padding: var(--space-6) var(--space-4); border-radius: var(--radius-xl); color: var(--color-text-faint); font-size: var(--text-xs); text-align: center; background: var(--color-surface); }
@media (max-width: 640px) {
  .archive-toolbar { flex-direction: column; align-items: stretch; }
  .archive-search { min-width: 0; }
}
</style>
