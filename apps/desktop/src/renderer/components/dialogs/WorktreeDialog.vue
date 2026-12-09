<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { WorkspaceView } from '@moonshot-ai/app-core/client/types';
import type { AppWorktree, AppWorktreeRemovalCheck } from '@moonshot-ai/app-core/api';
import { Banner, Button, Checkbox, Dialog, EmptyState, Input, Spinner } from '@moonshot-ai/app-ui';

import { useWorktrees } from '@moonshot-ai/app-client/composables';

const props = defineProps<{
  open: boolean;
  workspace: WorkspaceView | null;
  activeSessionId: string | null;
  sessionBusy: boolean;
}>();

const emit = defineEmits<{
  close: [];
  'session-opened': [sessionId: string];
  'session-moved': [sessionId: string];
}>();

const { t } = useI18n();
const worktrees = useWorktrees();

const name = ref('');
const base = ref('');
const branch = ref('');
const pendingRemoval = ref<AppWorktreeRemovalCheck | null>(null);
const discardAll = ref(false);
const force = ref(false);
const actionBusy = ref(false);

const remote = computed(() => props.workspace?.hostId !== undefined);
const canMove = computed(
  () => !remote.value && props.activeSessionId !== null && props.sessionBusy !== true,
);
const listing = computed(() => worktrees.listing.value);
const currentCheckoutRoot = computed(() => listing.value?.currentCheckoutRoot ?? null);

watch(
  () => [props.open, props.workspace?.id] as const,
  ([open, workspaceId]) => {
    pendingRemoval.value = null;
    discardAll.value = false;
    force.value = false;
    if (open && workspaceId !== undefined) void worktrees.refresh(workspaceId);
  },
  { immediate: true },
);

async function create(): Promise<void> {
  if (props.workspace === null) return;
  const created = await worktrees.create(props.workspace.id, {
    name: name.value.trim() || undefined,
    base: base.value.trim() || undefined,
    branch: branch.value.trim() || undefined,
  });
  if (created !== null) {
    name.value = '';
    base.value = '';
    branch.value = '';
  }
}

async function inspectRemoval(worktree: AppWorktree): Promise<void> {
  if (props.workspace === null) return;
  pendingRemoval.value = await worktrees.inspectRemoval(props.workspace.id, {
    path: worktree.path,
  });
  discardAll.value = false;
  force.value = false;
}

async function confirmRemoval(): Promise<void> {
  const target = pendingRemoval.value;
  if (target === null || props.workspace === null) return;
  actionBusy.value = true;
  try {
    const removed = await worktrees.remove(props.workspace.id, {
      path: target.path,
      discard: discardAll.value
        ? 'all'
        : {
            uncommittedFiles: target.uncommittedFiles,
            uniqueCommits: target.uniqueCommits,
          },
      force: force.value,
    });
    if (removed) pendingRemoval.value = null;
  } finally {
    actionBusy.value = false;
  }
}

async function openSession(worktree: AppWorktree): Promise<void> {
  actionBusy.value = true;
  try {
    const created = await worktrees.openSessionAt(
      props.workspace?.id ?? '',
      worktree.path,
    );
    emit('session-opened', created.id);
  } catch {
    // The composable records the failure for the dialog's error banner.
  } finally {
    actionBusy.value = false;
  }
}

async function moveSession(worktree: AppWorktree): Promise<void> {
  if (props.activeSessionId === null) return;
  actionBusy.value = true;
  try {
    const moved = await worktrees.moveCurrentSession(props.activeSessionId, worktree.path);
    if (moved !== null) emit('session-moved', moved.id);
  } finally {
    actionBusy.value = false;
  }
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('worktree.title')"
    :description="workspace === null ? undefined : workspace.root"
    @close="emit('close')"
  >
    <div class="worktree-dialog">
      <Banner v-if="remote" variant="warning">{{ t('worktree.remoteDisabled') }}</Banner>
      <Banner v-else-if="worktrees.error.value" variant="warning">
        {{ worktrees.error.value }}
      </Banner>
      <EmptyState v-if="workspace === null" :title="t('worktree.noWorkspace')" />
      <template v-else-if="!remote">
        <div class="worktree-dialog__repo">
          <span>{{ t('worktree.repoRoot') }}: {{ listing?.repoRoot ?? '—' }}</span>
          <span v-if="listing?.currentCheckoutRoot">
            {{ t('worktree.currentCheckout') }}: {{ listing.currentCheckoutRoot }}
          </span>
          <span v-if="listing?.repoBranch">{{ t('worktree.branch') }}: {{ listing.repoBranch }}</span>
          <Button size="sm" variant="secondary" :disabled="worktrees.loading.value" @click="worktrees.refresh(workspace.id)">
            {{ t('worktree.refresh') }}
          </Button>
        </div>

        <Spinner v-if="worktrees.loading.value && listing === null" />
        <EmptyState
          v-else-if="listing === null || listing.worktrees.length === 0"
          :title="t('worktree.empty')"
        />
        <ul v-else class="worktree-dialog__list">
          <li v-for="worktree in listing.worktrees" :key="worktree.path" class="worktree-dialog__row">
            <div class="worktree-dialog__meta">
              <strong>{{ worktree.name }}</strong>
              <span class="worktree-dialog__path">{{ worktree.path }}</span>
              <span v-if="worktree.branch" class="worktree-dialog__badge">{{ worktree.branch }}</span>
              <span v-if="worktree.head" class="worktree-dialog__badge">{{ worktree.head.slice(0, 8) }}</span>
              <span v-if="worktree.missing" class="worktree-dialog__badge is-warning">{{ t('worktree.missing') }}</span>
              <span v-if="worktree.managed" class="worktree-dialog__badge">{{ t('worktree.managed') }}</span>
              <span
                v-if="worktree.path === currentCheckoutRoot"
                class="worktree-dialog__badge"
              >
                {{ t('worktree.current') }}
              </span>
            </div>
            <div class="worktree-dialog__actions">
              <Button size="sm" variant="secondary" :disabled="actionBusy" @click="openSession(worktree)">
                {{ t('worktree.openSession') }}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                :disabled="actionBusy || !canMove"
                :title="sessionBusy ? t('worktree.sessionBusy') : undefined"
                @click="moveSession(worktree)"
              >
                {{ t('worktree.moveSession') }}
              </Button>
              <Button size="sm" variant="danger" :disabled="actionBusy" @click="inspectRemoval(worktree)">
                {{ t('worktree.delete') }}
              </Button>
            </div>
          </li>
        </ul>

        <div class="worktree-dialog__create">
          <h4>{{ t('worktree.createTitle') }}</h4>
          <div class="worktree-dialog__fields">
            <Input v-model="name" size="sm" :placeholder="t('worktree.namePlaceholder')" />
            <Input v-model="base" size="sm" :placeholder="t('worktree.basePlaceholder')" />
            <Input v-model="branch" size="sm" :placeholder="t('worktree.branchPlaceholder')" />
            <Button size="sm" :disabled="worktrees.creating.value" @click="create">
              {{ worktrees.creating.value ? t('worktree.creating') : t('worktree.create') }}
            </Button>
          </div>
        </div>

        <section v-if="pendingRemoval !== null" class="worktree-dialog__confirm">
          <h4>{{ t('worktree.deleteTitle', { name: pendingRemoval.path }) }}</h4>
          <p>
            {{ t('worktree.deleteSummary', {
              uncommitted: pendingRemoval.uncommittedFiles,
              commits: pendingRemoval.uniqueCommits,
              sessions: pendingRemoval.openSessionIds.length,
            }) }}
          </p>
          <p v-if="pendingRemoval.hasSubmodules" class="is-warning">{{ t('worktree.hasSubmodules') }}</p>
          <p v-if="pendingRemoval.locked" class="is-warning">{{ t('worktree.locked') }}</p>
          <label class="worktree-dialog__check">
            <Checkbox v-model="discardAll" />
            {{ t('worktree.discardAll') }}
          </label>
          <label class="worktree-dialog__check">
            <Checkbox v-model="force" />
            {{ t('worktree.force') }}
          </label>
          <div class="worktree-dialog__actions">
            <Button size="sm" variant="danger" :disabled="actionBusy" @click="confirmRemoval">
              {{ t('worktree.confirmDelete') }}
            </Button>
            <Button size="sm" variant="secondary" @click="pendingRemoval = null">
              {{ t('worktree.cancel') }}
            </Button>
          </div>
        </section>
      </template>
    </div>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('worktree.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.worktree-dialog {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: min(640px, 80vw);
}
.worktree-dialog__repo {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  color: var(--color-text-secondary, #666);
  font-size: 12px;
}
.worktree-dialog__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 40vh;
  overflow: auto;
}
.worktree-dialog__row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid var(--color-line, #e5e5e5);
  border-radius: 8px;
}
.worktree-dialog__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.worktree-dialog__path {
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.worktree-dialog__badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--color-fill, #f2f2f2);
}
.worktree-dialog__badge.is-warning,
.is-warning {
  color: var(--color-warning, #b45309);
}
.worktree-dialog__actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.worktree-dialog__create,
.worktree-dialog__confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--color-line, #e5e5e5);
}
.worktree-dialog__fields {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.worktree-dialog__check {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
