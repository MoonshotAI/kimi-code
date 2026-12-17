<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Checkbox, computeSelectMenuLayout, Icon, Menu, shouldBlockBehindScroll } from '@moonshot-ai/app-ui';
import { providerDisplayName } from '@moonshot-ai/app-core/lib';
import { modelsStore } from '@moonshot-ai/app-client/stores';

export type SecondaryModelGroup = { provider: string; options: Array<{ id: string; label: string }> };

const props = withDefaults(defineProps<{
  summary: string;
  placeholder?: boolean;
  preventClose?: boolean;
  error?: boolean;
  followMain: boolean;
  selected: readonly string[];
  allProviders?: readonly string[];
  groups: SecondaryModelGroup[];
}>(), {
  placeholder: false,
  preventClose: false,
  error: false,
  allProviders: () => [],
});

const emit = defineEmits<{
  openChange: [open: boolean];
  discard: [];
  toggleFollow: [];
  toggleModel: [alias: string];
  toggleProvider: [provider: string];
}>();

const FOLLOW_ID = '__follow_main__';
const PROVIDER_PREFIX = '__provider_all__:';
const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;
const MIN_MENU_WIDTH = 268;
const FLASH_DURATION_MS = 450;

const { t } = useI18n();
const providerCatalog = modelsStore();

const rootRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuSurfaceRef = ref<InstanceType<typeof Menu> | null>(null);
const menuRef = computed(() => menuSurfaceRef.value?.el ?? null);
const open = ref(false);
const flashing = ref(false);
const flipUp = ref(false);
const menuStyle = ref<Record<string, string>>({});
const activeIndex = ref(0);
const menuId = `sm-picker-${Math.random().toString(36).slice(2, 9)}`;
let gestureInMenu = false;
let outsidePointerPending = false;
let flashTimer: ReturnType<typeof setTimeout> | undefined;
let outsideCloseCheckTimer: ReturnType<typeof setTimeout> | undefined;

const selectedSet = computed(() => new Set(props.selected));
const allProviderSet = computed(() => new Set(props.allProviders));
const optionIds = computed(() => [
  FOLLOW_ID,
  ...props.groups.flatMap((group) => [
    ...(group.provider.length > 0 ? [`${PROVIDER_PREFIX}${group.provider}`] : []),
    ...group.options.map((option) => option.id),
  ]),
]);

function isSelected(id: string): boolean {
  if (id === FOLLOW_ID) return props.followMain;
  if (id.startsWith(PROVIDER_PREFIX)) return allProviderSet.value.has(id.slice(PROVIDER_PREFIX.length));
  return selectedSet.value.has(id);
}

function isProviderIndeterminate(group: SecondaryModelGroup): boolean {
  if (allProviderSet.value.has(group.provider) || group.options.length === 0) return false;
  return group.options.some((option) => selectedSet.value.has(option.id));
}

function isElementHidden(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return true;
  for (let cur: HTMLElement | null = el; cur; cur = cur.parentElement) {
    if (cur.hidden || cur.style.display === 'none') return true;
    if (typeof window !== 'undefined' && window.getComputedStyle(cur).display === 'none') {
      return true;
    }
  }
  return false;
}

function clearFlash(): void {
  if (flashTimer !== undefined) {
    clearTimeout(flashTimer);
    flashTimer = undefined;
  }
  flashing.value = false;
}

function clearOutsideCloseCheck(): void {
  outsidePointerPending = false;
  if (outsideCloseCheckTimer !== undefined) {
    clearTimeout(outsideCloseCheckTimer);
    outsideCloseCheckTimer = undefined;
  }
}

function rejectClose(): void {
  if (flashTimer !== undefined) clearTimeout(flashTimer);
  flashing.value = true;
  rootRef.value?.getAnimations?.({ subtree: true }).forEach((animation) => {
    animation.cancel();
    animation.play();
  });
  flashTimer = setTimeout(() => {
    flashTimer = undefined;
    flashing.value = false;
  }, FLASH_DURATION_MS);
}

function positionMenu(): void {
  const trigger = triggerRef.value;
  const menu = menuRef.value;
  if (!trigger || !menu) return;
  menu.style.maxHeight = '';
  const layout = computeSelectMenuLayout({
    anchor: trigger.getBoundingClientRect(),
    menuHeight: menu.offsetHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    gap: MENU_GAP,
    margin: VIEWPORT_MARGIN,
    minWidth: MIN_MENU_WIDTH,
  });
  flipUp.value = layout.flipUp;
  menuStyle.value = layout.style;
}

function scrollActiveIntoView(): void {
  void nextTick(() => {
    menuRef.value
      ?.querySelector('.sm-picker__option.is-active')
      ?.scrollIntoView({ block: 'nearest' });
  });
}

function openMenu(): void {
  if (open.value) return;
  open.value = true;
  const firstSelected = optionIds.value.findIndex((id) => isSelected(id));
  activeIndex.value = firstSelected >= 0 ? firstSelected : 0;
  void nextTick(positionMenu);
}

function closeMenu({ restoreFocus = false } = {}): void {
  if (!open.value) return;
  clearOutsideCloseCheck();
  clearFlash();
  open.value = false;
  if (restoreFocus) void nextTick(() => triggerRef.value?.focus());
}

function discardAndClose({ restoreFocus = false } = {}): void {
  if (!open.value) return;
  const shouldDiscard = props.preventClose;
  closeMenu({ restoreFocus });
  if (shouldDiscard) emit('discard');
}

function toggleMenu(): void {
  if (open.value) {
    if (props.preventClose) rejectClose();
    else closeMenu();
  } else {
    openMenu();
  }
}

function activate(id: string): void {
  const index = optionIds.value.indexOf(id);
  if (index >= 0) activeIndex.value = index;
  if (id === FOLLOW_ID) emit('toggleFollow');
  else if (id.startsWith(PROVIDER_PREFIX)) emit('toggleProvider', id.slice(PROVIDER_PREFIX.length));
  else emit('toggleModel', id);
}

function moveActive(delta: 1 | -1): void {
  const list = optionIds.value;
  if (list.length === 0) return;
  activeIndex.value = (activeIndex.value + delta + list.length) % list.length;
  scrollActiveIntoView();
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value) {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault();
      openMenu();
    }
    return;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveActive(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveActive(-1);
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    const list = optionIds.value;
    if (list.length > 0) {
      activeIndex.value = event.key === 'Home' ? 0 : list.length - 1;
      scrollActiveIntoView();
    }
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const id = optionIds.value[activeIndex.value];
    if (id !== undefined) activate(id);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    discardAndClose({ restoreFocus: true });
  } else if (event.key === 'Tab') {
    if (props.preventClose) {
      event.preventDefault();
      rejectClose();
    } else {
      closeMenu();
    }
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target as Node;
  if (rootRef.value?.contains(target) || menuRef.value?.contains(target)) return;
  if (props.preventClose) {
    outsidePointerPending = true;
    return;
  }
  closeMenu();
}

function onMenuPointerDown(): void {
  gestureInMenu = true;
}

function onPointerSettled(): void {
  const wasInMenu = gestureInMenu;
  gestureInMenu = false;
  if (wasInMenu && open.value) {
    triggerRef.value?.focus({ preventScroll: true });
    return;
  }
  if (!outsidePointerPending) return;
  outsidePointerPending = false;
  if (!open.value || !props.preventClose) return;
  if (outsideCloseCheckTimer !== undefined) clearTimeout(outsideCloseCheckTimer);
  outsideCloseCheckTimer = setTimeout(() => {
    outsideCloseCheckTimer = undefined;
    if (!open.value || !props.preventClose) return;
    if (isElementHidden(rootRef.value)) {
      discardAndClose();
      return;
    }
    rejectClose();
    triggerRef.value?.focus({ preventScroll: true });
  }, 0);
}

function onFocusOut(event: FocusEvent): void {
  if (gestureInMenu || props.preventClose) return;
  const to = event.relatedTarget;
  if (to instanceof Node && (rootRef.value?.contains(to) || menuRef.value?.contains(to))) return;
  requestAnimationFrame(() => {
    if (!open.value || gestureInMenu || props.preventClose) return;
    const active = document.activeElement;
    if (active && (rootRef.value?.contains(active) || menuRef.value?.contains(active))) return;
    closeMenu();
  });
}

function onDocumentScroll(event: Event): void {
  if (!open.value || menuRef.value?.contains(event.target as Node)) return;
  positionMenu();
}

function onWindowResize(): void {
  if (open.value) positionMenu();
}

function onWheelOrTouch(event: Event): void {
  if (!open.value) return;
  if (shouldBlockBehindScroll(event.target, menuRef.value)) event.preventDefault();
}

let triggerResizeObserver: ResizeObserver | undefined;
let ancestorMutationObserver: MutationObserver | undefined;

function disconnectOpenObservers(): void {
  triggerResizeObserver?.disconnect();
  triggerResizeObserver = undefined;
  ancestorMutationObserver?.disconnect();
  ancestorMutationObserver = undefined;
}

function checkHiddenWhileOpen(): void {
  if (open.value && isElementHidden(rootRef.value)) {
    discardAndClose();
  }
}

watch(
  () => props.preventClose,
  (blocked) => {
    if (!blocked) {
      clearOutsideCloseCheck();
      clearFlash();
    }
  },
);

watch(
  () => [props.summary, props.groups, props.selected.length, props.allProviders.length],
  () => {
    if (open.value) void nextTick(positionMenu);
  },
);

watch(open, (isOpen) => {
  emit('openChange', isOpen);
  disconnectOpenObservers();
  if (!isOpen) return;
  if (triggerRef.value && typeof ResizeObserver !== 'undefined') {
    triggerResizeObserver = new ResizeObserver(() => {
      if (!open.value) return;
      if (isElementHidden(rootRef.value)) discardAndClose();
      else positionMenu();
    });
    triggerResizeObserver.observe(triggerRef.value);
  }
  if (rootRef.value && typeof MutationObserver !== 'undefined') {
    ancestorMutationObserver = new MutationObserver(checkHiddenWhileOpen);
    for (let cur: HTMLElement | null = rootRef.value; cur; cur = cur.parentElement) {
      ancestorMutationObserver.observe(cur, {
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden'],
      });
    }
  }
});

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('pointerup', onPointerSettled);
  document.addEventListener('pointercancel', onPointerSettled);
  document.addEventListener('scroll', onDocumentScroll, true);
  document.addEventListener('wheel', onWheelOrTouch, { capture: true, passive: false });
  document.addEventListener('touchmove', onWheelOrTouch, { capture: true, passive: false });
  window.addEventListener('resize', onWindowResize);
});
onBeforeUnmount(() => {
  if (open.value) {
    const shouldDiscard = props.preventClose;
    open.value = false;
    emit('openChange', false);
    if (shouldDiscard) emit('discard');
  }
});
onUnmounted(() => {
  disconnectOpenObservers();
  clearOutsideCloseCheck();
  clearFlash();
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  document.removeEventListener('pointerup', onPointerSettled);
  document.removeEventListener('pointercancel', onPointerSettled);
  document.removeEventListener('scroll', onDocumentScroll, true);
  document.removeEventListener('wheel', onWheelOrTouch, { capture: true });
  document.removeEventListener('touchmove', onWheelOrTouch, { capture: true });
  window.removeEventListener('resize', onWindowResize);
});
</script>

<template>
  <div
    ref="rootRef"
    class="sm-picker"
    :class="{
      'is-open': open,
      'is-placeholder': placeholder,
      'is-flashing': flashing,
      'has-error': error,
    }"
  >
    <button
      ref="triggerRef"
      class="sm-picker__trigger"
      type="button"
      role="combobox"
      :aria-controls="menuId"
      :aria-expanded="open"
      :aria-invalid="error || flashing || undefined"
      aria-haspopup="listbox"
      :aria-label="t('settings.secondaryModelCandidates')"
      @click="toggleMenu"
      @keydown="onKeydown"
      @focusout="onFocusOut"
    >
      <span class="sm-picker__value">
        <span class="sm-picker__value-text">{{ summary }}</span>
      </span>
      <Icon class="sm-picker__chevron" name="chevron-down" size="sm" />
    </button>

    <Teleport to="body">
      <Menu
        v-if="open"
        :id="menuId"
        ref="menuSurfaceRef"
        class="sm-picker__menu"
        :class="{ 'sm-picker__menu--up': flipUp }"
        :style="menuStyle"
        role="listbox"
        :aria-multiselectable="true"
        :aria-label="t('settings.secondaryModelCandidates')"
        @pointerdown="onMenuPointerDown"
        @keydown="onKeydown"
        @focusout="onFocusOut"
      >
        <div class="sm-picker__models">
          <button
            class="sm-picker__option"
            :class="{
              'is-selected': followMain,
              'is-active': activeIndex === 0,
            }"
            type="button"
            role="option"
            :aria-selected="followMain"
            @mousedown.prevent
            @mouseenter="activeIndex = 0"
            @focus="activeIndex = 0"
            @click="activate(FOLLOW_ID)"
          >
            <Checkbox :model-value="followMain" decorative />
            <span class="sm-picker__option-label">{{ t('settings.secondaryModelFollowMain') }}</span>
          </button>
          <div class="sm-picker__divider" role="separator" />
          <template v-for="group in groups" :key="group.provider">
            <div class="sm-picker__group">{{ providerDisplayName(group.provider, t, providerCatalog.providers) }}</div>
            <button
              v-if="group.provider.length > 0"
              class="sm-picker__option sm-picker__option--all"
              :class="{
                'is-selected': allProviderSet.has(group.provider),
                'is-active': activeIndex === optionIds.indexOf(`${PROVIDER_PREFIX}${group.provider}`),
              }"
              type="button"
              role="option"
              :aria-selected="allProviderSet.has(group.provider)"
              @mousedown.prevent
              @mouseenter="activeIndex = optionIds.indexOf(`${PROVIDER_PREFIX}${group.provider}`)"
              @focus="activeIndex = optionIds.indexOf(`${PROVIDER_PREFIX}${group.provider}`)"
              @click="activate(`${PROVIDER_PREFIX}${group.provider}`)"
            >
              <Checkbox
                :model-value="allProviderSet.has(group.provider)"
                :indeterminate="isProviderIndeterminate(group)"
                decorative
              />
              <span class="sm-picker__option-label">
                {{ t('settings.secondaryModelAllProviderModels') }}
                <span class="sm-picker__option-hint">{{ t('settings.secondaryModelAllProviderModelsHint') }}</span>
              </span>
            </button>
            <div v-if="group.options.length === 0" class="sm-picker__empty">
              {{ t('settings.secondaryModelProviderEmpty') }}
            </div>
            <button
              v-for="option in group.options"
              :key="option.id"
              class="sm-picker__option"
              :class="{
                'is-selected': isSelected(option.id),
                'is-active': activeIndex === optionIds.indexOf(option.id),
              }"
              type="button"
              role="option"
              :aria-selected="isSelected(option.id)"
              @mousedown.prevent
              @mouseenter="activeIndex = optionIds.indexOf(option.id)"
              @focus="activeIndex = optionIds.indexOf(option.id)"
              @click="activate(option.id)"
            >
              <Checkbox :model-value="isSelected(option.id)" decorative />
              <span class="sm-picker__option-label">{{ option.label }}</span>
            </button>
          </template>
        </div>
      </Menu>
    </Teleport>
  </div>
</template>

<style scoped>
.sm-picker {
  position: relative;
  width: 100%;
  font-family: var(--font-ui);
}
.sm-picker__trigger {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  height: 38px;
  padding: 0 var(--space-3);
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: transparent;
  box-shadow: none;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-base);
  line-height: var(--leading-normal);
  text-align: left;
  cursor: pointer;
  transition: border-color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out),
    background var(--duration-base) var(--ease-out);
}
.sm-picker__trigger:focus-visible,
.sm-picker.is-open .sm-picker__trigger {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: var(--p-focus-ring);
}
.sm-picker.has-error .sm-picker__trigger {
  border-color: var(--color-danger);
}
.sm-picker.has-error .sm-picker__trigger:focus-visible,
.sm-picker.has-error.is-open .sm-picker__trigger {
  box-shadow: 0 0 0 3px var(--color-danger-soft);
}
@keyframes sm-picker-border-flash {
  0%,
  45% {
    border-color: var(--color-danger);
    box-shadow: 0 0 0 var(--p-focus-ring-w) var(--color-danger-soft);
  }
  100% {
    border-color: var(--color-accent);
    box-shadow: var(--p-focus-ring);
  }
}
.sm-picker.is-placeholder .sm-picker__value-text {
  color: var(--color-text-faint);
}
.sm-picker.is-flashing .sm-picker__trigger {
  border-color: var(--color-danger);
  box-shadow: 0 0 0 var(--p-focus-ring-w) var(--color-danger-soft);
  animation: sm-picker-border-flash 0.44s var(--ease-out) forwards;
}
.sm-picker__value {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  overflow: hidden;
  white-space: nowrap;
}
.sm-picker__value-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sm-picker__chevron {
  flex: none;
  color: var(--color-text-muted);
  transition: transform var(--duration-base) var(--ease-out);
}
.sm-picker.is-open .sm-picker__chevron { transform: rotate(180deg); }

.sm-picker__menu {
  position: fixed;
  z-index: var(--z-modal-dropdown);
}
.sm-picker__menu.ui-menu { padding: 0; }
.sm-picker__models {
  min-height: 0;
  max-height: 280px;
  overflow-y: auto;
  padding: var(--menu-pad);
  border-radius: inherit;
}
.sm-picker__divider {
  height: var(--p-hairline);
  margin: var(--space-1) var(--space-2);
  background: var(--color-line);
}
.sm-picker__group {
  padding: var(--space-2) var(--space-2) var(--space-1);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}
.sm-picker__option {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 32px;
  padding: var(--space-1) var(--space-2);
  border: none;
  border-radius: var(--radius-select-option);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
}
.sm-picker__option.is-active { background: var(--color-hover); color: var(--color-text-strong); }
.sm-picker__option:focus,
.sm-picker__option:focus-visible { outline: none; }
.sm-picker__option:disabled { opacity: 0.5; cursor: not-allowed; }
.sm-picker__option-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-picker__option--all .sm-picker__option-label {
  font-weight: var(--weight-medium);
}
.sm-picker__option-hint {
  margin-inline-start: var(--space-1);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
}
.sm-picker__empty {
  padding: 2px var(--space-2) 6px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}
</style>
