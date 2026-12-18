<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Card } from '@moonshot-ai/app-ui';
import VirtualList from './VirtualList.vue';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';

export interface ConversationTocItem {
  id: string;
  role: ChatTurn['role'];
  no: number;
  title: string;
}

const props = defineProps<{
  items: ConversationTocItem[];
  sessionId?: string;
  activeTurnId: string | null;
  mobile?: boolean;
  sessionLoading?: boolean;
  windowHistory?: boolean;
}>();

const emit = defineEmits<{
  select: [turnId: string];
}>();

const { t } = useI18n();
const listDomId = useId();

function clearPreviewOnBlur(event: FocusEvent): void {
  if (event.relatedTarget instanceof Node && navRef.value?.contains(event.relatedTarget)) return;
  closeDirectory();
}

const RAIL_ROW_HEIGHT = 8;
const DIRECTORY_ROW_HEIGHT = 36;
const DIRECTORY_ROW_GAP = 4;
const EXPANDED_WIDTH = 260;
const RIGHT_INSET = 12;
const HOVER_OPEN_DELAY_MS = 180;
const HOVER_CLOSE_DELAY_MS = 250;
let openTimer: ReturnType<typeof setTimeout> | undefined;
let closeTimer: ReturnType<typeof setTimeout> | undefined;

const navRef = ref<HTMLElement | null>(null);
const expandedWidth = ref(EXPANDED_WIDTH);
const expanded = ref(false);
const hoveredId = ref<string | null>(null);
const panelHeight = ref(360);
const railRef = ref<HTMLElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
const canScrollUp = ref(false);
const canScrollDown = ref(false);
const railWavePosition = ref<number | null>(null);
const listHistoryRef = ref<{ reveal: (id: string) => Promise<unknown>; release: () => void } | null>(null);
const railHistoryRef = ref<{ reveal: (id: string) => Promise<unknown>; release: () => void } | null>(null);
const directoryEntries = new Map<string, HTMLElement>();
const virtualDirectory = computed(() => props.items.length > 80);
function tocItemKey(item: ConversationTocItem): string {
  return item.id;
}
let alignmentVersion = 0;
let manualBrowse = false;
let hoverPositioning = false;
let lastRailPointer: { x: number; y: number } | null = null;

function registerEntry(id: string, element: unknown): void {
  if (element instanceof HTMLElement) directoryEntries.set(id, element);
  else directoryEntries.delete(id);
}

function updateScrollEdges(): void {
  const list = listRef.value;
  canScrollUp.value = !!list && list.scrollTop > 1;
  canScrollDown.value = !!list && list.scrollHeight - list.clientHeight - list.scrollTop > 1;
}

function syncRail(): void {
  updateScrollEdges();
  if (hoverPositioning) return;
  const list = listRef.value;
  const rail = railRef.value;
  if (!list || !rail || !directoryEntries.size) return;
  const center = list.getBoundingClientRect().top + list.clientHeight / 2;
  let nearest: { id: string; distance: number; top: number; height: number } | null = null;
  for (const [id, element] of directoryEntries) {
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0) continue;
    const distance = center < rect.top ? rect.top - center : center > rect.bottom ? center - rect.bottom : 0;
    if (nearest === null || distance < nearest.distance) nearest = { id, distance, top: rect.top, height: rect.height };
  }
  if (!nearest) return;
  const index = itemIndices.value.get(nearest.id);
  if (index === undefined) return;
  const fraction = Math.max(0, Math.min(1, (center - nearest.top) / nearest.height));
  rail.scrollTop = Math.max(0, (index + fraction) * RAIL_ROW_HEIGHT - rail.clientHeight / 2 + 8);
}

async function revealDirectoryItem(id: string | null, version: number): Promise<void> {
  if (!id || !itemIndices.value.has(id)) return;
  await nextTick();
  if (version !== alignmentVersion || !panelVisible.value) return;
  if (virtualDirectory.value) await listHistoryRef.value?.reveal(id);
  if (version !== alignmentVersion || !panelVisible.value) return;
  const list = listRef.value;
  const entry = directoryEntries.get(id);
  if (list && entry) {
    const bounds = list.getBoundingClientRect();
    const rect = entry.getBoundingClientRect();
    list.scrollTop += rect.top - bounds.top - (list.clientHeight - rect.height) / 2;
    syncRail();
  }
  listHistoryRef.value?.release();
}

function beginDirectoryBrowse(): void {
  hoverPositioning = false;
  listHistoryRef.value?.release();
  manualBrowse = true;
  alignmentVersion++;
}

async function scrollFromRail(event: WheelEvent): Promise<void> {
  if (event.ctrlKey || event.deltaY === 0) return;
  event.preventDefault();
  openDirectory();
  beginDirectoryBrowse();
  await nextTick();
  const list = listRef.value;
  if (!list) return;
  const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? list.clientHeight : 1;
  list.scrollTop += event.deltaY * unit;
  syncRail();
}
const panelVisible = computed(() => expanded.value && visible.value);
const itemIndices = computed(() => new Map(props.items.map((item, index) => [item.id, index])));
const hoveredIndex = computed(() => hoveredId.value === null ? -1 : itemIndices.value.get(hoveredId.value) ?? -1);
const wavePosition = computed(() => railWavePosition.value ?? (hoveredIndex.value < 0 ? null : hoveredIndex.value));

function barScale(id: string): number {
  const index = itemIndices.value.get(id);
  if (index === undefined || wavePosition.value === null) return 1;
  const proximity = Math.max(0, 1 - Math.abs(index - wavePosition.value) / 3);
  return 1 + 2.5 * Math.pow(proximity, 1.5);
}

watch([listRef, () => props.items.length, panelHeight], (_, __, onCleanup) => {
  updateScrollEdges();
  const list = listRef.value;
  if (!list || typeof ResizeObserver === 'undefined') return;
  const resizeObserver = new ResizeObserver(updateScrollEdges);
  resizeObserver.observe(list);
  const content = list.querySelector('.virtual-list');
  if (content) resizeObserver.observe(content);
  onCleanup(() => resizeObserver.disconnect());
}, { flush: 'post' });

watch(() => props.sessionId, closeDirectory, { immediate: true });

function cancelScheduledOpen(): void {
  if (openTimer === undefined) return;
  clearTimeout(openTimer);
  openTimer = undefined;
}

function cancelScheduledClose(): void {
  if (closeTimer === undefined) return;
  clearTimeout(closeTimer);
  closeTimer = undefined;
}

function scheduleOpenDirectory(): void {
  cancelScheduledClose();
  if (expanded.value || openTimer !== undefined) return;
  openTimer = setTimeout(() => {
    openTimer = undefined;
    openDirectory();
  }, HOVER_OPEN_DELAY_MS);
}

function scheduleCloseDirectory(): void {
  cancelScheduledOpen();
  cancelScheduledClose();
  if (!expanded.value || navRef.value?.contains(document.activeElement)) return;
  closeTimer = setTimeout(() => {
    closeTimer = undefined;
    closeDirectory();
  }, HOVER_CLOSE_DELAY_MS);
}

function closeDirectory(): void {
  cancelScheduledOpen();
  cancelScheduledClose();
  listHistoryRef.value?.release();
  alignmentVersion++;
  expanded.value = false;
  hoveredId.value = null;
  manualBrowse = false;
  hoverPositioning = false;
  lastRailPointer = null;
  railWavePosition.value = null;
}

function openDirectory(): void {
  cancelScheduledOpen();
  cancelScheduledClose();
  if (expanded.value) return;
  expanded.value = true;
  manualBrowse = hoverPositioning;
  void revealDirectoryItem(hoveredId.value ?? props.activeTurnId, ++alignmentVersion);
}

function highlightItem(id: string, event?: MouseEvent): void {
  if (event) {
    if (lastRailPointer?.x === event.clientX && lastRailPointer.y === event.clientY) return;
    lastRailPointer = { x: event.clientX, y: event.clientY };
    const index = itemIndices.value.get(id);
    const row = event.currentTarget;
    if (index !== undefined && row instanceof HTMLElement) {
      const rect = row.getBoundingClientRect();
      const fraction = rect.height > 0 ? Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) - 0.5 : 0;
      railWavePosition.value = index + fraction;
    }
  }
  const unchanged = hoveredId.value === id && hoverPositioning;
  hoveredId.value = id;
  if (event) scheduleOpenDirectory();
  else openDirectory();
  hoverPositioning = true;
  manualBrowse = true;
  if (!unchanged && panelVisible.value) void revealDirectoryItem(id, ++alignmentVersion);
}

function leaveRail(): void {
  hoverPositioning = false;
  lastRailPointer = null;
  railWavePosition.value = null;
}

function leaveNav(): void {
  leaveRail();
  if (!expanded.value) {
    cancelScheduledOpen();
    hoveredId.value = null;
    manualBrowse = false;
    return;
  }
  scheduleCloseDirectory();
}

function focusItem(id: string): void {
  railWavePosition.value = null;
  hoveredId.value = id;
  openDirectory();
  hoverPositioning = false;
  manualBrowse = true;
  void revealDirectoryItem(id, ++alignmentVersion);
}

let observer: ResizeObserver | null = null;

function measure(): void {
  const nav = navRef.value;
  const parent = nav?.offsetParent as HTMLElement | null;
  if (!nav || !parent) return;
  const navLeft = nav.getBoundingClientRect().left;
  const parentRight = parent.getBoundingClientRect().right;
  const availableWidth = parentRight - navLeft - 44 - RIGHT_INSET;
  expandedWidth.value = Math.max(0, Math.min(EXPANDED_WIDTH, availableWidth));
  const parentHeight = parent.getBoundingClientRect().height;
  panelHeight.value = Math.max(80, Math.min(360, parentHeight - 160, parentHeight * 0.7));
}

const visible = computed(
  () => !props.mobile && !props.sessionLoading && props.items.length > 2,
);

watch(
  visible,
  (isVisible) => {
    observer?.disconnect();
    observer = null;
    if (!isVisible) { closeDirectory(); return; }
    void nextTick(() => {
      const nav = navRef.value;
      const parent = nav?.offsetParent as HTMLElement | null;
      if (!nav || !parent) return;
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(measure);
        observer.observe(parent);
      }
      measure();
    });
  },
  { immediate: true },
);

watch(() => props.activeTurnId, (id) => {
  if (panelVisible.value && !manualBrowse) void revealDirectoryItem(id, ++alignmentVersion);
  if (!panelVisible.value && id) {
    const sessionId = props.sessionId;
    void nextTick(async () => {
      if (panelVisible.value || props.activeTurnId !== id) return;
      if (props.windowHistory) await railHistoryRef.value?.reveal(id);
      if (panelVisible.value || props.activeTurnId !== id || props.sessionId !== sessionId) return;
      const index = itemIndices.value.get(id);
      const rail = railRef.value;
      if (rail && index !== undefined) rail.scrollTop = Math.max(0, (index + 0.5) * RAIL_ROW_HEIGHT - rail.clientHeight / 2 + 8);
      railHistoryRef.value?.release();
    });
  }
}, { immediate: true });

onBeforeUnmount(() => {
  cancelScheduledOpen();
  cancelScheduledClose();
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <nav
    v-if="visible"
    ref="navRef"
    class="conversation-toc"
    :class="{ expanded: panelVisible }"
    :style="{ '--toc-rail-step': `${RAIL_ROW_HEIGHT}px`, '--toc-expanded-width': `${expandedWidth}px`, '--toc-panel-height': `${panelHeight}px` }"
    :aria-label="t('conversation.toc')"
    @mouseenter="scheduleOpenDirectory"
    @mouseleave="leaveNav"
    @focusout="clearPreviewOnBlur"
    @keydown.esc.stop="closeDirectory"
  >
    <div ref="railRef" class="toc-scroll" @wheel="scrollFromRail" @mouseleave="leaveRail">
      <VirtualList ref="railHistoryRef" :key="String(windowHistory)" :items="items" :item-key="tocItemKey" :enabled="windowHistory === true" :item-size="RAIL_ROW_HEIGHT" scroll-root=".toc-scroll">
        <template #default="{ item }: { item: ConversationTocItem }">
          <button
            type="button"
            class="toc-row"
            :class="{
              active: activeTurnId === item.id,
              hovered: hoveredId === item.id,
            }"
            :style="{ '--toc-bar-scale': barScale(item.id) }"
            :aria-label="item.title"
            :aria-controls="panelVisible ? listDomId : undefined"
            :aria-expanded="panelVisible"
            :aria-current="activeTurnId === item.id ? 'location' : undefined"
            @mouseenter="highlightItem(item.id, $event)"
            @mousemove="highlightItem(item.id, $event)"
            @focus="focusItem(item.id)"
            @click="emit('select', item.id)"
          >
            <span class="toc-bar" />
          </button>
        </template>
      </VirtualList>
    </div>
    <Transition name="toc-dir">
    <Card v-if="panelVisible" :id="listDomId" class="toc-directory" :class="{ 'can-scroll-up': canScrollUp, 'can-scroll-down': canScrollDown }" size="sm">
      <div ref="listRef" class="toc-list" role="list" @scroll="syncRail" @wheel="beginDirectoryBrowse" @pointerdown="beginDirectoryBrowse" @keydown="beginDirectoryBrowse">
        <VirtualList ref="listHistoryRef" :items="items" :item-key="tocItemKey" :enabled="virtualDirectory" :item-size="DIRECTORY_ROW_HEIGHT" :gap="DIRECTORY_ROW_GAP" scroll-root=".toc-list">
          <template #default="{ item, index }: { item: ConversationTocItem; index: number }">
        <div
          :ref="element => registerEntry(item.id, element)"
          role="listitem"
          :aria-posinset="index + 1"
          :aria-setsize="items.length"
          class="toc-entry"
          :class="{ active: activeTurnId === item.id, hovered: hoveredId === item.id }"
          @mouseenter="hoveredId = item.id"
          @mouseleave="hoveredId = null"
        >
          <button
            type="button"
            class="toc-link"
            :aria-label="item.title"
            :aria-current="activeTurnId === item.id ? 'location' : undefined"
            @focus="hoveredId = item.id"
            @click="emit('select', item.id)"
          ><span class="toc-title">{{ item.title }}</span></button>
        </div>
          </template>
        </VirtualList>
      </div>
    </Card>
    </Transition>
  </nav>
</template>

<style scoped>
.conversation-toc {
  position: absolute;
  z-index: var(--z-sticky);
  top: 50%;
  left: var(--space-3);
  transform: translateY(-50%);
  width: 44px;
  max-height: min(240px, calc(100% - 160px));
  display: flex;
  flex-direction: column;
}
.conversation-toc.expanded::before {
  content: '';
  position: absolute;
  z-index: -1;
  top: 50%;
  left: 0;
  width: calc(100% + var(--space-1));
  height: var(--toc-panel-height);
  transform: translateY(-50%);
}
.toc-scroll {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  padding: var(--space-2) 0;
}
.toc-scroll::-webkit-scrollbar { display: none; }
.toc-row {
  display: flex;
  align-items: center;
  width: 44px;
  height: var(--toc-rail-step);
  padding: 0 var(--space-2);
  border: none;
  background: transparent;
  cursor: pointer;
}
.toc-row:focus-visible {
  outline: 1.5px solid var(--color-text-faint);
  outline-offset: -2px;
  border-radius: var(--radius-sm);
}
.toc-bar {
  width: 8px;
  height: 2px;
  border-radius: var(--radius-full);
  background: var(--color-fill-4);
  transform: scaleX(var(--toc-bar-scale, 1));
  transform-origin: left center;
  transition: transform var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}
.toc-row.active .toc-bar { background: var(--color-text-muted); }
.toc-row.hovered .toc-bar,
.toc-row:focus-visible .toc-bar { background: var(--color-text); }
.toc-directory.ui-card {
  position: absolute;
  top: 50%;
  left: 44px;
  transform: translateY(-50%);
  transform-origin: left center;
  width: var(--toc-expanded-width);
  box-sizing: border-box;
  background: var(--color-menu-bg-frost);
  -webkit-backdrop-filter: var(--p-menu-backdrop);
  backdrop-filter: var(--p-menu-backdrop);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-menu);
}
.toc-dir-enter-active {
  transition: opacity var(--duration-base) var(--ease-out),
    translate var(--duration-base) var(--ease-out),
    scale var(--duration-base) var(--ease-out);
}
.toc-dir-leave-active {
  transition: opacity var(--duration-fast) ease-in,
    translate var(--duration-fast) ease-in;
}
.toc-dir-enter-from {
  opacity: 0;
  translate: calc(var(--space-1) * -1) 0;
  scale: 0.97;
}
.toc-dir-leave-to {
  opacity: 0;
  translate: -2px 0;
}
.toc-directory.ui-card :deep(.ui-card__body) {
  padding: var(--space-2);
}
.toc-list {
  box-sizing: border-box;
  max-height: calc(var(--toc-panel-height) - var(--space-2) * 2 - var(--p-hairline) * 2);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  padding: 0;
  margin: 0;
}
.toc-directory.can-scroll-up .toc-list {
  mask-image: linear-gradient(to bottom, transparent, black var(--space-4));
}
.toc-directory.can-scroll-down .toc-list {
  mask-image: linear-gradient(to top, transparent, black var(--space-4));
}
.toc-directory.can-scroll-up.can-scroll-down .toc-list {
  mask-image: linear-gradient(to bottom, transparent, black var(--space-4), black calc(100% - var(--space-4)), transparent);
}
.toc-entry {
  display: flex;
  align-items: center;
  border-radius: calc(var(--radius-lg) - var(--space-2));
}
.toc-entry + .toc-entry { margin-top: var(--space-1); }
.toc-link {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 36px;
  min-height: 36px;
  padding: var(--space-2);
  border: none;
  border-radius: calc(var(--radius-lg) - var(--space-2));
  background: none;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  text-align: left;
  font-weight: var(--weight-regular);
  cursor: pointer;
}
.toc-link:focus-visible {
  outline: 1.5px solid var(--color-text-faint);
  outline-offset: -1.5px;
}
.toc-entry.active .toc-link { background: var(--color-fill-2); color: var(--color-text); }
.toc-entry.hovered .toc-link,
.toc-entry .toc-link:hover,
.toc-link:focus-visible { background: var(--color-hover); color: var(--color-text); }
.toc-entry.active.hovered .toc-link,
.toc-entry.active .toc-link:hover { background: var(--color-fill-2); }
.toc-title {
  display: block;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--ui-b2);
  line-height: round(calc(var(--ui-b2) * 1.42), 1px);
}
@media (prefers-reduced-motion: reduce) {
  .toc-bar,
  .toc-link { transition: none; }
  .toc-dir-enter-active { transition: opacity var(--duration-base) var(--ease-out); }
  .toc-dir-leave-active { transition: opacity var(--duration-fast) ease-in; }
  .toc-dir-enter-from,
  .toc-dir-leave-to { translate: none; scale: 1; }
}
</style>
