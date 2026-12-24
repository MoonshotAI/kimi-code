<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Menu, MenuItem, Switch } from '../../ui';
import type { IconName } from '../../ui/icons/icons';
import { useContextInspector } from '../../core/composables';
import { useSessionInfoItemLayout } from '../../core/composables/useSessionInfoItemLayout';
import { sessionInfoCardKeyFromItem } from '../../core/lib/sessionInfoLayout';
import { safeSetJson, STORAGE_KEYS } from '../../core/lib/storage';
import { useUiPlugins } from '../../client/plugins';
import { useAnchoredMenu } from '../../features';

interface LayoutMenuRow {
  key: string;
  icon: IconName;
  label: string;
  shown: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
}

interface OpenMenuOptions {
  anchor?: HTMLElement;
  returnFocus?: HTMLElement;
}

const { t } = useI18n();
const { contextInspectorEnabled, setContextInspectorEnabled } = useContextInspector();
const { sessionCards } = useUiPlugins();
const itemLayout = useSessionInfoItemLayout();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const anchored = useAnchoredMenu(menuRef);
const { open, menuStyle } = anchored;

const cardKeys = computed(() => sessionCards.value.map(card => card.key));
const orderedKeys = itemLayout.orderedKeys(cardKeys);
const cardTitleByKey = computed(() => new Map(sessionCards.value.map(card => [card.key, card.title])));
let returnFocusEl: HTMLElement | undefined;

function rowPresentation(key: string): { icon: IconName; label: string } {
  if (key === 'folders') return { icon: 'folder-closed', label: t('header.sessionInfoFolders') };
  if (key === 'context') return { icon: 'microscope', label: t('inspector.title') };
  if (key === 'opened-tabs') return { icon: 'view-switch', label: t('header.sessionInfoOpenedTabs') };
  if (key === 'available-tabs') return { icon: 'plus', label: t('header.sessionInfoAvailableTabs') };
  const cardKey = sessionInfoCardKeyFromItem(key) ?? key;
  return { icon: 'plugin', label: cardTitleByKey.value.get(cardKey) ?? cardKey };
}

function rowShown(key: string): boolean {
  return key === 'context' ? contextInspectorEnabled.value : !itemLayout.isItemHidden(key);
}

const rows = computed<LayoutMenuRow[]>(() =>
  orderedKeys.value.map((key, index) => ({
    key,
    ...rowPresentation(key),
    shown: rowShown(key),
    canMoveUp: index > 0,
    canMoveDown: index < orderedKeys.value.length - 1,
  })),
);

function setRowShown(key: string, shown: boolean): void {
  if (key === 'context') {
    setContextInspectorEnabled(shown);
    safeSetJson(STORAGE_KEYS.contextInspector, shown);
    return;
  }
  itemLayout.setItemHidden(key, !shown);
}

function toggleRow(key: string): void {
  setRowShown(key, !rowShown(key));
}

async function moveRow(key: string, direction: 'up' | 'down'): Promise<void> {
  itemLayout.moveItem(key, direction, cardKeys.value);
  await nextTick();
  const rowEl = menuRef.value?.el
    ? Array.from(menuRef.value.el.querySelectorAll<HTMLElement>('.sil-row')).find(
        element => element.dataset.sessionInfoKey === key,
      )
    : undefined;
  const selector = direction === 'up' ? '.sil-move-up' : '.sil-move-down';
  rowEl?.querySelector<HTMLButtonElement>(selector)?.focus();
}

function resetLayout(): void {
  itemLayout.resetLayout();
}

function onDocKeydownCapture(event: KeyboardEvent): void {
  if (!open.value || event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  closeMenu({ refocus: true });
}

watch(open, (isOpen) => {
  if (isOpen) document.addEventListener('keydown', onDocKeydownCapture, true);
  else document.removeEventListener('keydown', onDocKeydownCapture, true);
});

onScopeDispose(() => {
  document.removeEventListener('keydown', onDocKeydownCapture, true);
});

async function openMenu(options?: OpenMenuOptions): Promise<void> {
  const anchor = options?.anchor?.isConnected
    ? options.anchor
    : document.querySelector<HTMLElement>('.ch-session-info');
  returnFocusEl =
    options?.returnFocus ??
    options?.anchor ??
    (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
  const rect = anchor?.getBoundingClientRect();
  const sidebarEl = document.querySelector<HTMLElement>('aside.session-info');
  const sidebarRect = sidebarEl?.getBoundingClientRect();
  const alignRightTo = sidebarRect ? sidebarRect.left - 8 : rect ? rect.right : undefined;
  const x = rect ? rect.left : Math.max(8, window.innerWidth - 288);
  const y = rect ? rect.bottom + 8 : 56;
  await anchored.place(x, y, {
    alignRightTo,
    flipAboveGap: rect ? rect.height + 8 : 0,
  });
  await nextTick();
  if (open.value) menuRef.value?.el?.focus();
}

function closeMenu(options?: { refocus?: boolean }): void {
  const target = returnFocusEl;
  anchored.close();
  if (options?.refocus && target?.isConnected) target.focus();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  const el = menuRef.value?.el;
  if (!el) return;
  const rowEls = Array.from(el.querySelectorAll<HTMLElement>('.sil-row'));
  const currentIndex = rowEls.findIndex(row => row.contains(document.activeElement));
  if (currentIndex < 0) return;
  const nextIndex = Math.min(
    rowEls.length - 1,
    Math.max(0, currentIndex + (event.key === 'ArrowDown' ? 1 : -1)),
  );
  if (nextIndex === currentIndex) return;
  event.preventDefault();
  rowEls[nextIndex]?.querySelector<HTMLButtonElement>('.sil-row-main')?.focus();
}

defineExpose({ openMenu, closeMenu, isOpen: open });
</script>

<template>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="menuRef"
        class="ui-menu-floating sil-menu"
        role="dialog"
        :register="false"
        :aria-label="t('header.sessionInfoLayoutTitle')"
        :style="menuStyle"
        tabindex="-1"
        data-testid="session-info-layout-menu"
        @click.stop
        @contextmenu.prevent.stop
        @keydown="onMenuKeydown"
      >
        <div class="sil-header">{{ t('header.sessionInfoLayoutTitle') }}</div>
        <div class="sil-list">
          <div
            v-for="row in rows"
            :key="row.key"
            class="sil-row"
            :class="{ 'is-hidden-item': !row.shown }"
            :data-session-info-key="row.key"
          >
            <button
              type="button"
              class="sil-row-main"
              :aria-pressed="row.shown"
              :aria-label="row.label"
              @click="toggleRow(row.key)"
            >
              <Icon :name="row.icon" size="sm" class="sil-row-icon" />
              <span class="sil-row-name" :title="row.label">{{ row.label }}</span>
            </button>
            <div class="sil-row-actions">
              <IconButton
                size="sm"
                class="sil-move-btn sil-move-up"
                :label="t('header.sessionInfoMoveUp')"
                :tooltip="t('header.sessionInfoMoveUp')"
                :disabled="!row.canMoveUp"
                @click.stop="moveRow(row.key, 'up')"
              >
                <Icon name="arrow-up" size="sm" />
              </IconButton>
              <IconButton
                size="sm"
                class="sil-move-btn sil-move-down"
                :label="t('header.sessionInfoMoveDown')"
                :tooltip="t('header.sessionInfoMoveDown')"
                :disabled="!row.canMoveDown"
                @click.stop="moveRow(row.key, 'down')"
              >
                <Icon name="arrow-down" size="sm" />
              </IconButton>
              <Switch
                class="sil-row-switch"
                :model-value="row.shown"
                :label="row.label"
                @update:model-value="setRowShown(row.key, $event)"
                @click.stop
              />
            </div>
          </div>
        </div>
        <MenuItem separator />
        <MenuItem
          data-testid="session-info-reset-layout"
          :title="t('header.sessionInfoResetLayoutHint')"
          @click="resetLayout"
        >
          <Icon name="undo" size="sm" />
          <span>{{ t('header.sessionInfoResetLayout') }}</span>
        </MenuItem>
      </Menu>
    </Transition>
  </Teleport>
</template>

<style scoped>
.sil-menu.ui-menu {
  width: 264px;
  box-sizing: border-box;
  max-height: calc(100vh - 32px);
  padding: var(--menu-pad);
  user-select: none;
}
.sil-menu:focus { outline: none; }
.sil-header {
  padding: var(--space-1-5) var(--space-2) var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}
.sil-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-height: 0;
  overflow-y: auto;
}
.sil-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 32px;
  padding: 1px var(--space-1-5) 1px 0;
  border-radius: var(--radius-menu-item);
}
.sil-row:hover { background: var(--color-hover); }
.sil-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px var(--space-1) 5px var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.sil-row-main:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.sil-row-icon { flex: none; color: var(--color-text-faint); }
.sil-row.is-hidden-item .sil-row-name { color: var(--color-text-muted); }
.sil-row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sil-row-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
}
.sil-move-btn :deep(svg) { width: 14px; height: 14px; }
.sil-row-switch { margin-left: var(--space-1); }
</style>
