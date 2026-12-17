<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Spinner, Switch, Tooltip } from '@moonshot-ai/app-ui';
import type { AppSkillEntry, AppSkillFileContent, AppSkillFileEntry } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard, isMacosDesktop, isWindowsDesktop } from '@moonshot-ai/app-core/lib';
import { toast } from '@moonshot-ai/app-client/client';
import { useWorkspaceViews } from '@moonshot-ai/app-client/composables';
import { RevealInFolderKey } from '@moonshot-ai/app-client/contracts';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import { Markdown } from '@moonshot-ai/app-markdown';
import HighlightedCode from '../../HighlightedCode.vue';
import { showFileContextMenu } from '../../chat/fileContextMenu';
import { shortenHomePath } from '../../worktree/sessionDirectoryDisplay';
import ExtensionIcon from '../ExtensionIcon.vue';
import ExtensionRowMenu, { type ExtensionRowMenuItem } from '../ExtensionRowMenu.vue';
import { flattenSkillFileTree, isMarkdownFile, skillFileName } from './skillFileTree';
import {
  normalizeLocalPath,
  resolveSkillMarkdownLink,
  skillDirectoryOf,
  type SkillMarkdownLink,
} from './skillMarkdownLinks';
import '../extensionsRow.css';

const props = withDefaults(defineProps<{
  skill: AppSkillEntry;
  projectName?: string;
  busy?: boolean;
  listFiles: (entry: AppSkillEntry) => Promise<AppSkillFileEntry[]>;
  readFile: (entry: AppSkillEntry, file: string) => Promise<AppSkillFileContent>;
}>(), {
  projectName: undefined,
  busy: false,
});

const emit = defineEmits<{
  toggle: [enabled: boolean];
  delete: [];
}>();

const { t } = useI18n();

const sourceTag = computed(() => {
  const skill = props.skill;
  if (skill.source === 'builtin') return t('extensions.skills.builtin');
  if (skill.source === 'plugin') return t('extensions.skills.fromPlugin', { name: skill.plugin?.name ?? '' });
  if (skill.scope === 'project') return props.projectName ?? skill.projectDir ?? t('extensions.skills.deleteScopeProjectUnknown');
  return t('settings.plugins.custom');
});

const scopeText = computed(() => {
  const skill = props.skill;
  if (skill.source === 'builtin') return t('extensions.skills.scopeBuiltin');
  if (skill.source === 'plugin') return t('extensions.skills.followPlugin', { name: skill.plugin?.name ?? '' });
  if (skill.scope === 'project') {
    return t('extensions.skills.scopeProject', { name: props.projectName ?? skill.projectDir ?? '' });
  }
  return t('extensions.skills.scopeGlobal');
});

const displayPath = computed(() => {
  const path = props.skill.path;
  if (props.skill.source === 'builtin' || path === undefined) return '';
  return shortenHomePath(path, workspacesStore().fsHome);
});

const skillDir = computed(() =>
  props.skill.source === 'builtin' ? undefined : skillDirectoryOf(props.skill.path),
);

const revealInFolder = inject(RevealInFolderKey, undefined);
const { workspacesView } = useWorkspaceViews();
const remoteSkill = computed(() => {
  const projectId = props.skill.projectId;
  if (projectId === undefined) return false;
  return workspacesView.value.some((workspace) => workspace.id === projectId && workspace.hostId !== undefined);
});
const canReveal = computed(() =>
  (isMacosDesktop || isWindowsDesktop) &&
  revealInFolder !== undefined &&
  skillDir.value !== undefined &&
  !remoteSkill.value,
);

async function revealFile(path: string): Promise<void> {
  const dir = skillDir.value;
  if (dir === undefined || revealInFolder === undefined) return;
  let ok = false;
  try {
    ok = await revealInFolder(normalizeLocalPath(`${dir}/${path}`));
  } catch {
    ok = false;
  }
  if (!ok) {
    toast({ layout: 'bar', mode: 'replace', variant: 'danger', title: t('mediaPreview.revealFailed'), duration: 3_000 });
  }
}

const menuItems = computed<ExtensionRowMenuItem[]>(() =>
  props.skill.source === 'custom' && props.skill.path !== undefined
    ? [{ key: 'delete', label: t('extensions.delete'), icon: 'trash', danger: true }]
    : [],
);

const files = ref<AppSkillFileEntry[]>([]);
const filesLoading = ref(false);
const expanded = ref<ReadonlySet<string>>(new Set());
const selectedFile = ref<string | null>(null);
const content = ref<AppSkillFileContent | null>(null);
const contentLoading = ref(false);
const contentError = ref(false);
const treeRef = ref<HTMLElement | null>(null);
const previewBodyRef = ref<HTMLElement | null>(null);
let filesGeneration = 0;
let contentGeneration = 0;

const treeRows = computed(() => flattenSkillFileTree(files.value, expanded.value));
const selectedFileName = computed(() => (selectedFile.value === null ? '' : skillFileName(selectedFile.value)));
const markdownSelected = computed(() => selectedFile.value !== null && isMarkdownFile(selectedFile.value));

async function loadFiles(): Promise<void> {
  const generation = ++filesGeneration;
  filesLoading.value = true;
  expanded.value = new Set();
  selectedFile.value = null;
  files.value = [];
  try {
    const result = await props.listFiles(props.skill);
    if (generation !== filesGeneration) return;
    files.value = result;
    const firstFile = result.find((entry) => entry.path === 'SKILL.md' && entry.kind === 'file')
      ?? result.find((entry) => entry.kind === 'file');
    selectedFile.value = firstFile?.path ?? null;
  } catch {
    if (generation === filesGeneration) files.value = [];
  } finally {
    if (generation === filesGeneration) filesLoading.value = false;
  }
}

async function loadContent(): Promise<void> {
  const file = selectedFile.value;
  const generation = ++contentGeneration;
  contentError.value = false;
  content.value = null;
  if (file === null) {
    contentLoading.value = false;
    return;
  }
  contentLoading.value = true;
  try {
    const result = await props.readFile(props.skill, file);
    if (generation !== contentGeneration) return;
    content.value = result;
  } catch {
    if (generation === contentGeneration) contentError.value = true;
  } finally {
    if (generation === contentGeneration) contentLoading.value = false;
  }
}

watch(
  () => [props.skill.source, props.skill.path ?? '', props.skill.name].join(':'),
  () => {
    void loadFiles();
  },
  { immediate: true },
);

watch(selectedFile, () => {
  void loadContent();
});

function toggleFolder(path: string): void {
  const next = new Set(expanded.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  expanded.value = next;
}

function selectFile(path: string): void {
  selectedFile.value = path;
}

function markdownLinkFromEvent(event: MouseEvent): SkillMarkdownLink | null {
  const target = event.target;
  const currentFile = selectedFile.value;
  if (!(target instanceof Element) || currentFile === null) return null;
  const anchor = target.closest('a');
  if (anchor === null) return null;
  const mentionKind = anchor.getAttribute('data-mention-kind');
  if (mentionKind !== null && mentionKind !== 'file' && mentionKind !== 'folder') return { kind: 'blocked' };
  const href = anchor.getAttribute('href') ?? anchor.getAttribute('data-mention-path') ?? '';
  return resolveSkillMarkdownLink(href, currentFile, skillDir.value);
}

function openExternalUrl(url: string): void {
  const desktop = (window as { kimiDesktop?: { openExternal?: (target: string) => Promise<void> } }).kimiDesktop;
  if (desktop?.openExternal !== undefined) {
    void desktop.openExternal(url).catch(() => undefined);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

function scrollToAnchor(id: string): void {
  const body = previewBodyRef.value;
  if (body === null) return;
  const heading = [...body.querySelectorAll<HTMLElement>('[id]')].find((element) => element.id === id);
  heading?.scrollIntoView?.({ block: 'start' });
}

function openSkillFileLink(path: string): void {
  const entry = files.value.find((item) => item.path === path);
  if (entry === undefined) return;
  if (entry.kind === 'directory') {
    if (!expanded.value.has(path)) toggleFolder(path);
    return;
  }
  const parts = path.split('/');
  const next = new Set(expanded.value);
  for (let index = 1; index < parts.length; index += 1) next.add(parts.slice(0, index).join('/'));
  expanded.value = next;
  selectFile(path);
  void nextTick(() => {
    const row = [...(treeRef.value?.querySelectorAll<HTMLElement>('.skill-files__row') ?? [])]
      .find((element) => element.dataset.path === path);
    row?.scrollIntoView?.({ block: 'nearest' });
  });
}

function onMarkdownLinkActivate(event: MouseEvent): void {
  if (event.type === 'auxclick' && event.button !== 1) return;
  const link = markdownLinkFromEvent(event);
  if (link === null) return;
  event.preventDefault();
  event.stopPropagation();
  if (link.kind === 'external') {
    openExternalUrl(link.url);
    return;
  }
  if (event.type !== 'click') return;
  if (link.kind === 'anchor') scrollToAnchor(link.id);
  if (link.kind === 'skill-file') openSkillFileLink(link.path);
}

function onMarkdownContextMenu(event: MouseEvent): void {
  const link = markdownLinkFromEvent(event);
  if (link === null) return;
  if (link.kind === 'local-path') {
    showFileContextMenu(event, { path: link.path, allowAddToChat: false });
    return;
  }
  if (link.kind === 'skill-file' && skillDir.value !== undefined) {
    const entry = files.value.find((item) => item.path === link.path);
    showFileContextMenu(event, {
      path: normalizeLocalPath(`${skillDir.value}/${link.path}`),
      kind: entry?.kind === 'directory' ? 'folder' : 'file',
      allowAddToChat: false,
    });
  }
}

async function copyContent(): Promise<void> {
  const current = content.value;
  if (current === null || current.isBinary) return;
  const ok = await copyTextToClipboard(current.content);
  if (ok) {
    toast({ layout: 'bar', mode: 'replace', variant: 'success', title: t('extensions.copied'), duration: 2_000 });
  }
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function downloadFile(path: string): Promise<void> {
  const file = path === selectedFile.value && content.value !== null
    ? content.value
    : await props.readFile(props.skill, path).catch(() => null);
  if (file === null) return;
  const blob = file.isBinary
    ? new Blob([base64ToBytes(file.content)], { type: 'application/octet-stream' })
    : new Blob([file.content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = skillFileName(path);
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <section class="skill-details">
    <div class="skill-details__hero">
      <ExtensionIcon icon="skill" size="lg" />
      <div class="skill-details__identity">
        <div class="skill-details__name-line">
          <h4 class="skill-details__name">{{ skill.name }}</h4>
          <span class="ext-tag">{{ sourceTag }}</span>
          <span v-if="skill.overriddenBy" class="ext-status-badge ext-status-badge--muted">
            <span class="ext-status-badge__dot" aria-hidden="true" />
            <span>{{ t('extensions.skills.overridden') }}</span>
          </span>
        </div>
        <p v-if="skill.description" class="skill-details__description">{{ skill.description }}</p>
        <p v-if="skill.source === 'plugin'" class="skill-details__note">
          {{ t('extensions.skills.providedByPlugin', { name: skill.plugin?.name ?? '' }) }}
        </p>
      </div>
      <div v-if="skill.toggleable || menuItems.length > 0" class="skill-details__actions" @click.stop>
        <ExtensionRowMenu :items="menuItems" @select="emit('delete')" />
        <Tooltip
          v-if="skill.toggleable && !skill.overriddenBy"
          :text="t(skill.enabled ? 'extensions.clickToDisable' : 'extensions.clickToEnable')"
          placement="bottom"
          arrow
        >
          <Switch
            :model-value="skill.enabled"
            :disabled="busy"
            :label="t('extensions.skills.enableSkill')"
            @update:model-value="emit('toggle', $event)"
          />
        </Tooltip>
        <Switch
          v-else-if="skill.toggleable"
          :model-value="false"
          disabled
          :label="t('extensions.skills.enableSkill')"
        />
      </div>
    </div>

    <dl class="skill-details__meta" :class="{ 'skill-details__meta--single': !displayPath }">
      <div class="skill-details__meta-item">
        <dt>{{ t('extensions.skills.scope') }}</dt>
        <dd>{{ scopeText }}</dd>
      </div>
      <div v-if="displayPath" class="skill-details__meta-item">
        <dt>{{ t('extensions.skills.filePath') }}</dt>
        <dd class="skill-details__path">{{ displayPath }}</dd>
      </div>
    </dl>

    <div class="skill-files">
      <div ref="treeRef" class="skill-files__tree" role="tree">
        <div v-if="filesLoading" class="skill-files__state">
          <Spinner size="sm" />
        </div>
        <p v-else-if="treeRows.length === 0" class="skill-files__state">{{ t('extensions.skills.emptyFiles') }}</p>
        <template v-else>
          <div
            v-for="row in treeRows"
            :key="row.path"
            class="skill-files__row"
            :class="{ 'is-selected': row.path === selectedFile, 'is-folder': row.kind === 'directory' }"
            :style="{ paddingLeft: `${8 + row.depth * 20}px` }"
            :data-path="row.path"
            role="treeitem"
            :aria-selected="row.kind === 'file' ? row.path === selectedFile : undefined"
            :aria-expanded="row.kind === 'directory' ? expanded.has(row.path) : undefined"
          >
            <button
              type="button"
              class="skill-files__row-main"
              @click="row.kind === 'directory' ? toggleFolder(row.path) : selectFile(row.path)"
            >
              <Icon
                v-if="row.kind === 'directory'"
                :name="expanded.has(row.path) ? 'chevron-down' : 'chevron-right'"
                size="sm"
                class="skill-files__chevron"
              />
              <Icon v-else name="file-text" size="sm" class="skill-files__icon" />
              <span class="skill-files__name">{{ row.name }}</span>
            </button>
            <IconButton
              v-if="row.kind === 'file' && canReveal"
              size="sm"
              class="skill-files__row-action"
              :label="t('mediaPreview.reveal')"
              :tooltip="t('mediaPreview.reveal')"
              @click.stop="revealFile(row.path)"
            >
              <Icon name="folder-jump" size="sm" />
            </IconButton>
          </div>
        </template>
      </div>

      <div class="skill-files__preview">
        <template v-if="selectedFile !== null">
          <header class="skill-files__bar">
            <span class="skill-files__file-name">{{ selectedFileName }}</span>
            <div v-if="!contentError && content !== null" class="skill-files__bar-actions">
              <IconButton
                v-if="!content.isBinary"
                size="sm"
                :label="t('common.copy')"
                :tooltip="t('common.copy')"
                @click="copyContent"
              >
                <Icon name="copy" size="sm" />
              </IconButton>
              <IconButton
                v-if="canReveal"
                size="sm"
                :label="t('mediaPreview.reveal')"
                :tooltip="t('mediaPreview.reveal')"
                @click="revealFile(selectedFile)"
              >
                <Icon name="folder-jump" size="sm" />
              </IconButton>
            </div>
          </header>
          <div ref="previewBodyRef" class="skill-files__body">
            <div v-if="contentLoading" class="skill-files__state">
              <Spinner size="sm" />
            </div>
            <div v-else-if="contentError" class="skill-files__error" role="alert">
              <p class="skill-files__error-title">{{ t('extensions.skills.unreadFileTitle', { name: selectedFileName }) }}</p>
              <p class="skill-files__error-hint">{{ t('extensions.skills.unreadFileHint') }}</p>
              <Button size="xs" variant="secondary" @click="loadContent">
                {{ t('extensions.retry') }}
              </Button>
            </div>
            <div v-else-if="content?.isBinary" class="skill-files__error">
              <p class="skill-files__error-hint">{{ t('extensions.skills.binaryPreviewHint') }}</p>
              <Button size="xs" variant="secondary" @click="downloadFile(selectedFile)">
                {{ t('extensions.skills.download') }}
              </Button>
            </div>
            <div
              v-else-if="content !== null && markdownSelected"
              class="skill-files__markdown"
              @click.capture="onMarkdownLinkActivate"
              @auxclick.capture="onMarkdownLinkActivate"
              @contextmenu.capture="onMarkdownContextMenu"
            >
              <Markdown :key="selectedFile" :text="content.content" />
            </div>
            <HighlightedCode
              v-else-if="content !== null"
              :code="content.content"
              :path="selectedFile"
              :framed="false"
              wrap
            />
          </div>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.skill-details {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  -webkit-user-select: text;
  user-select: text;
}

.skill-details__hero {
  display: flex;
  align-items: flex-start;
  gap: var(--space-4);
}

.skill-details__identity {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.skill-details__name-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.skill-details__name {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
}

.skill-details__description {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.skill-details__note {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.skill-details__actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--space-2);
}

.skill-details__meta {
  display: grid;
  grid-template-columns: minmax(0, 200px) minmax(0, 1fr);
  gap: 16px;
  margin: 24px 0 20px;
}

.skill-details__meta--single {
  grid-template-columns: minmax(0, 1fr);
}

.skill-details__meta-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.skill-details__meta-item dt {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.skill-details__meta-item dd {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  overflow-wrap: anywhere;
}

.skill-details__path {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 20px;
}

.skill-files {
  display: flex;
  height: 588px;
  max-height: calc(100dvh - 240px);
  min-height: 360px;
  overflow: hidden;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xl);
}

.skill-files__tree {
  flex: none;
  width: 240px;
  padding: 6px;
  overflow-y: auto;
  border-right: var(--p-hairline) solid var(--color-line);
  box-sizing: border-box;
}

.skill-files__row {
  display: flex;
  align-items: center;
  height: 32px;
  padding-right: 2px;
  border-radius: var(--radius-md);
}

.skill-files__row:hover {
  background: var(--color-fill-1);
}

.skill-files__row.is-selected {
  background: var(--color-fill-2);
}

.skill-files__row-main {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 6px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  height: 100%;
  text-align: left;
  cursor: pointer;
}

.skill-files__chevron,
.skill-files__icon {
  flex: none;
  color: var(--color-text-muted);
}

.skill-files__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-files__row-action {
  display: none;
}

.skill-files__row:hover .skill-files__row-action,
.skill-files__row:focus-within .skill-files__row-action {
  display: inline-flex;
}

@media (hover: none) {
  .skill-files__row-action {
    display: inline-flex;
  }
}

.skill-files__preview {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.skill-files__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  gap: var(--space-2);
  height: 48px;
  padding: 0 12px 0 16px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  box-sizing: border-box;
}

.skill-files__file-name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-files__bar-actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: 4px;
}

.skill-files__body {
  flex: 1;
  min-height: 0;
  padding: 16px 20px;
  overflow: auto;
}

.skill-files__state,
.skill-files__error {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 160px;
  gap: 8px;
  color: var(--color-text-faint);
  font-size: var(--text-base);
  text-align: center;
}

.skill-files__error-title,
.skill-files__error-hint {
  margin: 0;
}

.skill-files__error-title {
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
}

.skill-files__error-hint {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.skill-files__error .ui-button {
  margin-top: 8px;
}

.skill-files__markdown {
  font-size: var(--text-base);
}
</style>
