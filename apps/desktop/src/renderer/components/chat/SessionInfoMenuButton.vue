<script setup lang="ts">
import { v4 as randomUUID } from 'uuid';
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { BrowserOverlayMenuItem } from '../../../shared/browser-overlay';
import { registerBrowserOverlayMenu } from '../../lib/browserOverlayMenu';
import {
  buildSessionInfoMenuItems,
  SESSION_INFO_MENU_CUSTOMIZE_ID,
  SESSION_INFO_MENU_TOGGLE_ID,
  sessionInfoSectionKeyFromMenuId,
  useSessionInfoLayoutItems,
} from '../../core/composables/useSessionInfoLayoutItems';
import { focusMenuContainerItem, Icon, IconButton, Menu, MenuItem, placeAnchoredMenu } from '../../ui';

const props = withDefaults(defineProps<{
  visible?: boolean;
}>(), {
  visible: true,
});

const emit = defineEmits<{
  toggleVisibility: [];
  customize: [returnFocus?: HTMLElement];
}>();

const { t } = useI18n();
const layoutItems = useSessionInfoLayoutItems();

const caretRef = ref<InstanceType<typeof IconButton> | null>(null);
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const menuOpen = ref(false);
const menuStyle = ref<Record<string, string>>({});
let menuContext = randomUUID();

const items = computed(() =>
  buildSessionInfoMenuItems({
    t,
    visible: props.visible,
    rows: layoutItems.rows.value,
  }),
);

function closeMenu(options: { restoreFocus?: boolean } = {}): void {
  nativeMenu.close();
  menuOpen.value = false;
  unbindDomMenu();
  if (options.restoreFocus) caretRef.value?.el?.focus();
}

function onDocClick(event: MouseEvent): void {
  const target = event.target as Node;
  if (menuRef.value?.el?.contains(target) || caretRef.value?.el?.contains(target)) return;
  closeMenu();
}

function onResize(): void {
  closeMenu();
}

function onKeydownCapture(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !menuOpen.value || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  closeMenu({ restoreFocus: true });
}

function bindDomMenu(): void {
  document.addEventListener('mousedown', onDocClick);
  document.addEventListener('keydown', onKeydownCapture, true);
  window.addEventListener('resize', onResize);
}

function unbindDomMenu(): void {
  document.removeEventListener('mousedown', onDocClick);
  document.removeEventListener('keydown', onKeydownCapture, true);
  window.removeEventListener('resize', onResize);
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (focusMenuContainerItem(menuRef.value?.el ?? null, event.key, event.shiftKey)) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function onAction(id: string, options: { fromOverlay?: boolean } = {}): void {
  const sectionKey = sessionInfoSectionKeyFromMenuId(id);
  if (sectionKey !== undefined) {
    // Section visibility toggles stay open so users can flip several rows and watch the sidebar react.
    layoutItems.toggleShown(sectionKey);
    if (options.fromOverlay) nativeMenu.refresh();
    return;
  }
  if (id === SESSION_INFO_MENU_TOGGLE_ID) {
    closeMenu({ restoreFocus: true });
    emit('toggleVisibility');
    return;
  }
  if (id === SESSION_INFO_MENU_CUSTOMIZE_ID) {
    const trigger = caretRef.value?.el;
    closeMenu();
    emit('customize', trigger);
  }
}

const DOM_MENU_MAX_HEIGHT_PX = 420;
const nativeMenu = registerBrowserOverlayMenu({
  id: `session.header.info.${randomUUID()}`, autoWidth: true, placement: 'bottom-end',
  maxHeight: DOM_MENU_MAX_HEIGHT_PX,
  items: (): BrowserOverlayMenuItem[] =>
    items.value.map(item =>
      item.kind === 'separator'
        ? { kind: 'separator' as const }
        : {
            kind: 'item' as const,
            id: `${menuContext}:${item.id}`,
            label: item.label ?? '',
            ...(item.icon !== undefined ? { icon: item.icon } : {}),
            ...(item.selected === undefined ? {} : { selected: item.selected }),
            ...(item.description !== undefined ? { description: item.description } : {}),
            ...(sessionInfoSectionKeyFromMenuId(item.id) !== undefined ? { keepOpen: true } : {}),
          },
    ),
  onSelect: (id) => {
    const separator = id.indexOf(':');
    if (id.slice(0, separator) !== menuContext) return;
    onAction(id.slice(separator + 1), { fromOverlay: true });
  },
});

watch(nativeMenu.open, (value) => {
  if (nativeMenu.available) menuOpen.value = value;
});

async function toggleMenu(focusFirst: boolean): Promise<void> {
  if (nativeMenu.available && caretRef.value?.el) {
    if (nativeMenu.open.value) closeMenu();
    else {
      menuContext = randomUUID();
      nativeMenu.show(caretRef.value.el, { initialFocus: focusFirst ? 'first-item' : 'none' });
    }
    return;
  }
  if (menuOpen.value) {
    closeMenu();
    return;
  }
  menuContext = randomUUID();
  menuOpen.value = true;
  bindDomMenu();
  await nextTick();
  const btn = caretRef.value?.el;
  const menu = menuRef.value?.el;
  if (!btn || !menu) return;
  const { style, flipped, alignedRight } = placeAnchoredMenu(btn, menu, 'end');
  menuStyle.value = {
    ...style,
    transformOrigin: `${flipped ? 'bottom' : 'top'} ${alignedRight ? 'right' : 'left'}`,
    '--menu-pop-shift': flipped ? '2px' : '-2px',
  };
  if (focusFirst) menu.querySelector<HTMLElement>('.ui-menu-item:not(:disabled)')?.focus();
}

onUnmounted(() => closeMenu());
</script>

<template>
  <IconButton
    ref="caretRef"
    class="ch-si-caret"
    :class="{ open: menuOpen }"
    :label="t('header.sessionInfoMenu')"
    :tooltip="t('header.sessionInfoMenu')"
    :aria-expanded="menuOpen"
    aria-haspopup="menu"
    data-session-info-menu-trigger
    @click.stop="toggleMenu(false)"
    @keydown.down.prevent="toggleMenu(true)"
    @keydown.up.prevent="toggleMenu(true)"
  >
    <Icon name="chevron-down" size="sm" />
  </IconButton>

  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu
        v-if="menuOpen && !nativeMenu.available"
        ref="menuRef"
        class="ui-menu-floating ch-si-menu"
        :style="menuStyle"
        data-testid="session-info-header-menu"
        @click.stop
        @keydown="onMenuKeydown"
      >
        <template v-for="(item, idx) in items" :key="item.kind === 'separator' ? `sep-${idx}` : item.id">
          <MenuItem v-if="item.kind === 'separator'" separator />
          <MenuItem
            v-else
            :role="item.selected === undefined ? 'menuitem' : 'menuitemcheckbox'"
            :selected="item.selected"
            :description="item.description"
            :data-session-info-menu-item="item.id"
            @click="onAction(item.id)"
          >
            <template #icon>
              <Icon v-if="item.icon" :name="item.icon" size="sm" />
            </template>
            <span v-if="item.description === undefined" class="ch-si-menu-label">{{ item.label }}</span>
            <span v-else>{{ item.label }}</span>
          </MenuItem>
        </template>
      </Menu>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ch-si-caret {
  width: 18px;
  height: 24px;
  border-radius: 0;
}
.ch-si-caret :deep(svg) { width: 12px; height: 12px; }
.ch-si-caret.open { background: var(--color-selected); color: var(--color-text); }
.ch-si-caret,
.ch-si-menu,
.ch-si-menu * { -webkit-app-region: no-drag; }
.ch-si-menu { max-height: min(60vh, 420px); overflow-y: auto; }
.ch-si-menu-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Checkbox rows communicate state via aria-checked + trailing check, not a filled selection pill. */
.ch-si-menu :deep(.ui-menu-item[role="menuitemcheckbox"].is-selected:not(:disabled)) { background: transparent; }
.ch-si-menu :deep(.ui-menu-item[role="menuitemcheckbox"]:hover:not(:disabled)) { background: var(--color-hover); }
.ch-si-menu :deep(.ui-menu-item.is-selected .ui-menu-item__check) { color: var(--color-accent); }
</style>
