<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Icon, IconButton, Spinner, Tooltip } from '@moonshot-ai/app-ui';
import { WORKTREE_DISK_REMINDER_THRESHOLD_BYTES } from '@moonshot-ai/app-core/lib';
import { useWorktreeManageDialogs } from '@moonshot-ai/app-client/composables';
import { track } from '@moonshot-ai/app-client/contracts';
import { formatWorktreeSize, worktreeManageRow, type WorktreeManageRow } from '@moonshot-ai/app-client/lib';
import type { AppWorktree, WorktreeInspection } from '@moonshot-ai/app-core/api';
import { worktreesStore } from '@moonshot-ai/app-client/stores';
import SettingsSection from '../projects/settings/SettingsSection.vue';
import { sizeText } from '../projects/settings/format';
import GlobalProjectWorktrees from '../worktree/GlobalProjectWorktrees.vue';
import ManageWorktreeRow from '../worktree/ManageWorktreeRow.vue';

const emit = defineEmits<{
  openSession: [sessionId: string];
  manageProject: [projectId: string];
}>();

const { t } = useI18n();
const store = worktreesStore();
const { deleteDialog, deleteRequestPending, requestWorktreeDeletion } = useWorktreeManageDialogs();

interface GroupView {
  key: string;
  name: string;
  summary: string;
  rows: WorktreeManageRow[];
  deletable: string[];
}

const collapsed = reactive(new Set<string>());
const batchMode = ref(false);
const selected = reactive(new Set<string>());
const outputPath = ref<string | null>(null);
const viewedFailures = new Set<string>();

function rowOf(item: AppWorktree): WorktreeManageRow {
  return worktreeManageRow(item, store.removalFor(item.path), store.deletedSessionTitles[item.path]);
}

function sizeOf(items: readonly AppWorktree[]): number {
  return items.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0);
}

const groups = computed<GroupView[]>(() =>
  store.groups.flatMap((group) => {
    const items = group.items.filter((item) => item.project === undefined);
    if (items.length === 0) return [];
    const rows = items.map(rowOf);
    const size = formatWorktreeSize(items.length === group.items.length ? group.sizeBytes : sizeOf(items));
    const count = t('worktreeManage.projectSummary', { n: rows.length });
    return [{
      key: group.key,
      name: group.name,
      summary: size === '' ? count : `${count} · ${size}`,
      rows,
      deletable: rows.filter((row) => row.deletable).map((row) => row.path),
    }];
  }),
);

interface ProjectView {
  id: string;
  name: string;
  items: AppWorktree[];
  bytes: number;
}

const projects = computed<ProjectView[]>(() => {
  const found = new Map<string, ProjectView>();
  for (const item of store.items) {
    if (item.project === undefined || item.project.deleted) continue;
    const view = found.get(item.project.id) ?? { id: item.project.id, name: item.project.name, items: [], bytes: 0 };
    view.items.push(item);
    view.bytes += item.sizeBytes ?? 0;
    found.set(view.id, view);
  }
  return [...found.values()]
    .map((view) => ({ ...view, items: view.items.toSorted((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0)) }))
    .toSorted((a, b) => b.bytes - a.bytes);
});

const orphans = computed(() => store.items.filter((item) => item.project?.deleted === true));
const orphanRows = computed(() =>
  orphans.value.map((item) => {
    const row = rowOf(item);
    const title = item.project?.threadTitle;
    return row.titleIsDirectory && title !== undefined ? { ...row, title, titleIsDirectory: false } : row;
  }),
);
const orphanPaths = computed(() => orphanRows.value.filter((row) => row.deletable).map((row) => row.path));

const orphanRisks = ref<WorktreeInspection | null>(null);
watch(() => orphans.value.map((item) => item.path).join('\n'), async (key) => {
  if (key === '') return;
  const inspected = await store.inspect(orphans.value.map((item) => item.path));
  if (key === orphans.value.map((item) => item.path).join('\n')) orphanRisks.value = inspected;
}, { immediate: true });

function riskOf(row: WorktreeManageRow): { text: string; waiting: boolean } {
  const risk = orphanRisks.value?.items.find((item) => item.path === row.path);
  if (risk === undefined) return { text: '', waiting: false };
  if (risk.uncommittedFiles > 0) {
    return { text: t('projectWorktrees.kept.uncommittedN', { n: risk.uncommittedFiles }, risk.uncommittedFiles), waiting: true };
  }
  if (risk.unpushedCommits > 0) {
    return { text: t('worktreeManage.shortUnpushed', { n: risk.unpushedCommits }, risk.unpushedCommits), waiting: true };
  }
  return { text: t('projectWorktrees.state.spareKept'), waiting: false };
}

const hasProjectWork = computed(() => projects.value.length > 0 || orphans.value.length > 0);
const summaryText = computed(() => {
  const n = store.items.length;
  const used = store.totalSizeBytes === undefined
    ? t('projectWorktrees.global.managed')
    : t('projectWorktrees.global.total', { n, size: sizeText(store.totalSizeBytes) }, n);
  return reminder.value ? `${used}${t('projectWorktrees.global.reminder')}` : used;
});

const deletablePaths = computed(() => new Set(groups.value.flatMap((group) => group.deletable)));
const selectedPaths = computed(() => [...selected].filter((path) => deletablePaths.value.has(path)));

const reminder = computed(
  () => store.totalSizeBytes !== undefined && store.totalSizeBytes >= WORKTREE_DISK_REMINDER_THRESHOLD_BYTES,
);

const totalText = computed(() => {
  const size = formatWorktreeSize(store.totalSizeBytes);
  if (size === '') return '';
  return t(reminder.value ? 'worktreeManage.totalReminder' : 'worktreeManage.total', { size });
});

function toggleIn(set: Set<string>, key: string): void {
  if (!set.delete(key)) set.add(key);
}

function isExpanded(key: string): boolean {
  return !collapsed.has(key);
}

function groupSelected(group: GroupView): boolean {
  return group.deletable.length > 0 && group.deletable.every((path) => selected.has(path));
}

function toggleGroupSelection(group: GroupView): void {
  const select = !groupSelected(group);
  for (const path of group.deletable) {
    if (select) selected.add(path);
    else selected.delete(path);
  }
}

function exitBatch(): void {
  batchMode.value = false;
  selected.clear();
}

function requestDelete(paths: string[]): void {
  if (paths.length === 0 || deleteRequestPending.value) return;
  void requestWorktreeDeletion(paths);
}

function toggleOutput(path: string): void {
  outputPath.value = outputPath.value === path ? null : path;
}

function refresh(): void {
  if (store.refreshingSizes) return;
  void store.refreshSizes();
}

watch(
  () => deleteDialog.value?.kind === 'worktrees' && deleteDialog.value.phase === 'progress',
  (started) => {
    if (started) exitBatch();
  },
);

watch(
  [groups, collapsed],
  ([current]) => {
    for (const group of current) {
      if (!isExpanded(group.key)) continue;
      for (const row of group.rows) if (row.status === 'failed') viewedFailures.add(row.path);
    }
  },
  { immediate: true },
);

watch(
  () => store.totalSizeBytes,
  () => store.markDiskUsageReminded(),
);

const mountRefreshSettled = ref(false);

onMounted(() => {
  void (store.loaded ? store.load() : store.ensureLoaded()).then(() => {
    store.markDiskUsageReminded();
    mountRefreshSettled.value = true;
  });
});

let manageViewTracked = false;

function trackManageViewed(): void {
  const total = store.totalSizeBytes;
  if (manageViewTracked || !mountRefreshSettled.value || !store.loaded || total === undefined) return;
  manageViewTracked = true;
  const megabyte = 1024 * 1024;
  const gigabyte = 1024 * megabyte;
  const bucket = total < 100 * megabyte ? '<100mb' : total < gigabyte ? '100mb-1gb' : total < 5 * gigabyte ? '1-5gb' : '5gb+';
  track('worktree_manage_viewed', {
    project_count: groups.value.length,
    worktree_count: store.items.length,
    total_size_bucket: bucket,
    disk_reminder_shown: reminder.value,
  });
}

watch([mountRefreshSettled, () => store.totalSizeBytes], trackManageViewed);

onBeforeUnmount(() => {
  if (viewedFailures.size > 0) store.dismissRemovals([...viewedFailures], ['failed']);
});
</script>

<template>
  <div class="worktrees-panel">
    <div v-if="hasProjectWork" class="wtp-summary">
      <p class="wtp-managed" :class="{ 'is-reminder': reminder }">
        <Icon v-if="reminder" name="alert-triangle" size="sm" />
        <span>{{ summaryText }}</span>
      </p>
      <IconButton
        v-if="groups.length === 0"
        class="wtp-refresh"
        :label="t('worktreeManage.refresh')"
        :tooltip="t('worktreeManage.refresh')"
        :disabled="store.refreshingSizes"
        @click="refresh"
      >
        <Spinner v-if="store.refreshingSizes" size="sm" />
        <Icon v-else name="refresh" size="md" />
      </IconButton>
    </div>

    <GlobalProjectWorktrees
      v-for="project in projects"
      :key="project.id"
      :project-id="project.id"
      :name="project.name"
      :items="project.items"
      :bytes="project.bytes"
      @manage="emit('manageProject', project.id)"
    />

    <SettingsSection
      v-if="orphans.length > 0"
      class="wtp-project"
      data-orphans
      :title="t('projectWorktrees.global.fromDeleted')"
      :hint="t('projectWorktrees.list.summary', { n: orphans.length, size: sizeText(sizeOf(orphans)) })"
      :note="t('projectWorktrees.global.fromDeletedNote')"
    >
      <template #side>
        <Button
          class="wtp-small"
          variant="secondary"
          :disabled="orphanPaths.length === 0 || deleteRequestPending"
          @click="requestDelete(orphanPaths)"
        >
          {{ t('projectWorktrees.global.removeAll') }}
        </Button>
      </template>
      <div class="wtp-project-rows">
        <ManageWorktreeRow
          v-for="row in orphanRows"
          :key="row.path"
          :row="row"
          :batch-mode="false"
          :risk="riskOf(row)"
          :selected="false"
          :output-open="outputPath === row.path"
          :pending="deleteRequestPending"
          @open-session="emit('openSession', $event)"
          @delete="requestDelete([row.path])"
          @toggle-output="toggleOutput(row.path)"
        />
      </div>
    </SettingsSection>

    <header v-if="!hasProjectWork || groups.length > 0" class="wtp-head" :class="{ 'is-below': hasProjectWork }">
      <div class="wtp-heading">
        <h3 class="sec-title wtp-title">{{ t('worktreeManage.title') }}</h3>
        <p v-if="totalText && !hasProjectWork" class="wtp-total" :class="{ 'is-reminder': reminder }">
          <Icon v-if="reminder" name="alert-triangle" size="sm" />
          <span>{{ totalText }}</span>
        </p>
      </div>
      <div class="wtp-actions">
        <template v-if="batchMode">
          <span class="wtp-selected">{{ t('worktreeManage.selectedCount', { n: selectedPaths.length }) }}</span>
          <Button class="wtp-batch-cancel" variant="secondary" @click="exitBatch">
            {{ t('worktreeManage.cancelBatch') }}
          </Button>
          <Button
            class="wtp-batch-delete"
            variant="primary" danger
            icon="trash"
            :disabled="selectedPaths.length === 0 || deleteRequestPending"
            @click="requestDelete(selectedPaths)"
          >
            {{ t('worktreeManage.deleteSelected') }}
          </Button>
        </template>
        <template v-else>
          <Tooltip :text="t('worktreeManage.batchDeleteTip', { n: deletablePaths.size })">
            <Button
              class="wtp-batch"
              variant="secondary" danger
              :disabled="deletablePaths.size === 0"
              @click="batchMode = true"
            >
              {{ t('worktreeManage.batchDelete') }}
            </Button>
          </Tooltip>
          <IconButton
            class="wtp-refresh"
            :label="t('worktreeManage.refresh')"
            :tooltip="t('worktreeManage.refresh')"
            :disabled="store.refreshingSizes"
            @click="refresh"
          >
            <Spinner v-if="store.refreshingSizes" size="sm" />
            <Icon v-else name="refresh" size="md" />
          </IconButton>
        </template>
      </div>
    </header>

    <div v-if="!store.loaded && store.loadError !== null" class="settings-group wtp-state">
      <span>{{ t('worktreeManage.loadFailed') }}</span>
      <Button variant="secondary" @click="store.load()">{{ t('worktreeManage.retryLoad') }}</Button>
    </div>
    <div v-else-if="!store.loaded" class="settings-loading">
      <Spinner size="sm" />
      <span>{{ t('worktreeManage.loading') }}</span>
    </div>
    <div v-else-if="store.items.length === 0" class="settings-group wtp-state">{{ t('worktreeManage.empty') }}</div>

    <section v-for="group in groups" :key="group.key" class="settings-group wtp-card">
      <div class="wtp-card-head">
        <span v-if="batchMode" class="wtp-card-check">
          <Checkbox
            :model-value="groupSelected(group)"
            :disabled="group.deletable.length === 0"
            :label="t('worktreeManage.selectProject', { project: group.name })"
            @update:model-value="toggleGroupSelection(group)"
          />
        </span>
        <button type="button" class="disclosure-head wtp-card-toggle" :aria-expanded="isExpanded(group.key)" @click="toggleIn(collapsed, group.key)">
          <span class="wtp-card-name">{{ group.name }}</span>
          <span class="wtp-card-summary">{{ group.summary }}</span>
          <Icon class="wtp-card-chevron" :class="{ 'is-expanded': isExpanded(group.key) }" name="chevron-right" size="md" />
        </button>
      </div>
      <Transition name="wtp-collapse">
        <div v-if="isExpanded(group.key)" class="wtp-card-body">
          <ManageWorktreeRow
            v-for="row in group.rows"
            :key="row.path"
            :row="row"
            :batch-mode="batchMode"
            :selected="selected.has(row.path)"
            :output-open="outputPath === row.path"
            :pending="deleteRequestPending"
            @toggle-select="toggleIn(selected, row.path)"
            @open-session="emit('openSession', $event)"
            @delete="requestDelete([row.path])"
            @toggle-output="toggleOutput(row.path)"
          />
        </div>
      </Transition>
    </section>
  </div>
</template>

<style scoped src="./settings-common.css"></style>
<style scoped src="../lib/disclosure-head.css"></style>
<style scoped src="../worktree/global-worktrees.css"></style>
<style scoped>
.worktrees-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.wtp-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}
.wtp-head.is-below { align-items: center; margin-top: var(--space-2); }
.wtp-heading { min-width: 0; }
.wtp-title {
  margin: 0;
}
.wtp-total {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  margin: var(--space-1) 0 0;
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
}
.wtp-total.is-reminder svg {
  flex: none;
  color: var(--color-warning);
}
.wtp-actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--space-2);
}
.wtp-selected {
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.wtp-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: var(--space-6) var(--space-4);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.wtp-card {
  border: var(--p-hairline) solid var(--color-line);
}
.wtp-card-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 0 var(--space-4);
}
.wtp-card-check {
  display: inline-flex;
  flex: none;
}
.wtp-card-toggle {
  flex: 1;
  padding: var(--space-3) 0;
  font-family: inherit;
  color: var(--color-text-faint);
}
.wtp-card-toggle:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.wtp-card-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  color: var(--color-text);
}
.wtp-card-summary {
  flex: none;
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.wtp-card-chevron {
  flex: none;
  transition: transform var(--duration-base) var(--ease-out);
}
.wtp-card-chevron.is-expanded { transform: rotate(90deg); }
.wtp-card-body {
  overflow: hidden;
  interpolate-size: allow-keywords;
}
.wtp-collapse-enter-active,
.wtp-collapse-leave-active {
  transition:
    block-size var(--duration-base) var(--ease-out),
    opacity var(--duration-fast) var(--ease-out);
}
.wtp-collapse-enter-from,
.wtp-collapse-leave-to {
  block-size: 0;
  opacity: 0;
}
.wtp-summary { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
.wtp-managed { display: flex; align-items: flex-start; gap: var(--space-1-5); margin: 0; font-size: var(--text-sm); line-height: 20px; color: var(--color-text-muted); }
.wtp-managed.is-reminder svg { flex: none; margin-top: 3px; color: var(--color-warning); }
</style>
