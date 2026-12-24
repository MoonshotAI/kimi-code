<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon, IconButton, Spinner, anyMenuOpen } from '@moonshot-ai/app-ui';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import DeleteProjectDialog from './DeleteProjectDialog.vue';
import ProjectSettingsGeneral from './settings/ProjectSettingsGeneral.vue';
import ProjectSettingsMemory from './settings/ProjectSettingsMemory.vue';
import ProjectSettingsNotifications from './settings/ProjectSettingsNotifications.vue';
import ProjectSettingsUsage from './settings/ProjectSettingsUsage.vue';
import ProjectSettingsWorktrees from './settings/ProjectSettingsWorktrees.vue';
import ProjectIcon from './settings/ProjectIcon.vue';
import { ProjectSettingsKey, useProjectPatch } from './settings/context';
import { errorText } from './settings/format';

type Tab = 'general' | 'notifications' | 'memory' | 'worktrees' | 'usage';

const props = withDefaults(
  defineProps<{
    projectId: string;
    tab?: Tab;
    onPickFolder?: () => Promise<string | undefined>;
  }>(),
  { tab: 'general', onPickFolder: undefined },
);

const emit = defineEmits<{
  close: [];
  archived: [];
  deleted: [];
  openThread: [threadId: string];
  viewChanges: [threadId: string];
  openAppSettings: [];
  installGit: [];
  'update:tab': [tab: Tab];
}>();

const TABS: readonly { id: Tab; icon: string }[] = [
  { id: 'general', icon: 'settings' },
  { id: 'notifications', icon: 'bell' },
  { id: 'memory', icon: 'brain' },
  { id: 'worktrees', icon: 'worktree-branch' },
  { id: 'usage', icon: 'chart-line' },
];

const PAGES = {
  notifications: ProjectSettingsNotifications,
  worktrees: ProjectSettingsWorktrees,
  usage: ProjectSettingsUsage,
} as const;

const { t } = useI18n();
const store = projectsStore();
const { project, overlay, error, patch } = useProjectPatch(props.projectId);

const active = ref<Tab>(props.tab);
const loading = ref(false);
const failed = ref(false);
const deleting = ref(false);
const dialog = ref<InstanceType<typeof Dialog> | null>(null);
const body = ref<HTMLElement | null>(null);
const page = ref<{ onEscape?: () => boolean } | null>(null);
const back = ref<HTMLElement | null>(null);
const foot = ref<HTMLElement | null>(null);

provide(ProjectSettingsKey, {
  projectId: props.projectId,
  project,
  overlay,
  error,
  back,
  foot,
  patch,
  pickFolder: props.onPickFolder,
  openThread: (threadId) => emit('openThread', threadId),
  viewChanges: (threadId) => emit('viewChanges', threadId),
  openAppSettings: () => emit('openAppSettings'),
  installGit: () => emit('installGit'),
});

const name = computed(() => project.value?.name ?? '');

async function load(): Promise<void> {
  loading.value = true;
  failed.value = false;
  try {
    failed.value = (await store.loadProject(props.projectId)) === null && project.value === undefined;
  } catch {
    failed.value = project.value === undefined;
  } finally {
    loading.value = false;
  }
}

function select(tab: Tab): void {
  if (active.value === tab) return;
  active.value = tab;
  error.value = null;
  emit('update:tab', tab);
  void nextTick(() => {
    if (body.value) body.value.scrollTop = 0;
  });
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
  if (dialog.value?.isTop !== true || anyMenuOpen.value) return;
  event.preventDefault();
  if (page.value?.onEscape?.() !== true) emit('close');
}

watch(() => props.tab, select);
onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  void load();
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Dialog
    ref="dialog"
    :open="true"
    :aria-label="name ? `${t('projectSettings.title')}, ${name}` : t('projectSettings.title')"
    size="xl"
    height="fixed"
    panel-class="project-settings"
    :padded="false"
    hide-close
    forward-esc
    initial-focus=".tab.is-active"
    @close="emit('close')"
  >
    <div class="frame">
      <nav class="nav" :aria-label="t('projectSettings.title')">
        <h2>{{ t('projectSettings.title') }}</h2>
        <div class="who">
          <ProjectIcon :icon="overlay.icon ?? project?.icon" :color="overlay.color ?? project?.color" :size="16" />
          <span :title="name">{{ name }}</span>
        </div>
        <button
          v-for="tab in TABS"
          :key="tab.id"
          type="button"
          class="tab"
          :class="{ 'is-active': active === tab.id }"
          :aria-current="active === tab.id ? 'page' : undefined"
          :data-tab="tab.id"
          @click="select(tab.id)"
        >
          <Icon :name="tab.icon" size="md" />
          <span>{{ t(`projectSettings.tabs.${tab.id}`) }}</span>
        </button>
      </nav>
      <div class="main">
        <header>
          <div ref="back" />
          <IconButton size="sm" :label="t('projectSettings.close')" :tooltip="t('projectSettings.close')" @click="emit('close')">
            <Icon name="close" size="md" />
          </IconButton>
        </header>
        <p v-if="error" class="problem" role="alert">{{ errorText(error, t) }}</p>
        <div v-if="project" ref="body" class="body">
          <ProjectSettingsGeneral v-if="active === 'general'" @archived="emit('archived')" @delete="deleting = true" />
          <ProjectSettingsMemory v-else-if="active === 'memory'" ref="page" />
          <component :is="PAGES[active]" v-else />
        </div>
        <div v-else class="state">
          <template v-if="failed">
            <span>{{ t('projectSettings.loadFailed') }}</span>
            <Button variant="secondary" @click="load">{{ t('projectSettings.retry') }}</Button>
          </template>
          <template v-else>
            <Spinner size="sm" />
            <span>{{ t('projectSettings.loading') }}</span>
          </template>
        </div>
        <div ref="foot" class="page-foot" />
      </div>
    </div>
    <DeleteProjectDialog
      v-if="deleting"
      :project-id="projectId"
      @close="deleting = false"
      @deleted="emit('deleted')"
    />
  </Dialog>
</template>

<style scoped>
.frame { display: grid; grid-template-columns: 184px minmax(0, 1fr); height: 100%; min-height: 0; font-family: var(--font-ui); font-size: var(--text-sm); color: var(--color-text); }
.nav { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 0 var(--space-2) var(--space-2); border-right: var(--p-hairline) solid var(--color-line); user-select: none; }
.nav h2 { flex: none; display: flex; align-items: center; height: 50px; margin: 0; padding: 0 10px; font-size: var(--text-lg); font-weight: var(--weight-medium); line-height: var(--leading-tight); }
.who { flex: none; display: flex; align-items: center; gap: var(--space-2); margin: -6px 0 var(--space-3); padding: 0 10px; line-height: 20px; }
.who > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tab { flex: none; display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2) 10px; border: 0; border-radius: var(--radius-md); background: none; color: var(--color-text-muted); font: inherit; font-weight: var(--weight-ui-strong); line-height: var(--leading-tight); text-align: left; cursor: pointer; }
.tab:hover { background: var(--color-hover); color: var(--color-text-strong); }
.tab.is-active { background: var(--color-hover); color: var(--color-text); }
.tab:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
header { flex: none; display: flex; align-items: center; justify-content: space-between; height: 50px; padding: 0 var(--space-5) 0 26px; }
.problem { flex: none; margin: 0 32px var(--space-2); font-size: var(--text-xs); line-height: 18px; color: var(--color-danger); }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden auto; scrollbar-width: none; padding: var(--space-2) 32px var(--space-5); }
.page-foot { flex: none; }
.state { flex: 1; display: flex; align-items: center; justify-content: center; gap: var(--space-3); color: var(--color-text-muted); }
@media (max-width: 640px) {
  .frame { grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); }
  .nav { flex-direction: row; align-items: center; overflow-x: auto; padding: var(--space-2) var(--space-3); border-right: 0; border-bottom: var(--p-hairline) solid var(--color-line); }
  .nav h2, .who { display: none; }
  .tab { white-space: nowrap; }
  .body { padding-inline: var(--space-3); }
}
</style>

<style>
.ui-dialog.ui-dialog--fixed-height.project-settings { height: min(780px, calc(var(--app-height, 100vh) - var(--space-8) * 2)); }
.project-settings :is(.ui-input, .ui-textarea):not([readonly]) { background: var(--color-surface-field-soft); }
</style>
