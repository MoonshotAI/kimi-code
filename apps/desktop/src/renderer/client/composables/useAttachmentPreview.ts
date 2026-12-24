import { computed, ref, type Ref } from 'vue';
import type { BrowserCapture, BrowserReference } from '../../core/browserReference';
import type { ToolMedia } from '../../core/client/types';
import type { AttachmentEntry, AttachmentInventoryState } from '../../editor/features/attachment';
import { parseAttachmentLinks, parseBrowserReferenceLinks } from '../../editor/model';
import type { ComposerEditorApi } from '../../editor/runtime';
import { mediaReorderTargetIndex } from '../lib';

export interface AttachmentPreviewDeps {
  editor: () => ComposerEditorApi | null;
  attachmentEntries: Readonly<Ref<AttachmentEntry[]>>;
  activeEntries: Readonly<Ref<AttachmentEntry[]>>;
  inventoryState: Readonly<Ref<AttachmentInventoryState>>;
  text: Readonly<Ref<string>>;
  browserReferences: Readonly<Ref<BrowserReference[]>>;
  browserCaptures: Readonly<Ref<BrowserCapture[]>>;
  mediaLabel: (kind: 'image' | 'video') => string;
  referenceName: (entry: AttachmentEntry) => string;
}

export function useAttachmentPreview({
  editor,
  attachmentEntries,
  activeEntries,
  inventoryState,
  text,
  browserReferences,
  browserCaptures,
  mediaLabel,
  referenceName,
}: AttachmentPreviewDeps) {
  const activeBrowserScreenshots = computed(() => {
    const captureById = new Map(browserCaptures.value.map((capture) => [capture.id, capture] as const));
    const byAttId = new Map<string, { name: string; region: boolean; refIds: string[] }>();
    for (const reference of browserReferences.value) {
      const capture = captureById.get(reference.captureId);
      const attId = capture?.screenshot?.attachmentId;
      if (capture?.screenshot === undefined || attId === undefined) continue;
      const region = capture.target.kind === 'region';
      if (!region && reference.includeScreenshot === false) continue;
      const existing = byAttId.get(attId);
      if (existing === undefined) byAttId.set(attId, { name: capture.label, region, refIds: [reference.id] });
      else {
        existing.region ||= region;
        existing.refIds.push(reference.id);
      }
    }
    return byAttId;
  });
  const previewableMediaEntries = computed(() =>
    activeEntries.value.filter(
      (entry): entry is AttachmentEntry & { kind: 'image' | 'video' } =>
        (entry.kind === 'image' || entry.kind === 'video') && entry.purpose !== 'browser-screenshot',
    ),
  );
  const activeMediaEntries = computed(() => {
    const byAttId = new Map(attachmentEntries.value.map((entry) => [entry.attId, entry] as const));
    const linkByAttId = new Map(parseAttachmentLinks(text.value).map((link) => [link.attrs.attId, link.attrs] as const));
    return inventoryState.value.orderedIds.flatMap((attId): Array<AttachmentEntry & { kind: 'image' | 'video' }> => {
      const entry = byAttId.get(attId);
      if (entry !== undefined) {
        const { kind } = entry;
        if ((kind === 'image' || kind === 'video') && entry.purpose !== 'browser-screenshot') return [{ ...entry, kind }];
        return [];
      }
      const browserShot = activeBrowserScreenshots.value.get(attId);
      const attrs = linkByAttId.get(attId);
      if (browserShot === undefined && attrs !== undefined && attrs.kind !== 'image' && attrs.kind !== 'video') return [];
      const kind = browserShot === undefined && attrs?.kind === 'video' ? 'video' : 'image';
      return [{
        attId,
        key: `missing:${attId}`,
        kind,
        name: browserShot?.name ?? attrs?.name ?? mediaLabel(kind),
        refCount: inventoryState.value.refCounts.get(attId) ?? 0,
        uploading: false,
        error: 'attachment-missing',
        ...(browserShot === undefined ? {} : { purpose: 'browser-screenshot' as const }),
      }];
    });
  });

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
    const entry = previewableMediaEntries.value.find((candidate) => candidate.attId === previewAttachmentId.value);
    return entry === undefined ? null : entryPreviewMedia(entry);
  });

  const previewImages = computed<ToolMedia[]>(() =>
    previewableMediaEntries.value.filter((entry) => entry.kind === 'image').map(entryPreviewMedia),
  );

  const previewIndex = computed(() => {
    const entries = previewableMediaEntries.value.filter((entry) => entry.kind === 'image');
    const index = entries.findIndex((entry) => entry.attId === previewAttachmentId.value);
    return index === -1 ? undefined : index;
  });

  function openMediaAttachment(entry: AttachmentEntry, img: HTMLImageElement | null): void {
    if (!previewableMediaEntries.value.some((candidate) => candidate.attId === entry.attId)) return;
    previewAttachmentId.value = entry.attId;
    previewAttachmentImg.value = img;
  }

  function closeMediaAttachment(): void {
    previewAttachmentId.value = null;
    previewAttachmentImg.value = null;
  }

  function removeMediaAttachment(attId: string): void {
    if (previewAttachmentId.value === attId) closeMediaAttachment();
    const ed = editor();
    if (ed === null) return;
    const browserShot = activeBrowserScreenshots.value.get(attId);
    if (browserShot?.region === true) {
      const refIds = new Set(browserShot.refIds);
      const ranges = parseBrowserReferenceLinks(ed.getText())
        .filter((link) => refIds.has(link.attrs.refId))
        .map(({ start, end }) => ({ start, end }))
        .toReversed();
      for (const range of ranges) ed.replaceTextRange(range, '');
    } else if (browserShot !== undefined) {
      for (const refId of browserShot.refIds) {
        const reference = browserReferences.value.find((candidate) => candidate.id === refId);
        if (reference !== undefined) ed.updateBrowserReference(refId, reference.comment ?? '', false);
      }
    }
    if (ed.getAttachmentInventory().activeIds.has(attId)) ed.deactivateAttachment(attId);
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
    if (!previewableMediaEntries.value.some((candidate) => candidate.attId === entry.attId)) return;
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
