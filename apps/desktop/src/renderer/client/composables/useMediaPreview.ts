import { computed, inject, ref } from 'vue';
import type { ToolMedia } from '../../core/client/types';
import type { Translator } from '../../core/contracts';
import { copyTextToClipboard } from '../../core/lib';
import { getClientApi } from '../client';
import { OpenWithDefaultAppKey, RevealInFolderKey } from '../contracts';
import { openImagePreview, type ImagePreviewHandle } from '../lib';
import { warningsStore as useWarningsStore } from '../stores';
import { useIsMobile } from './useIsMobile';
import { useWorkspaceViews } from './useWorkspaceViews';

const IMAGE_EXT: Record<string, string> = { jpeg: 'jpg', 'svg+xml': 'svg', 'vnd.microsoft.icon': 'ico', 'x-icon': 'ico' };

function imageSubtype(mime?: string): string | null {
  return /^image\/([a-z0-9.+-]+)$/i.exec(mime ?? '')?.[1]?.toLowerCase() ?? null;
}

function fileNameFor(media: ToolMedia, index: number, blobType?: string): string {
  const rawBase = media.path?.split(/[\\/]+/).pop() ?? media.name;
  const subtype = imageSubtype(blobType) ?? imageSubtype(media.mimeType);
  const base = rawBase?.replace(/\.[a-z0-9]+$/i, '');
  if (base) return subtype ? `${base}.${IMAGE_EXT[subtype] ?? subtype}` : rawBase!;
  return `image-${index + 1}.${subtype ? (IMAGE_EXT[subtype] ?? subtype) : 'png'}`;
}

export function useMediaPreview(options: {
  props: { media: ToolMedia; originImg?: HTMLImageElement | null; images?: ToolMedia[]; index?: number };
  t: Translator;
  openMenu: (pos: { x: number; y: number }) => void;
  closeMenu: () => void;
  onClose: () => void;
}) {
  const { props, t, openMenu, closeMenu, onClose } = options;
  const warningsStore = useWarningsStore();
  const revealInFolder = inject(RevealInFolderKey, undefined);
  const openWithDefaultApp = inject(OpenWithDefaultAppKey, undefined);
  const { isLocalWorkspace: localWorkspace } = useWorkspaceViews();
  const isMobile = useIsMobile();

  const isImage = computed(() => props.media.kind === 'image');

  const candidates: ToolMedia[] = (() => {
    if (!isImage.value) return [props.media];
    const images = (props.images ?? []).filter((item) => item.kind === 'image');
    return images.length > 0 ? images : [props.media];
  })();
  const matchedIndex = (() => {
    if (props.index !== undefined && props.index >= 0 && props.index < candidates.length) {
      return props.index;
    }
    const byRef = candidates.indexOf(props.media);
    if (byRef !== -1) return byRef;
    const m = props.media;
    if (m.fileId) {
      const byFile = candidates.findIndex((item) => item.fileId === m.fileId && item.sessionId === m.sessionId);
      if (byFile !== -1) return byFile;
    }
    if (m.url) {
      const byUrl = candidates.findIndex((item) => item.url === m.url);
      if (byUrl !== -1) return byUrl;
    }
    return -1;
  })();
  const gallery: ToolMedia[] = matchedIndex === -1 ? [props.media] : candidates;
  const initialIndex = Math.max(0, matchedIndex);
  const currentIndex = ref(initialIndex);
  const currentMedia = computed(() => gallery[currentIndex.value] ?? props.media);

  const imageOpened = ref(false);
  const zoomPercent = ref(100);
  let previewHandle: ImagePreviewHandle | null = null;

  const canReveal = computed(() => typeof revealInFolder === 'function' && localWorkspace.value && !!currentMedia.value.path && !isMobile.value);
  const canOpenDefault = computed(() => typeof openWithDefaultApp === 'function' && localWorkspace.value && !!currentMedia.value.path);
  const hasPath = computed(() => !!currentMedia.value.path);

  function openImages(): void {
    previewHandle = openImagePreview({
      api: getClientApi(),
      images: gallery,
      index: initialIndex,
      thumbImg: props.originImg ?? null,
      labels: { prev: t('mediaPreview.prevImage'), next: t('mediaPreview.nextImage') },
      onOpen: () => {
        imageOpened.value = true;
      },
      onClose,
      onSlideChange: (index) => {
        currentIndex.value = index;
        closeMenu();
      },
      onZoomChange: (percent) => {
        zoomPercent.value = percent;
      },
      onImageContextMenu: openMenu,
    });
  }

  function closeImages(): boolean {
    if (!previewHandle) return false;
    previewHandle.close();
    previewHandle = null;
    return true;
  }

  async function currentBlob(): Promise<Blob> {
    const media = currentMedia.value;
    const src = previewHandle?.currentSrc();
    if (src) {
      const res = await fetch(src).catch(() => null);
      if (res?.ok) return res.blob();
    }
    if (media.fileId) {
      const api = getClientApi();
      return media.sessionId ? api.getSessionMediaBlob(media.sessionId, media.fileId) : api.getFileBlob(media.fileId);
    }
    const res = await fetch(media.url);
    if (!res.ok) throw new Error(`fetch failed: ${res.status}`);
    return res.blob();
  }

  async function copyImage(): Promise<void> {
    closeMenu();
    try {
      const blob = await currentBlob();
      try {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
      } catch {
        const bitmap = await createImageBitmap(blob);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
          const png = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'),
          );
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
        } finally {
          bitmap.close();
        }
      }
    } catch {
      warningsStore.pushWarning({ severity: 'error', title: t('mediaPreview.copyFailed') });
    }
  }

  async function copyPath(): Promise<void> {
    closeMenu();
    const path = currentMedia.value.path;
    if (!path) return;
    const ok = await copyTextToClipboard(path);
    if (!ok) warningsStore.pushWarning({ severity: 'error', title: t('mediaPreview.copyFailed') });
  }

  async function saveAs(): Promise<void> {
    closeMenu();
    const media = currentMedia.value;
    const index = currentIndex.value;
    try {
      const blob = await currentBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileNameFor(media, index, blob.type);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      warningsStore.pushWarning({ severity: 'error', title: t('mediaPreview.saveFailed') });
    }
  }

  async function reveal(): Promise<void> {
    closeMenu();
    const path = currentMedia.value.path;
    if (!path || typeof revealInFolder !== 'function') return;
    try {
      const ok = await revealInFolder(path);
      if (!ok) warningsStore.pushWarning({ severity: 'error', title: t('mediaPreview.revealFailed') });
    } catch {
      warningsStore.pushWarning({ severity: 'error', title: t('mediaPreview.revealFailed') });
    }
  }

  async function openDefault(): Promise<void> {
    closeMenu();
    const path = currentMedia.value.path;
    if (!path || typeof openWithDefaultApp !== 'function') return;
    try {
      const ok = await openWithDefaultApp(path);
      if (!ok) warningsStore.pushWarning({ severity: 'error', title: t('mediaPreview.openFailed') });
    } catch {
      warningsStore.pushWarning({ severity: 'error', title: t('mediaPreview.openFailed') });
    }
  }

  function zoomIn(): void {
    previewHandle?.zoomIn();
  }

  function zoomOut(): void {
    previewHandle?.zoomOut();
  }

  function resetZoom(): void {
    previewHandle?.resetZoom();
  }

  return {
    isImage,
    imageOpened,
    zoomPercent,
    zoomIn,
    zoomOut,
    resetZoom,
    canReveal,
    canOpenDefault,
    hasPath,
    openImages,
    closeImages,
    copyImage,
    copyPath,
    saveAs,
    reveal,
    openDefault,
  };
}
