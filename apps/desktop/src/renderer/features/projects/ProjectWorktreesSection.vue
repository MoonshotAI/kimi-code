<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Menu, MenuItem } from '../../ui';
import type { AppProjectWorktree, AppProjectWorktreeRemoval } from '../../core/api';
import { RevealInFolderKey } from '../../client/contracts';
import { projectWorktreesStore, projectsStore } from '../../client/stores';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import FreeSpaceDialog from './FreeSpaceDialog.vue';
import MergeDialog from './MergeDialog.vue';
import RemoveWorktreeDialog from './RemoveWorktreeDialog.vue';
import StopTrackingDialog from './StopTrackingDialog.vue';
import SettingsSection from './settings/SettingsSection.vue';
import WorktreeLogDialog from './settings/WorktreeLogDialog.vue';
import WorktreeRow from './settings/WorktreeRow.vue';
import { pathText, revealLabelKey, sizeText } from './settings/format';
import { useLossChecks } from './settings/useLossChecks';
import { canMerge, canStopTracking, threadOf, worktreeStatus, worktreeTitle, type WorktreeGroup, type WorktreeStatus } from './settings/worktreeView';

interface Entry {
  worktree: AppProjectWorktree;
  status: WorktreeStatus;
}

type OpenDialog =
  | { what: 'remove' | 'log' | 'forget'; worktree: AppProjectWorktree }
  | { what: 'space' }
  | { what: 'merge'; threadIds: string[] };

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ openThread: [threadId: string]; viewChanges: [threadId: string] }>();

const GROUPS: readonly WorktreeGroup[] = ['attention', 'use', 'spare'];
const FEW = 5;
const SEARCH_FROM = 12;
const CLOCK_MS = 60_000;

const { t } = useI18n();
const store = projectWorktreesStore();
const reveal = inject(RevealInFolderKey, undefined);
const losses = useLossChecks(props.projectId);

const query = ref('');
const searchInput = ref<HTMLInputElement | null>(null);
function clearSearch(): void {
  query.value = '';
  searchInput.value?.focus();
}
const showAll = ref(false);
const done = ref('');
const dialog = ref<OpenDialog | null>(null);
const now = ref(Date.now());
const clock = setInterval(() => { now.value = Date.now(); }, CLOCK_MS);
onBeforeUnmount(() => clearInterval(clock));

const inventory = computed(() => store.inventoryById[props.projectId]);
const items = computed(() =>
  (inventory.value?.items ?? []).map((item) => {
    const loss = item.loss ?? losses.checks.value[item.id];
    return loss === undefined ? item : { ...item, loss };
  }),
);
const threads = computed(() => {
  const session = projectsStore().detailById[props.projectId]?.coordinatorSessionId;
  return new Map(projectsStore().threadsFor(session).map((thread) => [thread.id, thread]));
});

const uncheckedKept = computed(() =>
  (inventory.value?.items ?? []).filter((item) => item.state === 'kept' && item.loss === undefined),
);
watch(
  () => uncheckedKept.value.map((item) => `${item.id} ${item.updatedAt}`).join('\n'),
  (key) => {
    if (key !== '') void losses.load(uncheckedKept.value.map((item) => item.id));
  },
  { immediate: true },
);

const entries = computed<Entry[]>(() =>
  items.value.map((worktree) => ({
    worktree,
    status: worktreeStatus(
      worktree,
      {
        now: now.value,
        spareTtlDays: inventory.value?.settings.spareTtlDays ?? 7,
        thread: threads.value.get(worktree.threadId ?? ''),
      },
      t,
    ),
  })),
);
const total = computed(() => items.value.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0));

function matches(worktree: AppProjectWorktree, q: string): boolean {
  return `${worktreeTitle(worktree, t)} ${worktree.branch ?? ''} ${worktree.lastThreadTitle ?? ''}`.toLowerCase().includes(q);
}

const groups = computed(() => {
  const q = query.value.trim().toLowerCase();
  return GROUPS.map((id) => {
    const all = entries.value
      .filter((entry) => entry.status.group === id && (q === '' || matches(entry.worktree, q)))
      .toSorted((a, b) => a.status.order - b.status.order || (b.worktree.sizeBytes ?? 0) - (a.worktree.sizeBytes ?? 0));
    const cut = id === 'use' && !showAll.value && q === '' && all.length > FEW + 1;
    return {
      id,
      all,
      shown: cut ? all.slice(0, FEW) : all,
      bytes: all.reduce((sum, entry) => sum + (entry.worktree.sizeBytes ?? 0), 0),
    };
  }).filter((group) => group.all.length > 0);
});

function can(capability: 'merge' | 'space'): boolean {
  return inventory.value?.capabilities.includes(capability) === true;
}

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open: menuOpen, menuStyle, toggleMenu, close: closeMenu, restoreFocus, onMenuKeydown } = useAnchoredMenu(menuRef);
const menuFor = ref<string | null>(null);
const target = computed(() => items.value.find((item) => item.id === menuFor.value));
const removable = computed(() => {
  const item = target.value;
  return item !== undefined && (item.state === 'kept' || item.state === 'spare' || item.attention === 'missing');
});

function openMenu(event: MouseEvent, worktree: AppProjectWorktree): void {
  menuFor.value = worktree.id;
  void toggleMenu(event);
}

function openThreadOf(worktree: AppProjectWorktree): void {
  const threadId = threadOf(worktree);
  if (threadId !== undefined) emit('openThread', threadId);
}

function act(what: 'thread' | 'reveal' | 'merge' | 'remove' | 'forget'): void {
  const worktree = target.value;
  closeMenu();
  restoreFocus();
  if (worktree === undefined) return;
  if (what === 'thread') openThreadOf(worktree);
  else if (what === 'reveal') void reveal?.(worktree.path);
  else if (what === 'merge') dialog.value = { what, threadIds: [threadOf(worktree)!] };
  else dialog.value = { what, worktree };
}

function follow({ worktree, status }: Entry): void {
  if (status.link === 'openThread') openThreadOf(worktree);
  else if (status.link === 'openFolder') void reveal?.(worktree.path);
  else dialog.value = { what: 'log', worktree };
}

function report(worktrees: readonly AppProjectWorktree[], results: readonly AppProjectWorktreeRemoval[]): void {
  if (worktrees.length === 0) return;
  const bytes = worktrees.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0);
  const saved = [...new Set(results.flatMap((result) => (result.savedTo ? [pathText(result.savedTo)] : [])))];
  const text = worktrees.every((item) => item.attention === 'missing')
    ? t('projectWorktrees.list.takenOff')
    : t('projectWorktrees.list.removed', { n: worktrees.length, size: sizeText(bytes) }, worktrees.length);
  done.value = [text, ...(saved.length > 0 ? [t('projectWorktrees.list.copies', { path: saved.join(', ') })] : [])].join(' ');
}

function onRemoved(worktree: AppProjectWorktree, result: AppProjectWorktreeRemoval): void {
  dialog.value = null;
  report([worktree], [result]);
}

function leaveTo(where: 'openThread' | 'viewChanges', threadId: string): void {
  dialog.value = null;
  if (where === 'openThread') emit('openThread', threadId);
  else emit('viewChanges', threadId);
}
</script>

<template>
  <SettingsSection
    :title="t('projectWorktrees.list.title')"
    :hint="items.length > 0 ? t('projectWorktrees.list.summary', { n: items.length, size: sizeText(total) }) : undefined"
  >
    <template #side>
      <Button
        class="ps-small-button"
        variant="secondary"
        data-action="space"
        :data-hint="can('space') ? undefined : t('projectWorktrees.notBuilt')"
        :aria-description="can('space') ? undefined : t('projectWorktrees.notBuilt')"
        :disabled="!can('space') || items.length === 0"
        @click="dialog = { what: 'space' }"
      >
        {{ t('projectWorktrees.list.freeUp') }}
      </Button>
    </template>
    <div class="ps-group">
      <label v-if="items.length > SEARCH_FROM" class="find">
        <Icon name="search" size="sm" />
        <input ref="searchInput" v-model="query" :placeholder="t('projectWorktrees.list.search', { n: items.length })" :aria-label="t('projectWorktrees.list.searchLabel')" />
      </label>
      <ProjectEmpty
        v-if="groups.length === 0"
        :key="query.trim() === '' ? 'none' : 'search'"
        class="ps-empty"
        :kind="query.trim() === '' ? 'worktrees' : 'worktrees-search'"
        :query="query.trim()"
        @act="clearSearch"
      />
      <div v-for="group in groups" :key="group.id" class="group" :data-group="group.id">
        <div class="group-head">
          <span>{{ t(`projectWorktrees.list.${group.id}`) }}</span>
          <span class="count">{{ group.all.length }}</span>
          <span class="group-size">{{ sizeText(group.bytes) }}</span>
        </div>
        <WorktreeRow
          v-for="entry in group.shown"
          :key="entry.worktree.id"
          :worktree="entry.worktree"
          :status="entry.status"
          :menu-open="menuOpen && menuFor === entry.worktree.id"
          @menu="openMenu($event, entry.worktree)"
          @link="follow(entry)"
        />
        <button v-if="group.shown.length < group.all.length" type="button" class="show-all" @click="showAll = true">
          {{ t('projectWorktrees.list.showAll', { n: group.all.length }) }}
        </button>
      </div>
    </div>
    <p class="ps-hint ps-under" role="status">{{ done }}</p>
  </SettingsSection>

  <Teleport to="body">
    <Menu v-if="menuOpen && target" ref="menuRef" class="ui-menu-floating project-worktree-menu" :style="menuStyle" @keydown="onMenuKeydown">
      <MenuItem
        data-item="thread"
        :disabled="target.state === 'spare' || threadOf(target) === undefined"
        :data-hint="target.state === 'spare' ? t('projectWorktrees.list.noThread') : undefined"
        :aria-description="target.state === 'spare' ? t('projectWorktrees.list.noThread') : undefined"
        @click="act('thread')"
      >
        <template #icon><Icon name="thread" size="md" /></template>
        {{ t('projectWorktrees.list.openThread') }}
      </MenuItem>
      <MenuItem
        data-item="reveal"
        :disabled="target.attention === 'missing' || reveal === undefined"
        :data-hint="target.attention === 'missing' ? t('projectWorktrees.list.folderGone') : undefined"
        :aria-description="target.attention === 'missing' ? t('projectWorktrees.list.folderGone') : undefined"
        @click="act('reveal')"
      >
        <template #icon><Icon name="folder-jump" size="md" /></template>
        {{ t(revealLabelKey()) }}
      </MenuItem>
      <MenuItem
        data-item="merge"
        :disabled="!can('merge') || !canMerge(target)"
        :data-hint="can('merge') ? (canMerge(target) ? undefined : t('projectWorktrees.list.nothingToMerge')) : t('projectWorktrees.notBuilt')"
        :aria-description="can('merge') ? (canMerge(target) ? undefined : t('projectWorktrees.list.nothingToMerge')) : t('projectWorktrees.notBuilt')"
        @click="act('merge')"
      >
        <template #icon><Icon name="tower-merge" size="md" /></template>
        {{ t('projectWorktrees.list.merge') }}
      </MenuItem>
      <MenuItem separator />
      <MenuItem v-if="canStopTracking(target)" data-item="forget" @click="act('forget')">
        <template #icon><Icon name="link-off" size="md" /></template>
        {{ t('projectWorktrees.list.stopTracking') }}
      </MenuItem>
      <MenuItem
        v-else
        data-item="remove"
        danger
        :disabled="!removable"
        :data-hint="removable ? undefined : t('projectWorktrees.list.stillUsed')"
        :aria-description="removable ? undefined : t('projectWorktrees.list.stillUsed')"
        @click="act('remove')"
      >
        <template #icon><Icon name="tower-remove-worktree" size="md" /></template>
        {{ t('projectWorktrees.list.remove') }}
      </MenuItem>
    </Menu>
  </Teleport>

  <RemoveWorktreeDialog
    v-if="dialog?.what === 'remove'"
    :project-id="projectId"
    :worktree="dialog.worktree"
    @close="dialog = null"
    @done="onRemoved(dialog.worktree, $event)"
  />
  <StopTrackingDialog
    v-if="dialog?.what === 'forget'"
    :project-id="projectId"
    :worktree="dialog.worktree"
    @close="dialog = null"
  />
  <WorktreeLogDialog v-if="dialog?.what === 'log'" :worktree="dialog.worktree" @close="dialog = null" />
  <FreeSpaceDialog
    v-if="dialog?.what === 'space'"
    :project-id="projectId"
    @close="dialog = null"
    @done="report($event.worktrees, $event.results)"
  />
  <MergeDialog
    v-if="dialog?.what === 'merge'"
    :project-id="projectId"
    :thread-ids="dialog.threadIds"
    @close="dialog = null"
    @open-thread="leaveTo('openThread', $event)"
    @view-changes="leaveTo('viewChanges', $event)"
  />
</template>

<style scoped src="./settings/settings.css"></style>
<style scoped>
.find { display: flex; align-items: center; gap: var(--space-2); height: 40px; padding: 0 var(--space-4); color: var(--color-text-muted); }
.find input { flex: 1; min-width: 0; padding: 0; border: 0; outline: 0; background: none; color: var(--color-text); font: inherit; }
.find input::placeholder { color: var(--color-text-muted); }
.group-head { display: flex; align-items: center; gap: 6px; height: 34px; padding: 6px 48px 0 var(--space-4); font-size: var(--text-xs); font-weight: var(--weight-medium); color: var(--color-text-muted); }
.count, .group-size { font-weight: var(--weight-regular); }
.group-size { margin-left: auto; }
.group > :not(.group-head) + * { border-top: var(--p-hairline) solid var(--color-line); }
.show-all { width: 100%; height: 38px; padding: 0 var(--space-4); border: 0; background: none; color: var(--color-text-muted); font: inherit; text-align: left; cursor: pointer; }
.show-all:hover { color: var(--color-text); }
.show-all:focus-visible { outline: none; box-shadow: inset var(--p-focus-ring); }
</style>

<style>
.ui-menu.project-worktree-menu { width: max-content; min-width: 180px; max-width: min(320px, calc(100vw - 16px)); z-index: var(--z-modal-dropdown); }
</style>
