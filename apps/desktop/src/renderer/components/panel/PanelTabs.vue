<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton } from '@moonshot-ai/app-ui';
import { useConfirmDialog, useFileDiffs, useIsMobile, useIsWideMobile, usePlugins, useWarningActions, useWorkspaceViews } from '@moonshot-ai/app-client/composables';
import {
  isPluginPanelKeptAlive,
  reloadPluginSandbox,
  removeKeepAlivePluginPanel,
  requestPluginPermissionApproval,
  touchKeepAlivePluginPanel,
  useUiPlugins,
  type UiPluginPanelEntry,
} from '@moonshot-ai/app-client/plugins';
import { filesStore, projectsStore } from '@moonshot-ai/app-client/stores';
import { useKimiWebClient } from '@moonshot-ai/app-client/client';
import type { useFilePreview, usePanelTabs } from '@moonshot-ai/app-client/composables';
import type { AppProjectFile, AppProjectOutput } from '@moonshot-ai/app-core/api';
import type { FilePreviewRequest } from '@moonshot-ai/app-core/client';
import { hasDesktopBridge } from '@moonshot-ai/app-core/lib';
import { ResizeHandle, useFileStaleness } from '@moonshot-ai/app-components';
import { useTerminalArea } from '../../composables/terminalStartup';
import { useNativeTerminal } from '../../composables/useNativeTerminal';
import { createTerminalCloseGuard } from '../../lib/terminalCloseGuard';
import { focusAfterTabClose } from './tabCloseFocus';
import PanelTabBar from './PanelTabBar.vue';
import PanelLauncher from './PanelLauncher.vue';
import PanelTermTab from '../terminal/PanelTermTab.vue';
import PanelBrowserTab from '../browser/PanelBrowserTab.vue';
import type {
  BrowserTabPayload,
  PanelLauncherType,
  ProjectThreadTabPayload,
  PluginTabPayload,
  TermTabPayload,
  TurnDiffTabPayload,
} from '@moonshot-ai/app-client/panel';
import { isDebugModeEnabled, setTraceEnabled } from '@moonshot-ai/app-client/trace';
import { createSideChatCloseGuard, panelCloseTargets, type PanelCloseAction } from '@moonshot-ai/app-client/panel';
import type { SelectionActionPayload } from '@moonshot-ai/app-client/lib';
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
  onQuoteAction: (payload: SelectionActionPayload) => void;
  activeProjectId?: string;
  onOpenProjectsHub?: () => void;
  onPreviewProjectFile?: (projectId: string, file: AppProjectFile) => void;
  onPreviewProjectOutput?: (projectId: string, output: AppProjectOutput) => void;
  onRequestCreateRole?: (prompt: string) => void;
}>();
const emit = defineEmits<{
  openBrowserSettings: [section: BrowserSettingsSection];
}>();

const { t } = useI18n();
const { pushOperationFailure } = useWarningActions();
const isMobile = useIsMobile();
const isWideMobile = useIsWideMobile();
const client = useKimiWebClient();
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
const {
  panels: registeredPluginPanels,
  pluginCrashErrors,
  pendingRuntimePermissionRequest,
  dismissPluginCrashError,
} = useUiPlugins();
const presentedTabs = computed(() => props.panel.panelTabs.value.filter(tab => {
  if (tab.type === 'btw' && props.activeProjectId) return false;
  return desktopBridge || (tab.type !== 'browser' && tab.type !== 'term');
}).map(tab => {
  if (tab.type === 'project-thread' && tab.payload !== undefined) {
    const payload = tab.payload as ProjectThreadTabPayload;
    const liveThread = projectsStore().threadsFor(payload.sessionId).find((item) => item.id === payload.threadId);
    return liveThread && liveThread.title !== tab.title ? { ...tab, title: liveThread.title } : tab;
  }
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
    client.sideChatRunningOf(agentId) ||
    client.sideChatSendingOf(agentId) ||
    client.sideChatTurnsOf(agentId).length > 0,
  confirm,
  t,
});
async function requestClose(action: PanelCloseAction, id?: string): Promise<void> {
  const targets = panelCloseTargets(presentedTabs.value, action, id);
  if (targets.length === 0) return;
  const session = client.activeSessionId.value;
  const workspace = activeWorkspaceId.value;
  const approved = await approveClose(targets.map(tab => ({
    id: tab.id, title: tab.presentation?.title ?? tab.title,
    ptyId: tab.type === 'term' ? (tab.payload as TermTabPayload | undefined)?.ptyId : undefined,
  })));
  if (!approved || session !== client.activeSessionId.value || workspace !== activeWorkspaceId.value) return;
  const sideChatApproved = await approveSideChatClose(targets);
  if (!sideChatApproved || session !== client.activeSessionId.value || workspace !== activeWorkspaceId.value) return;
  for (const tab of targets) {
    if (props.panel.panelTabs.value.some(current => current.id === tab.id && current.payload === tab.payload)) props.panel.closeTab(tab.id);
  }
  focusAfterTabClose();
}

const staleness = useFileStaleness({ turns: client.turns, sessionId: client.activeSessionId, cwd: computed(() => client.status.value.cwd) });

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
  const cwd = filesStore().selectedDiffRoot ?? client.status.value.cwd;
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

const activeProjectIdRef = computed(() => props.activeProjectId);

const adapterCtx: PanelAdapterCtx = {
  panel: props.panel,
  client,
  filePreview: props.filePreview,
  previewStale: previewTracker.stale,
  diffStale: diffTracker.stale,
  onOpenMedia: props.onOpenMedia,
  openFile: (target) => (props.openFile ?? props.panel.openFilePreview)(target),
  activeProjectId: activeProjectIdRef,
  onOpenProjectsHub: () => props.onOpenProjectsHub?.(),
  onPreviewProjectFile: (projectId, file) => props.onPreviewProjectFile?.(projectId, file),
  onPreviewProjectOutput: (projectId, output) => props.onPreviewProjectOutput?.(projectId, output),
  onRequestCreateRole: (prompt) => props.onRequestCreateRole?.(prompt),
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
  const key =
    tab.type === 'turn-diff' && tab.payload !== undefined
      ? `${tab.id}:${(tab.payload as TurnDiffTabPayload).turnId}:${(tab.payload as TurnDiffTabPayload).change.path}`
      : tab.id;
  const cache = tab.type === 'agent' || tab.type === 'turn-diff' ? tab.type : null;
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

const browserBindings = computed(() =>
  props.panel.panelTabs.value
    .filter((tab) => tab.type === 'browser' && tab.payload !== undefined)
    .map((tab) => ({
      tabId: tab.id,
      browserId: (tab.payload as BrowserTabPayload).browserId,
    })),
);
const browserStates = ref<Record<string, BrowserState>>({});
watch(browserBindings, bindings => {
  const ids = new Set(bindings.map(binding => binding.tabId));
  browserStates.value = Object.fromEntries(Object.entries(browserStates.value).filter(([id]) => ids.has(id)));
});
function onBrowserStateChange(tabId: string, state: BrowserState): void {
  browserStates.value[tabId] = state;
}
let renameTabId: string | null = null;
const renameDialog = registerBrowserOverlayDialog({
  id: 'browser.tab.rename',
  onConfirm: value => {
    if (renameTabId !== null) props.panel.renameBrowserTab(renameTabId, value ?? '');
    renameTabId = null;
    renameDialog.close();
  },
  onCancel: () => { renameTabId = null; renameDialog.close(); },
});
onUnmounted(() => renameDialog.dispose());
type BrowserPanelInstance = InstanceType<typeof PanelBrowserTab>;
const browserPanelRefs = new Map<string, BrowserPanelInstance>();
function setBrowserPanelRef(tabId: string, instance: unknown): void {
  if (instance === null) browserPanelRefs.delete(tabId);
  else browserPanelRefs.set(tabId, instance as BrowserPanelInstance);
}
function browserActive(tabId: string): boolean {
  return contentVisible.value && tabId === props.panel.activeTabId.value;
}

async function openBrowserUrl(url: string): Promise<void> {
  const tab = props.panel.openTab('browser', {
    browserId: createBrowserId(),
  } satisfies BrowserTabPayload);
  await nextTick();
  await browserPanelRefs.get(tab.id)?.navigateTo(url);
}

function focusPanelTab(tabId: string): void {
  document
    .querySelector<HTMLElement>(`.ptb-tab-main[data-tab-id="${CSS.escape(tabId)}"]`)
    ?.focus();
}

function onBrowserTabAction(tabId: string, action: BrowserTabAction): void {
  void runBrowserTabAction(tabId, action).catch(error => pushOperationFailure('browser-tab-action', error, { title: t('browser.tabMenu.actionFailed') }));
}

async function runBrowserTabAction(tabId: string, action: BrowserTabAction): Promise<void> {
  const source = props.panel.panelTabs.value.find(tab => tab.id === tabId && tab.type === 'browser');
  if (!source?.payload) return;
  if ((action === 'new-right' || action === 'duplicate') && !props.canOpenBrowser) return;
  const payload = source.payload as BrowserTabPayload;
  if (action === 'pin' || action === 'unpin') {
    props.panel.setTabPinned(tabId, action === 'pin');
    return;
  }
  if (action === 'new-right') {
    const tab = props.panel.openTab('browser', { browserId: createBrowserId() } satisfies BrowserTabPayload);
    props.panel.moveTabAfter(tab.id, tabId);
    await nextTick();
    await browserPanelRefs.get(tab.id)?.focusAddress();
    return;
  }
  if (action === 'duplicate') {
    const bridge = getNativeBrowserBridge();
    if (bridge === null) return;
    const session = client.activeSessionId.value, workspace = activeWorkspaceId.value;
    const interaction = props.panel.panelInteractionVersion.value;
    const browserId = createBrowserId();
    const state = await bridge.browserClone(payload.browserId, browserId);
    if (client.activeSessionId.value !== session || activeWorkspaceId.value !== workspace || !props.panel.panelTabs.value.some(tab => tab.id === tabId)) {
      bridge.browserClose(browserId);
      return;
    }
    const copy: BrowserTabPayload = clonedBrowserTabPayload(payload, browserId, state);
    const tab = interaction === props.panel.panelInteractionVersion.value ? props.panel.openTab('browser', copy) : props.panel.addTabInBackground('browser', copy);
    props.panel.moveTabAfter(tab.id, tabId);
    browserStates.value[tab.id] = state;
    return;
  }
  if (action === 'rename') {
    renameTabId = tabId;
    renameDialog.show({ title: t('browser.tabMenu.rename'), confirmLabel: t('browser.tabMenu.saveName'), cancelLabel: t('common.cancel'), closeLabel: t('common.close'), variant: 'primary', input: { label: t('browser.tabMenu.tabName'), value: payload.customTitle ?? source.title, placeholder: t('browser.tabMenu.automaticName') } });
    return;
  }
  if (action === 'copy-url' || action === 'open-external' || action === 'mute' || action === 'unmute') {
    const state = await getNativeBrowserBridge()?.browserTabCommand({ browserId: payload.browserId, action });
    if (state && props.panel.panelTabs.value.some(tab => tab.id === tabId)) browserStates.value[tabId] = state;
    return;
  }
  if (action === 'fork') {
    const sessionId = client.activeSessionId.value;
    if (sessionId !== null) {
      props.panel.activateTab(tabId);
      await client.forkSession(sessionId);
    }
    return;
  }
  if (action === 'reload') {
    await browserPanelRefs.get(tabId)?.reload();
    return;
  }
  if (action === 'close') {
    props.panel.closeTab(tabId);
    focusAfterTabClose();
    return;
  }
  await requestClose(action === 'close-others' ? 'others' : 'right', tabId);
  await nextTick();
  focusPanelTab(tabId);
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
  const sessionAtCall = client.activeSessionId.value;
  const workspaceAtCall = activeWorkspaceId.value;
  if (type === 'browser') {
    const tab = props.panel.openTab('browser', {
      browserId: createBrowserId(),
    } satisfies BrowserTabPayload);
    await nextTick();
    await browserPanelRefs.get(tab.id)?.focusAddress();
    return;
  }
  let landed: Promise<unknown> | void = undefined;
  if (type === 'project') props.panel.openProjectPanel();
  else if (type === 'project-overview') props.panel.openProjectOverviewPanel();
  else if (type === 'diff') props.panel.openDiffDetail();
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
  if (type !== 'diff' && type !== 'files' && type !== 'inspector' && type !== 'project' && type !== 'project-overview') {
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
      if (result?.sessionId != null && result.sessionId !== client.activeSessionId.value) return;
    } else if (
      client.activeSessionId.value !== sessionAtCall ||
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


async function browserShortcut(action: 'reload' | 'new-tab' | 'focus-address'): Promise<boolean> {
  if (!props.canOpenBrowser || isMobile.value) return false;
  if (action === 'new-tab') { await onAddTab('browser'); return true; }
  const active = props.panel.activeTab.value;
  if (!props.panel.panelVisible.value || active?.type !== 'browser') return false;
  const browser = browserPanelRefs.get(active.id);
  if (browser === undefined) return true;
  if (action === 'reload') await browser.reload();
  else await browser.focusAddress();
  return true;
}

const pfcHostEl = ref<HTMLElement | null>(null);
const pluginHostSlotEl = ref<HTMLElement | null>(null);
const { state: pluginsShelfState, setEnabled: setPluginEnabled, busyKey: pluginBusyKey } = usePlugins();
const pluginApprovalPending = ref(false);

const activePluginEntry = computed<UiPluginPanelEntry | null>(() => {
  if (!contentVisible.value) return null;
  const tab = props.panel.activeTab.value;
  if (!tab || tab.type !== 'plugin' || tab.payload === undefined) return null;
  const payload = tab.payload as PluginTabPayload;
  const key = `${payload.pluginId}:${payload.panelId}`;
  return registeredPluginPanels.value.find((entry) => entry.key === key) ?? null;
});

const activePluginUrlKey = computed<string | null>(() =>
  activePluginEntry.value?.resolvedUrl !== undefined ? activePluginEntry.value.key : null,
);

const activePluginHostEntry = computed<UiPluginPanelEntry | null>(() =>
  activePluginEntry.value?.usesHostFrame === true ? activePluginEntry.value : null,
);

const activePluginSummary = computed(() => {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return undefined;
  return pluginsShelfState.installed.find((p) => p.id === pid);
});

const activePluginIsLocalPath = computed<boolean>(() => {
  return Boolean(activePluginSummary.value) && activePluginEntry.value?.needsPermissionApproval !== true;
});

const activePluginReloadBusy = computed<boolean>(() => {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return false;
  return pluginsShelfState.busy[pluginBusyKey(pid, 'reload')] === true;
});

const activePluginCrashMessage = computed<string | null>(() => {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid || activePluginEntry.value?.needsPermissionApproval) return null;
  return pluginCrashErrors[pid] ?? null;
});

const isPermissionDialogOpenForActivePanel = computed<boolean>(() => {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return false;
  return pluginApprovalPending.value || pendingRuntimePermissionRequest.value?.pluginId === pid;
});

async function onApproveActivePluginPanel(): Promise<void> {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid || pluginApprovalPending.value) return;
  pluginApprovalPending.value = true;
  try {
    await requestPluginPermissionApproval(pid);
  } finally {
    pluginApprovalPending.value = false;
  }
}

async function onReloadActivePluginPanel(): Promise<void> {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid || activePluginReloadBusy.value) return;
  await reloadPluginSandbox(pid);
}

async function onDisableActivePluginPanel(): Promise<void> {
  const pid = activePluginEntry.value?.pluginId;
  if (!pid) return;
  await setPluginEnabled(pid, false);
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

const showPluginHostSlot = computed<boolean>(
  () =>
    activePluginEntry.value?.needsPermissionApproval !== true &&
    (activePluginHostEntry.value !== null ||
      (props.panel.panelVisible.value &&
        props.panel.activeTab.value?.type === 'plugin' &&
        activePluginUrlKey.value === null)),
);

let previousActivePluginKey: string | null = null;
watch(
  [() => props.panel.panelTabs.value, () => activePluginEntry.value?.key ?? null],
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
    for (const entry of registeredPluginPanels.value) {
      if (!openPluginKeys.has(entry.key)) {
        removeKeepAlivePluginPanel(entry.key);
      }
    }
    previousActivePluginKey = currentActiveKey;
  },
  { immediate: true },
);

const mountedUrlPluginPanels = computed<UiPluginPanelEntry[]>(() =>
  registeredPluginPanels.value.filter(
    (entry) =>
      entry.resolvedUrl !== undefined &&
      (entry.key === activePluginUrlKey.value || isPluginPanelKeptAlive(entry.key)),
  ),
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

defineExpose({ focusSideChatInput, openBrowserUrl, browserShortcut, requestClose, openLauncherTab: onAddTab, syncActiveBrowserBounds, rootEl, pfcHostEl, pluginHostSlotEl, activePluginHostEntry });
const pfcHostH = ref(0);
const terminalArea = ref<HTMLElement | null>(null);
useTerminalArea('panelTabs', terminalArea, () => !props.panel.panelVisible.value || props.layoutMoving, pfcHostH);
let pfcHostRO: ResizeObserver | null = null;
watch(pfcHostEl, (el, prev) => {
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
onUnmounted(() => pfcHostRO?.disconnect());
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
        :can-open-diff="Boolean(client.activeSessionId.value)"
        :can-open-files="Boolean(activeWorkspaceId)"
        :can-open-term="canOpenTerm"
        :can-open-browser="canOpenBrowser"
        :can-fork-browser="Boolean(client.activeSessionId.value) && !Boolean(activeProjectId)"
        :browser-states="browserStates"
        :can-open-btw="Boolean(client.activeSessionId.value) && !Boolean(activeProjectId)"
        :can-open-project="Boolean(activeProjectId)"
        :can-open-project-overview="Boolean(activeProjectId)"
        @activate="activatePanelTab"
        @move="panel.moveTab"
        @move-to-bottom="moveTerminalToBottom"
        @close="requestClose('close', $event)"
        @toggle-pin="panel.togglePinTab($event)"
        @close-others="requestClose('others', $event)"
        @close-to-right="requestClose('right', $event)"
        @close-all="requestClose('all')"
        @add="onAddTab"
        @add-plugin="onOpenPluginPanel"
        @browser-tab-action="onBrowserTabAction"
        @toggle-expanded="panel.toggleExpanded()"
        @hide="panel.hidePanel()"
      />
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
        <div
          v-if="activePluginEntry && (activePluginCrashMessage || activePluginIsLocalPath)"
          class="pt-plugin-bar"
          :class="{ 'is-crash': Boolean(activePluginCrashMessage) }"
        >
          <span v-if="activePluginCrashMessage" class="pt-plugin-crash-msg">
            {{ t('settings.plugins.sandboxCrashBanner', { message: activePluginCrashMessage }) }}
          </span>
          <span v-else />
          <div class="pt-plugin-bar-btns">
            <template v-if="activePluginCrashMessage">
              <Button
                size="xs"
                variant="secondary"
                :loading="activePluginReloadBusy"
                @click="onReloadActivePluginPanel"
              >
                {{ t('settings.plugins.reloadPlugin') }}
              </Button>
              <Button
                size="xs"
                variant="secondary"
                @click="onDisableActivePluginPanel"
              >
                {{ t('settings.plugins.disablePlugin') }}
              </Button>
              <IconButton
                size="sm"
                :label="t('common.close')"
                :tooltip="t('common.close')"
                data-testid="plugin-crash-dismiss-btn"
                @click="onDismissActivePluginCrash"
              >
                <Icon name="close" size="sm" />
              </IconButton>
            </template>
            <IconButton
              v-else-if="activePluginIsLocalPath"
              size="sm"
              :label="t('settings.plugins.reloadPlugin')"
              :tooltip="t('settings.plugins.reloadPlugin')"
              :disabled="activePluginReloadBusy"
              data-testid="plugin-panel-reload-btn"
              @click="onReloadActivePluginPanel"
            >
              <Icon name="refresh" size="sm" />
            </IconButton>
          </div>
        </div>
        <div
          v-if="activePluginEntry?.needsPermissionApproval"
          class="pt-plugin-perm-gate"
          :class="{ 'is-dialog-open': isPermissionDialogOpenForActivePanel }"
          data-testid="plugin-panel-permission-gate"
        >
          <div class="pt-plugin-perm-card">
            <Icon name="shield-question" size="lg" class="pt-plugin-perm-icon" />
            <h3 class="pt-plugin-perm-title">{{ t('settings.plugins.permissionGateTitle') }}</h3>
            <p class="pt-plugin-perm-desc">
              {{
                t('settings.plugins.permissionGateDesc', {
                  name: activePluginSummary?.displayName || activePluginEntry.title,
                })
              }}
            </p>
            <Button
              size="sm"
              variant="primary"
              :loading="pluginApprovalPending"
              data-testid="plugin-panel-permission-gate-btn"
              @click="onApproveActivePluginPanel"
            >
              {{ t('settings.plugins.permissionGateAction') }}
            </Button>
          </div>
        </div>
        <iframe
          v-for="entry in mountedUrlPluginPanels"
          v-show="activePluginUrlKey === entry.key && !entry.needsPermissionApproval"
          :key="`plugin-url:${entry.key}:${entry.bootNonce}`"
          class="pt-plugin-frame"
          :class="{ 'has-bar': Boolean(activePluginCrashMessage || activePluginIsLocalPath) }"
          :src="entry.resolvedUrl"
          :sandbox="entry.iframeSandbox"
          :allow="entry.iframeAllow || undefined"
          :title="entry.title"
          :data-plugin-panel-frame="entry.key"
        />
        <div
          v-show="showPluginHostSlot"
          ref="pluginHostSlotEl"
          class="pt-plugin-host-slot"
          :class="{ 'has-bar': Boolean(activePluginCrashMessage || activePluginIsLocalPath) }"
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
        <KeepAlive :max="2">
          <component
            :is="activeBinding.component"
            v-if="activeBinding?.cache === 'turn-diff'"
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
          :can-open-diff="Boolean(client.activeSessionId.value)"
          :can-open-files="Boolean(activeWorkspaceId)"
          :can-open-term="canOpenTerm"
          :can-open-browser="canOpenBrowser"
          :can-open-btw="Boolean(client.activeSessionId.value) && !Boolean(activeProjectId)"
          :can-open-project="Boolean(activeProjectId)"
          :can-open-project-overview="Boolean(activeProjectId)"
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
.pt-plugin-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 32px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 0 var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  font-size: var(--text-xs);
}
.pt-plugin-bar.is-crash {
  background: var(--color-danger-soft, var(--color-warning-soft));
  border-bottom-color: var(--color-danger-bd, var(--color-warning-bd));
}
.pt-plugin-crash-msg {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text);
}
.pt-plugin-bar-btns {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
}
.pt-plugin-frame,
.pt-plugin-host-slot {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  min-height: 0;
  border: none;
  display: block;
}
.pt-plugin-frame.has-bar,
.pt-plugin-host-slot.has-bar {
  top: 32px;
  height: calc(100% - 32px);
}
.pt-plugin-host-slot {
  pointer-events: none;
}
.pt-plugin-perm-gate {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
  box-sizing: border-box;
  background: var(--color-bg);
  transition: opacity var(--duration-fast) var(--ease-out);
}
.pt-plugin-perm-gate.is-dialog-open {
  opacity: 0;
  pointer-events: none;
}
.pt-plugin-perm-card {
  max-width: 320px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-2-5);
}
.pt-plugin-perm-icon {
  color: var(--color-text-muted);
}
.pt-plugin-perm-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.pt-plugin-perm-desc {
  margin: 0;
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--color-text-muted);
}
</style>
