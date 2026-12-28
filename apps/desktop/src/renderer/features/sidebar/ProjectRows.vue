<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onUpdated, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectColor } from '../../core/api';
import type { DropPosition, SessionDisplayStatus } from '../../core/lib';
import type { ProjectOrder } from '../../client/stores';
import { Badge, Icon, IconButton, isImeKeyEvent, Menu, Spinner, StatusDot, Tooltip } from '../../ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { startProjectDrag, useRowReorder } from '../composables/useSessionDrag';
import ProjectEmpty from '../projects/empty/ProjectEmpty.vue';
import FoldBody from '../projects/FoldBody.vue';
import { isRoleIconId, roleColorVar, roleIconName } from '../projects/roleIcons';
import ProjectMenu from './ProjectMenu.vue';
import SidebarSectionHeader from './SidebarSectionHeader.vue';
import SortMenuItems from './SortMenuItems.vue';

export interface SidebarProject {
  id: string;
  name: string;
  icon?: string;
  color?: AppProjectColor;
  waiting: number;
  unread?: boolean;
  status?: SessionDisplayStatus;
  archived: boolean;
  coordinatorSessionId?: string;
}

const props = withDefaults(defineProps<{
  projects: readonly SidebarProject[];
  order?: ProjectOrder;
  activeProjectId?: string;
  renamingId?: string | null;
  collapsed?: boolean;
  loaded?: boolean;
  hintDismissed?: boolean;
}>(), { order: 'recent', activeProjectId: undefined, renamingId: undefined });

const emit = defineEmits<{
  open: [projectId: string];
  new: [];
  settings: [projectId: string];
  rename: [projectId: string, name: string];
  archive: [projectId: string];
  delete: [projectId: string];
  dismissHint: [];
  sort: [order: ProjectOrder];
  move: [projectId: string, targetId: string, position: DropPosition];
  'update:renamingId': [projectId: string | null];
  'update:collapsed': [collapsed: boolean];
}>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof ProjectMenu> | null>(null);
const openMenuId = ref<string | null>(null);
const localRenamingId = ref<string | null>(null);
const renameValue = ref('');
const listRef = ref<HTMLElement | null>(null);
const toggledAt = ref<number>();
const moreAbove = ref(false);
const moreBelow = ref(false);

function updateScrollState(): void {
  const el = listRef.value;
  moreAbove.value = el !== null && el.scrollTop > 0;
  moreBelow.value = el !== null && el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

const listObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(updateScrollState) : undefined;
watch(listRef, (el) => {
  listObserver?.disconnect();
  if (el) listObserver?.observe(el);
}, { flush: 'post' });
onUpdated(updateScrollState);
onBeforeUnmount(() => listObserver?.disconnect());

function toggleCollapsed(): void {
  toggledAt.value = performance.now();
  emit('update:collapsed', props.collapsed !== true);
}

const sortMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const {
  open: sortOpen,
  menuStyle: sortStyle,
  toggleMenu: toggleSort,
  close: closeSort,
  restoreFocus: focusSort,
  onMenuKeydown: onSortKeydown,
} = useAnchoredMenu(sortMenuRef);

function chooseOrder(order: ProjectOrder): void {
  closeSort();
  focusSort();
  emit('sort', order);
}

const ids = computed(() => props.projects.map((project) => project.id));
const { over, dragId, onDragOver, onDrop, onDragLeave } = useRowReorder({
  list: 'projects',
  getOrder: () => ids.value,
  onMove: (id, targetId, position) => emit('move', id, targetId, position),
});

function moveByKey(id: string, step: -1 | 1): void {
  const targetId = ids.value[ids.value.indexOf(id) + step];
  if (targetId !== undefined) emit('move', id, targetId, step < 0 ? 'before' : 'after');
}

function startRename(id: string): void {
  const project = props.projects.find((item) => item.id === id);
  if (!project || localRenamingId.value === id) return;
  localRenamingId.value = id;
  renameValue.value = project.name;
  emit('update:renamingId', id);
  void nextTick(() => {
    const input = listRef.value?.querySelector<HTMLInputElement>('.project-rename');
    input?.focus();
    input?.select();
  });
}

function finishRename(save: boolean): void {
  const id = localRenamingId.value;
  if (id === null) return;
  localRenamingId.value = null;
  emit('update:renamingId', null);
  const name = renameValue.value.trim();
  if (save && name && name !== props.projects.find((item) => item.id === id)?.name) emit('rename', id, name);
}

function onRenameEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  finishRename(true);
}

function onRowKeydown(event: KeyboardEvent, id: string): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    emit('open', id);
  } else if (event.key === 'F2') {
    event.preventDefault();
    startRename(id);
  } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    moveByKey(id, event.key === 'ArrowUp' ? -1 : 1);
  }
}

function newsText({ status }: SidebarProject): string {
  return status === 'unread' ? t('projects.sidebar.unread') : '';
}

function openRow(id: string): void {
  if (localRenamingId.value !== id) emit('open', id);
}

function iconOf(project: SidebarProject): string {
  if (project.icon !== undefined && isRoleIconId(project.icon)) return roleIconName(project.icon);
  return project.id === props.activeProjectId ? 'folder' : 'folder-closed';
}

watch(() => props.renamingId, (id) => {
  if (id) startRename(id);
}, { immediate: true });

defineExpose({ startRename });
</script>

<template>
  <section class="project-section" :class="{ 'more-above': moreAbove, 'more-below': moreBelow }" :aria-label="t('projects.sidebar.title')">
    <SidebarSectionHeader
      :title="t('projects.sidebar.title')"
      :collapsed="collapsed === true"
      :toggle-label="t('projects.sidebar.title')"
      @toggle="toggleCollapsed"
    >
      <template #actions>
        <IconButton
          class="project-new"
          size="sm"
          :label="t('projects.sidebar.new')"
          :tooltip="t('projects.sidebar.new')"
          data-testid="new-project"
          @click.stop="emit('new')"
        >
          <Icon name="tower-new-project" size="sm" />
        </IconButton>
        <IconButton
          v-if="projects.length > 0"
          class="project-sort"
          size="sm"
          :label="t('sidebar.sortProjects')"
          :tooltip="t('sidebar.sortProjects')"
          aria-haspopup="menu"
          :aria-expanded="sortOpen"
          @click.stop="toggleSort"
        >
          <Icon name="view-switch" size="sm" />
        </IconButton>
      </template>
    </SidebarSectionHeader>
    <FoldBody :open="collapsed !== true" :toggled-at="toggledAt">
      <div
        ref="listRef"
        class="project-list"
        @scroll="updateScrollState"
        @dragover="onDragOver"
        @drop="onDrop"
        @dragleave="onDragLeave"
      >
        <ProjectEmpty
          v-if="loaded && projects.length === 0 && !hintDismissed"
          class="project-none"
          kind="projects"
          boxed
          @act="emit('new')"
          @dismiss="emit('dismissHint')"
        />
        <template v-for="project in projects" :key="project.id">
        <div
          class="project-row"
          :class="{
            on: project.id === activeProjectId,
            'menu-open': openMenuId === project.id,
            'is-dragged': dragId === project.id,
            'drop-before': over?.id === project.id && over.position === 'before',
            'drop-after': over?.id === project.id && over.position === 'after',
          }"
          :draggable="localRenamingId !== project.id"
          role="button"
          tabindex="0"
          :aria-current="project.id === activeProjectId ? 'page' : undefined"
          :data-project-id="project.id"
          :data-session-id="project.coordinatorSessionId"
          @click="openRow(project.id)"
          @keydown="onRowKeydown($event, project.id)"
          @dragstart="startProjectDrag(project.id, $event)"
          @contextmenu.prevent.stop="menuRef?.openContext($event, project.id)"
        >
          <Icon
            class="project-icon"
            :name="iconOf(project)"
            :style="project.color ? { color: roleColorVar(project.color) } : undefined"
          />
          <input
            v-if="localRenamingId === project.id"
            v-model="renameValue"
            class="project-rename"
            :aria-label="t('projects.sidebar.rename')"
            @click.stop
            @keydown.enter.stop="onRenameEnter"
            @keydown.esc.stop.prevent="finishRename(false)"
            @blur="finishRename(true)"
          >
          <span v-else class="project-name" :data-hint="[project.name, newsText(project)].filter(Boolean).join('\n')" @dblclick.stop="startRename(project.id)">{{ project.name }}</span>
          <span v-if="project.status !== undefined && project.status !== 'idle'" class="project-news" :role="newsText(project) ? 'img' : undefined" :aria-label="newsText(project) || undefined">
            <Tooltip v-if="project.status === 'awaiting-approval'" :text="t('workspace.awaitingPermissionTitle')">
              <Badge variant="warning" size="sm">{{ t('workspace.awaitingPermission') }}</Badge>
            </Tooltip>
            <Tooltip v-else-if="project.status === 'awaiting-question'" :text="t('workspace.awaitingAnswerTitle')">
              <Badge variant="info" size="sm">{{ t('workspace.awaitingAnswer') }}</Badge>
            </Tooltip>
            <Tooltip v-else-if="project.status === 'aborted'" :text="t('workspace.abortedTitle')">
              <Badge variant="danger" size="sm">{{ t('workspace.aborted') }}</Badge>
            </Tooltip>
            <Spinner v-else-if="project.status === 'running'" size="sm" />
            <span v-else class="project-news-dot"><StatusDot status="unread" /></span>
          </span>
          <span v-if="localRenamingId !== project.id" class="project-acts">
            <IconButton
              size="sm"
              :class="{ open: openMenuId === project.id }"
              :label="t('projects.sidebar.more')"
              :tooltip="t('projects.sidebar.more')"
              aria-haspopup="menu"
              :aria-expanded="openMenuId === project.id"
              @click.stop="menuRef?.toggle($event, project.id)"
            >
              <Icon name="dots-horizontal" size="sm" />
            </IconButton>
          </span>
        </div>
        <slot name="chats" :project-id="project.id" />
        </template>
      </div>
    </FoldBody>
    <ProjectMenu
      ref="menuRef"
      @update:open-id="openMenuId = $event"
      @settings="emit('settings', $event)"
      @rename="startRename"
      @archive="emit('archive', $event)"
      @delete="emit('delete', $event)"
    />
    <Teleport to="body">
      <Transition name="ui-menu-pop">
        <Menu v-if="sortOpen" ref="sortMenuRef" class="ui-menu-floating project-sort-menu" :style="sortStyle" @click.stop @keydown="onSortKeydown">
          <SortMenuItems :title="t('sidebar.sortProjects')" :order="order" @choose="chooseOrder" />
        </Menu>
      </Transition>
    </Teleport>
  </section>
</template>

<style scoped>
.project-section {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding-bottom: var(--space-3);
}
.project-section > :deep(.fold) { position: relative; flex: 0 1 auto; min-height: 0; }
.project-section > :deep(.fold)::before,
.project-section > :deep(.fold)::after {
  content: '';
  position: absolute;
  left: calc(var(--sb-inset) * -1);
  right: calc(var(--sb-inset) * -1);
  z-index: var(--z-raised);
  border-top: var(--p-hairline) solid var(--color-line);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-slow) var(--ease-out);
}
.project-section > :deep(.fold)::before { top: 0; }
.project-section > :deep(.fold)::after { bottom: 0; }
.project-section.more-above > :deep(.fold)::before,
.project-section.more-below > :deep(.fold)::after { opacity: 1; }
.project-section > :deep(.fold > .fold-inner) { display: flex; flex-direction: column; }
.project-new,
.project-sort {
  color: var(--color-text-quaternary);
}
.project-new:hover,
.project-sort:hover {
  color: var(--color-text-muted);
}
.project-new svg,
.project-sort svg {
  width: 13px;
  height: 13px;
}
.project-list {
  min-height: 0;
  max-height: 40vh;
  overflow-y: auto;
  scrollbar-width: none;
}
.project-list::-webkit-scrollbar {
  display: none;
}
.project-none { margin-top: 2px; }
.project-row {
  position: relative;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--sb-gap);
  height: 32px;
  padding: 0 calc(var(--sb-pad-x) - var(--sb-inset));
  border-radius: var(--radius-sm);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-block-size: 32px;
}
.project-row.is-dragged { opacity: .5; }
.project-row.drop-before { box-shadow: inset 0 2px 0 var(--color-accent); }
.project-row.drop-after { box-shadow: inset 0 -2px 0 var(--color-accent); }
.project-row + .project-row {
  margin-top: 1px;
}
.project-row:hover,
.project-row.menu-open {
  background: var(--sb-hover, var(--color-hover));
}
.project-row.on {
  background: var(--sb-selected, var(--color-selected));
}
.project-row:focus-visible {
  outline: 2px solid var(--color-accent-bd);
  outline-offset: -2px;
}
.project-icon {
  flex: none;
  color: var(--color-text-muted);
}
.project-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  -webkit-mask-image: linear-gradient(to right, var(--color-text-strong) calc(100% - 16px), transparent);
  mask-image: linear-gradient(to right, var(--color-text-strong) calc(100% - 16px), transparent);
}
.project-news {
  flex: none;
  display: inline-flex;
  align-items: center;
}
.project-news-dot { display: flex; align-items: center; justify-content: center; width: 14px; height: 14px; }
.project-acts {
  display: none;
  flex: none;
  margin-right: calc(var(--sb-action-inset, 3px) - (var(--sb-pad-x) - var(--sb-inset)));
}
.project-row:hover .project-acts,
.project-row.menu-open .project-acts,
.project-row:focus-visible .project-acts,
.project-acts:focus-within {
  display: flex;
}
.project-row:is(:hover, .menu-open, :focus-visible) .project-news,
.project-row:has(.project-acts:focus-within) .project-news { display: none; }
@media (hover: none) {
  .project-acts { display: flex; }
  .project-row:is(:hover, .menu-open, :focus-visible) .project-news { display: inline-flex; }
}
.project-acts :deep(.open) {
  background: var(--color-well);
  color: var(--color-text);
}
.project-rename {
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
  height: 22px;
  margin-left: -6px;
  padding: 0 5px;
  border: var(--p-hairline) solid var(--color-accent);
  border-radius: var(--radius-xs);
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
  outline: none;
  box-shadow: 0 0 0 3px var(--color-accent-soft);
}
</style>

<style>
.ui-menu.project-sort-menu { width: 208px; }
</style>
