<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectDetail, AppProjectSummary } from '@moonshot-ai/app-core/api';
import { basename, nativePath, workspaceRootKey } from '@moonshot-ai/app-core/lib';
import {
  Button,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  Select,
  Spinner,
  Textarea,
  Tooltip,
} from '@moonshot-ai/app-ui';
import { formatTime, projectsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { shortenHomePath } from '../worktree/sessionDirectoryDisplay';
import ProjectsShowcase, { type ProjectExampleTemplate } from './ProjectsShowcase.vue';

const props = defineProps<{
  onPickWorkspaceFolder?: () => Promise<string | null>;
}>();

const emit = defineEmits<{
  openProject: [project: AppProjectSummary];
  newChatInProject: [project: AppProjectSummary];
  projectCreated: [project: AppProjectDetail];
}>();

const BROWSE_FOLDER_VALUE = '__browse_local_folder__';

const { t } = useI18n();
const store = projectsStore();
const wsStore = workspacesStore();
const { confirm } = useConfirmDialog();

const search = ref('');
const createOpen = ref(false);
const createName = ref('');
const createDescription = ref('');
const createWorkspacePath = ref('');
const createInstructions = ref('');
const pickingWorkspace = ref(false);
const creating = ref(false);
const createError = ref('');

onMounted(() => {
  void store.loadProjects();
});

const localWorkspaces = computed(() => {
  const seen = new Set<string>();
  return wsStore.workspaces.filter((ws) => {
    if (ws.hostId) return false;
    const key = workspaceRootKey(ws.root);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
});

function displayFolderPath(dirPath: string): string {
  return shortenHomePath(nativePath(dirPath), wsStore.fsHome);
}

const workspaceSelectOptions = computed(() => {
  const options: Array<{
    value: string;
    label: string;
    description?: string;
    group?: string;
    trailingIcon?: string;
  }> = [];

  for (const ws of localWorkspaces.value) {
    options.push({
      value: ws.root,
      label: ws.name,
      description: displayFolderPath(ws.root),
      group: t('projects.createDialog.existingProjectsGroup'),
    });
  }

  const picked = createWorkspacePath.value.trim();
  const knownKeys = new Set(localWorkspaces.value.map((ws) => workspaceRootKey(ws.root)));
  if (picked && !knownKeys.has(workspaceRootKey(picked))) {
    options.push({
      value: picked,
      label: basename(picked),
      description: displayFolderPath(picked),
      group: t('projects.createDialog.otherLocationGroup'),
    });
  }

  if (props.onPickWorkspaceFolder) {
    options.push({
      value: BROWSE_FOLDER_VALUE,
      label: t('projects.createDialog.chooseLocalFolder'),
      group: options.length > 0 ? t('projects.createDialog.otherLocationGroup') : undefined,
      trailingIcon: 'folder-plus',
    });
  }

  return options;
});

const showWorkspaceSelect = computed(
  () => localWorkspaces.value.length > 0 || createWorkspacePath.value.trim().length > 0 || !props.onPickWorkspaceFolder,
);

const canSubmitCreate = computed(
  () =>
    createName.value.trim().length > 0 &&
    createWorkspacePath.value.trim().length > 0 &&
    !pickingWorkspace.value &&
    !creating.value,
);

const filteredProjects = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return store.projects;
  return store.projects.filter(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      (p.workspacePath?.toLowerCase().includes(q) ?? false),
  );
});

function openCreateDialog(template?: ProjectExampleTemplate): void {
  createName.value = template?.name ?? '';
  createDescription.value = template?.description ?? '';
  createWorkspacePath.value = '';
  createInstructions.value = template?.instructions ?? '';
  createError.value = '';
  createOpen.value = true;
}

async function pickWorkspace(): Promise<void> {
  if (!props.onPickWorkspaceFolder || pickingWorkspace.value) return;
  pickingWorkspace.value = true;
  createError.value = '';
  try {
    const picked = await props.onPickWorkspaceFolder();
    if (picked && picked.trim().length > 0) {
      createWorkspacePath.value = picked.trim();
    }
  } finally {
    pickingWorkspace.value = false;
  }
}

function onSelectWorkspace(value: string): void {
  if (value === BROWSE_FOLDER_VALUE) {
    void pickWorkspace();
    return;
  }
  createWorkspacePath.value = value;
  createError.value = '';
}

async function submitCreate(): Promise<void> {
  const name = createName.value.trim();
  const workspacePath = createWorkspacePath.value.trim();
  if (!name || !workspacePath || creating.value || pickingWorkspace.value) return;
  creating.value = true;
  createError.value = '';
  try {
    const created = await store.createProject({
      name,
      description: createDescription.value.trim() || undefined,
      workspacePath,
      instructions: createInstructions.value.trim() || undefined,
    });
    createOpen.value = false;
    emit('projectCreated', created);
  } catch (err) {
    createError.value = err instanceof Error ? err.message : String(err);
  } finally {
    creating.value = false;
  }
}

async function handleDelete(project: AppProjectSummary): Promise<void> {
  const ok = await confirm({
    title: t('projects.hub.deleteConfirmTitle', { name: project.name }),
    message: t('projects.hub.deleteConfirmBody'),
    confirmLabel: t('projects.hub.deleteProject'),
    cancelLabel: t('projects.createDialog.cancel'),
    variant: 'danger',
  });
  if (!ok) return;
  await store.deleteProject(project.id);
}

function workspaceLabelOf(workspacePath: string | undefined): string {
  if (!workspacePath) return '';
  const key = workspaceRootKey(workspacePath);
  const matched = localWorkspaces.value.find((ws) => workspaceRootKey(ws.root) === key);
  return matched?.name ?? basename(workspacePath);
}

function updatedLabel(iso: string): string {
  const tr = (key: string, params?: Record<string, unknown>) => (params === undefined ? t(key) : t(key, params));
  return t('projects.hub.updatedAt', { time: formatTime(tr, iso) });
}
</script>

<template>
  <div class="ph-root">
    <div class="ph-inner">
      <header class="ph-head">
        <div class="ph-head-text">
          <h1 class="ph-title">{{ t('projects.hub.title') }}</h1>
          <p class="ph-subtitle">{{ t('projects.hub.subtitle') }}</p>
        </div>
        <Button variant="primary" size="md" @click="openCreateDialog()">
          <Icon name="plus" size="sm" />
          <span>{{ t('projects.hub.newProject') }}</span>
        </Button>
      </header>

      <div v-if="store.projects.length > 0" class="ph-toolbar">
        <div class="ph-search-wrap">
          <Icon name="search" size="sm" class="ph-search-ic" aria-hidden="true" />
          <input
            v-model="search"
            type="text"
            class="ph-search-input"
            :placeholder="t('projects.hub.searchPlaceholder')"
          />
        </div>
      </div>

      <div v-if="!store.listLoading && store.projects.length === 0" class="ph-showcase-empty">
        <ProjectsShowcase @use-example="openCreateDialog($event)" />
      </div>

      <template v-else>
        <TransitionGroup name="ph-grid" tag="div" class="ph-grid">
          <article
            v-for="project in filteredProjects"
            :key="project.id"
            class="ph-card"
            role="button"
            tabindex="0"
            @click="emit('openProject', project)"
            @keydown.enter.prevent="emit('openProject', project)"
            @keydown.space.prevent="emit('openProject', project)"
          >
            <div class="ph-card-top">
              <h2 class="ph-card-name">{{ project.name }}</h2>
              <div class="ph-card-actions" @click.stop>
                <Tooltip :text="t('projects.hub.newChat')">
                  <IconButton
                    size="sm"
                    :label="t('projects.hub.newChat')"
                    @click="emit('newChatInProject', project)"
                  >
                    <Icon name="chat-new" size="sm" />
                  </IconButton>
                </Tooltip>
                <Tooltip :text="t('projects.hub.deleteProject')">
                  <IconButton
                    size="sm"
                    :label="t('projects.hub.deleteProject')"
                    @click="handleDelete(project)"
                  >
                    <Icon name="trash" size="sm" />
                  </IconButton>
                </Tooltip>
              </div>
            </div>

            <p class="ph-card-desc" :class="{ muted: !project.description }">
              {{ project.description || t('projects.hub.noDescription') }}
            </p>

            <div class="ph-card-foot">
              <span v-if="project.workspacePath" class="ph-meta-ws">
                <Icon name="folder-closed" size="sm" class="ph-meta-ws-ic" aria-hidden="true" />
                <span class="ph-meta-ws-name">{{ workspaceLabelOf(project.workspacePath) }}</span>
              </span>
              <span v-if="project.workspacePath" class="ph-meta-sep" aria-hidden="true">·</span>
              <span class="ph-meta-item">{{ t('projects.hub.filesCount', { count: project.files.length }) }}</span>
              <span class="ph-meta-spacer" />
              <span class="ph-meta-time">{{ updatedLabel(project.updatedAt) }}</span>
            </div>
          </article>
        </TransitionGroup>

        <ProjectsShowcase
          v-if="!search.trim() && store.projects.length > 0"
          compact
          @use-example="openCreateDialog($event)"
        />
      </template>
    </div>

    <Dialog :open="createOpen" :title="t('projects.createDialog.title')" size="md" @close="createOpen = false">
      <form class="ph-form" @submit.prevent="submitCreate">
        <Field :label="t('projects.createDialog.nameLabel')">
          <Input
            v-model="createName"
            :placeholder="t('projects.createDialog.namePlaceholder')"
            autofocus
          />
        </Field>

        <Field :label="t('projects.createDialog.workspaceLabel')">
          <Select
            v-if="showWorkspaceSelect"
            :model-value="createWorkspacePath"
            :options="workspaceSelectOptions"
            :placeholder="t('projects.createDialog.workspacePlaceholder')"
            :aria-label="t('projects.createDialog.workspaceLabel')"
            :disabled="pickingWorkspace || creating"
            @update:model-value="onSelectWorkspace"
          />
          <button
            v-else
            type="button"
            class="ph-folder-drop"
            :disabled="pickingWorkspace || creating"
            @click="pickWorkspace"
          >
            <Spinner v-if="pickingWorkspace" size="sm" />
            <Icon v-else name="folder-plus" size="md" />
            <span>{{ t('projects.createDialog.chooseLocalFolder') }}</span>
          </button>
        </Field>

        <Field :label="t('projects.createDialog.descriptionLabel')">
          <Input
            v-model="createDescription"
            :placeholder="t('projects.createDialog.descriptionPlaceholder')"
          />
        </Field>

        <Field :label="t('projects.createDialog.instructionsLabel')">
          <Textarea
            v-model="createInstructions"
            :rows="4"
            :placeholder="t('projects.createDialog.instructionsPlaceholder')"
          />
        </Field>

        <p v-if="createError" class="ph-error" role="alert">{{ createError }}</p>

        <div class="ph-form-foot">
          <Button type="button" variant="secondary" :disabled="creating" @click="createOpen = false">
            {{ t('projects.createDialog.cancel') }}
          </Button>
          <Button type="submit" variant="primary" :disabled="!canSubmitCreate" :loading="creating">
            {{ creating ? t('projects.createDialog.creating') : t('projects.createDialog.create') }}
          </Button>
        </div>
      </form>
    </Dialog>
  </div>
</template>

<style scoped>
.ph-root {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  background: var(--color-bg);
  font-family: var(--font-ui);
}
.ph-inner {
  max-width: 960px;
  margin: 0 auto;
  padding: var(--space-8) var(--space-6) var(--space-12);
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}
.ph-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}
.ph-head-text {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ph-title {
  margin: 0;
  font-size: var(--text-xl, 22px);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  letter-spacing: -0.01em;
}
.ph-subtitle {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}
.ph-toolbar {
  display: flex;
  align-items: center;
}
.ph-search-wrap {
  position: relative;
  width: 100%;
  max-width: 340px;
}
.ph-search-ic {
  position: absolute;
  left: var(--space-3);
  top: 50%;
  transform: translateY(-50%);
  color: var(--color-text-faint);
  pointer-events: none;
}
.ph-search-input {
  width: 100%;
  height: 36px;
  padding: 0 var(--space-3) 0 var(--space-8);
  border-radius: var(--radius-lg);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-text);
  font: 400 var(--text-sm)/1.4 var(--font-ui);
  outline: none;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}
.ph-search-input:focus {
  border-color: var(--color-accent);
  background: var(--color-bg);
}
.ph-showcase-empty {
  padding-top: var(--space-1);
}
.ph-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--space-4);
}
.ph-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-5);
  border-radius: var(--radius-xl);
  background: var(--color-fill-1);
  cursor: pointer;
  outline: none;
  transition: background var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
}
.ph-card:hover {
  background: var(--color-fill-2);
  transform: translateY(-1px);
}
.ph-card:focus-visible {
  box-shadow: var(--p-focus-ring);
}
.ph-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
}
.ph-card-name {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ph-card-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.ph-card:hover .ph-card-actions,
.ph-card:focus-within .ph-card-actions {
  opacity: 1;
}
.ph-card-desc {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 42px;
}
.ph-card-desc.muted {
  color: var(--color-text-faint);
}
.ph-card-foot {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  margin-top: var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.ph-meta-ws {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  max-width: 140px;
}
.ph-meta-ws-ic {
  flex: none;
}
.ph-meta-ws-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ph-meta-spacer {
  flex: 1 1 auto;
}
.ph-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.ph-folder-drop {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  width: 100%;
  height: 72px;
  border: var(--p-hairline) dashed var(--color-line-strong);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  cursor: pointer;
  transition: border-color var(--duration-base) var(--ease-out),
    background var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out);
}
.ph-folder-drop:hover:not(:disabled) {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.ph-folder-drop:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.ph-folder-drop:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}
.ph-error {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-danger);
}
.ph-form-foot {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
.ph-grid-enter-active,
.ph-grid-leave-active {
  transition: opacity var(--duration-base) var(--ease-out), transform var(--duration-base) var(--ease-out);
}
.ph-grid-enter-from,
.ph-grid-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
@media (prefers-reduced-motion: reduce) {
  .ph-card,
  .ph-card-actions,
  .ph-folder-drop,
  .ph-grid-enter-active,
  .ph-grid-leave-active {
    transition: none;
  }
}
</style>
