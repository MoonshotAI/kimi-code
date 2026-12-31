<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useSessionInfoItemLayout } from '../../core/composables/useSessionInfoItemLayout';
import {
  buildSessionInfoMenuItems,
  SESSION_INFO_MENU_CUSTOMIZE_ID,
  SESSION_INFO_MENU_TOGGLE_ID,
  sessionInfoSectionKeyFromMenuId,
  useSessionInfoLayoutItems,
} from '../../core/composables/useSessionInfoLayoutItems';
import { sessionInfoCardItemKey, sessionInfoCardKeyFromItem } from '../../core/lib/sessionInfoLayout';
import { setSessionInfoPanelOpen, useUiPlugins } from '../../client/plugins';
import { sessionsStore, workspacesStore } from '../../client/stores';
import { PanelContextMenu, SessionInfoPluginCards } from '../../features';
import { usePanelTabContextMenu } from '../../lib/panelTabContextMenu';
import { sessionWorktreeDisplay, type CompactPhase } from '../../features/support';
import { useSessionInfo, useWorkspaceViews, type PanelTab } from '../../client/composables';
import type { PanelLauncherType } from '../../client/panel';
import SessionInfoContext from './SessionInfoContext.vue';
import SessionInfoFolder from './SessionInfoFolder.vue';
import SessionInfoTabs from './SessionInfoTabs.vue';
import type { SessionInfoMode } from '../../composables/useSessionInfoLayout';
import { sessionInfoAvailableItems, type PanelLauncherItem } from '../../lib/panelLauncher';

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
  customize: [returnFocus?: HTMLElement];
  toggleVisibility: [];
}>();

const { t } = useI18n();
const layoutItems = useSessionInfoLayoutItems();
const asideRef = ref<HTMLElement | null>(null);
const contextMenu = usePanelTabContextMenu({
  id: 'session-info-panel.context',
  // A mounted session-info panel is visible (sidebar open or floating overlay open).
  items: () => buildSessionInfoMenuItems({
    t,
    visible: true,
    rows: layoutItems.rows.value,
  }),
  select: (action) => {
    if (action === SESSION_INFO_MENU_TOGGLE_ID) {
      emit('toggleVisibility');
      return;
    }
    const sectionKey = sessionInfoSectionKeyFromMenuId(action);
    if (sectionKey !== undefined) {
      layoutItems.toggleShown(sectionKey);
      return;
    }
    if (action === SESSION_INFO_MENU_CUSTOMIZE_ID) emit('customize', asideRef.value ?? undefined);
  },
  trigger: () => asideRef.value ?? undefined,
});
const contextMenuRef = contextMenu.menuRef;

function onAsideContextMenu(event: MouseEvent): void {
  if (event.defaultPrevented) return;
  if (event.target instanceof Element && event.target.closest('a[href], input, textarea, [contenteditable="true"]')) return;
  event.preventDefault();
  contextMenu.show('session-info', event.clientX, event.clientY);
}

const { sessionCards, panels: pluginPanels } = useUiPlugins();
const sessionInfoItemLayout = useSessionInfoItemLayout();
const cardKeys = computed(() => sessionCards.value.map(card => card.key));
const orderedKeys = sessionInfoItemLayout.orderedKeys(cardKeys);
const visualOrderMap = computed(() => new Map(orderedKeys.value.map((key, index) => [key, index])));
const physicalCardKeys = ref<string[]>(sessionCards.value.map(card => sessionInfoCardItemKey(card.key)));
watch(cardKeys, (next) => {
  const nextItemKeys = next.map(sessionInfoCardItemKey);
  const prev = physicalCardKeys.value;
  const nextSet = new Set(nextItemKeys);
  physicalCardKeys.value = [
    ...prev.filter(key => nextSet.has(key)),
    ...nextItemKeys.filter(key => !prev.includes(key)),
  ];
});
const physicalItems = computed(() =>
  ['folders', 'context', ...physicalCardKeys.value, 'opened-tabs', 'available-tabs'].map((key) => {
    const cardKey = sessionInfoCardKeyFromItem(key);
    return cardKey === undefined ? { key, cardKey: undefined, onlyKeys: undefined } : { key, cardKey, onlyKeys: [cardKey] };
  }),
);
const hasAvailableTabs = computed(() =>
  sessionInfoAvailableItems(props.available, primaryMissing.value).length > 0 ||
  (!primaryMissing.value && pluginPanels.value.length > 0),
);

function isItemRendered(key: string): boolean {
  if (sessionInfoItemLayout.isItemHidden(key)) return false;
  if (key === 'folders') return showFolders.value;
  if (key === 'context') return Boolean(props.sessionId);
  if (key === 'opened-tabs') return props.tabs.length > 0;
  if (key === 'available-tabs') return hasAvailableTabs.value;
  const cardKey = sessionInfoCardKeyFromItem(key);
  return cardKey !== undefined && cardKeys.value.includes(cardKey);
}

const lastRenderedKey = computed(() => {
  for (let i = orderedKeys.value.length - 1; i >= 0; i -= 1) {
    const key = orderedKeys.value[i];
    if (key !== undefined && isItemRendered(key)) return key;
  }
  return null;
});

function itemVisualOrder(key: string): number {
  return visualOrderMap.value.get(key) ?? 0;
}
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
  () => props.sessionId,
  (sessionId, _previous, onCleanup) => {
    if (!sessionId) return;
    void observeContext(sessionId);
    onCleanup(() => unobserveContext(sessionId));
  },
  { immediate: true },
);

watch(
  () => [props.ctxUsed, props.ctxMax, props.modelId, props.running, props.compactPhase] as const,
  ([used, max, model, running, phase], [prevUsed, prevMax, prevModel, prevRunning, prevPhase]) => {
    if (!props.sessionId) return;
    const contextChanged = used !== prevUsed || max !== prevMax || model !== prevModel;
    const settled = (prevRunning === true && !running) || (prevPhase === 'compacting' && phase !== 'compacting');
    if (contextChanged || settled) {
      void refreshContext(props.sessionId);
    }
  },
);
</script>

<template>
  <aside
    ref="asideRef"
    class="session-info"
    :class="`is-${mode}`"
    role="complementary"
    :aria-label="t('header.sessionInfo')"
    tabindex="-1"
    @contextmenu="onAsideContextMenu"
  >
    <div v-if="sessionId" class="si-body">
      <template v-for="item in physicalItems" :key="item.key">
        <template v-if="isItemRendered(item.key)">
          <div
            v-if="item.key === 'folders'"
            class="si-folders"
            :class="{ 'si-item-sep': item.key !== lastRenderedKey }"
            :style="{ order: itemVisualOrder(item.key) }"
            data-session-info-item="folders"
          >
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
            v-else-if="item.key === 'context'"
            :state="contextState"
            :ctx-used="ctxUsed"
            :ctx-max="ctxMax"
            :loop-control="loopControl"
            :can-compact="hasMessages"
            :compact-phase="compactPhase"
            :class="{ 'si-item-sep': item.key !== lastRenderedKey }"
            :style="{ order: itemVisualOrder(item.key) }"
            :data-session-info-item="item.key"
            @compact="emit('compact')"
            @cancel-compact="emit('cancelCompact')"
          />
          <SessionInfoPluginCards
            v-else-if="item.cardKey !== undefined"
            :only-keys="item.onlyKeys"
            :class="{ 'si-item-sep': item.key !== lastRenderedKey }"
            :style="{ order: itemVisualOrder(item.key) }"
            :data-session-info-item="item.key"
          />
          <SessionInfoTabs
            v-else-if="item.key === 'opened-tabs'"
            section="opened"
            :tabs="tabs"
            :available="available"
            :browser-only="primaryMissing"
            :class="{ 'si-item-sep': item.key !== lastRenderedKey }"
            :style="{ order: itemVisualOrder(item.key) }"
            :data-session-info-item="item.key"
            @activate="(id) => emit('activate', id)"
            @open="(type) => emit('open', type)"
            @show-tabs="emit('showTabs')"
          />
          <SessionInfoTabs
            v-else-if="item.key === 'available-tabs'"
            section="available"
            :tabs="tabs"
            :available="available"
            :browser-only="primaryMissing"
            :class="{ 'si-item-sep': item.key !== lastRenderedKey }"
            :style="{ order: itemVisualOrder(item.key) }"
            :data-session-info-item="item.key"
            @activate="(id) => emit('activate', id)"
            @open="(type) => emit('open', type)"
            @show-tabs="emit('showTabs')"
          />
        </template>
      </template>
    </div>
    <PanelContextMenu ref="contextMenuRef" :items="contextMenu.items.value" @select="contextMenu.select" />
  </aside>
</template>

<style scoped>
.session-info { box-sizing: border-box; flex: none; min-height: 0; color: var(--color-text); outline: none; }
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
.si-body > * { flex: none; position: relative; min-width: 0; }
.si-folders { min-height: 0; padding: var(--space-3) 0 var(--space-4); }
.si-body > .si-item-sep::after {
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
</style>
