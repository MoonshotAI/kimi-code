<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { setContextInspectorEnabled, useContextInspector } from '../../core/composables';
import { setSessionInfoPanelOpen, useUiPlugins } from '../../client/plugins';
import { sessionsStore, workspacesStore } from '../../client/stores';
import { PanelContextMenu, SessionInfoPluginCards } from '../../features';
import { sessionWorktreeDisplay, type CompactPhase } from '../../features/support';
import { useSessionInfo, useWorkspaceViews, type PanelTab } from '../../client/composables';
import { usePointerDragSession, type PointerDragStart } from '../../client/composables/usePointerDragSession';
import type { PanelLauncherType } from '../../client/panel';
import SessionInfoContext from './SessionInfoContext.vue';
import SessionInfoFolder from './SessionInfoFolder.vue';
import SessionInfoTabs from './SessionInfoTabs.vue';
import { Icon } from '../../ui';
import type { SessionInfoMode } from '../../composables/useSessionInfoLayout';
import { sessionInfoAvailableItems, type PanelLauncherItem } from '../../lib/panelLauncher';
import {
  SESSION_INFO_CARD_PREFIX,
  STORAGE_KEYS,
  applyVisibleOrder,
  buildSessionInfoMenuItems,
  clearSessionInfoLayout,
  defaultSessionInfoOrder,
  dropSessionInfoKey,
  loadSessionInfoLayout,
  mergeSessionInfoOrder,
  moveSessionInfoItem,
  safeSetJson,
  saveSessionInfoLayout,
  sessionInfoDropIndex,
  sessionInfoIndicatorOrder,
  type SessionInfoCardMenu,
  type SessionInfoLayoutPreference,
  type SessionInfoMenuItem,
  type SessionInfoSlot,
} from '../../core/lib';

const props = withDefaults(defineProps<{
  sessionId: string;
  mode: SessionInfoMode;
  ctxUsed?: number;
  ctxMax?: number;
  loopControl?: unknown;
  modelId?: string;
  running?: boolean;
  hasMessages?: boolean;
  compactPhase?: CompactPhase;
  tabs?: PanelTab[];
  available?: PanelLauncherItem[];
}>(), {
  running: false,
  hasMessages: true,
  compactPhase: 'idle',
  tabs: () => [],
  available: () => [],
});

const emit = defineEmits<{
  openPr: [url: string];
  openDiff: [root: string];
  activate: [id: string];
  open: [type: PanelLauncherType];
  showTabs: [];
  compact: [];
  cancelCompact: [];
}>();

const { t } = useI18n();
const { contextInspectorEnabled } = useContextInspector();
const { sessionCards, panels: pluginPanels } = useUiPlugins();
const {
  rows: sessionInfoRows,
  contextState: sessionInfoContextState,
  foldersForSession,
  observe,
  unobserve,
  observeContext,
  unobserveContext,
  refreshContext,
  refreshing: sessionInfoRefreshing,
  refresh: refreshSessionInfo,
} = useSessionInfo();
const rows = computed(() => sessionInfoRows(props.sessionId));
const contextState = computed(() => sessionInfoContextState(props.sessionId));
const showFolders = ref(false);
let folderLoadingTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => rows.value.map(row => row.state.status), (statuses) => {
  if (folderLoadingTimer !== undefined) clearTimeout(folderLoadingTimer);
  folderLoadingTimer = undefined;
  showFolders.value = statuses.some(status => status !== 'loading');
  if (showFolders.value || !statuses.includes('loading')) return;
  folderLoadingTimer = setTimeout(() => {
    showFolders.value = true;
    folderLoadingTimer = undefined;
  }, 150);
}, { immediate: true });
onMounted(() => {
  setSessionInfoPanelOpen(true);
});

onScopeDispose(() => {
  setSessionInfoPanelOpen(false);
  if (folderLoadingTimer !== undefined) clearTimeout(folderLoadingTimer);
});
const folderSignature = computed(() =>
  JSON.stringify(foldersForSession(props.sessionId).map(folder => [folder.path, folder.primary])),
);

watch(
  [() => props.sessionId, folderSignature],
  ([sessionId], _previous, onCleanup) => {
    void observe(sessionId, foldersForSession(sessionId));
    onCleanup(() => unobserve(sessionId));
  },
  { immediate: true },
);

const session = computed(() => sessionsStore().sessions.find(item => item.id === props.sessionId));
const worktree = computed(() => sessionWorktreeDisplay(session.value));
const { mergedWorkspaces } = useWorkspaceViews();
const projectName = computed(() => {
  const current = session.value;
  if (current === undefined || worktree.value === null) return null;
  const workspaces = workspacesStore();
  const id = workspaces.workspaceIdForSession(current);
  return mergedWorkspaces.value.find((item) => item.id === id)?.name ?? null;
});
const primaryStatus = computed(() => rows.value.find(row => row.primary)?.state.status);
const primaryMissing = computed(() => worktree.value?.missing === true || primaryStatus.value === 'missing');
const refreshing = computed(() => sessionInfoRefreshing(props.sessionId));

function refresh(): void {
  void refreshSessionInfo(props.sessionId);
}

watch(
  () => [props.sessionId, session.value?.worktree?.missing === true] as const,
  ([sessionId, missing], [previousSessionId, previousMissing]) => {
    if (sessionId !== previousSessionId || missing === previousMissing) return;
    const known = primaryStatus.value;
    if (known === undefined || known === 'loading' || missing === (known === 'missing')) return;
    void refreshSessionInfo(sessionId);
  },
);

watch(
  [() => props.sessionId, contextInspectorEnabled],
  ([sessionId, enabled], _previous, onCleanup) => {
    if (!sessionId || !enabled) return;
    void observeContext(sessionId);
    onCleanup(() => unobserveContext(sessionId));
  },
  { immediate: true },
);

watch(
  () => [props.ctxUsed, props.ctxMax, props.modelId, props.running, props.compactPhase] as const,
  ([used, max, model, running, phase], [prevUsed, prevMax, prevModel, prevRunning, prevPhase]) => {
    if (!props.sessionId || !contextInspectorEnabled.value) return;
    const contextChanged = used !== prevUsed || max !== prevMax || model !== prevModel;
    const settled = (prevRunning === true && !running) || (prevPhase === 'compacting' && phase !== 'compacting');
    if (contextChanged || settled) {
      void refreshContext(props.sessionId);
    }
  },
);

type SessionInfoItemKind = 'folders' | 'context' | 'card' | 'opened-tabs' | 'available-tabs';
interface SessionInfoRenderItem {
  key: string;
  kind: SessionInfoItemKind;
  cardKey: string;
}

const bodyRef = ref<HTMLElement | null>(null);
const layout = ref<SessionInfoLayoutPreference>(loadSessionInfoLayout());
const defaultKeys = computed(() => defaultSessionInfoOrder(sessionCards.value.map(card => `${SESSION_INFO_CARD_PREFIX}${card.key}`)));
const orderedKeys = computed(() => mergeSessionInfoOrder(layout.value.order, defaultKeys.value));
const hiddenSet = computed(() => new Set(layout.value.hidden));
const hasAvailableTabs = computed(() =>
  sessionInfoAvailableItems(props.available, primaryMissing.value).length > 0
  || (!primaryMissing.value && pluginPanels.value.length > 0),
);

function isKeyVisible(key: string): boolean {
  if (key === 'context') return Boolean(props.sessionId) && contextInspectorEnabled.value;
  if (hiddenSet.value.has(key)) return false;
  if (key === 'folders') return showFolders.value;
  if (key === 'opened-tabs') return props.tabs.length > 0;
  if (key === 'available-tabs') return hasAvailableTabs.value;
  return true;
}

const visibleKeys = computed(() => orderedKeys.value.filter(isKeyVisible));
const lastVisibleKey = computed(() => visibleKeys.value.at(-1) ?? null);
const visibleOrderMap = computed(() => new Map(visibleKeys.value.map((key, index) => [key, index * 10])));

const domItems = computed<SessionInfoRenderItem[]>(() => defaultKeys.value.map((key) => {
  if (key === 'folders' || key === 'context' || key === 'opened-tabs' || key === 'available-tabs') {
    return { key, kind: key, cardKey: '' };
  }
  return { key, kind: 'card', cardKey: key.slice(SESSION_INFO_CARD_PREFIX.length) };
}));

function itemOrder(key: string): number {
  return visibleOrderMap.value.get(key) ?? 0;
}

function labelForKey(key: string): string {
  if (key === 'folders') return t('header.sessionInfoFolders');
  if (key === 'context') return t('inspector.title');
  if (key === 'opened-tabs') return t('header.sessionInfoOpenedTabs');
  if (key === 'available-tabs') return t('header.sessionInfoAvailableTabs');
  const cardKey = key.startsWith(SESSION_INFO_CARD_PREFIX) ? key.slice(SESSION_INFO_CARD_PREFIX.length) : key;
  return sessionCards.value.find(card => card.key === cardKey)?.title ?? key;
}

const hiddenMenuItems = computed(() => orderedKeys.value
  .filter(key => key === 'context' ? !contextInspectorEnabled.value : hiddenSet.value.has(key))
  .map(key => ({ key, label: labelForKey(key) })));

function commitLayout(next: SessionInfoLayoutPreference): void {
  layout.value = next;
  saveSessionInfoLayout(next);
}

function setContextVisible(visible: boolean): void {
  setContextInspectorEnabled(visible);
  safeSetJson(STORAGE_KEYS.contextInspector, visible);
}

function runLayoutAction(targetKey: string, actionId: string): void {
  if (actionId === 'move-up' || actionId === 'move-down') {
    commitLayout({
      ...layout.value,
      order: moveSessionInfoItem(orderedKeys.value, visibleKeys.value, targetKey, actionId === 'move-up' ? 'up' : 'down'),
    });
    return;
  }
  if (actionId === 'hide') {
    if (targetKey === 'context') {
      setContextVisible(false);
    } else if (!hiddenSet.value.has(targetKey)) {
      commitLayout({ ...layout.value, hidden: [...layout.value.hidden, targetKey] });
    }
    return;
  }
  if (actionId === 'show-all') {
    commitLayout({ ...layout.value, hidden: [] });
    return;
  }
  if (actionId === 'reset') {
    layout.value = { order: [], hidden: [] };
    clearSessionInfoLayout();
    return;
  }
  if (actionId.startsWith('show:')) {
    const key = actionId.slice('show:'.length);
    if (key === 'context') {
      setContextVisible(true);
    } else {
      commitLayout({ ...layout.value, hidden: layout.value.hidden.filter(item => item !== key) });
    }
  }
}

function menuItemsFor(targetKey: string): SessionInfoMenuItem[] {
  return buildSessionInfoMenuItems({
    targetKey,
    visibleKeys: visibleKeys.value,
    hiddenItems: hiddenMenuItems.value,
    labels: {
      moveUp: t('header.sessionInfoMoveUp'),
      moveDown: t('header.sessionInfoMoveDown'),
      hide: t('header.sessionInfoHide'),
      hideContext: t('header.sessionInfoHideContext'),
      showAll: t('header.sessionInfoShowAll'),
      reset: t('header.sessionInfoResetLayout'),
      formatShow: name => t('header.sessionInfoShowItem', { name }),
    },
  });
}

const cardLayoutMenu: SessionInfoCardMenu = {
  itemsFor: cardKey => menuItemsFor(`${SESSION_INFO_CARD_PREFIX}${cardKey}`),
  select: (cardKey, actionId) => runLayoutAction(`${SESSION_INFO_CARD_PREFIX}${cardKey}`, actionId),
};

const contextMenuRef = ref<InstanceType<typeof PanelContextMenu> | null>(null);
const contextMenuItems = ref<SessionInfoMenuItem[]>([]);
const contextMenuTargetKey = ref<string | null>(null);

function openItemMenu(targetKey: string, x: number, y: number, keyboard: boolean, trigger?: HTMLElement): void {
  contextMenuTargetKey.value = targetKey;
  contextMenuItems.value = menuItemsFor(targetKey);
  void contextMenuRef.value?.show(x, y, trigger, keyboard);
}

function onLayoutMenuSelect(id: string): void {
  const target = contextMenuTargetKey.value;
  if (target !== null) runLayoutAction(target, id);
}

function onItemContextMenu(event: MouseEvent, item: SessionInfoRenderItem): void {
  if (item.kind === 'card') return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (target?.closest('.si-grip')) return;
  const keyboard = event.clientX === 0 && event.clientY === 0;
  const heading = target?.closest('.sif-head, .sic-heading, .sit-label') ?? null;
  if (!heading && !keyboard) return;
  event.preventDefault();
  event.stopPropagation();
  const active = keyboard && document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const anchor = active ?? (heading instanceof HTMLElement ? heading : (event.currentTarget as HTMLElement));
  const rect = anchor.getBoundingClientRect();
  openItemMenu(
    item.key,
    keyboard ? rect.left : event.clientX,
    keyboard ? rect.bottom : event.clientY,
    keyboard,
    anchor,
  );
}

const draggingKey = ref<string | null>(null);
const dropIndex = ref<number | null>(null);
const ghostPoint = ref<{ x: number; y: number } | null>(null);
let dragSlots: SessionInfoSlot[] = [];

const indicatorOrder = computed(() =>
  draggingKey.value === null || dropIndex.value === null
    ? 0
    : sessionInfoIndicatorOrder(
        visibleKeys.value.map((key, index) => ({ key, order: index * 10 })),
        draggingKey.value,
        dropIndex.value,
      ),
);

const ghostStyle = computed(() => {
  const point = ghostPoint.value;
  if (!point) return {};
  const bodyLeft = bodyRef.value?.getBoundingClientRect().left ?? 0;
  const x = Math.max(8, bodyLeft - 250);
  const y = Math.max(8, Math.min(window.innerHeight - 48, point.y - 20));
  return { transform: `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)` };
});

function beginDrag(start: PointerDragStart<string>): boolean {
  const body = bodyRef.value;
  if (!body || !visibleOrderMap.value.has(start.data)) return false;
  const measured: SessionInfoSlot[] = [...body.querySelectorAll<HTMLElement>('[data-si-item-key]')]
    .map((el) => {
      const rect = el.getBoundingClientRect();
      return { key: el.dataset['siItemKey'] ?? '', top: rect.top, height: rect.height };
    })
    .filter(slot => slot.key !== '')
    .toSorted((a, b) => a.top - b.top);
  if (measured.length === 0) return false;
  dragSlots = measured;
  draggingKey.value = start.data;
  dropIndex.value = sessionInfoDropIndex(dragSlots, start.data, start.point.y);
  ghostPoint.value = { x: start.point.x, y: start.point.y };
  contextMenuRef.value?.close();
  return true;
}

const dragSession = usePointerDragSession<string>({
  threshold: 4,
  begin: beginDrag,
  move: (point) => {
    ghostPoint.value = point;
    if (draggingKey.value !== null) {
      dropIndex.value = sessionInfoDropIndex(dragSlots, draggingKey.value, point.y);
    }
  },
  end: (dropped) => {
    const key = draggingKey.value;
    const to = dropIndex.value;
    const before = visibleKeys.value;
    draggingKey.value = null;
    dropIndex.value = null;
    ghostPoint.value = null;
    dragSlots = [];
    if (!dropped || key === null || to === null) return;
    const nextVisible = dropSessionInfoKey(before, key, to);
    if (nextVisible.join('\0') === before.join('\0')) return;
    commitLayout({ ...layout.value, order: applyVisibleOrder(orderedKeys.value, nextVisible) });
  },
});

function onGripPointerDown(event: PointerEvent, key: string): void {
  dragSession.onPointerDown(event, key);
}

function onGripClick(event: MouseEvent, key: string): void {
  if (dragSession.consumeClick()) return;
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  openItemMenu(key, rect.right + 4, rect.top, false, event.currentTarget as HTMLElement);
}

function onGripContextMenu(event: MouseEvent, key: string): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const keyboard = event.clientX === 0 && event.clientY === 0;
  openItemMenu(key, keyboard ? rect.right : event.clientX, keyboard ? rect.bottom : event.clientY, keyboard, event.currentTarget as HTMLElement);
}
</script>

<template>
  <aside class="session-info" :class="`is-${mode}`" role="complementary" :aria-label="t('header.sessionInfo')">
    <div ref="bodyRef" class="si-body" :class="{ 'is-dragging': draggingKey !== null }">
      <template v-for="item in domItems" :key="item.key">
        <div
          v-if="isKeyVisible(item.key)"
          class="si-item"
          :class="{
            'si-sep': item.key !== lastVisibleKey,
            'is-drag-source': draggingKey === item.key,
          }"
          :style="{ order: itemOrder(item.key) }"
          :data-si-item-key="item.key"
          @contextmenu="onItemContextMenu($event, item)"
        >
          <button
            type="button"
            class="si-grip"
            :class="{ 'is-active': draggingKey === item.key }"
            :aria-label="t('header.sessionInfoDragHandle')"
            :title="t('header.sessionInfoDragHandle')"
            data-testid="session-info-grip"
            @pointerdown="onGripPointerDown($event, item.key)"
            @click.stop="onGripClick($event, item.key)"
            @contextmenu.prevent.stop="onGripContextMenu($event, item.key)"
          >
            <Icon name="grip" size="sm" />
          </button>

          <div v-if="item.kind === 'folders'" class="si-folders">
            <SessionInfoFolder
              v-for="row in rows"
              :key="row.path"
              :row="row"
              :show-primary-badge="rows.length > 1"
              :worktree="worktree"
              :label="row.primary ? projectName : null"
              :refreshing="refreshing"
              @open-pr="(url) => emit('openPr', url)"
              @open-diff="(root) => emit('openDiff', root)"
              @retry="refresh"
            />
          </div>
          <SessionInfoContext
            v-else-if="item.kind === 'context'"
            :state="contextState"
            :ctx-used="ctxUsed"
            :ctx-max="ctxMax"
            :loop-control="loopControl"
            :can-compact="Boolean(sessionId) && hasMessages"
            :compact-phase="compactPhase"
            @compact="emit('compact')"
            @cancel-compact="emit('cancelCompact')"
          />
          <SessionInfoPluginCards
            v-else-if="item.kind === 'card'"
            :only-keys="[item.cardKey]"
            :layout-menu="cardLayoutMenu"
          />
          <SessionInfoTabs
            v-else-if="item.kind === 'opened-tabs'"
            section="opened"
            :tabs="tabs"
            :available="available"
            :browser-only="primaryMissing"
            @activate="(id) => emit('activate', id)"
            @open="(type) => emit('open', type)"
            @show-tabs="emit('showTabs')"
          />
          <SessionInfoTabs
            v-else-if="item.kind === 'available-tabs'"
            section="available"
            :tabs="tabs"
            :available="available"
            :browser-only="primaryMissing"
            @activate="(id) => emit('activate', id)"
            @open="(type) => emit('open', type)"
            @show-tabs="emit('showTabs')"
          />
        </div>
      </template>
      <div
        v-if="draggingKey !== null"
        class="si-drop-indicator"
        :style="{ order: indicatorOrder }"
        aria-hidden="true"
      />
    </div>
    <PanelContextMenu ref="contextMenuRef" :items="contextMenuItems" @select="onLayoutMenuSelect" />
    <Teleport to="body">
      <div v-if="draggingKey !== null && ghostPoint !== null" class="si-drag-ghost" :style="ghostStyle" aria-hidden="true">
        <Icon name="grip" size="sm" />
        <span>{{ labelForKey(draggingKey) }}</span>
      </div>
    </Teleport>
  </aside>
</template>

<style scoped>
.session-info { box-sizing: border-box; flex: none; min-height: 0; color: var(--color-text); }
.session-info.is-sidebar {
  width: 280px;
  overflow-x: hidden;
  overflow-y: auto;
  border-left: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
}
.session-info.is-sidebar > .si-body { width: calc(280px - var(--p-hairline)); }
.session-info.is-floating {
  position: absolute;
  z-index: var(--z-sticky);
  top: var(--space-3);
  right: var(--space-3);
  width: 280px;
  max-width: calc(100% - var(--space-6));
  max-height: calc(100% - var(--space-6));
  overflow-y: auto;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-menu, var(--shadow-sm));
}
.si-body { display: flex; flex-direction: column; }
.si-body.is-dragging { user-select: none; cursor: grabbing; }
.si-body.is-dragging :deep(iframe) { pointer-events: none !important; }
.si-item {
  position: relative;
  flex: none;
  min-width: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.si-item.si-sep::after {
  content: "";
  position: absolute;
  right: var(--space-4);
  bottom: 0;
  left: var(--space-4);
  z-index: 1;
  height: var(--p-hairline);
  background: var(--color-line);
  pointer-events: none;
}
.si-item.is-drag-source { opacity: 0.4; }
.si-grip {
  position: absolute;
  top: 13px;
  left: 0;
  z-index: 2;
  width: 16px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-faint);
  cursor: grab;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.si-item:hover > .si-grip,
.si-item:focus-within > .si-grip,
.si-grip:focus-visible,
.si-grip.is-active {
  opacity: 1;
  pointer-events: auto;
}
.si-grip:hover { color: var(--color-text-muted); background: var(--color-hover); }
.si-grip:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.si-grip:active { cursor: grabbing; }
.si-drop-indicator {
  position: relative;
  z-index: 3;
  flex: none;
  height: 2px;
  margin: -1px var(--space-4);
  border-radius: var(--radius-full);
  background: var(--color-accent);
  pointer-events: none;
}
.si-folders { position: relative; min-height: 0; padding: var(--space-3) 0 var(--space-4); }
.si-drag-ghost {
  position: fixed;
  top: 0;
  left: 0;
  z-index: var(--z-max);
  width: 240px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised, var(--color-bg));
  box-shadow: var(--shadow-menu, var(--shadow-sm));
  color: var(--color-text);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  pointer-events: none;
}
.si-drag-ghost :deep(.kw-icon) { flex: none; color: var(--color-text-faint); }
.si-drag-ghost > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
