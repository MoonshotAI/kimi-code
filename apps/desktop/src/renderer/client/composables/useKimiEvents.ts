import {
  reduceAppEvent,
  shallowEqualArray,
  type AppEvent,
  type KimiClientState,
  type KimiEventHandlers,
  type KimiEventMeta,
  type toAppEvent,
} from '../../core/api';
import { t } from '../client/deps';
import { notifySessionDestroyed, notifyWorkspaceDestroyed } from '../client/sessionLifecycle';
import { notifyPluginsShelfEvent, track } from '../contracts';
import { traceKeyEvent } from '../lib/trace';
import { notifyPluginConversationFrame } from '../plugins/pluginConversationTap';
import { agentStatesStore } from '../stores/agentStates';
import { approvalsStore } from '../stores/approvals';
import { authStore } from '../stores/auth';
import { configStore } from '../stores/config';
import { connectionStore } from '../stores/connection';
import { goalStore } from '../stores/goal';
import { hostsStore } from '../stores/hosts';
import { modelsStore } from '../stores/models';
import { promptStore } from '../stores/prompt';
import { sessionAccessStore } from '../stores/sessionAccess';
import { sessionListStore } from '../stores/sessionList';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { uiPreferencesStore } from '../stores/uiPreferences';
import { warningsStore } from '../stores/warnings';
import { workspacesStore } from '../stores/workspaces';
import { createChatMcpAutoOpen } from './chatMcpAuthorization';
import { handleProjectPushEvent, refreshProjectsAfterReconnect } from './projectEvents';
import { useConversations } from './useConversations';
import { useHostWorkspaceRefresh } from './useHostWorkspaceRefresh';
import { useInteractionNotifications } from './useInteractionNotifications';
import { useMainConversation } from './useMainConversation';
import { useModelProvider } from './useModelProvider';
import { useOptimisticPrompts } from './useOptimisticPrompts';
import { useProjectNotifications } from './useProjectNotifications';
import { usePinnedOrdering } from './usePinnedOrdering';
import { useSessionHost } from './useSessionHost';
import { useSessionMutations } from './useSessionMutations';
import { useSessionWorkReconcile } from './useSessionWorkReconcile';
import { useSideChat } from './useSideChat';
import { useWorkspaceLifecycle } from './useWorkspaceLifecycle';
import { useWorkspaceLoader } from './useWorkspaceLoader';
import { useWorkspaceSkillsRefresh } from './useWorkspaceSkillsRefresh';

const MAIN_AGENT_ID = 'main';

function createKimiEvents() {
  const { setSessions } = sessionsStore();
  const { setActiveSessionId, scheduleSessionRowRefresh } = useSessionMutations();
  const { chatHostId } = useSessionHost();
  const { mainConversations, auxiliaryConversations } = useConversations();
  const { mainConversationOf } = useMainConversation();
  const { noteAgentUpdatesMissed, pruneSettledOptimisticPrompts } = useOptimisticPrompts();
  const {
    isUserWatching,
    markInteractionNotified,
    clearInteractionNotified,
    onApprovalRequested,
    onQuestionRequested,
  } = useInteractionNotifications();
  useProjectNotifications(isUserWatching);
  const { loadWorkspaces } = useWorkspaceLoader();
  const { unpinWorkspace } = usePinnedOrdering();
  const { reconcileSessionWorkAfterReconnect } = useSessionWorkReconcile();
  const { refreshSkillsForRoots, hasFailedSkillsRefresh, forgetWorkspaceSkillRoots } = useWorkspaceSkillsRefresh();
  const { loadHostSessions, loadActiveHostModels, refreshActiveHostWorkspace } = useHostWorkspaceRefresh();
  const { applyWorkspaceEvent } = useWorkspaceLifecycle();

  function applyEvent(event: ReturnType<typeof toAppEvent>, sessionId: string): void {
    if (event.type === 'sessionDeleted') {
      void sessionListStore().applySessionDeletedLocally(event.sessionId);
      return;
    }
    const snapshot: KimiClientState = {
      sessions: sessionsStore().sessions,
      activeSessionId: sessionsStore().activeSessionId,
      approvalsBySession: approvalsStore().approvalsBySession,
      questionsBySession: approvalsStore().questionsBySession,
      goalBySession: goalStore().goalBySession,
      goalVersionBySession: goalStore().goalVersionBySession,
      config: configStore().config,
      warnings: warningsStore().warnings,
    };
    const next = reduceAppEvent(snapshot, event, { sessionId }, {
      t: (k, p) => (p === undefined ? t(k) : t(k, p)),
    });
    if (next.sessions !== snapshot.sessions) setSessions(next.sessions);
    if (next.activeSessionId !== snapshot.activeSessionId) {
      setActiveSessionId(next.activeSessionId);
    }
    approvalsStore().applyApprovalsDiff(next.approvalsBySession);
    approvalsStore().applyQuestionsDiff(next.questionsBySession);
    goalStore().applyGoalDiff(next.goalBySession, next.goalVersionBySession);
    if (next.config !== snapshot.config) configStore().config = next.config ?? null;
    if (!shallowEqualArray(next.warnings, snapshot.warnings)) {
      warningsStore().setWarnings(next.warnings);
    }

    if (event.type === 'configChanged') {
      configStore().noteConfigWrite();
      modelsStore().setDefaultModel(event.config.defaultModel ?? null);
      const configWarnings = event.warnings ?? event.config.warnings;
      if (configWarnings !== undefined) warningsStore().pushConfigWarnings(configWarnings);
      if (event.changedFields.length === 0 || event.changedFields.includes('experimental')) {
        void configStore().refreshServerMeta();
      }
      void authStore().checkAuth();
    }

    if (event.type === 'modelCatalogChanged') {
      const { loadModels, loadProviders } = useModelProvider();
      void loadModels();
      void loadProviders();
      void authStore().checkAuth();
    }

    if (event.type === 'sessionWorkChanged') {
      sessionRuntimeStore().noteLastTurnReasonChange(event.sessionId);
      if (!event.busy) pruneSettledOptimisticPrompts(event.sessionId);
    }
    if (event.type === 'sessionCreated') {
      sessionListStore().notePoolInsert(event.session.id);
    }
  }

  function processEvent(appEvent: AppEvent, meta: KimiEventMeta): void {
    connectionStore().noteSessionEvent(meta.sessionId);
    const requestedAgentId =
      appEvent.type === 'approvalRequested'
        ? appEvent.approval.agentId
        : appEvent.type === 'questionRequested'
          ? appEvent.question.agentId
          : undefined;
    const { isClosedSideChatAgent } = useSideChat();
    if (
      requestedAgentId !== undefined &&
      isClosedSideChatAgent(meta.sessionId, requestedAgentId)
    ) {
      return;
    }
    const previous = sessionsStore().sessions.find((s) => s.id === meta.sessionId);
    const wasMainTurnActive = previous?.mainTurnActive === true;
    applyEvent(appEvent, meta.sessionId);

    if (
      previous !== undefined &&
      (appEvent.type === 'sessionWorkChanged' || appEvent.type === 'sessionMetaUpdated')
    ) {
      const nextLastPrompt =
        appEvent.type === 'sessionWorkChanged' ? appEvent.session?.lastPrompt : appEvent.lastPrompt;
      if (nextLastPrompt !== undefined && nextLastPrompt.trim() !== '' && nextLastPrompt !== previous.lastPrompt) {
        sessionViewsStore().clearUnread(meta.sessionId);
      }
    }

    if (
      appEvent.type === 'approvalRequested' &&
      markInteractionNotified(meta.sessionId, appEvent.approval.approvalId)
    ) {
      scheduleSessionRowRefresh(meta.sessionId);
      onApprovalRequested(meta.sessionId, appEvent.approval);
    } else if (
      appEvent.type === 'questionRequested' &&
      markInteractionNotified(meta.sessionId, appEvent.question.questionId)
    ) {
      scheduleSessionRowRefresh(meta.sessionId);
      onQuestionRequested(meta.sessionId, appEvent.question);
    } else if (appEvent.type === 'interactionEnded') {
      clearInteractionNotified(meta.sessionId, appEvent.interactionId);
    }

    if (
      appEvent.type === 'sessionWorkChanged' &&
      (appEvent.mainTurnActive === false || !appEvent.busy) &&
      wasMainTurnActive
    ) {
      scheduleSessionRowRefresh(meta.sessionId);
    }
  }

  function applyHostAccountEvent(hostId: string, event: AppEvent): boolean {
    switch (event.type) {
      case 'modelCatalogChanged':
        loadActiveHostModels(hostId);
        void hostsStore().loadAccount(hostId);
        return true;
      case 'configChanged':
        modelsStore().setHostDefaultModel(hostId, event.config.defaultModel ?? null);
        void hostsStore().loadAccount(hostId);
        return true;
      case 'pluginsChanged':
      case 'capabilityChanged':
        return true;
      case 'approvalRequested':
      case 'hostsChanged':
      case 'interactionEnded':
      case 'interactionsReset':
      case 'projectUpdated':
      case 'questionRequested':
      case 'sessionAccessChanged':
      case 'sessionArchived':
      case 'sessionCreated':
      case 'sessionDeleted':
      case 'sessionMetaUpdated':
      case 'sessionRestored':
      case 'sessionThreadsUpdated':
      case 'sessionWorkChanged':
      case 'uiPreferencesChanged':
      case 'unknown':
      case 'workspaceCreated':
      case 'workspaceDeleted':
      case 'workspaceUpdated':
        return false;
    }
  }

  function createOnEventHandler(): KimiEventHandlers['onEvent'] {
    return (appEvent, meta) => {
      if (handleProjectPushEvent(appEvent)) return;
      if (appEvent.type === 'uiPreferencesChanged') {
        if (meta.hostId === undefined) uiPreferencesStore().applyServerEvent(appEvent.revision, appEvent.changed);
        return;
      }
      if (meta.hostId !== undefined && applyHostAccountEvent(meta.hostId, appEvent)) return;
      if (appEvent.type === 'sessionAccessChanged') {
        const access = sessionAccessStore();
        if (appEvent.writable) {
          access.clearReadOnly(appEvent.sessionId);
          return;
        }
        const wasReadOnly = access.isReadOnly(appEvent.sessionId);
        access.setReadOnly(appEvent.sessionId, {
          ...(appEvent.holder === undefined ? {} : { holder: appEvent.holder }),
          reason: appEvent.reason === 'takeover' ? 'takeover' : 'in-use',
        });
        if (!wasReadOnly && sessionsStore().activeSessionId === appEvent.sessionId) {
          const holder = appEvent.holder;
          warningsStore().pushWarning({
            severity: 'warning',
            title: t('warnings.sessionOccupied.takenOverTitle'),
            message: holder?.pid !== undefined && (holder.clientDisplayName || holder.clientIdentity)
              ? t('warnings.sessionOccupied.takenOverMessage', {
                  owner: holder.clientDisplayName || holder.clientIdentity,
                  pid: holder.pid,
                })
              : t('warnings.sessionOccupied.takenOverMessageGeneric'),
          });
        }
        return;
      }
      if (appEvent.type === 'hostsChanged') {
        const { becameReady: ready } = hostsStore().applySnapshot(appEvent.hosts);
        if (ready.length > 0) {
          void loadWorkspaces().then(() => {
            for (const hostId of ready) loadHostSessions(hostId);
          });
        }
        for (const hostId of ready) {
          refreshActiveHostWorkspace(hostId);
          loadActiveHostModels(hostId);
        }
        return;
      }
      if (appEvent.type === 'sessionArchived') {
        void sessionListStore()
          .applyRemoteSessionArchived(appEvent.sessionId, appEvent.workspaceId)
          .then((genuine) => {
            if (!genuine) return;
            notifySessionDestroyed(appEvent.sessionId);
          });
        return;
      }
      if (appEvent.type === 'sessionRestored') {
        void sessionListStore().applyRemoteSessionRestored(appEvent.sessionId);
        return;
      }
      if (
        appEvent.type === 'workspaceCreated' ||
        appEvent.type === 'workspaceUpdated' ||
        appEvent.type === 'workspaceDeleted'
      ) {
        if (appEvent.type === 'workspaceDeleted') {
          forgetWorkspaceSkillRoots(appEvent.workspaceId);
          const sessionIds = sessionsStore().sessions
            .filter((session) => workspacesStore().sessionBelongsToWorkspace(session, appEvent.workspaceId))
            .map((session) => session.id);
          notifyWorkspaceDestroyed(appEvent.workspaceId, appEvent.root, sessionIds);
          unpinWorkspace(appEvent.workspaceId);
        }
        const previous = appEvent.type === 'workspaceUpdated'
          ? workspacesStore().workspaces.find((workspace) => workspace.id === appEvent.workspace.id)
          : undefined;
        const previousDirs = previous?.additionalDirs ?? [];
        const nextDirs = appEvent.type === 'workspaceUpdated' ? (appEvent.workspace.additionalDirs ?? []) : [];
        const rootsChanged = appEvent.type === 'workspaceUpdated' && (
          previous === undefined ||
          previous.root !== appEvent.workspace.root ||
          previousDirs.length !== nextDirs.length ||
          previousDirs.some((dir, index) => dir !== nextDirs[index])
        );
        applyWorkspaceEvent(appEvent);
        if (
          appEvent.type === 'workspaceUpdated' &&
          (rootsChanged || hasFailedSkillsRefresh(appEvent.workspace))
        ) {
          refreshSkillsForRoots(appEvent.workspace, previous);
        }
        return;
      }
      if (
        (appEvent.type === 'pluginsChanged' || appEvent.type === 'capabilityChanged') &&
        notifyPluginsShelfEvent(appEvent)
      ) {
        return;
      }
      const isWorkEvent = appEvent.type === 'sessionWorkChanged';
      const isInteractionEvent =
        appEvent.type === 'approvalRequested' ||
        appEvent.type === 'questionRequested' ||
        appEvent.type === 'interactionEnded' ||
        appEvent.type === 'interactionsReset';
      const baselineRun = connectionStore().sessionWorkBaseline.run;
      if (baselineRun !== null) {
        if (isWorkEvent) {
          baselineRun.workEventSessions.add(meta.sessionId);
          if (appEvent.session?.title !== undefined) baselineRun.titleEventSessions.add(meta.sessionId);
          if (appEvent.pendingInteraction !== undefined || !appEvent.busy) {
            baselineRun.pendingEventSourceBySession.set(meta.sessionId, 'work');
          }
        } else if (isInteractionEvent) {
          baselineRun.pendingEventSourceBySession.set(meta.sessionId, 'interaction');
        } else if (appEvent.type === 'sessionMetaUpdated' && appEvent.title !== undefined) {
          baselineRun.titleEventSessions.add(meta.sessionId);
        }
      }

      if (isWorkEvent && appEvent.session !== undefined) {
        void sessionListStore().checkArchivedAgainstUpdate(appEvent.sessionId, appEvent.session.archived, appEvent.session.workspaceId);
      }

      processEvent(appEvent, meta);
    };
  }

  function createOnErrorHandler(): KimiEventHandlers['onError'] {
    return (code, msg, fatal) => {
      traceKeyEvent('ws:error', {
        status: 'failed',
        errorCode: code,
        fatal,
      });
      warningsStore().pushWsError(msg);
    };
  }

  function createOnConnectionChangeHandler(): KimiEventHandlers['onConnectionChange'] {
    return (connected, hostId) => {
      traceKeyEvent('ws:connection', {
        status: connected ? 'connected' : 'disconnected',
      });
      if (connected) {
        agentStatesStore().forgetProfileRevisions((sessionId) => {
          const listed = sessionsStore().sessions.some((row) => row.id === sessionId);
          return (listed ? chatHostId(sessionId) : undefined) === hostId;
        });
        const disconnectedAt = connectionStore().markConnected();
        if (disconnectedAt !== null) {
          warningsStore().forgetConfigWarnings();
          track('connection_restored', {
            duration_ms: Math.min(Date.now() - disconnectedAt, 86_400_000),
          });
        }
        promptStore().awaitQueueSnapshots();
        warningsStore().dismissWsError();
        void configStore().refreshServerMeta();
        void uiPreferencesStore().refresh();
        const { flushPendingCloses } = useSideChat();
        flushPendingCloses();
        if (connectionStore().connectionGeneration > 1) {
          noteAgentUpdatesMissed();
          void loadWorkspaces();
          void reconcileSessionWorkAfterReconnect();
          refreshProjectsAfterReconnect();
        }
      } else {
        if (connectionStore().markDisconnected()) {
          track('connection_lost', {});
        }
      }
    };
  }

  function createOnConversationHandler(): NonNullable<KimiEventHandlers['onConversation']> {
    const autoOpen = createChatMcpAutoOpen();
    return (sessionId, agentId, frame) => {
      notifyPluginConversationFrame(sessionId, agentId, frame);
      if (agentId !== MAIN_AGENT_ID) {
        auxiliaryConversations.handleFrame(sessionId, agentId, frame);
        return;
      }
      mainConversations.handleFrame(sessionId, agentId, frame);
      if (frame.type === 'turns') {
        autoOpen(frame, undefined, false);
        return;
      }
      if (frame.type !== 'item.updated' || frame.set.fields === undefined) return;
      const entry = mainConversationOf(sessionId);
      if (!entry?.loaded) return;
      const turn = entry.view.turns.findLast(candidate => candidate.turn_id === frame.turn_id);
      autoOpen(frame, turn, isUserWatching(sessionId) && sessionsStore().sessions.some(row => row.id === sessionId) && chatHostId(sessionId) === undefined);
    };
  }

  return {
    createOnEventHandler,
    createOnErrorHandler,
    createOnConnectionChangeHandler,
    createOnConversationHandler,
  };
}

let sharedEvents: ReturnType<typeof createKimiEvents> | undefined;

export function useKimiEvents() {
  sharedEvents ??= createKimiEvents();
  return sharedEvents;
}
