<script lang="ts">
import type { InjectionKey } from 'vue';

export const SelectCheckPlacementKey: InjectionKey<'start' | 'end'> = Symbol('SelectCheckPlacement');
</script>

<script setup lang="ts">
import { computed, inject, nextTick, onMounted, onUnmounted, ref, useAttrs, watch } from 'vue';
import { useKimiI18n } from '../../../i18n';
import Icon from './Icon.vue';
import MenuSearch from './MenuSearch.vue';
import SearchClearButton from './SearchClearButton.vue';
import { useFormFieldControl } from './formFieldContext';
import { isImeKeyEvent } from '../../composables/imeComposition';
import { handleMenuKeydown } from '../../composables/menuNavigation';
import { useMenuDismiss } from '../../composables/useMenuDismiss';
import { computeSelectMenuLayout, shouldBlockBehindScroll } from '../../lib/selectMenu';
import { trackMenuSurface } from '../../composables/menuStack';

defineOptions({ inheritAttrs: false });

const checkPlacement = inject(SelectCheckPlacementKey, 'start');

type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
  icon?: string;
  trailingIcon?: string;
  description?: string;
};

const props = withDefaults(defineProps<{
  modelValue?: string | number;
  options: SelectOption[];
  placeholder?: string;
  variant?: 'filled' | 'outlined';
  size?: 'sm' | 'md';
  disabled?: boolean;
  error?: boolean;
  clearable?: boolean;
  clearLabel?: string;
  filterable?: boolean;
  filterPlaceholder?: string;
  menuMinWidth?: number;
  menuMaxWidth?: number;
  menuAlign?: 'start' | 'end';
  id?: string;
}>(), {
  placeholder: '',
  variant: 'filled',
  size: 'md',
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  clear: [];
}>();
const attrs = useAttrs();
const { t } = useKimiI18n();
const { field, invalid, describedBy } = useFormFieldControl(() => props.error);
const rootRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
const searchRef = ref<InstanceType<typeof MenuSearch> | null>(null);
const optionRefs = new Map<string, HTMLElement>();
const open = ref(false);
const query = ref('');
const activeIndex = ref(-1);
const listboxId = `ui-select-${Math.random().toString(36).slice(2, 9)}`;
const menuStyle = ref<Record<string, string>>({});

trackMenuSurface(open, menuRef);

const MENU_GAP_FALLBACK = 4;
const VIEWPORT_MARGIN_FALLBACK = 8;
const MENU_MAX_WIDTH = 360;

let scrollLockAttached = false;
let gestureLock = false;
let gestureInMenu = false;

let menuGap = MENU_GAP_FALLBACK;
let viewportMargin = VIEWPORT_MARGIN_FALLBACK;

function readSpacePx(name: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
  const px = Number.parseFloat(raw);
  return Number.isFinite(px) ? px : fallback;
}

const selectedIndex = computed(() =>
  props.options.findIndex((option) => String(option.value) === String(props.modelValue ?? '')),
);
const selectedOption = computed(() => props.options[selectedIndex.value]);
const displayLabel = computed(() => selectedOption.value?.label ?? props.placeholder);
const hasDescriptions = computed(() => props.options.some((option) => option.description));
const hasValue = computed(() =>
  props.modelValue !== undefined && props.modelValue !== null && String(props.modelValue) !== '',
);
const showClear = computed(() => props.clearable && hasValue.value && !props.disabled);
const needle = computed(() => (props.filterable ? query.value.trim().toLowerCase() : ''));
const visibleOptions = computed(() =>
  needle.value === ''
    ? props.options
    : props.options.filter((option) => option.label.toLowerCase().includes(needle.value)),
);
const activeOption = computed(() => visibleOptions.value[activeIndex.value]);
const activeDescendant = computed(() =>
  open.value && activeOption.value !== undefined ? optionDomId(activeIndex.value) : undefined,
);

function optionKey(option: SelectOption): string {
  return `${option.group ?? ''}:${option.value}`;
}

function optionDomId(index: number): string {
  return `${listboxId}-option-${index}`;
}

function isSelected(option: SelectOption): boolean {
  return selectedOption.value === option;
}

function setOptionRef(el: unknown, option: SelectOption): void {
  const key = optionKey(option);
  if (el instanceof HTMLElement) optionRefs.set(key, el);
  else optionRefs.delete(key);
}

function centerActiveOption(): void {
  const list = listRef.value;
  const option = activeOption.value === undefined ? undefined : optionRefs.get(optionKey(activeOption.value));
  if (!list || !option) return;
  list.scrollTop = option.offsetTop - (list.clientHeight - option.offsetHeight) / 2;
}

function positionMenu(): void {
  const trigger = triggerRef.value;
  const menu = menuRef.value;
  if (!trigger || !menu) return;
  menu.style.maxHeight = '';
  menu.style.width = 'max-content';
  const contentWidth = Math.ceil(menu.getBoundingClientRect().width);
  menu.style.width = menuStyle.value.width ?? '';
  const rect = trigger.getBoundingClientRect();
  menuStyle.value = computeSelectMenuLayout({
    anchor: rect,
    menuHeight: menu.offsetHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    gap: menuGap,
    margin: viewportMargin,
    minWidth: props.menuMinWidth ?? (hasDescriptions.value ? 360 : 0),
    maxWidth: props.menuMaxWidth ?? MENU_MAX_WIDTH,
    contentWidth,
    align: props.menuAlign,
  }).style;
}

function focusMenuControl(): void {
  const active = document.activeElement;
  if (active && (rootRef.value?.contains(active) || menuRef.value?.contains(active))) return;
  if (props.filterable) searchRef.value?.focus();
  else triggerRef.value?.focus();
}

function openMenu(): void {
  if (props.disabled || open.value) return;
  open.value = true;
  activeIndex.value = selectedIndex.value >= 0
    ? selectedIndex.value
    : visibleOptions.value.findIndex((option) => !option.disabled);
  menuGap = readSpacePx('--space-1', MENU_GAP_FALLBACK);
  viewportMargin = readSpacePx('--space-2', VIEWPORT_MARGIN_FALLBACK);
  addScrollLock();
  void nextTick(() => {
    positionMenu();
    if (props.filterable) searchRef.value?.focus();
    void nextTick(centerActiveOption);
  });
}

function closeMenu({ restoreFocus = false } = {}): void {
  if (!open.value) return;
  open.value = false;
  query.value = '';
  maybeRemoveScrollLock();
  if (restoreFocus) void nextTick(() => triggerRef.value?.focus());
}

function toggleMenu(): void {
  if (open.value) closeMenu();
  else openMenu();
}

function clearValue(): void {
  if (props.disabled) return;
  emit('update:modelValue', '');
  emit('clear');
  triggerRef.value?.focus();
}

function selectOption(option: SelectOption): void {
  if (option.disabled) return;
  if (String(option.value) !== String(props.modelValue ?? '')) {
    emit('update:modelValue', option.value);
  }
  closeMenu({ restoreFocus: true });
}

function moveActive(delta: 1 | -1): void {
  if (!open.value) openMenu();
  const list = visibleOptions.value;
  if (list.length === 0) return;
  let index = activeIndex.value;
  for (let step = 0; step < list.length; step += 1) {
    index = (index + delta + list.length) % list.length;
    if (!list[index]?.disabled) {
      activeIndex.value = index;
      void nextTick(centerActiveOption);
      return;
    }
  }
}

function moveActiveEdge(edge: 'Home' | 'End'): void {
  const indexes = visibleOptions.value
    .map((option, index) => option.disabled ? -1 : index)
    .filter((index) => index >= 0);
  activeIndex.value = edge === 'Home' ? (indexes[0] ?? -1) : (indexes.at(-1) ?? -1);
  void nextTick(centerActiveOption);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveActive(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveActive(-1);
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (!open.value) openMenu();
    else if (activeOption.value) selectOption(activeOption.value);
  } else if (event.key === 'Escape' && open.value) {
    event.preventDefault();
    closeMenu();
  } else if (event.key === 'Tab') {
    closeMenu();
  } else if (event.key === 'PageUp' || event.key === 'PageDown') {
    if (open.value) event.preventDefault();
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    moveActiveEdge(event.key);
  }
}

function onMenuKeydown(event: KeyboardEvent): void {
  handleMenuKeydown(event, {
    close: closeMenu,
    moveActive,
    moveEdge: moveActiveEdge,
    activate: () => {
      if (activeOption.value) selectOption(activeOption.value);
    },
    blockPageKeys: true,
  });
}

function onDocumentPointerDown(event: PointerEvent): void {
  gestureLock = open.value;
  const target = event.target as Node;
  if (rootRef.value?.contains(target) || menuRef.value?.contains(target)) return;
  closeMenu();
}

function onDocumentPointerUp(): void {
  const wasInMenu = gestureInMenu;
  gestureLock = false;
  gestureInMenu = false;
  maybeRemoveScrollLock();
  if (wasInMenu && open.value) focusMenuControl();
}

function onMenuPointerDown(): void {
  gestureInMenu = true;
}

const { onFocusOut, onDocumentScroll, onWindowResize } = useMenuDismiss({
  open,
  rootRef,
  menuRef,
  inMenuGesture: () => gestureInMenu,
  close: () => closeMenu(),
  reposition: () => positionMenu(),
});

watch(needle, () => {
  if (!open.value) return;
  activeIndex.value = visibleOptions.value.findIndex((option) => !option.disabled);
  void nextTick(() => {
    if (listRef.value) listRef.value.scrollTop = 0;
  });
});

watch(
  () => visibleOptions.value.length,
  () => {
    if (!open.value) return;
    void nextTick(positionMenu);
  },
);

function onWheelOrTouch(event: Event): void {
  const locked = event.type === 'touchmove' ? open.value || gestureLock : open.value;
  if (!locked) return;
  if (shouldBlockBehindScroll(event.target, menuRef.value)) event.preventDefault();
}

function addScrollLock(): void {
  if (scrollLockAttached) return;
  scrollLockAttached = true;
  document.addEventListener('wheel', onWheelOrTouch, { capture: true, passive: false });
  document.addEventListener('touchmove', onWheelOrTouch, { capture: true, passive: false });
}

function removeScrollLock(): void {
  if (!scrollLockAttached) return;
  scrollLockAttached = false;
  document.removeEventListener('wheel', onWheelOrTouch, { capture: true });
  document.removeEventListener('touchmove', onWheelOrTouch, { capture: true });
}

function maybeRemoveScrollLock(): void {
  if (open.value || gestureLock) return;
  removeScrollLock();
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, { passive: true });
  document.addEventListener('pointerup', onDocumentPointerUp, { passive: true });
  document.addEventListener('pointercancel', onDocumentPointerUp, { passive: true });
  document.addEventListener('scroll', onDocumentScroll, true);
  window.addEventListener('resize', onWindowResize);
});
onUnmounted(() => {
  gestureLock = false;
  removeScrollLock();
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  document.removeEventListener('pointerup', onDocumentPointerUp);
  document.removeEventListener('pointercancel', onDocumentPointerUp);
  document.removeEventListener('scroll', onDocumentScroll, true);
  window.removeEventListener('resize', onWindowResize);
});
</script>

<template>
  <div
    ref="rootRef"
    class="ui-select"
    :class="[
      `ui-select--${size}`,
      `ui-select--${variant}`,
      { 'has-error': invalid, 'is-open': open, 'is-disabled': disabled, 'is-clearable': showClear },
    ]"
  >
    <button
      v-bind="attrs"
      :id="id ?? field?.controlId"
      ref="triggerRef"
      class="ui-select__trigger"
      type="button"
      role="combobox"
      :aria-controls="listboxId"
      :aria-expanded="open"
      :aria-activedescendant="activeDescendant"
      aria-haspopup="listbox"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-describedby="describedBy"
      :disabled="disabled"
      @click="toggleMenu"
      @keydown="onKeydown"
      @focusout="onFocusOut"
    >
      <span class="ui-select__value" :class="{ 'is-placeholder': !selectedOption }">
        <slot name="icon" :option="selectedOption">
          <img v-if="selectedOption?.icon" class="ui-select__icon" :src="selectedOption.icon" alt="" />
        </slot>
        <span class="ui-select__value-text">{{ displayLabel }}</span>
      </span>
      <Icon class="ui-select__chevron" name="chevron-down" size="md" />
    </button>
    <SearchClearButton
      v-if="showClear"
      class="ui-select__clear"
      size="xs"
      :label="clearLabel"
      @click="clearValue"
    />

    <Teleport to="body">
      <div
        v-if="open"
        ref="menuRef"
        class="ui-select__menu"
        :class="{ 'ui-select__menu--check-end': checkPlacement === 'end' }"
        :style="menuStyle"
        @pointerdown="onMenuPointerDown"
        @keydown="onMenuKeydown"
        @focusout="onFocusOut"
      >
        <MenuSearch
          v-if="filterable"
          ref="searchRef"
          v-model="query"
          class="ui-select__search"
          :placeholder="filterPlaceholder ?? t('common.search')"
          :active-descendant="activeDescendant"
          :controls="listboxId"
          @navigate="moveActive($event === 'ArrowDown' ? 1 : -1)"
          @escape="closeMenu({ restoreFocus: true })"
        />
        <div :id="listboxId" ref="listRef" class="ui-select__options" role="listbox">
          <template v-for="(option, index) in visibleOptions" :key="optionKey(option)">
            <div
              v-if="option.group && option.group !== visibleOptions[index - 1]?.group && index > 0"
              class="ui-select__divider"
              role="separator"
            />
            <div
              v-if="option.group && option.group !== visibleOptions[index - 1]?.group"
              class="ui-select__group"
            >
              {{ option.group }}
            </div>
            <button
              :id="optionDomId(index)"
              :ref="(el) => setOptionRef(el, option)"
              class="ui-select__option"
              :class="{ 'is-selected': isSelected(option), 'is-active': index === activeIndex, 'ui-select__option--with-description': option.description }"
              type="button"
              role="option"
              :aria-selected="isSelected(option)"
              :disabled="option.disabled"
              @mouseenter="activeIndex = index"
              @click="selectOption(option)"
            >
              <Icon class="ui-select__check" name="check" size="sm" />
              <slot name="option-icon" :option="option">
                <img v-if="option.icon" class="ui-select__icon ui-select__icon--option" :src="option.icon" alt="" />
              </slot>
              <span v-if="option.description" class="ui-select__option-content">
                <span>{{ option.label }}</span>
                <span class="ui-select__option-description">{{ option.description }}</span>
              </span>
              <span v-else class="ui-select__option-label">{{ option.label }}</span>
              <Icon v-if="option.trailingIcon" class="ui-select__trailing" :name="option.trailingIcon" size="sm" />
            </button>
          </template>
          <div v-if="filterable && visibleOptions.length === 0" class="ui-select__empty">
            {{ t('common.noMatches') }}
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.ui-select {
  position: relative;
  width: 100%;
  font-family: var(--font-ui);
}
.ui-select--md { height: 36px; }
.ui-select--sm { height: var(--space-8); }
.ui-select__trigger {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  width: 100%;
  height: 100%;
  padding: 0 var(--space-3);
  border-radius: var(--radius-md);
  box-shadow: none;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-base);
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}
.ui-select--sm .ui-select__trigger { padding: 0 10px; }
.ui-select--filled .ui-select__trigger {
  border: 1px solid transparent;
  background: var(--color-hover);
}
.ui-select--filled .ui-select__trigger:hover:not(:disabled) { background: var(--color-selected); }
.ui-select--outlined .ui-select__trigger {
  border: var(--p-hairline) solid var(--color-line);
  background: transparent;
}
.ui-select--outlined .ui-select__trigger:hover:not(:disabled) { border-color: var(--color-line-strong); }
.ui-select__trigger:focus-visible,
.ui-select.is-open .ui-select__trigger {
  outline: none;
  border-color: var(--color-accent);
}
.ui-select--outlined .ui-select__trigger:focus-visible,
.ui-select--outlined.is-open .ui-select__trigger {
  box-shadow: inset 0 0 0 0.5px var(--color-accent);
}
.ui-select.has-error .ui-select__trigger,
.ui-select.has-error .ui-select__trigger:focus-visible,
.ui-select.has-error.is-open .ui-select__trigger {
  border-color: var(--color-danger);
  box-shadow: none;
}
.ui-select.is-clearable .ui-select__trigger { padding-right: calc(var(--space-3) + 40px); }
.ui-select--sm.is-clearable .ui-select__trigger { padding-right: 50px; }
.ui-select__clear {
  position: absolute;
  top: 50%;
  right: calc(var(--space-3) + 18px);
  transform: translateY(-50%);
}
.ui-select--sm .ui-select__clear { right: 28px; }
.ui-select__value {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  overflow: hidden;
  white-space: nowrap;
}
.ui-select__value-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ui-select__value.is-placeholder { color: var(--color-text-faint); }
.ui-select__icon { flex: none; width: 14px; height: 14px; border-radius: 3px; }
.ui-select__icon--option { width: 16px; height: 16px; border-radius: 4px; }
.ui-select__chevron {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}
.ui-select.is-open .ui-select__chevron { transform: rotate(180deg); }
.ui-select.is-disabled { opacity: 0.5; }
.ui-select.is-disabled .ui-select__trigger { cursor: not-allowed; }
.ui-select__menu {
  position: fixed;
  z-index: var(--z-modal-dropdown);
  display: flex;
  flex-direction: column;
  max-height: 260px;
  overflow: hidden;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-lg);
  background: var(--color-menu-bg);
  -webkit-backdrop-filter: var(--p-menu-backdrop);
  backdrop-filter: var(--p-menu-backdrop);
  box-shadow: var(--shadow-lg);
}
.ui-select__menu .ui-select__search {
  height: var(--space-8);
  padding: 0 var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
}
.ui-select__options {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding: var(--space-1);
}
.ui-select__group {
  padding: var(--space-1) var(--space-2) 2px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}
.ui-select__divider {
  height: 0;
  margin: var(--space-1) var(--space-2);
  border-top: var(--p-hairline) solid var(--color-line);
}
.ui-select__option {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: calc(32px * var(--ui-density));
  padding: calc(4px * var(--ui-density)) calc(8px * var(--ui-density));
  border: none;
  border-radius: var(--radius-select-option);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
}
.ui-select__option.is-active { background: var(--color-hover); color: var(--color-text-strong); }
.ui-select__option:focus,
.ui-select__option:focus-visible { outline: none; }
.ui-select__option:disabled { opacity: 0.45; cursor: not-allowed; }
.ui-select__option--with-description { align-items: flex-start; padding: var(--space-2); }
.ui-select__option--with-description .ui-select__check { margin-top: 3px; }
.ui-select__option-content { display: flex; min-width: 0; flex-direction: column; gap: var(--space-05); }
.ui-select__option-label,
.ui-select__option-content > :first-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ui-select__option-description {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  white-space: normal;
}
.ui-select__check { flex: none; color: transparent; }
.ui-select__trailing { flex: none; margin-left: auto; color: var(--color-text-faint); }
.ui-select__option.is-selected .ui-select__check { color: var(--color-accent); }
.ui-select__menu--check-end .ui-select__check { order: 1; margin-left: auto; }
.ui-select__menu--check-end .ui-select__trailing { order: 2; margin-left: 0; }
.ui-select__menu--check-end .ui-select__option.is-selected { background: var(--color-selected); }
.ui-select__menu--check-end .ui-select__option.is-selected .ui-select__check { color: var(--color-text); }
.ui-select__empty {
  padding: var(--space-2);
  color: var(--color-text-faint);
  font-size: var(--text-sm);
  line-height: 18px;
}
</style>
