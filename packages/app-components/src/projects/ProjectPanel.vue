<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  AppProjectDetail,
  AppProjectFile,
  AppProjectMemoryEntry,
  AppProjectOutput,
  AppProjectRole,
} from '@moonshot-ai/app-core/api';
import { Button, Dialog, Icon, IconButton, Input, Textarea, Tooltip } from '@moonshot-ai/app-ui';
import { modelsStore, projectsStore } from '@moonshot-ai/app-client/stores';
import { effortLabel } from '@moonshot-ai/app-core/lib';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';

const props = defineProps<{
  projectId: string;
}>();

const emit = defineEmits<{
  previewFile: [file: AppProjectFile];
  previewOutput: [output: AppProjectOutput];
  openHub: [];
  newChat: [];
}>();

const { t } = useI18n();
const store = projectsStore();
const { confirm } = useConfirmDialog();

const project = computed<AppProjectDetail | undefined>(() => store.detailById[props.projectId]);

watch(
  () => props.projectId,
  (id) => {
    if (id) void store.loadProject(id);
  },
  { immediate: true },
);

type SubView = 'main' | 'instructions' | 'memory' | 'role';
const subView = ref<SubView>('main');

const editingMeta = ref(false);
const metaName = ref('');
const metaDesc = ref('');
const savingMeta = ref(false);

function startEditMeta(): void {
  if (!project.value) return;
  metaName.value = project.value.name;
  metaDesc.value = project.value.description;
  editingMeta.value = true;
}

async function saveMeta(): Promise<void> {
  const name = metaName.value.trim();
  if (!name || savingMeta.value) return;
  savingMeta.value = true;
  try {
    await store.updateProject(props.projectId, {
      name,
      description: metaDesc.value.trim(),
    });
    editingMeta.value = false;
  } finally {
    savingMeta.value = false;
  }
}

const instructionsDraft = ref('');
const savingInstructions = ref(false);

function openInstructionsEditor(): void {
  instructionsDraft.value = project.value?.instructions ?? '';
  subView.value = 'instructions';
}

async function saveInstructions(): Promise<void> {
  if (savingInstructions.value) return;
  savingInstructions.value = true;
  try {
    await store.updateInstructions(props.projectId, instructionsDraft.value);
    subView.value = 'main';
  } finally {
    savingInstructions.value = false;
  }
}

const activeMemoryFile = ref('');
const activeMemoryIsIndex = ref(false);
const activeMemoryIsNew = ref(false);
const memoryContentDraft = ref('');
const memoryLoading = ref(false);
const savingMemory = ref(false);

async function openMemoryEditor(entry: AppProjectMemoryEntry): Promise<void> {
  activeMemoryFile.value = entry.file;
  activeMemoryIsIndex.value = entry.isIndex;
  activeMemoryIsNew.value = false;
  memoryContentDraft.value = entry.content ?? '';
  subView.value = 'memory';
  memoryLoading.value = true;
  try {
    const detail = await store.readMemory(props.projectId, entry.file);
    memoryContentDraft.value = detail.content;
  } finally {
    memoryLoading.value = false;
  }
}

function openNewMemoryNote(): void {
  activeMemoryFile.value = '';
  activeMemoryIsIndex.value = false;
  activeMemoryIsNew.value = true;
  memoryContentDraft.value = '';
  subView.value = 'memory';
}

async function saveMemory(): Promise<void> {
  const rawName = activeMemoryFile.value.trim();
  if (!rawName || savingMemory.value) return;
  const file = rawName.endsWith('.md') ? rawName : `${rawName}.md`;
  savingMemory.value = true;
  try {
    await store.writeMemory(props.projectId, file, memoryContentDraft.value);
    subView.value = 'main';
  } finally {
    savingMemory.value = false;
  }
}

async function deleteMemoryEntry(file: string): Promise<void> {
  const ok = await confirm({
    title: t('projects.panel.memory.deleteTopic'),
    message: t('projects.panel.memory.deleteConfirm', { file }),
    confirmLabel: t('projects.panel.memory.deleteTopic'),
    cancelLabel: t('projects.panel.cancel'),
    variant: 'danger',
  });
  if (!ok) return;
  await store.deleteMemory(props.projectId, file);
  if (subView.value === 'memory' && activeMemoryFile.value === file) {
    subView.value = 'main';
  }
}

const fileInputRef = ref<HTMLInputElement | null>(null);
const dragOver = ref(false);
const uploading = ref(false);
const pasteNotice = ref('');
let pasteNoticeTimer: ReturnType<typeof setTimeout> | null = null;

function showPasteNotice(name: string): void {
  pasteNotice.value = t('projects.panel.files.pasteSuccess', { name });
  if (pasteNoticeTimer !== null) clearTimeout(pasteNoticeTimer);
  pasteNoticeTimer = setTimeout(() => {
    pasteNotice.value = '';
  }, 2800);
}

async function uploadBlobFiles(fileList: Iterable<File>): Promise<void> {
  const files = Array.from(fileList);
  if (files.length === 0) return;
  uploading.value = true;
  try {
    for (const file of files) {
      const saved = await store.uploadFile(props.projectId, { file, name: file.name });
      showPasteNotice(saved.name);
    }
  } finally {
    uploading.value = false;
  }
}

function onFileInputChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    void uploadBlobFiles(input.files);
    input.value = '';
  }
}

function onDropFiles(event: DragEvent): void {
  dragOver.value = false;
  const files = event.dataTransfer?.files;
  if (files && files.length > 0) {
    void uploadBlobFiles(files);
  }
}

function onPanelPaste(event: ClipboardEvent): void {
  if (subView.value !== 'main' || editingMeta.value || textModalOpen.value || linkModalOpen.value) return;
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    return;
  }
  const items = event.clipboardData?.files;
  if (items && items.length > 0) {
    event.preventDefault();
    void uploadBlobFiles(items);
    return;
  }
  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (text.trim().length >= 64) {
    event.preventDefault();
    const stamp = new Date().toISOString().slice(11, 19).replaceAll(':', '');
    const name = `pasted-${stamp}.txt`;
    void store.addFile(props.projectId, { kind: 'uploaded', name, content: text }).then((saved) => {
      showPasteNotice(saved.name);
    });
  }
}

const textModalOpen = ref(false);
const textName = ref('');
const textContent = ref('');
const savingTextFile = ref(false);

function openAddTextModal(): void {
  textName.value = '';
  textContent.value = '';
  textModalOpen.value = true;
}

async function submitTextFile(): Promise<void> {
  const name = textName.value.trim();
  if (!name || savingTextFile.value) return;
  savingTextFile.value = true;
  try {
    await store.addFile(props.projectId, {
      kind: 'uploaded',
      name,
      content: textContent.value,
    });
    textModalOpen.value = false;
  } finally {
    savingTextFile.value = false;
  }
}

const linkModalOpen = ref(false);
const linkPath = ref('');
const linkNote = ref('');
const savingLinkFile = ref(false);

function openLinkModal(): void {
  linkPath.value = '';
  linkNote.value = '';
  linkModalOpen.value = true;
}

async function submitLinkFile(): Promise<void> {
  const path = linkPath.value.trim();
  if (!path || savingLinkFile.value) return;
  savingLinkFile.value = true;
  try {
    await store.addFile(props.projectId, {
      kind: 'workspace',
      path,
      note: linkNote.value.trim() || undefined,
    });
    linkModalOpen.value = false;
  } finally {
    savingLinkFile.value = false;
  }
}

async function removeProjectFile(fileId: string): Promise<void> {
  await store.deleteFile(props.projectId, fileId);
}

const roleName = ref('');
const roleIsNew = ref(true);
const roleDesc = ref('');
const roleModel = ref('');
const roleThinking = ref('');
const rolePrompt = ref('');
const savingRole = ref(false);

const catalogModels = computed(() => modelsStore().models);

function modelDisplayLabel(modelId: string | undefined): string {
  if (!modelId) return '';
  const found = catalogModels.value.find((m) => m.id === modelId || m.model === modelId);
  return found?.displayName || found?.model || modelId;
}

function openRoleEditor(role?: AppProjectRole): void {
  if (role) {
    roleName.value = role.name;
    roleIsNew.value = false;
    roleDesc.value = role.description;
    roleModel.value = role.model ?? '';
    roleThinking.value = role.thinking ?? '';
    rolePrompt.value = role.prompt;
  } else {
    roleName.value = '';
    roleIsNew.value = true;
    roleDesc.value = '';
    roleModel.value = '';
    roleThinking.value = '';
    rolePrompt.value = '';
  }
  subView.value = 'role';
}

async function saveRole(): Promise<void> {
  const name = roleName.value.trim();
  if (!name || !rolePrompt.value.trim() || savingRole.value) return;
  savingRole.value = true;
  try {
    await store.putRole(props.projectId, name, {
      description: roleDesc.value.trim() || name,
      model: roleModel.value || undefined,
      thinking: roleThinking.value || undefined,
      prompt: rolePrompt.value,
    });
    subView.value = 'main';
  } finally {
    savingRole.value = false;
  }
}

async function handleDeleteRole(role: AppProjectRole): Promise<void> {
  const ok = await confirm({
    title: t('projects.panel.roles.deleteRole'),
    message: t('projects.panel.roles.deleteConfirm', { name: role.name }),
    confirmLabel: t('projects.panel.roles.deleteRole'),
    cancelLabel: t('projects.panel.cancel'),
    variant: 'danger',
  });
  if (!ok) return;
  await store.deleteRole(props.projectId, role.name);
  if (subView.value === 'role' && roleName.value === role.name) {
    subView.value = 'main';
  }
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const instructionsPreview = computed(() => {
  const text = project.value?.instructions?.trim() ?? '';
  return text.length > 0 ? text : '';
});
</script>

<template>
  <div
    class="pp-root"
    tabindex="-1"
    @paste="onPanelPaste"
    @dragover.prevent="dragOver = true"
    @dragleave.self="dragOver = false"
    @drop.prevent="onDropFiles"
  >
    <input
      ref="fileInputRef"
      type="file"
      multiple
      class="pp-hidden-input"
      @change="onFileInputChange"
    />

    <Transition name="proj-slide" mode="out-in">
      <div v-if="subView === 'main'" key="main" class="pp-pane">
        <header class="pp-head">
          <div v-if="!editingMeta" class="pp-head-row">
            <div class="pp-title-group">
              <h2 class="pp-title">{{ project?.name || t('projects.panel.untitled') }}</h2>
              <p v-if="project?.description" class="pp-desc">{{ project.description }}</p>
            </div>
            <div class="pp-head-actions">
              <Tooltip :text="t('projects.panel.editMeta')">
                <IconButton size="sm" :label="t('projects.panel.editMeta')" @click="startEditMeta">
                  <Icon name="pencil" size="sm" />
                </IconButton>
              </Tooltip>
              <Tooltip :text="t('projects.panel.newChat')">
                <IconButton size="sm" :label="t('projects.panel.newChat')" @click="emit('newChat')">
                  <Icon name="chat-new" size="sm" />
                </IconButton>
              </Tooltip>
              <Tooltip :text="t('projects.panel.openInHub')">
                <IconButton size="sm" :label="t('projects.panel.openInHub')" @click="emit('openHub')">
                  <Icon name="folder-tree" size="sm" />
                </IconButton>
              </Tooltip>
            </div>
          </div>

          <form v-else class="pp-meta-form" @submit.prevent="saveMeta">
            <Input v-model="metaName" :placeholder="t('projects.panel.namePlaceholder')" autofocus />
            <Input v-model="metaDesc" :placeholder="t('projects.panel.descriptionPlaceholder')" />
            <div class="pp-meta-btns">
              <Button type="button" variant="secondary" size="xs" @click="editingMeta = false">
                {{ t('projects.panel.cancel') }}
              </Button>
              <Button type="submit" variant="primary" size="xs" :disabled="!metaName.trim() || savingMeta" :loading="savingMeta">
                {{ t('projects.panel.save') }}
              </Button>
            </div>
          </form>
        </header>

        <section class="pp-section">
          <div class="pp-sec-head">
            <h3 class="pp-sec-title">{{ t('projects.panel.instructions.title') }}</h3>
            <button type="button" class="pp-sec-action" @click="openInstructionsEditor">
              {{ t('projects.panel.instructions.edit') }}
            </button>
          </div>
          <button type="button" class="pp-instr-card" @click="openInstructionsEditor">
            <span v-if="instructionsPreview" class="pp-instr-text">{{ instructionsPreview }}</span>
            <span v-else class="pp-muted-text">{{ t('projects.panel.instructions.empty') }}</span>
          </button>
        </section>

        <section class="pp-section">
          <div class="pp-sec-head">
            <h3 class="pp-sec-title">{{ t('projects.panel.memory.title') }}</h3>
            <button type="button" class="pp-sec-action" @click="openNewMemoryNote">
              <Icon name="plus" size="sm" />
              <span>{{ t('projects.panel.memory.addTopic') }}</span>
            </button>
          </div>
          <div v-if="(project?.memory.length ?? 0) === 0" class="pp-empty-row">
            {{ t('projects.panel.memory.empty') }}
          </div>
          <div v-else class="pp-list">
            <div
              v-for="entry in project?.memory ?? []"
              :key="entry.file"
              class="pp-row"
              role="button"
              tabindex="0"
              @click="openMemoryEditor(entry)"
              @keydown.enter.prevent="openMemoryEditor(entry)"
            >
              <Icon name="file-text" size="sm" class="pp-row-ic" aria-hidden="true" />
              <span class="pp-row-name">{{ entry.file }}</span>
              <span v-if="entry.isIndex" class="pp-pill">{{ t('projects.panel.memory.indexBadge') }}</span>
              <span class="pp-row-spacer" />
              <span class="pp-row-meta">{{ formatBytes(entry.size) }}</span>
              <IconButton
                v-if="!entry.isIndex"
                size="sm"
                class="pp-row-del"
                :label="t('projects.panel.memory.deleteTopic')"
                @click.stop="deleteMemoryEntry(entry.file)"
              >
                <Icon name="trash" size="sm" />
              </IconButton>
            </div>
          </div>
        </section>

        <section class="pp-section">
          <div class="pp-sec-head">
            <h3 class="pp-sec-title">{{ t('projects.panel.files.title') }}</h3>
            <div class="pp-sec-actions">
              <button type="button" class="pp-sec-action" :disabled="uploading" @click="fileInputRef?.click()">
                <Icon name="plus" size="sm" />
                <span>{{ t('projects.panel.files.upload') }}</span>
              </button>
              <button type="button" class="pp-sec-action" @click="openAddTextModal">
                <span>{{ t('projects.panel.files.addText') }}</span>
              </button>
              <button type="button" class="pp-sec-action" @click="openLinkModal">
                <Icon name="link" size="sm" />
                <span>{{ t('projects.panel.files.linkWorkspace') }}</span>
              </button>
            </div>
          </div>

          <div v-if="pasteNotice" class="pp-paste-notice" role="status">{{ pasteNotice }}</div>

          <div class="pp-drop-area" :class="{ active: dragOver }">
            <div v-if="(project?.files.length ?? 0) === 0" class="pp-empty-row">
              {{ t('projects.panel.files.empty') }}
            </div>
            <div v-else class="pp-list">
              <div
                v-for="file in project?.files ?? []"
                :key="file.id"
                class="pp-row"
                role="button"
                tabindex="0"
                @click="emit('previewFile', file)"
                @keydown.enter.prevent="emit('previewFile', file)"
              >
                <Icon :name="file.kind === 'workspace' ? 'link' : 'file-text'" size="sm" class="pp-row-ic" aria-hidden="true" />
                <span class="pp-row-name">{{ file.name }}</span>
                <span class="pp-pill">{{ file.kind === 'workspace' ? t('projects.panel.files.workspaceKind') : t('projects.panel.files.uploadedKind') }}</span>
                <span class="pp-row-spacer" />
                <span v-if="file.size !== undefined" class="pp-row-meta">{{ formatBytes(file.size) }}</span>
                <IconButton
                  size="sm"
                  class="pp-row-del"
                  :label="t('projects.panel.files.remove')"
                  @click.stop="removeProjectFile(file.id)"
                >
                  <Icon name="trash" size="sm" />
                </IconButton>
              </div>
            </div>
          </div>
        </section>

        <section v-if="(project?.outputs.length ?? 0) > 0" class="pp-section">
          <div class="pp-sec-head">
            <h3 class="pp-sec-title">{{ t('projects.panel.files.outputsTitle') }}</h3>
          </div>
          <div class="pp-list">
            <div
              v-for="output in project?.outputs ?? []"
              :key="output.id"
              class="pp-row"
              role="button"
              tabindex="0"
              @click="emit('previewOutput', output)"
              @keydown.enter.prevent="emit('previewOutput', output)"
            >
              <Icon name="file-text" size="sm" class="pp-row-ic" aria-hidden="true" />
              <span class="pp-row-name">{{ output.name }}</span>
              <span class="pp-row-spacer" />
              <span class="pp-row-meta">{{ formatBytes(output.size) }}</span>
            </div>
          </div>
        </section>

        <section class="pp-section pp-roles-section">
          <div v-if="(project?.roles.length ?? 0) === 0" class="pp-roles-collapsed">
            <span class="pp-roles-collapsed-label">{{ t('projects.panel.roles.emptyRow') }}</span>
            <button type="button" class="pp-sec-action" @click="openRoleEditor()">
              <Icon name="plus" size="sm" />
              <span>{{ t('projects.panel.roles.addRole') }}</span>
            </button>
          </div>
          <template v-else>
            <div class="pp-sec-head">
              <h3 class="pp-sec-title">{{ t('projects.panel.roles.title') }}</h3>
              <button type="button" class="pp-sec-action" @click="openRoleEditor()">
                <Icon name="plus" size="sm" />
                <span>{{ t('projects.panel.roles.addRole') }}</span>
              </button>
            </div>
            <div class="pp-list">
              <div
                v-for="role in project?.roles ?? []"
                :key="role.name"
                class="pp-row"
                role="button"
                tabindex="0"
                @click="openRoleEditor(role)"
                @keydown.enter.prevent="openRoleEditor(role)"
              >
                <Icon name="robot" size="sm" class="pp-row-ic" aria-hidden="true" />
                <div class="pp-role-text">
                  <span class="pp-row-name">{{ role.name }}</span>
                  <span v-if="role.description" class="pp-role-desc">{{ role.description }}</span>
                </div>
                <span class="pp-row-spacer" />
                <span v-if="role.model" class="pp-row-meta">{{ modelDisplayLabel(role.model) }}</span>
                <IconButton
                  size="sm"
                  class="pp-row-del"
                  :label="t('projects.panel.roles.deleteRole')"
                  @click.stop="handleDeleteRole(role)"
                >
                  <Icon name="trash" size="sm" />
                </IconButton>
              </div>
            </div>
          </template>
        </section>
      </div>

      <div v-else-if="subView === 'instructions'" key="instructions" class="pp-pane pp-subview">
        <header class="pp-sub-head">
          <button type="button" class="pp-back-btn" @click="subView = 'main'">
            <Icon name="chevron-left" size="sm" />
            <span>{{ t('projects.panel.back') }}</span>
          </button>
          <span class="pp-sub-title">{{ t('projects.panel.instructions.title') }}</span>
          <span class="pp-sub-count">{{ t('projects.panel.instructions.chars', { count: instructionsDraft.length }) }}</span>
        </header>
        <Textarea
          v-model="instructionsDraft"
          class="pp-editor-area"
          :rows="16"
          :placeholder="t('projects.panel.instructions.placeholder')"
        />
        <div class="pp-sub-foot">
          <Button variant="secondary" size="sm" @click="subView = 'main'">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button variant="primary" size="sm" :loading="savingInstructions" @click="saveInstructions">
            {{ savingInstructions ? t('projects.panel.saving') : t('projects.panel.save') }}
          </Button>
        </div>
      </div>

      <div v-else-if="subView === 'memory'" key="memory" class="pp-pane pp-subview">
        <header class="pp-sub-head">
          <button type="button" class="pp-back-btn" @click="subView = 'main'">
            <Icon name="chevron-left" size="sm" />
            <span>{{ t('projects.panel.back') }}</span>
          </button>
          <span class="pp-sub-title">{{ activeMemoryIsNew ? t('projects.panel.memory.addTopic') : activeMemoryFile }}</span>
        </header>
        <Input
          v-if="activeMemoryIsNew"
          v-model="activeMemoryFile"
          :placeholder="t('projects.panel.memory.topicNamePlaceholder')"
          autofocus
        />
        <Textarea
          v-model="memoryContentDraft"
          class="pp-editor-area"
          :rows="16"
          :disabled="memoryLoading"
          :placeholder="t('projects.panel.memory.contentPlaceholder')"
        />
        <div class="pp-sub-foot">
          <span v-if="activeMemoryIsIndex" class="pp-protected-hint">{{ t('projects.panel.memory.protectedHint') }}</span>
          <span class="pp-row-spacer" />
          <Button variant="secondary" size="sm" @click="subView = 'main'">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button
            variant="primary"
            size="sm"
            :disabled="!activeMemoryFile.trim() || savingMemory"
            :loading="savingMemory"
            @click="saveMemory"
          >
            {{ savingMemory ? t('projects.panel.saving') : t('projects.panel.save') }}
          </Button>
        </div>
      </div>

      <div v-else key="role" class="pp-pane pp-subview">
        <header class="pp-sub-head">
          <button type="button" class="pp-back-btn" @click="subView = 'main'">
            <Icon name="chevron-left" size="sm" />
            <span>{{ t('projects.panel.back') }}</span>
          </button>
          <span class="pp-sub-title">{{ roleIsNew ? t('projects.panel.roles.addRole') : roleName }}</span>
        </header>
        <div class="pp-role-form">
          <label class="pp-field">
            <span class="pp-field-label">{{ t('projects.panel.roles.nameLabel') }}</span>
            <Input v-model="roleName" :disabled="!roleIsNew" :placeholder="t('projects.panel.roles.namePlaceholder')" />
          </label>
          <label class="pp-field">
            <span class="pp-field-label">{{ t('projects.panel.roles.descriptionLabel') }}</span>
            <Input v-model="roleDesc" :placeholder="t('projects.panel.roles.descriptionPlaceholder')" />
          </label>
          <div class="pp-field-grid">
            <label class="pp-field">
              <span class="pp-field-label">{{ t('projects.panel.roles.modelLabel') }}</span>
              <select v-model="roleModel" class="pp-select">
                <option value="">{{ t('projects.panel.roles.inheritDefault') }}</option>
                <option v-for="m in catalogModels" :key="m.id" :value="m.id">
                  {{ m.displayName || m.model }}
                </option>
              </select>
            </label>
            <label class="pp-field">
              <span class="pp-field-label">{{ t('projects.panel.roles.thinkingLabel') }}</span>
              <select v-model="roleThinking" class="pp-select">
                <option value="">{{ t('projects.panel.roles.inheritDefault') }}</option>
                <option value="low">{{ effortLabel('low') }}</option>
                <option value="medium">{{ effortLabel('medium') }}</option>
                <option value="high">{{ effortLabel('high') }}</option>
                <option value="off">{{ effortLabel('off') }}</option>
              </select>
            </label>
          </div>
          <label class="pp-field">
            <span class="pp-field-label">{{ t('projects.panel.roles.promptLabel') }}</span>
            <Textarea
              v-model="rolePrompt"
              class="pp-editor-area"
              :rows="10"
              :placeholder="t('projects.panel.roles.promptPlaceholder')"
            />
          </label>
        </div>
        <div class="pp-sub-foot">
          <span class="pp-row-spacer" />
          <Button variant="secondary" size="sm" @click="subView = 'main'">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button
            variant="primary"
            size="sm"
            :disabled="!roleName.trim() || !rolePrompt.trim() || savingRole"
            :loading="savingRole"
            @click="saveRole"
          >
            {{ savingRole ? t('projects.panel.saving') : t('projects.panel.save') }}
          </Button>
        </div>
      </div>
    </Transition>

    <Dialog :open="textModalOpen" :title="t('projects.panel.files.textModalTitle')" @close="textModalOpen = false">
      <form class="pp-modal-form" @submit.prevent="submitTextFile">
        <label class="pp-field">
          <span class="pp-field-label">{{ t('projects.panel.files.textNameLabel') }}</span>
          <Input v-model="textName" :placeholder="t('projects.panel.files.textNamePlaceholder')" autofocus />
        </label>
        <label class="pp-field">
          <span class="pp-field-label">{{ t('projects.panel.files.textContentLabel') }}</span>
          <Textarea v-model="textContent" class="pp-editor-area" :rows="8" :placeholder="t('projects.panel.files.textContentPlaceholder')" />
        </label>
        <div class="pp-sub-foot">
          <Button type="button" variant="secondary" size="sm" @click="textModalOpen = false">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button type="submit" variant="primary" size="sm" :disabled="!textName.trim() || savingTextFile" :loading="savingTextFile">
            {{ t('projects.panel.save') }}
          </Button>
        </div>
      </form>
    </Dialog>

    <Dialog :open="linkModalOpen" :title="t('projects.panel.files.linkModalTitle')" @close="linkModalOpen = false">
      <form class="pp-modal-form" @submit.prevent="submitLinkFile">
        <label class="pp-field">
          <span class="pp-field-label">{{ t('projects.panel.files.linkPathLabel') }}</span>
          <Input v-model="linkPath" :placeholder="t('projects.panel.files.linkPathPlaceholder')" autofocus />
        </label>
        <label class="pp-field">
          <span class="pp-field-label">{{ t('projects.panel.files.linkNoteLabel') }}</span>
          <Input v-model="linkNote" :placeholder="t('projects.panel.files.linkNotePlaceholder')" />
        </label>
        <div class="pp-sub-foot">
          <Button type="button" variant="secondary" size="sm" @click="linkModalOpen = false">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button type="submit" variant="primary" size="sm" :disabled="!linkPath.trim() || savingLinkFile" :loading="savingLinkFile">
            {{ t('projects.panel.save') }}
          </Button>
        </div>
      </form>
    </Dialog>
  </div>
</template>

<style scoped>
.pp-root {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  outline: none;
  font-family: var(--font-ui);
}
.pp-hidden-input {
  display: none;
}
.pp-pane {
  padding: var(--space-5) var(--space-5) var(--space-8);
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}
.pp-head-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}
.pp-title-group {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pp-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  line-height: 1.4;
}
.pp-desc {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  line-height: 1.5;
}
.pp-head-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  flex: none;
}
.pp-meta-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.pp-meta-btns {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
.pp-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.pp-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.pp-sec-title {
  margin: 0;
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  color: var(--color-text-muted);
}
.pp-sec-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}
.pp-sec-action {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  border: none;
  background: transparent;
  padding: var(--space-05) var(--space-1-5);
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font: var(--weight-medium) var(--text-xs)/1.4 var(--font-ui);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.pp-sec-action:hover {
  background: var(--color-fill-2);
  color: var(--color-text);
}
.pp-instr-card {
  width: 100%;
  text-align: left;
  border: none;
  border-radius: var(--radius-lg);
  background: var(--color-fill-1);
  padding: var(--space-3);
  cursor: pointer;
  font-family: var(--font-ui);
  transition: background var(--duration-fast) var(--ease-out);
}
.pp-instr-card:hover {
  background: var(--color-fill-2);
}
.pp-instr-text {
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  font-size: var(--text-sm);
  color: var(--color-text);
  line-height: 1.5;
}
.pp-muted-text,
.pp-empty-row {
  font-size: var(--text-sm);
  color: var(--color-text-faint);
  line-height: 1.5;
}
.pp-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pp-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}
.pp-row:hover {
  background: var(--color-fill-1);
}
.pp-row-ic {
  color: var(--color-text-faint);
  flex: none;
}
.pp-row-name {
  font-size: var(--text-sm);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-role-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.pp-role-desc {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-pill {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  color: var(--color-text-muted);
  font-size: var(--text-2xs);
  line-height: 1.6;
}
.pp-row-spacer {
  flex: 1 1 auto;
}
.pp-row-meta {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.pp-row-del {
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.pp-row:hover .pp-row-del,
.pp-row:focus-within .pp-row-del {
  opacity: 1;
}
.pp-drop-area {
  border-radius: var(--radius-lg);
  transition: background var(--duration-fast) var(--ease-out);
}
.pp-drop-area.active {
  background: var(--color-accent-soft);
  padding: var(--space-2);
}
.pp-paste-notice {
  padding: var(--space-1-5) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: var(--text-xs);
}
.pp-roles-section {
  padding-top: var(--space-2);
  border-top: var(--p-hairline) solid var(--color-line);
}
.pp-roles-collapsed {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.pp-roles-collapsed-label {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.pp-sub-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.pp-back-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  border: none;
  background: transparent;
  padding: var(--space-1) var(--space-1-5);
  margin-left: calc(var(--space-1-5) * -1);
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font: var(--weight-medium) var(--text-xs)/1.4 var(--font-ui);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.pp-back-btn:hover {
  background: var(--color-fill-2);
  color: var(--color-text);
}
.pp-sub-title {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
}
.pp-sub-count {
  margin-left: auto;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.pp-editor-area :deep(textarea) {
  font-family: var(--font-ui);
  line-height: 1.6;
}
.pp-sub-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}
.pp-protected-hint {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}
.pp-role-form,
.pp-modal-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.pp-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pp-field-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
}
.pp-field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
}
.pp-select {
  height: 34px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  color: var(--color-text);
  font: 400 var(--text-sm)/1.4 var(--font-ui);
}
.proj-slide-enter-active,
.proj-slide-leave-active {
  transition: opacity var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
}
.proj-slide-enter-from {
  opacity: 0;
  transform: translateX(8px);
}
.proj-slide-leave-to {
  opacity: 0;
  transform: translateX(-8px);
}
@media (prefers-reduced-motion: reduce) {
  .proj-slide-enter-active,
  .proj-slide-leave-active,
  .pp-row,
  .pp-row-del {
    transition: none;
  }
}
</style>
