<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Menu, MenuItem, Switch } from '../../ui';
import { useContextInspector } from '../../core/composables';
import { useSessionInfoItemLayout } from '../../core/composables/useSessionInfoItemLayout';
import {
  resolveDropIndex,
  sessionInfoCardKeyFromItem,
  type SessionInfoListSlot,
} from '../../core/lib/sessionInfoLayout';
import { hasDesktopBridge } from '../../core/lib';
import { configStore } from '../../client/stores';
import { useUiPlugins } from '../../client/plugins';
import { usePointerDragSession, type PointerDragStart } from '../../client/composables/usePointerDragSession';
import { useAnchoredMenu } from '../../features';

interface LayoutMenuRow {
  key: string;
  label: string;
  shown: boolean;
  switchDisabled: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
}

interface OpenMenuOptions {
  anchor?: HTMLElement;
  returnFocus?: HTMLElement;
}

const AUTO_SCROLL_EDGE = 28;
const AUTO_SCROLL_MAX_STEP = 10;

const { t } = useI18n();
const { contextInspectorEnabled } = useContextInspector();
const { sessionCards } = useUiPlugins();
const itemLayout = useSessionInfoItemLayout();

const desktopBridge = hasDesktopBridge();
const contextInspectorFeature = computed(() =>
  configStore().experimentalFeatures.find(feature => feature.id === 'context_inspector'),
);
const contextInspectorLocked = computed(() => {
  const beta = configStore().experimentalBeta;
  return (
    contextInspectorFeature.value?.source === 'env' ||
    beta?.source === 'env' ||
    (!desktopBridge && beta === null)
  );
});

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const listRef = ref<HTMLElement | null>(null);
const anchored = useAnchoredMenu(menuRef);
const { open, menuStyle } = anchored;

const cardKeys = computed(() => sessionCards.value.map(card => card.key));
const orderedKeys = itemLayout.orderedKeys(cardKeys);
const cardTitleByKey = computed(() => new Map(sessionCards.value.map(card => [card.key, card.title])));
let returnFocusEl: HTMLElement | undefined;

const draggingKey = ref<string | null>(null);
const dropIndicatorTop = ref<number | null>(null);
const ghostPoint = ref<{ x: number; y: number } | null>(null);
let lastPointer = { x: 0, y: 0 };
let autoScrollFrame: number | undefined;

const ghostLabel = computed(() => {
  const key = draggingKey.value;
  if (key === null) return '';
  return rows.value.find(row => row.key === key)?.label ?? '';
});

const ghostStyle = computed(() => {
  const point = ghostPoint.value;
  if (!point) return {};
  const left = Math.max(8, Math.min(window.innerWidth - 236, point.x + 14));
  const top = Math.max(8, Math.min(window.innerHeight - 44, point.y - 16));
  return { transform: `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)` };
});

function rowLabel(key: string): string {
  if (key === 'folders') return t('header.sessionInfoFolders');
  if (key === 'context') return t('inspector.title');
  if (key === 'opened-tabs') return t('header.sessionInfoOpenedTabs');
  if (key === 'available-tabs') return t('header.sessionInfoAvailableTabs');
  const cardKey = sessionInfoCardKeyFromItem(key) ?? key;
  return cardTitleByKey.value.get(cardKey) ?? cardKey;
}

function rowShown(key: string): boolean {
  return key === 'context'
    ? (contextInspectorFeature.value?.enabled ?? contextInspectorEnabled.value)
    : !itemLayout.isItemHidden(key);
}

const rows = computed<LayoutMenuRow[]>(() =>
  orderedKeys.value.map((key, index) => ({
    key,
    label: rowLabel(key),
    shown: rowShown(key),
    switchDisabled: key === 'context' && contextInspectorLocked.value,
    canMoveUp: index > 0,
    canMoveDown: index < orderedKeys.value.length - 1,
  })),
);

async function setContextShown(shown: boolean): Promise<void> {
  if (contextInspectorLocked.value) return;
  await configStore().setExperimentalFlag('context_inspector', shown);
}

async function setRowShown(key: string, shown: boolean): Promise<void> {
  if (key === 'context') {
    await setContextShown(shown);
    return;
  }
  itemLayout.setItemHidden(key, !shown);
}

function toggleRow(key: string): void {
  if (key === 'context' && contextInspectorLocked.value) return;
  void setRowShown(key, !rowShown(key));
}

function rowElementForKey(key: string, selector = ''): HTMLElement | null {
  const el = menuRef.value?.el;
  if (!el) return null;
  const row = Array.from(el.querySelectorAll<HTMLElement>('.sil-row')).find(
    element => element.dataset.sessionInfoKey === key,
  );
  if (!row) return null;
  return selector ? row.querySelector<HTMLElement>(selector) : row;
}

async function moveRow(key: string, direction: 'up' | 'down'): Promise<void> {
  itemLayout.moveItem(key, direction, cardKeys.value);
  await nextTick();
  rowElementForKey(key, direction === 'up' ? '.sil-move-up' : '.sil-move-down')?.focus();
}

function resetLayout(): void {
  itemLayout.resetLayout();
}

function measureSlots(): SessionInfoListSlot[] {
  const list = listRef.value;
  if (!list) return [];
  return Array.from(list.querySelectorAll<HTMLElement>('.sil-row'))
    .map((el) => {
      const rect = el.getBoundingClientRect();
      return { key: el.dataset.sessionInfoKey ?? '', top: rect.top, height: rect.height };
    })
    .filter(slot => slot.key !== '')
    .toSorted((a, b) => a.top - b.top);
}

function resolveDropForKey(key: string | null, point: { x: number; y: number }): number | null {
  const list = listRef.value;
  if (!list || key === null) return null;
  const rect = list.getBoundingClientRect();
  return resolveDropIndex(measureSlots(), key, point, {
    top: rect.top,
    bottom: rect.bottom,
    left: rect.left,
    right: rect.right,
  });
}

function updateDropIndicator(point: { x: number; y: number }): void {
  const list = listRef.value;
  const key = draggingKey.value;
  if (!list || key === null) {
    dropIndicatorTop.value = null;
    return;
  }
  const slots = measureSlots();
  const index = resolveDropForKey(key, point);
  if (index === null) {
    dropIndicatorTop.value = null;
    return;
  }
  const others = slots.filter(slot => slot.key !== key);
  const listRect = list.getBoundingClientRect();
  let boundaryY: number;
  if (others.length === 0) {
    boundaryY = listRect.top;
  } else if (index <= 0) {
    boundaryY = others[0]?.top ?? listRect.top;
  } else if (index >= others.length) {
    const last = others[others.length - 1];
    boundaryY = last ? last.top + last.height : listRect.bottom;
  } else {
    const prev = others[index - 1];
    const next = others[index];
    const prevBottom = prev ? prev.top + prev.height : listRect.top;
    boundaryY = next ? (prevBottom + next.top) / 2 : prevBottom;
  }
  dropIndicatorTop.value = boundaryY - listRect.top + list.scrollTop;
}

function stopAutoScroll(): void {
  if (autoScrollFrame !== undefined && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(autoScrollFrame);
  }
  autoScrollFrame = undefined;
}

function autoScrollStep(): void {
  autoScrollFrame = undefined;
  if (draggingKey.value === null || !dragSession.active.value) {
    stopAutoScroll();
    return;
  }
  const list = listRef.value;
  if (list && list.scrollHeight > list.clientHeight) {
    const rect = list.getBoundingClientRect();
    const topDist = lastPointer.y - rect.top;
    const bottomDist = rect.bottom - lastPointer.y;
    let delta = 0;
    if (topDist < AUTO_SCROLL_EDGE && topDist >= -16) {
      delta = -Math.max(2, Math.ceil((1 - Math.max(0, topDist) / AUTO_SCROLL_EDGE) * AUTO_SCROLL_MAX_STEP));
    } else if (bottomDist < AUTO_SCROLL_EDGE && bottomDist >= -16) {
      delta = Math.max(2, Math.ceil((1 - Math.max(0, bottomDist) / AUTO_SCROLL_EDGE) * AUTO_SCROLL_MAX_STEP));
    }
    if (delta !== 0) {
      const before = list.scrollTop;
      list.scrollTop = before + delta;
      if (list.scrollTop !== before) updateDropIndicator(lastPointer);
    }
  }
  if (typeof requestAnimationFrame === 'function') {
    autoScrollFrame = requestAnimationFrame(autoScrollStep);
  }
}

function startAutoScroll(): void {
  stopAutoScroll();
  if (typeof requestAnimationFrame === 'function') {
    autoScrollFrame = requestAnimationFrame(autoScrollStep);
  }
}

function beginDrag(start: PointerDragStart<string>): boolean {
  if (!open.value || !listRef.value || !orderedKeys.value.includes(start.data)) return false;
  draggingKey.value = start.data;
  lastPointer = start.point;
  ghostPoint.value = start.point;
  updateDropIndicator(start.point);
  startAutoScroll();
  return true;
}

function finishDrag(dropped: boolean, point: { x: number; y: number }): void {
  stopAutoScroll();
  const key = draggingKey.value;
  draggingKey.value = null;
  dropIndicatorTop.value = null;
  ghostPoint.value = null;
  if (!dropped || key === null) return;
  const finalIndex = resolveDropForKey(key, point);
  if (finalIndex === null) return;
  itemLayout.moveItemToIndex(key, finalIndex, cardKeys.value);
  void nextTick(() => rowElementForKey(key, '.sil-grip')?.focus());
}

const dragSession = usePointerDragSession<string>({
  threshold: 4,
  begin: beginDrag,
  move: (point) => {
    if (draggingKey.value === null) return;
    lastPointer = point;
    ghostPoint.value = point;
    updateDropIndicator(point);
  },
  end: finishDrag,
});

function onGripPointerDown(event: PointerEvent, key: string): void {
  dragSession.onPointerDown(event, key);
}

function onGripClick(event: MouseEvent): void {
  if (dragSession.consumeClick()) return;
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

async function onGripKeydown(event: KeyboardEvent, key: string): Promise<void> {
  if (event.isComposing || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
  event.preventDefault();
  event.stopPropagation();
  itemLayout.moveItem(key, event.key === 'ArrowUp' ? 'up' : 'down', cardKeys.value);
  await nextTick();
  rowElementForKey(key, '.sil-grip')?.focus();
}

function isDragActiveOrPending(): boolean {
  return dragSession.active.value || dragSession.pending();
}

function onDocKeydownCapture(event: KeyboardEvent): void {
  if (!open.value || event.key !== 'Escape' || event.isComposing) return;
  if (isDragActiveOrPending()) return;
  event.preventDefault();
  event.stopPropagation();
  closeMenu({ refocus: true });
}

function onDocMouseDownCapture(event: MouseEvent): void {
  if (!open.value || !isDragActiveOrPending()) return;
  if (menuRef.value?.el?.contains(event.target as Node)) return;
  event.stopPropagation();
}

watch(open, (isOpen) => {
  if (isOpen) {
    document.addEventListener('keydown', onDocKeydownCapture, true);
    document.addEventListener('mousedown', onDocMouseDownCapture, true);
  } else {
    document.removeEventListener('keydown', onDocKeydownCapture, true);
    document.removeEventListener('mousedown', onDocMouseDownCapture, true);
  }
});

onScopeDispose(() => {
  stopAutoScroll();
  dragSession.cancel();
  document.removeEventListener('keydown', onDocKeydownCapture, true);
  document.removeEventListener('mousedown', onDocMouseDownCapture, true);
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
  const x = rect ? rect.left : Math.max(8, window.innerWidth - 300);
  const y = sidebarRect ? sidebarRect.top + 8 : rect ? rect.bottom + 8 : 56;
  await anchored.place(x, y, {
    alignRightTo,
    flipAboveGap: rect ? rect.height + 8 : 0,
  });
  await nextTick();
  if (open.value) menuRef.value?.el?.focus();
}

function closeMenu(options?: { refocus?: boolean }): void {
  dragSession.cancel();
  const target = returnFocusEl;
  anchored.close();
  if (options?.refocus && target?.isConnected) target.focus();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented) return;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  if (event.target instanceof HTMLElement && event.target.closest('.sil-grip')) return;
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
        :class="{ 'is-dragging': draggingKey !== null }"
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
        <div ref="listRef" class="sil-list" :class="{ 'is-dragging': draggingKey !== null }">
          <div
            v-for="row in rows"
            :key="row.key"
            class="sil-row"
            :class="{ 'is-hidden-item': !row.shown, 'is-drag-source': draggingKey === row.key }"
            :data-session-info-key="row.key"
          >
            <button
              type="button"
              class="sil-grip"
              :class="{ 'is-dragging': draggingKey === row.key }"
              :aria-label="t('header.sessionInfoDragHandle', { name: row.label })"
              @pointerdown="onGripPointerDown($event, row.key)"
              @click.stop="onGripClick"
              @keydown="onGripKeydown($event, row.key)"
            >
              <Icon name="grip" size="sm" />
            </button>
            <button
              type="button"
              class="sil-row-main"
              :aria-pressed="row.shown"
              :aria-label="row.label"
              @click="toggleRow(row.key)"
            >
              <span class="sil-row-name">{{ row.label }}</span>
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
                :disabled="row.switchDisabled"
                @update:model-value="setRowShown(row.key, $event)"
                @click.stop
              />
            </div>
          </div>
          <div
            v-if="draggingKey !== null && dropIndicatorTop !== null"
            class="sil-drop-indicator"
            :style="{ top: `${dropIndicatorTop}px` }"
            data-testid="session-info-drop-indicator"
            aria-hidden="true"
          />
        </div>
        <MenuItem separator />
        <MenuItem
          class="sil-reset-item"
          data-testid="session-info-reset-layout"
          @click="resetLayout"
        >
          <Icon name="undo" size="sm" />
          <span>{{ t('header.sessionInfoResetLayout') }}</span>
        </MenuItem>
      </Menu>
    </Transition>
  </Teleport>
  <Teleport to="body">
    <div
      v-if="draggingKey !== null && ghostPoint !== null"
      class="sil-drag-ghost"
      :style="ghostStyle"
      data-testid="session-info-drag-ghost"
      aria-hidden="true"
    >
      <Icon name="grip" size="sm" />
      <span class="sil-drag-ghost-label">{{ ghostLabel }}</span>
    </div>
  </Teleport>
</template>

<style scoped>
.sil-menu.ui-menu {
  width: 284px;
  box-sizing: border-box;
  max-height: calc(100vh - 32px);
  padding: var(--menu-pad);
  user-select: none;
}
.sil-menu:focus { outline: none; }
.sil-header {
  flex: none;
  padding: var(--space-1-5) var(--space-2) var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}
.sil-list {
  position: relative;
  flex: 0 1 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
  max-height: 336px;
  overflow-y: auto;
}
.sil-list.is-dragging { cursor: grabbing; }
.sil-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 34px;
  padding: 1px var(--space-1-5) 1px var(--space-1);
  border-radius: var(--radius-menu-item);
}
.sil-row:hover { background: var(--color-hover); }
.sil-row.is-drag-source { opacity: 0.35; }
.sil-grip {
  flex: none;
  width: 20px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-muted);
  cursor: grab;
  touch-action: none;
}
.sil-grip :deep(svg) { width: 14px; height: 14px; display: block; }
.sil-grip:hover { color: var(--color-text); background: var(--color-hover); }
.sil-grip:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.sil-grip:active,
.sil-grip.is-dragging { cursor: grabbing; }
.sil-row.is-hidden-item .sil-grip { color: var(--color-text-faint); opacity: 0.6; }
.sil-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  padding: 5px var(--space-1) 5px var(--space-1-5);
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
.sil-menu :deep(.ui-menu-sep) { flex: none; }
.sil-menu .sil-reset-item { flex: none; }
.sil-drop-indicator {
  position: absolute;
  left: var(--space-2);
  right: var(--space-2);
  z-index: 3;
  height: 2px;
  border-radius: var(--radius-full);
  background: var(--color-accent);
  pointer-events: none;
}
.sil-drag-ghost {
  position: fixed;
  top: 0;
  left: 0;
  z-index: var(--z-max, 2000);
  max-width: 224px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1-5) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised, var(--color-bg));
  box-shadow: var(--shadow-menu);
  color: var(--color-text);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  pointer-events: none;
}
.sil-drag-ghost :deep(svg) { flex: none; width: 14px; height: 14px; color: var(--color-text-faint); }
.sil-drag-ghost-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
