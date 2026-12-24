<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectColor } from '@moonshot-ai/app-core/api';
import { Icon, IconButton, isImeKeyEvent, Tooltip } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import { isRoleIconId, roleIconName } from '../projects/roleIcons';
import ProjectMenu from './ProjectMenu.vue';
import SidebarSectionHeader from './SidebarSectionHeader.vue';

export interface SidebarProject {
  id: string;
  name: string;
  icon?: string;
  color?: AppProjectColor;
  waiting: number;
  archived: boolean;
  coordinatorSessionId?: string;
}

const props = defineProps<{
  projects: readonly SidebarProject[];
  activeProjectId?: string;
  renamingId?: string | null;
  collapsed?: boolean;
}>();

const emit = defineEmits<{
  open: [projectId: string];
  new: [];
  settings: [projectId: string];
  rename: [projectId: string, name: string];
  archive: [projectId: string];
  delete: [projectId: string];
  'update:renamingId': [projectId: string | null];
  'update:collapsed': [collapsed: boolean];
}>();

const { t } = useI18n();
const menuRef = ref<InstanceType<typeof ProjectMenu> | null>(null);
const openMenuId = ref<string | null>(null);
const localRenamingId = ref<string | null>(null);
const renameValue = ref('');
const listRef = ref<HTMLElement | null>(null);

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
  }
}

function openRow(id: string): void {
  if (localRenamingId.value !== id) emit('open', id);
}

function iconOf(project: SidebarProject): IconName {
  if (project.icon !== undefined && isRoleIconId(project.icon)) return roleIconName(project.icon);
  return project.id === props.activeProjectId ? 'folder' : 'folder-closed';
}

watch(() => props.renamingId, (id) => {
  if (id) startRename(id);
}, { immediate: true });

defineExpose({ startRename });
</script>

<template>
  <section class="project-section" :aria-label="t('projects.sidebar.title')">
    <SidebarSectionHeader
      :title="t('projects.sidebar.title')"
      :collapsed="collapsed === true"
      :toggle-label="t('projects.sidebar.title')"
      label-class="side-section-label"
      heading-class="side-section-heading"
      title-class="side-section-title"
      toggle-class="side-section-fold"
      collapsed-toggle-class="side-section-fold--on"
      actions-class="side-section-actions"
      @toggle="emit('update:collapsed', collapsed !== true)"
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
          <Icon name="plus" size="sm" />
        </IconButton>
      </template>
    </SidebarSectionHeader>
    <div v-if="collapsed !== true" ref="listRef" class="project-list">
      <div v-if="projects.length === 0" class="project-none">{{ t('projects.sidebar.empty') }}</div>
      <div
        v-for="project in projects"
        :key="project.id"
        class="project-row"
        :class="{ on: project.id === activeProjectId, 'menu-open': openMenuId === project.id }"
        role="button"
        tabindex="0"
        :aria-current="project.id === activeProjectId ? 'page' : undefined"
        :data-project-id="project.id"
        :data-session-id="project.coordinatorSessionId"
        @click="openRow(project.id)"
        @keydown="onRowKeydown($event, project.id)"
        @contextmenu.prevent.stop="menuRef?.openContext($event, project.id)"
      >
        <Icon
          class="project-icon"
          :name="iconOf(project)"
          :style="project.color ? { color: `var(--color-role-${project.color})` } : undefined"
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
        <span v-else class="project-name" @dblclick.stop="startRename(project.id)">{{ project.name }}</span>
        <Tooltip v-if="project.waiting > 0" :text="t('projects.sidebar.waiting', { count: project.waiting })">
          <span class="project-waiting" :aria-label="t('projects.sidebar.waiting', { count: project.waiting })">
            <svg viewBox="0 0 14 14" aria-hidden="true">
              <circle cx="7" cy="7" r="7" fill="currentColor" />
              <path class="q" d="M5.2 5.5A1.85 1.85 0 1 1 7.7 7.2C7.2 7.4 7 7.65 7 8.15" fill="none" stroke-width="1.3" stroke-linecap="round" />
              <circle class="qd" cx="7" cy="10.35" r=".85" />
            </svg>
            {{ project.waiting }}
          </span>
        </Tooltip>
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
    </div>
    <ProjectMenu
      ref="menuRef"
      @update:open-id="openMenuId = $event"
      @settings="emit('settings', $event)"
      @rename="startRename"
      @archive="emit('archive', $event)"
      @delete="emit('delete', $event)"
    />
  </section>
</template>

<style scoped>
.project-section {
  padding-bottom: var(--space-3);
}
.project-new {
  color: var(--color-text-muted);
}
.project-list {
  max-height: 40vh;
  overflow-y: auto;
  scrollbar-width: none;
}
.project-list::-webkit-scrollbar {
  display: none;
}
.project-none {
  padding: var(--space-1-5) calc(var(--sb-pad-x) - var(--sb-inset));
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: var(--leading-tight);
}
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
}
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
.project-waiting {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--color-warning);
  font-size: var(--text-xs);
  font-weight: 450;
  font-variant-numeric: tabular-nums;
}
.project-waiting svg {
  width: 14px;
  height: 14px;
}
.project-waiting .q {
  stroke: var(--color-bg);
}
.project-waiting .qd {
  fill: var(--color-bg);
}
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
