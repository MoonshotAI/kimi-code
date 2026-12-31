<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RefreshIconButton } from '../../ui';
import { useConfirmDialog, useFileDiffs, useIsMobile, useIsWideMobile, usePlugins, useWorkspaceViews, useConversationStatus, useSideChat, useMainTranscript, useActiveSession } from '../../client/composables';
import {
  isPluginDevEligible,
  isPluginPanelKeptAlive,
  reloadPluginSandbox,
  removeKeepAlivePluginPanel,
  reportPluginSandboxCrash,
  touchKeepAlivePluginPanel,
  useUiPlugins,
  type UiPluginPanelEntry,
} from '../../client/plugins';
import { filesStore } from '../../client/stores';
import type { useFilePreview, usePanelTabs } from '../../client/composables';
import type { FilePreviewRequest } from '../../core/client';
import { hasDesktopBridge } from '../../core/lib';
import { PluginSandboxStatusGate, ResizeHandle, useFileStaleness } from '../../features';
import { useTerminalArea } from '../../composables/terminalStartup';
import { useNativeTerminal } from '../../composables/useNativeTerminal';
import { usePanelBrowserTabs } from '../../composables/usePanelBrowserTabs';
import { createTerminalCloseGuard } from '../../lib/terminalCloseGuard';
import { focusAfterTabClose } from './tabCloseFocus';
import PanelTabBar from './PanelTabBar.vue';
import PanelLauncher from './PanelLauncher.vue';
import PanelTermTab from '../terminal/PanelTermTab.vue';
import PanelBrowserTab from '../browser/PanelBrowserTab.vue';
import type {
  PanelLauncherType,
  PluginTabPayload,
  TermTabPayload,
} from '../../client/panel';
import { isDebugModeEnabled, setTraceEnabled } from '../../client/lib/trace';
import { createSideChatCloseGuard, panelCloseTargets, type PanelCloseAction } from '../../client/panel';
import type { SelectionActionPayload } from '../../client/lib';
import { panelComponents } from './panelComponents';
import { panelTabProps, type PanelAdapterCtx } from './panelAdapters';
import type { OpenMediaRequest } from '../../types';
import { getNativeBrowserBridge } from '../../lib/nativeBrowser';
import { registerBrowserOverlayDialog } from '../../lib/browserOverlayDialog';
import type { BrowserTabAction } from '../../lib/browserTabMenu';
import { createBrowserId, type BrowserState } from '../../../shared/browser';
import { clonedBrowserTabPayload } from '../../lib/browserTabClone';
import type { BrowserSettingsSection } from '../../../shared/browser-data';

const props = defineProps<{
  panel: ReturnType<typeof usePanelTabs>;
  layoutMoving?: boolean;
  filePreview: ReturnType<typeof useFilePreview>;
  openFile?: (target: FilePreviewRequest) => void;
  onOpenMedia: (payload: OpenMediaRequest) => void;
  onOpenBtw: () => Promise<unknown> | void;
  onOpenTerm: () => Promise<unknown> | void;
  canOpenTerm: boolean;
  canOpenBrowser: boolean;
  browserOccluded: boolean;
  browserFloatingOccluded?: boolean;
  onQuoteAction: (payload: SelectionActionPayload, source?: string) => void;
}>();
const emit = defineEmits<{
  openBrowserSettings: [section: BrowserSettingsSection];
}>();

const { t } = useI18n();
const isMobile = useIsMobile();
const isWideMobile = useIsWideMobile();
const { activeSessionId } = useActiveSession();
const { turns } = useMainTranscript();
const {
  sideChatTurnsOf,
  sideChatRunningOf,
  sideChatSendingOf,
  sideChatTurnErrorOf,
  sendSideChatPromptOn,
  cancelSideChatOn,
} = useSideChat();
const { status, changes, gitInfo } = useConversationStatus();
const { activeWorkspaceId } = useWorkspaceViews();
const { loadFileDiff } = useFileDiffs();
const rootEl = ref<HTMLElement | null>(null);
const shellEl = ref<HTMLElement | null>(null);
const contentVisible = ref(props.panel.panelVisible.value);
watch([props.panel.panelVisible, () => props.layoutMoving === true], ([visible, moving]) => {
  if (visible) contentVisible.value = true;
  else if (!moving) contentVisible.value = false;
});
const terminalStore = useNativeTerminal();
const desktopBridge = hasDesktopBridge();
const uiPlugins = useUiPlugins();
const {
  panels: registeredPluginPanels,
  pluginCrashErrors,
  dismissPluginCrashError,
} = uiPlugins;
const presentedTabs = computed(() => props.panel.panelTabs.value.filter(tab => {
  return desktopBridge || (tab.type !== 'browser' && tab.type !== 'term');
}).map(tab => {
  if (tab.type === 'plugin') {
    const payload = tab.payload as PluginTabPayload | undefined;
    if (!payload) return tab;
    const liveEntry = registeredPluginPanels.value.find(
      (entry) => entry.key === `${payload.pluginId}:${payload.panelId}`,
    );
    if (!liveEntry) return tab;
    const nextPresentation = liveEntry.iconUrl
      ? { title: liveEntry.title, favicon: liveEntry.iconUrl }
      : { title: liveEntry.title, icon: liveEntry.iconName };
    if (
      liveEntry.title === tab.title &&
      tab.presentation?.title === nextPresentation.title &&
      tab.presentation?.favicon === nextPresentation.favicon &&
      tab.presentation?.icon === nextPresentation.icon
    ) {
      return tab;
    }
    return {
      ...tab,
      title: liveEntry.title,
      presentation: nextPresentation,
    };
  }
  if (tab.type !== 'term') return tab;
  const payload = tab.payload as TermTabPayload | undefined;
  const terminal = terminalStore.allTabs.value.find(item => item.id === payload?.ptyId);
  const binary = terminal?.binary ?? terminal?.shell ?? payload?.title;
  return binary ? { ...tab, title: binary } : tab;
}));
const { confirm } = useConfirmDialog();
function moveTerminalToBottom(tabId: string, index: number): void {
  const tab = props.panel.panelTabs.value.find(item => item.id === tabId);
  const ptyId = tab?.type === 'term' ? (tab.payload as TermTabPayload | undefined)?.ptyId : undefined;
  if (ptyId !== undefined && terminalStore.moveTabToBottom(ptyId, index) !== null) props.panel.closeTab(tabId, { keepVisible: true });
}
const approveClose = createTerminalCloseGuard({ inspect: ids => terminalStore.inspect(ids), confirm, t });
const approveSideChatClose = createSideChatCloseGuard({
  hasActivity: (agentId) =>
    sideChatRunningOf(agentId) ||
    sideChatSendingOf(agentId) ||
    sideChatTurnsOf(agentId).length > 0,
  confirm,
  t,
});
async function requestClose(action: PanelCloseAction, id?: string): Promise<void> {
  const targets = panelCloseTargets(presentedTabs.value, action, id);
  if (targets.length === 0) return;
  const session = activeSessionId.value;
  const workspace = activeWorkspaceId.value;
  const approved = await approveClose(targets.map(tab => ({
    id: tab.id, title: tab.presentation?.title ?? tab.title,
    ptyId: tab.type === 'term' ? (tab.payload as TermTabPayload | undefined)?.ptyId : undefined,
  })));
  if (!approved || session !== activeSessionId.value || workspace !== activeWorkspaceId.value) return;
  const sideChatApproved = await approveSideChatClose(targets);
  if (!sideChatApproved || session !== activeSessionId.value || workspace !== activeWorkspaceId.value) return;
  for (const tab of targets) {
    if (props.panel.panelTabs.value.some(current => current.id === tab.id && current.payload === tab.payload)) props.panel.closeTab(tab.id);
  }
  focusAfterTabClose();
}

const staleness = useFileStaleness({ turns, sessionId: activeSessionId, cwd: computed(() => status.value.cwd) });

const previewTracker = staleness.createTracker('preview', () => {
  const target = props.filePreview.previewTarget.value;
  if (!target || typeof target.content === 'string') return [];
  return [
    props.filePreview.previewAbsolutePath.value,
    props.filePreview.previewNormalizedPath.value,
    target.path,
  ];
});
let previewStartMarkers: ReadonlyMap<string, string> | undefined;
watch(props.filePreview.previewLoadStartedSeq, () => {
  previewStartMarkers = staleness.markers.value;
});
watch(props.filePreview.previewLoadedSeq, () => previewTracker.markLoaded(previewStartMarkers));
watch(
  () => props.filePreview.previewTarget.value,
  (target) => {
    if (target && typeof target.content === 'string') previewTracker.markLoaded();
  },
);

const diffTracker = staleness.createTracker('diff', () => {
  const rel = filesStore().selectedDiffPath;
  if (!rel) return [];
  const cwd = filesStore().selectedDiffRoot ?? status.value.cwd;
  return [rel, cwd ? (/[/\\]$/.test(cwd) ? `${cwd}${rel}` : `${cwd}/${rel}`) : null];
});
let diffStartMarkers: ReadonlyMap<string, string> | undefined;
watch(
  () => filesStore().fileDiffLoadStartedSeq,
  () => { diffStartMarkers = staleness.markers.value; },
);
watch(
  () => filesStore().fileDiffLoadedSeq,
  () => diffTracker.markLoaded(diffStartMarkers),
);
const restoredDiffPath = filesStore().selectedDiffPath;
if (restoredDiffPath) void loadFileDiff(restoredDiffPath, { preserveCurrent: true, root: filesStore().selectedDiffRoot });

const adapterCtx: PanelAdapterCtx = {
  panel: props.panel,
  client: {
    activeSessionId,
    status,
    turns,
    changes,
    gitInfo,
    sideChatTurnsOf,
    sideChatSendingOf,
    sideChatRunningOf,
    sideChatTurnErrorOf,
    sendSideChatPromptOn,
    cancelSideChatOn,
  },
  filePreview: props.filePreview,
  previewStale: previewTracker.stale,
  diffStale: diffTracker.stale,
  onOpenMedia: props.onOpenMedia,
  onQuoteAction: (payload, source) => props.onQuoteAction(payload, source),
  openFile: (target) => (props.openFile ?? props.panel.openFilePreview)(target),
};

const activeBinding = computed(() => {
  if (!contentVisible.value) return null;
  const tab = props.panel.activeTab.value;
  if (
    !tab ||
    tab.type === 'term' ||
    tab.type === 'browser' ||
    tab.type === 'plugin'
  ) {
    return null;
  }
  const component = panelComponents[tab.type];
  if (!component) return null;
  const bindings = panelTabProps(tab, adapterCtx);
  if (!bindings) return null;
  let key = tab.id;
  if (tab.type === 'diff') {
    key = `${tab.id}:${activeSessionId.value ?? ''}:${bindings['root'] ?? ''}`;
  }
  const cache = tab.type === 'agent' ? tab.type : null;
  return { tabId: tab.id, key, component, props: bindings, cache };
});

const termBindings = computed(() =>
  props.panel.panelTabs.value
    .filter((tab) => tab.type === 'term')
    .map((tab) => {
      const payload = (tab.payload ?? {}) as TermTabPayload;
      return { tabId: tab.id, ptyId: payload.ptyId ?? null, error: payload.error ?? null };
    }),
);

type BrowserPanelInstance = InstanceType<typeof PanelBrowserTab>;
const browserPanelRefs = new Map<string, BrowserPanelInstance>();
function setBrowserPanelRef(tabId: string, instance: unknown): void {
  if (instance === null) browserPanelRefs.delete(tabId);
  else browserPanelRefs.set(tabId, instance as BrowserPanelInstance);
}
const {
  browserBindings,
  browserStates,
  onBrowserStateChange,
  openBrowserUrl,
  countPluginBrowserTabs,
  openBrowserTab,
  onBrowserTabAction,
  browserShortcut,
} = usePanelBrowserTabs({
  panel: props.panel,
  t,
  canOpenBrowser: () => props.canOpenBrowser,
  browserPanel: tabId => browserPanelRefs.get(tabId),
  requestClose,
  focusTab: focusPanelTab,
  focusAfterClose: focusAfterTabClose,
});
function browserActive(tabId: string): boolean {
  return contentVisible.value && tabId === props.panel.activeTabId.value;
}


function focusPanelTab(tabId: string): void {
  document
    .querySelector<HTMLElement>(`.ptb-tab-main[data-tab-id="${CSS.escape(tabId)}"]`)
    ?.focus();
}

watch(
  () => [props.panel.activeTab.value, contentVisible.value] as const,
  ([tab, visible]) => {
    if (visible && tab?.type === 'file' && tab.payload !== undefined) {
      void props.filePreview.openFilePreview(tab.payload as FilePreviewRequest);
    } else {
      props.filePreview.closeFilePreview();
    }
  },
  { immediate: true },
);

watch(
  () => isDebugModeEnabled() ? null : props.panel.panelTabs.value.find((tab) => tab.type === 'inspector')?.id,
  (id) => {
    if (id !== null && id !== undefined) props.panel.closeTab(id);
  },
  { immediate: true },
);

watch(
  () => isDebugModeEnabled() && props.panel.panelTabs.value.some((tab) => tab.type === 'inspector'),
  (inspectorOpen) => {
    setTraceEnabled(inspectorOpen);
  },
  { immediate: true },
);

async function onAddTab(type: PanelLauncherType): Promise<void> {
  const launcherHadFocus =
    document.activeElement instanceof HTMLElement &&
    document.activeElement.closest('.pl') !== null;
  const sessionAtCall = activeSessionId.value;
  const workspaceAtCall = activeWorkspaceId.value;
  if (type === 'browser') {
    await openBrowserTab();
    return;
  }
  let landed: Promise<unknown> | void = undefined;
  if (type === 'diff') props.panel.openDiffDetail();
  else if (type === 'files') props.panel.openFilesPanel();
  else if (type === 'inspector') props.panel.openTab('inspector');
  else if (type === 'term') landed = props.onOpenTerm();
  else landed = props.onOpenBtw();
  let acted = false;
  const onUserAction = (e: Event): void => {
    if (e instanceof KeyboardEvent && e.repeat) return;
    acted = true;
    props.panel.bumpInteractionVersion();
    disarm();
  };
  const disarm = (): void => {
    document.removeEventListener('pointerdown', onUserAction, true);
    document.removeEventListener('keydown', onUserAction, true);
    window.removeEventListener('blur', onUserAction);
    document.removeEventListener('visibilitychange', onUserAction);
  };
  if (type !== 'diff' && type !== 'files' && type !== 'inspector') {
    document.addEventListener('pointerdown', onUserAction, true);
    document.addEventListener('keydown', onUserAction, true);
    window.addEventListener('blur', onUserAction);
    document.addEventListener('visibilitychange', onUserAction);
  }
  try {
    const result = (await landed) as { sessionId?: string | null } | undefined;
    if (acted) return;
    if (!launcherHadFocus) return;
    if (type === 'btw') {
      if (result?.sessionId != null && result.sessionId !== activeSessionId.value) return;
    } else if (
      activeSessionId.value !== sessionAtCall ||
      (sessionAtCall === null && activeWorkspaceId.value !== workspaceAtCall)
    ) {
      return;
    }
    if (!props.panel.panelVisible.value || props.panel.activeTabId.value === null) return;
    await nextTick();
    if (type === 'btw') {
      focusSideChatInput();
      return;
    }
    document.querySelector<HTMLElement>('.ptb-tab.on .ptb-tab-main')?.focus();
  } finally {
    disarm();
  }
}

function activatePanelTab(id: string): void {
  props.panel.activateTab(id);
}

const activePanelRef = ref<{
  focusInput?: () => void;
} | null>(null);
function focusSideChatInput(): void {
  activePanelRef.value?.focusInput?.();
}


const pfcHostEl = ref<HTMLElement | null>(null);
const { state: pluginsShelfState, busyKey: pluginBusyKey } = usePlugins();

const activePluginEntry = computed<UiPluginPanelEntry | null>(() => {
  if (!contentVisible.value) return null;
  const tab = props.panel.activeTab.value;
  if (!tab || tab.type !== 'plugin' || tab.payload === undefined) return null;
  const payload = tab.payload as PluginTabPayload;
  const key = `${payload.pluginId}:${payload.panelId}`;
  return registeredPluginPanels.value.find((entry) => entry.key === key) ?? null;
});

const activePluginSummary = computed(() => {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return undefined;
  return pluginsShelfState.installed.find((p) => p.id === pid);
});

const activePluginDevEligible = computed<boolean>(() =>
  isPluginDevEligible(activePluginSummary.value, {
    pluginDevMode: uiPlugins.pluginDevMode?.value === true,
  }),
);

const activePluginReloadBusy = computed<boolean>(() => {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return false;
  return pluginsShelfState.busy[pluginBusyKey(pid, 'reload')] === true;
});

const activePluginCrashMessage = computed<string | null>(() => {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return null;
  return pluginCrashErrors[pid] ?? null;
});

async function onReloadActivePluginPanel(): Promise<void> {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid || activePluginReloadBusy.value) return;
  await reloadPluginSandbox(pid);
}

function onDismissActivePluginCrash(): void {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return;
  if (typeof dismissPluginCrashError === 'function') {
    dismissPluginCrashError(pid);
  } else {
    delete pluginCrashErrors[pid];
  }
}

function bindPanelIframe(panelKey: string, el: unknown): void {
  const nextWin = el instanceof HTMLIFrameElement ? el.contentWindow : null;
  uiPlugins.registerPanelIframeWindow?.(panelKey, nextWin);
}

function onPanelFrameLoad(entry: UiPluginPanelEntry, event: Event): void {
  const iframe = event.currentTarget instanceof HTMLIFrameElement ? event.currentTarget : null;
  bindPanelIframe(entry.key, iframe);
}

const mountedPluginPanels = computed<UiPluginPanelEntry[]>(() =>
  registeredPluginPanels.value.filter(
    (entry) =>
      !entry.needsPermissionApproval &&
      (entry.key === activePluginEntry.value?.key || isPluginPanelKeptAlive(entry.key)),
  ),
);

const renderablePluginPanels = computed<UiPluginPanelEntry[]>(() =>
  mountedPluginPanels.value.filter((entry) => Boolean(entry.resolvedUrl ?? entry.frameSrc)),
);

let previousActivePluginKey: string | null = null;
let previousOpenPluginKeys = new Set<string>();
let previousMountedPanelKeys = new Set<string>();
watch(
  [
    () => props.panel.panelTabs.value,
    () => activePluginEntry.value?.key ?? null,
    () =>
      registeredPluginPanels.value.map(
        (entry) =>
          [entry.key, entry.needsPermissionApproval, entry.frameSrc === undefined] as const,
      ),
  ],
  ([tabs, currentActiveKey]) => {
    const openPluginKeys = new Set<string>();
    for (const tab of tabs) {
      if (tab.type !== 'plugin' || tab.payload === undefined) continue;
      const p = tab.payload as PluginTabPayload;
      openPluginKeys.add(`${p.pluginId}:${p.panelId}`);
    }
    if (previousActivePluginKey && previousActivePluginKey !== currentActiveKey) {
      if (openPluginKeys.has(previousActivePluginKey)) {
        touchKeepAlivePluginPanel(previousActivePluginKey, false);
      } else {
        removeKeepAlivePluginPanel(previousActivePluginKey);
      }
    }
    if (currentActiveKey) {
      touchKeepAlivePluginPanel(currentActiveKey, true);
    }
    for (const prevKey of previousOpenPluginKeys) {
      if (!openPluginKeys.has(prevKey)) {
        removeKeepAlivePluginPanel(prevKey);
      }
    }
    for (const entry of registeredPluginPanels.value) {
      if (!openPluginKeys.has(entry.key)) {
        removeKeepAlivePluginPanel(entry.key);
      }
    }
    previousOpenPluginKeys = openPluginKeys;
    previousActivePluginKey = currentActiveKey;

    const nextMountedKeys = new Set<string>();
    for (const entry of mountedPluginPanels.value) {
      nextMountedKeys.add(entry.key);
      uiPlugins.ensurePanelFrame?.(entry.key);
    }
    for (const prevKey of previousMountedPanelKeys) {
      if (!nextMountedKeys.has(prevKey)) {
        bindPanelIframe(prevKey, null);
        uiPlugins.teardownPanelFrame?.(prevKey);
      }
    }
    previousMountedPanelKeys = nextMountedKeys;
  },
  { immediate: true },
);

function onOpenPluginPanel(entry: UiPluginPanelEntry): void {
  props.panel.openPluginPanel({
    pluginId: entry.pluginId,
    panelId: entry.id,
    title: entry.title,
    icon: entry.icon,
    iconUrl: entry.iconUrl,
    expandable: entry.expandable,
  });
}

defineExpose({ focusSideChatInput, openBrowserUrl, countPluginBrowserTabs, browserShortcut, requestClose, openLauncherTab: onAddTab, syncActiveBrowserBounds, rootEl, pfcHostEl });
const pfcHostH = ref(0);
const terminalArea = ref<HTMLElement | null>(null);
useTerminalArea('panelTabs', terminalArea, () => !props.panel.panelVisible.value || props.layoutMoving, pfcHostH);
let pfcHostRO: ResizeObserver | null = null;
watch(pfcHostEl, (el) => {
  pfcHostRO?.disconnect();
  pfcHostRO = null;
  if (el !== null && typeof ResizeObserver !== 'undefined') {
    pfcHostRO = new ResizeObserver(() => {
      pfcHostH.value = el.offsetHeight;
    });
    pfcHostRO.observe(el);
  }
  pfcHostH.value = el?.offsetHeight ?? 0;
});
onUnmounted(() => {
  pfcHostRO?.disconnect();
  for (const entry of mountedPluginPanels.value) {
    bindPanelIframe(entry.key, null);
    uiPlugins.teardownPanelFrame?.(entry.key);
  }
});
function syncActiveBrowserBounds(): void {
  const activeId = props.panel.activeTabId.value;
  if (activeId !== null) browserPanelRefs.get(activeId)?.syncBoundsNow();
}
watch(() => props.layoutMoving === true, (moving, _wasMoving, onCleanup) => {
  if (!moving) {
    void nextTick(syncActiveBrowserBounds);
    return;
  }
  let frame = 0;
  const follow = (): void => {
    syncActiveBrowserBounds();
    frame = requestAnimationFrame(follow);
  };
  follow();
  onCleanup(() => cancelAnimationFrame(frame));
});
watch([props.panel.panelVisible, props.panel.panelExpanded], () => void nextTick(syncActiveBrowserBounds));
function setPreviewWidth(width: number): void {
  rootEl.value?.style.setProperty('--preview-w', `${width}px`);
  shellEl.value?.style.setProperty('--preview-w', `${width}px`);
}
function applyPreviewWidthLive(width: number): void {
  setPreviewWidth(width);
  syncActiveBrowserBounds();
}
watch(
  [rootEl, shellEl, () => props.panel.previewPanelWidth.value],
  ([, , w]) => {
    setPreviewWidth(w);
    void nextTick(syncActiveBrowserBounds);
  },
  { immediate: true },
);
</script>

<template>
  <aside
    ref="rootEl"
    class="global-preview"
    :class="{ open: panel.panelVisible.value, mobile: isMobile, expanded: panel.panelExpanded.value, moving: layoutMoving && !panel.panelDragging.value }"
    role="complementary"
    :aria-label="t('layout.detailPanelAria')"
    :aria-hidden="!panel.panelVisible.value"
    :inert="!panel.panelVisible.value"
  >
    <ResizeHandle
      v-if="panel.panelVisible.value && !isMobile && !panel.panelExpanded.value"
      class="panel-resize"
      :storage-key="panel.PREVIEW_WIDTH_KEY"
      :default-width="panel.previewDefaultWidth.value"
      :min="panel.PREVIEW_MIN"
      :max="panel.previewMax.value"
      reverse
      :aria-label="t('layout.resizePreviewAria')"
      :apply-live="applyPreviewWidthLive"
      @update:width="panel.previewWidth.value = $event"
      @update:dragging="panel.panelDragging.value = $event"
    />
    <div ref="shellEl" class="pt-shell" :style="{ '--pfc-host-h': `${pfcHostH}px` }">
      <PanelTabBar
        :tabs="presentedTabs"
        :active-tab-id="panel.activeTabId.value"
        :revealed-tab-id="panel.revealedTabId.value"
        :expanded="panel.panelExpanded.value"
        :visible="panel.panelVisible.value"
        :can-expand="props.panel.panelCanExpand.value && (!isMobile || isWideMobile)"
        :can-open-diff="Boolean(activeSessionId)"
        :can-open-files="Boolean(activeWorkspaceId)"
        :can-open-term="canOpenTerm"
        :can-open-browser="canOpenBrowser"
        :can-fork-browser="Boolean(activeSessionId)"
        :browser-states="browserStates"
        :can-open-btw="Boolean(activeSessionId)"
        @activate="activatePanelTab"
        @move="panel.moveTab"
        @move-to-bottom="moveTerminalToBottom"
        @close="requestClose('close', $event)"
        @close-others="requestClose('others', $event)"
        @close-to-right="requestClose('right', $event)"
        @close-all="requestClose('all')"
        @add="onAddTab"
        @add-plugin="onOpenPluginPanel"
        @browser-tab-action="onBrowserTabAction"
        @toggle-expanded="panel.toggleExpanded()"
        @hide="panel.hidePanel()"
      >
        <template #tail-leading>
          <RefreshIconButton
            v-if="activePluginEntry && activePluginDevEligible"
            size="sm"
            :label="t('settings.plugins.reloadPlugin')"
            :tooltip="t('settings.plugins.reloadPlugin')"
            :loading="activePluginReloadBusy"
            data-testid="plugin-panel-reload-btn"
            @click="onReloadActivePluginPanel"
          />
        </template>
      </PanelTabBar>
      <div ref="terminalArea" class="pt-body">
        <PanelBrowserTab
          v-for="binding in browserBindings"
          @state-change="state => onBrowserStateChange(binding.tabId, state)"
          v-show="browserActive(binding.tabId)"
          :key="binding.tabId"
          :ref="(instance) => setBrowserPanelRef(binding.tabId, instance)"
          :browser-id="binding.browserId"
          :active="browserActive(binding.tabId)"
          :occluded="browserOccluded"
          :floating-occluded="browserFloatingOccluded"
          :expanded="panel.panelExpanded.value"
          @toggle-expanded="panel.toggleExpanded()"
          @title-change="panel.updateBrowserTabTitle(binding.tabId, $event)"
          @favicon-change="panel.updateBrowserTabFavicon(binding.tabId, $event)"
          @loading-change="panel.updateBrowserTabLoading(binding.tabId, $event)"
          @open-settings="emit('openBrowserSettings', $event)"
        />
        <PanelTermTab
          v-for="binding in termBindings"
          v-show="contentVisible && binding.tabId === panel.activeTabId.value"
          :key="binding.tabId"
          :pty-id="binding.ptyId"
          :error="binding.error"
          :active="panel.panelVisible.value && binding.tabId === panel.activeTabId.value"
          @quote-action="onQuoteAction"
        />
        <PluginSandboxStatusGate
          v-if="activePluginEntry && activePluginCrashMessage"
          overlay
          :crash-message="activePluginCrashMessage"
          :reload-busy="activePluginReloadBusy"
          test-id-prefix="plugin-panel"
          dismiss-test-id="plugin-crash-dismiss-btn"
          @reload="onReloadActivePluginPanel"
          @dismiss-crash="onDismissActivePluginCrash"
        />
        <iframe
          v-for="entry in renderablePluginPanels"
          v-show="activePluginEntry?.key === entry.key"
          :key="entry.frameBootKey ?? `${entry.key}:${entry.bootNonce}`"
          :ref="(el) => bindPanelIframe(entry.key, el)"
          class="pt-plugin-frame"
          :class="{ 'has-bar': Boolean(activePluginCrashMessage) }"
          :src="entry.resolvedUrl ?? entry.frameSrc"
          :sandbox="entry.iframeSandbox"
          :allow="entry.iframeAllow || undefined"
          :title="entry.title"
          :data-plugin-panel-frame="entry.key"
          @load="onPanelFrameLoad(entry, $event)"
          @error="reportPluginSandboxCrash(entry.pluginId, 'Failed to load extension panel sandbox frame')"
        />
        <KeepAlive :max="6">
          <component
            :is="activeBinding.component"
            v-if="activeBinding?.cache === 'agent'"
            :key="activeBinding.key"
            ref="activePanelRef"
            v-bind="activeBinding.props"
          />
        </KeepAlive>
        <component
          :is="activeBinding.component"
          v-if="activeBinding && activeBinding.cache === null"
          :key="activeBinding.key"
          ref="activePanelRef"
          v-bind="activeBinding.props"
        />
        <PanelLauncher
          v-if="!activeBinding && panel.panelTabs.value.length === 0"
          :can-open-diff="Boolean(activeSessionId)"
          :can-open-files="Boolean(activeWorkspaceId)"
          :can-open-term="canOpenTerm"
          :can-open-browser="canOpenBrowser"
          :can-open-btw="Boolean(activeSessionId)"
          @open="onAddTab"
          @open-plugin="onOpenPluginPanel"
        />
      </div>
      <div ref="pfcHostEl" class="pfc-host" />
    </div>
  </aside>
</template>

<style scoped>
@property --preview-w {
  syntax: '<length>';
  inherits: false;
  initial-value: 0px;
}

.global-preview {
  --preview-w: var(--panel-default-w);
  grid-column: 4;
  grid-row: 1 / -1;
  min-width: 0;
  min-height: 0;
  width: 0;
  background: var(--color-bg);
  overflow: hidden;
  position: relative;
}
.global-preview.moving:not(.mobile),
.global-preview.moving:not(.mobile) .pt-shell {
  transition: width var(--motion-layout);
}
.global-preview.open {
  width: var(--preview-w);
}
.global-preview.open:not(.mobile):not(.expanded) {
  overflow: visible;
}
.global-preview.expanded {
  width: auto;
}
.global-preview.mobile {
  position: fixed;
  inset: 0;
  z-index: var(--z-sticky);
  width: auto;
  transition: none;
  box-sizing: border-box;
  padding-top: var(--safe-top, 0px);
  background: var(--color-bg);
}
.global-preview.mobile:not(.open) {
  display: none;
}

.panel-resize {
  position: absolute;
  left: calc(-1 * var(--space-1));
  top: 0;
  bottom: 0;
  width: var(--space-1);
  margin: 0;
  -webkit-app-region: no-drag;
}
.panel-resize :deep(.rh-bar) {
  left: auto;
  right: 0;
  width: var(--space-05);
}

.pt-shell {
  --preview-w: var(--panel-default-w);
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  position: relative;
  overflow: hidden;
}
.global-preview:not(.mobile) .pt-shell {
  width: var(--preview-w);
  border-left: var(--p-hairline) solid var(--color-line);
}
.global-preview:not(.mobile).expanded .pt-shell {
  width: auto;
  border-left: none;
}
.pt-body {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.pfc-host {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: var(--z-sticky);
  width: 100%;
  max-width: var(--p-content-max);
  margin: 0 auto;
  box-sizing: border-box;
  padding: 0 var(--space-4) var(--space-4);
}
.pfc-host:empty {
  padding: 0;
}
.pt-body > * {
  height: 100%;
  box-sizing: border-box;
}
.pt-plugin-frame {
  width: 100%;
  height: 100%;
  min-height: 0;
  border: 0;
  display: block;
}
.pt-plugin-frame.has-bar {
  margin-top: 32px;
  height: calc(100% - 32px);
}
</style>
