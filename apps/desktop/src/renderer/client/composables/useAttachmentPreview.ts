import { computed, ref, type Ref } from 'vue';
import type { ToolMedia } from '../../core/client/types';
import type { AttachmentEntry, AttachmentInventoryState } from '../../editor/features/attachment';
import type { ComposerEditorApi } from '../../editor/runtime';
import { mediaReorderTargetIndex } from '../lib';

export interface AttachmentPreviewDeps {
  editor: () => ComposerEditorApi | null;
  activeEntries: Readonly<Ref<AttachmentEntry[]>>;
  inventoryState: Readonly<Ref<AttachmentInventoryState>>;
  referenceName: (entry: AttachmentEntry) => string;
}

export function useAttachmentPreview({ editor, activeEntries, inventoryState, referenceName }: AttachmentPreviewDeps) {
  const activeMediaEntries = computed(() =>
    activeEntries.value.filter(
      (entry): entry is AttachmentEntry & { kind: 'image' | 'video' } =>
        (entry.kind === 'image' || entry.kind === 'video') && entry.purpose !== 'browser-screenshot',
    ),
  );

  const previewAttachmentId = ref<string | null>(null);
  const previewAttachmentImg = ref<HTMLImageElement | null>(null);

  function entryPreviewMedia(entry: AttachmentEntry & { kind: 'image' | 'video' }): ToolMedia {
    const local = entry.previewUrl?.startsWith('blob:') === true;
    return {
      kind: entry.kind,
      url: entry.previewUrl ?? '',
      name: entry.name,
      mimeType: entry.mediaType,
      bytes: entry.size,
      fileId: local ? undefined : entry.fileId,
      sessionId: local ? undefined : entry.sessionId,
    };
  }

  const previewMedia = computed<ToolMedia | null>(() => {
    const entry = activeMediaEntries.value.find((candidate) => candidate.attId === previewAttachmentId.value);
    return entry === undefined ? null : entryPreviewMedia(entry);
  });

  const previewImages = computed<ToolMedia[]>(() =>
    activeMediaEntries.value.filter((entry) => entry.kind === 'image').map(entryPreviewMedia),
  );

  const previewIndex = computed(() => {
    const entries = activeMediaEntries.value.filter((entry) => entry.kind === 'image');
    const index = entries.findIndex((entry) => entry.attId === previewAttachmentId.value);
    return index === -1 ? undefined : index;
  });

  function openMediaAttachment(entry: AttachmentEntry, img: HTMLImageElement | null): void {
    previewAttachmentId.value = entry.attId;
    previewAttachmentImg.value = img;
  }

  function closeMediaAttachment(): void {
    previewAttachmentId.value = null;
    previewAttachmentImg.value = null;
  }

  function removeMediaAttachment(attId: string): void {
    if (previewAttachmentId.value === attId) closeMediaAttachment();
    editor()?.deactivateAttachment(attId);
  }

  function reorderMediaAttachment(attId: string, to: number): void {
    const mediaIds = activeMediaEntries.value.map((entry) => entry.attId);
    const targetIndex = mediaReorderTargetIndex(
      inventoryState.value.orderedIds,
      mediaIds,
      attId,
      to,
    );
    if (targetIndex !== null) editor()?.reorderAttachment(attId, targetIndex);
  }

  function mentionMediaAttachment(entry: AttachmentEntry): void {
    const name = referenceName(entry);
    editor()?.insertAttachment({
      attId: entry.attId,
      name,
      kind: entry.kind,
    });
  }

  return {
    activeMediaEntries,
    previewAttachmentImg,
    previewMedia,
    previewImages,
    previewIndex,
    openMediaAttachment,
    closeMediaAttachment,
    removeMediaAttachment,
    reorderMediaAttachment,
    mentionMediaAttachment,
  };
}
