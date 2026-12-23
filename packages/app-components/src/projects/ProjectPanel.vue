<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  AppProjectDetail,
  AppProjectFile,
  AppProjectOutput,
  AppProjectRole,
} from '@moonshot-ai/app-core/api';
import {
  Button,
  Dialog,
  Field,
  Icon,
  IconButton,
  Input,
  Select,
  Textarea,
  isImeKeyEvent,
} from '@moonshot-ai/app-ui';
import { formatTime, modelsStore, projectsStore } from '@moonshot-ai/app-client/stores';
import { effortLabel, hasDesktopBridge, resolveFilePath } from '@moonshot-ai/app-core/lib';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';

const props = defineProps<{
  projectId: string;
}>();

const emit = defineEmits<{
  previewFile: [file: AppProjectFile];
  previewOutput: [output: AppProjectOutput];
  openHub: [];
  requestCreateRole: [prompt: string];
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

type SubView = 'main' | 'instructions' | 'role';
const subView = ref<SubView>('main');

const editingTitle = ref(false);
const inlineName = ref('');
const titleInputRef = ref<HTMLInputElement | null>(null);
const savingTitle = ref(false);

async function startEditTitle(): Promise<void> {
  if (!project.value) return;
  inlineName.value = project.value.name;
  editingTitle.value = true;
  await nextTick();
  titleInputRef.value?.focus();
  titleInputRef.value?.select();
}

function cancelEditTitle(): void {
  editingTitle.value = false;
}

async function commitEditTitle(): Promise<void> {
  if (!editingTitle.value || savingTitle.value) return;
  const nextName = inlineName.value.trim();
  if (!nextName || nextName === project.value?.name) {
    editingTitle.value = false;
    return;
  }
  savingTitle.value = true;
  try {
    await store.updateProject(props.projectId, { name: nextName });
    editingTitle.value = false;
  } finally {
    savingTitle.value = false;
  }
}

function onTitleKeydown(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    void commitEditTitle();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    cancelEditTitle();
  }
}

const editingDesc = ref(false);
const inlineDesc = ref('');
const descInputRef = ref<HTMLTextAreaElement | null>(null);
const savingDesc = ref(false);

async function startEditDesc(): Promise<void> {
  if (!project.value) return;
  inlineDesc.value = project.value.description;
  editingDesc.value = true;
  await nextTick();
  descInputRef.value?.focus();
}

function cancelEditDesc(): void {
  editingDesc.value = false;
}

async function commitEditDesc(): Promise<void> {
  if (!editingDesc.value || savingDesc.value) return;
  const nextDesc = inlineDesc.value.trim();
  if (nextDesc === (project.value?.description ?? '')) {
    editingDesc.value = false;
    return;
  }
  savingDesc.value = true;
  try {
    await store.updateProject(props.projectId, { description: nextDesc });
    editingDesc.value = false;
  } finally {
    savingDesc.value = false;
  }
}

function onDescKeydown(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void commitEditDesc();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    cancelEditDesc();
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

const dragOver = ref(false);
const dragDepth = ref(0);
const pinningContext = ref(false);
const contextNotice = ref('');
let contextNoticeTimer: ReturnType<typeof setTimeout> | null = null;

function showContextNotice(message: string): void {
  contextNotice.value = message;
  if (contextNoticeTimer !== null) clearTimeout(contextNoticeTimer);
  contextNoticeTimer = setTimeout(() => {
    contextNotice.value = '';
  }, 3200);
}

interface DesktopOpenDialogBridge {
  showOpenDialog?: (opts: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
}

function desktopDialogBridge(): DesktopOpenDialogBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as { kimiDesktop?: DesktopOpenDialogBridge }).kimiDesktop;
}

async function pickNativeFilePaths(opts: { defaultPath?: string; multiple?: boolean }): Promise<string[]> {
  const showOpenDialog = desktopDialogBridge()?.showOpenDialog;
  if (typeof showOpenDialog !== 'function') return [];
  try {
    const result = await showOpenDialog({
      title: t('projects.panel.context.fileInputTitle'),
      ...(opts.defaultPath !== undefined ? { defaultPath: opts.defaultPath } : {}),
      properties: opts.multiple
        ? ['openFile', 'showHiddenFiles', 'multiSelections']
        : ['openFile', 'showHiddenFiles'],
    });
    return result.canceled ? [] : result.filePaths;
  } catch {
    return [];
  }
}

function extractHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\n')) return null;
  if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
  return null;
}

async function ensureFileAccessAndPin(rawPath: string, customName?: string): Promise<boolean> {
  const candidate = rawPath.trim();
  if (!candidate) return false;
  let targetPath = candidate;
  const inspection = await store.checkFileAccess(props.projectId, targetPath);

  if (inspection.status === 'not_found') {
    showContextNotice(t('projects.panel.context.notFoundError', { path: inspection.resolvedPath }));
    return false;
  }

  if (inspection.status === 'outside_workspace') {
    const granted = await confirm({
      title: t('projects.panel.context.accessConfirmTitle'),
      message: t('projects.panel.context.accessConfirmBody', { path: inspection.resolvedPath }),
      confirmLabel: t('projects.panel.context.accessGrantButton'),
      cancelLabel: t('projects.panel.cancel'),
      variant: 'primary',
    });
    if (!granted) return false;
    await store.grantFileAccess(props.projectId, inspection.resolvedPath);
    targetPath = inspection.resolvedPath;
  } else if (inspection.status === 'os_permission_denied') {
    const pick = await confirm({
      title: t('projects.panel.context.osPermissionTitle'),
      message: t('projects.panel.context.osPermissionBody', { path: inspection.resolvedPath }),
      confirmLabel: t('projects.panel.context.osPermissionPickButton'),
      cancelLabel: t('projects.panel.cancel'),
      variant: 'primary',
    });
    if (!pick) return false;
    const picked = await pickNativeFilePaths({ defaultPath: inspection.resolvedPath });
    if (picked.length === 0) return false;
    targetPath = picked[0]!;
    await store.grantFileAccess(props.projectId, targetPath);
  } else {
    targetPath = inspection.resolvedPath;
  }

  await store.addFile(props.projectId, {
    kind: 'file',
    path: targetPath,
    ...(customName !== undefined && customName.trim().length > 0 ? { name: customName.trim() } : {}),
  });
  return true;
}

async function handleDroppedOrPastedTransfer(dt: DataTransfer): Promise<boolean> {
  const files = Array.from(dt.files ?? []);
  if (files.length > 0) {
    pinningContext.value = true;
    try {
      let handledAny = false;
      for (const file of files) {
        const directPath = (file as File & { path?: string }).path || resolveFilePath(file);
        if (directPath) {
          await ensureFileAccessAndPin(directPath);
          handledAny = true;
        } else if (file.type.startsWith('text/') || /\.(md|txt|json|ya?ml|csv|ts|tsx|js|py|rs|go|vue)$/i.test(file.name)) {
          const text = await file.text();
          if (text.trim().length > 0) {
            await store.addFile(props.projectId, {
              kind: 'text',
              name: file.name,
              content: text,
            });
            handledAny = true;
          }
        }
      }
      if (handledAny) return true;
    } finally {
      pinningContext.value = false;
    }
  }

  const uriList = dt.getData('text/uri-list') ?? '';
  const firstUri = uriList
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('#'));
  if (firstUri) {
    const httpUrl = extractHttpUrl(firstUri);
    if (httpUrl) {
      await store.addFile(props.projectId, { kind: 'link', url: httpUrl });
      return true;
    }
    if (firstUri.startsWith('file://')) {
      try {
        const fileUrl = new URL(firstUri);
        const decodedPath = decodeURIComponent(fileUrl.pathname);
        if (decodedPath) {
          await ensureFileAccessAndPin(decodedPath);
          return true;
        }
      } catch {
      }
    }
  }

  const plainText = dt.getData('text/plain') ?? '';
  if (plainText.trim().length > 0) {
    const httpUrl = extractHttpUrl(plainText);
    if (httpUrl) {
      await store.addFile(props.projectId, { kind: 'link', url: httpUrl });
      return true;
    }
    await store.addFile(props.projectId, {
      kind: 'text',
      content: plainText.trim(),
    });
    return true;
  }

  return false;
}

function onDragEnter(): void {
  dragDepth.value += 1;
  dragOver.value = true;
}

function onDragLeave(): void {
  dragDepth.value = Math.max(0, dragDepth.value - 1);
  if (dragDepth.value === 0) dragOver.value = false;
}

function onDropContext(event: DragEvent): void {
  dragDepth.value = 0;
  dragOver.value = false;
  if (!event.dataTransfer) return;
  void handleDroppedOrPastedTransfer(event.dataTransfer);
}

function onPanelPaste(event: ClipboardEvent): void {
  if (
    subView.value !== 'main' ||
    editingTitle.value ||
    editingDesc.value ||
    fileModalOpen.value ||
    linkModalOpen.value ||
    textModalOpen.value
  ) {
    return;
  }
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    return;
  }
  if (!event.clipboardData) return;
  event.preventDefault();
  void handleDroppedOrPastedTransfer(event.clipboardData);
}

const fileModalOpen = ref(false);
const filePathDraft = ref('');
const savingFileModal = ref(false);

async function handleAddFileClick(): Promise<void> {
  if (hasDesktopBridge() && typeof desktopDialogBridge()?.showOpenDialog === 'function') {
    const paths = await pickNativeFilePaths({ multiple: true });
    if (paths.length === 0) return;
    pinningContext.value = true;
    try {
      for (const path of paths) {
        await ensureFileAccessAndPin(path);
      }
    } finally {
      pinningContext.value = false;
    }
    return;
  }
  filePathDraft.value = '';
  fileModalOpen.value = true;
}

async function submitFileModal(): Promise<void> {
  const path = filePathDraft.value.trim();
  if (!path || savingFileModal.value) return;
  savingFileModal.value = true;
  try {
    const ok = await ensureFileAccessAndPin(path);
    if (ok) fileModalOpen.value = false;
  } finally {
    savingFileModal.value = false;
  }
}

const linkModalOpen = ref(false);
const linkUrlDraft = ref('');
const linkNameDraft = ref('');
const savingLinkModal = ref(false);

function openLinkModal(): void {
  linkUrlDraft.value = '';
  linkNameDraft.value = '';
  linkModalOpen.value = true;
}

async function submitLinkModal(): Promise<void> {
  const url = linkUrlDraft.value.trim();
  if (!url || savingLinkModal.value) return;
  savingLinkModal.value = true;
  try {
    await store.addFile(props.projectId, {
      kind: 'link',
      url,
      ...(linkNameDraft.value.trim().length > 0 ? { name: linkNameDraft.value.trim() } : {}),
    });
    linkModalOpen.value = false;
  } finally {
    savingLinkModal.value = false;
  }
}

const textModalOpen = ref(false);
const textNameDraft = ref('');
const textContentDraft = ref('');
const savingTextModal = ref(false);

function openAddTextModal(): void {
  textNameDraft.value = '';
  textContentDraft.value = '';
  textModalOpen.value = true;
}

async function submitTextModal(): Promise<void> {
  const content = textContentDraft.value.trim();
  if (!content || savingTextModal.value) return;
  savingTextModal.value = true;
  try {
    await store.addFile(props.projectId, {
      kind: 'text',
      content,
      ...(textNameDraft.value.trim().length > 0 ? { name: textNameDraft.value.trim() } : {}),
    });
    textModalOpen.value = false;
  } finally {
    savingTextModal.value = false;
  }
}

async function removeContextItem(fileId: string): Promise<void> {
  await store.deleteFile(props.projectId, fileId);
}

function contextIconFor(item: AppProjectFile): string {
  switch (item.kind) {
    case 'link':
      return 'globe';
    case 'text':
      return 'typography';
    case 'file':
    default:
      return 'file-text';
  }
}

function contextKindLabelFor(item: AppProjectFile): string {
  switch (item.kind) {
    case 'link':
      return t('projects.panel.context.kindLink');
    case 'text':
      return t('projects.panel.context.kindText');
    case 'file':
    default:
      return t('projects.panel.context.kindFile');
  }
}

function contextSubtitleFor(item: AppProjectFile): string {
  if (item.kind === 'text') {
    const firstLine = (item.content ?? '').split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? '';
    return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
  }
  return item.path;
}

function formatAddedAt(iso: string): string {
  return t('projects.panel.context.addedAt', {
    time: formatTime((key, params) => t(key, params as never), iso),
  });
}

const roleName = ref('');
const roleDesc = ref('');
const roleModel = ref('');
const roleThinking = ref('');
const rolePrompt = ref('');
const savingRole = ref(false);

const catalogModels = computed(() => modelsStore().models);

const roleModelOptions = computed(() => [
  { value: '', label: t('projects.panel.roles.inheritDefault') },
  ...catalogModels.value.map((m) => ({ value: m.id, label: m.displayName || m.model })),
]);

const roleThinkingOptions = computed(() => [
  { value: '', label: t('projects.panel.roles.inheritDefault') },
  { value: 'low', label: effortLabel('low') },
  { value: 'medium', label: effortLabel('medium') },
  { value: 'high', label: effortLabel('high') },
  { value: 'off', label: effortLabel('off') },
]);

function modelDisplayLabel(modelId: string | undefined): string {
  if (!modelId) return '';
  const found = catalogModels.value.find((m) => m.id === modelId || m.model === modelId);
  return found?.displayName || found?.model || modelId;
}

function handleCreateRoleConversational(): void {
  emit('requestCreateRole', t('projects.panel.roles.createRolePrompt'));
}

function openExistingRoleEditor(role: AppProjectRole): void {
  roleName.value = role.name;
  roleDesc.value = role.description;
  roleModel.value = role.model ?? '';
  roleThinking.value = role.thinking ?? '';
  rolePrompt.value = role.prompt;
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
    @dragenter.prevent="onDragEnter"
    @dragover.prevent
    @dragleave.prevent="onDragLeave"
    @drop.prevent="onDropContext"
  >
    <Transition name="proj-slide" mode="out-in">
      <div v-if="subView === 'main'" key="main" class="pp-pane">
        <header class="pp-head">
          <div class="pp-title-group">
            <input
              v-if="editingTitle"
              ref="titleInputRef"
              v-model="inlineName"
              class="pp-inline-title-input"
              :placeholder="t('projects.panel.namePlaceholder')"
              :disabled="savingTitle"
              @blur="commitEditTitle"
              @keydown="onTitleKeydown"
            />
            <h2
              v-else
              class="pp-title pp-inline-editable"
              role="button"
              tabindex="0"
              :title="t('projects.panel.clickToEditName')"
              @click="startEditTitle"
              @keydown.enter.prevent="startEditTitle"
            >
              {{ project?.name || t('projects.panel.untitled') }}
            </h2>

            <textarea
              v-if="editingDesc"
              ref="descInputRef"
              v-model="inlineDesc"
              class="pp-inline-desc-input"
              rows="2"
              :placeholder="t('projects.panel.descriptionPlaceholder')"
              :disabled="savingDesc"
              @blur="commitEditDesc"
              @keydown="onDescKeydown"
            />
            <p
              v-else
              class="pp-desc pp-inline-editable"
              :class="{ 'is-placeholder': !project?.description }"
              role="button"
              tabindex="0"
              :title="t('projects.panel.clickToEditDescription')"
              @click="startEditDesc"
              @keydown.enter.prevent="startEditDesc"
            >
              {{ project?.description || t('projects.panel.clickToEditDescription') }}
            </p>
          </div>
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
            <h3 class="pp-sec-title">{{ t('projects.panel.context.title') }}</h3>
            <div class="pp-sec-actions">
              <button
                type="button"
                class="pp-sec-action"
                :disabled="pinningContext"
                @click="handleAddFileClick"
              >
                <Icon name="plus" size="sm" />
                <span>{{ t('projects.panel.context.addFile') }}</span>
              </button>
              <button type="button" class="pp-sec-action" @click="openLinkModal">
                <Icon name="link" size="sm" />
                <span>{{ t('projects.panel.context.addLink') }}</span>
              </button>
              <button type="button" class="pp-sec-action" @click="openAddTextModal">
                <span>{{ t('projects.panel.context.addText') }}</span>
              </button>
            </div>
          </div>

          <div v-if="contextNotice" class="pp-paste-notice" role="status">{{ contextNotice }}</div>

          <div class="pp-bookmarks-box" :class="{ active: dragOver }">
            <div v-if="dragOver" class="pp-drop-banner">
              <Icon name="pin" size="sm" />
              <span>{{ t('projects.panel.context.dropActiveHint') }}</span>
            </div>

            <div v-else-if="(project?.files.length ?? 0) === 0" class="pp-bookmarks-empty">
              <Icon name="pin" size="sm" class="pp-bookmarks-empty-ic" aria-hidden="true" />
              <span>{{ t('projects.panel.context.empty') }}</span>
            </div>

            <div v-else class="pp-bookmark-list">
              <div
                v-for="item in project?.files ?? []"
                :key="item.id"
                class="pp-bookmark-row"
                role="button"
                tabindex="0"
                @click="emit('previewFile', item)"
                @keydown.enter.prevent="emit('previewFile', item)"
              >
                <span class="pp-bookmark-ic" aria-hidden="true">
                  <Icon :name="contextIconFor(item)" size="sm" />
                </span>
                <div class="pp-bookmark-main">
                  <div class="pp-bookmark-top">
                    <span class="pp-bookmark-name">{{ item.name }}</span>
                    <span class="pp-pill">{{ contextKindLabelFor(item) }}</span>
                  </div>
                  <div class="pp-bookmark-sub">
                    <span v-if="contextSubtitleFor(item)" class="pp-bookmark-path" :title="contextSubtitleFor(item)">
                      {{ contextSubtitleFor(item) }}
                    </span>
                    <span v-if="contextSubtitleFor(item)" class="pp-bookmark-dot" aria-hidden="true">·</span>
                    <span class="pp-bookmark-time">{{ formatAddedAt(item.createdAt) }}</span>
                  </div>
                </div>
                <IconButton
                  size="sm"
                  class="pp-row-del"
                  :label="t('projects.panel.context.remove')"
                  @click.stop="removeContextItem(item.id)"
                >
                  <Icon name="unpin" size="sm" />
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
            <button type="button" class="pp-sec-action" @click="handleCreateRoleConversational">
              <Icon name="plus" size="sm" />
              <span>{{ t('projects.panel.roles.addRole') }}</span>
            </button>
          </div>
          <template v-else>
            <div class="pp-sec-head">
              <h3 class="pp-sec-title">{{ t('projects.panel.roles.title') }}</h3>
              <button type="button" class="pp-sec-action" @click="handleCreateRoleConversational">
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
                @click="openExistingRoleEditor(role)"
                @keydown.enter.prevent="openExistingRoleEditor(role)"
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
          <Button variant="secondary" @click="subView = 'main'">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button variant="primary" :loading="savingInstructions" @click="saveInstructions">
            {{ savingInstructions ? t('projects.panel.saving') : t('projects.panel.save') }}
          </Button>
        </div>
      </div>

      <div v-else key="role" class="pp-pane pp-subview">
        <header class="pp-sub-head">
          <button type="button" class="pp-back-btn" @click="subView = 'main'">
            <Icon name="chevron-left" size="sm" />
            <span>{{ t('projects.panel.back') }}</span>
          </button>
          <span class="pp-sub-title">{{ roleName }}</span>
        </header>
        <div class="pp-role-form">
          <Field :label="t('projects.panel.roles.nameLabel')">
            <Input v-model="roleName" disabled :placeholder="t('projects.panel.roles.namePlaceholder')" />
          </Field>
          <Field :label="t('projects.panel.roles.descriptionLabel')">
            <Input v-model="roleDesc" :placeholder="t('projects.panel.roles.descriptionPlaceholder')" />
          </Field>
          <div class="pp-field-grid">
            <Field :label="t('projects.panel.roles.modelLabel')">
              <Select
                v-model="roleModel"
                :options="roleModelOptions"
                :aria-label="t('projects.panel.roles.modelLabel')"
              />
            </Field>
            <Field :label="t('projects.panel.roles.thinkingLabel')">
              <Select
                v-model="roleThinking"
                :options="roleThinkingOptions"
                :aria-label="t('projects.panel.roles.thinkingLabel')"
              />
            </Field>
          </div>
          <Field :label="t('projects.panel.roles.promptLabel')">
            <Textarea
              v-model="rolePrompt"
              class="pp-editor-area"
              :rows="10"
              :placeholder="t('projects.panel.roles.promptPlaceholder')"
            />
          </Field>
        </div>
        <div class="pp-sub-foot">
          <span class="pp-row-spacer" />
          <Button variant="secondary" @click="subView = 'main'">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button
            variant="primary"
            :disabled="!roleName.trim() || !rolePrompt.trim() || savingRole"
            :loading="savingRole"
            @click="saveRole"
          >
            {{ savingRole ? t('projects.panel.saving') : t('projects.panel.save') }}
          </Button>
        </div>
      </div>
    </Transition>

    <Dialog :open="fileModalOpen" :title="t('projects.panel.context.fileInputTitle')" @close="fileModalOpen = false">
      <form class="pp-modal-form" @submit.prevent="submitFileModal">
        <Field :label="t('projects.panel.context.filePathLabel')">
          <Input v-model="filePathDraft" :placeholder="t('projects.panel.context.filePathPlaceholder')" autofocus />
        </Field>
        <div class="pp-sub-foot">
          <Button type="button" variant="secondary" @click="fileModalOpen = false">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button type="submit" variant="primary" :disabled="!filePathDraft.trim() || savingFileModal" :loading="savingFileModal">
            {{ t('projects.panel.save') }}
          </Button>
        </div>
      </form>
    </Dialog>

    <Dialog :open="linkModalOpen" :title="t('projects.panel.context.linkModalTitle')" @close="linkModalOpen = false">
      <form class="pp-modal-form" @submit.prevent="submitLinkModal">
        <Field :label="t('projects.panel.context.linkUrlLabel')">
          <Input v-model="linkUrlDraft" :placeholder="t('projects.panel.context.linkUrlPlaceholder')" autofocus />
        </Field>
        <Field :label="t('projects.panel.context.linkNameLabel')">
          <Input v-model="linkNameDraft" :placeholder="t('projects.panel.context.linkNamePlaceholder')" />
        </Field>
        <div class="pp-sub-foot">
          <Button type="button" variant="secondary" @click="linkModalOpen = false">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button type="submit" variant="primary" :disabled="!linkUrlDraft.trim() || savingLinkModal" :loading="savingLinkModal">
            {{ t('projects.panel.save') }}
          </Button>
        </div>
      </form>
    </Dialog>

    <Dialog :open="textModalOpen" :title="t('projects.panel.context.textModalTitle')" @close="textModalOpen = false">
      <form class="pp-modal-form" @submit.prevent="submitTextModal">
        <Field :label="t('projects.panel.context.textNameLabel')">
          <Input v-model="textNameDraft" :placeholder="t('projects.panel.context.textNamePlaceholder')" autofocus />
        </Field>
        <Field :label="t('projects.panel.context.textContentLabel')">
          <Textarea v-model="textContentDraft" class="pp-editor-area" :rows="8" :placeholder="t('projects.panel.context.textContentPlaceholder')" />
        </Field>
        <div class="pp-sub-foot">
          <Button type="button" variant="secondary" @click="textModalOpen = false">
            {{ t('projects.panel.cancel') }}
          </Button>
          <Button type="submit" variant="primary" :disabled="!textContentDraft.trim() || savingTextModal" :loading="savingTextModal">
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
.pp-pane {
  padding: var(--space-5) var(--space-5) var(--space-8);
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}
.pp-title-group {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pp-inline-editable {
  margin: 0 -6px;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  cursor: text;
  transition: background var(--duration-fast) var(--ease-out);
}
.pp-inline-editable:hover {
  background: var(--color-fill-1);
}
.pp-inline-editable:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.pp-title {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  line-height: 1.4;
}
.pp-desc {
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  line-height: 1.5;
  white-space: pre-wrap;
}
.pp-desc.is-placeholder {
  color: var(--color-text-faint);
}
.pp-inline-title-input {
  width: 100%;
  margin: 0 -6px;
  padding: 2px 6px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text-strong);
  font: var(--weight-semibold) var(--text-base)/1.4 var(--font-ui);
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.pp-inline-desc-input {
  width: 100%;
  margin: 0 -6px;
  padding: 4px 6px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  color: var(--color-text);
  font: var(--weight-regular) var(--text-sm)/1.5 var(--font-ui);
  resize: vertical;
  outline: none;
  box-shadow: var(--p-focus-ring);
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
  gap: var(--space-1);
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
.pp-muted-text {
  font-size: var(--text-sm);
  color: var(--color-text-faint);
  line-height: 1.5;
}
.pp-bookmarks-box {
  border-radius: var(--radius-lg);
  background: var(--color-fill-1);
  padding: var(--space-1-5);
  transition: background var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}
.pp-bookmarks-box.active {
  background: var(--color-accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--color-accent);
}
.pp-drop-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-3);
  color: var(--color-accent);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}
.pp-bookmarks-empty {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-2-5) var(--space-2);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 1.5;
}
.pp-bookmarks-empty-ic {
  flex: none;
  margin-top: 2px;
}
.pp-bookmark-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pp-bookmark-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}
.pp-bookmark-row:hover {
  background: var(--color-fill-2);
}
.pp-bookmark-ic {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-accent);
}
.pp-bookmark-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pp-bookmark-top {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
}
.pp-bookmark-name {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-bookmark-sub {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
  font-size: var(--text-2xs);
  color: var(--color-text-faint);
}
.pp-bookmark-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.pp-bookmark-dot {
  flex: none;
}
.pp-bookmark-time {
  flex: none;
  font-variant-numeric: tabular-nums;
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
  padding: var(--space-2);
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
  flex: none;
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.pp-row:hover .pp-row-del,
.pp-row:focus-within .pp-row-del,
.pp-bookmark-row:hover .pp-row-del,
.pp-bookmark-row:focus-within .pp-row-del {
  opacity: 1;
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
.pp-role-form,
.pp-modal-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.pp-field-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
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
  .pp-bookmark-row,
  .pp-row-del {
    transition: none;
  }
}
</style>
