
import { computed } from 'vue';
import { safeRemove, STORAGE_KEYS } from '../../core/lib';
import { useAppearance } from '../../core/composables';
import { setConversationHooks } from '../composables/useConversations';
import { useMainConversation } from '../composables/useMainConversation';
import { usePromptPrediction } from '../composables/usePromptPrediction';
import { useMainTurnLifecycle } from '../composables/useMainTurnLifecycle';
import { useWorkspaceTrustState } from '../composables/useWorkspaceTrustState';
import { useHostWorkspaceRefresh } from '../composables/useHostWorkspaceRefresh';
import { useKimiConnection } from '../composables/useKimiConnection';
import { useSessionActivity } from '../composables/useSessionActivity';
import { useSessionSelection } from '../composables/useSessionSelection';
import { useTaskViews } from '../composables/useTaskViews';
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
import { promptStore } from '../stores/prompt';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionViewsStore } from '../stores/sessionViews';

useAppearance();
import type {
  AppModel,
  AppProvider,
        ApprovalDecision,
  } from '../../core/api';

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
const { observeActiveMainConversation, observeDebugContext } = useMainConversation();
const { observeSessionBusyWindow } = useSessionActivity();

const { listenToPageEvents } = usePageEvents();
const { followOnboarding } = useOnboarding();

const { observeSessionMoves } = useWorkspaceFiles();
const { observeUnseenWorkspaces } = useWorkspaceLoader();
const { observeWorkspaceRecency, observeWorkspaceOrder } = useWorkspaceRecency();
const { observeSessionWorktrees } = useSessionWorktreeSync();

const { observePromptPrediction } = usePromptPrediction();

observePromptPrediction();

const { mainConversationHooks, auxiliaryConversationHooks } = useMainTurnLifecycle();

const { connectEventsIfNeeded, conversationConnection } = useKimiConnection();

export { connectEventsIfNeeded };

setConversationHooks({
  connection: conversationConnection,
  auxiliary: auxiliaryConversationHooks,
  main: mainConversationHooks,
});

const { observeActiveHostModels } = useHostWorkspaceRefresh();

observeActiveHostModels();

observeDebugContext();

const activeSessionId = computed<string>(() => sessionsStore().activeSessionId ?? '');

const { taskClock } = useTaskViews();

observeSessionBusyWindow();

observeNewSessionAgentState();

observeActiveMainConversation();

const { observeActiveWorkspace } = useWorkspaceTrustState();

const { observeDaemonPermissionDefault } = usePermissionDefaults();

observeDaemonPermissionDefault();

observeWorkspaceOrder();

observeActiveWorkspace();

const { selectSession, openSessionLink } = useSessionSelection();

observeSessionWorktrees();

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

    initialized,
    bootStage,
    bootRetries,

    load,
    selectSession,
    openSessionLink,
  };
}

export type { ApprovalDecision, AppModel, AppProvider };
