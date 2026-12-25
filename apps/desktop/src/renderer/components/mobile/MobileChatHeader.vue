<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { PermissionMode } from '../../types';
import { BottomSheet } from '../../features';
import { Button, Icon, IconButton, Input, isImeKeyEvent } from '../../ui';
import { ProjectShellKey } from '../projects/useProjectShell';

const props = withDefaults(
  defineProps<{
    title: string;
    subtitle?: string;
    permission?: PermissionMode;
    showBack?: boolean;
    canManageSession?: boolean;
    pinned?: boolean;
    allowForkAndSideChat?: boolean;
  }>(),
  {
    subtitle: '',
    permission: 'manual',
    showBack: true,
    canManageSession: false,
    pinned: false,
    allowForkAndSideChat: true,
  },
);

const emit = defineEmits<{
  back: [];
  setPermission: [mode: PermissionMode];
  rename: [title: string];
  togglePin: [];
  fork: [];
  openSideChat: [];
  archive: [];
  deleteSession: [];
}>();

const { t } = useI18n();
const projectShell = inject(ProjectShellKey, null);
const inProject = computed(() => projectShell?.projectId.value !== undefined);

const PERM_OPTIONS: { mode: PermissionMode; icon: string; labelKey: string; descKey: string }[] = [
  { mode: 'manual', icon: 'hand', labelKey: 'status.permissionManual', descKey: 'status.permissionManualDesc' },
  { mode: 'yolo', icon: 'shield-question', labelKey: 'status.permissionYolo', descKey: 'status.permissionYoloDesc' },
  { mode: 'auto', icon: 'full-access', labelKey: 'status.permissionAuto', descKey: 'status.permissionAutoDesc' },
];

const permIcon = computed(
  () => PERM_OPTIONS.find((p) => p.mode === props.permission)?.icon ?? 'hand',
);

const permOpen = ref(false);
const menuOpen = ref(false);
const renameOpen = ref(false);
const renameValue = ref('');

function choosePerm(mode: PermissionMode): void {
  emit('setPermission', mode);
  permOpen.value = false;
}

function startRename(): void {
  menuOpen.value = false;
  renameValue.value = props.title;
  renameOpen.value = true;
}

function submitRename(): void {
  const title = renameValue.value.trim();
  if (!title) return;
  emit('rename', title);
  renameOpen.value = false;
}
function onRenameEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  submitRename();
}
</script>

<template>
  <header class="m-nav-bar">
    <div class="mch-left">
      <IconButton
        v-if="showBack"
        class="mch-back"
        size="md"
        :label="t('mobile.back')"
        :aria-label="t('mobile.back')"
        @click="emit('back')"
      >
        <Icon name="chevron-left" size="lg" class="mch-back-icon" />
      </IconButton>
    </div>

    <div class="mch-center">
      <div class="mch-title">{{ title }}</div>
      <div v-if="subtitle" class="mch-sub">{{ subtitle }}</div>
    </div>

    <div class="mch-right">
      <IconButton
        v-if="inProject"
        class="mch-threads-btn"
        size="md"
        :label="t('projects.pane.threads')"
        data-testid="mobile-project-threads"
        @click="projectShell?.showThreads()"
      >
        <Icon name="list" size="lg" />
      </IconButton>
      <IconButton
        class="mch-perm-btn"
        :class="`perm-${permission}`"
        size="md"
        :label="t('status.statusPermission')"
        :aria-label="t('status.statusPermission')"
        @click="permOpen = true"
      >
        <Icon :name="permIcon" size="md" />
      </IconButton>
      <IconButton
        v-if="canManageSession"
        class="mch-more-btn"
        size="md"
        :label="t('sidebar.options')"
        :aria-label="t('sidebar.options')"
        @click="menuOpen = true"
      >
        <Icon name="dots-horizontal" size="lg" />
      </IconButton>
    </div>

    <Teleport to="body">
      <BottomSheet
        :model-value="permOpen"
        :title="t('status.statusPermission')"
        @update:model-value="permOpen = $event"
      >
        <div class="mch-perm-list">
          <button
            v-for="opt in PERM_OPTIONS"
            :key="opt.mode"
            type="button"
            class="mch-perm-row"
            :class="{ on: permission === opt.mode }"
            @click="choosePerm(opt.mode)"
          >
            <span class="mch-perm-ic" :class="`perm-${opt.mode}`"><Icon :name="opt.icon" size="md" /></span>
            <span class="mch-perm-info">
              <span class="mch-perm-label">{{ t(opt.labelKey) }}</span>
              <span class="mch-perm-desc">{{ t(opt.descKey) }}</span>
            </span>
            <Icon v-if="permission === opt.mode" class="mch-perm-check" name="check" size="md" />
          </button>
        </div>
      </BottomSheet>

      <BottomSheet
        :model-value="menuOpen"
        :title="t('sidebar.options')"
        @update:model-value="menuOpen = $event"
      >
        <div class="mch-menu-list">
          <button
            v-if="inProject"
            type="button"
            class="m-sheet-row"
            data-testid="mobile-project-details"
            @click="menuOpen = false; projectShell?.showDetails()"
          >
            <Icon name="folder-tree" size="sm" />
            <span>{{ t('panel.tabs.projectDetails') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="menuOpen = false; emit('togglePin')">
            <Icon name="pin" size="sm" />
            <span>{{ pinned ? t('sidebar.unpin') : t('sidebar.pin') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="startRename">
            <Icon name="pencil" size="sm" />
            <span>{{ t('sidebar.rename') }}</span>
          </button>
          <button v-if="allowForkAndSideChat" type="button" class="m-sheet-row" @click="menuOpen = false; emit('fork')">
            <Icon name="git-fork" size="sm" />
            <span>{{ t('header.forkSession') }}</span>
          </button>
          <button v-if="allowForkAndSideChat" type="button" class="m-sheet-row" @click="menuOpen = false; emit('openSideChat')">
            <Icon name="side-chat" size="sm" />
            <span>{{ t('sideChat.title') }}</span>
          </button>
          <button type="button" class="m-sheet-row" @click="menuOpen = false; emit('archive')">
            <Icon name="archive" size="sm" />
            <span>{{ t('sidebar.archive') }}</span>
          </button>
          <button
            type="button"
            class="m-sheet-row is-danger"
            @click="menuOpen = false; emit('deleteSession')"
          >
            <Icon name="trash" size="sm" />
            <span>{{ t('sidebar.delete') }}</span>
          </button>
        </div>
      </BottomSheet>

      <BottomSheet
        :model-value="renameOpen"
        :title="t('sidebar.rename')"
        @update:model-value="renameOpen = $event"
      >
        <div class="mch-rename-body">
          <Input v-model="renameValue" size="md" :placeholder="t('sidebar.rename')" @keydown.enter="onRenameEnter" />
          <Button variant="primary" size="md" :disabled="!renameValue.trim()" @click="submitRename">
            {{ t('remoteControl.save') }}
          </Button>
        </div>
      </BottomSheet>
    </Teleport>
  </header>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.mch-left {
  display: flex;
  align-items: center;
  flex: none;
}
.mch-back {
  width: 40px;
  height: 44px;
}
.mch-back svg {
  width: 28px;
  height: 28px;
  stroke-width: 2.2;
}
.mch-threads-btn,
.mch-more-btn {
  width: 40px;
  height: 44px;
}
.mch-threads-btn svg,
.mch-more-btn svg {
  width: 28px;
  height: 28px;
}
.mch-center {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.mch-title {
  font-size: 15px;
  font-weight: var(--weight-semibold);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mch-sub {
  font-size: 11px;
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mch-right {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
}
.perm-manual {
  color: var(--color-text-muted);
}
.perm-yolo {
  color: var(--color-warning);
}
.perm-auto {
  color: var(--color-danger);
}
.mch-perm-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4) var(--space-3);
}
.mch-perm-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 64px;
  padding: var(--space-3);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-xl);
  background: var(--color-surface-sunken);
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
}
.mch-perm-row.on {
  border-color: var(--color-accent-bd);
  background: var(--color-accent-soft);
}
.mch-perm-ic {
  flex: none;
}
.mch-perm-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.mch-perm-label {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.mch-perm-desc {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: 1.45;
}
.mch-perm-check {
  flex: none;
  color: var(--color-accent);
}
.mch-menu-list {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3) var(--space-3);
}
.mch-rename-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4) var(--space-3);
}
</style>
