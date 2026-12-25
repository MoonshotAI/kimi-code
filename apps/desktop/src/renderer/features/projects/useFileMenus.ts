import { computed, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useIsMobile } from '../../client/composables';
import { copyTextToClipboard, isMacosDesktop } from '../../core/lib';
import type { FileItem } from './fileItems';
import type { MoreMenuItem } from './MoreMenu.vue';
import { canShowOnDisk, showOnDisk } from './showOnDisk';

export interface FileActions {
  openFolder: (place: { fileId: string; path: string }) => void;
  open: (target: { fileId: string; path?: string }) => void;
  locate: (fileId: string) => void;
  remove: (fileId: string) => void;
  keep: (item: FileItem) => void;
  openThread: (threadId: string) => void;
  unpin?: (pinId: string) => void;
}

export interface FileMenus {
  addMenu: ComputedRef<MoreMenuItem[]>;
  menuOf: (item: FileItem) => MoreMenuItem[];
  openItem: (item: FileItem) => void;
  onItemMenu: (item: FileItem, id: string) => void;
}

export function showOnDiskKey(): string {
  return `projectDetails.files.${isMacosDesktop ? 'showInFinder' : 'showInFolder'}`;
}

export function useFileMenus(actions: FileActions): FileMenus {
  const { t } = useI18n();

  const isMobile = useIsMobile();

  const addMenu = computed<MoreMenuItem[]>(() => [
    ...(isMobile.value
      ? [
          { id: 'upload', icon: 'device-mobile', label: t('projectDetails.files.add.upload') },
          { id: 'folder', icon: 'folder-closed', label: t('projectDetails.files.add.computerFolder') },
          { id: 'files', icon: 'file-text', label: t('projectDetails.files.add.computerFile') },
        ]
      : [
          { id: 'files', icon: 'file-text', label: t('projectDetails.files.add.files') },
          { id: 'folder', icon: 'folder-closed', label: t('projectDetails.files.add.folder') },
        ]),
    { id: 'link', icon: 'link', label: t('projectDetails.files.add.link') },
    { id: 'text', icon: 'typography', label: t('projectDetails.files.add.text') },
  ]);

  function menuOf(item: FileItem): MoreMenuItem[] {
    const list: MoreMenuItem[] = [];
    if (item.missing) list.push({ id: 'locate', icon: 'tower-locate-folder', label: t('projectDetails.files.locate') });
    else {
      const icon = { link: 'browser', folder: 'folder', file: 'file-text', text: 'file-text' }[item.kind];
      list.push({ id: 'open', icon, label: t('projectDetails.files.open') });
      if (item.kind === 'link') list.push({ id: 'copy', icon: 'copy', label: t('projectDetails.files.copyLink') });
      else if (item.kind !== 'text' && item.target !== undefined && canShowOnDisk()) {
        list.push({ id: 'show', icon: 'folder-jump', label: t(showOnDiskKey()) });
      }
    }
    if (item.made) {
      if (item.maker !== undefined) {
        list.push({ id: 'thread', icon: 'thread', label: t('projectDetails.files.openThread'), separated: true });
      }
      if (item.target !== undefined) {
        list.push({
          id: 'keep',
          icon: 'tower-add-file',
          label: t('projectDetails.files.keep'),
          separated: item.maker === undefined,
        });
      }
      if (item.pinId !== undefined) {
        list.push({ id: 'unpin', icon: 'tower-unpin-file', label: t('projectDetails.files.unpin'), separated: true });
      } else if (!item.outputsFolder) {
        list.push({ id: 'remove', icon: 'trash', label: t('projectDetails.files.delete'), danger: true, separated: true });
      }
    } else if (item.top) {
      list.push({ id: 'remove', icon: 'tower-remove-file', label: t('projectDetails.files.remove'), separated: true });
    }
    return list;
  }

  function openItem(item: FileItem): void {
    if (item.missing && !item.made) actions.locate(item.fileId);
    else if (item.missing) actions.open({ fileId: item.fileId });
    else if (item.kind === 'folder') actions.openFolder({ fileId: item.fileId, path: item.path ?? '' });
    else actions.open({ fileId: item.fileId, ...(item.path === undefined ? {} : { path: item.path }) });
  }

  function onItemMenu(item: FileItem, id: string): void {
    if (id === 'open') openItem(item);
    else if (id === 'locate') actions.locate(item.fileId);
    else if (id === 'remove') actions.remove(item.fileId);
    else if (id === 'keep') actions.keep(item);
    else if (id === 'unpin' && item.pinId !== undefined) actions.unpin?.(item.pinId);
    else if (id === 'thread' && item.maker !== undefined) actions.openThread(item.maker.threadId);
    else if (id === 'copy') void copyTextToClipboard(item.target ?? '');
    else if (id === 'show') void showOnDisk(item.target ?? '');
  }

  return { addMenu, menuOf, openItem, onItemMenu };
}
