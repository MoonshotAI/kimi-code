import { provide, ref } from 'vue';
import { getKimiWebApi } from '../api';
import { useConversationStatus, useMainTranscript, useSessionToasts } from '../client/composables';
import { composerSnapshotFromMetadata, openFileAttachment } from '../client/lib';
import { collectTurnAttachmentImages } from '../core/client';
import { OpenMarkdownImageKey } from '../core/contracts';
import { isAbsoluteLocalPath, resolveLocalPath } from '../core/lib';
import type { OpenMediaRequest, ToolMedia } from '../types';

export function useMediaLightbox() {
  const { turns } = useMainTranscript();
  const { status } = useConversationStatus();
  const { showActionToast } = useSessionToasts();

  const mediaLightbox = ref<ToolMedia | null>(null);
  const mediaLightboxImg = ref<HTMLImageElement | null>(null);
  const mediaLightboxImages = ref<ToolMedia[] | undefined>(undefined);
  const mediaLightboxIndex = ref<number | undefined>(undefined);

  function onOpenMedia(payload: OpenMediaRequest): void {
    mediaLightboxImg.value = payload.originImg ?? null;
    mediaLightbox.value = payload.media;
    mediaLightboxImages.value = payload.images;
    mediaLightboxIndex.value = payload.imageIndex;
  }

  function closeMediaLightbox(): void {
    mediaLightbox.value = null;
    mediaLightboxImg.value = null;
    mediaLightboxImages.value = undefined;
    mediaLightboxIndex.value = undefined;
  }

  provide(OpenMarkdownImageKey, ({ src, alt, originImg, path }) => {
    const cwd = status.value.cwd;
    const localPath = path !== undefined && cwd ? resolveLocalPath(cwd, path) : path;
    onOpenMedia({
      media: { kind: 'image', url: src, name: alt, path: localPath !== undefined && isAbsoluteLocalPath(localPath) ? localPath : undefined },
      originImg,
    });
  });

  function onAttachmentOpen(target: { url: string; fileId?: string; name: string; mediaType?: string; kind?: string; sessionId?: string }): void {
    if (target.kind === 'image' || target.kind === 'video') {
      const media = { kind: target.kind, url: target.url, name: target.name, fileId: target.fileId, sessionId: target.sessionId } as ToolMedia;
      const gallery = collectTurnAttachmentImages(turns.value, (turn) => {
        const snapshot = composerSnapshotFromMetadata(turn.clientMetadata);
        return new Set(
          (snapshot?.attachments ?? [])
            .filter((entry) => entry.purpose === 'browser-screenshot')
            .map((entry) => `${entry.sessionId ?? ''}:${entry.fileId}`),
        );
      });
      const inGallery = gallery.some(
        (item) =>
          (media.fileId !== undefined && item.fileId === media.fileId && item.sessionId === media.sessionId) ||
          (media.url !== '' && item.url === media.url),
      );
      onOpenMedia({ media, images: inGallery ? gallery : undefined });
      return;
    }
    const fileId = target.fileId;
    if (fileId === undefined) return;
    void openFileAttachment(getKimiWebApi(), fileId, target.name, target.mediaType).then((result) => {
      if (result !== 'unsupported') return;
      showActionToast({ kind: 'attachmentOpen', name: target.name || fileId });
    });
  }

  async function resolveAttachmentPreviewUrl(target: { fileId: string; sessionId?: string }): Promise<string | null> {
    const api = getKimiWebApi();
    try {
      const blob = target.sessionId !== undefined ? await api.getSessionMediaBlob(target.sessionId, target.fileId) : await api.getFileBlob(target.fileId);
      return URL.createObjectURL(blob);
    } catch {
      return null;
    }
  }

  return {
    mediaLightbox,
    mediaLightboxImg,
    mediaLightboxImages,
    mediaLightboxIndex,
    onOpenMedia,
    closeMediaLightbox,
    onAttachmentOpen,
    resolveAttachmentPreviewUrl,
  };
}
