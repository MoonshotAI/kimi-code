<script setup lang="ts">
import { inject, nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isMacosDesktop } from '../../core/lib';
import { isRoleIconId, ProjectMenu, roleColorVar, roleIconName } from '../../features';
import { Icon, IconButton, isImeKeyEvent, Tooltip } from '../../ui';
import ProjectHeadLinks from './ProjectHeadLinks.vue';
import { ProjectShellKey } from './useProjectShell';

const { t } = useI18n();
const shell = inject(ProjectShellKey, null);
const menuRef = ref<InstanceType<typeof ProjectMenu> | null>(null);
const openMenuId = ref<string | null>(null);
const renaming = ref(false);
const renameValue = ref('');
const inputRef = ref<HTMLInputElement | null>(null);

function startRename(): void {
  renameValue.value = shell?.name.value ?? '';
  renaming.value = true;
  void nextTick(() => {
    inputRef.value?.focus();
    inputRef.value?.select();
  });
}

function finishRename(save: boolean): void {
  if (!renaming.value) return;
  renaming.value = false;
  const id = shell?.projectId.value;
  const name = renameValue.value.trim();
  if (save && shell && id !== undefined && name && name !== shell.name.value) void shell.renameProject(id, name);
}

function onEnter(event: KeyboardEvent): void {
  if (!isImeKeyEvent(event)) finishRename(true);
}

function toggleMenu(event: MouseEvent): void {
  const id = shell?.projectId.value;
  if (id !== undefined) void menuRef.value?.toggle(event, id, 'left');
}

function openSettings(): void {
  const id = shell?.projectId.value;
  if (id !== undefined) shell?.openSettings(id);
}
</script>

<template>
  <header v-if="shell" class="chat-header project-head" :class="{ 'macos-desktop': isMacosDesktop }">
    <Icon
      class="project-head-icon"
      :name="isRoleIconId(shell.look.value.icon) ? roleIconName(shell.look.value.icon) : 'folder'"
      :style="shell.look.value.color ? { color: roleColorVar(shell.look.value.color) } : undefined"
    />
    <input
      v-if="renaming"
      ref="inputRef"
      v-model="renameValue"
      class="project-head-rename"
      :aria-label="t('projects.sidebar.rename')"
      @keydown.enter.stop="onEnter"
      @keydown.esc.stop.prevent="finishRename(false)"
      @blur="finishRename(true)"
    >
    <Tooltip v-else :text="shell.name.value">
      <span class="project-head-name">{{ shell.name.value }}</span>
    </Tooltip>
    <IconButton
      class="project-head-more"
      :class="{ open: openMenuId !== null }"
      size="sm"
      :label="t('projects.sidebar.more')"
      :tooltip="t('projects.sidebar.more')"
      aria-haspopup="menu"
      :aria-expanded="openMenuId !== null"
      @click.stop="toggleMenu"
    >
      <Icon name="dots-horizontal" size="sm" />
    </IconButton>
    <div class="project-head-space" />
    <ProjectHeadLinks />
    <IconButton
      class="project-head-settings"
      size="sm"
      :label="t('projects.sidebar.settings')"
      :tooltip="t('projects.sidebar.settings')"
      @click.stop="openSettings"
    >
      <Icon name="settings" size="sm" />
    </IconButton>
    <ProjectMenu
      ref="menuRef"
      @update:open-id="openMenuId = $event"
      @settings="shell.openSettings($event)"
      @rename="startRename"
      @archive="void shell.archiveProject($event)"
      @delete="shell.deletingId.value = $event"
    />
  </header>
</template>

<style scoped>
.project-head {
  flex: none;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--space-05);
  height: var(--panel-head-h, 48px);
  padding: 0 var(--space-3) 0 var(--space-4);
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  min-width: 0;
  user-select: none;
}
.project-head.macos-desktop {
  -webkit-app-region: drag;
}
.project-head.macos-desktop :is(button, input) {
  -webkit-app-region: no-drag;
}
.project-head-icon {
  flex: none;
  margin-right: var(--space-1-5);
  color: var(--color-text-muted);
}
.project-head-name {
  min-width: 0;
  overflow: hidden;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-head-more.open {
  background: var(--color-well);
  color: var(--color-text);
}
.project-head-space {
  flex: 1;
  min-width: 0;
}
.project-head-rename {
  box-sizing: border-box;
  width: 260px;
  min-width: 0;
  height: 26px;
  margin-left: -7px;
  padding: 0 6px;
  border: var(--p-hairline) solid var(--color-accent);
  border-radius: var(--radius-xs);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  outline: none;
  box-shadow: 0 0 0 3px var(--color-accent-soft);
  user-select: text;
}
@media (max-width: 640px) {
  .project-head {
    display: none;
  }
}
</style>
