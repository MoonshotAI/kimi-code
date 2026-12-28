<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Checkbox,
  handleMenuKeydown,
  Icon,
  isImeKeyEvent,
  Menu,
  MenuSearch,
  shouldBlockBehindScroll,
  useMenuDismiss,
} from '../../ui';
import { providerDisplayName } from '../../core/lib';
import { modelsStore } from '../../client/stores';
import { splitSearchMatches } from '../../lib/highlightMatch';

export type ModelPoolGroup = { provider: string; options: Array<{ id: string; label: string }> };

const props = withDefaults(
  defineProps<{
    summary: string;
    placeholder?: boolean;
    preventClose?: boolean;
    followMain: boolean;
    selected: readonly string[];
    allProviders?: readonly string[];
    groups: ModelPoolGroup[];
    error?: boolean;
  }>(),
  {
    placeholder: false,
    preventClose: false,
    allProviders: () => [],
    error: false,
  },
);

const emit = defineEmits<{
  openChange: [open: boolean];
  discard: [];
  toggleFollow: [];
  toggleModel: [alias: string];
  toggleProvider: [provider: string];
}>();

const FOLLOW_ID = '__follow_main__';
const ALL_PREFIX = '__all__:';
const MENU_WIDTH = 240;
const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;
const FLASH_DURATION_MS = 450;

const { t } = useI18n();
const providerCatalog = modelsStore();

const rootRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuSurfaceRef = ref<InstanceType<typeof Menu> | null>(null);
const searchRef = ref<InstanceType<typeof MenuSearch> | null>(null);
const menuRef = computed(() => menuSurfaceRef.value?.el ?? null);
const open = ref(false);
const flashing = ref(false);
const flipUp = ref(false);
const menuStyle = ref<Record<string, string>>({});
const query = ref('');
const activeIndex = ref(0);
const menuId = `model-pool-${Math.random().toString(36).slice(2, 9)}`;
let pointerInMenu = false;
let outsidePointerPending = false;
let outsideCloseCheckTimer: ReturnType<typeof setTimeout> | undefined;
let flashTimer: ReturnType<typeof setTimeout> | undefined;

const selectedSet = computed(() => new Set(props.selected));
const allProviderSet = computed(() => new Set(props.allProviders));

function allRowId(provider: string): string {
  return `${ALL_PREFIX}${provider}`;
}
const needle = computed(() => query.value.trim().toLowerCase());
const searching = computed(() => needle.value.length > 0);

const namedGroups = computed(() =>
  props.groups.map((group) => ({
    ...group,
    name: providerDisplayName(group.provider, t, providerCatalog.providers),
  })),
);

const visibleGroups = computed(() => {
  if (!searching.value) return namedGroups.value;
  const term = needle.value;
  return namedGroups.value.flatMap((group) => {
    const options = group.name.toLowerCase().includes(term)
      ? group.options
      : group.options.filter(
          (option) =>
            option.label.toLowerCase().includes(term) || option.id.toLowerCase().includes(term),
        );
    return options.length > 0 ? [{ ...group, options }] : [];
  });
});

const optionIds = computed(() => [
  ...(searching.value ? [] : [FOLLOW_ID]),
  ...visibleGroups.value.flatMap((group) => [
    ...(!searching.value && group.options.length > 0 ? [allRowId(group.provider)] : []),
    ...group.options.map((option) => option.id),
  ]),
]);

const activeOptionId = computed(() => optionIds.value[activeIndex.value]);
const activeDescendant = computed(() =>
  activeOptionId.value === undefined ? undefined : optionDomId(activeOptionId.value),
);

function optionDomId(id: string): string {
  return `${menuId}-${encodeURIComponent(id)}`;
}

function isChecked(id: string): boolean {
  return id === FOLLOW_ID ? props.followMain : selectedSet.value.has(id);
}

function segments(text: string) {
  return splitSearchMatches(text, query.value);
}

function triggerHidden(): boolean {
  for (let el: HTMLElement | null = rootRef.value; el; el = el.parentElement) {
    if (!el.isConnected || el.hidden || el.style.display === 'none') return true;
    if (window.getComputedStyle(el).display === 'none') return true;
  }
  return rootRef.value === null;
}

function scaledMenuWidth(): number {
  const base = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--base-font'));
  const density = Number.isFinite(base) && base > 0 ? base / 14 : 1;
  return Math.round(MENU_WIDTH * density);
}

function positionMenu(): void {
  const trigger = triggerRef.value;
  const menu = menuRef.value;
  if (!trigger || !menu) return;
  menu.style.maxHeight = '';
  const anchor = trigger.getBoundingClientRect();
  const width = Math.min(scaledMenuWidth(), Math.max(0, window.innerWidth - VIEWPORT_MARGIN * 2));
  const left = Math.min(
    Math.max(anchor.right - width, VIEWPORT_MARGIN),
    Math.max(VIEWPORT_MARGIN, window.innerWidth - VIEWPORT_MARGIN - width),
  );
  const menuHeight = menu.offsetHeight;
  const below = window.innerHeight - VIEWPORT_MARGIN - (anchor.bottom + MENU_GAP);
  const above = anchor.top - MENU_GAP - VIEWPORT_MARGIN;
  flipUp.value = below < menuHeight && above > below;
  const available = flipUp.value ? above : below;
  const next: Record<string, string> = {
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
  };
  if (available < menuHeight) next.maxHeight = `${Math.max(0, Math.round(available))}px`;
  if (flipUp.value) {
    next.top = 'auto';
    next.bottom = `${Math.round(window.innerHeight - anchor.top + MENU_GAP)}px`;
  } else {
    next.top = `${Math.round(anchor.bottom + MENU_GAP)}px`;
    next.bottom = 'auto';
  }
  menuStyle.value = next;
}

function scrollActiveIntoView(): void {
  void nextTick(() => {
    const id = activeOptionId.value;
    if (id === undefined) return;
    document.getElementById(optionDomId(id))?.scrollIntoView({ block: 'nearest' });
  });
}

function openMenu(): void {
  if (open.value) return;
  open.value = true;
  const firstSelected = optionIds.value.findIndex((id) => isChecked(id));
  activeIndex.value = firstSelected >= 0 ? firstSelected : 0;
  void nextTick(() => {
    positionMenu();
    searchRef.value?.focus();
  });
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

function closeMenu({ restoreFocus = false } = {}): void {
  if (!open.value) return;
  clearOutsideCloseCheck();
  clearFlash();
  open.value = false;
  query.value = '';
  pointerInMenu = false;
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
  if (id === FOLLOW_ID) {
    emit('toggleFollow');
    return;
  }
  if (id.startsWith(ALL_PREFIX)) {
    emit('toggleProvider', id.slice(ALL_PREFIX.length));
    return;
  }
  emit('toggleModel', id);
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
  if (event.key === 'Tab' && props.preventClose) {
    event.preventDefault();
    rejectClose();
    return;
  }
  handleMenuKeydown(event, {
    close: discardAndClose,
    moveActive,
    moveEdge: (edge) => {
      if (optionIds.value.length > 0) {
        activeIndex.value = edge === 'Home' ? 0 : optionIds.value.length - 1;
        scrollActiveIntoView();
      }
    },
    activate: () => {
      const id = activeOptionId.value;
      if (id !== undefined) activate(id);
    },
    activateOnSpace: true,
  });
}

function onMenuPointerDown(): void {
  pointerInMenu = true;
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

function onPointerSettled(): void {
  const wasInMenu = pointerInMenu;
  pointerInMenu = false;
  if (wasInMenu && open.value) {
    const active = document.activeElement;
    if (!active || (!rootRef.value?.contains(active) && !menuRef.value?.contains(active))) {
      searchRef.value?.focus();
    }
    return;
  }
  if (!outsidePointerPending) return;
  outsidePointerPending = false;
  if (!open.value || !props.preventClose) return;
  if (outsideCloseCheckTimer !== undefined) clearTimeout(outsideCloseCheckTimer);
  outsideCloseCheckTimer = setTimeout(() => {
    outsideCloseCheckTimer = undefined;
    if (!open.value || !props.preventClose) return;
    if (triggerHidden()) {
      discardAndClose();
      return;
    }
    rejectClose();
    searchRef.value?.focus({ preventScroll: true });
  }, 0);
}

const { onFocusOut, onDocumentScroll, onWindowResize } = useMenuDismiss({
  open,
  rootRef,
  menuRef,
  inMenuGesture: () => pointerInMenu || props.preventClose,
  close: () => {
    if (!props.preventClose) closeMenu();
  },
  reposition: () => positionMenu(),
});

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

function closeIfHidden(): void {
  if (open.value && triggerHidden()) discardAndClose();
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

watch(query, () => {
  activeIndex.value = 0;
  if (open.value) void nextTick(positionMenu);
});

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
      if (triggerHidden()) discardAndClose();
      else positionMenu();
    });
    triggerResizeObserver.observe(triggerRef.value);
  }
  if (rootRef.value && typeof MutationObserver !== 'undefined') {
    ancestorMutationObserver = new MutationObserver(closeIfHidden);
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
    class="mpm"
    :class="{
      'is-open': open,
      'is-placeholder': placeholder,
      'is-flashing': flashing,
      'has-error': error,
    }"
  >
    <button
      ref="triggerRef"
      class="mpm-trigger"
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
      <span class="mpm-trigger__text">{{ summary }}</span>
      <Icon class="mpm-trigger__chevron" name="chevron-down" size="md" />
    </button>

    <Teleport to="body">
      <Menu
        v-if="open"
        :id="menuId"
        ref="menuSurfaceRef"
        class="mpm-menu"
        :class="{ 'mpm-menu--up': flipUp }"
        :style="menuStyle"
        role="listbox"
        :aria-multiselectable="true"
        :aria-label="t('settings.secondaryModelCandidates')"
        @pointerdown="onMenuPointerDown"
        @keydown="onKeydown"
        @focusout="onFocusOut"
      >
        <div class="mpm-search">
          <MenuSearch
            ref="searchRef"
            v-model="query"
            :placeholder="t('status.searchModels')"
            :active-descendant="activeDescendant"
            :controls="menuId"
            @navigate="moveActive($event === 'ArrowDown' ? 1 : -1)"
            @escape="closeMenu({ restoreFocus: true })"
          />
        </div>

        <div class="mpm-list">
          <template v-if="!searching">
            <button
              :id="optionDomId(FOLLOW_ID)"
              class="mpm-row"
              :class="{ 'is-active': activeOptionId === FOLLOW_ID }"
              type="button"
              role="option"
              :aria-selected="followMain"
              @mousedown.prevent
              @mouseenter="activeIndex = optionIds.indexOf(FOLLOW_ID)"
              @focus="activeIndex = optionIds.indexOf(FOLLOW_ID)"
              @click="activate(FOLLOW_ID)"
            >
              <Checkbox :model-value="followMain" decorative />
              <span class="mpm-row__label">{{ t('settings.followMainModel') }}</span>
            </button>
            <div class="mpm-divider" role="separator" />
          </template>

          <template v-for="group in visibleGroups" :key="group.provider">
            <div class="mpm-group">
              <template v-for="(part, index) in segments(group.name)" :key="index">
                <span v-if="part.match" class="mpm-hit">{{ part.text }}</span>
                <template v-else>{{ part.text }}</template>
              </template>
            </div>
            <div v-if="group.options.length === 0" class="mpm-note">
              {{ t('settings.secondaryModelProviderEmpty') }}
            </div>
            <button
              v-else-if="!searching"
              :id="optionDomId(allRowId(group.provider))"
              class="mpm-row"
              :class="{ 'is-active': activeOptionId === allRowId(group.provider) }"
              type="button"
              role="option"
              :aria-selected="allProviderSet.has(group.provider)"
              @mousedown.prevent
              @mouseenter="activeIndex = optionIds.indexOf(allRowId(group.provider))"
              @focus="activeIndex = optionIds.indexOf(allRowId(group.provider))"
              @click="activate(allRowId(group.provider))"
            >
              <Checkbox :model-value="allProviderSet.has(group.provider)" decorative />
              <span class="mpm-row__label mpm-row__label--all">
                {{ t('settings.secondaryModelAllProviderModels') }}
              </span>
              <span class="mpm-row__meta">{{ t('settings.secondaryModelAllProviderModelsHint') }}</span>
            </button>
            <button
              v-for="option in group.options"
              :id="optionDomId(option.id)"
              :key="option.id"
              class="mpm-row"
              :class="{ 'is-active': activeOptionId === option.id }"
              type="button"
              role="option"
              :aria-selected="isChecked(option.id)"
              @mousedown.prevent
              @mouseenter="activeIndex = optionIds.indexOf(option.id)"
              @focus="activeIndex = optionIds.indexOf(option.id)"
              @click="activate(option.id)"
            >
              <Checkbox :model-value="isChecked(option.id)" decorative />
              <span class="mpm-row__label">
                <template v-for="(part, index) in segments(option.label)" :key="index">
                  <span v-if="part.match" class="mpm-hit">{{ part.text }}</span>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
            </button>
          </template>

          <div v-if="searching && visibleGroups.length === 0" class="mpm-note">
            {{ t('status.noMatchingModels') }}
          </div>
        </div>
      </Menu>
    </Teleport>
  </div>
</template>

<style scoped>
.mpm {
  position: relative;
  display: inline-flex;
  max-width: 100%;
  font-family: var(--font-ui);
}
.mpm-trigger {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  max-width: calc(240px * var(--ui-density));
  height: var(--space-8);
  padding: var(--space-1-5) calc(10px * var(--ui-density));
  border: none;
  border-radius: var(--radius-md);
  background: var(--color-hover);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  cursor: pointer;
  transition: background var(--duration-base) var(--ease-out);
}
.mpm-trigger:hover,
.mpm.is-open .mpm-trigger {
  background: var(--color-selected);
}
.mpm-trigger:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.mpm.has-error .mpm-trigger {
  color: var(--color-danger);
}
.mpm.is-placeholder .mpm-trigger__text {
  color: var(--color-text-faint);
}
@keyframes mpm-ring-flash {
  0%,
  45% {
    box-shadow: 0 0 0 var(--p-focus-ring-w) var(--color-danger-soft);
  }
  100% {
    box-shadow: none;
  }
}
.mpm.is-flashing .mpm-trigger {
  box-shadow: 0 0 0 var(--p-focus-ring-w) var(--color-danger-soft);
  animation: mpm-ring-flash 0.44s var(--ease-out) forwards;
}
.mpm-trigger__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mpm-trigger__chevron {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.mpm.is-open .mpm-trigger__chevron {
  transform: rotate(180deg);
}

.mpm-menu {
  position: fixed;
  z-index: var(--z-modal-dropdown);
  overflow: hidden;
}
.mpm-menu.ui-menu {
  padding: 0;
}
.mpm-search {
  display: flex;
  flex: none;
  align-items: center;
  height: var(--space-8);
  padding: 0 var(--space-1);
}
.mpm-search :deep(.ui-menu-search) {
  width: 100%;
}
.mpm-list {
  flex: 1;
  min-height: 0;
  max-height: 360px;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: var(--menu-pad);
}
.mpm-list::-webkit-scrollbar {
  width: var(--space-1);
}
.mpm-list::-webkit-scrollbar-track {
  background: transparent;
}
.mpm-list::-webkit-scrollbar-thumb {
  border-radius: var(--radius-full);
  background: var(--color-menu-scrollbar);
}
.mpm-list::-webkit-scrollbar-thumb:hover {
  background: var(--color-menu-scrollbar-hover);
}
.mpm-divider {
  height: var(--p-hairline);
  margin: var(--space-1) 0;
  background: var(--color-line);
}
.mpm-group {
  padding: var(--space-2) var(--menu-item-padding-inline) var(--space-1);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mpm-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  height: var(--space-8);
  padding: 0 var(--menu-item-padding-inline);
  border: none;
  border-radius: var(--radius-menu-item);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  text-align: left;
  cursor: pointer;
}
.mpm-row:hover:not(:disabled),
.mpm-row.is-active:not(:disabled) {
  background: var(--color-hover);
}
.mpm-row:focus,
.mpm-row:focus-visible {
  outline: none;
}
.mpm-row:disabled {
  color: var(--color-text-quaternary);
  cursor: not-allowed;
}
.mpm-row :deep(.ui-check) {
  flex: none;
}
.mpm-row__label--all {
  flex: none;
}
.mpm-row__meta,
.mpm-row__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mpm-row__meta {
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.mpm-row__label {
  flex: 1;
}
.mpm-hit {
  color: var(--color-accent);
}
.mpm-note {
  padding: var(--space-1) var(--menu-item-padding-inline) var(--space-2);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
}
</style>
