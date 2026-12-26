<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectSummary } from '../../core/api';
import { basename, isMacosDesktop, nativePath } from '../../core/lib';
import {
  projectNewsStore,
  projectsStore,
  sidebarOrderStore,
  sortProjects,
  type ProjectNews,
  type ProjectOrder,
  type ProjectPageOrder,
} from '../../client/stores';
import { Button, Icon, IconButton, Spinner } from '../../ui';
import ActionMenu from '../ActionMenu.vue';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import ProjectMenu from '../sidebar/ProjectMenu.vue';
import SortMenuItems from '../sidebar/SortMenuItems.vue';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import TowerProjectCard from './TowerProjectCard.vue';
import { projectActions } from '../../client/composables/projectActions';

const TOOLS_FROM = 4;
const CLOCK_MS = 30_000;
const ORDER_LABELS: Record<ProjectPageOrder, string> = {
  recent: 'sidebar.sortRecent',
  waiting: 'sidebar.sortWaiting',
  name: 'sidebar.sortName',
  created: 'sidebar.sortCreated',
};

const props = defineProps<{ active: boolean; embedded?: boolean }>();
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

const { t, locale } = useI18n();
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
const sortMenuRef = ref<InstanceType<typeof ActionMenu> | null>(null);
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
    return withNews(matching(archived.value)).toSorted((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''));
  }
  return sortProjects(withNews(matching(current.value)), orders.pageOrder, [], locale.value);
});
const archivedMatches = computed(() => (archive.value ? 0 : matching(archived.value).length));
const hasTools = computed(() => all.value.length >= TOOLS_FROM || query.value !== '');

function matching(list: AppProjectSummary[]): AppProjectSummary[] {
  if (needle.value === '') return list;
  return list.filter((project) =>
    [project.name, project.description, basename(nativePath(project.workspacePath ?? ''))]
      .some((text) => text.toLowerCase().includes(needle.value)));
}

function withNews(list: AppProjectSummary[]): (AppProjectSummary & ProjectNews)[] {
  return list.map((project) => ({ ...project, ...news.projectNews(project) }));
}

async function load(): Promise<void> {
  failed.value = false;
  try {
    await projectActions().loadProjects({ background: true });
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

function chooseOrder(order: ProjectOrder): void {
  if (order !== 'manual') orders.setPageOrder(order);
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
    :class="{ 'macos-desktop': isMacosDesktop, 'is-embedded': embedded }"
    :aria-label="t('projects.page.title')"
    @keydown.esc="onEscape"
  >
    <div v-if="!embedded" class="topbar" aria-hidden="true" />
    <div v-if="active" ref="scroller" class="scroll" @scroll.passive="onScroll">
      <div class="column">
        <header v-if="!embedded || archive" class="head">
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
          <Button v-if="!archive && current.length > 0" class="new" icon="tower-new-project" @click="emit('new')">{{ t('projects.sidebar.new') }}</Button>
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
            <IconButton v-if="query !== ''" size="xs" :label="t('projects.page.clearSearch')" :tooltip="t('projects.page.clearSearch')" @click="clearSearch">
              <Icon name="close" size="sm" />
            </IconButton>
          </label>
          <button
            v-if="!archive"
            type="button"
            class="sort"
            :class="{ on: sortOpen }"
            :aria-label="`${t('sidebar.sortProjects')}: ${t(ORDER_LABELS[orders.pageOrder])}`"
            :data-hint="t('sidebar.sortProjects')"
            aria-haspopup="menu"
            :aria-expanded="sortOpen"
            @click.stop="toggleSort"
          >
            <span class="sort-label">{{ t(ORDER_LABELS[orders.pageOrder]) }}</span>
            <Icon name="chevron-down" size="sm" class="sort-chevron" />
            <Icon name="sort" size="sm" class="sort-icon" />
          </button>
        </div>

        <div class="list">
          <ul v-if="shown.length > 0" class="grid">
            <TowerProjectCard
              v-for="project in shown"
              :key="project.id"
              :project="project"
              :query="query"
              :now="now"
              :waiting="project.waiting"
              :finished="project.finished"
              :renaming="renamingId === project.id"
              :menu-open="openMenuId === project.id"
              @open="emit('open', project.id)"
              @menu="menuRef?.toggle($event, project.id)"
              @context-menu="menuRef?.openContext($event, project.id)"
              @start-rename="renamingId = project.id"
              @end-rename="endRename(project.id, $event)"
              @restore="emit('restore', project.id)"
            />
          </ul>
          <ProjectEmpty
            v-else-if="needle !== ''"
            class="nothing-found"
            kind="projects-search"
            size="lg"
            :query="query.trim()"
            @act="clearSearch"
          />
          <div v-else-if="!store.listLoaded && failed" class="empty" role="alert">
            <p>{{ t('projects.page.loadFailed') }}</p>
            <button type="button" class="quiet" @click="load">{{ t('projects.page.retry') }}</button>
          </div>
          <div v-else-if="!store.listLoaded" class="empty"><Spinner size="sm" /></div>
          <ProjectEmpty v-else class="first" kind="tower" size="xl" @act="emit('new')" />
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
    <ActionMenu
      ref="sortMenuRef"
      :open="sortOpen"
      :title="t('sidebar.sortProjects')"
      class="ui-menu-floating"
      :aria-label="t('sidebar.sortProjects')"
      :style="sortStyle"
      @keydown="onMenuKeydown"
      @close="closeSort"
    >
      <SortMenuItems :title="t('sidebar.sortProjects')" :order="orders.pageOrder" without-manual @choose="chooseOrder" />
    </ActionMenu>
  </section>
</template>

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
.sort-icon { display: none; }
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
.first { flex: 1; }
.nothing-found { flex: none; min-height: 0; padding-bottom: 24px; }
.nothing-found + .archived-link { align-self: center; margin: 0 0 48px; }
.quiet { height: 28px; margin-top: -6px; padding: 0 12px; background: var(--color-fill-1); color: var(--color-text); font-weight: var(--weight-medium); }
.quiet:hover { background: var(--color-fill-2); }
.is-embedded { container-type: inline-size; }
.is-embedded .column { padding: 4px var(--space-4) var(--space-4); }
.is-embedded .find { height: 40px; border-radius: var(--radius-lg); }
.is-embedded .sort { height: 40px; }
.is-embedded .tools { margin-bottom: var(--space-3); }
.is-embedded .archived-link { height: 44px; margin-top: var(--space-2); }
.is-embedded .restore { min-height: 32px; }
.is-embedded :deep(.acts) { top: 2px; right: 2px; }
.is-embedded :deep(.acts .ui-icon-button) { width: 44px; height: 44px; }
@container (max-width: 320px) {
  .is-embedded .scroll { scrollbar-gutter: auto; scrollbar-width: none; }
  .is-embedded .scroll::-webkit-scrollbar { display: none; }
  .is-embedded .column { padding-inline: var(--space-3); }
  .is-embedded .sort { width: 40px; justify-content: center; margin-right: 0; padding: 0; }
  .is-embedded :is(.sort-label, .sort-chevron) { display: none; }
  .is-embedded .sort-icon { display: block; }
}
</style>

<style>
body.m-duo-wide .app.mobile .projects-page.is-embedded .column {
  padding-bottom: calc(var(--space-4) + var(--safe-bottom, 0px));
}
</style>
