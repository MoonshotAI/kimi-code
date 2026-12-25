<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { BottomSheet } from '../../features';
import { Icon, Spinner } from '../../ui';
import ProjectEmpty from '../../features/projects/empty/ProjectEmpty.vue';
import TowerProjectCard from '../../features/projects/TowerProjectCard.vue';
import { PROJECT_ORDER_LABELS, useTowerProjectList } from '../../features/projects/useTowerProjectList';
import type { ProjectPageOrder } from '../../client/stores';

const PAGE_ORDERS: readonly ProjectPageOrder[] = ['recent', 'waiting', 'name', 'created'];

const props = withDefaults(
  defineProps<{
    active: boolean;
    activeProjectId?: string;
    menuProjectId?: string | null;
    compact?: boolean;
  }>(),
  { activeProjectId: undefined, menuProjectId: null, compact: false },
);

const emit = defineEmits<{
  open: [projectId: string];
  new: [];
  menu: [projectId: string];
  rename: [projectId: string, name: string];
  restore: [projectId: string];
}>();

const { t } = useI18n();
const {
  store,
  orders,
  query,
  needle,
  archive,
  failed,
  now,
  all,
  shown,
  archivedMatches,
  hasTools,
  load,
  show,
  chooseOrder,
} = useTowerProjectList(() => props.active);

const renamingId = ref<string | null>(null);
const sortOpen = ref(false);
const scroller = ref<HTMLElement | null>(null);
let scrollTop = 0;

watch(() => props.active, async (active) => {
  if (!active) {
    renamingId.value = null;
    sortOpen.value = false;
    return;
  }
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = scrollTop;
});

watch(archive, async () => {
  renamingId.value = null;
  await nextTick();
  if (scroller.value) scroller.value.scrollTop = 0;
});

function onScroll(): void {
  if (props.active && scroller.value) scrollTop = scroller.value.scrollTop;
}

function endRename(id: string, name: string | null): void {
  renamingId.value = null;
  if (name !== null) emit('rename', id, name);
}

function startRename(id: string): void {
  renamingId.value = id;
}

function pickOrder(order: ProjectPageOrder): void {
  chooseOrder(order);
  sortOpen.value = false;
}

defineExpose({ startRename });
</script>

<template>
  <div class="mtv" :class="{ 'mtv--compact': compact }">
    <div v-if="archive" class="mtv-subhead">
      <button type="button" class="mtv-back" :aria-label="t('projects.page.back')" @click="show('all')">
        <Icon name="chevron-left" size="lg" />
      </button>
      <span class="mtv-subtitle m-ellipsis">{{ t('projects.page.archivedTitle') }}</span>
    </div>

    <div v-if="hasTools" class="mtv-tools">
      <label class="mtv-search">
        <Icon name="search" size="sm" class="mtv-search-icon" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          class="m-search-input"
          :placeholder="t('projects.page.searchCount', { n: all.length }, all.length)"
          :aria-label="t('projects.page.search')"
        />
      </label>
      <button
        v-if="!archive"
        type="button"
        class="mtv-sort"
        :aria-label="`${t('sidebar.sortProjects')}: ${t(PROJECT_ORDER_LABELS[orders.pageOrder])}`"
        aria-haspopup="dialog"
        :aria-expanded="sortOpen"
        @click="sortOpen = true"
      >
        <Icon name="sort" size="md" />
      </button>
    </div>

    <div ref="scroller" class="mtv-scroll" @scroll.passive="onScroll">
      <ul v-if="shown.length > 0" class="mtv-list">
        <TowerProjectCard
          v-for="project in shown"
          :key="project.id"
          :class="{ 'is-active': project.id === activeProjectId }"
          :project="project"
          :query="query"
          :now="now"
          :waiting="project.waiting"
          :finished="project.finished"
          :renaming="renamingId === project.id"
          :menu-open="menuProjectId === project.id"
          @open="emit('open', project.id)"
          @menu="emit('menu', project.id)"
          @context-menu="emit('menu', project.id)"
          @start-rename="renamingId = project.id"
          @end-rename="endRename(project.id, $event)"
          @restore="emit('restore', project.id)"
        />
      </ul>
      <ProjectEmpty
        v-else-if="needle !== ''"
        class="mtv-empty"
        kind="projects-search"
        size="lg"
        :query="query.trim()"
        @act="query = ''"
      />
      <div v-else-if="!store.listLoaded && failed" class="mtv-state" role="alert">
        <p>{{ t('projects.page.loadFailed') }}</p>
        <button type="button" class="mtv-retry" @click="load">{{ t('projects.page.retry') }}</button>
      </div>
      <div v-else-if="!store.listLoaded" class="mtv-state"><Spinner size="sm" /></div>
      <ProjectEmpty v-else-if="archive" class="mtv-empty" kind="archive" size="lg" />
      <ProjectEmpty v-else class="mtv-empty" kind="tower" size="lg" @act="emit('new')" />

      <button v-if="archivedMatches > 0" type="button" class="mtv-archived" @click="show('archive')">
        <span v-if="needle !== ''" class="m-ellipsis">{{ t('projects.page.archivedMatch', { n: archivedMatches }, archivedMatches) }}</span>
        <template v-else>
          <span>{{ t('projects.page.archived') }}</span>
          <span class="mtv-count">{{ archivedMatches }}</span>
        </template>
        <Icon name="chevron-right" size="sm" />
      </button>
    </div>

    <Teleport to="body">
      <BottomSheet
        :model-value="sortOpen"
        :title="t('sidebar.sortProjects')"
        @update:model-value="sortOpen = $event"
      >
        <div class="mtv-sort-list">
          <button
            v-for="order in PAGE_ORDERS"
            :key="order"
            type="button"
            class="m-sheet-row mtv-sort-row"
            :class="{ on: orders.pageOrder === order }"
            @click="pickOrder(order)"
          >
            <span class="m-ellipsis">{{ t(PROJECT_ORDER_LABELS[order]) }}</span>
            <Icon v-if="orders.pageOrder === order" name="check" size="md" class="mtv-sort-check" />
          </button>
        </div>
      </BottomSheet>
    </Teleport>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.mtv {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  background: var(--color-bg);
  font-family: var(--font-ui);
}
.mtv-subhead {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-height: 44px;
  padding: 0 var(--space-4) 0 var(--space-2);
}
.mtv-back {
  flex: none;
  width: 40px;
  height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}
.mtv-back:active {
  background: var(--color-hover);
}
.mtv-subtitle {
  flex: 1;
  min-width: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text);
}
.mtv-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-4) var(--space-3);
}
.mtv-search {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 38px;
  padding: 0 var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
}
.mtv-search-icon {
  flex: none;
  color: var(--color-text-faint);
}
.mtv-sort {
  flex: none;
  width: 38px;
  height: 38px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-surface-sunken);
  color: var(--color-text);
  cursor: pointer;
}
.mtv-sort:active {
  background: var(--color-hover);
}
.mtv-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  padding: var(--space-1) var(--space-4) var(--space-4);
}
.mtv-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}
.mtv-list :deep(.card) {
  height: auto;
  min-height: 136px;
  background: var(--color-surface-sunken);
}
.mtv-list :deep(.card:active):not(.away),
.mtv-list :deep(.card.is-active):not(.away) {
  background: var(--color-hover);
}
.mtv-list :deep(.acts) {
  top: 6px;
  right: 6px;
}
.mtv-list :deep(.acts .ui-icon-button) {
  width: 40px;
  height: 40px;
}
.mtv-list :deep(.goal) {
  min-height: 19px;
}
.mtv-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding: var(--space-6) var(--space-4);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  text-align: center;
}
.mtv-state p {
  margin: 0;
}
.mtv-retry {
  min-height: 44px;
  padding: 0 var(--space-4);
  border: none;
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
  color: var(--color-text);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.mtv-retry:active {
  background: var(--color-hover);
}
.mtv-empty {
  min-height: 320px;
}
.mtv-archived {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 44px;
  margin-top: var(--space-3);
  padding: 0 var(--space-3);
  border: none;
  border-radius: var(--radius-lg);
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  text-align: left;
}
.mtv-archived:active {
  background: var(--color-hover);
  color: var(--color-text);
}
.mtv-archived svg {
  margin-left: auto;
  flex: none;
  color: var(--color-text-faint);
}
.mtv-count {
  font-variant-numeric: tabular-nums;
}
.mtv-sort-list {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3) calc(var(--space-3) + var(--safe-bottom, 0px));
}
.mtv-sort-row {
  justify-content: space-between;
}
.mtv-sort-row.on {
  color: var(--color-accent);
}
.mtv-sort-check {
  flex: none;
}

.mtv--compact .mtv-tools {
  padding: var(--space-1) var(--space-3) var(--space-2);
}
.mtv--compact .mtv-scroll {
  padding: var(--space-1) var(--space-3) calc(var(--space-3) + var(--safe-bottom, 0px));
}
.mtv--compact .mtv-empty {
  min-height: 240px;
}
</style>
