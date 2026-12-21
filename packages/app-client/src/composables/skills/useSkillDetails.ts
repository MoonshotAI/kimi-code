import { computed, nextTick, ref, watch, type Ref } from 'vue';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import type { AppSkillEntry, AppSkillFileContent, AppSkillFileEntry } from '@moonshot-ai/app-core/api';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import { copyTextToClipboard, isMacosDesktop, isWindowsDesktop } from '@moonshot-ai/app-core/lib';
import { toast } from '../../client/toast';
import { flattenSkillFileTree, isMarkdownFile, skillFileName } from './skillFileTree';
import {
  normalizeLocalPath,
  resolveSkillMarkdownLink,
  skillDirectoryOf,
  type SkillMarkdownLink,
} from './skillMarkdownLinks';

export interface SkillFileMenuTarget {
  path: string;
  kind?: 'file' | 'folder';
}

export interface SkillDetailsMenuItem {
  key: 'delete' | 'manage-plugin';
  label: string;
  icon: IconName;
  danger?: boolean;
}

export function useSkillDetails(options: {
  skill: Ref<AppSkillEntry>;
  projectName: Ref<string | undefined>;
  canManagePlugin?: () => boolean;
  listFiles: (entry: AppSkillEntry) => Promise<AppSkillFileEntry[]>;
  readFile: (entry: AppSkillEntry, file: string) => Promise<AppSkillFileContent>;
  revealInFolder?: (path: string) => Promise<boolean>;
  isRemoteProject: (projectId: string) => boolean;
  formatPath: (path: string) => string;
  openFileContextMenu: (event: MouseEvent, target: SkillFileMenuTarget) => void;
  getTreeEl: () => HTMLElement | null;
  getPreviewBodyEl: () => HTMLElement | null;
}) {
  const { skill, projectName, revealInFolder } = options;
  const { t } = useKimiI18n();

  const sourceTag = computed(() => {
    const current = skill.value;
    if (current.source === 'builtin') return t('plugins.skills.builtin');
    if (current.source === 'plugin') return t('plugins.skills.fromPlugin', { name: current.plugin?.name ?? '' });
    if (current.scope === 'project') return projectName.value ?? current.projectDir ?? t('plugins.skills.deleteScopeProjectUnknown');
    return t('settings.plugins.custom');
  });

  const scopeText = computed(() => {
    const current = skill.value;
    if (current.source === 'builtin') return t('plugins.skills.scopeBuiltin');
    if (current.source === 'plugin') return t('plugins.skills.followPlugin', { name: current.plugin?.name ?? '' });
    if (current.scope === 'project') {
      return t('plugins.skills.scopeProject', { name: projectName.value ?? current.projectDir ?? '' });
    }
    return t('plugins.skills.scopeGlobal');
  });

  const displayPath = computed(() => {
    const path = skill.value.path;
    if (skill.value.source === 'builtin' || path === undefined) return '';
    return options.formatPath(path);
  });

  const skillDir = computed(() =>
    skill.value.source === 'builtin' ? undefined : skillDirectoryOf(skill.value.path),
  );

  const remoteSkill = computed(() => {
    const projectId = skill.value.projectId;
    return projectId !== undefined && options.isRemoteProject(projectId);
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

  const menuItems = computed<SkillDetailsMenuItem[]>(() => {
    const current = skill.value;
    if (current.source === 'custom' && current.path !== undefined) {
      return [{ key: 'delete', label: t('plugins.skills.delete'), icon: 'trash', danger: true }];
    }
    if (current.source === 'plugin' && current.plugin !== undefined && options.canManagePlugin?.() !== false) {
      return [{ key: 'manage-plugin', label: t('plugins.skills.managePlugin'), icon: 'plugin' }];
    }
    return [];
  });

  const files = ref<AppSkillFileEntry[]>([]);
  const filesLoading = ref(false);
  const expanded = ref<ReadonlySet<string>>(new Set());
  const selectedFile = ref<string | null>(null);
  const content = ref<AppSkillFileContent | null>(null);
  const contentLoading = ref(false);
  const contentError = ref(false);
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
      const result = await options.listFiles(skill.value);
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
      const result = await options.readFile(skill.value, file);
      if (generation !== contentGeneration) return;
      content.value = result;
    } catch {
      if (generation === contentGeneration) contentError.value = true;
    } finally {
      if (generation === contentGeneration) contentLoading.value = false;
    }
  }

  watch(
    () => [skill.value.source, skill.value.path ?? '', skill.value.name].join(':'),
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
    const body = options.getPreviewBodyEl();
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
      const row = [...(options.getTreeEl()?.querySelectorAll<HTMLElement>('.skill-files__row') ?? [])]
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
      options.openFileContextMenu(event, { path: link.path });
      return;
    }
    if (link.kind === 'skill-file' && skillDir.value !== undefined) {
      const entry = files.value.find((item) => item.path === link.path);
      options.openFileContextMenu(event, {
        path: normalizeLocalPath(`${skillDir.value}/${link.path}`),
        kind: entry?.kind === 'directory' ? 'folder' : 'file',
      });
    }
  }

  async function copyContent(): Promise<void> {
    const current = content.value;
    if (current === null || current.isBinary) return;
    const ok = await copyTextToClipboard(current.content);
    if (ok) {
      toast({ layout: 'bar', mode: 'replace', variant: 'success', title: t('plugins.copied'), duration: 2_000 });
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
      : await options.readFile(skill.value, path).catch(() => null);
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

  return {
    sourceTag,
    scopeText,
    displayPath,
    canReveal,
    revealFile,
    menuItems,
    filesLoading,
    expanded,
    selectedFile,
    content,
    contentLoading,
    contentError,
    treeRows,
    selectedFileName,
    markdownSelected,
    loadContent,
    toggleFolder,
    selectFile,
    onMarkdownLinkActivate,
    onMarkdownContextMenu,
    copyContent,
    downloadFile,
  };
}
