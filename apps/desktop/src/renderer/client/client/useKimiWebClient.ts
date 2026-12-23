
import { computed } from 'vue';
import {
  type SessionWorktreeRetryInput,
} from '../../core/api';
import {
  classifySessionEnvironment,
  type SessionEnvironmentKind,
} from '../../core/lib';
import { buildApprovalBlock } from '../../core/client';
import { safeRemove, STORAGE_KEYS } from '../../core/lib';
import { subagentDisplayName } from '../../core/client';
import { sessionPlansOf } from '../../core/client';
import { useAppearance } from '../../core/composables';
import { setConversationHooks, useConversations } from '../composables/useConversations';
import { useMainConversation } from '../composables/useMainConversation';
import { useMainTranscript } from '../composables/useMainTranscript';
import { usePromptPrediction } from '../composables/usePromptPrediction';
import { useMainTurnLifecycle } from '../composables/useMainTurnLifecycle';
import { useWorkspaceTrustState } from '../composables/useWorkspaceTrustState';
import { useHostWorkspaceRefresh } from '../composables/useHostWorkspaceRefresh';
import { useKimiConnection } from '../composables/useKimiConnection';
import { useSessionActivity } from '../composables/useSessionActivity';
import { useSessionSelection } from '../composables/useSessionSelection';
import { useTaskViews } from '../composables/useTaskViews';
import { usePromptPipeline } from '../composables/usePromptPipeline';
import { useSessionWorktreeSync } from '../composables/useSessionWorktreeSync';
import { useMainAgentState } from '../composables/useMainAgentState';
import { useWorkspaceFiles } from '../composables/useWorkspaceFiles';
import { useWorkspaceLoader } from '../composables/useWorkspaceLoader';
import { useWorkspaceRecency } from '../composables/useWorkspaceRecency';
import { usePageEvents } from '../composables/usePageEvents';
import { useOnboarding } from '../composables/useOnboarding';
import { useSessionAdmin } from '../composables/useSessionAdmin';
import { useSessionToasts } from '../composables/useSessionToasts';
import { useWorkspaceBoot } from '../composables/useWorkspaceBoot';
import { useStoreHooks } from '../composables/useStoreHooks';
import { usePermissionDefaults } from '../composables/usePermissionDefaults';
import { sessionsStore } from '../stores/sessions';
import { approvalsStore } from '../stores/approvals';
import { modeStore } from '../stores/mode';
import { goalStore } from '../stores/goal';
import { tasksStore } from '../stores/tasks';
import { agentStatesStore } from '../stores/agentStates';
import { promptStore } from '../stores/prompt';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionViewsStore } from '../stores/sessionViews';

const MAIN_AGENT_ID = 'main';

useAppearance();
import type {
  AppGoal,
  AppModel,
  AppProvider,
  AppQuestionRequest,
  AppSession,
  SessionPlan,
  ApprovalDecision,
  } from '../../core/api';

import { countSwarmMembers } from '../../core/client';
import type {
  ActivationBadges,
  ApprovalBlock,
  TodoView,
  UIQuestion,
} from '../../core/client/types';

export type { ColorScheme, FontScale } from '../../core/composables';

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
const { mainConversations, auxiliaryConversations } = useConversations();
const {
  mainConversationOf,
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

const { listenToPageEvents } = usePageEvents();
const { followOnboarding } = useOnboarding();

const { observeSessionMoves } = useWorkspaceFiles();
const { observeUnseenWorkspaces } = useWorkspaceLoader();
const { observeWorkspaceRecency, observeWorkspaceOrder } = useWorkspaceRecency();
const { observeSessionWorktrees } = useSessionWorktreeSync();

const { observePromptPrediction } = usePromptPrediction();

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

const activeSessionId = computed<string>(() => sessionsStore().activeSessionId ?? '');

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

const sessionLoading = computed<boolean>(() => sessionShellStore().sessionLoading);
const loadingMoreMessages = computed<boolean>(() => activeMainConversation()?.loadingOlder ?? false);
const hasMoreMessages = computed<boolean>(() => activeMainConversation()?.view.hasMore === true);
const loadMoreMessagesError = computed<boolean>(() => activeMainConversation()?.loadOlderError ?? false);

const sessionPlans = computed<Record<string, SessionPlan>>(() => {
  const conversation = activeMainConversation();
  return conversation === null ? {} : sessionPlansOf(conversation.view.turns);
});

const activationBadges = computed<ActivationBadges>(() => {
  const swarmCounts = countSwarmMembers(swarms.value);
  return {
    plan: modeStore().planMode,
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

const { observeActiveWorkspace } = useWorkspaceTrustState();

const { observeDaemonPermissionDefault } = usePermissionDefaults();

observeDaemonPermissionDefault();

observeWorkspaceOrder();

observeActiveWorkspace();

const { selectSession, openSessionLink } = useSessionSelection();

const promptPipeline = usePromptPipeline();

observeSessionWorktrees();

const activeSessionWorktree = computed<AppSession['worktree']>(
  () => sessionsStore().sessions.find((session) => session.id === sessionsStore().activeSessionId)?.worktree,
);

const activeSessionEnvironment = computed<SessionEnvironmentKind>(() =>
  classifySessionEnvironment({ worktree: activeSessionWorktree.value }),
);

const { initialized, bootStage, bootRetries, load, cancel: cancelWorkspaceBoot } = useWorkspaceBoot();
const { installStoreHooks } = useStoreHooks();

const { observeSessionAdminSeeding } = useSessionAdmin();

observeSessionAdminSeeding();

const { observeActionToastDismiss } = useSessionToasts();

observeActionToastDismiss();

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
    cancelWorkspaceBoot();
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
    activeSessionId,

    draftEntry: computed(() => promptStore().draftEntry),
    draftEntryNonce: computed(() => promptStore().draftEntryNonce),
    mainView: computed(() => sessionShellStore().mainView),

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
    sessionLoading,
    loadingMoreMessages,
    hasMoreMessages,
    loadMoreMessagesError,
    initialized,
    bootStage,
    bootRetries,
    questions,
    activity,
    turnActive,
    activeTurnError,
    activeTurnRetry,
    activeTurnEnd,
    inFlight,
    working,
    isStartingFirstPrompt,

    load,
    selectSession,
    openSessionLink,

    loadOlderMessages: async (sessionId: string): Promise<void> => {
      const entry = mainConversationOf(sessionId);
      if (entry !== undefined) await mainConversations.loadOlder(entry);
    },

    activeSessionWorktree,
    activeSessionEnvironment,
    retrySessionWorktree: (sessionId: string, input?: SessionWorktreeRetryInput) =>
      promptPipeline.runSessionWorktreeAction(sessionId, 'retry', input),
    cancelSessionWorktree: (sessionId: string) => promptPipeline.runSessionWorktreeAction(sessionId, 'cancel'),
    useLocalForSessionWorktree: (sessionId: string) => promptPipeline.runSessionWorktreeAction(sessionId, 'useLocal'),
    recreateSessionWorktree: (sessionId: string) => promptPipeline.runSessionWorktreeAction(sessionId, 'recreate'),
    agentRunningOf: (sessionId: string, agentId: string) => agentStatesStore().running(sessionId, agentId),
    watchTaskOutput,
    unwatchTaskOutput,
    taskOutputOf,
  };
}

export type { ApprovalDecision, AppModel, AppProvider };
