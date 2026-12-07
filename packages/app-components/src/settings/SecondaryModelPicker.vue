<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Checkbox, computeSelectMenuLayout, Icon, Menu, shouldBlockBehindScroll } from '@moonshot-ai/app-ui';
import { providerDisplayName } from '@moonshot-ai/app-core/lib';
import { modelsStore } from '@moonshot-ai/app-client/stores';

export type SecondaryModelGroup = { provider: string; options: Array<{ id: string; label: string }> };

const props = withDefaults(defineProps<{
  summary: string;
  error?: boolean;
  followMain: boolean;
  followDisabled?: boolean;
  selected: readonly string[];
  allProviders?: readonly string[];
  groups: SecondaryModelGroup[];
}>(), {
  error: false,
  followDisabled: false,
  allProviders: () => [],
});

const emit = defineEmits<{
  toggleFollow: [];
  toggleModel: [alias: string];
  toggleProvider: [provider: string];
}>();

const FOLLOW_ID = '__follow_main__';
const PROVIDER_PREFIX = '__provider_all__:';
const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;
const MIN_MENU_WIDTH = 252;

const { t } = useI18n();
const providerCatalog = modelsStore();

const rootRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuSurfaceRef = ref<InstanceType<typeof Menu> | null>(null);
const menuRef = computed(() => menuSurfaceRef.value?.el ?? null);
const open = ref(false);
const flipUp = ref(false);
const menuStyle = ref<Record<string, string>>({});
const activeIndex = ref(0);
const menuId = `sm-picker-${Math.random().toString(36).slice(2, 9)}`;
let gestureInMenu = false;

const selectedSet = computed(() => new Set(props.selected));
const allProviderSet = computed(() => new Set(props.allProviders));
const emptyProviderSet = computed(() => {
  const set = new Set<string>();
  for (const group of props.groups) {
    if (group.options.length === 0) set.add(group.provider);
  }
  return set;
});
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

function isDisabled(id: string): boolean {
  if (id === FOLLOW_ID) return props.followDisabled;
  if (id.startsWith(PROVIDER_PREFIX)) {
    const provider = id.slice(PROVIDER_PREFIX.length);
    return emptyProviderSet.value.has(provider) && !allProviderSet.value.has(provider);
  }
  return false;
}

function isProviderIndeterminate(group: SecondaryModelGroup): boolean {
  if (allProviderSet.value.has(group.provider) || group.options.length === 0) return false;
  return group.options.some((option) => selectedSet.value.has(option.id));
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
  const firstSelected = optionIds.value.findIndex((id) => isSelected(id) && !isDisabled(id));
  activeIndex.value = firstSelected >= 0 ? firstSelected : 0;
  void nextTick(positionMenu);
}

function closeMenu({ restoreFocus = false } = {}): boolean {
  if (!open.value) return false;
  open.value = false;
  if (restoreFocus) void nextTick(() => triggerRef.value?.focus());
  return true;
}

function toggleMenu(): void {
  if (open.value) closeMenu();
  else openMenu();
}

defineExpose({ close: closeMenu, open: openMenu });

function activate(id: string): void {
  if (isDisabled(id)) return;
  const index = optionIds.value.indexOf(id);
  if (index >= 0) activeIndex.value = index;
  if (id === FOLLOW_ID) emit('toggleFollow');
  else if (id.startsWith(PROVIDER_PREFIX)) emit('toggleProvider', id.slice(PROVIDER_PREFIX.length));
  else emit('toggleModel', id);
}

function moveActive(delta: 1 | -1): void {
  const list = optionIds.value;
  if (list.length === 0) return;
  let index = activeIndex.value;
  for (let step = 0; step < list.length; step += 1) {
    index = (index + delta + list.length) % list.length;
    if (!isDisabled(list[index]!)) {
      activeIndex.value = index;
      scrollActiveIntoView();
      return;
    }
  }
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
    const candidates = event.key === 'Home' ? list : list.toReversed();
    const index = list.indexOf(candidates.find((id) => !isDisabled(id)) ?? FOLLOW_ID);
    if (index >= 0) {
      activeIndex.value = index;
      scrollActiveIntoView();
    }
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    const id = optionIds.value[activeIndex.value];
    if (id !== undefined) activate(id);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeMenu({ restoreFocus: true });
  } else if (event.key === 'Tab') {
    closeMenu();
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node;
  if (rootRef.value?.contains(target) || menuRef.value?.contains(target)) return;
  closeMenu();
}

function onMenuPointerDown(): void {
  gestureInMenu = true;
}

function onPointerSettled(): void {
  const wasInMenu = gestureInMenu;
  gestureInMenu = false;
  if (wasInMenu && open.value) triggerRef.value?.focus();
}

function onFocusOut(event: FocusEvent): void {
  if (gestureInMenu) return;
  const to = event.relatedTarget;
  if (to instanceof Node && (rootRef.value?.contains(to) || menuRef.value?.contains(to))) return;
  requestAnimationFrame(() => {
    if (!open.value || gestureInMenu) return;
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

watch(
  () => [props.summary, props.groups, props.selected.length, props.allProviders.length],
  () => {
    if (open.value) void nextTick(positionMenu);
  },
);

watch(open, (isOpen) => {
  triggerResizeObserver?.disconnect();
  triggerResizeObserver = undefined;
  if (isOpen && triggerRef.value && typeof ResizeObserver !== 'undefined') {
    triggerResizeObserver = new ResizeObserver(() => {
      if (open.value) positionMenu();
    });
    triggerResizeObserver.observe(triggerRef.value);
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
onUnmounted(() => {
  triggerResizeObserver?.disconnect();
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
  <div ref="rootRef" class="sm-picker" :class="{ 'is-open': open, 'has-error': error }">
    <button
      ref="triggerRef"
      class="sm-picker__trigger"
      type="button"
      role="combobox"
      :aria-controls="menuId"
      :aria-expanded="open"
      :aria-invalid="error || undefined"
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
              'is-active': !followDisabled && activeIndex === 0,
            }"
            type="button"
            role="option"
            :aria-selected="followMain"
            :disabled="followDisabled"
            @mousedown.prevent
            @mouseenter="!followDisabled && (activeIndex = 0)"
            @focus="!followDisabled && (activeIndex = 0)"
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
                'is-active':
                  !isDisabled(`${PROVIDER_PREFIX}${group.provider}`) &&
                  activeIndex === optionIds.indexOf(`${PROVIDER_PREFIX}${group.provider}`),
              }"
              type="button"
              role="option"
              :aria-selected="allProviderSet.has(group.provider)"
              :disabled="isDisabled(`${PROVIDER_PREFIX}${group.provider}`)"
              @mousedown.prevent
              @mouseenter="
                !isDisabled(`${PROVIDER_PREFIX}${group.provider}`) &&
                  (activeIndex = optionIds.indexOf(`${PROVIDER_PREFIX}${group.provider}`))
              "
              @focus="
                !isDisabled(`${PROVIDER_PREFIX}${group.provider}`) &&
                  (activeIndex = optionIds.indexOf(`${PROVIDER_PREFIX}${group.provider}`))
              "
              @click="activate(`${PROVIDER_PREFIX}${group.provider}`)"
            >
              <Checkbox
                :model-value="allProviderSet.has(group.provider)"
                :indeterminate="isProviderIndeterminate(group)"
                decorative
              />
              <span class="sm-picker__option-label">{{ t('settings.secondaryModelAllProviderModels') }}</span>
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
.sm-picker__empty {
  padding: 2px var(--space-2) 6px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}
</style>
