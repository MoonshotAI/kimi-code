<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthMedia from './AuthMedia.vue';
import { Icon, IconButton, Menu, MenuItem, Tooltip, openDialogCount } from '../../ui';
import { useMediaPreview } from '../../client/composables';
import type { ToolMedia } from '../../core/client/types';

const props = defineProps<{
  media: ToolMedia;
  originImg?: HTMLImageElement | null;
  images?: ToolMedia[];
  index?: number;
}>();
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const {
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
} = useMediaPreview({ props, t, openMenu, closeMenu, onClose: () => emit('close') });

const caption = computed(() => props.media.path ?? props.media.name ?? null);

const dialogLabel = computed(
  () =>
    caption.value ??
    (props.media.kind === 'video' ? t('composer.attachmentVideo') : t('composer.attachmentImage')),
);

const overlayRef = ref<HTMLElement | null>(null);
const closeRef = ref<HTMLButtonElement | null>(null);
let previouslyFocused: HTMLElement | null = null;

const menuPos = ref<{ x: number; y: number } | null>(null);
const menuBoxRef = ref<HTMLElement | null>(null);
let focusBeforeMenu: HTMLElement | null = null;
const menuStyle = computed(() => {
  if (!menuPos.value) return {};
  const x = Math.min(menuPos.value.x, window.innerWidth - 200);
  const y = Math.min(menuPos.value.y, window.innerHeight - 180);
  return { left: `${Math.max(8, x)}px`, top: `${Math.max(8, y)}px` };
});

function openMenu(pos: { x: number; y: number }): void {
  focusBeforeMenu = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  menuPos.value = pos;
  void nextTick(() => {
    menuBoxRef.value?.querySelector<HTMLElement>('.ui-menu-item')?.focus();
  });
}
function closeMenu(): void {
  if (menuPos.value !== null) {
    menuPos.value = null;
    if (focusBeforeMenu?.isConnected) focusBeforeMenu.focus();
    focusBeforeMenu = null;
  }
}
function onWindowPointerDown(e: PointerEvent): void {
  const target = e.target as HTMLElement | null;
  if (!target?.closest('.media-preview-menu')) closeMenu();
}
function onWindowKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopImmediatePropagation();
  closeMenu();
}
function onMenuKeydown(e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Tab') return;
  e.preventDefault();
  const items = Array.from(menuBoxRef.value?.querySelectorAll<HTMLElement>('.ui-menu-item') ?? []);
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLElement);
  const forward = e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey);
  const next = forward ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
  items[next]?.focus();
}

const FOCUSABLE = 'button:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])';

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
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

watch(menuPos, (pos) => {
  if (pos) {
    window.addEventListener('pointerdown', onWindowPointerDown, true);
    window.addEventListener('keydown', onWindowKeydown, true);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
  } else {
    window.removeEventListener('pointerdown', onWindowPointerDown, true);
    window.removeEventListener('keydown', onWindowKeydown, true);
    window.removeEventListener('resize', closeMenu);
    window.removeEventListener('blur', closeMenu);
  }
});

function detachMenuListeners(): void {
  window.removeEventListener('pointerdown', onWindowPointerDown, true);
  window.removeEventListener('keydown', onWindowKeydown, true);
  window.removeEventListener('resize', closeMenu);
  window.removeEventListener('blur', closeMenu);
}

onMounted(() => {
  if (isImage.value) {
    openImages();
    return;
  }
  openDialogCount.value += 1;
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  window.addEventListener('keydown', onKeydown);
  closeRef.value?.focus();
});

onBeforeUnmount(() => {
  detachMenuListeners();
  if (closeImages()) return;
  openDialogCount.value = Math.max(0, openDialogCount.value - 1);
  window.removeEventListener('keydown', onKeydown);
  previouslyFocused?.focus();
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="!isImage"
      ref="overlayRef"
      class="media-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="dialogLabel"
      @mousedown.self="emit('close')"
    >
      <Tooltip :text="t('model.close')">
        <button
          ref="closeRef"
          type="button"
          class="media-lightbox-close"
          :aria-label="t('model.close')"
          @click="emit('close')"
        >
          <Icon name="close" size="sm" />
        </button>
      </Tooltip>
      <div class="media-lightbox-card">
        <div class="media-lightbox-frame">
          <AuthMedia
            :url="media.url"
            :kind="media.kind === 'video' ? 'video' : 'image'"
            :file-id="media.fileId"
            :session-id="media.sessionId"
            media-class="media-lightbox-media"
            :controls="media.kind === 'video'"
          />
        </div>
        <div v-if="caption" class="media-lightbox-name">{{ caption }}</div>
      </div>
    </div>
    <div v-else-if="imageOpened" class="media-lightbox-toolbar">
      <IconButton :label="t('mediaPreview.zoomOut')" :tooltip="t('mediaPreview.zoomOut')" @click="zoomOut">
        <Icon name="minus" size="md" />
      </IconButton>
      <Tooltip :text="t('mediaPreview.zoomFit')">
        <button
          type="button"
          class="media-lightbox-zoom-fit"
          :aria-label="t('mediaPreview.zoomFit')"
          @click="resetZoom"
        >
          {{ zoomPercent }}%
        </button>
      </Tooltip>
      <IconButton :label="t('mediaPreview.zoomIn')" :tooltip="t('mediaPreview.zoomIn')" @click="zoomIn">
        <Icon name="plus" size="md" />
      </IconButton>
      <IconButton :label="t('mediaPreview.copyImage')" :tooltip="t('mediaPreview.copyImage')" @click="copyImage">
        <Icon name="copy" size="md" />
      </IconButton>
      <IconButton :label="t('mediaPreview.saveAs')" :tooltip="t('mediaPreview.saveAs')" @click="saveAs">
        <Icon name="download" size="md" />
      </IconButton>
      <IconButton v-if="canReveal" :label="t('mediaPreview.reveal')" :tooltip="t('mediaPreview.reveal')" @click="reveal">
        <Icon name="folder" size="md" />
      </IconButton>
      <IconButton v-if="canOpenDefault" :label="t('mediaPreview.openDefault')" :tooltip="t('mediaPreview.openDefault')" @click="openDefault">
        <Icon name="external-link" size="md" />
      </IconButton>
      <IconButton :label="t('model.close')" :tooltip="t('model.close')" @click="emit('close')">
        <Icon name="close" size="md" />
      </IconButton>
    </div>
    <div
      v-if="isImage && menuPos"
      ref="menuBoxRef"
      class="ui-menu-floating media-preview-menu"
      :style="menuStyle"
      @keydown="onMenuKeydown"
    >
      <Menu>
        <MenuItem @click="copyImage"><Icon name="copy" size="md" class="mpm-icon" />{{ t('mediaPreview.copyImage') }}</MenuItem>
        <MenuItem v-if="hasPath" @click="copyPath"><Icon name="link" size="md" class="mpm-icon" />{{ t('mediaPreview.copyPath') }}</MenuItem>
        <MenuItem @click="saveAs"><Icon name="download" size="md" class="mpm-icon" />{{ t('mediaPreview.saveAs') }}</MenuItem>
        <MenuItem v-if="canReveal" @click="reveal"><Icon name="folder" size="md" class="mpm-icon" />{{ t('mediaPreview.reveal') }}</MenuItem>
        <MenuItem v-if="canOpenDefault" @click="openDefault"><Icon name="external-link" size="md" class="mpm-icon" />{{ t('mediaPreview.openDefault') }}</MenuItem>
      </Menu>
    </div>
  </Teleport>
</template>

<style scoped>
.media-lightbox {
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
.media-lightbox-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  max-width: min(960px, calc(100vw - var(--space-6) * 2));
  max-height: calc(var(--app-height, 100vh) - var(--space-6) * 2 - var(--media-preview-top-inset, 0px));
}
.media-lightbox-frame {
  max-width: 100%;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--color-bg);
  box-shadow: var(--shadow-xl);
}
.media-lightbox-media {
  display: block;
  max-width: 100%;
  max-height: calc(var(--app-height, 100vh) - var(--space-6) * 4 - var(--media-preview-top-inset, 0px));
  object-fit: contain;
}
.media-lightbox-name {
  max-width: 100%;
  color: var(--color-text-on-scrim);
  font-size: var(--text-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.media-lightbox-close {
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
  z-index: var(--z-modal-dropdown);
  -webkit-app-region: no-drag;
}
.media-lightbox-close::before {
  content: '';
  position: absolute;
  inset: -6px;
}
.media-lightbox-close:hover {
  border-color: var(--color-line-strong);
  background: var(--color-surface-sunken);
}
.media-lightbox-toolbar {
  position: fixed;
  top: calc(var(--space-4) + var(--media-preview-top-inset, 0px));
  right: var(--space-6);
  z-index: var(--z-modal-dropdown);
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-sm);
  -webkit-app-region: no-drag;
}
.media-lightbox-zoom-fit {
  height: 32px;
  min-width: 52px;
  padding: 0 var(--space-2);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: var(--motion-hover);
}
.media-lightbox-zoom-fit:hover {
  background: var(--color-hover);
  color: var(--color-text);
}
.media-lightbox-zoom-fit:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.media-preview-menu {
  z-index: var(--z-modal-dropdown);
  -webkit-app-region: no-drag;
}
.mpm-icon {
  flex: none;
  color: var(--color-text-muted);
}
.media-lightbox-close:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
</style>
