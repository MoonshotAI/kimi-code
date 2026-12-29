<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppSession } from '../../../api/types';
import { useSessionToasts, useWorkspaceViews } from '../../../client/composables';
import { hostsStore, projectsStore, sessionListStore, workspacesStore } from '../../../client/stores';
import { useHostProfile } from '../../../core/composables';
import { logWarn, nativePath, workspaceRootKey } from '../../../core/lib';
import { splitSearchMatches } from '../../../lib/highlightMatch';
import { Button, Icon, SearchField, SegmentedControl, Select, Spinner } from '../../../ui';
import ArchivedProjects from '../../../components/settings/ArchivedProjects.vue';
import ProjectEmpty from '../../projects/empty/ProjectEmpty.vue';
import { projectActions } from '../../../client/composables/projectActions';
import SettingsPageAction, { SettingsPageActionsKey } from '../SettingsPageAction.vue';
import { SettingsRow, SettingsSection } from '../ui';

const props = defineProps<{
  active: boolean;
}>();

const { t } = useI18n();
const hasPageActionHost = inject(SettingsPageActionsKey, null) !== null;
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
  return Array.from(workspaces.values(), ({ id, label }) => ({ value: id, label }))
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
    <SettingsPageAction v-if="hasPageActionHost && active" slot="subtitle">
      <p class="panel-desc">{{ t('settings.archivedDesc') }}</p>
    </SettingsPageAction>
    <p v-else class="panel-desc panel-desc--standalone">{{ t('settings.archivedDesc') }}</p>

    <div class="archive-toolbar">
      <SearchField
        v-model="archiveQuery"
        class="archive-search"
        :aria-label="t('settings.archivedSearch')"
        :placeholder="t('settings.archivedSearch')"
      />
      <SegmentedControl
        size="sm"
        class="archive-sort"
        :model-value="archiveSort"
        :options="[
          { value: 'archived-desc', label: t('settings.archivedSortArchived') },
          { value: 'created-desc', label: t('settings.archivedSortCreated') },
          { value: 'name-asc', label: t('settings.archivedSortName') },
        ]"
        @update:model-value="archiveSort = $event as 'archived-desc' | 'created-desc' | 'name-asc'"
      />
      <div class="archive-ws">
        <Select
          :model-value="archiveWsFilter"
          :options="archiveWorkspaceSelectOptions"
          :menu-min-width="240"
          menu-align="end"
          size="sm"
          filterable
          :filter-placeholder="t('plugins.searchProjects')"
          :aria-label="t('settings.archivedAllWorkspaces')"
          @update:model-value="archiveWsFilter = $event as string"
        >
          <template #option-icon>
            <Icon name="folder-closed" size="sm" />
          </template>
        </Select>
      </div>
    </div>

    <ArchivedProjects v-if="archivedProjects.length > 0" :projects="archivedProjects" :format-time="archiveTime" />

    <div v-if="archivedLoading" class="archive-state" role="status">
      <Spinner class="archive-state__spinner" size="lg" />
      <span>{{ t('settings.archivedLoadingAll') }}</span>
    </div>

    <template v-else>
      <div v-if="groupedArchived.length > 0" class="archive-list">
        <section v-for="g in groupedArchived" :key="g.id" class="archive-card">
          <div class="archive-workspace">
            <Icon name="folder-closed" size="md" />
            <span class="path">{{ g.label }}</span>
            <span v-if="g.path" class="path archive-workspace-path">{{ g.path }}</span>
            <span class="count">{{ t('settings.archivedSessionsCount', { count: g.items.length }) }}</span>
          </div>
          <SettingsSection>
            <SettingsRow v-for="s in g.items" :key="s.id" lines="two" class="archive-row">
              <div class="archive-name">
                <template v-for="(segment, index) in splitSearchMatches(s.title, archiveQuery)" :key="index">
                  <mark v-if="segment.match" class="archive-match">{{ segment.text }}</mark>
                  <template v-else>{{ segment.text }}</template>
                </template>
              </div>
              <div class="archive-time">{{ t('settings.archivedAt', { time: archiveTime(s.archivedAt ?? s.updatedAt) }) }}</div>
              <template #trail>
                <Button variant="secondary" size="xs" icon="undo" @click="onRestore(s.id)">
                  {{ t('settings.archivedRestore') }}
                </Button>
                <Button variant="secondary" danger size="xs" icon="trash" @click="onDeleteArchived(s)">
                  {{ t('admin.delete') }}
                </Button>
              </template>
            </SettingsRow>
          </SettingsSection>
        </section>
      </div>
      <ProjectEmpty v-else-if="nothingArchived && towerProjects.length > 0" kind="archive" size="lg" />
      <div v-else-if="archivedProjects.length === 0" class="archive-state">
        {{ nothingArchived ? t('settings.archivedEmpty') : t('settings.archivedNoMatch') }}
      </div>
    </template>
  </section>
</template>

<style scoped>
.panel-desc {
  margin: 0;
  max-width: 560px;
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.panel-desc--standalone {
  margin-bottom: var(--space-4);
}
.archive-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--space-8);
  margin-bottom: var(--space-4);
}
.archive-search {
  min-width: min(240px, 100%);
}
.archive-sort,
.archive-ws {
  flex: none;
}
.archive-ws {
  max-width: min(200px, 40%);
}
.archive-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-1-5);
  padding: var(--space-10) var(--space-4);
  text-align: center;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text-muted);
}
.archive-state__spinner {
  width: 24px;
  height: 24px;
}
.archive-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.archive-card {
  border: var(--p-hairline) solid var(--color-separator);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.archive-row {
  min-height: 60px;
  padding: 10px var(--space-3) 10px var(--space-4);
}
.archive-workspace {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4) var(--space-2);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: var(--leading-settings-caption);
}
.archive-workspace svg {
  width: 18px;
  height: 18px;
  color: var(--color-text-muted);
  flex: none;
}
.archive-workspace .path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.archive-workspace .path:first-of-type {
  flex: none;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: var(--leading-settings-body);
}
.archive-workspace-path {
  color: var(--color-text-faint);
  font-weight: var(--weight-regular);
}
.archive-workspace .count {
  margin-left: auto;
  color: var(--color-text-faint);
  font-weight: var(--weight-regular);
  flex: none;
}
.archive-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
}
.archive-match {
  background: transparent;
  color: var(--color-accent);
}
.archive-time {
  margin-top: 2px;
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
@media (max-width: 640px) {
  .archive-toolbar { flex-direction: column; align-items: stretch; }
  .archive-search { min-width: 0; }
}
</style>
