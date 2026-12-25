<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectThread, AppProjectWorktree } from '../../core/api';
import { Icon, IconButton } from '../../ui';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import FoldBody from './FoldBody.vue';
import ThreadMenu, { type ThreadMenuAction } from './ThreadMenu.vue';
import ThreadRow from './ThreadRow.vue';
import ThreadRowChunks from './ThreadRowChunks.vue';
import ThreadsDot from './ThreadsDot.vue';
import {
  GROUP_PREVIEW,
  THREAD_GROUPS,
  groupThreads,
  searchThreads,
  type ThreadGroup,
  type ThreadListFold,
} from './threadPresentation';
import './phone.css';

const props = defineProps<{
  threads: readonly AppProjectThread[];
  roles: readonly AppProjectRole[];
  search: string;
  folded: ThreadListFold;
  activeThreadId?: string;
  worktrees?: readonly AppProjectWorktree[];
  mainFolderUsers?: readonly { threadId: string; title: string }[];
  creating?: boolean;
}>();

const emit = defineEmits<{
  open: [threadId: string];
  openBrowser: [browserId: string];
  'update:search': [value: string];
  'update:folded': [value: ThreadListFold];
  new: [];
  continueAll: [];
  continue: [threadId: string];
  retry: [threadId: string];
  stop: [threadId: string];
  markDone: [threadId: string];
  reopen: [threadId: string];
  delete: [threadId: string];
}>();

const { t } = useI18n();

const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  clock = setInterval(() => { now.value = Date.now(); }, 30_000);
});
onBeforeUnmount(() => clearInterval(clock));

const allShown = ref<Partial<Record<ThreadGroup, boolean>>>({});
const query = computed(() => props.search.trim());
const groups = computed(() => groupThreads(props.threads));
const results = computed(() => (query.value === '' ? [] : searchThreads(props.threads, props.roles, query.value)));

function isFolded(group: ThreadGroup): boolean {
  return group !== 'waitingOnYou' && (props.folded[group] ?? group === 'done');
}

const sections = computed(() =>
  THREAD_GROUPS.flatMap((group) => {
    const threads = groups.value[group];
    if (threads.length === 0) return [];
    const folded = isFolded(group);
    const whole = group === 'waitingOnYou' || allShown.value[group] === true || threads.length <= GROUP_PREVIEW + 1;
    const rows = whole ? threads : threads.slice(0, GROUP_PREVIEW);
    const hidden = threads.slice(rows.length);
    return [{ group, count: threads.length, folded, rows, hidden, unseen: folded ? threads : hidden }];
  }),
);
const interruptedCount = computed(() => props.threads.filter((thread) => thread.status === 'interrupted').length);

const worktreeById = computed(() => new Map((props.worktrees ?? []).map((worktree) => [worktree.id, worktree])));
function worktreeOf(thread: AppProjectThread): AppProjectWorktree | undefined {
  return thread.workspace?.kind === 'worktree' ? worktreeById.value.get(thread.workspace.worktreeId) : undefined;
}
const sharing = computed(() => new Set((props.mainFolderUsers ?? []).map((user) => user.threadId)));
function sharedCount(thread: AppProjectThread): number {
  return sharing.value.has(thread.id) ? sharing.value.size : 0;
}

const toggledAt = ref<Partial<Record<ThreadGroup, number>>>({});

function toggle(group: ThreadGroup): void {
  toggledAt.value = { ...toggledAt.value, [group]: performance.now() };
  // Reset on opening rather than folding, so a group folds away as it was shown.
  if (isFolded(group)) allShown.value = { ...allShown.value, [group]: false };
  emit('update:folded', { ...props.folded, [group]: !isFolded(group) });
}

const LAST_ROW_ROUNDS = 4;
const listRef = ref<HTMLElement>();
const searchRef = ref<HTMLInputElement>();
const focusId = ref<string>();
const visibleRows = computed(() => (query.value === '' ? sections.value.flatMap((section) => (section.folded ? [] : section.rows)) : results.value));
const tabStop = computed(() => {
  const rows = visibleRows.value;
  return rows.find((row) => row.id === focusId.value)?.id
    ?? rows.find((row) => row.id === props.activeThreadId)?.id
    ?? rows[0]?.id;
});

function stops(): HTMLElement[] {
  return [...(listRef.value?.querySelectorAll<HTMLElement>('[data-thread-row], [data-thread-stop]') ?? [])]
    .filter((stop) => stop.closest('[inert]') === null);
}

function onListKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target as HTMLElement;
  if (!target.matches('[data-thread-row], [data-thread-stop]')) return;
  const items = stops();
  const at = items.indexOf(target);
  const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : undefined;
  if (next === undefined) return;
  event.preventDefault();
  if (next < 0) searchRef.value?.focus();
  else if (event.key === 'End') void focusLast();
  else items[next]?.focus();
}

async function focusLast(): Promise<void> {
  const list = listRef.value;
  if (list === undefined) return;
  for (let round = 0; round < LAST_ROW_ROUNDS; round += 1) {
    list.scrollTop = list.scrollHeight;
    await new Promise((resolve) => { requestAnimationFrame(resolve); });
    if ([...list.querySelectorAll('[data-chunk]')].at(-1)?.childElementCount !== 0) break;
  }
  stops().at(-1)?.focus();
}

function onListFocus(event: FocusEvent): void {
  const id = (event.target as HTMLElement).dataset.threadRow;
  if (id !== undefined) focusId.value = id;
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape' && props.search !== '') {
    event.preventDefault();
    event.stopPropagation();
    emit('update:search', '');
  } else if (event.key === 'ArrowDown') {
    event.preventDefault();
    stops()[0]?.focus();
  } else if (event.key === 'Enter' && query.value !== '' && results.value[0] !== undefined) {
    event.preventDefault();
    emit('open', results.value[0].id);
  }
}

function clearSearch(): void {
  emit('update:search', '');
  searchRef.value?.focus();
}

async function showAll(group: ThreadGroup): Promise<void> {
  const first = groups.value[group][GROUP_PREVIEW]?.id;
  allShown.value = { ...allShown.value, [group]: true };
  await nextTick();
  stops().find((item) => item.dataset.threadRow === first)?.focus();
}

watch(query, () => { if (listRef.value) listRef.value.scrollTop = 0; });

const menuRef = ref<InstanceType<typeof ThreadMenu>>();
const menuThreadId = ref<string>();
function onMenu(thread: AppProjectThread, event: MouseEvent): void {
  void menuRef.value?.show(thread, event);
}
function onMenuAct(action: ThreadMenuAction, thread: AppProjectThread): void {
  if (action === 'continue') emit('continue', thread.id);
  else if (action === 'retry') emit('retry', thread.id);
  else if (action === 'stop') emit('stop', thread.id);
  else if (action === 'markDone') emit('markDone', thread.id);
  else if (action === 'reopen') emit('reopen', thread.id);
  else if (action === 'delete') emit('delete', thread.id);
}
</script>

<template>
  <div class="thread-list">
    <div class="thread-list-bar">
      <label class="thread-find">
        <Icon name="search" size="sm" />
        <input
          ref="searchRef"
          type="text"
          :value="search"
          :placeholder="threads.length === 0 ? t('projects.list.search') : t('projects.list.searchCount', { n: threads.length }, threads.length)"
          :aria-label="t('projects.list.search')"
          autocomplete="off"
          spellcheck="false"
          @input="emit('update:search', ($event.target as HTMLInputElement).value)"
          @keydown="onSearchKeydown"
        />
      </label>
      <IconButton size="sm" :label="t('projects.list.new')" :tooltip="t('projects.list.new')" :disabled="creating" @click="emit('new')">
        <Icon name="tower-start-thread" />
      </IconButton>
    </div>
    <div ref="listRef" class="thread-list-scroll" @keydown="onListKeydown" @focusin="onListFocus">
      <template v-if="query !== ''">
        <div v-if="results.length > 0" class="thread-group-head" role="status">{{ t('projects.list.results', { n: results.length }, results.length) }}</div>
        <ProjectEmpty v-else kind="search" size="lg" :query="query" @act="clearSearch" />
        <ThreadRowChunks v-slot="{ thread }" :threads="results" :scroller="listRef">
          <ThreadRow
            :thread="thread"
            :roles="roles"
            :now="now"
            :query="query"
            :active="thread.id === activeThreadId"
            :focusable="thread.id === tabStop"
            :menu-open="thread.id === menuThreadId"
            :worktree="worktreeOf(thread)"
            :shared-count="sharedCount(thread)"
            @open="emit('open', thread.id)"
            @open-browser="emit('openBrowser', $event)"
            @menu="onMenu(thread, $event)"
          />
        </ThreadRowChunks>
      </template>
      <ProjectEmpty v-else-if="threads.length === 0" kind="threads" size="lg" :busy="creating" @act="emit('new')" />
      <template v-else>
        <section v-for="section in sections" :key="section.group" class="thread-group" :aria-label="t(`projects.list.groups.${section.group}`)">
          <div class="thread-group-head">
            <span v-if="section.group === 'waitingOnYou'" class="thread-group-label">
              {{ t('projects.list.groups.waitingOnYou') }}<span class="thread-group-count">{{ section.count }}</span>
            </span>
            <button
              v-else
              type="button"
              class="thread-group-label"
              :class="{ 'is-open': !section.folded }"
              :aria-expanded="!section.folded"
              data-thread-stop
              @click="toggle(section.group)"
            >
              {{ t(`projects.list.groups.${section.group}`) }}<span class="thread-group-count">{{ section.count }}</span>
              <Icon class="thread-group-chevron" name="chevron-right" />
              <ThreadsDot :threads="section.unseen" />
            </button>
            <span v-if="section.group === 'idle' && interruptedCount > 0" class="thread-group-note">
              {{ t('projects.list.interrupted', { n: interruptedCount }) }}
              <button type="button" class="thread-group-action" @click="emit('continueAll')">{{ t('projects.thread.continueAll') }}</button>
            </span>
          </div>
          <FoldBody :open="!section.folded" :toggled-at="toggledAt[section.group]">
            <ThreadRowChunks v-slot="{ thread }" :threads="section.rows" :scroller="listRef">
              <ThreadRow
                :thread="thread"
                :roles="roles"
                :now="now"
                :active="thread.id === activeThreadId"
                :focusable="thread.id === tabStop"
                :menu-open="thread.id === menuThreadId"
                :worktree="worktreeOf(thread)"
                :shared-count="sharedCount(thread)"
                @open="emit('open', thread.id)"
                @open-browser="emit('openBrowser', $event)"
                @menu="onMenu(thread, $event)"
              />
            </ThreadRowChunks>
            <button v-if="section.hidden.length > 0" type="button" class="thread-group-all" data-thread-stop @click="showAll(section.group)">
              {{ t('projects.list.showAll', { n: section.count }) }}<ThreadsDot :threads="section.hidden" />
            </button>
          </FoldBody>
        </section>
      </template>
    </div>
    <ThreadMenu ref="menuRef" :renamable="false" @act="onMenuAct" @update:target="menuThreadId = $event" />
  </div>
</template>

<style scoped>
.thread-list { flex: 1; min-height: 0; display: flex; flex-direction: column; color: var(--color-text); }
.thread-list-bar { flex: none; display: flex; align-items: center; gap: 6px; padding: 10px 12px 6px; }
.thread-find {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 32px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
}
.thread-find:focus-within { background: var(--color-fill-2); }
.thread-find input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: none;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
}
.thread-find input::placeholder { color: var(--color-text-muted); opacity: 1; }
.thread-list-scroll { flex: 1; min-height: 0; overflow: hidden auto; padding: 0 12px 12px; overscroll-behavior: contain; scrollbar-width: none; }
.thread-group + .thread-group { margin-top: 6px; }
.thread-group-head {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 28px;
  padding: 0 var(--space-2);
  background: var(--color-bg);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  user-select: none;
}
.thread-group-label {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
}
button.thread-group-label { flex: 1; cursor: pointer; }
button.thread-group-label:hover { color: var(--color-text); }
.thread-group-count { font-weight: var(--weight-regular); }
.thread-group-chevron {
  width: 12px;
  height: 12px;
  margin-left: -2px;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.is-open > .thread-group-chevron { transform: rotate(90deg); }
.thread-group-note { display: flex; gap: 10px; font-weight: var(--weight-regular); }
.thread-group-action { padding: 0; border: 0; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
.thread-group-action:hover { text-decoration: underline; text-underline-offset: 3px; }
.thread-group-all {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 30px;
  padding: 0 8px 0 32px;
  border: 0;
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
}
.thread-group-all:hover { color: var(--color-text); }
@media (prefers-reduced-motion: reduce) {
  .thread-group-chevron { transition: none; }
}
</style>
