<script setup lang="ts">
import { setBrowserSeeThroughCovered } from './lib/browserSeeThrough';
import type { ComposerDocumentSnapshot } from './editor/model';
import { useMenuDragRegions } from './composables/useMenuDragRegions';
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue';
import { useTerminalActivity } from './composables/useTerminalActivity';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import Sidebar from './components/Sidebar.vue';
import { ResizeHandle } from './features';
import ConversationPane from './components/chat/ConversationPane.vue';
import PanelTabs from './components/panel/PanelTabs.vue';
import PluginDebugBanner from './components/plugins/PluginDebugBanner.vue';
import PluginPageView from './components/plugins/PluginPageView.vue';
import PluginSandboxStage from './components/plugins/PluginSandboxStage.vue';
import { focusAfterTabClose, focusClosedPanelToggle } from './components/panel/tabCloseFocus';
import { EditProjectRoleKey, ExtensionsView, SessionAdminView, ThreadApprovalCardKey, TowerProjectsView, useSessionAdminBatch, PluginDeepLinkInstallDialog, PluginRuntimePermissionHost } from './features';
import { SelectionActionBubble } from './features';
import { MediaLightbox } from './features';
import { FileContextMenuHost } from './features';
import { ModelSwitchConfirmDialog } from './features';
import LoginDialog from './components/dialogs/LoginDialog.vue';
import GlobalFeedbackDialog from './components/feedback/GlobalFeedbackDialog.vue';
import { useDesktopAnnouncement } from './composables/useDesktopAnnouncement';
import { useStartupPopup } from './composables/useStartupPopup';
import ScreenshotGuidanceDialog from './components/dialogs/ScreenshotGuidanceDialog.vue';
import ForcedUpgradeDialog from './components/ForcedUpgradeDialog.vue';
import DesktopAnnouncementDialog from './components/DesktopAnnouncementDialog.vue';
import BusinessMembershipRevokedDialog from './components/BusinessMembershipRevokedDialog.vue';
import { ErrorBoundary } from './features';
import SettingsDialog from './components/settings/SettingsDialog.vue';
import UpdateDialog from './components/UpdateDialog.vue';
import PrPreviewModal from './components/PrPreviewModal.vue';
import { usePrPreview } from './composables/usePrPreview';
import { AddWorkspaceDialog, WorkspaceEditDialog } from './features';
import { CliSessionImportDialog, ConfirmDialogHost, LinkCardHost, PastedTextDialog, WorktreeManageDialogHost, mountLinkCard, openPastedTextDialog, usePastedTextStats, type CliSessionImportDialogTrack } from './features';
import BrowserOverlayConfirmHost from './components/browser-overlay/BrowserOverlayConfirmHost.vue';
import BrowserOverlayHostConfirm from './components/browser-overlay/BrowserOverlayHostConfirm.vue';
import MobileAppShell from './components/mobile/MobileAppShell.vue';
import MobileSettingsSheet from './components/mobile/MobileSettingsSheet.vue';
import OnboardingWizard from './components/onboarding/OnboardingWizard.vue';
import { GlobalLoading } from './features';
import { getDraftPromotion, toast, turnFileContentFetcher } from './client/client';
import { approvalsStore, sessionShellStore, sessionViewsStore, workspacesStore, modelsStore, notificationsStore, authStore, sessionsStore, warningsStore, filesStore, enableSessionRating, modelSwitchConfirmStore, effortSwitchStore, hostsStore, uiPreferencesStore, sessionListStore, configStore, modeStore, agentStatesStore } from './client/stores';
import { FetchTurnFileContentKey, InsertPathMentionKey, MentionProjectFileKey, ModelDisplayKey, OpenWithDefaultAppKey, ResolveSwarmMembersKey, RevealInFolderKey, SelectionContextMenuKey, SessionRatingKey, SubagentEffortKey } from './client/contracts';
import { OpenFileLinkKey, OpenHtmlFileInPanelKey, OpenLocalHtmlFileKey, OpenPluginLinkKey, OpenSessionLinkKey, OpenSidebarBrowserUrlKey, OpenThreadLinkKey, ResolveImageKey } from './core/contracts';
import {
  dispatchPluginDeepLink,
  ensurePluginSandboxBooted,
  openPluginPage,
  parsePluginDebugQuery,
  removeKeepAlivePluginPanel,
  startUiPluginHost,
  stopUiPluginHost,
  useUiPlugins,
  type UiPluginHostViewKind,
} from './client/plugins';
import { getKimiWebApi } from './api';
import { useAccount, useConfirmDialog, useExtensionsNavigation, useProjectsNavigation, useSelectionQuoteBubble, useUpdateStatus, useSidebarSessionLists, useSessionToasts, useFlatSessions, useSessionActions, useConversationStatus, useDocumentBaseTitle, useModelSwitching, useManagedAccount, useActiveSkills, useQueuedPrompts, usePromptPipeline, useSendDrafts, useSendGates, registerSendFlowHost, useSideChat, useSessionActivity, useConversationViews, useMainTranscript, useTaskViews, useConversations, useKimiConnection, useActiveSession, useWorkspaceBoot, useSessionSelection, useSessionModes, useSessionPermission, phoneArrivedFromList, phoneLeaveToList, phoneStepsSettled, projectActions, usePhoneSteps } from './client/composables';
import { runComposerMenuEdit } from './editor/runtime';
import { startMentionTooltip } from './editor/transcript';
import { sweepPendingQuotes, captureQuoteSource, PANEL_QUOTE_CONTAINER, type SelectionActionPayload } from './client/lib';
import type { TurnAttachment } from './types';
import { usePageTitle } from './client/composables';
import { useSidebarLayout } from './client/composables';
import { useFilePreview } from './client/composables';
import { usePanelTabs, useViewportWidth } from './client/composables';
import ApprovalCard from './components/chat/ApprovalCard.vue';
import ProjectDialogs from './components/projects/ProjectDialogs.vue';
import ProjectExpandedThread from './components/projects/ProjectExpandedThread.vue';
import { insertProjectMention } from './components/projects/projectMention';
import { ProjectShellKey, useProjectShell, type ProjectSettingsTab } from './components/projects/useProjectShell';
import { useProjectFilePreview } from './components/projects/useProjectFilePreview';
import { queueThreadQuote } from './features/projects/threadQuotes';
import { panelApiKey, parseCrashRecoveryQuery, stripCrashRecoveryQuery, type PanelApi, type BrowserTabPayload, type BtwTabPayload, type CompactionTabPayload, type FileTabPayload, type PanelLauncherType, type PluginTabPayload, type TermTabPayload, type TurnDiffTabPayload, DRAFT_CONTEXT_KEY_PREFIX } from './client/panel';
import { panelLauncherItems } from './lib/panelLauncher';
import { useIsMobile } from './client/composables';
import { createAppViewportVarsWriter } from './client/lib';
import type { FilePreviewRequest, SwarmMember } from './core/client';
import ServerAuthDialog from './components/ServerAuthDialog.vue';
import { getCredential, initServerAuth, mainViewFromLocation, onAuthRequired, pathRelativeTo, stripRcDevicePrefix } from './core/lib';
import { clearEmbeddedServerCredential } from './lib/embeddedServerAuth';
import type { AppConfig } from './api/types';
import { isPurePreviewFile, modelDisplayName, subagentEffortSuffix } from './core/lib';
import { isAllowedRemotePluginInstallSource, parsePluginInstallQuery, stripPluginInstallQuery } from './core/lib';
import { useHostProfile, useSessionMentions, useAppearance } from './core/composables';
import { Icon, IconButton, inAppMenuOpen, inAppTooltipOpen, StatusDot } from './ui';
import { isBrowserHostFloatingOccluded, isBrowserHostModalOccluded } from './lib/browserHostOcclusion';
import { hasCustomTitleBar, hasDesktopBridge, isMacosDesktop, isWindowsDesktop } from './core/lib';
import CustomTitleBar from './components/window/CustomTitleBar.vue';
import HistoryNavButtons from './components/window/HistoryNavButtons.vue';
import TerminalDropZone from './components/terminal/TerminalDropZone.vue';
import TerminalPanel from './components/terminal/TerminalPanel.vue';
import TerminalResizeHandle from './components/terminal/TerminalResizeHandle.vue';
import { useFullscreen } from './composables/useFullscreen';
import { usePanelExpandedEscape } from './composables/usePanelExpandedEscape';
import { useLayoutMotion } from './composables/useLayoutMotion';
import { useNativeTerminal, nativeTerminalDraftKey } from './composables/useNativeTerminal';
import { runWhenInitialized, useTrayAttention } from './composables/useTrayAttention';
import { useJumpList } from './composables/useJumpList';
import { useVibrancy } from './composables/useVibrancy';
import { useQuitConfirm } from './composables/useQuitConfirm';
import { useAppActions } from './composables/useAppActions';
import { useAppMenu } from './composables/useAppMenu';
import { useAppShortcuts } from './composables/useAppShortcuts';
import { useAppLogin } from './composables/useAppLogin';
import { useGlobalFeedback } from './composables/useGlobalFeedback';
import { useInternalPageNavigation } from './composables/useInternalPageNavigation';
import { useSettingsNavigation } from './composables/useSettingsNavigation';
import { useWorkspaceDialogs } from './composables/useWorkspaceDialogs';
import { useScreenshotCapture } from './composables/useScreenshotCapture';
import { useBrowserApprovals } from './composables/useBrowserApprovals';
import { useBrowserAutomation } from './composables/useBrowserAutomation';
import { useBrowserControl } from './composables/useBrowserControl';
import { useBrowserPageRequests } from './composables/useBrowserPageRequests';
import { useMediaLightbox } from './composables/useMediaLightbox';
import { browserPanelResidency } from './lib/browserPanelResidency';
import {
  canUseNativeBrowser,
  getLocalFileBrowserBridge,
  getNativeBrowserBridge,
} from './lib/nativeBrowser';
import { createLocalHtmlOpener, createLocalPagesCapability, localHtmlLinkHandler, openFileOrLocalHtml, reportLocalHtmlOpenFailure } from './lib/localHtmlFiles';
import { observeDesktopFailureToasts } from './lib/desktopFailureToasts';
import { canUseBrowserOverlayDialog } from './lib/browserOverlayDialog';
import { shortcutTooltip } from './composables/useShortcuts';
import { openPluginSettings, useAppDialogs, useCliSessionImportNotice, usePlugins } from './client/composables';
import { useWorkspaceTrust } from './client/composables';
import { useDeviceFs, useFileDiffs, usePinnedOrdering, useSessionViews, useWorkspaceActions, useWorkspaceFiles, useWorkspaceNavigation, useWorkspaceViews } from './client/composables';
import { canOpenInNative, openInNativeApp } from './lib/nativeOpenIn';
import { createWorkspaceOpenIn } from './lib/workspaceOpenIn';
import { OpenInServiceKey } from './client/contracts';
import { track } from './lib/track';
import { watchStartupMilestones } from './lib/startupMilestones';
import { setSessionIntent } from './lib/session-intent';
import type { SessionCreatedSource } from '../shared/track-events';

const pluginDebugId = parsePluginDebugQuery(window.location.search);
const isPluginDebugMode = pluginDebugId !== null;
const startupPluginInstallSource = isPluginDebugMode ? null : parsePluginInstallQuery(window.location.search);
{
  const urlWithoutPluginInstall = stripPluginInstallQuery(window.location.href);
  if (urlWithoutPluginInstall !== null) {
    window.history.replaceState(window.history.state, '', urlWithoutPluginInstall);
  }
}
const startupCrashRecovered = parseCrashRecoveryQuery(window.location.search);
{
  const urlWithoutCrashRecovery = stripCrashRecoveryQuery(window.location.href);
  if (urlWithoutCrashRecovery !== null) {
    window.history.replaceState(window.history.state, '', urlWithoutCrashRecovery);
  }
}
clearEmbeddedServerCredential(window.location.search);
initServerAuth();
{
  const startupCredential = getCredential();
  if (startupCredential !== undefined) {
    const bridge = (
      window as { kimiDesktop?: { updateServerCredential?: (token: string) => Promise<void> } }
    ).kimiDesktop;
    void bridge?.updateServerCredential?.(startupCredential);
  }
}
let offAuthRequired: (() => void) | null = null;

useMenuDragRegions();
const { activeSessionId } = useActiveSession();
const { initialized, bootStage, bootRetries, load } = useWorkspaceBoot();
const { selectSession, openSessionLink } = useSessionSelection();
const { working } = useSessionActivity();
const { loadMoreMessagesError, goal } = useConversationViews();
const { turns, getFileUrl, getSessionMediaUrl } = useMainTranscript();
const { activeAppTasks, findBashCommandForTask, swarmMembersByToolCallId } = useTaskViews();
const { auxiliaryConversations } = useConversations();
const { watchTaskOutput, unwatchTaskOutput, taskOutputOf } = useKimiConnection();
const { sessionLoading, mainView } = storeToRefs(sessionShellStore());
const { running: agentRunningOf } = agentStatesStore();
const { thinking } = storeToRefs(modeStore());
const { queued } = useQueuedPrompts();
const { planMode, planArmed, swarmMode, goalMode, towerMode, togglePlanMode, toggleGoalMode, toggleSwarmMode, toggleTowerMode } = useSessionModes();
const { setPermission } = useSessionPermission();
const {
  createPromptEnvelope,
  startSessionAndSendPrompt,
  startSessionAndOpenSideChat,
  sendPrompt,
  steerPrompt,
} = usePromptPipeline();
const sendDrafts = useSendDrafts();
const { watchSendFailures, watchLoginRejected } = useSendGates();
const { closeSideChat, sideChatTargetsOfSession, restoreSideChatTarget, openSideChatOn } = useSideChat();
const { setThinking } = useModelSwitching();
const { getUsage } = useManagedAccount();
const { skills, skillsLoaded } = useActiveSkills();
const { status } = useConversationStatus();
const { config, serverVersion, experimentalFlags } = storeToRefs(configStore());
const { colorScheme, fontScale } = useAppearance();
const { documentBaseTitle } = useDocumentBaseTitle();
const { pushWarning } = warningsStore();
const { flatSessions, flatSessionsHasMore, loadMoreFlatSessions } = useSidebarSessionLists();
const { flatSessionsLoadingMore } = storeToRefs(sessionListStore());
const { renameSession, regenerateSessionTitle, loadMoreSessions } = sessionListStore();
const { archiveSessionWithToast, deleteSessionWithToast } = useSessionToasts();
const { ensureFlatSessions } = useFlatSessions();
const { unreadBySession } = storeToRefs(sessionViewsStore());
const { forkSession } = useSessionActions();
const {
  activeWorkspaceId,
  visibleWorkspace,
  workspacesView,
  activePanelRoot,
  isLocalWorkspace,
} = useWorkspaceViews();
const {
  getFileDownloadUrl,
  readHostFileContent,
  readWorkspaceFileBlob,
  openWorkspaceFile,
  revealWorkspaceFile,
  probeWorkspacePath,
  resolveImageUrl,
} = useWorkspaceFiles();
const { readFileContent } = useFileDiffs();
const updateTracker = useUpdateStatus();
const prPreview = usePrPreview();
const desktopBridge = hasDesktopBridge();
const { sessionMentions } = useSessionMentions();
useBrowserPageRequests({
  panel: () => panel,
  t: (key, params) => t(key, params ?? {}),
  onOpenLinkError: (error) => console.error('Could not open browser link', error),
});
provide(ResolveImageKey, resolveImageUrl);
provide(RevealInFolderKey, (path: string) => {
  if (canOpenInNative() && (isMacosDesktop || isWindowsDesktop)) {
    return openInNativeApp(isMacosDesktop ? 'finder' : 'explorer', path);
  }
  const cwd = status.value.cwd;
  const rel = cwd ? pathRelativeTo(path, cwd) : null;
  if (rel !== null) return revealWorkspaceFile(rel);
  const absolute = path.startsWith('/') || path.startsWith('\\\\') || /^[a-zA-Z]:[\\/]/.test(path);
  return absolute ? Promise.resolve(false) : revealWorkspaceFile(path);
});
provide(OpenWithDefaultAppKey, canOpenInNative() ? (path: string) => openInNativeApp('system', path) : undefined);
provide(InsertPathMentionKey, (path: string, kind: 'file' | 'folder') => {
  if (expandedThreadId.value !== undefined) projectShell.showChat();
  conversationPaneRef.value?.insertComposerPathMention(path, kind);
});
provide(
  ResolveSwarmMembersKey,
  (toolCallId: string): SwarmMember[] => swarmMembersByToolCallId.value.get(toolCallId) ?? [],
);
provide(ModelDisplayKey, (alias: string | undefined): string | undefined =>
  modelDisplayName(alias, activeModels.value),
);
const { t, locale } = useI18n();
onUnmounted(observeDesktopFailureToasts(pushWarning, t));
provide(FetchTurnFileContentKey, turnFileContentFetcher(() => activeSessionId.value || undefined));
provide(SubagentEffortKey, (effort: string | undefined): string | undefined =>
  subagentEffortSuffix(effort),
);
const { confirm, confirmWithCheckbox, isConfirmOpen, settle: settleConfirm, busy: confirmBusy } = useConfirmDialog();

const workspaces = workspacesStore();
const { browseFs, searchFs, getFsHome, mkdirFs } = useDeviceFs();
const {
  mobileWorkspaceGroups,
  pinnedSessions,
  pinnedEntries,
  activeSessionTitle,
  activeSessionPinnable,
  sessions: allSessions,
} = useSessionViews();
const { togglePinSession, togglePinWorkspace } = usePinnedOrdering();
const { models, activeModels } = storeToRefs(modelsStore());
const { pending: modelSwitchConfirmPending } = storeToRefs(modelSwitchConfirmStore());
const { pending: effortSwitchConfirmPending } = storeToRefs(effortSwitchStore());
const { notifyEnabled, notifySound, notifyPermission } = storeToRefs(notificationsStore());
const { setNotifyEnabled, setNotifySound } = notificationsStore();
const { signedIn, managedProviderStatus, managedUserInfo, authChecked, connectIssue } = storeToRefs(authStore());
const { pinnedSessionIds } = storeToRefs(sessionsStore());
const { pendingQuestionActions, pendingApprovalActions } = storeToRefs(approvalsStore());
const { synced: uiPreferencesSynced } = storeToRefs(uiPreferencesStore());
const { openWorkspaceDraft, openNewSessionDraft } = useWorkspaceNavigation();
const { saveWorkspace } = useWorkspaceActions();
const startupMilestones = watchStartupMilestones(initialized, bootStage, useWorkspaceTrust().trustReadPending);

const isMobile = useIsMobile();

const isFullscreen = useFullscreen();

const { vibrancy } = useVibrancy();

const terminalStore = useNativeTerminal();
const terminalOpen = terminalStore.open;
const terminalEverOpened = ref(terminalOpen.value);
watch(terminalOpen, (isOpen) => {
  if (isOpen) terminalEverOpened.value = true;
});
const terminalCwd = computed(() => activePanelRoot.value);
function terminalBucketKey(sessionId: string, workspaceId: string | null): string {
  return sessionId === '' ? nativeTerminalDraftKey(workspaceId) : sessionId;
}

watch(
  () => [activeSessionId.value, activeWorkspaceId.value] as const,
  ([sessionId, workspaceId]) => {
    const promotion = getDraftPromotion();
    if (sessionId !== '' && promotion?.sessionId === sessionId) {
      terminalStore.migrateDraftTo(nativeTerminalDraftKey(promotion.workspaceId), sessionId);
    }
    terminalStore.switchSession(terminalBucketKey(sessionId, workspaceId));
  },
  { immediate: true },
);

useTrayAttention({ initialized, selectSession });

const pluginInstallSource = ref<string | null>(null);

function requestPluginInstall(source: string): void {
  if (isPluginDebugMode || !isAllowedRemotePluginInstallSource(source)) return;
  runWhenInitialized(initialized, () => {
    pluginInstallSource.value = source;
  });
}

function onPluginDeepLinkInstalled(payload: { plugin: { id: string; displayName: string }; updated: boolean }): void {
  warningsStore().pushWarning({
    severity: 'success',
    title: t(payload.updated ? 'settings.plugins.deepLinkUpdateSuccess' : 'settings.plugins.deepLinkInstallSuccess', {
      name: payload.plugin.displayName || payload.plugin.id,
    }),
  });
}

if (startupPluginInstallSource !== null) {
  requestPluginInstall(startupPluginInstallSource);
}

useJumpList({ initialized }, (payload) => {
  if (payload.action === 'plugin-install') {
    const { source, catalogId } = payload;
    if (source !== undefined) {
      requestPluginInstall(source);
    } else if (catalogId !== undefined) {
      runWhenInitialized(initialized, () => openPluginSettings(catalogId));
    }
    return;
  }
  if (payload.action === 'pr-preview') {
    prPreview.openModal(String(payload.pr));
    return;
  }
  if (payload.action === 'plugin-deep-link') {
    dispatchPluginDeepLink(payload.url);
    return;
  }
  runWhenInitialized(initialized, () => {
    if (payload.action === 'new-chat') {
      setSessionIntent('jump_list');
      handleCreateSession();
    } else if (payload.action === 'open-session') {
      void openSessionLink(payload.sessionId, 'deep_link');
    } else {
      void openWorkspaceByRoot(payload.root, payload.newChat);
    }
  });
});

function togglePinFromHeader(id: string): void {
  if (!pinnedSessionIds.value.includes(id)) {
    sidebarRef.value?.revealPinnedSection();
  }
  togglePinSession(id);
}

function toggleSessionUnread(id: string): void {
  if (unreadBySession.value[id]) sessionViewsStore().clearUnread(id);
  else sessionViewsStore().markManualUnread(id);
}

const pageTitle = computed(() =>
  mainView.value === 'projects' ? t('projects.page.title') : documentBaseTitle.value,
);
usePageTitle({ title: desktopBridge ? 'Kimi Code' : pageTitle });

let appHeightRaf = 0;
const writeAppViewportVars = createAppViewportVarsWriter(document.documentElement.style);
function setAppHeight(): void {
  const vv = window.visualViewport;
  writeAppViewportVars({ height: vv?.height ?? window.innerHeight, top: vv?.offsetTop ?? 0 });
}
function syncAppHeight(): void {
  if (appHeightRaf) return;
  appHeightRaf = requestAnimationFrame(() => {
    appHeightRaf = 0;
    setAppHeight();
  });
}

onMounted(() => {
  offAuthRequired = onAuthRequired(() => {
    authRequired.value = true;
    configStore().dangerousBypassAuth = false;
  });
  void load();
  refreshUpgradeRegion();
  setAppHeight();
  window.visualViewport?.addEventListener('resize', syncAppHeight);
  window.visualViewport?.addEventListener('scroll', syncAppHeight);
  window.addEventListener('resize', syncAppHeight);
  window.addEventListener('resize', onTerminalWindowResize);
});

onUnmounted(() => {
  window.visualViewport?.removeEventListener('resize', syncAppHeight);
  window.visualViewport?.removeEventListener('scroll', syncAppHeight);
  window.removeEventListener('resize', syncAppHeight);
  window.removeEventListener('resize', onTerminalWindowResize);
  if (appHeightRaf) {
    cancelAnimationFrame(appHeightRaf);
    appHeightRaf = 0;
  }
  document.documentElement.style.removeProperty('--app-height');
  document.documentElement.style.removeProperty('--app-top');
  if (offAuthRequired !== null) {
    offAuthRequired();
    offAuthRequired = null;
  }
});

const settingsOpen = (): boolean => showSettings.value || showMobileSettings.value;
const overlayOpen = (): boolean => anyOverlayOpen.value;
const { runAction, closeActivePanelTab } = useAppActions({
  terminal: terminalStore,
  panel: () => panel,
  sidebar: () => sidebarRef.value,
  panelTabs: () => panelTabsRef.value,
  overlayOpen,
  toggleSettings: () => toggleSettings(),
  toggleSidebar: () => toggleSidebarCollapse(),
  toggleRightPanel,
  toggleSideChat: toggleBtwPanel,
  closeProjectView: () => projectShell.closeActiveView(),
  createSession: handleCreateSession,
  openFolder: () => requestWorkspaceDialog(),
  openInDefaultApp: () => openWorkspaceInDefaultApp(),
  openTerminalTab: openTermTab,
  captureScreenshot: () => captureScreenshot(),
});
const { navigateHistory } = useAppShortcuts({
  runAction,
  overlayOpen,
  settingsOpen,
  searchOpen: () => sidebarRef.value?.isSearchOpen() === true,
  terminalAvailable: () => terminalStore.available,
});
useAppMenu({
  runAction,
  closeActivePanelTab,
  overlayOpen,
  settingsOpen,
  browserShortcut: async (action) => panelTabsRef.value?.browserShortcut(action),
  selectConversationRegion: (active) => conversationPaneRef.value?.selectAllRegion(active),
  openGlobalFeedback: (source) => openGlobalFeedback(source),
});

const sidebarRef = ref<InstanceType<typeof Sidebar> | null>(null);
const settingsDialogRef = ref<InstanceType<typeof SettingsDialog> | null>(null);
const pluginPageViewRef = ref<InstanceType<typeof PluginPageView> | null>(null);
const extensionsViewRef = ref<InstanceType<typeof ExtensionsView> | null>(null);
const extensionsMarketplaceSlotEl = ref<HTMLElement | null>(null);
const extensionsMarketplaceHostView = ref<{
  pluginId: string;
  viewKind: 'marketplacePage';
  viewId: string;
} | null>(null);
const {
  pages: registeredPluginPages,
  panels: registeredPluginPanels,
  pendingRuntimePermissionRequest,
  activePluginPageKey,
  closePluginPage,
} = useUiPlugins();
let pluginDebugBootRequested = false;
let pluginDebugAutoFocused = false;
if (pluginDebugId !== null) {
  const { state: debugPluginsShelf } = usePlugins();
  watch(
    () =>
      [
        initialized.value,
        experimentalFlags.value['ui_plugins'] === true,
        debugPluginsShelf.installed.some((item) => item.id === pluginDebugId && item.enabled),
      ] as const,
    ([ready, uiEnabled, targetInstalled]) => {
      if (!ready || !uiEnabled || !targetInstalled || pluginDebugBootRequested) return;
      pluginDebugBootRequested = true;
      void ensurePluginSandboxBooted(pluginDebugId);
    },
    { immediate: true },
  );
  watch(
    () =>
      [
        initialized.value,
        registeredPluginPages.value,
        registeredPluginPanels.value,
        activeSessionId.value,
        mainView.value,
      ] as const,
    ([ready, pagesList, panelsList, sessionId, view]) => {
      if (pluginDebugAutoFocused || !ready) return;
      const firstPage = pagesList.find((entry) => entry.pluginId === pluginDebugId);
      if (firstPage !== undefined) {
        pluginDebugAutoFocused = true;
        openPluginPage(firstPage.key, { urlMode: 'replace' });
        return;
      }
      const firstPanel = panelsList.find((entry) => entry.pluginId === pluginDebugId);
      if (firstPanel !== undefined && Boolean(sessionId) && view === 'chat') {
        pluginDebugAutoFocused = true;
        closeDockWorkPanel();
        panel.openPluginPanel({
          pluginId: firstPanel.pluginId,
          panelId: firstPanel.id,
          title: firstPanel.title,
          icon: firstPanel.icon,
          expandable: firstPanel.expandable,
        });
      }
    },
    { immediate: true },
  );
}
const systemPrefersDark = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false,
);
const resolvedPluginTheme = computed<'light' | 'dark'>(() =>
  colorScheme.value === 'dark'
    ? 'dark'
    : colorScheme.value === 'light'
      ? 'light'
      : systemPrefersDark.value
        ? 'dark'
        : 'light',
);
const { openExtensions } = useExtensionsNavigation();
const { clearChatBehindProjects, leaveProjectChat } = useProjectsNavigation();

const { openInService, openWorkspaceInDefaultApp } = createWorkspaceOpenIn({
  isLocalWorkspace: () => isLocalWorkspace.value,
  remoteSshHost: () => {
    const hostId = visibleWorkspace.value?.hostId;
    return hostId === undefined ? undefined : hostsStore().hostFor(hostId)?.host?.trim() || undefined;
  },
  activeRoot: () => activePanelRoot.value,
  onRemoteOpenFailed: (error) => {
    warningsStore().pushWarning({
      severity: 'warning',
      title: t('filePreview.remoteOpenFailed'),
      message: error,
    });
  },
});
provide(OpenInServiceKey, openInService);

const filePreview = useFilePreview({
  client: {
    status,
    getFileDownloadUrl,
    getFsHome: () => getFsHome(visibleWorkspace.value?.hostId),
    readHostFileContent,
    readFileContent,
    readWorkspaceFileBlob,
    openWorkspaceFile,
    revealWorkspaceFile,
  },
  t: (key, params) => (params === undefined ? t(key) : t(key, params)),
});

const {
  SIDEBAR_WIDTH_KEY,
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  sidebarMax,
  sessionColWidth,
  sidebarCollapsed,
  sidebarDragging,
  sideWidth,
  sidebarOccupiedWidth,
  toggleSidebarCollapse,
} = useSidebarLayout({ previewOpen: () => panel.panelVisible.value });

const browserResidency = browserPanelResidency((error) => console.error('Failed to persist browser tabs', error));
const panel = usePanelTabs({
  client: {
    activeSessionId,
    mainView,
    turns,
    activeAppTasks,
    findBashCommandForTask,
    auxiliaryConversations,
    getFileUrl,
    getSessionMediaUrl,
    agentRunningOf,
    watchTaskOutput,
    unwatchTaskOutput,
    taskOutputOf,
    closeSideChat,
    sideChatTargetsOfSession,
    restoreSideChatTarget,
    openSideChatOn,
    startSessionAndOpenSideChat,
    getDraftPromotion,
  },
  sideWidth: sidebarOccupiedWidth,
  suppressInitialOpen: startupCrashRecovered,
  browserPersistence: browserResidency.persistence,
  onBrowserSuspended: browserResidency.suspend,
  t: (key, params) => (params === undefined ? t(key) : t(key, params)),
  locale,
  onTabRemoved: (tab) => {
    if (tab.payload === undefined) return;
    if (tab.type === 'term') {
      const ptyId = (tab.payload as TermTabPayload).ptyId;
      if (ptyId !== undefined) terminalStore.closePanelTab(ptyId);
    } else if (tab.type === 'browser') {
      browserResidency.close(tab);
    } else if (tab.type === 'plugin') {
      const payload = tab.payload as PluginTabPayload;
      removeKeepAlivePluginPanel(`${payload.pluginId}:${payload.panelId}`);
    }
  },
});

const { revealApprovalTab } = useBrowserApprovals(panel);

const terminalVisible = computed(() => terminalOpen.value && panel.panelAllowed.value);

useTerminalActivity(terminalStore, {
  intervalMs: isWindowsDesktop ? 10_000 : 1500,
  visibleIds: () => [
    ...(terminalVisible.value ? terminalStore.tabs.value.map(tab => tab.id) : []),
    ...(panel.panelVisible.value ? panel.panelTabs.value.flatMap(tab => {
      if (tab.type !== 'term') return [];
      const id = (tab.payload as TermTabPayload | undefined)?.ptyId;
      return id === undefined ? [] : [id];
    }) : []),
  ],
});

const btwToggleInFlight = new Map<string, Promise<{ sessionId: string | null; agentId: string | null }>>();

const { browserOutOfView, isTakenOver } = useBrowserControl(panel, t);
useBrowserAutomation({
  panel,
  isTakenOver,
  whenLayoutSettled: () => layoutMotion.whenLayoutSettled(),
  syncActiveBrowserBounds: () => panelTabsRef.value?.syncActiveBrowserBounds(),
});

function toggleBtwPanel(): void {
  if (activeProjectId.value) return;
  if (panel.activeTab.value?.type === 'btw' && panel.panelVisible.value) {
    const panelRoot = panelTabsRef.value?.rootEl ?? null;
    const focusInside = panelRoot !== null && panelRoot.contains(document.activeElement);
    panel.hidePanel();
    if (focusInside) void nextTick(focusClosedPanelToggle);
    return;
  }
  const latest = panel.panelTabs.value.findLast((tab) => tab.type === 'btw');
  const sideChatFocus = armSideChatFocus();
  if (latest) {
    panel.activateTab(latest.id);
    sideChatFocus.focusWhenReady();
    return;
  }
  if (!activeSessionId.value) {
    pushWarning({ severity: 'warning', title: t('sideChat.requiresSession') });
    return;
  }
  const contextKey =
    activeSessionId.value ||
    `${DRAFT_CONTEXT_KEY_PREFIX}${activeWorkspaceId.value ?? 'none'}`;
  const promotion = getDraftPromotion();
  const aliasKey =
    promotion !== null && promotion.sessionId === contextKey
      ? `${DRAFT_CONTEXT_KEY_PREFIX}${promotion.workspaceId}`
      : null;
  const pending =
    btwToggleInFlight.get(contextKey) ??
    (aliasKey !== null ? btwToggleInFlight.get(aliasKey) : undefined);
  if (pending !== undefined) {
    void pending.then((result) => {
      const belongsToCurrent =
        result.agentId !== null &&
        (result.sessionId === null || result.sessionId === activeSessionId.value);
      if (!belongsToCurrent) return;
      if (!sideChatFocus.acted()) {
        const landed = panel.panelTabs.value.find(
          (tab) =>
            tab.type === 'btw' &&
            (tab.payload as BtwTabPayload | undefined)?.agentId === result.agentId,
        );
        if (landed) panel.activateTab(landed.id);
      }
      sideChatFocus.focusWhenReady();
    });
    return;
  }
  const open = panel.openSideChatTab();
  btwToggleInFlight.set(contextKey, open);
  void open
    .then((result) => {
      if (
        result.agentId !== null &&
        (result.sessionId === null || result.sessionId === activeSessionId.value)
      ) {
        sideChatFocus.focusWhenReady();
      }
    })
    .finally(() => {
      if (btwToggleInFlight.get(contextKey) === open) btwToggleInFlight.delete(contextKey);
    });
}

function openBtwFromPanel(): Promise<{ sessionId: string | null; agentId: string | null }> {
  if (activeProjectId.value) {
    return Promise.resolve({ sessionId: null, agentId: null });
  }
  if (!activeSessionId.value) {
    pushWarning({ severity: 'warning', title: t('sideChat.requiresSession') });
    return Promise.resolve({ sessionId: null, agentId: null });
  }
  return panel.openSideChatTab();
}

const panelHasTermTabs = computed(() =>
  panel.panelTabs.value.some((tab) => tab.type === 'term'),
);

function focusHandoffAfterReap(reapedActive: boolean, focusWasInside: boolean): void {
  if (!focusWasInside) return;
  if (reapedActive) {
    focusAfterTabClose();
    return;
  }
  void nextTick(() => {
    if (document.activeElement === document.body) focusAfterTabClose();
  });
}
function reapFocusSnapshot(reapedIds: readonly string[]): { reapedActive: boolean; focusWasInside: boolean } {
  const panelRoot = panelTabsRef.value?.rootEl ?? null;
  return {
    reapedActive: reapedIds.some((id) => id === panel.activeTabId.value),
    focusWasInside: panelRoot !== null && panelRoot.contains(document.activeElement),
  };
}

const deadBtwTabIds = computed(() =>
  panel.panelTabs.value
    .filter((tab) => tab.type === 'btw' && tab.payload !== undefined)
    .filter((tab) => {
      const payload = tab.payload as BtwTabPayload;
      return !sideChatTargetsOfSession(payload.parentId).some(
        (target) => target.agentId === payload.agentId,
      );
    })
    .map((tab) => tab.id),
);
function reapPanelTabs(ids: readonly string[]): void {
  if (ids.length === 0) return;
  const snapshot = reapFocusSnapshot(ids);
  for (const id of ids) panel.closeTab(id);
  focusHandoffAfterReap(snapshot.reapedActive, snapshot.focusWasInside);
}
watch(deadBtwTabIds, reapPanelTabs);

const canOpenTermTab = computed(() => terminalStore.available && !isMobile.value && panel.panelAllowed.value);
const canOpenBrowserTab = computed(() => canUseNativeBrowser() && !isMobile.value && panel.panelAllowed.value);
const activeSession = computed(() => sessionsStore().sessions.find((s) => s.id === activeSessionId.value));
const { viewportWidth } = useViewportWidth();
const projectShell = useProjectShell({
  activeSession,
  panel,
  areaWidth: computed(() => Math.max(0, viewportWidth.value - sidebarOccupiedWidth.value)),
  mobile: isMobile,
  chat: () => ({
    appendToComposer: (text) => {
      conversationPaneRef.value?.fillComposerDraft(text, 'append');
      conversationPaneRef.value?.focusComposer();
    },
    revealMessage: (messageId) => conversationPaneRef.value?.revealMessage(messageId),
    send: (text) => conversationPaneRef.value?.sendAsUser(text),
    sendBlocked: conversationPaneRef.value?.sendBlocked ?? true,
    loading: conversationPaneRef.value?.sessionLoading ?? true,
  }),
  selectSession: (sessionId) => handleSelectSession({ sessionId, source: 'sidebar' }),
  openOnPhone: openProjectChatOnPhone,
  leaveSession: () => {
    if (isMobile.value) void leaveProjectOnPhone();
    else if (!clearChatBehindProjects()) handleCreateSession();
  },
  pickFolder: pickProjectFolder,
  notifyWarning: (title) => pushWarning({ severity: 'warning', title }),
  modelName: (id) => modelDisplayName(id, models.value) ?? id,
  notifyError: (title, error, retry) => {
    const message = error instanceof Error ? error.message : undefined;
    if (retry === undefined) pushWarning({ severity: 'error', title, message });
    else toast({ tone: 'danger', title, message, actions: [{ label: t('projectDetails.retry'), onClick: ({ dismiss }) => { dismiss(); retry(); } }] });
  },
  locale,
  t: (key, params) => (params === undefined ? t(key) : t(key, params)),
});
provide(ProjectShellKey, projectShell);
provide(EditProjectRoleKey, (roleId) => void projectShell.editRole(roleId));
provide(ThreadApprovalCardKey, ApprovalCard);
const { projectId: activeProjectId, expandedThreadId, covering: projectPanelCovers } = projectShell;
const previewProjectFile = useProjectFilePreview({
  shell: projectShell,
  openFile: (request) => panel.openFilePreview(request),
  openMedia: (request) => onOpenMedia(request),
  notifyError: (error) => pushWarning({ severity: 'warning', title: t('filePreview.openFailed'), message: error instanceof Error ? error.message : undefined }),
  notifyMissing: () => pushWarning({ severity: 'warning', title: t('filePreview.openFailed'), message: t('filePreview.errors.notFound') }),
});
const expandedThreadRef = ref<InstanceType<typeof ProjectExpandedThread> | null>(null);
provide(MentionProjectFileKey, async (target) => {
  const insert = (): boolean =>
    insertProjectMention(target, {
      useThread: expandedThreadId.value !== undefined && mainView.value === 'chat' && activePluginPageKey.value === null,
      thread: expandedThreadRef.value,
      main: conversationPaneRef.value
        ? {
            insertPathMention: (path, kind) => conversationPaneRef.value!.insertComposerPathMention(path, kind),
            addFiles: (files) => conversationPaneRef.value!.addComposerFiles(files),
          }
        : null,
    });
  if (!insert()) {
    await nextTick();
    return insert();
  }
  return true;
});
const projectPanel = computed(() => activeProjectId.value === undefined ? undefined : {
  projectId: activeProjectId.value,
  changes: projectShell.changes.value,
  previewFile: previewProjectFile,
  openBrowserTab: openBrowserPage,
  ...(isMobile.value ? { stepBack: projectShell.stepBackOnPhone, pickFolder: pickProjectFolder } : {}),
  openSettings: (section?: string) => projectShell.openSettings(activeProjectId.value!, section as ProjectSettingsTab | undefined),
  quoteToThread: (threadId: string, payload: SelectionActionPayload, source: string) => {
    if (activeSessionId.value) queueThreadQuote(activeSessionId.value, threadId, { quote: payload.quote, ...(payload.action === 'comment' ? { comment: payload.comment } : {}), source });
    projectShell.openThread(threadId, undefined, true);
  },
});

function openBrowserPage(browserId: string): void {
  const page = panel.panelTabs.value.find((tab) => tab.type === 'browser' && (tab.payload as BrowserTabPayload).browserId === browserId);
  if (page !== undefined) panel.activateTab(page.id);
}

const { towerProjectsAvailable, towerProjectsRuledOut } = useHostProfile();
watch([mainView, towerProjectsRuledOut], ([view, ruledOut]) => {
  if (view === 'projects' && ruledOut) mainView.value = 'chat';
}, { immediate: true });

if (isMobile.value) {
  watch(mainView, (view) => { if (view === 'projects') mainView.value = 'chat'; }, { immediate: true, flush: 'sync' });
  runWhenInitialized(initialized, () => {
    void projectActions().loadProjects({ background: true }).catch(() => undefined);
  });
}

usePhoneSteps({
  active: isMobile,
  sessionId: activeSessionId,
  place: computed(() => {
    if (activeProjectId.value === undefined) return undefined;
    const tab = panel.panelVisible.value ? panel.activeTab.value : null;
    if (tab === null) return {};
    const { threadId, detailsPath } = projectShell.pane.state.value;
    return {
      tab: tab.id,
      ...(tab.type === 'project-threads' && threadId !== undefined ? { threadId } : {}),
      ...(tab.type === 'project-details' && detailsPath !== undefined ? { details: detailsPath } : {}),
    };
  }),
  restore: ({ tab, threadId, details }) => {
    if (tab === undefined || !panel.panelTabs.value.some((item) => item.id === tab)) {
      projectShell.closePanel();
      return;
    }
    const pane = projectShell.pane.state.value;
    if (tab === 'project-threads') pane.threadId = threadId;
    if (tab === 'project-details') pane.detailsPath = details as typeof pane.detailsPath;
    panel.activateTab(tab);
  },
});

async function openProjectChatOnPhone(sessionId: string, keepPanel: boolean): Promise<void> {
  await phoneStepsSettled();
  const fromList = mainViewFromLocation({ pathname: stripRcDevicePrefix(window.location.pathname) }) === 'projects';
  handleSelectSession({ sessionId, source: 'sidebar' });
  await nextTick();
  if (activeSessionId.value !== sessionId) return;
  if (!keepPanel) projectShell.closePanel();
  mobileAppShellRef.value?.openTowerChat(sessionId);
  if (fromList) phoneArrivedFromList();
}

async function leaveProjectOnPhone(): Promise<void> {
  await phoneLeaveToList();
  leaveProjectChat();
  mobileAppShellRef.value?.showTower();
}

async function pickProjectFolder(): Promise<string | undefined> {
  return (await pickMoreWorkspaceDirs(t('workspace.pickTitle')))[0];
}

const sessionInfoAvailableTabs = computed(() => panelLauncherItems({
  diff: Boolean(activeSessionId.value),
  files: Boolean(activeWorkspaceId.value),
  browser: canOpenBrowserTab.value,
  term: canOpenTermTab.value,
  btw: Boolean(activeSessionId.value) && !activeProjectId.value,
}, t));
const localPagesCapability = createLocalPagesCapability(() => getLocalFileBrowserBridge()?.browserLocalPagesAllowed() ?? Promise.resolve(false));
const localHtmlOpener = createLocalHtmlOpener({
  bridge: getLocalFileBrowserBridge(),
  enabled: () => canOpenBrowserTab.value && isLocalWorkspace.value,
  context: () => ({ sessionId: activeSessionId.value, workspaceId: activeWorkspaceId.value }),
  draftPromotion: getDraftPromotion,
  interactionVersion: () => panel.panelInteractionVersion.value,
  openTab: (browserId) => {
    closeDockWorkPanel();
    panel.openTab('browser', { browserId } satisfies BrowserTabPayload);
  },
  sessionDestroyed: (sessionId) => panel.isSessionDestroyed(sessionId),
  addToSession: (sessionId, browserId) => { panel.addSessionBrowserTab(sessionId, { browserId }); },
  discard: (browserId) => getNativeBrowserBridge()?.browserClose(browserId),
});

function openFileTarget(request: FilePreviewRequest): void {
  openFileOrLocalHtml(request, localHtmlOpener, status.value.cwd, (target) => panel.openFilePreview(target));
}

function openTermTab(): Promise<void> | void {
  if (!canOpenTermTab.value) return;
  if (!panel.panelVisible.value) panel.showPanel();
  const sessionAtCall = activeSessionId.value;
  const workspaceAtCall = activeWorkspaceId.value;
  const interactionAtCall = panel.panelInteractionVersion.value;
  const isSpawnContextCurrent = (): boolean => {
    const promotion = getDraftPromotion();
    if (
      !sessionAtCall &&
      promotion !== null &&
      promotion.sessionId === activeSessionId.value &&
      promotion.workspaceId === workspaceAtCall
    ) {
      return true;
    }
    return (
      activeSessionId.value === sessionAtCall &&
      (Boolean(sessionAtCall) ||
        Boolean(activeSessionId.value) ||
        activeWorkspaceId.value === workspaceAtCall)
    );
  };
  return terminalStore
    .newPanelTab(terminalCwd.value ?? undefined, undefined, { stillValid: isSpawnContextCurrent })
    .then(({ tab: pty, error: spawnError }) => {
      if (!isSpawnContextCurrent()) {
        if (pty !== null) terminalStore.closePanelTab(pty.id);
        return;
      }
      const stillWaiting = panel.panelInteractionVersion.value === interactionAtCall;
      const payload: TermTabPayload | null =
        pty !== null
          ? { ptyId: pty.id, title: pty.shell, cwd: pty.cwd }
          : spawnError !== null
            ? { error: spawnError }
            : null;
      if (payload !== null) {
        if (stillWaiting) panel.openTab('term', payload);
        else panel.addTabInBackground('term', payload);
      }
    });
}

const restoringTermTab = ref<string | null>(null);
watch(
  [panel.panelTabs, terminalStore.bucketsWithTabs, () => sessionLoading.value, restoringTermTab],
  () => {
    if (!terminalStore.available || sessionLoading.value || restoringTermTab.value !== null) return;
    for (const tab of panel.panelTabs.value) {
      if (tab.type !== 'term') continue;
      const payload = (tab.payload ?? {}) as TermTabPayload;
      if (payload.error || (payload.ptyId && terminalStore.panelTabOf(payload.ptyId))) continue;
      const sessionId = activeSessionId.value;
      const workspaceId = activeWorkspaceId.value;
      const stillValid = (): boolean => activeSessionId.value === sessionId &&
        activeWorkspaceId.value === workspaceId && panel.panelTabs.value.some(item => item.id === tab.id);
      restoringTermTab.value = tab.id;
      void terminalStore.newPanelTab(payload.cwd ?? terminalCwd.value ?? undefined, undefined, { stillValid })
        .then(({ tab: terminal, error }) => {
          if (!stillValid()) {
            if (terminal) terminalStore.closePanelTab(terminal.id);
            return;
          }
          panel.updateTabPayload(tab.id, terminal
            ? { ptyId: terminal.id, title: terminal.shell, cwd: terminal.cwd }
            : { ...payload, ptyId: undefined, error: error ?? t('panel.terminalRestoreFailed') });
        }).finally(() => { restoringTermTab.value = null; });
      break;
    }
  }, { immediate: true },
);

function moveTerminalToPanel(id: string, index: number): void {
  const terminal = terminalStore.moveTabToPanel(id);
  if (terminal === null) return;
  const tab = panel.openTab('term', { ptyId: terminal.id, title: terminal.shell, cwd: terminal.cwd } satisfies TermTabPayload);
  panel.moveTab(tab.id, index);
}

function closeDockWorkPanel(): void {
  conversationPaneRef.value?.closeDockPanel();
}
function toggleRightPanel(): void {
  track('session_menu_action', { action: 'togglePanel' });
  if (!panel.panelVisible.value) panel.showPanel();
  else if (activeProjectId.value !== undefined) projectShell.closePanel();
  else panel.hidePanel();
}

const rightPanelToggleLabel = computed(() => projectPanelCovers.value ? t('projects.pane.back') : (panel.panelVisible.value ? t('panel.hide') : t('panel.openPanel')));
const rightPanelTooltip = computed(() => shortcutTooltip(browserOutOfView.value ? `${t('browser.controlOutOfView')} · ${rightPanelToggleLabel.value}` : rightPanelToggleLabel.value, 'toggleRightPanel'));

const sidebarToggleLabel = computed(() => (sidebarCollapsed.value ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')));
const sidebarToggleTooltip = computed(() => shortcutTooltip(sidebarToggleLabel.value, 'toggleSidebar'));
const newChatTooltip = computed(() => shortcutTooltip(t('sidebar.newChat'), 'newSession'));

provide(panelApiKey, {
  openFile: (req) => {
    closeDockWorkPanel();
    panel.openFilePreview(req);
  },
  openAgent: (id, cwd) => {
    closeDockWorkPanel();
    panel.openAgentPanel(id, cwd);
  },
  openTurnDiff: (payload) => {
    closeDockWorkPanel();
    panel.openTurnDiff(payload);
  },
  openCompaction: (target) => {
    closeDockWorkPanel();
    panel.openCompactionPanel(target);
  },
  isCompactionOpen: (turnId) => panel.isCompactionPanelOpen(turnId),
  openDiff: (options) => {
    closeDockWorkPanel();
    panel.openDiffDetail(options?.agentId === undefined ? useWorkspaceViews().activePanelRoots.value.root : options.root, options);
  },
  openBtw: () => {
    closeDockWorkPanel();
    void openBtwFromPanel();
  },
  openTerm: () => {
    closeDockWorkPanel();
    openTermTab();
  },
  openPluginPanel: (payload) => {
    if (sessionShellStore().mainView !== 'chat') {
      sessionShellStore().mainView = 'chat';
    }
    closeDockWorkPanel();
    panel.openPluginPanel(payload);
  },
  isVisible: () => panel.panelVisible.value,
  isExpanded: () => panel.panelExpanded.value,
  activeTabType: () => panel.activeTab.value?.type ?? null,
  activeTabPurePreview: () => {
    const active = panel.activeTab.value;
    if (active?.type !== 'file') return false;
    const payload = active.payload as FileTabPayload;
    if (typeof payload.content === 'string') return false;
    const mime = filePreview.previewFile.value?.mime ?? '';
    return isPurePreviewFile(payload.path, mime);
  },
  pfcHost: () => panelTabsRef.value?.pfcHostEl ?? null,
  togglePanel: () => {
    if (panel.panelVisible.value) {
      panel.hidePanel();
    } else {
      panel.showPanel();
    }
  },
} satisfies PanelApi);

watch(
  () => mainView.value,
  (view) => {
    if (view !== 'chat') {
      closePluginPage({ syncUrl: false });
      panel.leaveChatView();
    }
  },
);

const activePluginHostView = computed<{
  pluginId: string;
  viewKind: UiPluginHostViewKind;
  viewId: string;
} | null>(() => {
  if (mainView.value === 'extensions' && activePluginPageKey.value === null) {
    return (
      extensionsMarketplaceHostView.value ??
      extensionsViewRef.value?.activeMarketplaceHostView ??
      null
    );
  }
  if (
    panel.panelVisible.value &&
    (mainView.value === 'chat' || activePluginPageKey.value !== null)
  ) {
    const tab = panel.activeTab.value;
    if (tab && tab.type === 'plugin' && tab.payload !== undefined) {
      const payload = tab.payload as PluginTabPayload;
      const key = `${payload.pluginId}:${payload.panelId}`;
      const panelEntry = registeredPluginPanels.value.find((entry) => entry.key === key);
      if (panelEntry?.usesHostFrame) {
        return { pluginId: panelEntry.pluginId, viewKind: 'panel', viewId: panelEntry.id };
      }
    }
  }
  if (activePluginPageKey.value !== null) {
    const page = registeredPluginPages.value.find(
      (entry) => entry.key === activePluginPageKey.value,
    );
    if (page?.usesHostFrame && page.frameSrc === undefined) {
      return { pluginId: page.pluginId, viewKind: 'page', viewId: page.id };
    }
  }
  return null;
});

onMounted(() => {
  const media =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
  const onThemeChange = (ev: MediaQueryListEvent): void => {
    systemPrefersDark.value = ev.matches;
  };
  media?.addEventListener('change', onThemeChange);
  const focusChatForPluginSession = async (targetSessionId?: string): Promise<void> => {
    if (targetSessionId && targetSessionId !== activeSessionId.value) {
      closePluginPage({ syncUrl: false });
      sessionShellStore().mainView = 'chat';
      await selectSession(targetSessionId);
    } else {
      closePluginPage();
      sessionShellStore().mainView = 'chat';
    }
    await nextTick();
  };
  const stopHost = startUiPluginHost({
    enabled: () => experimentalFlags.value['ui_plugins'] === true,
    theme: () => resolvedPluginTheme.value,
    locale: () => locale.value,
    delegates: {
      fillDraft: async ({ text, mode }) => {
        closePluginPage();
        sessionShellStore().mainView = 'chat';
        await nextTick();
        if (conversationPaneRef.value?.fillComposerDraft(text, mode) !== true) {
          await nextTick();
          conversationPaneRef.value?.fillComposerDraft(text, mode);
        }
        await nextTick();
        conversationPaneRef.value?.focusComposer();
      },
      addComposerAttachments: async ({ files, sessionId }) => {
        await focusChatForPluginSession(sessionId);
        if (conversationPaneRef.value?.addComposerFiles(files) !== true) {
          await nextTick();
          conversationPaneRef.value?.addComposerFiles(files);
        }
        await nextTick();
        conversationPaneRef.value?.focusComposer();
      },
      sendPrompt: async ({ text, sessionId }) => {
        await focusChatForPluginSession(sessionId);
        const prompt = createPromptEnvelope({ text, attachments: [] });
        if (!activeSessionId.value && activeWorkspaceId.value) {
          const started = await startSessionAndSendPrompt(activeWorkspaceId.value, prompt);
          return { status: started.promptRejected ? 'rejected' : 'sent' };
        }
        const outcome = await sendPrompt(prompt, undefined, { recoverConflicts: true });
        return { status: outcome };
      },
      steerPrompt: async ({ text, sessionId }) => {
        const prompt = createPromptEnvelope({ text, attachments: [] });
        await steerPrompt(prompt, undefined, sessionId);
      },
      selectSession: async (sessionId) => {
        closePluginPage({ syncUrl: false });
        sessionShellStore().mainView = 'chat';
        await selectSession(sessionId);
        await nextTick();
      },
      openPluginPanel: (entry) => {
        if (sessionShellStore().mainView !== 'chat') {
          sessionShellStore().mainView = 'chat';
        }
        closeDockWorkPanel();
        panel.openPluginPanel({
          pluginId: entry.pluginId,
          panelId: entry.id,
          title: entry.title,
          icon: entry.icon,
          expandable: entry.expandable,
        });
      },
      closePluginPanels: (pluginId, panelId) => {
        panel.closePluginPanels(pluginId, panelId);
      },
      openPluginDetails: (pluginId) => {
        openPluginSettings(pluginId);
      },
    },
  });
  onUnmounted(() => {
    media?.removeEventListener('change', onThemeChange);
    stopHost();
    stopUiPluginHost();
  });
});

const {
  mediaLightbox,
  mediaLightboxImg,
  mediaLightboxImages,
  mediaLightboxIndex,
  onOpenMedia,
  closeMediaLightbox,
  onAttachmentOpen,
  resolveAttachmentPreviewUrl,
} = useMediaLightbox();

const pastedTextStats = usePastedTextStats();

onMounted(() => {
  const stop = startMentionTooltip({
    resolveSkill: (name, path) => skills.value.find((s) => s.name === name && (path === undefined || s.path === path)) ?? null,
    openPath: (target) => void panel.openFilePreview(target),
    openAttachment: (target) => onAttachmentOpen(target),
    openSkillLabel: () => t('mention.openSkill'),
    copyPathLabel: () => t('mention.copyPath'),
    copyQuoteLabel: () => t('selection.copyQuote'),
    viewPastedTextLabel: () => t('composer.viewPastedText'),
    openPastedText: openPastedTextDialog,
    mountLinkCard,
    pastedTextStats,
    copyCommentLabel: () => t('selection.copyComment'),
    quoteBlockLabel: () => t('selection.quoteLabel'),
    commentBlockLabel: () => t('selection.comment'),
    attachmentErrorLabel: (error) =>
      error === 'upload-failed'
        ? t('mention.attachmentUploadFailed')
        : error === 'upload-interrupted'
          ? t('mention.attachmentUploadInterrupted')
          : undefined,
    resolveAttachmentPreviewUrl,
    mediaFullscreenLabel: () => t('mention.viewFullscreen'),
    mediaPreviewStateLabel: (state) =>
      state === 'loading'
        ? t('mention.mediaPreviewLoading')
        : state === 'uploading'
          ? t('mention.mediaPreviewUploading')
          : t('mention.mediaPreviewUnavailable'),
    mediaUploadStateLabel: (kind) =>
      kind === 'uploading'
        ? t('mention.stateUploading')
        : kind === 'uploaded'
          ? t('mention.stateUploaded')
          : t('mention.stateUploadFailed'),
    probePath: (path, kind) => probeWorkspacePath(path, kind),
    skillsLoaded: () => skillsLoaded.value,
    probeScope: () => activeSessionId.value || activeWorkspaceId.value,
  });
  onUnmounted(stop);
});

const TERMINAL_HEIGHT_KEY = 'kimi-web.terminal-panel-height';
const TERMINAL_DEFAULT_HEIGHT = 260;
const TERMINAL_MIN = 120;
const viewportHeight = ref(window.innerHeight);
const terminalMax = computed(() => Math.max(TERMINAL_MIN, Math.round(viewportHeight.value * 0.6)));
const terminalHeight = ref(TERMINAL_DEFAULT_HEIGHT);
const terminalDragging = ref(false);
const terminalPanelEl = ref<HTMLElement | null>(null);
function applyTerminalHeightLive(height: number): void {
  terminalPanelEl.value?.style.setProperty('--terminal-h', `${height}px`);
}
watch(
  [terminalPanelEl, terminalHeight],
  ([el, h]) => el?.style.setProperty('--terminal-h', `${h}px`),
  { immediate: true },
);
function onTerminalWindowResize(): void {
  viewportHeight.value = window.innerHeight;
  const clamped = Math.min(terminalMax.value, terminalHeight.value);
  if (clamped !== terminalHeight.value) {
    terminalHeight.value = clamped;
  }
}

const conversationPaneRef = ref<InstanceType<typeof ConversationPane> | null>(null);
const panelTabsRef = ref<InstanceType<typeof PanelTabs> | null>(null);

const layoutMotion = useLayoutMotion({
  mobile: isMobile,
  sidebarCollapsed,
  panelVisible: panel.panelVisible,
  panelExpanded: panel.panelExpanded,
  panelMotion: panel.panelMotion,
  terminalContext: terminalStore.currentKey,
  terminalOpen: terminalVisible,
  sidebarElement: () => sidebarRef.value?.$el as Element | undefined,
  panelElement: () => panelTabsRef.value?.rootEl,
  terminalElement: () => terminalPanelEl.value,
});

function openSessionInfoTab(type: PanelLauncherType): void {
  void panelTabsRef.value?.openLauncherTab(type);
}

function armSideChatFocus(): { acted: () => boolean; focusWhenReady: () => void } {
  let userActed = false;
  const onUserAction = (e: Event): void => {
    if (e instanceof KeyboardEvent && e.repeat) return;
    userActed = true;
    panel.bumpInteractionVersion();
  };
  document.addEventListener('pointerdown', onUserAction, true);
  document.addEventListener('keydown', onUserAction, true);
  window.addEventListener('blur', onUserAction);
  document.addEventListener('visibilitychange', onUserAction);
  return {
    acted: () => userActed,
    focusWhenReady: () => {
      void nextTick(() => {
        document.removeEventListener('pointerdown', onUserAction, true);
        document.removeEventListener('keydown', onUserAction, true);
        window.removeEventListener('blur', onUserAction);
        document.removeEventListener('visibilitychange', onUserAction);
        if (userActed) return;
        if (!document.hasFocus()) return;
        if (isMobile.value) return;
        if (anyOverlayOpen.value) return;
        panelTabsRef.value?.focusSideChatInput();
      });
    },
  };
}

const mobileGoalActive = computed(() => {
  const s = goal.value?.status;
  return s === 'active' || s === 'paused' || s === 'blocked';
});
function onMobileFocusGoal(): void {
  showMobileSettings.value = false;
  conversationPaneRef.value?.focusGoal();
}

const {
  showOnboarding,
  showMobileSettings,
  showLogin,
  showAddWorkspace,
  showSettings,
  authRequired,
  showServerAuth,
  settingsInitialTab,
  mobileSettingsInitialTab,
  settingsHighlightKey,
  configSaving,
  addWorkspaceError,
  pendingWorkspaceSubmit,
  anyOverlayOpen: interruptiveOverlayOpen,
  completeOnboarding,
  handleWizardAddProvider,
  openModelPicker,
  openLogin,
  openProviderSettings,
  openHostSettings,
  dropPendingWorkspaceSubmit,
  handleCloseAddWorkspace,
} = useAppDialogs({
  restorePendingComposer: (pending, sessionId) => {
    sendDrafts.restoreAtOrigin(sessionId, {
      text: pending.prompt.text,
      attachments: pending.prompt.attachments,
      restoreText: pending.restoreText,
      restoreEntries: pending.restoreEntries,
      snapshot: pending.prompt.snapshot,
    });
  },
  beforePendingPromptSend: (pending) => {
    sendDrafts.clearAfterDispatch(pending.prompt.snapshot);
  },
  onWorkspaceAdded: () => {
    track('workspace_added', { workspace_count: workspacesView.value.length });
    terminalStore.destroySession(terminalBucketKey('', null));
  },
  openQuickModelMenu: (targetSid?: string) => conversationPaneRef.value?.openModelMenu(targetSid),
});

const cliSessionImportNotice = useCliSessionImportNotice({
  onEvent: (event) => {
    if (event === 'shown') track('cli_session_import_notice_shown', {});
    else track('cli_session_import_notice_action', { action: event });
  },
});

function cliImportCountBucket(n: number): '0' | '1-3' | '4-10' | '11-30' | '31+' {
  if (n <= 0) return '0';
  if (n <= 3) return '1-3';
  if (n <= 10) return '4-10';
  if (n <= 30) return '11-30';
  return '31+';
}

function onCliSessionImportTrack(event: 'opened' | 'completed', payload: CliSessionImportDialogTrack): void {
  if (event === 'opened') {
    track('cli_session_import_dialog_opened', {
      source: 'sidebar_menu',
      candidate_count_bucket: cliImportCountBucket(payload.candidateCount),
    });
    return;
  }
  track('cli_session_import_completed', {
    selected_count_bucket: cliImportCountBucket(payload.selectedCount ?? 0),
    succeeded_count_bucket: cliImportCountBucket(payload.succeeded ?? 0),
    failed_count_bucket: cliImportCountBucket(payload.failed ?? 0),
  });
}

const offQuitConfirm = useQuitConfirm({
  confirm,
  confirmWithCheckbox,
  cancelCurrent: () => settleConfirm(false),
  isBusy: () => confirmBusy.value,
  isBlockingOverlayOpen: () => (!isPluginDebugMode && showOnboarding.value) || showLogin.value || showServerAuth.value,
  t: (key, params) => (params === undefined ? t(key) : t(key, params)),
});
onUnmounted(offQuitConfirm);

const {
  settingsBrowserSection,
  settingsShortcutAction,
  settingsTab,
  settingsHighlight,
  openSettingsAt,
  openBrowserSettings,
  openBrowserUrlFromSettings,
  closeSettings,
  toggleSettings,
  setColorSchemeFromSettings,
  setFontScaleFromSettings,
  handleUpdateConfig,
} = useSettingsNavigation({
  confirmDiscard: () => settingsDialogRef.value?.confirmDiscard(),
  openBrowserUrl: (url) => panelTabsRef.value?.openBrowserUrl(url),
});

const forcedUpgradeVisible = ref(false);
const forcedUpgradeDialogRef = ref<InstanceType<typeof ForcedUpgradeDialog> | null>(null);
const {
  desktopFeedback,
  globalFeedbackTarget,
  supportsReplyFeedback,
  supportsSessionUpload,
  openGlobalFeedback,
  closeGlobalFeedback,
  closeReplyPopoverOnNavigation,
} = useGlobalFeedback();
const {
  refreshUpgradeRegion,
  confirmLogout,
  handleWizardLoginSuccess,
  localLogin,
  loginFlow,
  loginDialogOpen,
  hostLoginId,
  hostLoginTitle,
  onLoginSuccess,
  closeLoginDialog,
} = useAppLogin({ t, onHostLogin: (hostId) => desktopFeedback.clearHostAccount(hostId) });
const {
  workspaceDialog,
  workspaceDialogBusy,
  remoteHosts,
  folderPickerRequest,
  pickRemoteWorkspaceDirs,
  completeWorkspaceFolderPicker,
  cancelWorkspaceFolderPicker,
  requestWorkspaceDialog,
  openWorkspaceEditor,
  importProjectConfigDirs,
  pickMoreWorkspaceDirs,
  closeWorkspaceDialog,
  onWorkspaceDialogSubmit,
  handleAddWorkspace,
  handleDropWorkspacePaths,
  openWorkspaceByRoot,
  confirmDeleteWorkspace,
  mobileAddWorkspaceError,
  handleMobileAddWorkspaces,
} = useWorkspaceDialogs({ terminal: terminalStore, focusComposerAfterDraft, t });
const internalPage = useInternalPageNavigation({
  composer: () => conversationPaneRef.value,
  createSession: handleCreateSession,
  openSettingsAt,
});

const currentAccount = useAccount();
const announcement = useDesktopAnnouncement({
  enabled: desktopBridge && !isPluginDebugMode,
  clientVersion: typeof __KIMI_CLIENT_VERSION__ === 'string' ? __KIMI_CLIENT_VERSION__ : '',
  openExternal: (url) => window.open(url, '_blank', 'noopener'),
  openInternalPage: internalPage.open,
  inBusinessWorkspace: async () => {
    await currentAccount.whenSettled();
    return currentAccount.inBusinessWorkspace.value;
  },
});
useStartupPopup({
  ready: computed(() => !isPluginDebugMode && initialized.value && uiPreferencesSynced.value && authChecked.value),
  onboarding: showOnboarding,
  candidates: [
    {
      kind: 'forced-upgrade',
      evaluate: async () => (await forcedUpgradeDialogRef.value?.evaluate()) === true,
      show: () => forcedUpgradeDialogRef.value?.prompt(),
      showDuringOnboarding: true,
    },
    { kind: 'desktop-announcement', evaluate: announcement.evaluate, show: announcement.show },
    { kind: 'cli-session-import-notice', evaluate: cliSessionImportNotice.evaluate, show: cliSessionImportNotice.show },
  ],
});

const anyOverlayOpen = computed<boolean>(
  () => interruptiveOverlayOpen.value || isConfirmOpen.value || forcedUpgradeVisible.value ||
    globalFeedbackTarget.value !== null || announcement.current.value !== null,
);
usePanelExpandedEscape({
  isMobile,
  anyOverlayOpen,
  composerPopupOpen: () => conversationPaneRef.value?.composerPopupOpen() === true,
  panel,
});
closeReplyPopoverOnNavigation(anyOverlayOpen);
const selectionContextMenuBridge = (window as { kimiDesktop?: { showSelectionContextMenu?: (selectionText: string) => void } }).kimiDesktop;
if (selectionContextMenuBridge?.showSelectionContextMenu !== undefined) {
  provide(SelectionContextMenuKey, (selectionText) => selectionContextMenuBridge.showSelectionContextMenu?.(selectionText));
}
if (desktopBridge) {
  provide(
    SessionRatingKey,
    enableSessionRating({
      canPrompt: () =>
        !anyOverlayOpen.value && conversationPaneRef.value?.composerPopupOpen() !== true,
    }),
  );
}
const browserConfirmUsesNativeSurface = computed(
  () =>
    !isMobile.value &&
    canUseBrowserOverlayDialog() &&
    panel.panelVisible.value &&
    panel.activeTab.value?.type === 'browser',
);
watch(
  initialized,
  ready => setBrowserSeeThroughCovered(!ready),
  { immediate: true, flush: 'sync' },
);
onUnmounted(() => setBrowserSeeThroughCovered(false));
const browserOccluded = computed(() =>
  isBrowserHostModalOccluded({
    initialized: initialized.value,
    interruptiveOverlayOpen: interruptiveOverlayOpen.value,
    globalFeedbackOpen: globalFeedbackTarget.value !== null,
  }) || projectShell.dialogOpen.value,
);
const browserFloatingOccluded = computed(() =>
  isBrowserHostFloatingOccluded({
    inAppMenuOpen: inAppMenuOpen.value,
    inAppTooltipOpen: inAppTooltipOpen.value,
  }),
);

provide(OpenFileLinkKey, (target, open) => openFileOrLocalHtml(target, localHtmlOpener, status.value.cwd, open));
const openSessionFromMention = (sessionId: string): void => {
  void openSessionLink(sessionId, 'mention');
};
provide(OpenSessionLinkKey, () => (sessionMentions.value ? openSessionFromMention : undefined));
provide(OpenThreadLinkKey, () => {
  return activeProjectId.value === undefined ? undefined : projectShell.openThread;
});
provide(OpenPluginLinkKey, () => (rawUrl: string) => {
  dispatchPluginDeepLink(rawUrl);
});
provide(OpenLocalHtmlFileKey, localHtmlLinkHandler(localHtmlOpener, (target) => panel.openFilePreview(target), closeDockWorkPanel));
provide(OpenHtmlFileInPanelKey, () => {
  if (!canOpenBrowserTab.value) return undefined;
  localPagesCapability.probe();
  if (!localPagesCapability.allowed.value) return undefined;
  return (target) => {
    reportLocalHtmlOpenFailure(
      localHtmlOpener.open(target.path, target.urlSuffix),
      () => warningsStore().pushWarning({ severity: 'error', title: t('filePreview.openFailed') }),
    );
  };
});

provide(OpenSidebarBrowserUrlKey, () => {
  if (!canOpenBrowserTab.value) return undefined;
  return (url) => {
    void panelTabsRef.value?.openBrowserUrl(url);
  };
});

const { sessionAdminBatchRunning, runSessionAdminBatch } = useSessionAdminBatch();

const pendingQuoteInserts = ref<Array<{ quote: string; comment?: string; source?: string; sessionId: string | undefined }>>([]);
watch(
  () => [activeSessionId.value, conversationPaneRef.value?.hasInsertableComposer() ?? false] as const,
  ([sid, ready]) => {
    if (pendingQuoteInserts.value.length === 0) return;
    pendingQuoteInserts.value = sweepPendingQuotes(pendingQuoteInserts.value, sid, (item) => {
      if (!ready) return false;
      return conversationPaneRef.value?.insertComposerQuote(item.quote, item.comment, item.source) === true;
    });
  },
);

function handleQuoteAction(payload: SelectionActionPayload, quoteSource?: string): void {
  if (expandedThreadId.value !== undefined) projectShell.showChat();
  const comment = payload.action === 'comment' ? payload.comment : undefined;
  if (conversationPaneRef.value?.insertComposerQuote(payload.quote, comment, quoteSource) !== true) {
    pendingQuoteInserts.value = [
      ...pendingQuoteInserts.value,
      { quote: payload.quote, comment, source: quoteSource, sessionId: activeSessionId.value },
    ];
  }
}

const { captureScreenshot } = useScreenshotCapture({ composer: () => conversationPaneRef.value, t });

const previewPanelRootEl = computed(() => panelTabsRef.value?.rootEl ?? null);
const activeQuotePath = computed(() => {
  const active = panel.activeTab.value;
  if (active?.type === 'file') return (active.payload as FileTabPayload).path;
  if (active?.type === 'files') {
    const sid = activeSessionId.value;
    return sid ? (filesStore().filePreviewTargetOf(sid)?.path ?? undefined) : undefined;
  }
  if (active?.type === 'turn-diff') return (active.payload as TurnDiffTabPayload).change.path;
  return undefined;
});
const {
  selectionBubble: previewSelectionBubble,
  selectionKeyboard: previewSelectionKeyboard,
  onMouseup: onPreviewQuoteMouseup,
  onPointerdown: onPreviewQuotePointerdown,
  onBubbleClose: onPreviewQuoteBubbleClose,
  onBubbleAction: onPreviewQuoteBubbleAction,
} = useSelectionQuoteBubble({
  root: previewPanelRootEl,
  containerSelector: PANEL_QUOTE_CONTAINER,
  captureSource: (sel) => captureQuoteSource(sel, activeQuotePath.value ?? ''),
  onAction: (payload, source) => {
    handleQuoteAction(payload, source);
    if (isMobile.value) panel.hidePanel();
  },
});

watch(
  () => [panel.activeTabId.value, panel.panelVisible.value, panel.panelExpanded.value],
  () => {
    onPreviewQuoteBubbleClose();
  },
);

// `/tower` UI entries show only while the DAEMON reports the experimental
// flag on (GET /meta — the daemon already resolved its env/config into this;
// there is no client-side config fallback). Anything still attempted (typed
// command, stale row) fails the enable write server-side and toasts the
// daemon's own error.
const towerEnabled = computed(() => experimentalFlags.value['tower'] === true);

// Mobile settings sheet's tower toggle: the sheet hides the row while the
// flag is off, so this only forwards.
function onToggleTower(): void {
  void toggleTowerMode();
}

registerSendFlowHost({
  composer: () => conversationPaneRef.value,
  openLogin,
  openModelPicker: (sessionId) => void openModelPicker(sessionId),
  openProviderSettings,
  openWorkspaceDialog: () => requestWorkspaceDialog(),
  holdSubmitForWorkspace: (pending) => {
    pendingWorkspaceSubmit.value = pending;
  },
  dropHeldSubmit: dropPendingWorkspaceSubmit,
  openFeedback: () => openGlobalFeedback('command'),
  startNewSession: () => {
    setSessionIntent('slash_command');
    handleCreateSession();
  },
  toggleSideChat: toggleBtwPanel,
  armSideChatFocus,
  openSideChat: (prompt) => panel.openSideChatTab(prompt),
});
watchSendFailures();
watchLoginRejected();

function focusComposerAfterDraft(): void {
  void nextTick(() => {
    conversationPaneRef.value?.focusComposer();
  });
}

function openSettingsFromButton(): void {
  if (!showSettings.value) runAction('openSettings', 'button');
}

function handleCreateSession(): void {
  closePluginPage({ syncUrl: false });
  if (openNewSessionDraft()) focusComposerAfterDraft();
}

function handleCreateSessionInWorkspace(workspaceId: string): void {
  closePluginPage({ syncUrl: false });
  setSessionIntent('sidebar');
  if (openWorkspaceDraft(workspaceId, { entry: 'workspace' })) focusComposerAfterDraft();
}

function handleDraftWorkspaceSelect(workspaceId: string): void {
  closePluginPage({ syncUrl: false });
  if (openWorkspaceDraft(workspaceId)) focusComposerAfterDraft();
}

function handleSelectSession(selection: {
  sessionId: string;
  source: SessionCreatedSource;
}): void {
  closePluginPage({ syncUrl: false });
  void selectSession(selection.sessionId, { source: selection.source }).then(async () => {
    await nextTick();
    if (activeSessionId.value !== selection.sessionId || mainView.value !== 'chat') return;
    revealApprovalTab(selection.sessionId);
  });
}

const mobileChatVisible = ref(false);
watch(
  () => mainView.value === 'chat' && activePluginPageKey.value === null && expandedThreadId.value === undefined && !projectPanelCovers.value && (!isMobile.value || (mobileChatVisible.value && !panel.panelVisible.value)),
  (onScreen) => { sessionShellStore().mainChatOnScreen = onScreen; },
  { immediate: true, flush: 'sync' },
);
const mobileAppShellRef = ref<InstanceType<typeof MobileAppShell> | null>(null);

function handleMobileSelectSession(sessionId: string): void {
  handleSelectSession({ sessionId, source: 'sidebar' });
}

function handleMobileNewSession(): void {
  runAction('newSession', 'button');
}

function openPr(url: string): void {
  if (!url) return;
  window.open(url, '_blank', 'noopener');
}
</script>

<template>
  <div class="app-shell" :data-ui-preferences="uiPreferencesSynced ? 'synced' : 'syncing'">
    <ServerAuthDialog v-if="showServerAuth" />
    <PluginDebugBanner
      v-if="pluginDebugId !== null"
      :plugin-id="pluginDebugId"
      @open-settings="openPluginSettings($event)"
    />
    <div
      class="app"
      :class="{
        mobile: isMobile,
        'sidebar-collapsed': sidebarCollapsed && !isMobile,
        'history-nav': desktopBridge && sessionMentions && !isMobile,
        'macos-desktop': isMacosDesktop,
        'windows-desktop': isWindowsDesktop,
        'custom-titlebar': hasCustomTitleBar,
        vibrancy: isMacosDesktop && vibrancy,
        fullscreen: isFullscreen,
        'panel-expanded': panel.panelExpanded.value || projectPanelCovers,
        'project-session': activeProjectId !== undefined,
        'right-panel-open': panel.panelVisible.value,
        'layout-moving': layoutMotion.layoutMoving.value,
      }"
      :inert="showOnboarding && !isPluginDebugMode"
      @transitionend="layoutMotion.onTransitionEnd"
    >
    <CustomTitleBar
      v-if="hasCustomTitleBar"
      :fullscreen="isFullscreen"
      :sidebar-collapsed="sidebarCollapsed"
      @toggle-sidebar="runAction('toggleSidebar', 'button')"
      @navigate="navigateHistory"
    />
    <template v-if="!isMobile">
      <Sidebar
        ref="sidebarRef"
        :collapsed="sidebarCollapsed"
        :dragging="sidebarDragging"
        :moving="layoutMotion.layoutMoving.value"
        :col-width="sideWidth"
        @select="handleSelectSession($event)"
        @create="runAction('newSession', 'button')"
        @open-project="void projectShell.openProject($event)"
        @new-project="projectShell.newProjectOpen.value = true"
        @project-settings="projectShell.openSettings($event)"
        @rename-project="(id, name) => void projectShell.renameProject(id, name)"
        @archive-project="void projectShell.archiveProject($event)"
        @delete-project="projectShell.deletingId.value = $event"
        @create-in-workspace="handleCreateSessionInWorkspace($event)"
        @add-workspace="requestWorkspaceDialog()"
        @edit-workspace="openWorkspaceEditor($event)"
        @add-workspace-paths="void handleDropWorkspacePaths($event)"
        @generate-title="(id, done) => void regenerateSessionTitle(id).then(done)"
        @delete-workspace="confirmDeleteWorkspace($event)"
        @open-settings="openSettingsFromButton"
        @open-feedback="openGlobalFeedback('user_menu')"
        @login="openLogin"
        @collapse="runAction('toggleSidebar', 'button')"
        @navigate="navigateHistory"
      />
      <ResizeHandle
        v-show="!sidebarCollapsed"
        class="side-handle"
        :storage-key="SIDEBAR_WIDTH_KEY"
        :default-width="SIDEBAR_DEFAULT"
        :min="SIDEBAR_MIN"
        :max="sidebarMax"
        @update:width="sessionColWidth = $event"
        @update:dragging="sidebarDragging = $event"
      />
    </template>

    <MobileAppShell
      v-else
      ref="mobileAppShellRef"
      :groups="mobileWorkspaceGroups"
      :flat-sessions="flatSessions"
      :pinned-sessions="pinnedSessions"
      :pinned-entries="pinnedEntries"
      :flat-has-more="flatSessionsHasMore"
      :flat-loading-more="flatSessionsLoadingMore"
      :active-workspace-id="activeWorkspaceId"
      :active-id="activeSessionId"
      :main-view="mainView"
      :pinned-ids="pinnedSessionIds"
      :status="status"
      :session-title="activeSessionTitle"
      :workspace-name="visibleWorkspace?.name ?? ''"
      :user-avatar="managedUserInfo?.avatar ?? ''"
      :add-project-error="mobileAddWorkspaceError"
      :allow-fork-and-side-chat="!Boolean(activeProjectId)"
      :allow-pin="activeSessionPinnable"
      :add-workspaces="handleMobileAddWorkspaces"
      :browse-fs="(path, signal) => browseFs(path, signal)"
      :search-fs="(root, query, signal) => searchFs(root, query, signal)"
      :get-fs-home="getFsHome"
      :mkdir-fs="mkdirFs"
      @update:chat-visible="mobileChatVisible = $event"
      @select-session="handleMobileSelectSession"
      @new-session="handleMobileNewSession"
      @create-in-workspace="handleCreateSessionInWorkspace"
      @rename-session="(id, title) => renameSession(id, title)"
      @archive-session="(id) => void archiveSessionWithToast(id)"
      @delete-session="(id) => void deleteSessionWithToast(id)"
      @delete-workspace="(id) => void confirmDeleteWorkspace(id)"
      @rename-workspace="(id, name) => void saveWorkspace({ id, name })"
      @load-more="(id) => void loadMoreSessions(id)"
      @ensure-flat-sessions="void ensureFlatSessions()"
      @load-more-flat-sessions="void loadMoreFlatSessions()"
      @open-settings="showMobileSettings = true"
      @set-permission="setPermission($event)"
      @toggle-pin="togglePinFromHeader($event)"
      @toggle-pin-workspace="togglePinWorkspace"
      @toggle-unread="toggleSessionUnread"
      @fork="!activeProjectId && void forkSession()"
      @open-side-chat="toggleBtwPanel"
      @new-tower-project="projectShell.newProjectOpen.value = true"
    >
      <template #tower="{ active }">
        <TowerProjectsView
          v-if="towerProjectsAvailable"
          embedded
          :active="active"
          @open="void projectShell.openProject($event)"
          @new="projectShell.newProjectOpen.value = true"
          @settings="projectShell.openSettings($event)"
          @rename="(id, name) => void projectShell.renameProject(id, name)"
          @archive="void projectShell.archiveProject($event)"
          @restore="void projectShell.restoreProject($event)"
          @locate="void projectShell.locateProject($event)"
          @delete="projectShell.deletingId.value = $event"
        />
      </template>
    </MobileAppShell>

    <ConversationPane
      ref="conversationPaneRef"
      v-show="mainView === 'chat' && activePluginPageKey === null && expandedThreadId === undefined && (!isMobile || mobileChatVisible)"
      :covered="expandedThreadId !== undefined"
      :mobile="isMobile"
      :right-panel-open="panel.panelVisible.value"
      :conversation-width="panel.conversationWidth.value"
      :layout-moving="layoutMotion.layoutMoving.value"
      :main-view="mainView"
      :session-id="activeSessionId"
      :supports-reply-feedback="supportsReplyFeedback"
      :status="status"
      :plan-mode="planMode"
      :pending-question-actions="pendingQuestionActions"
      :pending-approval-actions="pendingApprovalActions"
      :queued="queued"
      :working="working"
      :loading-more-error="loadMoreMessagesError"
      :panel-tabs="panel.panelTabs.value"
      :available-tabs="sessionInfoAvailableTabs"
      @select-workspace="handleDraftWorkspaceSelect($event)"
      @add-workspace="isMobile ? mobileAppShellRef?.openAddProject() : requestWorkspaceDialog()"
      @open-pr="openPr"
      @open-diff="panel.openDiffDetail"
      @activate-tab="panel.activateTab"
      @open-tab="openSessionInfoTab"
      @show-tabs="panel.showPanel"
      @toggle-pin="togglePinFromHeader"
      @open-media="onOpenMedia"
      @quote-action="handleQuoteAction"
      @screenshot="captureScreenshot"
    />

    <!-- Session admin page (/admin/sessions): a full-pane main view switched
         with ConversationPane via v-show so the chat keeps its state. -->
    <SessionAdminView
      v-show="mainView === 'sessionAdmin' && activePluginPageKey === null"
      :batch-running="sessionAdminBatchRunning"
      @archive-sessions="(ids) => void runSessionAdminBatch('archive', ids)"
      @restore-sessions="(ids) => void runSessionAdminBatch('restore', ids)"
    />

    <ProjectExpandedThread
      v-if="expandedThreadId !== undefined && mainView === 'chat' && activePluginPageKey === null"
      ref="expandedThreadRef"
      @open-media="onOpenMedia"
      @open-file="openFileTarget({ path: $event })"
      @open-browser-tab="openBrowserPage"
    />

    <PluginPageView
      v-show="activePluginPageKey !== null"
      ref="pluginPageViewRef"
      @close="closePluginPage()"
    />

    <ExtensionsView
      v-show="mainView === 'extensions' && activePluginPageKey === null"
      ref="extensionsViewRef"
      :active="mainView === 'extensions'"
      @marketplace-slot-change="extensionsMarketplaceSlotEl = $event"
      @marketplace-host-view-change="extensionsMarketplaceHostView = $event"
    />

    <TowerProjectsView
      v-if="!isMobile && towerProjectsAvailable"
      v-show="mainView === 'projects' && activePluginPageKey === null"
      :active="mainView === 'projects'"
      @open="void projectShell.openProject($event)"
      @new="projectShell.newProjectOpen.value = true"
      @settings="projectShell.openSettings($event)"
      @rename="(id, name) => void projectShell.renameProject(id, name)"
      @archive="void projectShell.archiveProject($event)"
      @restore="void projectShell.restoreProject($event)"
      @locate="void projectShell.locateProject($event)"
      @delete="projectShell.deletingId.value = $event"
    />

    <PanelTabs
      v-if="!isMobile || panel.panelVisible.value || panelHasTermTabs"
      ref="panelTabsRef"
      :panel="panel"
      :layout-moving="layoutMotion.layoutMoving.value"
      :file-preview="filePreview"
      :open-file="openFileTarget"
      :on-open-media="onOpenMedia"
      :on-open-btw="openBtwFromPanel"
      :on-open-term="openTermTab"
      :can-open-term="canOpenTermTab"
      :can-open-browser="canOpenBrowserTab"
      :browser-occluded="browserOccluded"
      :browser-floating-occluded="browserFloatingOccluded"
      :active-project-id="activeProjectId"
      :project="projectPanel"
      :covering="projectPanelCovers"
      @open-browser-settings="openBrowserSettings"
      :on-quote-action="handleQuoteAction"
      @mouseup="onPreviewQuoteMouseup"
      @pointerdown="onPreviewQuotePointerdown"
    />

    <IconButton
      v-if="!isMobile && panel.panelAllowed.value && (activeProjectId === undefined || activePluginPageKey !== null || panel.panelVisible.value)"
      class="right-panel-toggle"
      size="sm"
      :label="rightPanelToggleLabel"
      :tooltip="rightPanelTooltip.text"
      :keys="rightPanelTooltip.keys"
      :aria-expanded="panel.panelVisible.value"
      @click="toggleRightPanel"
    >
      <Icon :name="projectPanelCovers ? 'close' : panel.panelVisible.value ? 'panel-collapse-right' : 'panel-expand-right'" size="sm" />
      <span v-if="browserOutOfView" class="right-panel-live" aria-hidden="true"><StatusDot status="running" /></span>
    </IconButton>

    <IconButton
      v-if="!isMobile && (isMacosDesktop || (sidebarCollapsed && !hasCustomTitleBar))"
      class="sidebar-toggle-btn"
      size="sm"
      :label="sidebarToggleLabel"
      :tooltip="sidebarToggleTooltip.text"
      :keys="sidebarToggleTooltip.keys"
      @click="runAction('toggleSidebar', 'button')"
    >
      <Icon :name="sidebarCollapsed ? 'panel-expand' : 'panel-collapse'" />
    </IconButton>

    <HistoryNavButtons
      v-if="desktopBridge && sessionMentions && !isMobile && (isMacosDesktop || (sidebarCollapsed && !hasCustomTitleBar))"
      class="history-nav-btns"
      @navigate="navigateHistory"
    />

    <!-- New-chat shortcut — web-only while the sidebar is COLLAPSED (the
         expanded sidebar already owns the primary "New chat" button).
         The custom titlebar deliberately keeps this action out. -->
    <IconButton
      v-if="!isMobile && sidebarCollapsed && !hasCustomTitleBar"
      class="new-chat-btn"
      size="sm"
      :label="t('sidebar.newChat')"
      :tooltip="newChatTooltip.text"
      :keys="newChatTooltip.keys"
      @click="runAction('newSession', 'button')"
    >
      <Icon name="chat-new" />
    </IconButton>

    <!-- Selection quote bubble for the file preview (划词) — teleports to
         body, anchored to a selection inside `.file-preview .fp-body`. The
         transcript's own bubble lives in ChatPane; the two never pop for the
         same selection (each is ownership-gated to its own surface). -->
    <SelectionActionBubble
      :visible="previewSelectionBubble !== null"
      :x="previewSelectionBubble?.x ?? 0"
      :y="previewSelectionBubble?.y ?? 0"
      :bottom="previewSelectionBubble?.bottom ?? 0"
      :px="previewSelectionBubble?.px"
      :py="previewSelectionBubble?.py"
      :quote="previewSelectionBubble?.quote ?? ''"
      :focus-on-open="previewSelectionKeyboard"
      :focus-return-el="previewPanelRootEl"
      :boundary-el="previewPanelRootEl"
      @action="onPreviewQuoteBubbleAction"
      @close="onPreviewQuoteBubbleClose"
    />

    <!-- Desktop-only native terminal: permanent bottom grid row. Kept mounted after
         first open — unmounting would lose xterm scrollback. -->
    <section
      v-if="terminalEverOpened"
      v-show="activePluginPageKey === null"
      ref="terminalPanelEl"
      class="terminal-panel"
      :class="{ open: terminalVisible, moving: layoutMotion.terminalMoving.value && !terminalDragging }"
      role="region"
      :aria-label="t('terminal.panelAria')"
      :aria-hidden="!terminalVisible"
      :inert="!terminalVisible"
    >
      <TerminalResizeHandle
        v-if="terminalVisible"
        :storage-key="TERMINAL_HEIGHT_KEY"
        :default-height="TERMINAL_DEFAULT_HEIGHT"
        :min="TERMINAL_MIN"
        :max="terminalMax"
        :aria-label="t('terminal.resizeAria')"
        :apply-live="applyTerminalHeightLive"
        @update:height="terminalHeight = $event"
        @update:dragging="terminalDragging = $event"
      />
      <TerminalPanel
        :cwd="terminalCwd"
        :moving="layoutMotion.terminalMoving.value || layoutMotion.layoutMoving.value"
        @quote-action="handleQuoteAction"
        @move-to-panel="moveTerminalToPanel"
      />
    </section>

    <TerminalDropZone v-if="terminalStore.available && !isMobile && panel.panelAllowed.value" />

    <ModelSwitchConfirmDialog
      v-if="modelSwitchConfirmPending !== null"
      :open="true"
      :session-type="modelSwitchConfirmPending.sessionType"
      :to-model="modelSwitchConfirmPending.toModel"
      :hint="modelSwitchConfirmPending.hint"
      :warning="modelSwitchConfirmPending.warning"
      @select="modelSwitchConfirmStore().settle($event)"
    />
    <ModelSwitchConfirmDialog
      v-if="effortSwitchConfirmPending !== null"
      :open="true"
      kind="effort"
      :session-type="effortSwitchConfirmPending.sessionType"
      :from-effort="effortSwitchConfirmPending.fromEffort"
      :to-effort="effortSwitchConfirmPending.toEffort"
      :hint="effortSwitchConfirmPending.hint"
      :warning="effortSwitchConfirmPending.warning"
      @select="action => { if (action !== 'compact') effortSwitchStore().settle(action) }"
    />

    <!-- Settings page (modal) -->
    <ErrorBoundary closable @close="showSettings = false">
    <SettingsDialog
      v-if="showSettings"
      ref="settingsDialogRef"
      :color-scheme="colorScheme"
      :font-scale="fontScale"
      :managed-provider-status="managedProviderStatus"
      :managed-user-info="managedUserInfo"
      :on-fetch-usage="getUsage"
      :notify="notifyEnabled"
      :notify-permission="notifyPermission"
      :notify-sound="notifySound"
      :config="config"
      :models="models"
      :config-saving="configSaving"
      :server-version="serverVersion"
      :initial-tab="settingsTab"
      :highlight-key="settingsHighlight"
      :initial-browser-section="settingsBrowserSection"
      :initial-shortcut-action="settingsShortcutAction"
      @set-color-scheme="setColorSchemeFromSettings($event)"
      @set-font-scale="setFontScaleFromSettings($event)"
      @set-notify="setNotifyEnabled($event)"
      @set-notify-sound="setNotifySound($event)"
      @update-config="handleUpdateConfig($event)"
      @open-browser-url="openBrowserUrlFromSettings"
      @manage-project="showSettings = false; settingsInitialTab = undefined; projectShell.openSettings($event, 'worktrees')"
      @create-project="showSettings = false; settingsInitialTab = undefined; requestWorkspaceDialog($event)"
      @open-extensions="closeSettings(); openExtensions({ tab: 'installed' })"
      @login="() => { showSettings = false; openLogin(); }"
      @logout="confirmLogout"
      @close="closeSettings"
    />
    </ErrorBoundary>

    <ProjectDialogs
      :default-folder="visibleWorkspace?.root"
      :pick-folder="pickProjectFolder"
      @open-app-settings="settingsInitialTab = undefined; showSettings = true"
    />

    <WorkspaceEditDialog
      v-if="workspaceDialog"
      :mode="workspaceDialog.mode"
      :initial-name="workspaceDialog.mode === 'edit' ? workspaceDialog.name : ''"
      :initial-dirs="workspaceDialog.dirs"
      :initial-host-id="workspaceDialog.hostId"
      :pick="pickMoreWorkspaceDirs"
      :pick-remote="pickRemoteWorkspaceDirs"
      :hosts="remoteHosts"
      :manage-hosts="() => openHostSettings(undefined, { addIfEmpty: true })"
      :import-project-config="importProjectConfigDirs"
      :enclosing-repo-root="(dir) => getKimiWebApi().enclosingRepoRoot(dir)"
      :busy="workspaceDialogBusy"
      :primary-immutable="workspaceDialog.mode === 'edit' && workspaceDialog.primaryImmutable"
      @submit="onWorkspaceDialogSubmit"
      @cancel="closeWorkspaceDialog"
    />

    <AddWorkspaceDialog
      v-if="folderPickerRequest !== null"
      :multiple="folderPickerRequest.multiple"
      :browse-fs="(path, signal) => browseFs(path, signal, folderPickerRequest?.hostId)"
      :search-fs="(root, query, signal) => searchFs(root, query, signal, folderPickerRequest?.hostId)"
      :get-fs-home="() => getFsHome(folderPickerRequest?.hostId)"
      :default-path="folderPickerRequest.defaultPath"
      :host-id="folderPickerRequest.hostId"
      :title="folderPickerRequest.title"
      :mkdir-fs="(path) => mkdirFs(path, folderPickerRequest?.hostId)"
      @add="completeWorkspaceFolderPicker([$event])"
      @add-many="completeWorkspaceFolderPicker"
      @close="cancelWorkspaceFolderPicker"
    />

    <AddWorkspaceDialog
      v-if="showAddWorkspace"
      :browse-fs="(path, signal) => browseFs(path, signal)"
      :search-fs="(root, query, signal) => searchFs(root, query, signal)"
      :get-fs-home="getFsHome"
      :mkdir-fs="mkdirFs"
      :default-path="visibleWorkspace?.root ?? status.cwd"
      :error="addWorkspaceError"
      @add="handleAddWorkspace($event)"
      @close="handleCloseAddWorkspace"
    />

    <!-- Global connecting splash on first load (until the daemon round-trips) -->
    <GlobalLoading
      v-if="!initialized"
      :issue="connectIssue"
      :stage="bootStage"
      :retries="bootRetries"
      @vue:unmounted="startupMilestones.markSplashGone"
    />

    <!-- Global modal-confirmation host (driven by useConfirmDialog) -->
    <BrowserOverlayConfirmHost :active="browserConfirmUsesNativeSurface" />
    <BrowserOverlayHostConfirm />
    <ConfirmDialogHost v-if="!browserConfirmUsesNativeSurface" />
    <CliSessionImportDialog :on-track="onCliSessionImportTrack" />
    <WorktreeManageDialogHost />
    <PastedTextDialog />
    <LinkCardHost />

    <!-- Mobile settings bottom-sheet: session controls + app prefs + auth -->
    <MobileSettingsSheet
      v-if="isMobile"
      v-model="showMobileSettings"
      :initial-tab="mobileSettingsInitialTab"
      :highlight-key="settingsHighlightKey"
      :status="status"
      :thinking="thinking"
      :models="activeModels"
      :plan-mode="planArmed || planMode"
      :goal-mode="goalMode"
      :goal-active="mobileGoalActive"
      :swarm-mode="swarmMode"
      :tower-mode="towerMode"
      :tower-enabled="towerEnabled"
      :color-scheme="colorScheme"
      :font-scale="fontScale"
      :managed-provider-status="managedProviderStatus"
      :managed-user-info="managedUserInfo"
      :server-version="serverVersion"
      @pick-model="showMobileSettings = false; void nextTick(() => conversationPaneRef?.openModelMenu())"
      @set-thinking="setThinking($event)"
      @toggle-plan="togglePlanMode()"
      @toggle-goal="toggleGoalMode()"
      @focus-goal="onMobileFocusGoal"
      @toggle-swarm="toggleSwarmMode()"
      @toggle-tower="onToggleTower"
      @set-permission="setPermission($event)"
      @set-color-scheme="setColorSchemeFromSettings($event, 'mobile_settings')"
      @set-font-scale="setFontScaleFromSettings($event, 'mobile_settings')"
      :notify="notifyEnabled"
      :notify-permission="notifyPermission"
      @set-notify="setNotifyEnabled($event)"
      @login="() => { showMobileSettings = false; openLogin(); }"
      @logout="confirmLogout"
    />
    </div>
    <UpdateDialog v-if="updateTracker.dialogOpen.value" />
    <PrPreviewModal v-if="prPreview.available.value || prPreview.modalOpen.value" v-model:open="prPreview.modalOpen.value" />
    <!-- First-run onboarding wizard (language → appearance → notifications →
         Kimi login). Held back until the first load settled so it can't cover
         the connecting splash. Outside `.app` like LoginDialog — `.app` goes
         inert while the wizard is up, and the wizard must stay focusable. -->
    <OnboardingWizard
      v-if="initialized && showOnboarding && !isPluginDebugMode"
      :signed-in="signedIn"
      :on-start-o-auth-login="localLogin.start"
      :on-poll-o-auth-login="localLogin.poll"
      :on-cancel-o-auth-login="localLogin.cancel"
      :on-get-o-auth-region="localLogin.region"
      @complete="completeOnboarding"
      @login-success="handleWizardLoginSuccess"
      @add-provider="handleWizardAddProvider"
    />
    <!-- Login Dialog overlay. It is outside `.app` so `/login` can open it too. -->
    <ScreenshotGuidanceDialog />
    <GlobalFeedbackDialog
      :key="desktopFeedback.accountEpoch.value"
      :target="globalFeedbackTarget"
      :supports-session-upload="supportsSessionUpload"
      @close="closeGlobalFeedback"
    />
    <LoginDialog
      v-if="loginDialogOpen"
      :key="hostLoginId ?? 'local'"
      :title="hostLoginTitle"
      :remote-host="hostLoginId !== null"
      :on-start-o-auth-login="loginFlow.start"
      :on-poll-o-auth-login="loginFlow.poll"
      :on-cancel-o-auth-login="loginFlow.cancel"
      :on-get-o-auth-region="loginFlow.region"
      @success="onLoginSuccess"
      @close="closeLoginDialog"
    />
    <!-- Floating preview for tool-card media (image/video). The component
         teleports its own overlays, so mounting inside `.app` is safe. -->
    <MediaLightbox
      v-if="mediaLightbox"
      :media="mediaLightbox"
      :origin-img="mediaLightboxImg"
      :images="mediaLightboxImages"
      :index="mediaLightboxIndex"
      @close="closeMediaLightbox"
    />
    <FileContextMenuHost />
    <PluginRuntimePermissionHost />
    <PluginDeepLinkInstallDialog
      v-if="!isPluginDebugMode"
      :source="pluginInstallSource"
      @close="pluginInstallSource = null"
      @installed="onPluginDeepLinkInstalled"
    />
    <ForcedUpgradeDialog ref="forcedUpgradeDialogRef" @update:visible="forcedUpgradeVisible = $event" />
    <DesktopAnnouncementDialog
      v-if="!isPluginDebugMode && announcement.current.value"
      :announcement="announcement.current.value"
      @button="announcement.clickButton"
      @dismiss="announcement.dismiss"
    />
    <BusinessMembershipRevokedDialog @relogin="openLogin()" />
    <PluginSandboxStage
      :page-host-slot-el="pluginPageViewRef?.hostSlotEl ?? null"
      :panel-host-slot-el="panelTabsRef?.pluginHostSlotEl ?? null"
      :marketplace-host-slot-el="extensionsMarketplaceSlotEl ?? extensionsViewRef?.customMarketplaceSlotEl ?? null"
      :active-host-view="activePluginHostView"
      :occluded="anyOverlayOpen || pendingRuntimePermissionRequest !== null || extensionsViewRef?.hasOpenDialog === true"
      :layout-moving="layoutMotion.layoutMoving.value || panel.panelDragging.value"
      :layout-sync-key="`${pluginDebugId ?? ''}:${activePluginPageKey ?? ''}:${panel.panelVisible.value}:${panel.panelExpanded.value}:${panel.previewPanelWidth.value}:${sidebarCollapsed}:${sessionColWidth}`"
    />
  </div>
</template>

<style scoped>
.app-shell {
  position: fixed;
  top: var(--app-top, 0px);
  left: 0;
  right: 0;
  height: 100vh;
  height: 100dvh;
  height: var(--app-height, 100dvh);
  display: flex;
  flex-direction: column;
  overflow: clip;
  box-sizing: border-box;
}
.app {
  flex: 1;
  min-height: 0;
  position: relative;
  display: grid;
  grid-template-columns: auto 0 minmax(0, 1fr) auto;
  grid-template-rows: minmax(0, 1fr) auto;
  background: var(--color-bg);
  color: var(--color-text);
  overflow: clip;
  box-sizing: border-box;
}
.app.custom-titlebar > .right-panel-toggle {
  top: calc(var(--titlebar-height) + (var(--panel-head-h, 48px) - var(--icon-button-sm)) / 2);
}
.app.custom-titlebar {
  padding-top: var(--titlebar-height);
}
.app.panel-expanded {
  grid-template-columns: auto 0 0 minmax(0, 1fr);
}
.app.panel-expanded > .con,
.app.panel-expanded > .plugin-page-view,
.app.panel-expanded > .terminal-drop-zone,
.app.panel-expanded > .terminal-panel {
  display: none;
}
.app.macos-desktop.vibrancy {
  background: transparent;
}
.app > * {
  min-height: 0;
  min-width: 0;
}

.app > .side { grid-column: 1; grid-row: 1 / -1; }
.side-handle { grid-column: 2; grid-row: 1 / -1; }
.app:not(.mobile) > .con { grid-column: 3; grid-row: 1; }
.right-panel-live {
  position: absolute;
  top: var(--space-1);
  right: var(--space-1);
  display: flex;
  border-radius: var(--radius-full);
  box-shadow: 0 0 0 var(--browser-live-dot-halo) var(--color-bg);
  pointer-events: none;
}
.right-panel-toggle {
  position: absolute;
  top: var(--panel-head-inset);
  right: var(--panel-head-inset);
  z-index: var(--z-sticky);
  -webkit-app-region: no-drag;
}
.app:not(.mobile) :deep(.ch-panel),
.app:not(.mobile) :deep(.ch-toggles:not(:has(.ch-terminal))),
.app:not(.mobile) :deep(.ptb-hide) {
  display: none;
}
.app.layout-moving:not(.mobile) :deep(.chat-header),
.app.layout-moving:not(.mobile) :deep(.session-admin .sa-head) {
  transition: padding-left var(--motion-layout), padding-right var(--motion-layout);
}
.app.layout-moving:not(.mobile) :deep(.plugin-page-view .ppv-head) {
  transition: padding-left var(--motion-layout), padding-right var(--motion-layout);
}
.app:not(.mobile):not(.right-panel-open) :deep(.chat-header),
.app:not(.mobile):not(.right-panel-open) :deep(.session-admin .sa-head),
.app:not(.mobile):not(.right-panel-open) :deep(.plugin-page-view .ppv-head) {
  padding-right: calc(var(--panel-head-inset) + var(--icon-button-sm) + var(--space-2));
}
.app.project-session:not(.mobile):not(.right-panel-open) :deep(.chat-header) {
  padding-right: var(--space-3);
}
.app:not(.mobile) :deep(.panel-tab-bar) {
  padding-right: calc(var(--panel-head-inset) + var(--icon-button-sm) + var(--space-05));
}

.sidebar-toggle-btn {
  position: absolute;
  top: 11px;
  left: 16px;
  z-index: var(--z-sticky);
  animation: sidebar-toggle-btn-in 0.18s var(--ease-out) 0.12s backwards;
  -webkit-app-region: no-drag;
}
.app.macos-desktop .sidebar-toggle-btn {
  left: 84px;
  animation: none;
}
.app.macos-desktop.fullscreen .sidebar-toggle-btn {
  left: 16px;
}
.history-nav-btns {
  position: absolute;
  top: 11px;
  left: 42px;
  z-index: var(--z-sticky);
  animation: sidebar-toggle-btn-in 0.18s var(--ease-out) 0.12s backwards;
}
.app.macos-desktop .history-nav-btns {
  left: 110px;
  animation: none;
}
.app.macos-desktop.fullscreen .history-nav-btns {
  left: 42px;
}
.new-chat-btn {
  position: absolute;
  top: 11px;
  left: 42px;
  z-index: var(--z-sticky);
  animation: sidebar-toggle-btn-in 0.18s var(--ease-out) 0.12s backwards;
  -webkit-app-region: no-drag;
}
.app.macos-desktop .new-chat-btn {
  left: 110px;
}
.app.macos-desktop.fullscreen .new-chat-btn {
  left: 42px;
}
.app.history-nav .new-chat-btn {
  left: 94px;
}
.app.history-nav.macos-desktop .new-chat-btn {
  left: 162px;
}
.app.history-nav.macos-desktop.fullscreen .new-chat-btn {
  left: 94px;
}
@keyframes sidebar-toggle-btn-in {
  from { opacity: 0; }
}

.app.mobile {
  grid-template-columns: 1fr;
  grid-template-rows: minmax(0, 1fr);
}

.terminal-panel {
  --terminal-h: 260px;
  grid-column: 3;
  grid-row: 2;
  min-height: 0;
  height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
  border-top: var(--p-hairline) solid transparent;
  overflow: hidden;
}
.terminal-panel.open {
  height: var(--terminal-h);
  border-top-color: var(--color-line);
}
.terminal-panel.moving {
  transition: height var(--motion-layout);
}
.terminal-panel > .tp {
  flex: 1;
  min-height: 0;
}
.app.mobile .terminal-panel {
  display: none;
}
</style>

<style>
:root {
  --panel-head-h: 48px;
  --panel-head-inset: calc((var(--panel-head-h) - var(--icon-button-sm)) / 2);
}

.app.sidebar-collapsed .session-admin .sa-head,
.app.sidebar-collapsed .plugin-page-view .ppv-head {
  padding-left: var(--header-collapsed-clearance);
}
.app.sidebar-collapsed.custom-titlebar .session-admin .sa-head,
.app.sidebar-collapsed.custom-titlebar .plugin-page-view .ppv-head {
  padding-left: var(--space-6);
}
.app.sidebar-collapsed.macos-desktop .session-admin .sa-head,
.app.sidebar-collapsed.macos-desktop .plugin-page-view .ppv-head {
  padding-left: var(--header-collapsed-clearance-macos);
}
.app.fullscreen.sidebar-collapsed.macos-desktop .session-admin .sa-head,
.app.fullscreen.sidebar-collapsed.macos-desktop .plugin-page-view .ppv-head {
  padding-left: var(--header-collapsed-clearance);
}
.app.macos-desktop .project-thread-head {
  -webkit-app-region: drag;
}
.app.macos-desktop .project-thread-head :is(button, input, .menu) {
  -webkit-app-region: no-drag;
}
.app.sidebar-collapsed .project-left .project-thread-head {
  padding-left: var(--header-collapsed-clearance);
}
.app.sidebar-collapsed.custom-titlebar .project-left .project-thread-head {
  padding-left: var(--space-4);
}
.app.sidebar-collapsed.macos-desktop .project-left .project-thread-head {
  padding-left: var(--header-collapsed-clearance-macos);
}
.app.fullscreen.sidebar-collapsed.macos-desktop .project-left .project-thread-head {
  padding-left: var(--header-collapsed-clearance);
}
.app.panel-expanded.sidebar-collapsed .panel-tab-bar {
  padding-left: var(--header-collapsed-clearance);
}
.app.panel-expanded.sidebar-collapsed.custom-titlebar .panel-tab-bar {
  padding-left: var(--space-2);
}
.app.panel-expanded.sidebar-collapsed.macos-desktop .panel-tab-bar {
  padding-left: var(--header-collapsed-clearance-macos);
}
.app.fullscreen.panel-expanded.sidebar-collapsed.macos-desktop .panel-tab-bar {
  padding-left: var(--header-collapsed-clearance);
}

.app.macos-desktop .global-preview .ui-panel-header {
  -webkit-app-region: drag;
}
.app.macos-desktop .global-preview .ui-panel-header button,
.app.macos-desktop .global-preview .ui-panel-header input {
  -webkit-app-region: no-drag;
}
.app.macos-desktop .global-preview .panel-tab-bar {
  -webkit-app-region: drag;
}
.app.macos-desktop .global-preview .panel-tab-bar button {
  -webkit-app-region: no-drag;
}
.app.macos-desktop .global-preview .panel-tab-bar .ptb-tabs {
  -webkit-app-region: no-drag;
}
.app.macos-desktop .global-preview .panel-tab-bar .ptb-drag-fill {
  -webkit-app-region: drag;
}

.app.macos-desktop:has(.ch-menu, .open-in-menu, .dock-work-panel, .copy-menu-open, .panel-add-menu) .chat-header,
.app.macos-desktop:has(.ch-menu, .open-in-menu, .dock-work-panel, .copy-menu-open, .panel-add-menu) .side .ch,
.app.macos-desktop:has(.ch-menu, .open-in-menu, .dock-work-panel, .copy-menu-open, .panel-add-menu) .global-preview .ui-panel-header,
.app.macos-desktop:has(.ch-menu, .open-in-menu, .dock-work-panel, .copy-menu-open, .panel-add-menu) .global-preview .panel-tab-bar,
.app.macos-desktop:has(.ch-menu, .open-in-menu, .dock-work-panel, .copy-menu-open, .panel-add-menu) .global-preview .panel-tab-bar .ptb-drag-fill {
  -webkit-app-region: no-drag;
}
</style>
