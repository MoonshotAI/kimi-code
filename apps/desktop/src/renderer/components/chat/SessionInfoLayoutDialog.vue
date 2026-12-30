<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon, IconButton, Switch } from '../../ui';
import { SettingsRow, SettingsSection } from '../../features/settings/ui';
import { useSessionInfoItemLayout } from '../../core/composables/useSessionInfoItemLayout';
import {
  resolveDropIndex,
  sessionInfoCardKeyFromItem,
  type SessionInfoListSlot,
} from '../../core/lib/sessionInfoLayout';
import { useUiPlugins } from '../../client/plugins';
import { usePointerDragSession, type PointerDragStart } from '../../client/composables/usePointerDragSession';

interface LayoutDialogRow {
  key: string;
  label: string;
  shown: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
}

interface OpenDialogOptions {
  anchor?: HTMLElement;
  returnFocus?: HTMLElement;
}

const AUTO_SCROLL_EDGE = 28;
const AUTO_SCROLL_MAX_STEP = 10;

const { t } = useI18n();
const { sessionCards } = useUiPlugins();
const itemLayout = useSessionInfoItemLayout();

const open = ref(false);
const listRef = ref<HTMLElement | null>(null);

const cardKeys = computed(() => sessionCards.value.map(card => card.key));
const orderedKeys = itemLayout.orderedKeys(cardKeys);
const cardTitleByKey = computed(() => new Map(sessionCards.value.map(card => [card.key, card.title])));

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

const rows = computed<LayoutDialogRow[]>(() =>
  orderedKeys.value.map((key, index) => ({
    key,
    label: rowLabel(key),
    shown: !itemLayout.isItemHidden(key),
    canMoveUp: index > 0,
    canMoveDown: index < orderedKeys.value.length - 1,
  })),
);

function setRowShown(key: string, shown: boolean): void {
  itemLayout.setItemHidden(key, !shown);
}

function toggleRow(key: string): void {
  setRowShown(key, itemLayout.isItemHidden(key));
}

function rowElementForKey(key: string, selector = ''): HTMLElement | null {
  const list = listRef.value;
  if (!list) return null;
  const row = Array.from(list.querySelectorAll<HTMLElement>('.sil-row')).find(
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

function onListKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented) return;
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  if (event.target instanceof HTMLElement && event.target.closest('.sil-grip')) return;
  const list = listRef.value;
  if (!list) return;
  const rowEls = Array.from(list.querySelectorAll<HTMLElement>('.sil-row'));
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

function closeDialog(): void {
  stopAutoScroll();
  dragSession.cancel();
  open.value = false;
}

function onDialogOpenChange(next: boolean): void {
  if (next) {
    open.value = true;
    return;
  }
  closeDialog();
}

async function openDialog(options?: OpenDialogOptions): Promise<void> {
  const trigger =
    options?.returnFocus?.isConnected ? options.returnFocus
      : options?.anchor?.isConnected ? options.anchor
        : document.querySelector<HTMLElement>('.ch-session-info');
  // Focus the trigger before opening so Dialog records it as previouslyFocused
  // and restores focus there on close (Esc, overlay, close button, Done).
  trigger?.focus();
  open.value = true;
  await nextTick();
}

watch(open, (isOpen) => {
  if (isOpen) return;
  stopAutoScroll();
  dragSession.cancel();
});

onScopeDispose(() => {
  stopAutoScroll();
  dragSession.cancel();
});

defineExpose({ openDialog, closeDialog, isOpen: open });
</script>

<template>
  <Dialog
    :open="open"
    :title="t('header.sessionInfoLayoutTitle')"
    :description="t('header.sessionInfoLayoutDesc')"
    size="md"
    panel-class="sil-dialog"
    initial-focus="[data-testid='session-info-layout-done']"
    @update:open="onDialogOpenChange"
  >
    <div
      ref="listRef"
      class="sil-list"
      :class="{ 'is-dragging': draggingKey !== null }"
      data-testid="session-info-layout-list"
      @keydown="onListKeydown"
    >
      <SettingsSection>
        <SettingsRow
          v-for="row in rows"
          :key="row.key"
          lines="one"
          class="sil-row settings-row-hover"
          :class="{ 'is-hidden-item': !row.shown, 'is-drag-source': draggingKey === row.key }"
          :data-session-info-key="row.key"
        >
          <template #lead>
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
          </template>
          <button
            type="button"
            class="sil-row-main"
            :aria-pressed="row.shown"
            :aria-label="row.label"
            @click="toggleRow(row.key)"
          >
            <span class="sil-row-name">{{ row.label }}</span>
          </button>
          <template #trail>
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
          </template>
        </SettingsRow>
      </SettingsSection>
      <div
        v-if="draggingKey !== null && dropIndicatorTop !== null"
        class="sil-drop-indicator"
        :style="{ top: `${dropIndicatorTop}px` }"
        data-testid="session-info-drop-indicator"
        aria-hidden="true"
      />
    </div>

    <template #foot>
      <div class="sil-foot">
        <Button
          class="sil-reset-btn"
          variant="secondary"
          icon="undo"
          data-testid="session-info-reset-layout"
          @click="resetLayout"
        >
          {{ t('header.sessionInfoResetLayout') }}
        </Button>
        <Button
          variant="primary"
          data-testid="session-info-layout-done"
          @click="closeDialog"
        >
          {{ t('common.done') }}
        </Button>
      </div>
    </template>
  </Dialog>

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
.sil-list {
  --sil-grip-w: 18px;
  --sil-row-gap: calc(10px * var(--ui-density));
  --sil-row-pad-x: var(--space-1);
  position: relative;
  max-height: min(420px, calc(100vh - 280px));
  margin-inline: calc(-1 * var(--space-2));
  padding-inline: var(--space-2);
  overflow-x: hidden;
  overflow-y: auto;
  user-select: none;
}
.sil-list.is-dragging { cursor: grabbing; }
.sil-row {
  position: relative;
  gap: var(--space-3);
  padding-inline: var(--sil-row-pad-x);
}
.sil-row.is-drag-source { opacity: 0.35; }
.sil-list :deep(.settings-section__list > .sil-row + .sil-row) { border-top: 0; }
.sil-row + .sil-row::after {
  content: '';
  position: absolute;
  top: 0;
  left: calc(var(--sil-row-pad-x) + var(--sil-grip-w) + var(--sil-row-gap));
  right: var(--sil-row-pad-x);
  z-index: 1;
  height: var(--p-hairline);
  background: var(--color-separator);
  pointer-events: none;
}
.sil-grip {
  flex: none;
  width: var(--sil-grip-w);
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-faint);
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
  display: flex;
  align-items: center;
  min-width: 0;
  width: 100%;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  text-align: left;
  cursor: pointer;
}
.sil-row-main:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.sil-row.is-hidden-item .sil-row-name { color: var(--color-text-quaternary); }
.sil-row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sil-move-btn :deep(svg) { width: 14px; height: 14px; }
.sil-foot {
  display: flex;
  align-items: center;
  width: 100%;
  gap: var(--space-2);
}
.sil-reset-btn { margin-inline-end: auto; }
.sil-drop-indicator {
  position: absolute;
  left: calc(var(--sil-row-pad-x) + var(--sil-grip-w) + var(--sil-row-gap));
  right: var(--sil-row-pad-x);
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
  z-index: calc(var(--z-max, 2000) + 20);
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

<style>
.ui-dialog.sil-dialog {
  --dialog-pad-x: var(--space-6);
  border-color: var(--color-separator);
  --space-05: calc(2px * var(--ui-density));
  --space-1: calc(4px * var(--ui-density));
  --space-1-5: calc(6px * var(--ui-density));
  --space-2: calc(8px * var(--ui-density));
  --space-3: calc(12px * var(--ui-density));
  --space-4: calc(16px * var(--ui-density));
  --space-5: calc(20px * var(--ui-density));
  --space-6: calc(24px * var(--ui-density));
  --space-8: calc(32px * var(--ui-density));
  --space-10: calc(40px * var(--ui-density));
  --space-12: calc(48px * var(--ui-density));
}
.ui-dialog.sil-dialog .ui-dialog__head {
  padding: var(--space-5) var(--space-6) 0;
}
.ui-dialog.sil-dialog .ui-dialog__title {
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: var(--space-6);
}
.ui-dialog.sil-dialog .ui-dialog__desc {
  margin-top: var(--space-05);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}
.ui-dialog.sil-dialog .ui-dialog__body {
  padding: var(--space-3) var(--space-6) var(--space-4);
}
.ui-dialog.sil-dialog .ui-dialog__foot {
  padding: var(--space-3) var(--space-6) var(--space-5);
}
.ui-dialog.sil-dialog .ui-button--md {
  height: calc(32px * var(--ui-density));
  padding: 0 calc(10px * var(--ui-density));
  line-height: var(--leading-settings-body);
}
</style>
