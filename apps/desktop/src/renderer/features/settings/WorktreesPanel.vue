<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Icon, RefreshIconButton, Tooltip } from '../../ui';
import { WORKTREE_DISK_REMINDER_THRESHOLD_BYTES } from '../../core/lib';
import { useWorktreeManageDialogs } from '../../client/composables';
import { track } from '../../client/contracts';
import { formatWorktreeSize, worktreeManageRow, worktreeSizePending, type WorktreeManageRow } from '../../client/lib';
import { worktreesStore } from '../../client/stores';
import ManageWorktreeRow from '../worktree/ManageWorktreeRow.vue';
import SettingsPageAction, { SettingsPageActionsKey } from './SettingsPageAction.vue';
import { BlockState, InlineNotice, SettingsSection } from './ui';

const hasPageActionHost = inject(SettingsPageActionsKey, null) !== null;

const emit = defineEmits<{
  openSession: [sessionId: string];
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

const expanded = reactive(new Set<string>());
const batchMode = ref(false);
const selected = reactive(new Set<string>());
const outputPath = ref<string | null>(null);
const viewedFailures = new Set<string>();

const retryingSizes = ref(false);
const sizePollFailed = computed(() => store.sizesPending && store.loadError !== null && !retryingSizes.value);

const groups = computed<GroupView[]>(() =>
  store.groups.map((group) => {
    const rows = group.items.map((item) =>
      worktreeManageRow(
        sizePollFailed.value && worktreeSizePending(item) ? { ...item, sizeStatus: 'failed' } : item,
        store.removalFor(item.path),
        store.deletedSessionTitles[item.path],
      ),
    );
    const size = group.items.some(worktreeSizePending)
      ? t(sizePollFailed.value ? 'worktreeManage.sizeUnknown' : 'worktreeManage.sizeCalculating')
      : group.items.some((item) => item.sizeStatus === 'failed')
        ? t('worktreeManage.sizeUnknown')
        : formatWorktreeSize(group.sizeBytes);
    const count = t('worktreeManage.projectSummary', { n: rows.length });
    return {
      key: group.key,
      name: group.name,
      summary: size === '' ? count : `${count}｜${size}`,
      rows,
      deletable: rows.filter((row) => row.deletable).map((row) => row.path),
    };
  }),
);

const deletablePaths = computed(() => new Set(groups.value.flatMap((group) => group.deletable)));
const selectedPaths = computed(() => [...selected].filter((path) => deletablePaths.value.has(path)));

const reminder = computed(
  () => store.totalSizeBytes !== undefined && store.totalSizeBytes >= WORKTREE_DISK_REMINDER_THRESHOLD_BYTES,
);

const hasFailedSizes = computed(
  () => sizePollFailed.value || store.items.some((item) => item.sizeStatus === 'failed'),
);

const totalText = computed(() => {
  if (store.totalSizeBytes === undefined || (store.sizesPending && !sizePollFailed.value)) {
    return store.sizesPending && !sizePollFailed.value ? t('worktreeManage.totalCalculating') : '';
  }
  const size = formatWorktreeSize(store.totalSizeBytes);
  if (size === '') return '';
  if (hasFailedSizes.value) {
    return t(reminder.value ? 'worktreeManage.totalPartialReminder' : 'worktreeManage.totalPartial', { size });
  }
  return t(reminder.value ? 'worktreeManage.totalReminder' : 'worktreeManage.total', { size });
});

function toggleIn(set: Set<string>, key: string): void {
  if (!set.delete(key)) set.add(key);
}

function isExpanded(key: string): boolean {
  return expanded.has(key);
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

async function retrySizes(): Promise<void> {
  if (retryingSizes.value) return;
  retryingSizes.value = true;
  try {
    await store.load();
  } finally {
    retryingSizes.value = false;
  }
}

watch(
  () => deleteDialog.value?.kind === 'worktrees' && deleteDialog.value.phase === 'progress',
  (started) => {
    if (started) exitBatch();
  },
);

watch(
  [groups, expanded],
  ([current]) => {
    for (const group of current) {
      const open = isExpanded(group.key);
      let hasUnviewedFailure = false;
      for (const row of group.rows) {
        if (row.status !== 'failed') {
          viewedFailures.delete(row.path);
        } else if (open) {
          viewedFailures.add(row.path);
        } else if (!viewedFailures.has(row.path)) {
          hasUnviewedFailure = true;
        }
      }
      if (hasUnviewedFailure) {
        expanded.add(group.key);
        for (const row of group.rows) if (row.status === 'failed') viewedFailures.add(row.path);
      }
    }
  },
  { immediate: true },
);

watch(
  () => store.totalSizeBytes,
  () => store.markDiskUsageReminded(),
);

const mountRefreshSettled = ref(false);
let releaseSizeBackfill: (() => void) | null = null;

onMounted(() => {
  releaseSizeBackfill = store.acquireSizeBackfill();
  void (store.loaded ? store.revalidate() : store.ensureLoaded()).then(() => {
    store.markDiskUsageReminded();
    mountRefreshSettled.value = true;
  });
});

let manageViewTracked = false;

const manageViewReady = computed(
  () => store.totalSizeBytes !== undefined || (!store.sizesPending && hasFailedSizes.value) || sizePollFailed.value,
);

function trackManageViewed(): void {
  if (manageViewTracked || !mountRefreshSettled.value || !store.loaded || !manageViewReady.value) return;
  manageViewTracked = true;
  const total = store.totalSizeBytes;
  const megabyte = 1024 * 1024;
  const gigabyte = 1024 * megabyte;
  const partial = store.sizesPending || hasFailedSizes.value;
  const bucket =
    partial || total === undefined
      ? 'unknown'
      : total < 100 * megabyte
        ? '<100mb'
        : total < gigabyte
          ? '100mb-1gb'
          : total < 5 * gigabyte
            ? '1-5gb'
            : '5gb+';
  track('worktree_manage_viewed', {
    project_count: groups.value.length,
    worktree_count: store.items.length,
    total_size_bucket: bucket,
    total_size_partial: partial,
    disk_reminder_shown: reminder.value,
  });
}

watch([mountRefreshSettled, manageViewReady, () => store.totalSizeBytes], trackManageViewed);

onBeforeUnmount(() => {
  releaseSizeBackfill?.();
  releaseSizeBackfill = null;
  if (viewedFailures.size > 0) store.dismissRemovals([...viewedFailures], ['failed']);
});
</script>

<template>
  <div class="worktrees-panel">
    <SettingsPageAction>
      <template v-if="batchMode">
        <span class="wtp-selected">{{ t('worktreeManage.selectedCount', { n: selectedPaths.length }) }}</span>
        <Button class="wtp-batch-cancel" variant="secondary" size="md" @click="exitBatch">
          {{ t('worktreeManage.cancelBatch') }}
        </Button>
        <Button
          class="wtp-batch-delete"
          variant="primary" danger
          size="md"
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
            variant="secondary"
            size="md"
            :disabled="deletablePaths.size === 0"
            @click="batchMode = true"
          >
            {{ t('worktreeManage.batchDelete') }}
          </Button>
        </Tooltip>
        <RefreshIconButton
          class="wtp-refresh"
          size="sm"
          :label="t('worktreeManage.refresh')"
          :tooltip="t('worktreeManage.refresh')"
          :loading="store.refreshingSizes"
          @click="refresh"
        />
      </template>
    </SettingsPageAction>

    <SettingsPageAction v-if="hasPageActionHost" slot="subtitle">
      <InlineNotice v-if="reminder && totalText" tone="warning">{{ totalText }}</InlineNotice>
      <p v-else-if="totalText" class="wtp-total"><span>{{ totalText }}</span></p>
    </SettingsPageAction>
    <header v-else class="wtp-head">
      <h3 class="wtp-title">{{ t('worktreeManage.title') }}</h3>
      <InlineNotice v-if="reminder && totalText" tone="warning">{{ totalText }}</InlineNotice>
      <p v-else-if="totalText" class="wtp-total"><span>{{ totalText }}</span></p>
    </header>

    <BlockState
      v-if="!store.loaded && store.loadError !== null"
      status="error"
      :title="t('worktreeManage.loadFailed')"
      :retry-label="t('worktreeManage.retryLoad')"
      @retry="store.load()"
    />
    <div v-else-if="!store.loaded" role="status" :aria-label="t('worktreeManage.loading')">
      <BlockState status="loading" />
    </div>
    <BlockState v-else-if="groups.length === 0" status="empty" :title="t('worktreeManage.empty')" />

    <template v-else>
      <BlockState
        v-if="sizePollFailed"
        inline
        status="error"
        :title="t('worktreeManage.sizeLoadFailed')"
        :retry-label="t('worktreeManage.retryLoad')"
        @retry="retrySizes"
      />
      <SettingsSection v-for="group in groups" :key="group.key" class="wtp-group">
        <div class="wtp-group-head">
          <span v-if="batchMode" class="wtp-group-check">
            <Checkbox
              :model-value="groupSelected(group)"
              :disabled="group.deletable.length === 0"
              :label="t('worktreeManage.selectProject', { project: group.name })"
              @update:model-value="toggleGroupSelection(group)"
            />
          </span>
          <button
            type="button"
            class="disclosure-head wtp-group-toggle"
            :aria-expanded="isExpanded(group.key)"
            @click="toggleIn(expanded, group.key)"
          >
            <Icon class="wtp-group-folder" name="folder-closed" />
            <span class="wtp-group-name">{{ group.name }}</span>
            <span class="wtp-group-summary">{{ group.summary }}</span>
            <Icon
              class="wtp-group-chevron"
              :class="{ 'is-collapsed': !isExpanded(group.key) }"
              name="chevron-down"
              size="sm"
            />
          </button>
        </div>
        <Transition name="wtp-collapse">
          <div v-if="isExpanded(group.key)" class="wtp-group-body">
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
      </SettingsSection>
    </template>
  </div>
</template>

<style scoped src="../lib/disclosure-head.css"></style>
<style scoped>
.worktrees-panel > * + * {
  margin-top: var(--space-4);
}
.wtp-group {
  border: var(--p-hairline) solid var(--color-separator);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.wtp-group :deep(.settings-section__list > * + *) {
  border-top: none;
}
.wtp-head {
  min-width: 0;
}
.wtp-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
}
.wtp-total {
  margin: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.wtp-selected {
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}
.wtp-group-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 40px;
  padding-left: var(--space-4);
}
.wtp-group-check {
  display: inline-flex;
  flex: none;
}
.wtp-group-toggle {
  flex: 1;
  padding: var(--space-3) var(--space-3) var(--space-2) 0;
  font-family: inherit;
  color: var(--color-text-faint);
}
.wtp-group-toggle:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.wtp-group-folder {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--color-text-muted);
}
.wtp-group-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
}
.wtp-group-summary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.wtp-group-chevron {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.wtp-group-chevron.is-collapsed { transform: rotate(-90deg); }
.wtp-group-body {
  overflow: hidden;
  interpolate-size: allow-keywords;
}
.wtp-group-body > * + * {
  border-top: var(--p-hairline) solid var(--color-separator);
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
</style>
