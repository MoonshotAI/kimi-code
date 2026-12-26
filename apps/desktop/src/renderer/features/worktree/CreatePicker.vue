<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useIsMobile } from '../../client/composables';
import { Icon, Menu } from '../../ui';
import BottomSheet from '../dialogs/BottomSheet.vue';

const props = defineProps<{
  label: string;
  popup: 'menu' | 'dialog';
  panelLabel: string;
  chipClass: string;
  panelClass: string;
  panelWidth?: number;
  activeDescendant?: string;
  /**
   * Inside a modal dialog: the panel floats above the dialog instead of being clipped by it,
   * and Escape or a press outside closes only the panel.
   */
  inDialog?: boolean;
}>();

const emit = defineEmits<{
  panelKeydown: [event: KeyboardEvent];
}>();

const open = defineModel<boolean>('open', { default: false });
const isMobile = useIsMobile();

const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 4;
const ALIGN_MARGIN = 16;

const anchorRef = ref<HTMLElement | null>(null);
const panelRef = ref<InstanceType<typeof Menu> | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const up = ref(false);
const alignRight = ref(false);
const maxHeight = ref<number | null>(null);
const floatAt = ref<{ top?: number; bottom?: number; left?: number; right?: number } | null>(null);
const panelStyle = computed(() => ({
  ...(props.inDialog && floatAt.value !== null
    ? {
        top: floatAt.value.top === undefined ? 'auto' : `${floatAt.value.top}px`,
        bottom: floatAt.value.bottom === undefined ? 'auto' : `${floatAt.value.bottom}px`,
        left: floatAt.value.left === undefined ? 'auto' : `${floatAt.value.left}px`,
        right: floatAt.value.right === undefined ? 'auto' : `${floatAt.value.right}px`,
      }
    : {}),
  maxHeight: maxHeight.value === null ? undefined : `${maxHeight.value}px`,
  transformOrigin: `${up.value ? 'bottom' : 'top'} ${alignRight.value ? 'right' : 'left'}`,
  '--menu-pop-shift': up.value ? 'var(--space-05)' : undefined,
}));

function place(): void {
  const el = anchorRef.value;
  if (el === null) return;
  const rect = el.getBoundingClientRect();
  const port = el.closest('.panes')?.getBoundingClientRect();
  const top = port?.top ?? 0;
  const bottom = port?.bottom ?? window.innerHeight;
  const below = bottom - rect.bottom - ANCHOR_GAP - VIEWPORT_MARGIN;
  const above = rect.top - top - ANCHOR_GAP - VIEWPORT_MARGIN;
  up.value = below < 200 && above > below;
  const available = Math.floor(up.value ? above : below);
  maxHeight.value = available > 0 ? available : null;
  const width = props.panelWidth;
  alignRight.value =
    width !== undefined && rect.left + width > window.innerWidth - ALIGN_MARGIN && rect.right >= width;
  if (!props.inDialog) return;
  // In a dialog the chip ends its line, so the panel lines up with the chip's right edge when there is room.
  const panelWidth = Math.min(width ?? 0, window.innerWidth - 2 * VIEWPORT_MARGIN);
  alignRight.value = rect.right - panelWidth >= VIEWPORT_MARGIN;
  floatAt.value = {
    ...(up.value ? { bottom: window.innerHeight - rect.top + ANCHOR_GAP } : { top: rect.bottom + ANCHOR_GAP }),
    ...(alignRight.value
      ? { right: Math.round(window.innerWidth - rect.right) }
      : { left: Math.round(Math.max(VIEWPORT_MARGIN, Math.min(rect.left, window.innerWidth - VIEWPORT_MARGIN - panelWidth))) }),
  };
}

function onPointerDown(event: MouseEvent): void {
  const target = event.target as Node | null;
  if (target === null) return;
  if (anchorRef.value?.contains(target)) return;
  if (props.inDialog) {
    if (panelRef.value?.el?.contains(target)) return;
    // Keep the press from reaching the dialog's backdrop, which would close the dialog too.
    event.stopPropagation();
    close();
    setTimeout(() => {
      if (document.activeElement === null || document.activeElement === document.body) triggerRef.value?.focus();
    });
    return;
  }
  close();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  close({ focusTrigger: true });
}

function onScroll(event: Event): void {
  const target = event.target as Node | null;
  if (target !== null && panelRef.value?.el?.contains(target)) return;
  place();
}

function listen(active: boolean): void {
  if (typeof document === 'undefined') return;
  document.removeEventListener('mousedown', onPointerDown, true);
  document.removeEventListener('keydown', onKeydown, true);
  document.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', place);
  if (!active) return;
  if (isMobile.value) {
    document.addEventListener('keydown', onKeydown, true);
    return;
  }
  document.addEventListener('mousedown', onPointerDown, true);
  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('resize', place);
  if (props.inDialog) document.addEventListener('scroll', onScroll, true);
}

watch([open, isMobile], ([isOpen, mobile]) => listen(isOpen && (!mobile || props.inDialog)));
watch(isMobile, () => close());
onScopeDispose(() => listen(false));

function toggle(): void {
  if (open.value) {
    close();
    return;
  }
  if (!isMobile.value) place();
  open.value = true;
}

function close(options?: { focusTrigger?: boolean }): void {
  if (!open.value) return;
  open.value = false;
  if (options?.focusTrigger === true) triggerRef.value?.focus();
}

function focusPanel(): void {
  if (isMobile.value) return;
  panelRef.value?.el?.focus({ preventScroll: true });
}

defineExpose({ close, focusPanel });
</script>

<template>
  <div ref="anchorRef" data-create-picker>
    <button
      ref="triggerRef"
      type="button"
      class="chip-trigger cp-chip"
      :class="[chipClass, { open }]"
      :aria-haspopup="isMobile ? 'dialog' : popup"
      :aria-expanded="open"
      :aria-label="label"
      @click.stop="toggle"
    >
      <slot name="chip" />
      <Icon class="chip-trigger-chev" name="chevron-down" size="sm" />
    </button>
    <slot name="extra" />
    <Teleport v-if="!isMobile" to="body" :disabled="!inDialog">
      <Transition name="ui-menu-pop">
        <Menu
          v-if="open"
          ref="panelRef"
          class="cp-panel"
          :class="[panelClass, { up, 'align-right': alignRight && !inDialog, 'is-floating': inDialog }]"
          :style="panelStyle"
          :role="popup"
          tabindex="-1"
          :aria-label="panelLabel"
          :aria-activedescendant="activeDescendant"
          @keydown="emit('panelKeydown', $event)"
        >
          <slot />
        </Menu>
      </Transition>
    </Teleport>
    <Teleport v-else to="body">
      <BottomSheet v-model="open" :class="{ 'cp-sheet-in-dialog': inDialog }" :title="panelLabel" :body-scroll="false">
        <div
          class="cp-sheet"
          :class="panelClass"
          :role="popup === 'menu' ? 'menu' : undefined"
          :aria-label="popup === 'menu' ? panelLabel : undefined"
          @keydown="emit('panelKeydown', $event)"
        >
          <slot />
        </div>
      </BottomSheet>
    </Teleport>
  </div>
</template>

<style scoped src="../lib/chip-trigger.css"></style>
<style scoped>
[data-create-picker] {
  position: relative;
  display: flex;
  font-family: var(--font-ui);
}
.cp-chip {
  min-width: 0;
  white-space: nowrap;
}
.cp-panel {
  position: absolute;
  top: calc(100% + var(--space-1));
  left: 0;
  z-index: var(--z-dropdown);
  box-sizing: border-box;
}
.cp-panel:focus {
  outline: none;
}
.cp-panel.align-right {
  right: 0;
  left: auto;
}
.cp-panel.up {
  top: auto;
  bottom: calc(100% + var(--space-1));
}
.cp-panel.is-floating {
  position: fixed;
  z-index: var(--z-modal-dropdown);
}
.cp-sheet-in-dialog {
  z-index: var(--z-modal-dropdown);
}
.cp-sheet {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-height: 0;
  max-height: 100%;
  padding: 0 var(--space-2) max(var(--space-2), var(--safe-bottom, 0px));
  font-family: var(--font-ui);
}
</style>
