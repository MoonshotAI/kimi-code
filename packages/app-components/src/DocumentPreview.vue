<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useIsDark } from '@moonshot-ai/app-core/composables';
import { basename, logWarn } from '@moonshot-ai/app-core/lib';
import { getDocumentPreviewKind } from '@moonshot-ai/app-core/preview';
import { Spinner } from '@moonshot-ai/app-ui';
import type { FileViewer, PdfPluginOptions, PreviewPlugin } from '@open-file-viewer/core';
import { resolveDocumentPreviewAssetRoot } from './lib/documentPreviewAssets';

const props = defineProps<{ blob?: Blob; mediaUrl?: string; path: string; mime?: string; active?: boolean }>();
const { locale, t } = useI18n();
const isDark = useIsDark();
const container = ref<HTMLElement | null>(null);
const loading = ref(true);
const failed = ref(false);
const mediaElements = shallowRef<HTMLMediaElement[]>([]);
const kind = computed(() => getDocumentPreviewKind(props.path, props.mime));
const mediaPreview = computed(() => kind.value === 'audio' || kind.value === 'video');
const failureMessage = computed(() => {
  if (mediaPreview.value) return t('filePreview.mediaFailed');
  if (kind.value === 'image') return t('filePreview.imageFailed');
  return t('filePreview.documentFailed');
});

watch(() => props.active, (active) => {
  if (active === false) {
    for (const media of mediaElements.value) media.pause();
  }
}, { flush: 'sync' });

watch(
  () => [container.value, props.blob, props.mediaUrl, props.path, props.mime, locale.value, isDark.value] as const,
  async ([host, blob, mediaUrl, path, mime, language, dark], _, onCleanup) => {
    if (host === null) return;
    let active = true;
    let viewer: FileViewer | null = null;
    const previewKind = getDocumentPreviewKind(path, mime);
    const boundary = document.createElement('div');
    boundary.className = 'document-preview-boundary';
    const isolated = previewKind === 'docx';
    const renderRoot = isolated ? boundary.attachShadow({ mode: 'open' }) : boundary;
    if (isolated) {
      boundary.classList.add('fp-body');
      boundary.setAttribute('data-panel-content', '');
      boundary.setAttribute('data-quote-display-lines', '');
    }
    const surface = document.createElement('div');
    surface.className = 'document-preview-surface';
    surface.style.cssText = 'height:100%;min-width:0;min-height:0;flex:1';
    renderRoot.append(surface);
    host.replaceChildren(boundary);
    loading.value = true;
    failed.value = false;
    onCleanup(() => {
      active = false;
      viewer?.destroy();
      boundary.remove();
    });
    try {
      const [{ createViewer, officePlugin, pdfPlugin, imagePlugin, audioPlugin, videoPlugin }, styleText] = await Promise.all([
        import('./lib/documentViewer'),
        isolated
          ? import('@open-file-viewer/core/style.css?inline').then(module => module.default)
          : import('@open-file-viewer/core/style.css').then(() => undefined),
      ]);
      if (!active) return;
      if (styleText !== undefined) {
        const style = document.createElement('style');
        style.textContent = `${styleText}\n.ofv-toolbar { user-select: none; }`;
        renderRoot.prepend(style);
      }
      const assetRoot = resolveDocumentPreviewAssetRoot(
        import.meta.url,
        new URL(import.meta.env.BASE_URL, document.baseURI),
        import.meta.env.PROD,
      );
      const pdf: PdfPluginOptions = {
        workerSrc: new URL('build/pdf.worker.min.mjs', assetRoot).href,
        legacyWorkerSrc: new URL('legacy/build/pdf.worker.min.mjs', assetRoot).href,
        cMapUrl: new URL('cmaps/', assetRoot).href,
        standardFontDataUrl: new URL('standard_fonts/', assetRoot).href,
        wasmUrl: new URL('wasm/', assetRoot).href,
        webFallbackScripts: 'never',
      };
      const playback = previewKind === 'audio' || previewKind === 'video';
      const visualMedia = playback || previewKind === 'image';
      const source = playback ? mediaUrl : blob ?? mediaUrl;
      if (source === undefined) throw new Error('Preview source is unavailable');
      const selectedPlugin = previewKind === 'image' ? imagePlugin()
        : previewKind === 'audio' ? audioPlugin()
          : previewKind === 'video' ? videoPlugin({ controlsList: 'nodownload' })
            : previewKind === 'pdf' ? pdfPlugin(pdf)
              : officePlugin({ pdf, docx: { renderAltChunks: false } });
      const plugins: PreviewPlugin[] = [{
        ...selectedPlugin,
        async render(context) {
          context.viewport.classList.add('fp-body');
          context.viewport.setAttribute('data-panel-content', '');
          if (!visualMedia) context.viewport.setAttribute('data-quote-display-lines', '');
          const onMediaError = (event: Event) => {
            if (!(event.target instanceof HTMLMediaElement || event.target instanceof HTMLImageElement)) return;
            event.stopImmediatePropagation();
            if (!active) return;
            loading.value = false;
            failed.value = true;
            if (event.target instanceof HTMLMediaElement) event.target.pause();
          };
          const onMetadata = () => {
            if (active) loading.value = false;
          };
          const onPlay = (event: Event) => {
            if (props.active === false && event.target instanceof HTMLMediaElement) event.target.pause();
          };
          if (visualMedia) context.viewport.addEventListener('error', onMediaError, true);
          context.viewport.addEventListener('loadedmetadata', onMetadata, true);
          context.viewport.addEventListener('play', onPlay, true);
          const instance = await selectedPlugin.render(context);
          const elements = [...context.viewport.querySelectorAll<HTMLMediaElement>('audio,video')];
          if (active) mediaElements.value = elements;
          if (active && playback && elements.some((media) => media.readyState >= HTMLMediaElement.HAVE_METADATA)) loading.value = false;
          for (const media of elements) {
            media.setAttribute('controlslist', 'nodownload');
            if (props.active === false) media.pause();
          }
          return {
            ...instance,
            destroy() {
              context.viewport.removeEventListener('error', onMediaError, true);
              context.viewport.removeEventListener('loadedmetadata', onMetadata, true);
              context.viewport.removeEventListener('play', onPlay, true);
              for (const media of elements) {
                media.pause();
                media.removeAttribute('src');
                media.load();
              }
              if (mediaElements.value === elements) mediaElements.value = [];
              instance.destroy();
            },
          };
        },
      }];
      const fileName = basename(path);
      viewer = createViewer({
        container: surface,
        file: source,
        fileName: previewKind === 'csv' && !fileName.toLowerCase().endsWith('.csv') ? `${fileName}.csv` : fileName,
        mimeType: mime,
        width: '100%',
        height: '100%',
        theme: dark ? 'dark' : 'light',
        locale: language.startsWith('zh') ? 'zh-CN' : 'en-US',
        plugins,
        fallback: 'custom',
        renderFallback() {
          return { destroy() {} };
        },
        toolbar: {
          zoom: previewKind !== 'audio',
          rotate: previewKind === 'pdf' || previewKind === 'image' || previewKind === 'video',
          fullscreen: previewKind !== 'audio',
          download: false,
          search: false,
          print: false,
        },
        onLoad() {
          if (active && !playback) loading.value = false;
        },
        onError() {
          if (!active) return;
          loading.value = false;
          failed.value = true;
        },
        onUnsupported() {
          if (!active) return;
          loading.value = false;
          failed.value = true;
        },
      });
    } catch (error) {
      if (!active) return;
      logWarn('Document preview initialization failed', error);
      loading.value = false;
      failed.value = true;
    }
  },
  { flush: 'post' },
);
</script>

<template>
  <div class="document-preview">
    <div v-if="loading" class="document-preview-status" role="status">
      <Spinner size="sm" aria-hidden="true" />
      <span>{{ t('filePreview.loading') }}</span>
    </div>
    <div v-if="failed" class="document-preview-status" role="alert">
      {{ failureMessage }}
    </div>
    <div ref="container" class="document-preview-container" :class="{ 'document-preview-hidden': failed }" />
  </div>
</template>

<style scoped>
.document-preview {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
}
.document-preview-container,
.document-preview-container :deep(.document-preview-boundary),
.document-preview-container :deep(.document-preview-surface) {
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
}
.document-preview-container {
  contain: layout paint;
  isolation: isolate;
  overflow: hidden;
}
.document-preview-container :deep(.fp-body) {
  min-width: 0;
  min-height: 0;
}
.document-preview-container :deep(.fp-body :is(button, input, select, nav, [role='toolbar'])),
.document-preview-container :deep(.fp-body :is(div, nav):has(> :is(button, input, select)):not(:has(table, canvas, article))) {
  user-select: none;
}
.document-preview-status {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  padding: 16px;
  color: var(--text-secondary);
}
.document-preview-hidden {
  display: none;
}
</style>
