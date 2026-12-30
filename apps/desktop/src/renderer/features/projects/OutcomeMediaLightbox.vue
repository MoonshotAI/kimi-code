<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Spinner, Tooltip, pushDialog, removeDialog } from '../../ui';
import { projectActions } from '../../client/composables/projectActions';
import AuthMedia from '../chat/AuthMedia.vue';
import { mediaKind, type FileItem } from './fileItems';

const props = defineProps<{
  projectId: string;
  items: readonly FileItem[];
  initialIndex?: number;
}>();
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();

const start = Math.min(Math.max(props.initialIndex ?? 0, 0), Math.max(0, props.items.length - 1));
const currentIndex = ref(start);
const currentItem = computed(() => props.items[currentIndex.value]);
const canPrev = computed(() => currentIndex.value > 0);
const canNext = computed(() => currentIndex.value < props.items.length - 1);
const multiple = computed(() => props.items.length > 1);

const urls = reactive(new Map<string, string>());
const failed = reactive(new Set<string>());
let request: AbortController | undefined;

const currentUrl = computed(() => {
  const item = currentItem.value;
  return item === undefined ? undefined : urls.get(item.key);
});
const currentKind = computed(() => (currentItem.value === undefined ? 'image' : (mediaKind(currentItem.value) ?? 'image')));
const currentFailed = computed(() => {
  const item = currentItem.value;
  return item !== undefined && failed.has(item.key);
});

watch(
  currentItem,
  (item) => {
    request?.abort();
    request = undefined;
    if (item === undefined || urls.has(item.key)) return;
    const controller = new AbortController();
    request = controller;
    void projectActions()
      .downloadFile(props.projectId, item.fileId, {
        signal: controller.signal,
        ...(item.path === undefined ? {} : { path: item.path }),
      })
      .then((blob) => {
        if (controller.signal.aborted) return;
        urls.set(item.key, URL.createObjectURL(blob));
      })
      .catch(() => {
        if (!controller.signal.aborted) failed.add(item.key);
      });
  },
  { immediate: true },
);

const overlayRef = ref<HTMLElement | null>(null);
const closeRef = ref<HTMLButtonElement | null>(null);
const dialogId = Symbol('outcome-media-lightbox');
let previouslyFocused: HTMLElement | null = null;

const FOCUSABLE = 'button:not([disabled]), video[controls]';

function pauseVideos(): void {
  overlayRef.value?.querySelectorAll('video').forEach((video) => video.pause());
}

function close(): void {
  pauseVideos();
  emit('close');
}

function goPrev(): void {
  if (!canPrev.value) return;
  pauseVideos();
  currentIndex.value -= 1;
}

function goNext(): void {
  if (!canNext.value) return;
  pauseVideos();
  currentIndex.value += 1;
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
    return;
  }
  if (e.key === 'ArrowLeft' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    goPrev();
    return;
  }
  if (e.key === 'ArrowRight' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    goNext();
    return;
  }
  if (e.key !== 'Tab' || !overlayRef.value) return;
  const list = overlayRef.value.querySelectorAll<HTMLElement>(FOCUSABLE);
  const first = list[0];
  const last = list[list.length - 1];
  if (!first || !last) return;
  if (!overlayRef.value.contains(document.activeElement)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

onMounted(() => {
  pushDialog(dialogId, true);
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  window.addEventListener('keydown', onKeydown);
  closeRef.value?.focus();
});

onBeforeUnmount(() => {
  request?.abort();
  pauseVideos();
  window.removeEventListener('keydown', onKeydown);
  removeDialog(dialogId);
  for (const url of urls.values()) URL.revokeObjectURL(url);
  previouslyFocused?.focus();
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="overlayRef"
      class="outcome-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="currentItem?.name"
      data-testid="outcome-media-lightbox"
      @mousedown.self="close"
    >
      <Tooltip :text="t('model.close')">
        <button
          ref="closeRef"
          type="button"
          class="outcome-lightbox-close"
          :aria-label="t('model.close')"
          @click="close"
        >
          <Icon name="close" size="sm" />
        </button>
      </Tooltip>
      <button
        v-if="multiple"
        type="button"
        class="outcome-lightbox-nav is-prev"
        :disabled="!canPrev"
        :aria-label="t('mediaPreview.prevImage')"
        :data-hint="t('mediaPreview.prevImage')"
        @click="goPrev"
      >
        <Icon name="chevron-left" size="md" />
      </button>
      <div class="outcome-lightbox-card">
        <div class="outcome-lightbox-frame">
          <AuthMedia
            v-if="currentUrl"
            :key="currentItem!.key"
            :url="currentUrl"
            :kind="currentKind"
            :alt="currentItem?.name"
            media-class="outcome-lightbox-media"
            :controls="currentKind === 'video'"
          />
          <span v-else-if="currentFailed" class="outcome-lightbox-error" role="alert">{{ t('filePreview.errors.loadFailed') }}</span>
          <Spinner v-else />
        </div>
        <div class="outcome-lightbox-caption">
          <span class="outcome-lightbox-name">{{ currentItem?.name }}</span>
          <span v-if="multiple" class="outcome-lightbox-counter">{{ currentIndex + 1 }} / {{ items.length }}</span>
        </div>
      </div>
      <button
        v-if="multiple"
        type="button"
        class="outcome-lightbox-nav is-next"
        :disabled="!canNext"
        :aria-label="t('mediaPreview.nextImage')"
        :data-hint="t('mediaPreview.nextImage')"
        @click="goNext"
      >
        <Icon name="chevron-right" size="md" />
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.outcome-lightbox {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
  padding-top: calc(var(--space-6) + var(--media-preview-top-inset, 0px));
  background: var(--color-scrim-strong);
  -webkit-app-region: no-drag;
}
.outcome-lightbox-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  max-width: min(1200px, calc(100vw - var(--space-6) * 2 - 120px));
  max-height: calc(var(--app-height, 100vh) - var(--space-6) * 2 - var(--media-preview-top-inset, 0px));
}
.outcome-lightbox-frame {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 160px;
  min-height: 120px;
  max-width: 100%;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--color-bg);
  box-shadow: var(--shadow-xl);
}
.outcome-lightbox-media {
  display: block;
  max-width: 100%;
  max-height: calc(var(--app-height, 100vh) - var(--space-6) * 4 - var(--media-preview-top-inset, 0px) - 28px);
  object-fit: contain;
}
.outcome-lightbox-error {
  padding: var(--space-4);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
.outcome-lightbox-caption {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  max-width: 100%;
  color: var(--color-text-on-scrim);
  font-size: var(--text-xs);
}
.outcome-lightbox-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.outcome-lightbox-counter {
  flex: none;
  font-variant-numeric: tabular-nums;
  opacity: 0.75;
}
.outcome-lightbox-close {
  position: fixed;
  top: calc(var(--space-4) + var(--media-preview-top-inset, 0px));
  right: var(--space-6);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  transition: var(--motion-hover);
  z-index: var(--z-modal-dropdown);
}
.outcome-lightbox-close:hover {
  border-color: var(--color-line-strong);
  background: var(--color-surface-sunken);
}
.outcome-lightbox-nav {
  position: fixed;
  top: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  transform: translateY(-50%);
  transition: var(--motion-hover);
  z-index: var(--z-modal-dropdown);
}
.outcome-lightbox-nav.is-prev { left: var(--space-6); }
.outcome-lightbox-nav.is-next { right: var(--space-6); }
.outcome-lightbox-nav:hover:not(:disabled) {
  border-color: var(--color-line-strong);
  background: var(--color-surface-sunken);
}
.outcome-lightbox-nav:disabled {
  opacity: 0.4;
  cursor: default;
}
.outcome-lightbox-close:focus-visible,
.outcome-lightbox-nav:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
</style>
