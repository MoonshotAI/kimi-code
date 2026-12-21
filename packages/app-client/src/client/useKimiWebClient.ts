
import { computed, h, watch, type Component } from 'vue';
import { getClientApi } from './api';
import { t } from './deps';
import { notifySessionDeleted, notifySessionDestroyed } from './sessionLifecycle';
import { dismissToastByKey, nextToastKey, onToast, toast, toastReplaceRevision } from './toast';
import { planAdminBatchToast, undoBatchDirectionOf, type AdminBatchToastPlan } from './adminBatchToast';
import type { ToastOptions } from '@moonshot-ai/app-ui';
import { getDraftPromotion } from './draftPromotion';
import {
  isBusinessMembershipRevokedCode,
  MANAGED_KIMI_CODE_PROVIDER_ID,
  type AppSessionWorktree,
  type ManagedWorkspace,
  type ManagedWorkspaceTarget,
  type SessionWorktreeRetryInput,
} from '@moonshot-ai/app-core/api';
import {
  type WorkspaceSortMode,
} from '@moonshot-ai/app-core/lib';
import type { ConnectIssue } from '@moonshot-ai/app-core/lib';
import { openArchivedSettings } from '../contracts';
import { isDesktop } from '@moonshot-ai/app-core/lib';
import {
  classifySessionEnvironment,
  type SessionEnvironmentKind,
} from '@moonshot-ai/app-core/lib';
import { buildApprovalBlock } from '@moonshot-ai/app-core/client';
import { permissionModeFromConfig } from '@moonshot-ai/app-core/lib';
import { safeRemove, STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { subagentDisplayName } from '@moonshot-ai/app-core/client';
import { sessionPlansOf } from '@moonshot-ai/app-core/client';
import { useAppearance, useSidebarTabs } from '@moonshot-ai/app-core/composables';
import { promptAttachmentToTurnAttachment, queuedContentAttachment } from './attachmentsToContent';
import type { ManagedMembership } from './types';
import { setConversationHooks, useConversations } from '../composables/useConversations';
import { useMainConversation } from '../composables/useMainConversation';
import { useMainTranscript } from '../composables/useMainTranscript';
import { usePromptPrediction } from '../composables/usePromptPrediction';
import { useMainTurnLifecycle } from '../composables/useMainTurnLifecycle';
import { useWorkspaceTrustState } from '../composables/useWorkspaceTrustState';
import { useWorkspaceSkillsRefresh } from '../composables/useWorkspaceSkillsRefresh';
import { useHostWorkspaceRefresh } from '../composables/useHostWorkspaceRefresh';
import { useSessionCleanup } from '../composables/useSessionCleanup';
import { useKimiConnection } from '../composables/useKimiConnection';
import { useSessionActivity } from '../composables/useSessionActivity';
import { useChatGate, useModelProvider } from '../composables/useModelProvider';
import { useConversationStatus } from '../composables/useConversationStatus';
import { useSessionNavigation, useSessionRoute, useSessionSelection } from '../composables/useSessionSelection';
import { useSideChat } from '../composables/useSideChat';
import { useTaskViews } from '../composables/useTaskViews';
import { usePromptPipeline } from '../composables/usePromptPipeline';
import { useSessionActions } from '../composables/useSessionActions';
import { useSessionWorktreeSync } from '../composables/useSessionWorktreeSync';
import { useModelSwitching } from '../composables/useModelSwitching';
import { createWorkspaceBoot } from './boot';
import { sessionReadScope } from './observationScope';
import { useConfirmDialog } from '../composables/useConfirmDialog';
import { useGoalActions } from '../composables/useGoalActions';
import { usePinnedOrdering } from '../composables/usePinnedOrdering';
import { useMainAgentState } from '../composables/useMainAgentState';
import { useWarningActions } from '../composables/useWarningActions';
import { useWorkspaceFiles } from '../composables/useWorkspaceFiles';
import { useWorkspaceLoader } from '../composables/useWorkspaceLoader';
import { useWorkspaceActions } from '../composables/useWorkspaceActions';
import { useWorkspaceNavigation } from '../composables/useWorkspaceNavigation';
import { useWorkspaceLifecycle } from '../composables/useWorkspaceLifecycle';
import { useWorkspaceViews } from '../composables/useWorkspaceViews';
import { useFlatSessions } from '../composables/useFlatSessions';
import { useWorkspaceRecency } from '../composables/useWorkspaceRecency';
import { useSessionViews } from '../composables/useSessionViews';
import { useSidebarSessionLists } from '../composables/useSidebarSessionLists';
import { useSessionMentionSearch } from '../composables/useSessionMentionSearch';
import { usePageEvents } from '../composables/usePageEvents';
import { useOnboarding } from '../composables/useOnboarding';
import { useDocumentBaseTitle } from '../composables/useDocumentBaseTitle';
import { useSessionHost } from '../composables/useSessionHost';
import { useSessionProfile } from '../composables/useSessionProfile';
import { toastWithManage, useWorktreeManageDialogs } from '../composables/useWorktreeManageDialogs';
import { persistComposerDraftSnapshot } from '../lib/composerDraftLifecycle';
import { configureWorkspaceHooks } from '../lib/workspaceHooks';
import { workspaceModeActions } from '../lib/workspaceModeActions';
import { useSessionAdmin } from './useSessionAdmin';
import { sessionsStore } from '../stores/sessions';
import { sessionListStore, setSessionListHooks } from '../stores/sessionList';
import { workspacesStore } from '../stores/workspaces';
import { approvalsStore } from '../stores/approvals';
import { modelsStore } from '../stores/models';
import { modeStore } from '../stores/mode';
import { warningsStore } from '../stores/warnings';
import { goalStore } from '../stores/goal';
import { configStore, setConfigHooks } from '../stores/config';
import { setUiPreferencesHooks } from '../stores/uiPreferences';
import { hostsStore, setHostsHooks } from '../stores/hosts';
import { tasksStore } from '../stores/tasks';
import { agentStatesStore } from '../stores/agentStates';
import { authStore, setAuthHooks } from '../stores/auth';
import { permissionsStore } from '../stores/permissions';
import { promptStore } from '../stores/prompt';
import { connectionStore } from '../stores/connection';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionShellStore } from '../stores/sessionShell';
import { worktreesStore } from '../stores/worktrees';
import { formatTime, sessionViewsStore } from '../stores/sessionViews';

const MAIN_AGENT_ID = 'main';

const appearance = useAppearance();
import type {
  AppCatalogProvider,
  AppConfig,
  AppGoal,
  AppModel,
  AppProvider,
  AppQuestionRequest,
  AppSession,
  SessionPlan,
  AppSkill,
  ApprovalDecision,
  ManagedUserInfo,
  ThinkingLevel,
} from '@moonshot-ai/app-core/api';
import type { CompactionStatus } from '@moonshot-ai/app-core/api';

import { countSwarmMembers } from '@moonshot-ai/app-core/client';
import type {
  ActivationBadges,
  ApprovalBlock,
  ConnectionState,
  PermissionMode,
  QueuedPromptView,
  Session,
  TodoView,
  UIQuestion,
  Workspace,
} from '@moonshot-ai/app-core/client/types';

export type { ColorScheme, FontScale } from '@moonshot-ai/app-core/composables';

const LEGACY_PREFERENCE_KEYS = [
  STORAGE_KEYS.codeFont,
  STORAGE_KEYS.accent,
  STORAGE_KEYS.theme,
  STORAGE_KEYS.notifyOnComplete,
  STORAGE_KEYS.notifyOnQuestion,
  STORAGE_KEYS.notifyOnApproval,
  STORAGE_KEYS.soundOnComplete,
];

export type {
  ManagedMembership,
  PromptAttachment,
} from './types';

const { observeNewSessionAgentState } = useMainAgentState();
const { isLocalManagedSession } = useSessionHost();
const { persistSessionProfile } = useSessionProfile();
const {
  mainConversations,
  auxiliaryConversations,
  hasPendingLocalWork,
} = useConversations();
const {
  mainConversationOf,
  mainTurnRunning,
  isMainCompactingOrStarting,
  activeMainConversation,
  sessionExecutionState,
  awaitSessionExecutionState,
  observeActiveMainConversation,
  observeDebugContext,
} = useMainConversation();
const { turns, activeModelContext, getFileUrl, getSessionMediaUrl } = useMainTranscript();
const {
  inFlight,
  isStartingFirstPrompt,
  turnActive,
  activeTurnError,
  activeTurnRetry,
  activeTurnEnd,
  working,
  activity,
  observeSessionBusyWindow,
} = useSessionActivity();
const {
  chatGateVerdict,
  ensureChatReady,
  sendFailureVerdict,
  dismissSendFailureVerdict,
} = useChatGate();

const { listenToPageEvents } = usePageEvents();
const { onboarded, setOnboarded, followOnboarding } = useOnboarding();
const { documentBaseTitle } = useDocumentBaseTitle();

const { pushOperationFailure } = useWarningActions();
const { observeSessionMoves, resolveImageUrl } = useWorkspaceFiles();
const { observeUnseenWorkspaces } = useWorkspaceLoader();
const { activeWorkspaceId, mergedWorkspaces } = useWorkspaceViews();
const { reconcileOrder, observeWorkspaceRecency } = useWorkspaceRecency();
const { sessionsForView, isMainTurnActive } = useSessionViews();
const { observeSessionWorktrees } = useSessionWorktreeSync();
const { ensureFlatSessions } = useFlatSessions();
const { unpinSessions, unpinWorkspace } = usePinnedOrdering();

const { forgetSession } = useSessionCleanup();

const connectIssue = computed<ConnectIssue | null>(() => authStore().connectIssue);

const {
  promptPrediction,
  promptPredictionHasTurn,
  promptPredictionPending,
  acceptPromptPrediction,
  handlePromptPredictionInput,
  handlePromptPredictionSubmit,
  observePromptPrediction,
} = usePromptPrediction();

observePromptPrediction();

const { mainConversationHooks, auxiliaryConversationHooks } = useMainTurnLifecycle();

const {
  connectEventsIfNeeded,
  conversationConnection,
  watchTaskOutput,
  unwatchTaskOutput,
  taskOutputOf,
} = useKimiConnection();

export { connectEventsIfNeeded };

setConversationHooks({
  connection: conversationConnection,
  auxiliary: auxiliaryConversationHooks,
  main: mainConversationHooks,
});

const { refreshSkillsForRoots, forgetWorkspaceSkillRoots } = useWorkspaceSkillsRefresh();
const { observeActiveHostModels } = useHostWorkspaceRefresh();

observeActiveHostModels();

observeDebugContext();

function toUiQuestion(q: AppQuestionRequest): UIQuestion {
  return {
    questionId: q.questionId,
    sessionId: q.sessionId,
    toolCallId: q.toolCallId,
    questions: q.questions.map((qi) => ({
      id: qi.id,
      question: qi.question,
      header: qi.header,
      body: qi.body,
      options: qi.options.map((o) => ({
        id: o.id,
        label: o.label,
        description: o.description,
      })),
      multiSelect: qi.multiSelect,
      allowOther: qi.allowOther,
      otherLabel: qi.otherLabel,
      otherDescription: qi.otherDescription,
    })),
  };
}

const workspace = computed<Workspace>(() => {
  const activeSession = sessionsStore().sessions.find((s) => s.id === sessionsStore().activeSessionId);
  const branch = activeSession ? activeSession.cwd.split('/').pop() ?? activeSession.cwd : 'main';
  return {
    name: 'kimi-code',
    branch,
  };
});

const sessions = computed<Session[]>(() => {
  const _trackedClock = sessionViewsStore().sessionTimeClock;
  return sessionsStore().sessions
    .toSorted((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .map((s) => ({
      id: s.id,
      title: s.title,
      time: formatTime(t, s.updatedAt),
      busy: isMainTurnActive(s.id, s.mainTurnActive),
      pendingInteraction: s.pendingInteraction,
      lastTurnReason: s.lastTurnReason,
      updatedAt: s.updatedAt,
      archived: s.archived,
      workspaceId: workspaceIdForSession(s),
      cwd: s.cwd,
    }));
});

const activeSessionId = computed<string>(() => sessionsStore().activeSessionId ?? '');

const skills = computed<AppSkill[]>(() => {
  const sid = sessionsStore().activeSessionId;
  if (sid) return modelProvider.skillsBySession.value[sid] ?? [];
  const wid = activeWorkspaceId.value;
  return wid ? (modelProvider.skillsByWorkspace.value[wid] ?? []) : [];
});

const skillsLoaded = computed<boolean>(() => {
  const sid = sessionsStore().activeSessionId;
  if (sid) return modelProvider.skillsFetchedBySession.value[sid] === true;
  const wid = activeWorkspaceId.value;
  return wid ? modelProvider.skillsFetchedByWorkspace.value[wid] === true : false;
});

const sideChat = useSideChat();

const {
  activeAppTasks,
  tasks,
  swarms,
  swarmMembersByToolCallId,
  findBashCommandForTask,
  taskClock,
} = useTaskViews();

observeSessionBusyWindow();

observeNewSessionAgentState();

observeActiveMainConversation();

function hasActiveLocalManagedWork(): boolean {
  if (!authStore().signedIn) return false;
  if (promptStore().isStartingFirstPrompt) {
    const defaultModel = modelsStore().defaultModel;
    const entry = defaultModel
      ? modelsStore().models.find((m) => m.id === defaultModel || m.model === defaultModel)
      : undefined;
    if (entry?.provider === MANAGED_KIMI_CODE_PROVIDER_ID) return true;
  }
  for (const session of sessionsStore().sessions) {
    if (!isLocalManagedSession(session.id)) continue;
    if (session.busy || mainTurnRunning(session.id) || hasPendingLocalWork(session.id)) {
      return true;
    }
  }
  return false;
}

const goal = computed<AppGoal | null>(() => {
  const sid = sessionsStore().activeSessionId;
  if (!sid) return null;
  return goalStore().goalBySession[sid] ?? null;
});

const todos = computed<TodoView[]>(() => {
  const sid = sessionsStore().activeSessionId;
  if (!sid) return [];
  return agentStatesStore()
    .todosOf(sid, MAIN_AGENT_ID)
    .map((item) => ({ title: item.title, status: item.status }));
});

const compaction = computed<CompactionStatus | null>(() => {
  const sid = sessionsStore().activeSessionId;
  if (!sid || !isMainCompactingOrStarting(sid)) return null;
  const startedAt = agentStatesStore().stateOf(sid, MAIN_AGENT_ID)?.compactingStartedAt;
  return { status: 'running', ...(startedAt === undefined ? {} : { startedAt }) };
});

const pendingCompaction = computed(() => {
  const sid = sessionsStore().activeSessionId;
  return sid === undefined ? undefined : promptStore().pendingCompactionBySession[sid];
});

const connection = computed<ConnectionState>(() => connectionStore().connection);

const loading = computed<boolean>(() => sessionShellStore().loading);
const sessionLoading = computed<boolean>(() => sessionShellStore().sessionLoading);
const loadingMoreMessages = computed<boolean>(() => activeMainConversation()?.loadingOlder ?? false);
const hasMoreMessages = computed<boolean>(() => activeMainConversation()?.view.hasMore === true);
const loadMoreMessagesError = computed<boolean>(() => activeMainConversation()?.loadOlderError ?? false);
const serverVersion = computed<string>(() => configStore().serverVersion);
const experimentalFlags = computed<Record<string, boolean>>(() => configStore().experimentalFlags);
const backend = computed<'v1' | 'v2'>(() => configStore().backend);
const dangerousBypassAuth = computed<boolean>(() => configStore().dangerousBypassAuth);

function clearDangerousBypassAuth(): void {
  configStore().dangerousBypassAuth = false;
}

const permission = computed<PermissionMode | undefined>(() => permissionsStore().forActive());
const thinking = computed<ThinkingLevel | undefined>(() => modeStore().thinking);
const planMode = computed<boolean>(() => modeStore().planMode);
const planArmed = computed<boolean>(() => modeStore().planArmed);
const swarmMode = computed<boolean>(() => modeStore().swarmMode);
const towerMode = computed<boolean>(() => modeStore().towerMode);
const goalMode = computed<boolean>(() => modeStore().goalMode);

const sessionPlans = computed<Record<string, SessionPlan>>(() => {
  const conversation = activeMainConversation();
  return conversation === null ? {} : sessionPlansOf(conversation.view.turns);
});

const activationBadges = computed<ActivationBadges>(() => {
  const swarmCounts = countSwarmMembers(swarms.value);
  return {
    plan: planMode.value,
    goal: goal.value && goal.value.status !== 'complete'
      ? {
          status: goal.value.status,
          turnsUsed: goal.value.turnsUsed,
          elapsedMs: goal.value.wallClockMs,
        }
      : null,
    swarm: swarmCounts.total > 0 ? swarmCounts : null,
  };
});

const queued = computed<QueuedPromptView[]>(() => {
  const sid = sessionsStore().activeSessionId;
  if (!sid) return [];
  const api = getClientApi();
  const local = (promptStore().queuedBySession[sid] ?? []).map((q): QueuedPromptView => ({
    id: q.id ?? q.text,
    text: q.text,
    attachmentCount: q.attachments?.length ?? 0,
    attachments: q.attachments?.map((a) => promptAttachmentToTurnAttachment(api, a)),
    editText: q.editText,
    snapshot: q.snapshot,
    editable: true,
  }));
  const mirrored = (promptStore().queueBySession[sid] ?? []).map((input): QueuedPromptView => {
    const attachments = input.content.flatMap((part) => queuedContentAttachment(api, sid, part));
    const displayText = input.clientMetadata?.['display_text'];
    const editText = input.clientMetadata?.['edit_text'];
    return {
      id: input.promptId,
      text: typeof displayText === 'string'
        ? displayText
        : input.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
      attachmentCount: attachments.length,
      attachments,
      editText: typeof editText === 'string' ? editText : undefined,
      snapshot: input.clientMetadata?.['kimi_code_composer'],
      editable: input.clientMetadata?.['kimi_code_composer'] !== undefined
        || ((input.skills?.length ?? 0) === 0 && attachments.every((attachment) => attachment.fileId !== undefined)),
    };
  });
  return [...local, ...mirrored];
});


const questions = computed<UIQuestion[]>(() => {
  const sid = sessionsStore().activeSessionId;
  if (!sid) return [];
  return (approvalsStore().questionsBySession[sid] ?? []).map(toUiQuestion);
});

const pendingApprovals = computed<
  { approvalId: string; block: ApprovalBlock; agentName?: string; toolCallId?: string }[]
>(() => {
  const sid = sessionsStore().activeSessionId;
  if (!sid) return [];
  const tasks = tasksStore().tasksOf(sid, 'main');
  return (approvalsStore().approvalsBySession[sid] ?? []).map((a) => ({
    approvalId: a.approvalId,
    block: buildApprovalBlock(a),
    agentName: a.agentId !== undefined && a.agentId !== 'main' ? subagentDisplayName(tasks, a.agentId) : undefined,
    toolCallId: a.toolCallId,
  }));
});

const modelProvider = useModelProvider();
const { gitInfo, changes, status } = useConversationStatus();

const presetCatalogProviders = computed<AppCatalogProvider[]>(() => modelsStore().catalogProviders);
const presetCatalogState = computed(() => modelsStore().catalogState);
const managedProviderStatus = computed<string | null>(() => authStore().managedProviderStatus);
const managedUserInfo = computed<ManagedUserInfo | null>(() => authStore().managedUserInfo);
const managedMembership = computed<ManagedMembership>(() => authStore().managedMembership);
const managedWorkspaces = computed<readonly ManagedWorkspace[]>(() => authStore().managedWorkspaces);
const managedWorkspacesLoading = computed<boolean>(() => authStore().managedWorkspacesLoading);
const managedWorkspacesError = computed<string | null>(() => authStore().managedWorkspacesError);
const hasBusinessWorkspace = computed<boolean>(() => authStore().hasBusinessWorkspace);
const recentWorkspaceKeys = computed<readonly string[]>(() => authStore().recentWorkspaceKeys);
const switchingWorkspaceKey = computed<string | null>(() => authStore().switchingWorkspaceKey);
const businessMembershipRevokedOpen = computed<boolean>(() => authStore().businessMembershipRevokedOpen);
const config = computed<AppConfig | null>(() => configStore().config);

const {
  sessionMentionsAvailable,
  sessionMentionCandidates,
  searchSessionMentions,
  sessionLinkTitle,
  loadSessionLinkTitle,
} = useSessionMentionSearch();

const {
  activeWorkspaceTrust,
  activeWorkspaceTrustError,
  activeWorkspaceTrustLoading,
  ensureWorkspaceTrust,
  trustWorkspace,
  observeWorkspace,
  observeActiveWorkspace,
} = useWorkspaceTrustState();

function workspaceIdForSession(s: { workspaceId?: string; cwd: string }): string {
  return workspacesStore().workspaceIdForSession(s);
}

function setWorkspaceSortMode(mode: WorkspaceSortMode): void {
  workspacesStore().setWorkspaceSortMode(mode);
}

function reorderWorkspaces(ids: string[]): void {
  workspacesStore().reorderWorkspaces(ids);
}

async function deleteWorkspace(id: string): Promise<void> {
  unpinWorkspace(id);
  try {
    await removeWorkspace(id);
  } finally {
    unpinWorkspace(id);
  }
}

watch(
  () => configStore().config,
  (config) => {
    if (config === null) return;
    permissionsStore().setDaemonDefault(permissionModeFromConfig(config.defaultPermissionMode));
  },
  { immediate: true },
);

watch(
  () =>
    [
      mergedWorkspaces.value.map((w) => w.id).join('\0'),
      sessionShellStore().loading,
      hostsStore().loaded && hostsStore().hosts.every((host) => host.status === 'ready'),
    ] as const,
  ([idsKey, loading, everyHostListed]) => {
    if (loading || !everyHostListed) return;
    const current = idsKey ? idsKey.split('\0') : [];
    reconcileOrder(current);
  },
);

observeActiveWorkspace();

const unreadBySession = computed<Record<string, boolean>>(
  () => sessionViewsStore().unreadBySession,
);

const {
  recentSessionsForWorkspace,
  flatSessions,
  flatSessionsHasMore,
  loadMoreFlatSessions,
  sidebarFlatSessions,
  sidebarFlatSessionsHasMore,
  ensureSidebarFlatSessions,
  loadMoreSidebarFlatSessions,
  doneSessions,
  doneSessionsHasMore,
  loadMoreDoneSessions,
} = useSidebarSessionLists();

const activeSessionArchived = computed<boolean>(() => {
  const id = sessionsStore().activeSessionId;
  if (!id) return false;
  return sessionsStore().sessions.find((s) => s.id === id)?.archived === true;
});

const { selectSession, openSessionLink, refreshSessionSidecars } = useSessionSelection();
const {
  leaveToDraft,
  leaveSession,
  openSessionAdmin,
  closeSessionAdmin,
  bindSessionRoute,
} = useSessionRoute();

const workspaceNavigation = useSessionNavigation();
const { openWorkspace, openWorkspaceDraft, openNewSessionDraft, openMostRecentWorkspaceByRoot } =
  useWorkspaceNavigation(workspaceNavigation);
const {
  deleteWorkspace: removeWorkspace,
  removeHostWorkspaces,
  handleUnavailableHosts,
} = useWorkspaceLifecycle(workspaceNavigation);
const { addWorkspaceByPath, createWorkspace, saveWorkspace, setWorkspacePrimary, renameWorkspace } = useWorkspaceActions({
  t,
  refreshWorkspaceSkills: refreshSkillsForRoots,
  navigation: workspaceNavigation,
});

const promptPipeline = usePromptPipeline();

observeSessionWorktrees();

const activeSessionWorktree = computed<AppSession['worktree']>(
  () => sessionsStore().sessions.find((session) => session.id === sessionsStore().activeSessionId)?.worktree,
);

const activeSessionEnvironment = computed<SessionEnvironmentKind>(() =>
  classifySessionEnvironment({ worktree: activeSessionWorktree.value }),
);

const sessionActions = useSessionActions();
const { selectModel, saveModelSelection, setSessionModel, setThinking } = useModelSwitching();

const workspaceBoot = createWorkspaceBoot({
  connectEventsIfNeeded,
  modelProvider,
  bindSessionRoute,
  leaveToDraft,
  unpinSessions,
  sessionSelection: useSessionSelection(),
  resumeObservationReads: () => {
    const sid = sessionsStore().activeSessionId;
    if (sessionReadScope.activate(sid) && sid !== undefined) {
      refreshSessionSidecars(sid, {
        skipStatus: sessionRuntimeStore().sessionStatusSettledBySession[sid] === true,
      });
    }
    observeWorkspace(activeWorkspaceId.value);
  },
});

const { confirm } = useConfirmDialog();
const { createGoal, controlGoal, editGoalObjective } = useGoalActions({ t, promptPipeline });

function installStoreHooks(): () => void {
  const resetWorkspaceHooks = configureWorkspaceHooks(persistSessionProfile);
  setConfigHooks({
    pushOperationFailure,
    pushConfigWarnings: warningsStore().pushConfigWarnings,
  });
  setUiPreferencesHooks({ pushOperationFailure });
  setAuthHooks({ reload: () => workspaceBoot.load(), pushOperationFailure });
  setHostsHooks({
    onHostsChanged: ({ removed, becameDisabled }) => {
      if (removed.length > 0) {
        const removedWorkspaces = removeHostWorkspaces(removed);
        for (const workspaceId of removedWorkspaces) {
          forgetWorkspaceSkillRoots(workspaceId);
          modelProvider.invalidateSkillsForWorkspace(workspaceId);
        }
        const removedSessions = sessionListStore().removeHostSessions(removed, removedWorkspaces);
        for (const sessionId of removedSessions) {
          modelProvider.invalidateSkillsForSession(sessionId);
          forgetSession(sessionId);
        }
      }
      if (becameDisabled.length > 0) {
        handleUnavailableHosts(becameDisabled);
      }
    },
  });
  setSessionListHooks({
    pushOperationFailure,
    onSessionsArchivedLocally: async (ids) => {
      const idSet = new Set(ids);
      for (const id of ids) forgetSession(id);
      const activeSessionId = sessionsStore().activeSessionId;
      if (activeSessionId !== undefined && idSet.has(activeSessionId)) {
        await leaveSession();
      }
    },
    onSessionDeletedLocally: async (id) => {
      persistComposerDraftSnapshot(id, '');
      forgetSession(id);
      sessionAdmin.dropSession(id);
      notifySessionDestroyed(id);
      notifySessionDeleted(id);
      if (sessionsStore().activeSessionId === id) await leaveSession();
    },
    notify: warningsStore().pushWarning,
  });
  return () => {
    resetWorkspaceHooks();
    setConfigHooks(null);
    setUiPreferencesHooks(null);
    setAuthHooks(null);
    setHostsHooks(null);
    setSessionListHooks(null);
  };
}

const sessionAdmin = useSessionAdmin({
  pushOperationFailure,
  applySessionsArchivedLocally: sessionListStore().applySessionsArchivedLocally,
});
watch(
  () => sessionShellStore().mainView,
  (view) => {
    if (view === 'sessionAdmin') sessionAdmin.ensureSeeded();
  },
);

type AppActionToastInput =
  | { kind: 'archive'; id: string; reopen?: boolean }
  | { kind: 'delete' }
  | { kind: 'export'; state: 'running' | 'done' }
  | { kind: 'adminBatch'; plan: AdminBatchToastPlan }
  | { kind: 'attachmentOpen'; name: string };

let latestActionToastKey = 0;

onToast((event) => {
  if (event.type === 'dismiss' && event.key === latestActionToastKey) {
    latestActionToastKey = 0;
  }
});

async function undoArchive(id: string, reopen: boolean, key: number): Promise<void> {
  if (reopen) {
    await sessionListStore().archiveSession(id);
    if (sessionsForView.value.some((s) => s.id === id)) return;
    notifySessionDestroyed(id);
    if (latestActionToastKey !== key) return;
    showActionToast({ kind: 'archive', id });
    return;
  }
  if (await sessionListStore().restoreSession(id)) {
    dismissToastByKey(key);
  }
}

async function undoAdminBatch(plan: AdminBatchToastPlan, key: number): Promise<void> {
  const direction = undoBatchDirectionOf(plan.direction);
  const outcome =
    direction === 'archive'
      ? await sessionAdmin.archiveSessions(plan.ids)
      : await sessionAdmin.restoreSessions(plan.ids);
  const nextPlan = planAdminBatchToast(direction, outcome);
  if (nextPlan === null || latestActionToastKey !== key) return;
  showActionToast({ kind: 'adminBatch', plan: nextPlan });
}

function archiveToastBody(id: string, reopen: boolean, key: number): Component {
  return () => {
    const undo = h(
      'button',
      { type: 'button', onClick: () => void undoArchive(id, reopen, key) },
      t('sidebar.archiveToastUndo'),
    );
    if (useSidebarTabs().sidebarTabs.value) {
      return [reopen ? t('sidebar.reopenToastLead') : t('sidebar.completeToastLead'), undo];
    }
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches) return [undo];
    return [
      undo,
      t('sidebar.archiveToastMid'),
      h(
        'button',
        { type: 'button', onClick: () => openArchivedSettings() },
        t('sidebar.archiveToastSettings'),
      ),
      t('sidebar.archiveToastTail'),
    ];
  };
}

function actionToastOptions(input: AppActionToastInput, key: number): ToastOptions {
  if (input.kind === 'archive') {
    return { layout: 'bar', mode: 'replace', body: archiveToastBody(input.id, input.reopen === true, key) };
  }
  if (input.kind === 'adminBatch') {
    const { plan } = input;
    return {
      layout: 'bar',
      mode: 'replace',
      title: `${t(plan.direction === 'archive' ? 'admin.batchDoneToast' : 'admin.batchReopenedToast', { n: plan.succeeded })}${plan.failed > 0 ? t('admin.batchFailedSuffix', { n: plan.failed }) : ''}`,
      actions: [{ label: t('admin.undo'), onClick: () => undoAdminBatch(plan, key) }],
    };
  }
  if (input.kind === 'delete') {
    return { layout: 'bar', mode: 'replace', title: t('sidebar.deleteToast') };
  }
  if (input.kind === 'attachmentOpen') {
    return { layout: 'bar', mode: 'replace', title: t('composer.attachmentOpenUnsupported', { name: input.name }), duration: 4000 };
  }
  return {
    layout: 'bar',
    mode: 'replace',
    title: input.state === 'running' ? t('commands.export.started') : t('commands.export.done'),
    running: input.state === 'running',
    variant: input.state === 'done' ? 'success' : 'info',
    duration: input.state === 'running' ? 60000 : 4000,
  };
}

function showActionToastWithKey(input: AppActionToastInput, key: number): void {
  latestActionToastKey = key;
  toast(actionToastOptions(input, key), key);
}

function showActionToast(input: AppActionToastInput): void {
  showActionToastWithKey(input, nextToastKey());
}

async function archiveSessionWithToast(id: string): Promise<void> {
  await sessionListStore().archiveSession(id);
  if (sessionsForView.value.some((s) => s.id === id)) return;
  notifySessionDestroyed(id);
  showActionToast({ kind: 'archive', id });
}

async function deleteWorktreeSessionWithToast(
  id: string,
  title: string,
  path: string,
  branch: string | undefined,
): Promise<boolean> {
  let branchRequested = false;
  const outcome = await useWorktreeManageDialogs().requestSessionDeletion(
    { sessionId: id, title, path, ...(branch === undefined ? {} : { branch }) },
    ({ deleteBranch }) => {
      branchRequested = deleteBranch;
      return sessionListStore().deleteSessionWithOptions(id, { removeWorktree: true, deleteBranch });
    },
  );
  if (!outcome.confirmed) return outcome.directoryMissing !== true;
  const result = outcome.value;
  if (result === null) return true;
  const worktrees = worktreesStore();
  if (result.worktree?.outcome === 'failed') {
    worktrees.recordSessionRemovalFailure({
      path,
      sessionTitle: title,
      branch,
      deleteBranch: branchRequested,
      reason: result.worktree.reason,
      output: result.worktree.output,
    });
    if (worktrees.loaded) void worktrees.load();
    toastWithManage(t('worktreeManage.toastSessionDirectoryKept'));
    return true;
  }
  if (worktrees.loaded) void worktrees.load();
  showActionToast({ kind: 'delete' });
  return true;
}

async function deleteSessionWithToast(
  id: string,
  opts?: { title?: string; worktree?: AppSessionWorktree },
): Promise<void> {
  const known =
    sessionsStore().sessions.find((s) => s.id === id) ?? sessionListStore().doneSessions.find((s) => s.id === id);
  const title = opts?.title ?? known?.title ?? id;
  const worktree = opts?.worktree ?? known?.worktree;
  if (worktree?.path !== undefined && classifySessionEnvironment({ worktree }) === 'worktree') {
    if (await deleteWorktreeSessionWithToast(id, title, worktree.path, worktree.branch)) return;
  }
  let deleted = false;
  const confirmed = await confirm({
    title: t('sidebar.deleteConfirmTitle'),
    message: t('sidebar.deleteConfirmMessage', { title }),
    confirmLabel: t('sidebar.deleteConfirmButton'),
    cancelLabel: t('common.cancel'),
    variant: 'danger',
    action: async () => {
      deleted = await sessionListStore().deleteSession(id);
    },
  });
  if (!confirmed || !deleted) return;
  showActionToast({ kind: 'delete' });
}

async function restoreSessionWithToast(id: string): Promise<void> {
  if (await sessionListStore().restoreSession(id)) {
    showActionToast({ kind: 'archive', id, reopen: true });
  }
}

let exportToastInFlight = false;

async function exportSessionWithToast(id?: string): Promise<void> {
  if (exportToastInFlight) return;
  exportToastInFlight = true;
  const key = nextToastKey();
  let runningRevision = toastReplaceRevision();
  let runningShown = false;
  const slowTimer = setTimeout(() => {
    if (toastReplaceRevision() === runningRevision) {
      showActionToastWithKey({ kind: 'export', state: 'running' }, key);
      runningRevision = toastReplaceRevision();
      runningShown = true;
    }
  }, 400);
  try {
    const ok = await sessionActions.exportSession(id);
    if (ok && !isDesktop) {
      if (toastReplaceRevision() === runningRevision && (!runningShown || latestActionToastKey === key)) {
        showActionToast({ kind: 'export', state: 'done' });
      }
    } else if (runningShown && latestActionToastKey === key && toastReplaceRevision() === runningRevision) {
      dismissToastByKey(key);
    }
  } finally {
    clearTimeout(slowTimer);
    exportToastInFlight = false;
  }
}

let stopKimiClient: (() => void) | null = null;

export function startKimiClient(): () => void {
  if (stopKimiClient !== null) return stopKimiClient;
  for (const key of LEGACY_PREFERENCE_KEYS) safeRemove(key);
  const stopPageEvents = listenToPageEvents();
  const stopObservers = [observeSessionMoves(), observeUnseenWorkspaces(), observeWorkspaceRecency()];
  const stopFollowingOnboarded = followOnboarding();
  const uninstallStoreHooks = installStoreHooks();
  sessionViewsStore().ensureSessionTimeClock();
  const stop = (): void => {
    if (stopKimiClient !== stop) return;
    stopKimiClient = null;
    stopPageEvents();
    for (const stopObserver of stopObservers) stopObserver();
    stopFollowingOnboarded();
    uninstallStoreHooks();
    sessionViewsStore().stopSessionTimeClock();
    workspaceBoot.cancel();
  };
  stopKimiClient = stop;
  return stop;
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopKimiClient?.();
    taskClock.dispose();
  });
}

export function useKimiWebClient() {
  if (stopKimiClient === null) throw new Error('Call startKimiClient() before useKimiWebClient().');

  return {
    workspace,
    sessions,
    activeSessionId,

    sessionMentionsAvailable,
    sessionMentionCandidates,
    searchSessionMentions,
    sessionLinkTitle,
    loadSessionLinkTitle,
    activeWorkspaceTrust,
    activeWorkspaceTrustError,
    activeWorkspaceTrustLoading,
    flatSessions,
    flatSessionsHasMore,
    flatSessionsLoadingMore: computed(() => sessionListStore().flatSessionsLoadingMore),
    sidebarFlatSessions,
    sidebarFlatSessionsHasMore,
    doneSessions,
    doneSessionsHasMore,
    doneSessionsLoadingMore: computed(() => sessionListStore().doneSessionsLoadingMore),
    activeSessionArchived,
    recentSessionsForWorkspace,
    draftEntry: computed(() => promptStore().draftEntry),
    draftEntryNonce: computed(() => promptStore().draftEntryNonce),
    mainView: computed(() => sessionShellStore().mainView),
    unreadBySession,

    turns,
    activeModelContext,
    tasks,
    activeAppTasks,
    findBashCommandForTask,
    auxiliaryConversations,
    getFileUrl,
    getSessionMediaUrl,
    todos,
    goal,
    sessionPlans,
    swarmMembersByToolCallId,
    activationBadges,
    compaction,
    status,
    unavailableModelBySession: computed(() => sessionRuntimeStore().unavailableModelBySession),
    changes,
    gitInfo,
    pendingApprovals,

    retainSessionExecution(sessionId: string): (() => void) & { ready: Promise<void> } {
      const entry = mainConversations.activate(sessionId, MAIN_AGENT_ID);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        mainConversations.deactivate(sessionId, MAIN_AGENT_ID);
      };
      return Object.assign(release, { ready: mainConversations.whenLoaded(entry) });
    },
    getSessionExecutionState: sessionExecutionState,
    awaitSessionExecutionState,
    connection,
    loading,
    sessionLoading,
    loadingMoreMessages,
    hasMoreMessages,
    loadMoreMessagesError,
    serverVersion,
    documentBaseTitle,
    backend,
    dangerousBypassAuth,
    experimentalFlags,
    clearDangerousBypassAuth,
    initialized: workspaceBoot.initialized,
    connectIssue,
    bootStage: workspaceBoot.bootStage,
    bootRetries: workspaceBoot.bootRetries,
    permission,
    thinking,
    planMode,
    planArmed,
    swarmMode,
    towerMode,
    goalMode,
    queued,
    promptPrediction,
    promptPredictionHasTurn,
    promptPredictionPending,
    acceptPromptPrediction,
    handlePromptPredictionInput,
    handlePromptPredictionSubmit,
    questions,
    activity,
    turnActive,
    activeTurnError,
    activeTurnRetry,
    activeTurnEnd,
    inFlight,
    working,
    isStartingFirstPrompt,

    models: modelProvider.models,
    recentModelIds: modelProvider.recentModelIds,
    providers: modelProvider.providers,

    fontScale: appearance.fontScale,
    setFontScale: appearance.setFontScale,

    colorScheme: appearance.colorScheme,
    setColorScheme: appearance.setColorScheme,

    onboarded,
    setOnboarded,

    load: workspaceBoot.load,
    selectSession,
    openSessionLink,
    openSessionAdmin: (workspaceId?: string) => {
      if (workspaceId !== undefined) {
        sessionAdmin.applyFilters({
          workspaceIds: [workspaceId],
          status: 'all',
          updatedFrom: '',
          updatedTo: '',
        });
      }
      openSessionAdmin();
    },
    closeSessionAdmin,

    sessionAdminItems: computed(() => sessionAdmin.state.items),
    sessionAdminTotal: computed(() => sessionAdmin.state.total),
    sessionAdminLoading: computed(() => sessionAdmin.state.loading),
    sessionAdminFilters: computed(() => sessionAdmin.state.filters),
    sessionAdminPage: computed(() => sessionAdmin.state.page),
    sessionAdminPageSize: computed(() => sessionAdmin.state.pageSize),
    refreshSessionAdminSessions: sessionAdmin.refresh,
    applySessionAdminFilters: sessionAdmin.applyFilters,
    setSessionAdminPage: sessionAdmin.setPage,
    setSessionAdminPageSize: sessionAdmin.setPageSize,

    sessionAdminSelectedIds: computed(() => sessionAdmin.state.selectedIds),
    sessionAdminSelectedCount: computed(() => sessionAdmin.state.selectedIds.size),
    sessionAdminOpenSelectedIds: computed(() => sessionAdmin.selectedIdsByArchived(false)),
    sessionAdminDoneSelectedIds: computed(() => sessionAdmin.selectedIdsByArchived(true)),
    toggleSessionAdminSelection: sessionAdmin.toggleSelection,
    toggleSessionAdminPageSelection: sessionAdmin.togglePageSelection,
    setSessionAdminSelection: sessionAdmin.setSelection,
    clearSessionAdminSelection: sessionAdmin.clearSelection,
    selectSessionAdminAllMatching: sessionAdmin.selectAllMatching,
    sessionAdminAllMatching: computed(() => sessionAdmin.state.allMatching),
    sessionAdminMaterializingAll: computed(() => sessionAdmin.state.materializingAll),
    archiveSessions: sessionAdmin.archiveSessions,
    restoreSessions: sessionAdmin.restoreSessions,
    loadOlderMessages: async (sessionId: string): Promise<void> => {
      const entry = mainConversationOf(sessionId);
      if (entry !== undefined) await mainConversations.loadOlder(entry);
    },

    loadMoreSessions: sessionListStore().loadMoreSessions,
    loadAllSessions: sessionListStore().loadAllSessions,
    ensureFlatSessions,
    ensureSidebarFlatSessions,
    loadMoreFlatSessions,
    loadMoreSidebarFlatSessions,
    ensureDoneSessions: sessionListStore().ensureDoneSessions,
    loadMoreDoneSessions,
    selectWorkspace: (id: string) => workspacesStore().selectWorkspace(id),
    ensureWorkspaceTrust,
    trustWorkspace,
    openWorkspace,
    openWorkspaceDraft,
    openNewSessionDraft,
    openMostRecentWorkspaceByRoot,
    createPromptEnvelope: promptPipeline.createPromptEnvelope,
    startSessionAndSendPrompt: promptPipeline.startSessionAndSendPrompt,
    startSessionAndActivateSkill: promptPipeline.startSessionAndActivateSkill,
    startSessionAndOpenSideChat: promptPipeline.startSessionAndOpenSideChat,
    getDraftPromotion,
    addWorkspaceByPath,
    createWorkspace,

    sendPrompt: promptPipeline.sendPrompt,
    wouldEnqueuePrompt: promptPipeline.wouldEnqueuePrompt,
    wouldSteerPrompt: promptPipeline.wouldSteerPrompt,
    steerPrompt: promptPipeline.steerPrompt,
    steerQueued: promptPipeline.steerQueued,
    sideChatVisible: sideChat.sideChatVisible,
    sideChatTurns: sideChat.sideChatTurns,
    openSideChat: sideChat.openSideChat,
    closeSideChat: sideChat.closeSideChat,
    sideChatTargetsOfSession: sideChat.sideChatTargetsOfSession,
    restoreSideChatTarget: sideChat.restoreSideChatTarget,
    sideChatTurnsOf: sideChat.sideChatTurnsOf,
    sideChatRunningOf: sideChat.sideChatRunningOf,
    sideChatSendingOf: sideChat.sideChatSendingOf,
    sideChatTurnErrorOf: sideChat.sideChatTurnErrorOf,
    openSideChatOn: sideChat.openSideChatOn,
    sendSideChatPromptOn: sideChat.sendSideChatPromptOn,
    cancelSideChatOn: sideChat.cancelSideChatOn,
    uploadImage: promptPipeline.uploadImage,
    abortCurrentPrompt: promptPipeline.abortCurrentPrompt,
    activeSessionWorktree,
    activeSessionEnvironment,
    retrySessionWorktree: (sessionId: string, input?: SessionWorktreeRetryInput) =>
      promptPipeline.runSessionWorktreeAction(sessionId, 'retry', input),
    cancelSessionWorktree: (sessionId: string) => promptPipeline.runSessionWorktreeAction(sessionId, 'cancel'),
    useLocalForSessionWorktree: (sessionId: string) => promptPipeline.runSessionWorktreeAction(sessionId, 'useLocal'),
    recreateSessionWorktree: (sessionId: string) => promptPipeline.runSessionWorktreeAction(sessionId, 'recreate'),
    deleteSession: sessionListStore().deleteSessionWithOptions,
    continueSession: promptPipeline.continueSession,
    agentRunningOf: (sessionId: string, agentId: string) => agentStatesStore().running(sessionId, agentId),
    watchTaskOutput,
    unwatchTaskOutput,
    taskOutputOf,

    setPermission: permissionsStore().setPermission,
    setThinking,
    ...workspaceModeActions(promptPipeline.sendTowerPrompt),
    createGoal,
    controlGoal,
    editGoalObjective,
    enqueue: promptPipeline.enqueue,
    renameSession: sessionListStore().renameSession,
    regenerateSessionTitle: sessionListStore().regenerateSessionTitle,
    renameWorkspace,
    saveWorkspace,
    setWorkspacePrimary,
    deleteWorkspace,
    reorderWorkspaces,
    setWorkspaceSortMode,
    archiveSession: sessionListStore().archiveSession,
    exportSession: sessionActions.exportSession,
    restoreSession: sessionListStore().restoreSession,
    showActionToast,
    archiveSessionWithToast,
    deleteSessionWithToast,
    restoreSessionWithToast,
    exportSessionWithToast,
    loadArchivedSessions: sessionListStore().loadArchivedSessions,
    isSessionDeleted: sessionListStore().hasDeletedTombstone,
    compact: sessionActions.compact,
    pendingCompaction,
    cancelScheduledCompaction: promptPipeline.cancelScheduledCompaction,
    forkSession: sessionActions.forkSession,
    undo: sessionActions.undo,
    reloadSession: sessionActions.reloadSession,

    unqueue: promptPipeline.unqueue,
    reorderQueue: promptPipeline.reorderQueue,
    resolveImageUrl,

    loadModels: modelProvider.loadModels,
    loadProviders: modelProvider.loadProviders,
    skills,
    skillsLoaded,
    activateSkill: promptPipeline.activateSkill,
    selectModel,
    saveModelSelection,
    setSessionModel,
    addProvider: modelProvider.addProvider,
    updateProvider: modelProvider.updateProvider,
    getProvider: modelProvider.getProvider,
    deleteProvider: modelProvider.deleteProvider,
    refreshAllProviders: modelProvider.refreshAllProviders,
    refreshOAuthProviderModels: modelProvider.refreshOAuthProviderModels,
    loadCatalogProviders: modelProvider.loadCatalogProviders,
    importCatalogProvider: modelProvider.importCatalogProvider,
    importCustomRegistry: modelProvider.importCustomRegistry,
    fetchProviderModels: modelProvider.fetchProviderModels,

    presetCatalogProviders,
    presetCatalogState,
    loadPresetCatalog: modelsStore().loadCatalogProviders,
    managedProviderStatus,
    managedUserInfo,
    managedMembership,
    managedWorkspaces,
    managedWorkspacesLoading,
    managedWorkspacesError,
    hasBusinessWorkspace,
    recentWorkspaceKeys,
    switchingWorkspaceKey,
    businessMembershipRevokedOpen,
    chatGateVerdict,
    ensureChatReady,
    sendFailureVerdict,
    dismissSendFailureVerdict,

    notify: warningsStore().pushWarning,

    config,
    loadConfig: configStore().loadConfig,
    updateConfig: configStore().updateConfig,
    loadServerHome: async () => (await getClientApi().getMeta()).homeDir,
    readHostTextFile: (path: string) => getClientApi().readHostTextFile(path),
    writeHostTextFile: (path: string, content: string, revision: string | null) => getClientApi().writeHostTextFile(path, content, revision),

    checkAuth: () => authStore().checkAuth(),
    probeManagedMembership: () => authStore().probeMembership(),
    reloadManagedWorkspaces: () => authStore().reloadManagedWorkspaces(),
    switchManagedWorkspace: async (target: ManagedWorkspaceTarget, displayName?: string) => {
      if (hasActiveLocalManagedWork()) {
        return { ok: false as const, message: t('account.switchBusyMessage') };
      }
      return authStore().switchManagedWorkspace(target, displayName);
    },
    acknowledgeBusinessMembershipRevoked: () => authStore().acknowledgeBusinessMembershipRevoked(),
    startOAuthLogin: modelProvider.startOAuthLogin,
    pollOAuthLogin: modelProvider.pollOAuthLogin,
    cancelOAuthLogin: modelProvider.cancelOAuthLogin,
    getOAuthRegion: modelProvider.getOAuthRegion,
    getUsage: async () => {
      const result = await modelProvider.getUsage();
      if (
        result.kind === 'error' &&
        isBusinessMembershipRevokedCode(result.errorCode) &&
        authStore().signedIn
      ) {
        void authStore().handleBusinessMembershipRevoked();
      }
      return result;
    },
    logout: authStore().logout,
  };
}

export type { ApprovalDecision, AppModel, AppProvider };
