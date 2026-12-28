import { getClientApi } from './api';
import { syncSessionAccessFromDetail } from './sessionOccupancy';
import type { AppSession, ReadRequestOptions } from '../../core/api';
import { sessionReadScope } from './observationScope';
import { isDaemonApiError } from '../../core/api';
import type { SessionUrlMode } from '../../core/lib';
import { isWorktreeSession } from '../../core/lib';
import { t } from './deps';
import { track } from '../contracts';
import { startSessionOpenTiming } from '../lib/perfTracking';
import { filesStore } from '../stores/files';
import { sessionListStore } from '../stores/sessionList';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { useSessionInfo } from '../composables/useSessionInfo';
import { useWarningActions } from '../composables/useWarningActions';
import { useWorkspaceFiles } from '../composables/useWorkspaceFiles';
import { isTowerMainChatHidden } from '../composables/useUserWatching';
import { warningsStore } from '../stores/warnings';
import { workspacesStore } from '../stores/workspaces';
import type { UseModelProviderState } from './useModelProviderState';
import type { SessionCreatedSource } from '../contracts';

const SESSION_NOT_FOUND_CODE = 40401;

export interface SessionSelectionDeps {
  modelProvider: UseModelProviderState;
  hasLoadedMessages: (sessionId: string) => boolean;
  whenMainConversationLoaded?: (sessionId: string) => Promise<void>;
  prefetchMainConversation?: (sessionId: string) => void;
  markSessionStatusSettled: (sessionId: string) => void;
  appendSession: (session: AppSession) => void;
  setActiveSessionId: (id: string | undefined) => void;
  writeSessionUrl: (sessionId: string | undefined, mode: SessionUrlMode) => void;
}

export function createSessionSelection(deps: SessionSelectionDeps) {
  const { refresh: refreshSessionInfo } = useSessionInfo();
  const { pushOperationFailure, refreshSessionWarnings } = useWarningActions();
  const { loadGitStatus } = useWorkspaceFiles();
  let navigationAttempt = 0;
  let selectionGeneration = 0;

  function refreshSessionSidecars(sessionId: string, opts?: { skipStatus?: boolean }): void {
    const options = sessionReadScope.options(sessionId);
    void loadGitStatus(sessionId, options);
    void refreshSessionInfo(sessionId, options);
    if (opts?.skipStatus === true) deps.markSessionStatusSettled(sessionId);
    refreshSessionWarnings(sessionId, options);
    if (!Object.prototype.hasOwnProperty.call(deps.modelProvider.skillsBySession.value, sessionId)) {
      void deps.modelProvider.loadSkillsForSession(sessionId, options);
    }
  }

  async function fetchSessionIntoList(sessionId: string, options?: ReadRequestOptions): Promise<'ok' | 'not-found' | 'error'> {
    if (options?.signal?.aborted) return 'error';
    try {
      const session = await getClientApi().getSession(sessionId, options);
      if (options?.signal?.aborted) return 'error';
      syncSessionAccessFromDetail(session);
      if (sessionListStore().hasDeletedTombstone(sessionId)) return 'not-found';
      if (!session.archived && sessionListStore().hasArchiveTombstone(sessionId)) return 'not-found';
      if (!sessionsStore().sessions.some((s) => s.id === session.id)) {
        sessionListStore().notePoolInsert(session.id);
        deps.appendSession(session);
      }
      return 'ok';
    } catch (err) {
      if (options?.signal?.aborted) return 'error';
      return isDaemonApiError(err) && err.code === SESSION_NOT_FOUND_CODE ? 'not-found' : 'error';
    }
  }

  async function backfillPinnedSession(sessionId: string, options?: ReadRequestOptions): Promise<'ok' | 'stale' | 'retry'> {
    try {
      const session = await getClientApi().getSession(sessionId, { ...options, background: true });
      if (options?.signal?.aborted) return 'retry';
      if (session.archived) return 'stale';
      if (sessionListStore().hasDeletedTombstone(sessionId)) return 'stale';
      if (sessionListStore().hasArchiveTombstone(sessionId)) return 'stale';
      if (!sessionsStore().sessions.some((s) => s.id === session.id)) {
        sessionListStore().notePoolInsert(session.id);
        deps.appendSession(session);
      }
      return 'ok';
    } catch (err) {
      if (options?.signal?.aborted) return 'retry';
      return isDaemonApiError(err) && err.code === SESSION_NOT_FOUND_CODE ? 'stale' : 'retry';
    }
  }

  async function selectSession(
    sessionId: string,
    opts?: {
      urlMode?: SessionUrlMode;
      skipTrack?: boolean;
      skipStatusRefresh?: boolean;
      source?: SessionCreatedSource;
    },
  ): Promise<void> {
    const sessionSource = opts?.source ?? 'sidebar';
    const attempt = ++navigationAttempt;
    const completeOpen =
      opts?.skipTrack === true || sessionsStore().activeSessionId === sessionId
        ? undefined
        : startSessionOpenTiming(sessionId);
    if (!sessionsStore().sessions.some((s) => s.id === sessionId)) {
      if ((await fetchSessionIntoList(sessionId)) !== 'ok') {
        return;
      }
      if (attempt !== navigationAttempt) {
        return;
      }
    }
    const messagesLoaded = deps.hasLoadedMessages(sessionId);
    const isResumedNavigation = sessionsStore().activeSessionId !== sessionId;
    const loadingForBaseline = !messagesLoaded;
    try {
      if (loadingForBaseline) deps.prefetchMainConversation?.(sessionId);
      if ((opts?.urlMode ?? 'push') === 'push') sessionShellStore().mainView = 'chat';
      deps.writeSessionUrl(sessionId, opts?.urlMode ?? 'push');
      const generation = ++selectionGeneration;
      sessionShellStore().sessionLoading = loadingForBaseline;
      sessionReadScope.activate(sessionId);
      deps.setActiveSessionId(sessionId);
      if (!opts?.skipTrack && isResumedNavigation) {
        const isWorktree = isWorktreeSession(sessionsStore().sessions.find((s) => s.id === sessionId));
        track('session_created', {
          kind: 'resumed',
          source: sessionSource,
          is_worktree: isWorktree,
          ...(isWorktree ? { worktree_origin: 'product' } : {}),
        });
      }
      if (sessionViewsStore().unreadBySession[sessionId] && !isTowerMainChatHidden(sessionId)) {
        sessionViewsStore().clearUnread(sessionId);
      }
      filesStore().clearFileDiff();

      const selected = sessionsStore().sessions.find((s) => s.id === sessionId);
      if (selected) {
        const wid = workspacesStore().workspaceIdForSession(selected);
        if (workspacesStore().storedActiveWorkspaceId !== wid) workspacesStore().selectWorkspace(wid);
      }

      refreshSessionSidecars(sessionId, { skipStatus: opts?.skipStatusRefresh === true });
      const baselinePromise = deps.whenMainConversationLoaded?.(sessionId) ?? Promise.resolve();
      if (loadingForBaseline) {
        const finishLoading = () => {
          if (generation === selectionGeneration && sessionsStore().activeSessionId === sessionId) sessionShellStore().sessionLoading = false;
        };
        void baselinePromise.then(finishLoading, finishLoading);
      }
      completeOpen?.({
        cached: messagesLoaded,
        baseline: baselinePromise,
        isLoaded: () => deps.hasLoadedMessages(sessionId),
        isCurrent: () => generation === selectionGeneration && sessionsStore().activeSessionId === sessionId,
      });
    } catch (err) {
      pushOperationFailure('selectSession', err, { sessionId });
    } finally {
      if (!loadingForBaseline && sessionsStore().activeSessionId === sessionId) {
        sessionShellStore().sessionLoading = false;
      }
    }
  }

  async function openSessionLink(sessionId: string, source: SessionCreatedSource): Promise<void> {
    if (!sessionsStore().sessions.some((s) => s.id === sessionId)) {
      const attempt = ++navigationAttempt;
      const outcome = await fetchSessionIntoList(sessionId);
      if (attempt !== navigationAttempt) return;
      if (outcome !== 'ok') {
        warningsStore().pushWarning({
          severity: 'warning',
          title: t(outcome === 'not-found' ? 'sessions.notFound' : 'sessions.openFailed'),
        });
        return;
      }
    }
    await selectSession(sessionId, { source });
  }

  function beginNavigation(): number {
    return ++navigationAttempt;
  }

  function isCurrentNavigation(navigation: number): boolean {
    return navigation === navigationAttempt;
  }

  return {
    refreshSessionSidecars,
    fetchSessionIntoList,
    backfillPinnedSession,
    selectSession,
    openSessionLink,
    beginNavigation,
    isCurrentNavigation,
  };
}

export type UseSessionSelection = ReturnType<typeof createSessionSelection>;
