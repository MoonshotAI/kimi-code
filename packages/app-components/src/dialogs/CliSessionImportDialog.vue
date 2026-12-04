<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';

import type { AppImportableCliSession } from '@moonshot-ai/app-core/api';
import { basename, parseSessionIdOrLink } from '@moonshot-ai/app-core/lib';
import { nextToastKey, toast, useKimiWebClient } from '@moonshot-ai/app-client/client';
import { useCliSessionImportActions } from '@moonshot-ai/app-client/composables';
import { cliSessionImportStore, formatTime, workspacesStore } from '@moonshot-ai/app-client/stores';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { Button, Checkbox, Dialog, Icon, Spinner } from '@moonshot-ai/app-ui';

import { shortenHomePath } from '../worktree/sessionDirectoryDisplay';

export interface CliSessionImportDialogTrack {
  candidateCount: number;
  selectedCount?: number;
  succeeded?: number;
  failed?: number;
}

const props = withDefaults(defineProps<{
  getFsHome?: () => Promise<{ home: string }>;
  onTrack?: (event: 'opened' | 'completed', payload: CliSessionImportDialogTrack) => void;
}>(), {
  getFsHome: () => workspacesStore().getFsHome(),
});

interface DirectoryGroup {
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly latestMs: number;
  readonly sessions: readonly AppImportableCliSession[];
}

const { t } = useKimiI18n();
const client = useKimiWebClient();
const store = cliSessionImportStore();
const { importSessions } = useCliSessionImportActions();
const search = ref('');
const selectedIds = shallowRef<ReadonlySet<string>>(new Set());
const homeDir = ref<string | null>(null);

let trackedOpen = false;

watch(
  [() => store.dialogOpen, () => store.loading],
  ([open, loading]) => {
    if (!open) {
      trackedOpen = false;
      return;
    }
    if (!trackedOpen) {
      search.value = '';
      selectedIds.value = new Set();
      void props
        .getFsHome()
        .then((result) => {
          homeDir.value = result.home;
        })
        .catch(() => {});
    }
    if (loading || trackedOpen) return;
    trackedOpen = true;
    props.onTrack?.('opened', { candidateCount: store.candidateCount });
  },
);

const filteredGroups = computed<DirectoryGroup[]>(() => {
  const raw = search.value.trim();
  const lowered = raw.toLowerCase();
  const exactId = raw === '' ? undefined : parseSessionIdOrLink(raw);
  const matched = store.items.filter((item) => {
    if (raw === '') return true;
    if (exactId !== undefined && item.id === exactId) return true;
    const title = (item.title ?? '').toLowerCase();
    const cwd = (item.cwd ?? '').toLowerCase();
    return title.includes(lowered) || cwd.includes(lowered) || item.id.toLowerCase().includes(lowered);
  });

  const byDir = new Map<string, AppImportableCliSession[]>();
  for (const item of matched.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))) {
    const key = item.cwd ?? item.workspaceId;
    const list = byDir.get(key) ?? [];
    list.push(item);
    byDir.set(key, list);
  }

  return [...byDir.entries()]
    .map(([key, sessions]) => {
      const first = sessions[0]!;
      const cwd = first.cwd ?? key;
      return {
        key,
        name: first.cwd !== undefined ? basename(first.cwd) : key,
        path: shortenHomePath(cwd, homeDir.value),
        latestMs: Date.parse(first.updatedAt),
        sessions,
      };
    })
    .toSorted((a, b) => b.latestMs - a.latestMs);
});

const selectedCount = computed(() => selectedIds.value.size);

function isSelected(id: string): boolean {
  return selectedIds.value.has(id);
}

function toggleSession(id: string): void {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = next;
}

function groupAllSelected(group: DirectoryGroup): boolean {
  return group.sessions.length > 0 && group.sessions.every((item) => selectedIds.value.has(item.id));
}

function groupPartiallySelected(group: DirectoryGroup): boolean {
  return !groupAllSelected(group) && group.sessions.some((item) => selectedIds.value.has(item.id));
}

function toggleGroup(group: DirectoryGroup): void {
  const next = new Set(selectedIds.value);
  if (groupAllSelected(group)) {
    for (const item of group.sessions) next.delete(item.id);
  } else {
    for (const item of group.sessions) next.add(item.id);
  }
  selectedIds.value = next;
}

function close(): void {
  store.closeDialog();
}

async function submit(): Promise<void> {
  if (selectedCount.value === 0 || store.importing) return;
  const chosen = store.items.filter((item) => selectedIds.value.has(item.id));
  const ids = chosen.map((item) => item.id);
  const updatedById = new Map(chosen.map((item) => [item.id, item.updatedAt]));
  const candidateCount = store.candidateCount;
  try {
    const result = await importSessions(ids);
    props.onTrack?.('completed', {
      candidateCount,
      selectedCount: ids.length,
      succeeded: result.succeeded,
      failed: result.failed,
    });
    const succeededIds = result.results.filter((item) => item.ok).map((item) => item.id);
    if (succeededIds.length === 0) {
      toast(
        {
          layout: 'bar',
          mode: 'replace',
          title: t('cliSessionImport.importFailedToast'),
          variant: 'info',
          duration: 4000,
        },
        nextToastKey(),
      );
      return;
    }
    const newestId = succeededIds.toSorted(
      (a, b) => Date.parse(updatedById.get(b) ?? '') - Date.parse(updatedById.get(a) ?? ''),
    )[0]!;
    if (result.failed > 0) {
      toast(
        {
          layout: 'bar',
          mode: 'replace',
          title: t('cliSessionImport.importPartialFailed', {
            succeeded: result.succeeded,
            failed: result.failed,
          }),
          variant: 'info',
          duration: 5000,
        },
        nextToastKey(),
      );
    } else {
      toast(
        {
          layout: 'bar',
          mode: 'replace',
          title: t('cliSessionImport.importedToast', { n: result.succeeded }),
          variant: 'success',
          duration: 4000,
        },
        nextToastKey(),
      );
    }
    await client.selectSession(newestId);
  } catch {
    toast(
      {
        layout: 'bar',
        mode: 'replace',
        title: t('cliSessionImport.importFailedToast'),
        variant: 'info',
        duration: 4000,
      },
      nextToastKey(),
    );
  }
}
</script>

<template>
  <Dialog
    :open="store.dialogOpen"
    :title="t('cliSessionImport.dialogTitle')"
    :description="t('cliSessionImport.dialogSubtitle')"
    size="lg"
    height="fixed"
    panel-class="cli-import-dialog"
    initial-focus=".cli-import-dialog__search-input"
    :close-on-esc="!store.importing"
    :close-on-overlay="!store.importing"
    @update:open="(value) => { if (!value) close(); }"
    @close="close"
  >
    <div class="cli-import-dialog__search">
      <Icon name="search" size="sm" />
      <input
        v-model="search"
        class="cli-import-dialog__search-input"
        type="text"
        :placeholder="t('cliSessionImport.searchPlaceholder')"
      />
    </div>

    <div class="cli-import-dialog__list" role="group">
      <div v-if="store.loading" class="cli-import-dialog__empty">
        <Spinner size="md" />
      </div>
      <div v-else-if="filteredGroups.length === 0" class="cli-import-dialog__empty">
        {{
          search.trim() === ''
            ? t('cliSessionImport.emptyAllImported')
            : t('cliSessionImport.emptyNoMatch')
        }}
      </div>
      <div v-for="group in filteredGroups" v-else :key="group.key" class="cli-import-dialog__group">
        <div class="cli-import-dialog__dir-row" :data-dir-key="group.key">
          <Checkbox
            :model-value="groupAllSelected(group)"
            :indeterminate="groupPartiallySelected(group)"
            :disabled="store.importing"
            :label="group.name"
            @update:model-value="toggleGroup(group)"
          />
          <Icon name="folder" size="sm" class="cli-import-dialog__dir-icon" />
          <button
            type="button"
            class="cli-import-dialog__dir-meta"
            :disabled="store.importing"
            @click="toggleGroup(group)"
          >
            <span class="cli-import-dialog__dir-name">{{ group.name }}</span>
            <span class="cli-import-dialog__dir-path">{{ group.path }}</span>
          </button>
          <span class="cli-import-dialog__dir-count">{{ group.sessions.length }}</span>
        </div>
        <div
          v-for="item in group.sessions"
          :key="item.id"
          class="cli-import-dialog__session-row"
          :data-session-id="item.id"
        >
          <Checkbox
            :model-value="isSelected(item.id)"
            :disabled="store.importing"
            :label="item.title || t('cliSessionImport.untitled')"
            @update:model-value="toggleSession(item.id)"
          />
          <button
            type="button"
            class="cli-import-dialog__session-title"
            :disabled="store.importing"
            @click="toggleSession(item.id)"
          >
            {{ item.title || t('cliSessionImport.untitled') }}
          </button>
          <span class="cli-import-dialog__session-time">{{ formatTime(t, item.updatedAt) }}</span>
        </div>
      </div>
    </div>

    <template #foot>
      <span class="cli-import-dialog__selection">
        {{
          selectedCount > 0
            ? t('cliSessionImport.selectedCount', { n: selectedCount })
            : t('cliSessionImport.noSelection')
        }}
      </span>
      <Button variant="secondary" :disabled="store.importing" @click="close">
        {{ t('common.cancel') }}
      </Button>
      <Button
        class="cli-import-dialog__submit"
        variant="primary"
        :disabled="selectedCount === 0"
        :loading="store.importing"
        @click="submit"
      >
        {{ t('cliSessionImport.importAction', { n: selectedCount }) }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.cli-import-dialog__search {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-3);
  height: 38px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  margin-bottom: var(--space-3);
}
.cli-import-dialog__search:focus-within {
  border-color: var(--color-accent);
}
.cli-import-dialog__search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text);
  font-size: var(--text-base);
  font-family: var(--font-ui);
}
.cli-import-dialog__search-input::placeholder {
  color: var(--color-text-quaternary);
}
.cli-import-dialog__list {
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  height: 320px;
  overflow-y: auto;
  padding: var(--space-2);
}
.cli-import-dialog__empty {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}
.cli-import-dialog__group + .cli-import-dialog__group {
  margin-top: var(--space-1);
}
.cli-import-dialog__dir-row,
.cli-import-dialog__session-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 36px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
}
.cli-import-dialog__dir-row:hover,
.cli-import-dialog__session-row:hover {
  background: var(--color-surface-hover);
}
.cli-import-dialog__session-row {
  padding-left: var(--space-6);
}
.cli-import-dialog__dir-icon {
  color: var(--color-text-muted);
  flex: none;
}
.cli-import-dialog__dir-meta,
.cli-import-dialog__session-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  border: none;
  background: transparent;
  padding: 0;
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  color: var(--color-text);
}
.cli-import-dialog__dir-name {
  font-weight: 600;
  flex: none;
}
.cli-import-dialog__dir-path {
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.cli-import-dialog__session-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: block;
}
.cli-import-dialog__dir-count,
.cli-import-dialog__session-time {
  flex: none;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
.cli-import-dialog__selection {
  margin-right: auto;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}
</style>
