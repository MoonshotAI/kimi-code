<script setup lang="ts">
import { browserCommandTakesControl, browserControlTurn, createBrowserCommandGate, prepareBrowserExecution } from './lib/browserExecutionReadiness';
import { createBrowserUiCommandQueue, createBrowserUiRequestTracker } from './lib/browserUiCommandQueue';
import { observeBrowserPermissions } from './lib/browserPermissions';
import { browserApprovalBrowserIds, observeBrowserPageDialogs } from './lib/browserPageDialogs';
import { watchBrowserControlPresentation } from './lib/browserControlPresentation';
import { showBrowserTab, openBrowserLinkTab } from './lib/browserTabVisibility';
import { browserControlOutOfView, createBrowserLiveView } from './lib/browserLiveView';
import { browserFaviconSignature, createBrowserFaviconSource } from './lib/browserFavicons';
import { setBrowserSeeThroughCovered } from './lib/browserSeeThrough';
import { commandArgumentText, commandPromptContent, composerSnapshotFromMetadata } from './client/lib';
import type { ComposerDocumentSnapshot } from './editor/model';
import { BrowserFaviconSourceKey, BrowserLiveViewKey, BrowserReceiptReaderKey, ComposerBrowserReferenceHostKey, ComposerNativeMenuHostKey } from './features';
import { registerBrowserOverlayMenu } from './lib/browserOverlayMenu';
import { createBrowserAnnotationHost } from './lib/browserAnnotationHost';
import type { BrowserAnnotationContextRequest } from '../shared/browser-annotation';
import { useMenuDragRegions } from './composables/useMenuDragRegions';
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch, watchEffect } from 'vue';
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
import { ExtensionsView, SessionAdminView, useSessionAdminBatch, PluginDeepLinkInstallDialog, PluginRuntimePermissionHost } from './features';
import { SelectionActionBubble } from './features';
import { MediaLightbox } from './features';
import { FileContextMenuHost } from './features';
import { ModelSwitchConfirmDialog } from './features';
import LoginDialog from './components/dialogs/LoginDialog.vue';
import GlobalFeedbackDialog from './components/feedback/GlobalFeedbackDialog.vue';
import { useDesktopAnnouncement } from './composables/useDesktopAnnouncement';
import { useStartupPopup } from './composables/useStartupPopup';
import { newSessionComposerText, type NewSessionOptions } from './internal-page/internalPage';
import { provideInternalPage, type InternalPageHandlers } from './internal-page/useInternalPage';
import { DesktopFeedbackKey, useDesktopFeedback, type GlobalFeedbackTarget } from './composables/useDesktopFeedback';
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
import { getDeviceApi, getDraftPromotion, promptAttachmentToTurnAttachment, turnFileContentFetcher } from './client/client';
import { approvalsStore, sessionShellStore, sessionViewsStore, workspacesStore, modelsStore, notificationsStore, authStore, sessionsStore, warningsStore, filesStore, permissionsStore, enableSessionRating, modelSwitchConfirmStore, effortSwitchStore, hostsStore, uiPreferencesStore, sessionListStore, configStore, modeStore, agentStatesStore } from './client/stores';
import { FetchTurnFileContentKey, InsertPathMentionKey, ModelDisplayKey, OpenWithDefaultAppKey, ResolveSwarmMembersKey, RevealInFolderKey, SelectionContextMenuKey, SessionRatingKey, SubagentEffortKey } from './client/contracts';
import { OpenFileLinkKey, OpenHtmlFileInPanelKey, OpenLocalHtmlFileKey, OpenMarkdownImageKey, OpenPluginLinkKey, OpenSessionLinkKey, OpenSidebarBrowserUrlKey, ResolveImageKey } from './core/contracts';
import {
  dispatchPluginDeepLink,
  ensurePluginSandboxBooted,
  openPluginPage,
  parsePluginDebugQuery,
  runPluginSlashCommand,
  startUiPluginHost,
  stopUiPluginHost,
  useUiPlugins,
  type UiPluginHostViewKind,
} from './client/plugins';
import { getKimiWebApi } from './api';
import { useAccount, useConfirmDialog, useExtensionsNavigation, useSelectionQuoteBubble, useUpdateStatus, useSidebarSessionLists, useSessionToasts, useFlatSessions, useSessionActions, useConversationStatus, useDocumentBaseTitle, useModelSwitching, useManagedAccount, useModelProvider, useActiveSkills, useQueuedPrompts, usePromptPipeline, useChatGate, useSideChat, useGoalActions, useSessionActivity, useConversationViews, useMainTranscript, useTaskViews, useConversations, usePendingInteractions, useMainConversation, useKimiConnection, useActiveSession, useWorkspaceBoot, useSessionSelection, useSessionModes, useSessionPermission } from './client/composables';
import { runComposerMenuEdit } from './editor/runtime';
import { startMentionTooltip } from './editor/transcript';
import type { AttachmentEntry } from './editor/features/attachment';
import { sweepPendingQuotes, captureQuoteSource, PANEL_QUOTE_CONTAINER, type SelectionActionPayload } from './client/lib';
import type { ColorScheme, FontScale, PromptAttachment, ChatGateVerdict } from './client/client';
import type { OpenMediaRequest, ToolMedia, TurnAttachment, WorkspaceView } from './types';
import { usePageTitle } from './client/composables';
import { useSidebarLayout } from './client/composables';
import { useFilePreview } from './client/composables';
import { usePanelTabs } from './client/composables';
import { panelApiKey, type PanelApi, type BrowserTabPayload, type BtwTabPayload, type CompactionTabPayload, type FileTabPayload, type PanelLauncherType, type PluginTabPayload, type TermTabPayload, type TurnDiffTabPayload, DRAFT_CONTEXT_KEY_PREFIX } from './client/panel';
import { isRightPanelAction, panelLauncherItems } from './lib/panelLauncher';
import { useIsMobile } from './client/composables';
import { createAppViewportVarsWriter, openFileAttachment, restoreSendDraftAtOrigin } from './client/lib';
import type { FilePreviewRequest, SwarmMember } from './core/client';
import { collectTurnAttachmentImages } from './core/client';
import ServerAuthDialog from './components/ServerAuthDialog.vue';
import { getCredential, initServerAuth, isAbsoluteLocalPath, onAuthRequired, pathRelativeTo, resolveLocalPath } from './core/lib';
import { clearEmbeddedServerCredential } from './lib/embeddedServerAuth';
import { pickWorkspaceDirectoryWithFallback } from './lib/nativeWorkspacePicker';
import type { AppConfig, AppConfigPatch, OAuthRegion } from './api/types';
import { isPurePreviewFile, modelDisplayName, subagentEffortSuffix } from './core/lib';
import { stripSkillPrefix, skillCommandArgs } from './core/lib';
import { isAllowedRemotePluginInstallSource, parsePluginInstallQuery, stripPluginInstallQuery } from './core/lib';
import { TOWER_STATUS_PROMPT, TOWER_TEARDOWN_PROMPT } from './core/lib';
import { useSessionMentions, useAppearance } from './core/composables';
import { sessionDisplayStatus, type SessionDisplayStatus } from './core/lib';
import { Icon, IconButton, inAppMenuOpen, inAppTooltipOpen, StatusDot } from './ui';
import { isBrowserHostFloatingOccluded, isBrowserHostModalOccluded } from './lib/browserHostOcclusion';
import { hasCustomTitleBar, hasDesktopBridge, isMacosDesktop, isWindowsDesktop } from './core/lib';
import CustomTitleBar from './components/window/CustomTitleBar.vue';
import HistoryNavButtons from './components/window/HistoryNavButtons.vue';
import TerminalDropZone from './components/terminal/TerminalDropZone.vue';
import TerminalPanel from './components/terminal/TerminalPanel.vue';
import TerminalResizeHandle from './components/terminal/TerminalResizeHandle.vue';
import { selectContentsOf } from './core/lib';
import { useFullscreen } from './composables/useFullscreen';
import { usePanelExpandedEscape } from './composables/usePanelExpandedEscape';
import { useLayoutMotion } from './composables/useLayoutMotion';
import { useNativeTerminal, nativeTerminalDraftKey } from './composables/useNativeTerminal';
import { selectAllTerminalIn } from './composables/terminalInstances';
import { runWhenInitialized, useTrayAttention } from './composables/useTrayAttention';
import { useJumpList } from './composables/useJumpList';
import { useVibrancy } from './composables/useVibrancy';
import { useQuitConfirm } from './composables/useQuitConfirm';
import {
  canUseNativeBrowser,
  getLocalFileBrowserBridge,
  getNativeBrowserAutomationBridge,
  getNativeBrowserBridge,
} from './lib/nativeBrowser';
import { createLocalHtmlOpener, createLocalPagesCapability, localHtmlLinkHandler, openFileOrLocalHtml, reportLocalHtmlOpenFailure } from './lib/localHtmlFiles';
import { observeDesktopFailureToasts } from './lib/desktopFailureToasts';
import { getBrowserReceiptBridge } from './lib/browserReceipts';
import { canUseBrowserOverlayDialog } from './lib/browserOverlayDialog';
import { matchShortcutAction, shortcutTooltip, terminalPassesChordToPty } from './composables/useShortcuts';
import { OpenShortcutSettingsKey } from './lib/shortcutSettings';
import type { ShortcutActionId } from '../shared/action-ids';
import { openMarketplacePlugins, openPluginSettings, useAppDialogs, useCliSessionImportNotice, useDebugContextOverlay, usePlugins, useWorkspaceFolderPicker } from './client/composables';
import { useWorkspaceTrust } from './client/composables';
import { useDeviceFs, useFileDiffs, usePinnedOrdering, useSessionViews, useWorkspaceActions, useWorkspaceFiles, useWorkspaceLifecycle, useWorkspaceNavigation, useWorkspaceViews } from './client/composables';
import { isHistoryNavigationAction, shortcutActionById } from './lib/keymap';
import { canOpenInNative, openInNativeApp } from './lib/nativeOpenIn';
import { createWorkspaceOpenIn } from './lib/workspaceOpenIn';
import { OpenInServiceKey } from './client/contracts';
import { track } from './lib/track';
import { watchStartupMilestones } from './lib/startupMilestones';
import { openUpgrade, resolveUpgradeRegion, setUpgradeRegionProbe } from './core/lib';
import { setSessionIntent } from './lib/session-intent';
import type { SessionCreatedSource } from '../shared/track-events';
import { isAppActionId, type AppActionId } from '../shared/action-ids';
import { createBrowserId } from '../shared/browser';
import type { BrowserUiCommandRequest, BrowserUiState } from '../shared/browser-automation';
import type { BrowserSettingsSection } from '../shared/browser-data';

const pluginDebugId = parsePluginDebugQuery(window.location.search);
const isPluginDebugMode = pluginDebugId !== null;
const startupPluginInstallSource = isPluginDebugMode ? null : parsePluginInstallQuery(window.location.search);
{
  const urlWithoutPluginInstall = stripPluginInstallQuery(window.location.href);
  if (urlWithoutPluginInstall !== null) {
    window.history.replaceState(window.history.state, '', urlWithoutPluginInstall);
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
const { questions, pendingApprovals } = usePendingInteractions();
const { retainSessionExecution, sessionExecutionState, awaitSessionExecutionState } = useMainConversation();
const { watchTaskOutput, unwatchTaskOutput, taskOutputOf } = useKimiConnection();
const { sessionLoading, mainView } = storeToRefs(sessionShellStore());
const { running: agentRunningOf } = agentStatesStore();
const { thinking } = storeToRefs(modeStore());
const { queued } = useQueuedPrompts();
const { planMode, planArmed, swarmMode, goalMode, towerMode, togglePlanMode, toggleGoalMode, toggleSwarmMode, setSwarmMode, setTowerMode, toggleTowerMode } = useSessionModes();
const { setPermission } = useSessionPermission();
const {
  createPromptEnvelope,
  startSessionAndSendPrompt,
  startSessionAndActivateSkill,
  startSessionAndOpenSideChat,
  sendPrompt,
  wouldEnqueuePrompt,
  wouldSteerPrompt,
  steerPrompt,
  steerQueued,
  abortCurrentPrompt,
  continueSession,
  activateSkill,
  sendTowerPrompt,
} = usePromptPipeline();
const { ensureChatReady, sendFailureVerdict, dismissSendFailureVerdict } = useChatGate();
const { closeSideChat, sideChatTargetsOfSession, restoreSideChatTarget, openSideChatOn } = useSideChat();
const { createGoal, controlGoal } = useGoalActions();
const { selectModel, setThinking } = useModelSwitching();
const { getUsage } = useManagedAccount();
const { startOAuthLogin, pollOAuthLogin, cancelOAuthLogin, getOAuthRegion } = useModelProvider();
const { skills, skillsLoaded } = useActiveSkills();
const { checkAuth, logout } = authStore();
const { status } = useConversationStatus();
const { config, serverVersion, experimentalFlags } = storeToRefs(configStore());
const { colorScheme, fontScale, setFontScale, setColorScheme } = useAppearance();
const { documentBaseTitle } = useDocumentBaseTitle();
const { updateConfig } = configStore();
const { pushWarning } = warningsStore();
const { flatSessions, flatSessionsHasMore, loadMoreFlatSessions } = useSidebarSessionLists();
const { flatSessionsLoadingMore } = storeToRefs(sessionListStore());
const { renameSession, regenerateSessionTitle, loadMoreSessions } = sessionListStore();
const { archiveSessionWithToast, deleteSessionWithToast, showActionToast, exportSessionWithToast } = useSessionToasts();
const { ensureFlatSessions } = useFlatSessions();
const { unreadBySession } = storeToRefs(sessionViewsStore());
const { forkSession, reloadSession, compact, undo } = useSessionActions();
const {
  activeWorkspaceId,
  visibleWorkspace,
  workspacesView,
  activePanelRoot,
  isLocalWorkspace,
  defaultCreateHostId,
  removeWorkspaceMessage,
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
const sessionViews = sessionViewsStore();
provide(ComposerNativeMenuHostKey, { register: registerBrowserOverlayMenu });
const browserAnnotationHost = createBrowserAnnotationHost({
  context: () => JSON.stringify([activeSessionId.value, activeWorkspaceId.value]),
  t: (key, values) => t(key, values ?? {}),
  notify: (message) => pushWarning({ severity: 'warning', title: message }),
  revealBrowser: (browserId) => {
    const target = panel.panelTabs.value.find((tab) => tab.type === 'browser' && (tab.payload as BrowserTabPayload).browserId === browserId);
    if (target === undefined) return false;
    panel.activateTab(target.id);
    return true;
  },
});
if (browserAnnotationHost !== null) provide(ComposerBrowserReferenceHostKey, browserAnnotationHost);
const browserReceiptBridge = getBrowserReceiptBridge();
if (browserReceiptBridge !== null) provide(BrowserReceiptReaderKey, (sessionId, receiptId) => browserReceiptBridge.browserReadReceipt(sessionId, receiptId));
const browserFaviconBridge = getNativeBrowserBridge();
const browserFavicons = browserFaviconBridge === null ? null : createBrowserFaviconSource(() => browserFaviconBridge.browserGetData());
if (browserFavicons !== null) provide(BrowserFaviconSourceKey, browserFavicons);
const releaseBrowserAnnotationRequest = (window as { kimiDesktop?: { onBrowserAnnotationRequested?: (cb: (request: BrowserAnnotationContextRequest) => void) => () => void } }).kimiDesktop?.onBrowserAnnotationRequested?.((request) => {
  if (!panel.panelTabs.value.some((tab) => tab.type === 'browser' && (tab.payload as BrowserTabPayload).browserId === request.browserId)) return;
  void browserAnnotationHost?.beginPick(request.browserId, request.targetId);
});
const releaseBrowserOpenLinkRequest = (window as { kimiDesktop?: { onBrowserOpenLinkRequested?: (cb: (request: { browserId: string; url: string; background?: boolean }) => void) => () => void } }).kimiDesktop?.onBrowserOpenLinkRequested?.((request) => {
  const bridge = getNativeBrowserBridge();
  if (bridge) void openBrowserLinkTab(panel, request.browserId, request.url, (id, url) => bridge.browserNavigate(id, url), request.background === true).catch(error => console.error('Could not open browser link', error));
});
onUnmounted(() => releaseBrowserOpenLinkRequest?.());
const releaseBrowserCloseRequest = (window as { kimiDesktop?: { onBrowserCloseRequested?: (cb: (browserId: string) => void) => () => void } }).kimiDesktop?.onBrowserCloseRequested?.((browserId) => {
  const owner = panel.browserTabOwner(browserId);
  if (owner) panel.closeSessionBrowserTab(owner.sessionId, owner.tabId);
});
onUnmounted(() => releaseBrowserCloseRequest?.());
watch(() => [activeSessionId.value, activeWorkspaceId.value], () => browserAnnotationHost?.cancelAll());
onUnmounted(() => { releaseBrowserAnnotationRequest?.(); browserAnnotationHost?.dispose(); });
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
const { browseFs, searchFs, getFsHome, mkdirFs, fetchWorkspaceProjectConfigDirs } = useDeviceFs();
const {
  mobileWorkspaceGroups,
  pinnedSessions,
  pinnedEntries,
  attentionBySession,
  attentionByWorkspace,
  activeLastTurnReason,
  activeSessionTitle,
  sessions: allSessions,
  activeSessionArchived,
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
const { openWorkspaceDraft, openNewSessionDraft, openMostRecentWorkspaceByRoot } = useWorkspaceNavigation();
const { addWorkspaceByPath, createWorkspace, saveWorkspace } = useWorkspaceActions();
const { deleteWorkspace } = useWorkspaceLifecycle();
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

  const activeDisplayStatus = computed<SessionDisplayStatus>(() => {
  const id = activeSessionId.value;
  const session = allSessions.value.find((s) => s.id === id);
  return sessionDisplayStatus({
    busy: session?.busy ?? false,
    unread: unreadBySession.value[id ?? ''] ?? false,
    questionCount: questions.value.length,
    approvalCount: pendingApprovals.value.length,
    pendingInteraction: session?.pendingInteraction,
    lastTurnReason: activeLastTurnReason.value ?? undefined,
  });
});

usePageTitle({ title: desktopBridge ? 'Kimi Code' : documentBaseTitle });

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

setUpgradeRegionProbe(() => getOAuthRegion());
function refreshUpgradeRegion(): void {
  void resolveUpgradeRegion(() => getOAuthRegion());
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
  window.addEventListener('keydown', onShortcutKeydown);
  window.addEventListener('mouseup', onHistoryMouseButton);
  offMenuAction =
    (window as { kimiDesktop?: { onMenuAction?: (cb: (id: string) => void) => () => void } })
      .kimiDesktop?.onMenuAction?.((menuId) => {
      if (menuId === 'open-update-dialog') {
        updateTracker.openDialog();
        return;
      }
      if (menuId === 'close-panel-tab') {
        if (anyOverlayOpen.value) return;
        if (panel.panelVisible.value && panel.activeTabId.value) {
          if (panelTabsRef.value?.requestClose) void panelTabsRef.value.requestClose('close', panel.activeTabId.value);
          else panel.closeTab(panel.activeTabId.value);
        }
        else window.close();
        return;
      }
      if (menuId === 'browser-reload' || menuId === 'browser-new-tab' || menuId === 'browser-focus-address') {
        if (anyOverlayOpen.value) return;
        const action = menuId === 'browser-reload' ? 'reload' : menuId === 'browser-new-tab' ? 'new-tab' : 'focus-address';
        void (async () => {
          const handled = await panelTabsRef.value?.browserShortcut(action);
          if (!handled && action === 'reload') window.location.reload();
        })().catch((error: unknown) => pushWarning({ severity: 'warning', title: error instanceof Error ? error.message : String(error) }));
        return;
      }
      if (menuId === 'select-all') {
        track('action_invoked', { action: 'select-all', source: 'menu' });
        selectAllFromMenu();
        return;
      }
      if (menuId === 'undo' || menuId === 'redo') {
        undoRedoFromMenu(menuId);
        return;
      }
      if (menuId === 'retry-connection') {
        track('action_invoked', { action: 'retry-connection', source: 'menu' });
        return;
      }
      if (menuId === 'open-feedback') {
        if (cancelPendingFeedbackMenu !== null) return;
        const openFromMenu = (): void => {
          cancelPendingFeedbackMenu = null;
          if (anyOverlayOpen.value) return;
          track('action_invoked', { action: 'open-feedback', source: 'menu' });
          openGlobalFeedback('menu');
        };
        if (initialized.value) {
          openFromMenu();
        } else {
          cancelPendingFeedbackMenu = runWhenInitialized(initialized, openFromMenu);
        }
        return;
      }
      const actionId = MENU_ACTION_TO_SHORTCUT[menuId];
      if (actionId === undefined) return;
      if (
        anyOverlayOpen.value &&
        !(actionId === 'openSettings' && (showSettings.value || showMobileSettings.value)) &&
        actionId !== 'closeSessionView'
      ) {
        return;
      }
      runShortcutAction(actionId, 'menu');
    }) ?? null;
  const browserAutomationBridge = getNativeBrowserAutomationBridge();
  offBrowserAutomationUiRequest =
    browserAutomationBridge?.onBrowserAutomationUiRequest((request) => {
      if ('cancel' in request) {
        browserUiRequests.cancel(request.requestId);
        return;
      }
      browserUiRequests.accept(request.requestId);
      const receivedAt = Date.now();
      void enqueueBrowserUiCommand(request.sessionId ?? '', () => handleBrowserAutomationUiRequest(request, receivedAt));
    }) ?? null;
  offScreenshotHotkey =
    (window as { kimiDesktop?: { onScreenshotHotkey?: (cb: () => void) => () => void } })
      .kimiDesktop?.onScreenshotHotkey?.(() => {
      armHotkeyScreenshot();
    }) ?? null;
  offScreenshotHotkeyResult =
    (window as {
      kimiDesktop?: {
        onScreenshotHotkeyResult?: (cb: (result: ScreenshotCaptureBridgeResult) => void) => () => void;
      };
    })
      .kimiDesktop?.onScreenshotHotkeyResult?.((result) => {
      consumeHotkeyScreenshotResult(result);
    }) ?? null;
});

onUnmounted(() => {
  window.removeEventListener('keydown', onShortcutKeydown);
  window.removeEventListener('mouseup', onHistoryMouseButton);
  if (cancelPendingFeedbackMenu !== null) {
    cancelPendingFeedbackMenu();
    cancelPendingFeedbackMenu = null;
  }
  if (offMenuAction !== null) {
    offMenuAction();
    offMenuAction = null;
  }
  if (offBrowserAutomationUiRequest !== null) {
    offBrowserAutomationUiRequest();
    offBrowserAutomationUiRequest = null;
  }
  if (offScreenshotHotkey !== null) {
    offScreenshotHotkey();
    offScreenshotHotkey = null;
  }
  if (offScreenshotHotkeyResult !== null) {
    offScreenshotHotkeyResult();
    offScreenshotHotkeyResult = null;
  }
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

let offMenuAction: (() => void) | null = null;
let cancelPendingFeedbackMenu: (() => void) | null = null;
let offBrowserAutomationUiRequest: (() => void) | null = null;
let offScreenshotHotkey: (() => void) | null = null;
let offScreenshotHotkeyResult: (() => void) | null = null;

const MENU_ACTION_TO_SHORTCUT: Record<string, AppActionId> = {
  'open-settings': 'openSettings',
  'new-chat': 'newSession',
  'close-session-view': 'closeSessionView',
  'open-folder': 'openFolder',
  'toggle-terminal': 'toggleTerminal',
  'new-terminal-tab': 'newTerminalTab',
};

const sidebarRef = ref<InstanceType<typeof Sidebar> | null>(null);
const settingsDialogRef = ref<InstanceType<typeof SettingsDialog> | null>(null);
const pluginPageViewRef = ref<InstanceType<typeof PluginPageView> | null>(null);
const extensionsViewRef = ref<InstanceType<typeof ExtensionsView> | null>(null);
const extensionsMarketplaceSlotEl = ref<HTMLElement | null>(null);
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

const SESSION_INTENT_BY_ACTION_SOURCE: Record<'shortcut' | 'menu' | 'button', SessionCreatedSource> = {
  shortcut: 'shortcut',
  menu: 'menu',
  button: 'sidebar',
};

function runShortcutAction(id: AppActionId, source: 'shortcut' | 'menu' | 'button'): void {
  if (!panel.panelAllowed.value && isRightPanelAction(id)) return;
  track('action_invoked', { action: id, source });
  switch (id) {
    case 'openSettings':
      if (isMobile.value) {
        showMobileSettings.value = !showMobileSettings.value;
      } else if (showSettings.value) {
        void Promise.resolve(settingsDialogRef.value?.confirmDiscard()).then((discard) => {
          if (discard) showSettings.value = false;
        });
      } else {
        showSettings.value = true;
      }
      break;
    case 'toggleSidebar':
      toggleSidebarCollapse();
      break;
    case 'toggleRightPanel': {
      const panelRoot = panelTabsRef.value?.rootEl ?? null;
      const focusInside = panelRoot !== null && panelRoot.contains(document.activeElement);
      toggleRightPanel();
      if (focusInside) void nextTick(focusClosedPanelToggle);
      break;
    }
    case 'searchSessions':
      sidebarRef.value?.toggleSearch();
      break;
    case 'newSession':
      setSessionIntent(SESSION_INTENT_BY_ACTION_SOURCE[source]);
      handleCreateSession();
      break;
    case 'closeSessionView':
      if (!anyOverlayOpen.value && activePluginPageKey.value !== null) {
        closePluginPage();
        break;
      }
      if (!anyOverlayOpen.value && panel.panelVisible.value && panel.activeTabId.value) {
        if (panelTabsRef.value?.requestClose) void panelTabsRef.value.requestClose('close', panel.activeTabId.value);
        else panel.closeTab(panel.activeTabId.value);
        break;
      }
      if (
        !anyOverlayOpen.value &&
        (mainView.value !== 'chat' || activeSessionId.value)
      ) {
        handleCreateSession();
      } else {
        hideWindowFromShortcut();
      }
      break;
    case 'archiveSession': {
      const sid = activeSessionId.value;
      if (sid && !activeSessionArchived.value) void archiveSessionWithToast(sid);
      break;
    }
    case 'toggleSideChat':
      toggleBtwPanel();
      break;
    case 'openFolder':
      requestWorkspaceDialog();
      break;
    case 'openInDefaultApp':
      void openWorkspaceInDefaultApp();
      break;
    case 'newTerminalTab':
      void openTermTab();
      break;
    case 'toggleTerminal':
      if (!isMobile.value && terminalStore.available) {
        terminalStore.toggle(terminalCwd.value ?? undefined);
      }
      break;
    case 'nextPanelTab':
    case 'previousPanelTab': {
      const direction = id === 'nextPanelTab' ? 1 : -1;
      if (document.activeElement instanceof HTMLElement && terminalStore.open.value && document.activeElement.closest('.terminal-panel') && terminalStore.tabs.value.length > 1) {
        const tabs = terminalStore.tabs.value;
        const index = tabs.findIndex(tab => tab.id === terminalStore.activeTabId.value);
        terminalStore.activateTab(tabs[(index + direction + tabs.length) % tabs.length]!.id);
        void nextTick(() => document.querySelector<HTMLElement>('.tp-tab.active .tp-tab-main')?.focus());
      } else if (panel.cycleTab(direction)) {
        focusAfterTabClose();
      }
      break;
    }
    case 'openDiffTab':
      if (activeSessionId.value) panel.openDiffDetail();
      break;
    case 'toggleFilesPanel':
      if (panel.panelVisible.value && panel.activeTab.value?.type === 'files') panel.hidePanel();
      else panel.openFilesPanel();
      break;
    case 'sidebarTabOpen':
    case 'sidebarTabDone':
    case 'sidebarTabWorkspaces':
      sidebarRef.value?.setStatusTab(
        id === 'sidebarTabOpen' ? 'open' : id === 'sidebarTabDone' ? 'done' : 'workspaces',
      );
      break;
    case 'selectPrevSibling':
      sidebarRef.value?.selectSibling(-1);
      break;
    case 'selectNextSibling':
      sidebarRef.value?.selectSibling(1);
      break;
    case 'navigateBack':
      window.history.back();
      break;
    case 'navigateForward':
      window.history.forward();
      break;
    case 'captureScreenshot':
      void handleScreenshot();
      break;
    case 'toggleDebugContext':
      useDebugContextOverlay().toggleDebugContext();
      break;
  }
}

function hideWindowFromShortcut(): void {
  const bridge = (window as { kimiDesktop?: { hideWindow?: () => void } }).kimiDesktop;
  if (typeof bridge?.hideWindow === 'function') {
    bridge.hideWindow();
  } else {
    window.close();
  }
}

function selectAllFromMenu(): void {
  const active = document.activeElement;
  if (active instanceof Element && active.closest('.terminal-host') !== null && selectAllTerminalIn(active)) {
    return;
  }
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    active.select();
    return;
  }
  if (active instanceof HTMLElement && active.isContentEditable) {
    selectContentsOf(active);
    return;
  }
  if (anyOverlayOpen.value) {
    selectContentsOf(document.body);
    return;
  }
  conversationPaneRef.value?.selectAllRegion(active);
}

function undoRedoFromMenu(command: 'undo' | 'redo'): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  if (runComposerMenuEdit(active, command)) return;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active.isContentEditable) {
    document.execCommand(command);
  }
}

function onShortcutKeydown(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  if (e.isComposing || e.keyCode === 229) return;
  if (e.repeat) return;
  const id = matchShortcutAction(e, 'global');
  if (id === null || !isAppActionId(id)) return;
  if (
    e.target instanceof HTMLElement &&
    e.target.closest('.terminal-host') !== null &&
    terminalPassesChordToPty(e, id)
  ) {
    return;
  }
  const action = shortcutActionById(id);
  if (action?.requiresSession === true && !activeSessionId.value) return;
  if (isHistoryNavigationAction(id) && !desktopBridge) return;
  if (anyOverlayOpen.value) {
    const closesOpenDialog =
      (id === 'openSettings' && (showSettings.value || showMobileSettings.value)) ||
      (id === 'searchSessions' && sidebarRef.value?.isSearchOpen() === true);
    if (!closesOpenDialog && id !== 'closeSessionView') {
      if (isHistoryNavigationAction(id)) e.preventDefault();
      return;
    }
  }
  if (id === 'toggleTerminal' && !terminalStore.available) return;
  if (id === 'toggleDebugContext' && !useDebugContextOverlay().debugModeEnabled.value) return;
  if (id === 'captureScreenshot') {
    const bridge = (window as { kimiDesktop?: { captureScreenshot?: unknown } }).kimiDesktop;
    if (typeof bridge?.captureScreenshot !== 'function') return;
  }
  e.preventDefault();
  runShortcutAction(id, 'shortcut');
}

function navigateHistory(direction: 'back' | 'forward'): void {
  if (anyOverlayOpen.value) return;
  runShortcutAction(direction === 'back' ? 'navigateBack' : 'navigateForward', 'button');
}

function onHistoryMouseButton(e: MouseEvent): void {
  if (!desktopBridge || (e.button !== 3 && e.button !== 4)) return;
  e.preventDefault();
  navigateHistory(e.button === 3 ? 'back' : 'forward');
}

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

const browserPersistenceBridge = getNativeBrowserBridge();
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
  browserPersistence: browserPersistenceBridge === null ? undefined : {
    load: () => browserPersistenceBridge.browserGetSessions(),
    save: (sessions) => browserPersistenceBridge.browserSaveSessions(sessions),
    onError: (error) => console.error('Failed to persist browser tabs', error),
  },
  onBrowserSuspended: browserPersistenceBridge === null ? undefined : (tab) => {
    browserPersistenceBridge.browserSuspend((tab.payload as BrowserTabPayload).browserId);
  },
  t: (key, params) => (params === undefined ? t(key) : t(key, params)),
  locale,
  onTabRemoved: (tab) => {
    if (tab.payload === undefined) return;
    if (tab.type === 'term') {
      const ptyId = (tab.payload as TermTabPayload).ptyId;
      if (ptyId !== undefined) terminalStore.closePanelTab(ptyId);
    } else if (tab.type === 'browser') {
      getNativeBrowserBridge()?.browserClose((tab.payload as BrowserTabPayload).browserId);
    }
  },
});

let stopBrowserPermissions: (() => void) | undefined;
onMounted(() => { stopBrowserPermissions = observeBrowserPermissions(); });
onUnmounted(() => { stopBrowserPermissions?.(); sessionViews.localApprovalCounts = {}; });
let stopBrowserPageDialogs: (() => void) | undefined;
onMounted(() => { stopBrowserPageDialogs = observeBrowserPageDialogs(); });
onUnmounted(() => { stopBrowserPageDialogs?.(); });
watchEffect(() => {
  const counts: Record<string, number> = {};
  for (const browserId of browserApprovalBrowserIds.value) {
    const owner = panel.browserTabOwner(browserId);
    if (owner) counts[owner.sessionId] = (counts[owner.sessionId] ?? 0) + 1;
  }
  sessionViews.localApprovalCounts = counts;
});
watch([activeSessionId, mainView], async ([sessionId, view]) => {
  if (!sessionId || view !== 'chat') return;
  await nextTick();
  const owner = browserApprovalBrowserIds.value.map(browserId => panel.browserTabOwner(browserId)).find(owner => owner?.sessionId === sessionId);
  if (owner && (panel.activeTab.value?.id !== owner.tabId || !panel.panelVisible.value)) panel.withoutMotion(() => showBrowserTab(panel, sessionId, sessionId, owner.tabId));
});

function browserAutomationUiState(sessionId: string, mainTurnNumber?: number): BrowserUiState {
  panel.syncBrowserControls(sessionExecutionState);
  const tabs = panel.sessionBrowserTabs(sessionId);
  const execution = sessionExecutionState(sessionId, mainTurnNumber);
  const controlled = tabs.find(tab => {
    const control = (tab.payload as BrowserTabPayload).controlled;
    return control?.status === 'running' && (mainTurnNumber === undefined ||
      (control.controller === undefined && execution.status === 'running' && control.turnId === execution.turnId));
  });
  const controller = controlled === undefined ? undefined : (controlled.payload as BrowserTabPayload).controlled?.controller;
  const viewing = sessionId === activeSessionId.value;
  const active = panel.activeTab.value;
  return {
    panelVisible: viewing && panel.panelVisible.value,
    activeTabId: viewing && active?.type === 'browser' ? active.id : null,
    ...(controlled === undefined
      ? { controlledTabId: null, controlledLeaseId: null }
      : { controlledTabId: controlled.id, controlledLeaseId: (controlled.payload as BrowserTabPayload).controlled!.leaseId }),
    ...(controller === undefined ? {} : { controlledController: controller }),
    turnId: execution.turnId,
    tabs: tabs.map(tab => ({ tabId: tab.id, browserId: (tab.payload as BrowserTabPayload).browserId })),
    workspaceRoot: allSessions.value.find(session => session.id === sessionId)?.cwd ?? null,
    permissionMode: permissionsStore().forSession(sessionId) ?? 'manual',
  };
}

const enqueueBrowserUiCommand = createBrowserUiCommandQueue();
const browserUiRequests = createBrowserUiRequestTracker();
const blockedBrowserSessions = new Set<string>();
const sessionResolving = (sessionId: string): boolean => sessionExecutionState(sessionId).resolving === true;
const browserCommandGate = createBrowserCommandGate({
  watchResolving: (sessionId, ended) => watch(() => sessionResolving(sessionId), resolving => { if (!resolving) ended(); }, { flush: 'sync' }),
});

async function handleBrowserAutomationUiRequest(request: BrowserUiCommandRequest, receivedAt: number): Promise<void> {
  const bridge = getNativeBrowserAutomationBridge();
  if (bridge === null || !browserUiRequests.isLive(request.requestId)) return;
  let releaseExecution: (() => void) | undefined;
  try {
    await panel.browserPersistenceReady;
    const { command, sessionId } = request;
    const controller = 'controller' in request ? request.controller : undefined;
    const mainTurnNumber = 'mainTurnNumber' in request ? request.mainTurnNumber : undefined;
    const signal = browserUiRequests.signal(request.requestId);
    if (!signal) return;
    if (sessionId === undefined) throw new Error('Browser request has no session identity.');
    releaseExecution = await browserCommandGate.enter(command.action, sessionId, {
      receivedAt,
      controlled: panel.isBrowserSessionControlled(sessionId),
      resolving: () => sessionResolving(sessionId),
      prepare: timeoutMs => prepareBrowserExecution(
        () => retainSessionExecution(sessionId),
        timeoutMs,
        remainingMs => awaitSessionExecutionState(sessionId, remainingMs, mainTurnNumber, signal),
        signal,
      ),
    }, controller !== undefined);
    if (!browserUiRequests.isLive(request.requestId)) return;
    panel.syncBrowserControls(sessionExecutionState);
    const controlTurn = () => controller === undefined
      ? browserControlTurn(mainTurnNumber, sessionExecutionState(sessionId, mainTurnNumber), blockedBrowserSessions.has(sessionId))
      : String(controller.run.turnId);
    if (command.action === 'activate_panel' || command.action === 'switch_tab') {
      showBrowserTab(panel, sessionId, activeSessionId.value, command.action === 'switch_tab' ? command.tabId : undefined);
      await nextTick();
      await layoutMotion.whenLayoutSettled();
      panelTabsRef.value?.syncActiveBrowserBounds();
    } else if (command.action === 'create_tab') {
      const turnId = controlTurn();
      const tab = panel.addSessionBrowserTab(sessionId, { browserId: createBrowserId() });
      panel.controlBrowserTab(sessionId, tab.id, turnId, controller);
    } else if (command.action !== 'get_state') {
      const target = panel.sessionBrowserTabs(sessionId).find(tab => tab.id === command.tabId);
      if (target === undefined) throw new Error(`Browser tab "${command.tabId}" does not exist.`);
      if (command.action === 'activate_tab') {
        panel.controlBrowserTab(sessionId, target.id, controlTurn(), controller);
        await getNativeBrowserBridge()?.getBrowserState((target.payload as BrowserTabPayload).browserId);
      }
      else if (command.action === 'release_tab' || command.action === 'close_tab') {
        controlTurn();
        const completed = command.action === 'release_tab'
          ? panel.releaseBrowserTab(sessionId, target.id, command.expectedLeaseId)
          : panel.closeSessionBrowserTab(sessionId, target.id, command.expectedLeaseId);
        if (!completed) throw new Error('Browser control changed; request a new operation under the current control.');
      }
    }
    await nextTick();
    if (!browserUiRequests.isLive(request.requestId)) return;
    const state = browserAutomationUiState(sessionId, mainTurnNumber);
    if (browserCommandTakesControl(command.action) && (state.controlledTabId === null ||
      (command.action === 'activate_tab' && state.controlledTabId !== command.tabId))) {
      throw new Error('Browser control changed; request a new operation under the current control.');
    }
    bridge.browserAutomationUiRespond({ requestId: request.requestId, ok: true, state });
  } catch (error) {
    if (!browserUiRequests.isLive(request.requestId)) return;
    bridge.browserAutomationUiRespond({ requestId: request.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
  } finally {
    browserUiRequests.cancel(request.requestId);
    releaseExecution?.();
  }
}

useTerminalActivity(terminalStore, {
  intervalMs: isWindowsDesktop ? 10_000 : 1500,
  visibleIds: () => [
    ...(terminalStore.open.value ? terminalStore.tabs.value.map(tab => tab.id) : []),
    ...(panel.panelVisible.value ? panel.panelTabs.value.flatMap(tab => {
      if (tab.type !== 'term') return [];
      const id = (tab.payload as TermTabPayload | undefined)?.ptyId;
      return id === undefined ? [] : [id];
    }) : []),
  ],
});

const btwToggleInFlight = new Map<string, Promise<{ sessionId: string | null; agentId: string | null }>>();

watchEffect(() => panel.syncBrowserControls(sessionExecutionState));
if (getNativeBrowserBridge() !== null) provide(BrowserLiveViewKey, createBrowserLiveView(panel, () => activeSessionId.value));
if (browserFavicons !== null) {
  watch(
    () => browserFaviconSignature(panel.panelTabs.value.flatMap((tab) => tab.type === 'browser'
      ? [{ id: tab.id, favicon: (tab.payload as BrowserTabPayload).favicon }]
      : [])),
    () => browserFavicons.reload(),
  );
}
const browserOutOfView = computed(() => browserControlOutOfView(panel, activeSessionId.value));
const stopBrowserControlPresentation = watchBrowserControlPresentation(() => {
  const sessions = new Set(panel.controlledBrowserSessions());
  if (activeSessionId.value) sessions.add(activeSessionId.value);
  return [...sessions].flatMap(sessionId => panel.sessionBrowserTabs(sessionId).map(tab => {
    const payload = tab.payload as BrowserTabPayload;
    const execution = sessionExecutionState(sessionId);
    const controller = payload.controlled?.controller;
    return {
      browserId: payload.browserId,
      sessionId,
      turnId: controller === undefined ? execution.turnId : String(controller.run.turnId),
      status: payload.controlled?.status ?? 'idle' as const,
      ...(controller === undefined ? {} : { controller }),
    };
  }));
}, t, state => {
  blockedBrowserSessions.clear();
  for (const sessionId of state.sessionIds) {
    blockedBrowserSessions.add(sessionId);
    if (panel.controlledBrowserSessions().includes(sessionId)) panel.releaseBrowserMainControl(sessionId);
  }
  for (const { sessionId, run } of state.runs) panel.releaseBrowserRun(sessionId, run);
});
onUnmounted(stopBrowserControlPresentation);
const browserExecutionLeases = new Map<string, () => void>();
watchEffect(() => {
  const sessions = new Set(panel.controlledBrowserSessions());
  for (const [sessionId, release] of browserExecutionLeases) {
    if (sessions.has(sessionId)) continue;
    release();
    browserExecutionLeases.delete(sessionId);
  }
  for (const sessionId of sessions) {
    if (!browserExecutionLeases.has(sessionId)) browserExecutionLeases.set(sessionId, retainSessionExecution(sessionId));
  }
});
onUnmounted(() => {
  for (const release of browserExecutionLeases.values()) release();
});

function toggleBtwPanel(): void {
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
const sessionInfoAvailableTabs = computed(() => panelLauncherItems({
  diff: Boolean(activeSessionId.value),
  files: Boolean(activeWorkspaceId.value),
  browser: canOpenBrowserTab.value,
  term: canOpenTermTab.value,
  btw: Boolean(activeSessionId.value),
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
  if (panel.panelVisible.value) panel.hidePanel();
  else panel.showPanel();
}

const rightPanelToggleLabel = computed(() => (panel.panelVisible.value ? t('panel.hide') : t('panel.openPanel')));
const rightPanelTooltip = computed(() => shortcutTooltip(browserOutOfView.value ? `${t('browser.controlOutOfView')} · ${rightPanelToggleLabel.value}` : rightPanelToggleLabel.value, 'toggleRightPanel'));

const sidebarToggleLabel = computed(() => (sidebarCollapsed.value ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')));
const sidebarToggleTooltip = computed(() => shortcutTooltip(sidebarToggleLabel.value, 'toggleSidebar'));
const newChatTooltip = computed(() => shortcutTooltip(t('sidebar.newChat'), 'newSession'));

provide(panelApiKey, {
  openFile: (req) => {
    closeDockWorkPanel();
    panel.openFilePreview(req);
  },
  openAgent: (id) => {
    closeDockWorkPanel();
    panel.openAgentPanel(id);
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
  openDiff: () => {
    closeDockWorkPanel();
    panel.openDiffDetail();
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
    closePluginPage();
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
  if (activePluginPageKey.value !== null) {
    const page = registeredPluginPages.value.find(
      (entry) => entry.key === activePluginPageKey.value,
    );
    if (page?.usesHostFrame) {
      return { pluginId: page.pluginId, viewKind: 'page', viewId: page.id };
    }
    return null;
  }
  if (mainView.value === 'extensions') {
    return extensionsViewRef.value?.activeMarketplaceHostView ?? null;
  }
  if (!panel.panelVisible.value || mainView.value !== 'chat') {
    return null;
  }
  const tab = panel.activeTab.value;
  if (!tab || tab.type !== 'plugin' || tab.payload === undefined) {
    return null;
  }
  const payload = tab.payload as PluginTabPayload;
  const key = `${payload.pluginId}:${payload.panelId}`;
  const panelEntry = registeredPluginPanels.value.find((entry) => entry.key === key);
  if (panelEntry?.usesHostFrame) {
    return { pluginId: panelEntry.pluginId, viewKind: 'panel', viewId: panelEntry.id };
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
      sendPrompt: async ({ text, sessionId }) => {
        if (sessionId && sessionId !== activeSessionId.value) {
          closePluginPage({ syncUrl: false });
          sessionShellStore().mainView = 'chat';
          await selectSession(sessionId);
        } else {
          closePluginPage();
          sessionShellStore().mainView = 'chat';
        }
        await nextTick();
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
        closePluginPage();
        sessionShellStore().mainView = 'chat';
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
    resolveAttachmentPreviewUrl: async (target) => {
      const api = getKimiWebApi();
      try {
        const blob = target.sessionId !== undefined ? await api.getSessionMediaBlob(target.sessionId, target.fileId) : await api.getFileBlob(target.fileId);
        return URL.createObjectURL(blob);
      } catch {
        return null;
      }
    },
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

const mediaLightbox = ref<ToolMedia | null>(null);
const mediaLightboxImg = ref<HTMLImageElement | null>(null);
const mediaLightboxImages = ref<ToolMedia[] | undefined>(undefined);
const mediaLightboxIndex = ref<number | undefined>(undefined);

function onOpenMedia(payload: OpenMediaRequest): void {
  mediaLightboxImg.value = payload.originImg ?? null;
  mediaLightbox.value = payload.media;
  mediaLightboxImages.value = payload.images;
  mediaLightboxIndex.value = payload.imageIndex;
}

provide(OpenMarkdownImageKey, ({ src, alt, originImg, path }) => {
  const cwd = status.value.cwd;
  const localPath = path !== undefined && cwd ? resolveLocalPath(cwd, path) : path;
  onOpenMedia({
    media: { kind: 'image', url: src, name: alt, path: localPath !== undefined && isAbsoluteLocalPath(localPath) ? localPath : undefined },
    originImg,
  });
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
  terminalOpen,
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
  completeWorkspaceCreation,
  addWorkspace,
  handleCloseAddWorkspace,
  handleLoginSuccess,
} = useAppDialogs({
  restorePendingComposer: (pending, sessionId) => {
    restoreDraftAtOrigin(
      sessionId,
      pending.prompt.text,
      pending.prompt.attachments,
      pending.restoreText,
      pending.restoreEntries,
      pending.prompt.snapshot,
    );
  },
  beforePendingPromptSend: (pending) => {
    conversationPaneRef.value?.clearComposerAfterDispatch(pending.prompt.snapshot);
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

const settingsBrowserSection = ref<BrowserSettingsSection>('settings');
const browserSettingsRequested = ref(false);
watch(showSettings, (open) => {
  if (!open) browserSettingsRequested.value = false;
});

const settingsShortcutAction = ref<ShortcutActionId>();
provide(OpenShortcutSettingsKey, (action) => {
  settingsShortcutAction.value = action;
  showSettings.value = true;
});
watch(showSettings, (open) => {
  if (!open) settingsShortcutAction.value = undefined;
});

type SubmitPayload = {
  text: string;
  attachments: PromptAttachment[];
  restoreText?: string;
  editText?: string;
  restoreEntries?: AttachmentEntry[]; snapshot?: ComposerDocumentSnapshot;
  skills?: { name: string; path?: string }[];
  forceQueue?: boolean;
};
const forcedUpgradeVisible = ref(false);
const forcedUpgradeDialogRef = ref<InstanceType<typeof ForcedUpgradeDialog> | null>(null);
const globalFeedbackTarget = ref<GlobalFeedbackTarget | null>(null);
function feedbackSessionHost(sessionId: string): string | undefined {
  const session = sessionsStore().sessions.find(entry => entry.id === sessionId);
  if (session !== undefined) return session.hostId;
  return sessionId === activeSessionId.value ? visibleWorkspace.value?.hostId : undefined;
}

function supportsSessionFeedback(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false;
  return hostsStore().supportsFeedback(feedbackSessionHost(sessionId));
}

const supportsReplyFeedback = computed(() => supportsSessionFeedback(activeSessionId.value));
const supportsSessionUpload = computed(() => supportsSessionFeedback(globalFeedbackTarget.value?.sessionId));

const desktopFeedback = useDesktopFeedback({
  signedIn: () => signedIn.value,
  accountId: () => managedUserInfo.value?.userId,
  openLogin,
  sessionHost: feedbackSessionHost,
  hostAccounts: () => hostsStore().accounts,
  hostUserId: async (hostId) => {
    const account = await getDeviceApi(hostId).getUserInfo();
    return account.kind === 'ok' ? account.userInfo.userId : undefined;
  },
  openHostLogin: (hostId) => hostsStore().openLogin(hostId),
});
provide(DesktopFeedbackKey, desktopFeedback);
watch(desktopFeedback.accountEpoch, () => { globalFeedbackTarget.value = null; }, { flush: 'sync' });

function openGlobalFeedback(source: GlobalFeedbackTarget['source']): void {
  if (globalFeedbackTarget.value !== null) return;
  if (!desktopFeedback.requireLogin()) {
    track('global_feedback_dialog', { action: 'blocked', source, host_kind: 'none' });
    return;
  }
  desktopFeedback.closePopover(undefined, 'opened_dialog');
  const hasConversation = mainView.value === 'chat' && turns.value.some((turn) => turn.role === 'user');
  globalFeedbackTarget.value = {
    source,
    sessionId: hasConversation ? activeSessionId.value ?? undefined : undefined,
  };
}

const SKILL_WAIT_TIMEOUT_MS = 5_000;

async function openSettingsAt(apply: () => void): Promise<void> {
  if (showSettings.value) {
    showSettings.value = false;
    await nextTick();
  }
  settingsInitialTab.value = undefined;
  settingsShortcutAction.value = undefined;
  browserSettingsRequested.value = false;
  settingsBrowserSection.value = 'settings';
  apply();
  showSettings.value = true;
}

async function waitForWorkspaceSkills(): Promise<void> {
  if (skillsLoaded.value) return;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SKILL_WAIT_TIMEOUT_MS);
    stop = watch(skillsLoaded, (loaded) => {
      if (loaded) resolve();
    });
  });
  stop?.();
  clearTimeout(timer);
}

function openNewSessionFromInternalPage(options: NewSessionOptions): void {
  handleCreateSession();
  void (async () => {
    await nextTick();
    if (options.modelId !== undefined) {
      const modelId = activeModels.value.find((model) => model.id === options.modelId)?.id;
      if (modelId !== undefined) await selectModel(modelId);
    }
    if (options.prompt === undefined && options.skillId === undefined) return;
    let skill: { name: string; path: string } | undefined;
    if (options.skillId !== undefined) {
      await waitForWorkspaceSkills();
      skill = skills.value.find((item) => item.name === options.skillId);
    }
    const text = newSessionComposerText({ prompt: options.prompt, skill });
    if (text !== '') conversationPaneRef.value?.loadComposerForEdit(text);
    conversationPaneRef.value?.focusComposer();
  })();
}

const internalPageHandlers: InternalPageHandlers = {
  signedIn: () => signedIn.value,
  openLogin: () => openLogin(),
  openSettings: (tab) => {
    void openSettingsAt(() => { settingsInitialTab.value = tab; });
  },
  openPlugins: (target) => {
    if ('pluginId' in target) {
      openPluginSettings(target.pluginId);
    } else if (target.view === 'installed') {
      openPluginSettings();
    } else {
      openMarketplacePlugins();
    }
  },
  openNewSession: openNewSessionFromInternalPage,
};
const internalPage = provideInternalPage(internalPageHandlers);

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
watch([activeSessionId, mainView, signedIn, anyOverlayOpen], () => {
  if (!signedIn.value) return;
  desktopFeedback.closePopover(undefined, anyOverlayOpen.value ? 'opened_dialog' : mainView.value !== 'chat' ? 'left_chat' : 'switched_session');
});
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
  }),
);
const browserFloatingOccluded = computed(() =>
  isBrowserHostFloatingOccluded({
    inAppMenuOpen: inAppMenuOpen.value,
    inAppTooltipOpen: inAppTooltipOpen.value,
  }),
);


async function confirmLogout(): Promise<void> {
  await confirm({
    title: t('sidebar.logoutConfirmTitle'),
    message: t('sidebar.logoutConfirmMessage'),
    variant: 'danger',
    action: async () => {
      await logout();
      refreshUpgradeRegion();
    },
  });
}

function openBrowserSettings(section: BrowserSettingsSection): void {
  settingsInitialTab.value = undefined;
  browserSettingsRequested.value = true;
  settingsBrowserSection.value = section;
  showSettings.value = true;
}

async function openBrowserUrlFromSettings(url: string): Promise<void> {
  showSettings.value = false;
  settingsInitialTab.value = undefined;
  settingsBrowserSection.value = 'settings';
  await nextTick();
  await panelTabsRef.value?.openBrowserUrl(url);
}

provide(OpenFileLinkKey, (target, open) => openFileOrLocalHtml(target, localHtmlOpener, status.value.cwd, open));
const openSessionFromMention = (sessionId: string): void => {
  void openSessionLink(sessionId, 'mention');
};
provide(OpenSessionLinkKey, () => (sessionMentions.value ? openSessionFromMention : undefined));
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

function onAttachmentOpen(target: { url: string; fileId?: string; name: string; mediaType?: string; kind?: string; sessionId?: string }): void {
  if (target.kind === 'image' || target.kind === 'video') {
    const media = { kind: target.kind, url: target.url, name: target.name, fileId: target.fileId, sessionId: target.sessionId } as ToolMedia;
    const gallery = collectTurnAttachmentImages(turns.value, (turn) => {
      const snapshot = composerSnapshotFromMetadata(turn.clientMetadata);
      return new Set(
        (snapshot?.attachments ?? [])
          .filter((entry) => entry.purpose === 'browser-screenshot')
          .map((entry) => `${entry.sessionId ?? ''}:${entry.fileId}`),
      );
    });
    const inGallery = gallery.some(
      (item) =>
        (media.fileId !== undefined && item.fileId === media.fileId && item.sessionId === media.sessionId) ||
        (media.url !== '' && item.url === media.url),
    );
    onOpenMedia({ media, images: inGallery ? gallery : undefined });
    return;
  }
  const fileId = target.fileId;
  if (fileId === undefined) return;
  void openFileAttachment(getKimiWebApi(), fileId, target.name, target.mediaType).then((result) => {
    if (result !== 'unsupported') return;
    showActionToast({ kind: 'attachmentOpen', name: target.name || fileId });
  });
}

const { sessionAdminBatchRunning, runSessionAdminBatch } = useSessionAdminBatch();

async function confirmDeleteWorkspace(id: string): Promise<void> {
  const sessionIds = allSessions.value
    .filter((s) => workspaces.sessionBelongsToWorkspace(s, id))
    .map((s) => s.id);
  const confirmed = await confirm({
    title: t('sidebar.removeWorkspace'),
    message: removeWorkspaceMessage(id, t),
    confirmLabel: t('workspace.removeAction'),
    variant: 'danger',
    action: async () => {
      await deleteWorkspace(id);
    },
  });
  if (!confirmed) return;
  if (workspacesView.value.some((w) => w.id === id)) return;
  for (const sessionId of sessionIds) {
    terminalStore.destroySession(sessionId);
  }
  terminalStore.destroySession(terminalBucketKey('', id));
}

async function handleUpdateConfig(patch: AppConfigPatch): Promise<void> {
  configSaving.value = true;
  try {
    const saved = await updateConfig(patch);
    if (saved) {
      await checkAuth();
    }
  } finally {
    configSaving.value = false;
  }
}

async function handleStartOAuthLogin(region?: OAuthRegion) {
  return startOAuthLogin(region);
}

async function handlePollOAuthLogin() {
  return pollOAuthLogin();
}

async function handleCancelOAuthLogin() {
  return cancelOAuthLogin();
}

async function handleGetOAuthRegion() {
  return getOAuthRegion();
}

const hostLoginId = computed(() => hostsStore().loginHostId);
function finishHostLogin(hostId: string): void {
  desktopFeedback.clearHostAccount(hostId);
  hostsStore().finishLogin();
}
const hostLoginTitle = computed(() => {
  const hostId = hostLoginId.value;
  return hostId === null ? undefined : t('login.hostTitle', { name: hostsStore().hostLabel(hostId, t) });
});

async function handleWizardLoginSuccess(): Promise<void> {
  completeOnboarding();
  await checkAuth();
  await load();
  refreshUpgradeRegion();
}

async function handleEditMessage(payload: {
  text: string;
  attachments?: TurnAttachment[];
  turnId: string;
  snapshot?: ComposerDocumentSnapshot;
}): Promise<void> {
  const result = await undo(payload.turnId);
  if (result === null) return;
  await nextTick();
  conversationPaneRef.value?.loadComposerForEdit(payload.text, payload.attachments, undefined, payload.snapshot);
  conversationPaneRef.value?.notifyUndone();
}

async function handleInterrupt(): Promise<void> {
  await abortCurrentPrompt();
}

async function handleContinue(): Promise<void> {
  const gateSid = activeSessionId.value;
  if (!gateSid) return;
  const verdict = await ensureChatReady();
  if (verdict !== 'ok') {
    if (verdict !== 'server-auth-required') await actOnGateVerdict(verdict);
    return;
  }
  if (activeSessionId.value !== gateSid) return;
  ++sendGeneration;
  await continueSession(gateSid);
}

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
  const comment = payload.action === 'comment' ? payload.comment : undefined;
  if (conversationPaneRef.value?.insertComposerQuote(payload.quote, comment, quoteSource) !== true) {
    pendingQuoteInserts.value = [
      ...pendingQuoteInserts.value,
      { quote: payload.quote, comment, source: quoteSource, sessionId: activeSessionId.value },
    ];
  }
}

type ScreenshotCaptureBridgeResult =
  | { status: 'ok'; pngBytes: Uint8Array; comment: string; captureId: string }
  | { status: 'completed' }
  | { status: 'cancelled' }
  | { status: 'denied' }
  | { status: 'error'; reason: string; captureId?: string };

let screenshotInFlight = false;
let awaitingHotkeyScreenshotResult = false;
let hotkeyScreenshotTargetSessionId: string | undefined;
let lastConsumedScreenshotCaptureId: string | undefined;
const pendingScreenshotInserts = ref<Array<{ file: File; comment: string; sessionId: string | undefined }>>([]);

watch(
  () => [activeSessionId.value, conversationPaneRef.value?.hasInsertableComposer() ?? false, allSessions.value.map((session) => session.id).join('\n')] as const,
  ([sid, ready, sessionIds]) => {
    if (pendingScreenshotInserts.value.length === 0) return;
    const known = new Set(sessionIds.split('\n').filter(Boolean));
    const remaining: typeof pendingScreenshotInserts.value = [];
    for (const item of pendingScreenshotInserts.value) {
      if (item.sessionId !== undefined && !known.has(item.sessionId)) {
        pushWarning({ severity: 'warning', title: t('composer.screenshotSessionGone') });
        continue;
      }
      if (!ready || item.sessionId !== sid) {
        remaining.push(item);
        continue;
      }
      if (conversationPaneRef.value?.insertScreenshotAnnotation(item.file, item.comment) !== true) remaining.push(item);
    }
    pendingScreenshotInserts.value = remaining;
  },
);

function consumeScreenshotResult(result: ScreenshotCaptureBridgeResult, targetSessionId: string | undefined): void {
  const captureId = result.status === 'ok' ? result.captureId : result.status === 'error' ? result.captureId : undefined;
  if (captureId !== undefined && captureId !== '' && captureId === lastConsumedScreenshotCaptureId) return;
  if (captureId !== undefined && captureId !== '') lastConsumedScreenshotCaptureId = captureId;
  if (result.status === 'ok') {
    const bytes = new Uint8Array(result.pngBytes.byteLength);
    bytes.set(result.pngBytes);
    const file = new File([bytes.buffer], `screenshot-${Date.now()}.png`, { type: 'image/png' });
    const comment = result.comment.trim();
    const canInsertNow = targetSessionId === activeSessionId.value
      && conversationPaneRef.value?.hasInsertableComposer() === true;
    if (!canInsertNow || conversationPaneRef.value?.insertScreenshotAnnotation(file, comment) !== true) {
      pendingScreenshotInserts.value = [
        ...pendingScreenshotInserts.value,
        { file, comment, sessionId: targetSessionId },
      ];
    } else {
      conversationPaneRef.value?.focusComposer();
    }
  } else if (result.status === 'error') {
    pushWarning({ severity: 'warning', title: t('composer.screenshotFailed') });
  }
}

async function handleScreenshot(): Promise<void> {
  const bridge = (
    window as { kimiDesktop?: { captureScreenshot?: () => Promise<ScreenshotCaptureBridgeResult> } }
  ).kimiDesktop;
  if (typeof bridge?.captureScreenshot !== 'function' || screenshotInFlight) return;
  const targetSessionId = activeSessionId.value;
  screenshotInFlight = true;
  try {
    consumeScreenshotResult(await bridge.captureScreenshot(), targetSessionId);
  } finally {
    screenshotInFlight = false;
  }
}

function armHotkeyScreenshot(): void {
  hotkeyScreenshotTargetSessionId = activeSessionId.value;
  awaitingHotkeyScreenshotResult = true;
}

function consumeHotkeyScreenshotResult(result: ScreenshotCaptureBridgeResult): void {
  if (!awaitingHotkeyScreenshotResult) return;
  awaitingHotkeyScreenshotResult = false;
  if (screenshotInFlight) return;
  consumeScreenshotResult(result, hotkeyScreenshotTargetSessionId);
}

const previewPanelRootEl = computed(() => panelTabsRef.value?.rootEl ?? null);
const activeQuotePath = computed(() => {
  const active = panel.activeTab.value;
  if (active?.type === 'file') return (active.payload as FileTabPayload).path;
  if (active?.type === 'files') {
    const sid = activeSessionId.value;
    return sid ? (filesStore().filePreviewTargetOf(sid)?.path ?? undefined) : undefined;
  }
  if (active?.type === 'diff') return filesStore().selectedDiffPath ?? undefined;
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

function toEditableAttachments(atts: PromptAttachment[]): TurnAttachment[] {
  const api = getKimiWebApi();
  return atts.map((a) => promptAttachmentToTurnAttachment(api, a));
}

async function actOnGateVerdict(verdict: ChatGateVerdict, restore?: () => void, targetSid?: string): Promise<void> {
  if (verdict === 'ok') return;
  const copy =
    verdict === 'login'
      ? { title: t('login.requiredTitle'), message: t('login.requiredMessage'), confirmLabel: t('login.goToLogin') }
      : verdict === 'upgrade'
        ? { title: t('login.upgradeRequiredTitle'), message: t('login.upgradeRequiredMessage'), confirmLabel: t('login.upgradeNow') }
        : verdict === 'pick-model'
          ? { title: t('login.pickModelTitle'), message: t('login.pickModelMessage'), confirmLabel: t('login.pickModelAction') }
          : {
              title: t('login.configureModelsTitle'),
              message: signedIn.value ? t('login.configureModelsMessage') : t('login.configureModelsGenericMessage'),
              confirmLabel: t('login.configureModelsAction'),
            };
  const confirmed = await confirm({ ...copy, variant: 'primary' });
  restore?.();
  if (!confirmed) return;
  if (verdict === 'login') openLogin();
  else if (verdict === 'upgrade') openUpgrade();
  else if (verdict === 'pick-model') void openModelPicker(targetSid);
  else openProviderSettings();
}

watch([sendFailureVerdict, isConfirmOpen], ([payload, confirmOpen]) => {
  if (payload === null || payload.verdict === 'ok') return;
  if (confirmOpen) return;
  dismissSendFailureVerdict();
  void actOnGateVerdict(payload.verdict, undefined, payload.sessionId);
});

async function passAuthGate(text: string, attachments: PromptAttachment[], restoreText?: string, restoreEntries?: AttachmentEntry[], snapshot?: ComposerDocumentSnapshot, preserveDraft = false): Promise<boolean> {
  const originSid = activeSessionId.value ?? undefined;
  const verdict = await ensureChatReady();
  if (verdict === 'ok') return true;
  if (verdict === 'server-auth-required') {
    if (!preserveDraft) restoreDraftAtOrigin(originSid, text, attachments, restoreText, restoreEntries, snapshot);
    return false;
  }
  await actOnGateVerdict(
    verdict,
    preserveDraft ? undefined : () => restoreDraftAtOrigin(originSid, text, attachments, restoreText, restoreEntries, snapshot),
  );
  return false;
}

async function passWorkspaceGateForCommand(text: string, attachments: PromptAttachment[] = [], restoreText?: string, restoreEntries?: AttachmentEntry[], snapshot?: ComposerDocumentSnapshot, preserveDraft = false): Promise<boolean> {
  if (activeSessionId.value || activeWorkspaceId.value) return true;
  const pick = await confirm({
    title: t('workspace.requiredTitle'),
    message: t('workspace.requiredMessage'),
    confirmLabel: t('conversation.addWorkspace'),
    variant: 'primary',
  });
  if (!preserveDraft) {
    conversationPaneRef.value?.loadComposerForEdit(restoreText ?? text, toEditableAttachments(attachments), restoreEntries, snapshot);
  }
  if (pick) requestWorkspaceDialog();
  return false;
}

async function passCommandGates(text: string, attachments: PromptAttachment[] = [], restoreText?: string, restoreEntries?: AttachmentEntry[], snapshot?: ComposerDocumentSnapshot, preserveDraft = false): Promise<boolean> {
  const originSid = activeSessionId.value;
  const originWsId = activeWorkspaceId.value;
  if (!(await passAuthGate(text, attachments, restoreText, restoreEntries, snapshot, preserveDraft))) return false;
  if (!(await passWorkspaceGateForCommand(text, attachments, restoreText, restoreEntries, snapshot, preserveDraft))) return false;
  if (activeSessionId.value !== originSid || activeWorkspaceId.value !== originWsId) {
    if (!preserveDraft) restoreDraftAtOrigin(originSid ?? undefined, text, attachments, restoreText, restoreEntries, snapshot);
    return false;
  }
  if (!useWorkspaceTrust().gateSubmitForTrust()) {
    if (!preserveDraft) restoreDraftAtOrigin(originSid ?? undefined, text, attachments, restoreText, restoreEntries, snapshot);
    return false;
  }
  return true;
}

let sendGeneration = 0;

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

function enableSwarmMode(): void {
  if (!swarmMode.value) toggleSwarmMode();
}

async function handleCommand(payload: { cmd: string; attachments: PromptAttachment[]; restoreText?: string; skillName?: string; skillPath?: string; restoreEntries?: AttachmentEntry[]; snapshot?: ComposerDocumentSnapshot; editText?: string; delivery?: 'steer' | 'queue'; preserveDraft?: boolean }): Promise<void> {
  const { cmd, attachments, restoreText, restoreEntries, snapshot, preserveDraft } = payload;
  if (cmd === '/feedback' && payload.skillName === undefined) {
    openGlobalFeedback('command');
    return;
  }
  if (payload.skillName === undefined && (await runPluginSlashCommand(cmd))) {
    return;
  }
  if (cmd === '/compact' || cmd.startsWith('/compact ')) {
    if (!(await passCommandGates(cmd, [], restoreText, restoreEntries, snapshot, preserveDraft))) return;
    const result = compact(commandArgumentText(cmd, snapshot) || undefined);
    if (result === undefined) {
      if (!preserveDraft) {
        conversationPaneRef.value?.loadComposerForEdit(restoreText ?? cmd, toEditableAttachments(attachments), restoreEntries, snapshot);
      }
      pushWarning({ severity: 'warning', title: t('commands.compact.requiresSession') });
      return;
    }
    if (result === 'duplicate' || result === 'compacting') {
      if (!preserveDraft) {
        conversationPaneRef.value?.loadComposerForEdit(restoreText ?? cmd, toEditableAttachments(attachments), restoreEntries, snapshot);
      }
      pushWarning({
        severity: 'warning',
        title: t(result === 'duplicate' ? 'commands.compactQueue.alreadyQueued' : 'commands.compactQueue.compacting'),
      });
    }
    return;
  }
  if (cmd === '/swarm' || cmd.startsWith('/swarm ')) {
    const arg = cmd.slice('/swarm'.length).trim();
    if (arg === 'on') enableSwarmMode();
    else if (arg === 'off') setSwarmMode(false);
    else if (arg) {
      const originSid = activeSessionId.value;
      if (!(await passCommandGates(cmd, attachments, restoreText, restoreEntries, snapshot))) return;
      enableSwarmMode();
      const prompt = createPromptEnvelope(commandPromptContent(cmd, attachments, snapshot));
      if (payload.delivery === 'steer') {
        const generation = ++sendGeneration;
        const outcome = await steerPrompt(prompt, payload.editText, originSid ?? undefined);
        if (outcome === 'rejected' || outcome === 'stopped') restoreDraftAfterUnsentPrompt(generation, originSid ?? undefined, cmd, attachments, restoreText, restoreEntries, snapshot);
        return;
      }
      const forceQueue = payload.delivery === 'queue';
      const generation =
        forceQueue || (wouldEnqueuePrompt() && !wouldSteerPrompt())
          ? sendGeneration
          : ++sendGeneration;
      const sid = activeSessionId.value;
      const outcome = await sendPrompt(
        prompt,
        payload.editText,
        forceQueue ? { recoverConflicts: true, forceQueue: true } : undefined,
      );
      if (outcome === 'rejected' || outcome === 'stopped') restoreDraftAfterUnsentPrompt(generation, sid ?? undefined, cmd, attachments, restoreText, restoreEntries, snapshot);
    }
    else void toggleSwarmMode();
    return;
  }
  if (cmd === '/tower' || cmd.startsWith('/tower ')) {
    const arg = cmd.slice('/tower'.length).trim();
    if (arg === 'on') {
      void setTowerMode(true);
    } else if (arg === 'off') {
      void setTowerMode(false);
    } else if (arg === '') {
      void toggleTowerMode();
    } else if (arg === 'status') {
      if (!(await passCommandGates(cmd, [], restoreText, restoreEntries, snapshot))) return;
      ++sendGeneration;
      void sendTowerPrompt(TOWER_STATUS_PROMPT);
    } else if (arg === 'teardown') {
      if (!(await passCommandGates(cmd, [], restoreText, restoreEntries, snapshot))) return;
      ++sendGeneration;
      void sendTowerPrompt(TOWER_TEARDOWN_PROMPT);
    } else {
      void setTowerMode(true, commandArgumentText(cmd, snapshot));
    }
    return;
  }
  if (cmd === '/goal' || cmd.startsWith('/goal ')) {
    const arg = cmd.slice('/goal'.length).trim();
    if (arg === 'pause' || arg === 'resume' || arg === 'cancel') controlGoal(arg);
    else if (arg) {
      if (!(await passCommandGates(cmd, attachments, restoreText, restoreEntries, snapshot))) return;
      const forceQueue = payload.delivery === 'queue';
      const generation =
        forceQueue || (payload.delivery !== 'steer' && wouldEnqueuePrompt() && !wouldSteerPrompt())
          ? sendGeneration
          : ++sendGeneration;
      const started = await createGoal(
        commandPromptContent(cmd, attachments, snapshot),
        payload.delivery || payload.editText
          ? { delivery: payload.delivery, editText: payload.editText }
          : undefined,
      );
      if (started.promptRejected || started.promptStopped === true || started.sessionId === null) {
        restoreDraftAfterUnsentPrompt(generation, started.sessionId ?? undefined, cmd, attachments, restoreText, restoreEntries, snapshot);
      }
    }
    else toggleGoalMode();
    return;
  }
  if (cmd === '/btw' || cmd.startsWith('/btw ')) {
    if (!activeSessionId.value) {
      conversationPaneRef.value?.loadComposerForEdit(restoreText ?? cmd, toEditableAttachments(attachments), restoreEntries, snapshot);
      pushWarning({ severity: 'warning', title: t('sideChat.requiresSession') });
      return;
    }
    const arg = cmd.slice('/btw'.length).trim();
    if (!arg) {
      toggleBtwPanel();
    } else {
      const sideChatFocus = armSideChatFocus();
      if (!(await passCommandGates(cmd, attachments, restoreText, restoreEntries, snapshot))) {
        sideChatFocus.focusWhenReady();
        return;
      }
      const generation = ++sendGeneration;
      try {
        const result = await panel.openSideChatTab(commandPromptContent(cmd, attachments, snapshot));
        if (!result.sent) restoreDraftAfterUnsentPrompt(generation, result.sessionId ?? undefined, cmd, attachments, restoreText, restoreEntries, snapshot);
      } finally { sideChatFocus.focusWhenReady(); }
    }
    return;
  }
  switch (cmd) {
    case '/new':
      setSessionIntent('slash_command');
      handleCreateSession();
      break;
    case '/fork':
      void forkSession();
      break;
    case '/reload':
      track('session_menu_action', { action: 'reload' });
      void reloadSession();
      break;
    case '/export':
      void exportSessionWithToast();
      break;
    case '/undo':
      void undo();
      break;
    default: {
      const space = cmd.indexOf(' ');
      const name = payload.skillName ?? stripSkillPrefix((space === -1 ? cmd : cmd.slice(0, space)).slice(1));
      const args = payload.skillName
        ? skillCommandArgs(cmd, payload.skillName, restoreText)
        : space === -1
          ? undefined
          : cmd.slice(space + 1).trim() || undefined;
      if (!name) break;
      const generation = ++sendGeneration;
      if (!(await passCommandGates(cmd, attachments, restoreText, restoreEntries, snapshot))) return;
      if (!activeSessionId.value && activeWorkspaceId.value) {
        const workspaceId = activeWorkspaceId.value;
        const { sessionId: createdId, activated } = await startSessionAndActivateSkill(
          workspaceId,
          name,
          args,
          attachments,
          snapshot,
          payload.skillPath,
        );
        if (!activated && (createdId !== null || activeWorkspaceId.value === workspaceId)) {
          restoreDraftAfterUnsentPrompt(generation, createdId ?? undefined, cmd, attachments, restoreText, restoreEntries, snapshot);
        }
      } else {
        const sid = activeSessionId.value;
        void activateSkill(name, args, attachments, undefined, { snapshot, skillPath: payload.skillPath }).then((ok) => {
          if (ok) return;
          restoreDraftAfterUnsentPrompt(generation, sid ?? undefined, cmd, attachments, restoreText, restoreEntries, snapshot);
        });
      }
      break;
    }
  }
}

let promptDispatchInFlight = 0;
let promptDispatchSequence = 0;

function beginPromptDispatch(): number {
  promptDispatchInFlight = ++promptDispatchSequence;
  return promptDispatchInFlight;
}

function releasePromptDispatch(owner: number): void {
  if (promptDispatchInFlight === owner) promptDispatchInFlight = 0;
}

async function handleSteer(payload: { text: string; attachments: PromptAttachment[]; restoreText?: string; editText?: string; restoreEntries?: AttachmentEntry[]; snapshot?: ComposerDocumentSnapshot; skills?: { name: string; path?: string }[] }): Promise<void> {
  if (promptDispatchInFlight !== 0) return;
  const owner = beginPromptDispatch();
  try {
    await handleSteerDispatch(payload, owner);
  } finally {
    releasePromptDispatch(owner);
  }
}

async function handleSteerDispatch(payload: { text: string; attachments: PromptAttachment[]; restoreText?: string; editText?: string; restoreEntries?: AttachmentEntry[]; snapshot?: ComposerDocumentSnapshot; skills?: { name: string; path?: string }[] }, owner: number): Promise<void> {
  const generation = ++sendGeneration;
  const gateSid = activeSessionId.value;
  const restore = () => {
    if (generation === sendGeneration) restoreDraftAtOrigin(gateSid ?? undefined, payload.text, payload.attachments, payload.restoreText, payload.restoreEntries, payload.snapshot);
  };
  const verdict = await ensureChatReady();
  if (verdict !== 'ok') {
    if (verdict !== 'server-auth-required') await actOnGateVerdict(verdict);
    restore();
    return;
  }
  if ((activeSessionId.value ?? undefined) !== gateSid) { restore(); return; }
  const prompt = createPromptEnvelope({ text: payload.text, attachments: payload.attachments, skills: payload.skills, snapshot: payload.snapshot });
  releasePromptDispatch(owner);
  conversationPaneRef.value?.clearComposerAfterDispatch(payload.snapshot);
  const outcome = await steerPrompt(prompt, payload.editText ?? payload.restoreText);
  if (outcome === 'rejected' || outcome === 'stopped') restoreDraftAfterUnsentPrompt(generation, gateSid ?? undefined, payload.text, payload.attachments, payload.restoreText, payload.restoreEntries, payload.snapshot);
}

async function handleSteerQueued(promptId: string): Promise<void> {
  const gateSid = activeSessionId.value ?? undefined;
  const verdict = await ensureChatReady();
  if (verdict !== 'ok') {
    if (verdict !== 'server-auth-required') await actOnGateVerdict(verdict);
    return;
  }
  if ((activeSessionId.value ?? undefined) !== gateSid) return;
  sendGeneration++;
  void steerQueued(promptId);
}

function restoreDraftAtOrigin(originSid: string | undefined, text: string, attachments: PromptAttachment[], restoreText?: string, restoreEntries?: AttachmentEntry[], snapshot?: ComposerDocumentSnapshot): void {
  restoreSendDraftAtOrigin(originSid || undefined, { text: restoreText ?? text, attachments, restoreEntries, snapshot }, {
    activeSessionId: () => activeSessionId.value || undefined,
    composer: () => {
      const pane = conversationPaneRef.value;
      if (!pane) return null;
      return {
        isComposerEmpty: () => pane.isComposerEmpty(),
        loadRecoveredDraft: (draft) => pane.loadComposerForEdit(draft.text, toEditableAttachments(draft.attachments ?? []), draft.restoreEntries, draft.snapshot),
      };
    },
  });
}

function restoreDraftAfterUnsentPrompt(generation: number, originSid: string | undefined, text: string, attachments: PromptAttachment[], restoreText?: string, restoreEntries?: AttachmentEntry[], snapshot?: ComposerDocumentSnapshot): void {
  if (generation !== sendGeneration) return;
  restoreDraftAtOrigin(originSid, text, attachments, restoreText, restoreEntries, snapshot);
}

async function handleSubmit(payload: SubmitPayload): Promise<void> {
  if (promptDispatchInFlight !== 0) return;
  const owner = beginPromptDispatch();
  try {
    await handleSubmitDispatch(payload, owner);
  } finally {
    releasePromptDispatch(owner);
  }
}

async function handleSubmitDispatch(payload: SubmitPayload, owner: number): Promise<void> {
  const gateSid = activeSessionId.value;
  const gateWsId = activeWorkspaceId.value;
  if (!(await passAuthGate(payload.text, payload.attachments, payload.restoreText, payload.restoreEntries, payload.snapshot))) return;
  if (activeSessionId.value !== gateSid || activeWorkspaceId.value !== gateWsId) {
    restoreDraftAtOrigin(gateSid ?? undefined, payload.text, payload.attachments, payload.restoreText, payload.restoreEntries, payload.snapshot);
    return;
  }
  const prompt = createPromptEnvelope({
    text: payload.text,
    attachments: payload.attachments,
    skills: payload.skills,
    snapshot: payload.snapshot,
  });
  const generation =
    payload.forceQueue || (wouldEnqueuePrompt() && !wouldSteerPrompt())
      ? sendGeneration
      : ++sendGeneration;
  const wsId = activeWorkspaceId.value;
  if (!activeSessionId.value && wsId) {
    releasePromptDispatch(owner);
    conversationPaneRef.value?.clearComposerAfterDispatch(payload.snapshot);
    const started = await startSessionAndSendPrompt(wsId, prompt);
    if (started.promptRejected || started.promptStopped === true || (started.sessionId === null && started.concurrent !== true)) {
      restoreDraftAfterUnsentPrompt(generation, started.sessionId ?? undefined, payload.text, payload.attachments, payload.restoreText, payload.restoreEntries, payload.snapshot);
    }
    return;
  }
  if (!activeSessionId.value && !wsId) {
    pendingWorkspaceSubmit.value = {
      prompt,
      restoreText: payload.restoreText,
      editText: payload.editText,
      restoreEntries: payload.restoreEntries,
    };
    const pick = await confirm({
      title: t('workspace.requiredTitle'),
      message: t('workspace.requiredMessage'),
      confirmLabel: t('conversation.addWorkspace'),
      variant: 'primary',
    });
    if (pick) {
      requestWorkspaceDialog();
    } else {
      dropPendingWorkspaceSubmit();
    }
    return;
  }
  const sid = activeSessionId.value;
  releasePromptDispatch(owner);
  conversationPaneRef.value?.clearComposerAfterDispatch(payload.snapshot);
  const outcome = await sendPrompt(
    prompt,
    payload.editText ?? payload.restoreText,
    { recoverConflicts: true, forceQueue: payload.forceQueue },
  );
  if (outcome === 'rejected' || outcome === 'stopped') restoreDraftAfterUnsentPrompt(generation, sid ?? undefined, payload.text, payload.attachments, payload.restoreText, payload.restoreEntries, payload.snapshot);
}

type WorkspaceDialogState =
  | { mode: 'create'; dirs: string[]; hostId?: string }
  | { mode: 'edit'; id: string; name: string; dirs: string[]; hostId?: string; primaryImmutable: boolean };

const workspaceDialog = ref<WorkspaceDialogState | null>(null);
const workspaceDialogBusy = ref(false);
const remoteHosts = computed(() => hostsStore().hosts);
const {
  folderPickerRequest,
  pickWorkspaceFolders,
  pickRemoteWorkspaceDirs,
  completeWorkspaceFolderPicker,
  cancelWorkspaceFolderPicker,
} = useWorkspaceFolderPicker();

function requestWorkspaceDialog(hostId?: string): void {
  workspaceDialog.value = { mode: 'create', dirs: [], hostId: hostId ?? defaultCreateHostId() };
}

function openWorkspaceEditor(ws: WorkspaceView): void {
  const full = workspaces.workspaces.find((w) => w.id === ws.id);
  workspaceDialog.value = {
    mode: 'edit',
    id: ws.id,
    name: full?.name ?? ws.name,
    dirs: [ws.root, ...(full?.additionalDirs ?? [])],
    hostId: ws.hostId,
    primaryImmutable: full?.kind !== 'managed',
  };
}

async function importProjectConfigDirs(primary: string, hostId?: string): Promise<string[] | undefined> {
  return fetchWorkspaceProjectConfigDirs(primary, hostId);
}

async function pickMoreWorkspaceDirs(): Promise<string[]> {
  return pickWorkspaceDirectoryWithFallback({
    title: t('workspace.dialog.addDirs'),
    fallback: () => pickWorkspaceFolders(),
  });
}

function closeWorkspaceDialog(): void {
  const dialog = workspaceDialog.value;
  workspaceDialog.value = null;
  if (dialog?.mode === 'create') {
    workspaces.resetCreateWorkspaceAttempt();
    dropPendingWorkspaceSubmit();
  }
}

async function onWorkspaceDialogSubmit(payload: { name: string; dirs: string[]; hostId?: string; projectConfigDirs: string[] }): Promise<void> {
  const dialog = workspaceDialog.value;
  if (dialog === null) return;
  workspaceDialogBusy.value = true;
  try {
    if (dialog.mode === 'create') {
      const created = await createWorkspace({ paths: payload.dirs, name: payload.name, hostId: payload.hostId });
      if (created === undefined) return;
      await completeWorkspaceCreation();
      track('native_feature_used', { feature: 'workspace_picker' });
    } else {
      const current = workspaces.workspaces.find((w) => w.id === dialog.id);
      const saved = await saveWorkspace({
        id: dialog.id,
        ...(payload.name !== (current?.name ?? dialog.name) ? { name: payload.name } : {}),
        additionalDirs: payload.dirs.slice(1),
        primary: payload.dirs[0],
        projectConfigDirs: payload.projectConfigDirs,
      });
      if (!saved) return;
    }
    workspaceDialog.value = null;
  } finally {
    workspaceDialogBusy.value = false;
  }
}

async function handleAddWorkspace(root: string): Promise<void> {
  const added = await addWorkspace(root);
  if (!added) {
    addWorkspaceError.value = t('workspace.addFailed');
    showAddWorkspace.value = true;
  }
}

async function handleDropWorkspacePaths(paths: string[]): Promise<void> {
  for (const path of paths) {
    const added = await addWorkspace(path);
    if (!added) {
      addWorkspaceError.value = t('workspace.addFailed');
      showAddWorkspace.value = true;
      break;
    }
    track('native_feature_used', { feature: 'workspace_drop' });
  }
}

async function openWorkspaceByRoot(root: string, newChat = false): Promise<void> {
  if (newChat) {
    handleCloseAddWorkspace();
    await nextTick();
  }
  const existing = openMostRecentWorkspaceByRoot(root, newChat);
  if (existing) {
    if (newChat) focusComposerAfterDraft();
    return;
  }
  const added = newChat ? await addWorkspaceByPath(root) : await addWorkspace(root);
  if (!added) {
    addWorkspaceError.value = t('workspace.addFailed');
    showAddWorkspace.value = true;
  } else if (newChat && activeWorkspaceId.value) {
    openWorkspaceDraft(activeWorkspaceId.value, { entry: 'newChat' });
    focusComposerAfterDraft();
  }
}

function focusComposerAfterDraft(): void {
  void nextTick(() => {
    conversationPaneRef.value?.focusComposer();
  });
}

function openSettingsFromButton(): void {
  if (!showSettings.value) runShortcutAction('openSettings', 'button');
}

function setColorSchemeFromSettings(
  scheme: ColorScheme,
  sourcePanel: 'settings' | 'mobile_settings' = 'settings',
): void {
  setColorScheme(scheme);
  track('settings_changed', { key: 'theme', value: scheme, source_panel: sourcePanel });
}

function setFontScaleFromSettings(
  scale: FontScale,
  sourcePanel: 'settings' | 'mobile_settings' = 'settings',
): void {
  setFontScale(scale);
  track('settings_changed', { key: 'font-size', value: scale, source_panel: sourcePanel });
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
    const owner = browserApprovalBrowserIds.value.map(browserId => panel.browserTabOwner(browserId)).find(owner => owner?.sessionId === selection.sessionId);
    if (owner && (panel.activeTab.value?.id !== owner.tabId || !panel.panelVisible.value)) panel.withoutMotion(() => showBrowserTab(panel, owner.sessionId, owner.sessionId, owner.tabId));
  });
}

const mobileChatVisible = ref(false);
const mobileAppShellRef = ref<InstanceType<typeof MobileAppShell> | null>(null);
const mobileAddWorkspaceError = ref<string | null>(null);

function handleMobileSelectSession(sessionId: string): void {
  handleSelectSession({ sessionId, source: 'sidebar' });
}

function handleMobileNewSession(): void {
  runShortcutAction('newSession', 'button');
}

async function handleMobileAddWorkspaces(paths: string[]): Promise<boolean> {
  mobileAddWorkspaceError.value = null;
  for (const root of paths) {
    const added = await addWorkspace(root);
    if (!added) {
      mobileAddWorkspaceError.value = t('workspace.addFailed');
      return false;
    }
  }
  return true;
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
        'panel-expanded': panel.panelExpanded.value,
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
      @toggle-sidebar="runShortcutAction('toggleSidebar', 'button')"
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
        @create="runShortcutAction('newSession', 'button')"
        @create-in-workspace="handleCreateSessionInWorkspace($event)"
        @add-workspace="requestWorkspaceDialog()"
        @edit-workspace="openWorkspaceEditor($event)"
        @add-workspace-paths="void handleDropWorkspacePaths($event)"
        @generate-title="(id, done) => void regenerateSessionTitle(id).then(done)"
        @delete-workspace="confirmDeleteWorkspace($event)"
        @open-settings="openSettingsFromButton"
        @open-feedback="openGlobalFeedback('user_menu')"
        @login="openLogin"
        @collapse="runShortcutAction('toggleSidebar', 'button')"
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
      :attention-by-session="attentionBySession"
      :unread-by-session="unreadBySession"
      :pinned-ids="pinnedSessionIds"
      :status="status"
      :session-title="activeSessionTitle"
      :workspace-name="visibleWorkspace?.name ?? ''"
      :user-avatar="managedUserInfo?.avatar ?? ''"
      :add-project-error="mobileAddWorkspaceError"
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
      @fork="void forkSession()"
      @open-side-chat="toggleBtwPanel"
    />

    <ConversationPane
      ref="conversationPaneRef"
      v-show="mainView === 'chat' && activePluginPageKey === null && (!isMobile || mobileChatVisible)"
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
      @submit="handleSubmit($event)"
      @steer="handleSteer($event)"
      @login="openLogin()"
      @command="handleCommand"
      @interrupt="handleInterrupt"
      @continue="handleContinue"
      @steer-queued="handleSteerQueued"
      @toggle-pin="togglePinFromHeader"
      @configure-model="openProviderSettings()"
      @open-media="onOpenMedia"
      @edit-message="handleEditMessage"
      @quote-action="handleQuoteAction"
      @screenshot="handleScreenshot"
    />

    <!-- Session admin page (/admin/sessions): a full-pane main view switched
         with ConversationPane via v-show so the chat keeps its state. -->
    <SessionAdminView
      v-show="mainView === 'sessionAdmin' && activePluginPageKey === null"
      :batch-running="sessionAdminBatchRunning"
      @archive-sessions="(ids) => void runSessionAdminBatch('archive', ids)"
      @restore-sessions="(ids) => void runSessionAdminBatch('restore', ids)"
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
    />

    <PanelTabs
      v-if="!isMobile || panel.panelVisible.value || panelHasTermTabs"
      v-show="activePluginPageKey === null"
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
      @open-browser-settings="openBrowserSettings"
      :on-quote-action="handleQuoteAction"
      @mouseup="onPreviewQuoteMouseup"
      @pointerdown="onPreviewQuotePointerdown"
    />

    <IconButton
      v-if="!isMobile && activePluginPageKey === null && panel.panelAllowed.value"
      class="right-panel-toggle"
      size="sm"
      :label="rightPanelToggleLabel"
      :tooltip="rightPanelTooltip.text"
      :keys="rightPanelTooltip.keys"
      :aria-expanded="panel.panelVisible.value"
      @click="toggleRightPanel"
    >
      <Icon :name="panel.panelVisible.value ? 'panel-collapse-right' : 'panel-expand-right'" size="sm" />
      <span v-if="browserOutOfView" class="right-panel-live" aria-hidden="true"><StatusDot status="running" /></span>
    </IconButton>

    <IconButton
      v-if="!isMobile && (isMacosDesktop || (sidebarCollapsed && !hasCustomTitleBar))"
      class="sidebar-toggle-btn"
      size="sm"
      :label="sidebarToggleLabel"
      :tooltip="sidebarToggleTooltip.text"
      :keys="sidebarToggleTooltip.keys"
      @click="runShortcutAction('toggleSidebar', 'button')"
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
      @click="runShortcutAction('newSession', 'button')"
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
      :class="{ open: terminalOpen, moving: layoutMotion.terminalMoving.value && !terminalDragging }"
      role="region"
      :aria-label="t('terminal.panelAria')"
      :aria-hidden="!terminalOpen"
      :inert="!terminalOpen"
    >
      <TerminalResizeHandle
        v-if="terminalOpen"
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

    <TerminalDropZone v-if="terminalStore.available && !isMobile" />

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
      :initial-tab="browserSettingsRequested ? 'browser' : settingsShortcutAction ? 'shortcuts' : settingsInitialTab"
      :highlight-key="browserSettingsRequested || settingsShortcutAction ? undefined : settingsHighlightKey"
      :initial-browser-section="settingsBrowserSection"
      :initial-shortcut-action="settingsShortcutAction"
      @set-color-scheme="setColorSchemeFromSettings($event)"
      @set-font-scale="setFontScaleFromSettings($event)"
      @set-notify="setNotifyEnabled($event)"
      @set-notify-sound="setNotifySound($event)"
      @update-config="handleUpdateConfig($event)"
      @open-browser-url="openBrowserUrlFromSettings"
      @create-project="showSettings = false; settingsInitialTab = undefined; requestWorkspaceDialog($event)"
      @open-extensions="showSettings = false; settingsInitialTab = undefined; settingsBrowserSection = 'settings'; openExtensions()"
      @login="() => { showSettings = false; openLogin(); }"
      @logout="confirmLogout"
      @close="showSettings = false; settingsInitialTab = undefined; settingsBrowserSection = 'settings'"
    />
    </ErrorBoundary>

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
      :on-start-o-auth-login="handleStartOAuthLogin"
      :on-poll-o-auth-login="handlePollOAuthLogin"
      :on-cancel-o-auth-login="handleCancelOAuthLogin"
      :on-get-o-auth-region="handleGetOAuthRegion"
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
      @close="globalFeedbackTarget = null"
    />
    <LoginDialog
      v-if="showLogin || hostLoginId !== null"
      :key="hostLoginId ?? 'local'"
      :title="hostLoginTitle"
      :remote-host="hostLoginId !== null"
      :on-start-o-auth-login="hostLoginId !== null ? (region) => hostsStore().startLogin(region) : handleStartOAuthLogin"
      :on-poll-o-auth-login="hostLoginId !== null ? () => hostsStore().pollLogin() : handlePollOAuthLogin"
      :on-cancel-o-auth-login="hostLoginId !== null ? () => hostsStore().cancelLogin() : handleCancelOAuthLogin"
      :on-get-o-auth-region="hostLoginId !== null ? () => hostsStore().loginRegion() : handleGetOAuthRegion"
      @success="hostLoginId !== null ? finishHostLogin(hostLoginId) : handleLoginSuccess()"
      @close="hostLoginId !== null ? hostsStore().closeLogin() : (showLogin = false)"
    />
    <!-- Floating preview for tool-card media (image/video). The component
         teleports its own overlays, so mounting inside `.app` is safe. -->
    <MediaLightbox
      v-if="mediaLightbox"
      :media="mediaLightbox"
      :origin-img="mediaLightboxImg"
      :images="mediaLightboxImages"
      :index="mediaLightboxIndex"
      @close="
        mediaLightbox = null;
        mediaLightboxImg = null;
        mediaLightboxImages = undefined;
        mediaLightboxIndex = undefined;
      "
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
      :layout-sync-key="`${pluginDebugId ?? ''}:${panel.panelVisible.value}:${panel.panelExpanded.value}:${panel.previewPanelWidth.value}:${sidebarCollapsed}:${sessionColWidth}`"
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
.app:not(.mobile):not(.right-panel-open) :deep(.chat-header),
.app:not(.mobile):not(.right-panel-open) :deep(.session-admin .sa-head) {
  padding-right: calc(var(--panel-head-inset) + var(--icon-button-sm) + var(--space-2));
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
