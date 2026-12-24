<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '@moonshot-ai/app-core/api';
import { basename, isMacosDesktop, nativePath } from '@moonshot-ai/app-core/lib';
import {
  PROJECT_PAGE_ORDERS,
  projectNewsStore,
  projectsStore,
  sidebarOrderStore,
  sortProjects,
  type ProjectPageOrder,
} from '@moonshot-ai/app-client/stores';
import { Button, Icon, IconButton, Menu, MenuItem, Spinner, StatusDot } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import ProjectMenu from '../sidebar/ProjectMenu.vue';
import EmptyFigure from './EmptyFigure.vue';
import TowerProjectCard from './TowerProjectCard.vue';

const TOOLS_FROM = 4;
const CLOCK_MS = 30_000;
const ORDER_ICONS: Record<Exclude<ProjectPageOrder, 'waiting'>, string> = {
  recent: 'clock',
  name: 'typography',
  created: 'calendar-todo',
};

const props = defineProps<{ active: boolean }>();
const emit = defineEmits<{
  open: [projectId: string];
  new: [];
  settings: [projectId: string];
  rename: [projectId: string, name: string];
  archive: [projectId: string];
  restore: [projectId: string];
  locate: [projectId: string];
  delete: [projectId: string];
}>();

const { t } = useI18n();
const store = projectsStore();
const news = projectNewsStore();
const orders = sidebarOrderStore();

const query = ref('');
const archive = ref(false);
const failed = ref(false);
const renamingId = ref<string | null>(null);
const openMenuId = ref<string | null>(null);
const now = ref(Date.now());
const scroller = ref<HTMLElement | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);
const menuRef = ref<InstanceType<typeof ProjectMenu> | null>(null);
const sortMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const {
  open: sortOpen, menuStyle: sortStyle, toggleMenu: toggleSort, close: closeSort, restoreFocus, onMenuKeydown,
} = useAnchoredMenu(sortMenuRef);
let scrollTop = 0;
let clock: ReturnType<typeof setInterval> | undefined;

const needle = computed(() => query.value.trim().toLowerCase());
const current = computed(() => store.projects.filter((project) => project.archivedAt === undefined));
const archived = computed(() => store.projects.filter((project) => project.archivedAt !== undefined));
const all = computed(() => (archive.value ? archived.value : current.value));
const shown = computed(() => {
  if (!props.active) return [];
  if (archive.value) {
    return matching(archived.value).toSorted((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''));
  }
  return sortProjects(matching(current.value), orders.pageOrder, [], hasNews);
});
const cards = computed(() => shown.value.map((project) => ({ project, ...news.projectNews(project) })));
const archivedMatches = computed(() => (archive.value ? 0 : matching(archived.value).length));
const hasTools = computed(() => all.value.length >= TOOLS_FROM || query.value !== '');

function matching(list: AppProjectSummary[]): AppProjectSummary[] {
  if (needle.value === '') return list;
  return list.filter((project) =>
    [project.name, project.description, basename(nativePath(project.workspacePath ?? ''))]
      .some((text) => text.toLowerCase().includes(needle.value)));
}

function hasNews(project: AppProjectSummary): boolean {
  const { waiting, finished } = news.projectNews(project);
  return waiting + finished > 0;
}

async function load(): Promise<void> {
  failed.value = false;
  try {
    await store.loadProjects({ background: true });
  } catch {
    failed.value = true;
  }
}

watch(() => props.active, async (active) => {
  clearInterval(clock);
  if (!active) {
    renamingId.value = null;
    menuRef.value?.close();
    closeSort();
    return;
  }
  now.value = Date.now();
  clock = setInterval(() => { now.value = Date.now(); }, CLOCK_MS);
  if (!store.listLoaded) void load();
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = scrollTop;
}, { immediate: true });
onBeforeUnmount(() => clearInterval(clock));

function onScroll(): void {
  if (props.active && scroller.value) scrollTop = scroller.value.scrollTop;
}

async function show(page: 'all' | 'archive'): Promise<void> {
  archive.value = page === 'archive';
  renamingId.value = null;
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = 0;
  scroller.value?.querySelector<HTMLElement>(archive.value ? '.back' : '.archived-link')?.focus();
}

function menuKind(id: string): 'project' | 'folder-missing' | 'archived' {
  const project = store.projects.find((item) => item.id === id);
  if (project?.archivedAt !== undefined) return 'archived';
  return project?.folderMissing ? 'folder-missing' : 'project';
}

function endRename(id: string, name: string | null): void {
  renamingId.value = null;
  if (name !== null) emit('rename', id, name);
}

function clearSearch(): void {
  query.value = '';
  searchInput.value?.focus();
}

function onSearchEscape(event: KeyboardEvent): void {
  if (event.isComposing || query.value === '') return;
  event.stopPropagation();
  query.value = '';
}

function onEscape(event: KeyboardEvent): void {
  if (archive.value && !event.isComposing && !event.defaultPrevented) void show('all');
}

function chooseOrder(order: ProjectPageOrder): void {
  orders.setPageOrder(order);
  closeSort();
  restoreFocus();
}

watch(() => archive.value && archived.value.length === 0 && query.value === '', (left) => {
  if (left) void show('all');
});
</script>

<template>
  <section
    class="con projects-page"
    :class="{ 'macos-desktop': isMacosDesktop }"
    :aria-label="t('projects.page.title')"
    @keydown.esc="onEscape"
  >
    <div class="topbar" aria-hidden="true" />
    <div v-if="active" ref="scroller" class="scroll" @scroll.passive="onScroll">
      <div class="column">
        <header class="head">
          <IconButton
            v-if="archive"
            class="back"
            size="sm"
            :label="t('projects.page.back')"
            :tooltip="t('projects.page.back')"
            @click="show('all')"
          >
            <Icon name="arrow-left" size="md" />
          </IconButton>
          <h2>{{ archive ? t('projects.page.archivedTitle') : t('projects.page.title') }}</h2>
          <Button v-if="!archive && current.length > 0" class="new" icon="plus" @click="emit('new')">{{ t('projects.sidebar.new') }}</Button>
        </header>

        <div v-if="hasTools" class="tools">
          <label class="find">
            <Icon name="search" size="sm" />
            <input
              ref="searchInput"
              v-model="query"
              type="text"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('projects.page.searchCount', { n: all.length }, all.length)"
              :aria-label="t('projects.page.search')"
              @keydown.esc="onSearchEscape"
            >
            <IconButton v-if="query !== ''" size="xs" :label="t('projects.page.clearSearch')" @click="clearSearch">
              <Icon name="close" size="sm" />
            </IconButton>
          </label>
          <button
            v-if="!archive"
            type="button"
            class="sort"
            :class="{ on: sortOpen }"
            :aria-label="`${t('projects.page.sort')}: ${t(`projects.page.order.${orders.pageOrder}`)}`"
            :title="t('projects.page.sort')"
            aria-haspopup="menu"
            :aria-expanded="sortOpen"
            @click.stop="toggleSort"
          >
            {{ t(`projects.page.order.${orders.pageOrder}`) }}
            <Icon name="chevron-down" size="sm" />
          </button>
        </div>

        <div class="list">
          <ul v-if="cards.length > 0" class="grid">
            <TowerProjectCard
              v-for="card in cards"
              :key="card.project.id"
              :project="card.project"
              :query="query"
              :now="now"
              :waiting="card.waiting"
              :finished="card.finished"
              :renaming="renamingId === card.project.id"
              :menu-open="openMenuId === card.project.id"
              @open="emit('open', card.project.id)"
              @menu="menuRef?.toggle($event, card.project.id)"
              @context-menu="menuRef?.openContext($event, card.project.id)"
              @start-rename="renamingId = card.project.id"
              @end-rename="endRename(card.project.id, $event)"
              @restore="emit('restore', card.project.id)"
            />
          </ul>
          <div v-else-if="needle !== ''" class="empty search-empty" role="status">
            <EmptyFigure kind="projects-search" />
            <p>{{ t('projects.page.noMatch', { query: query.trim() }) }}</p>
            <button type="button" class="quiet" @click="clearSearch">{{ t('projects.page.clearSearch') }}</button>
          </div>
          <div v-else-if="!store.listLoaded && failed" class="empty" role="alert">
            <p>{{ t('projects.page.loadFailed') }}</p>
            <button type="button" class="quiet" @click="load">{{ t('projects.page.retry') }}</button>
          </div>
          <div v-else-if="!store.listLoaded" class="empty"><Spinner size="sm" /></div>
          <div v-else class="empty first">
            <EmptyFigure kind="tower" />
            <div class="words">
              <p>{{ t('projects.page.emptyTitle') }}</p>
              <p class="hint">{{ t('projects.page.emptyHint') }}</p>
            </div>
            <Button @click="emit('new')">{{ t('projects.sidebar.new') }}</Button>
          </div>
          <button v-if="archivedMatches > 0" type="button" class="archived-link" @click="show('archive')">
            <template v-if="needle !== ''">{{ t('projects.page.archivedMatch', { n: archivedMatches }, archivedMatches) }}</template>
            <template v-else>{{ t('projects.page.archived') }}<span class="count">{{ archivedMatches }}</span></template>
            <Icon name="chevron-right" size="sm" />
          </button>
        </div>
      </div>
    </div>

    <ProjectMenu
      ref="menuRef"
      :kind-of="menuKind"
      @update:open-id="openMenuId = $event"
      @settings="emit('settings', $event)"
      @rename="renamingId = $event"
      @archive="emit('archive', $event)"
      @restore="emit('restore', $event)"
      @locate="emit('locate', $event)"
      @delete="emit('delete', $event)"
    />
    <Teleport to="body">
      <Transition name="ui-menu-pop">
        <Menu
          v-if="sortOpen"
          ref="sortMenuRef"
          class="ui-menu-floating"
          :aria-label="t('projects.page.sort')"
          :style="sortStyle"
          @keydown="onMenuKeydown"
        >
          <MenuItem
            v-for="order in PROJECT_PAGE_ORDERS"
            :key="order"
            role="menuitemradio"
            :selected="orders.pageOrder === order"
            :data-order="order"
            @click="chooseOrder(order)"
          >
            <span v-if="order === 'waiting'" class="order-dot"><StatusDot status="unread" /></span>
            <Icon v-else :name="ORDER_ICONS[order]" size="sm" />
            {{ t(`projects.page.order.${order}`) }}
            <span class="anchored-menu-check"><Icon v-if="orders.pageOrder === order" name="check" size="sm" /></span>
          </MenuItem>
        </Menu>
      </Transition>
    </Teleport>
  </section>
</template>

<style scoped src="../lib/anchored-menu.css"></style>
<style scoped>
.projects-page {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
}
.topbar { flex: none; height: 48px; }
.macos-desktop .topbar { -webkit-app-region: drag; }
.scroll { flex: 1; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; }
.scroll::-webkit-scrollbar { width: 4px; }
.scroll::-webkit-scrollbar-thumb { border-radius: var(--radius-full); background: transparent; }
.scroll:hover::-webkit-scrollbar-thumb { background: var(--color-fill-3); }
.column {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 928px;
  min-height: 100%;
  margin: 0 auto;
  padding: 24px 24px 32px;
}
.head { display: flex; align-items: center; min-height: 32px; margin-bottom: 18px; }
.head:has(+ .tools) { margin-bottom: 14px; }
.head h2 { flex: 1; min-width: 0; margin: 0; font-size: var(--text-xl); font-weight: var(--weight-medium); line-height: 24px; }
.back { margin: 0 6px 0 -6px; }
.tools { display: flex; align-items: center; gap: 8px; margin-bottom: 20px; }
.find {
  box-sizing: border-box;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  height: 32px;
  padding: 0 5px 0 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
  color: var(--color-text-faint);
}
.find:focus-within { border-color: var(--color-accent); }
.find input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text);
  font-family: inherit;
  font-size: var(--text-sm);
}
.find input::placeholder { color: var(--color-text-faint); }
.sort, .archived-link, .quiet {
  display: flex;
  align-items: center;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-family: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
}
.sort { flex: none; gap: 5px; height: 32px; margin-right: -9px; padding: 0 9px 0 11px; }
:is(.sort, .archived-link):hover, .sort.on { background: var(--color-hover); color: var(--color-text); }
:is(.sort, .archived-link, .quiet):focus-visible { outline: 2px solid var(--color-accent-bd); outline-offset: -2px; }
.list { flex: 1; display: flex; flex-direction: column; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(256px, 100%), 1fr));
  gap: 14px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.archived-link { align-self: flex-start; gap: 6px; height: 28px; margin: 18px 0 0 -8px; padding: 0 8px; }
.archived-link svg { color: var(--color-text-faint); }
.count { font-variant-numeric: tabular-nums; }
.empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
  padding: 24px 24px 56px;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 20px;
  text-align: center;
}
.empty p { max-width: 320px; margin: 0; overflow-wrap: anywhere; text-wrap: balance; }
.empty :deep(.empty-figure) { width: 180px; height: 120px; }
.search-empty { flex: none; padding: 36px 24px 24px; }
.search-empty + .archived-link { align-self: center; margin: 0 0 48px; }
.quiet { height: 28px; margin-top: -6px; padding: 0 12px; background: var(--color-fill-1); color: var(--color-text); font-weight: var(--weight-medium); }
.quiet:hover { background: var(--color-fill-2); }
.first { gap: 24px; padding: 32px 32px 72px; }
.first :deep(.empty-figure) { width: 320px; height: 192px; }
.first p { max-width: 440px; color: var(--color-text); font-size: var(--text-lg); font-weight: var(--weight-medium); line-height: 24px; }
.first .hint { margin-top: 8px; color: var(--color-text-muted); font-size: var(--text-sm); font-weight: var(--weight-regular); line-height: 20px; }
.order-dot { display: inline-flex; align-items: center; justify-content: center; width: 14px; }
</style>
