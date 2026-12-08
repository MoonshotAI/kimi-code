import { getClientApi } from './api';
import type { AppSession, ReadRequestOptions } from '@moonshot-ai/app-core/api';
import { sessionReadScope, workspaceReadScope } from './observationScope';
import { isDaemonApiError } from '@moonshot-ai/app-core/api';
import type { SessionUrlMode } from '@moonshot-ai/app-core/lib';
import { isWorktreeSession } from '@moonshot-ai/app-core/lib';
import { t } from './deps';
import { track } from '../contracts';
import { startSessionOpenTiming } from '../lib/perfTracking';
import { filesStore } from '../stores/files';
import { sessionListStore } from '../stores/sessionList';
import { sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { useSessionInfo } from '../composables/useSessionInfo';
import { useWarningActions } from '../composables/useWarningActions';
import { useWorkspaceFiles } from '../composables/useWorkspaceFiles';
import { warningsStore } from '../stores/warnings';
import { workspacesStore } from '../stores/workspaces';
import { sessionSkillCwd, skillScopeKey } from '../lib/skillScope';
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
  setMainView: (view: 'chat' | 'sessionAdmin') => void;
  setSessionLoading: (loading: boolean) => void;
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
    const session = sessionsStore().sessions.find((candidate) => candidate.id === sessionId);
    const workspaceId = session === undefined ? undefined : workspacesStore().workspaceIdForSession(session);
    const cwd = sessionSkillCwd(session);
    if (
      workspaceId &&
      !Object.prototype.hasOwnProperty.call(deps.modelProvider.skillsByWorkspace.value, skillScopeKey(workspaceId, cwd))
    ) {
      const skillScopeOptions = workspaceReadScope.isActive(workspaceId)
        ? workspaceReadScope.options(workspaceId)
        : { background: true };
      void deps.modelProvider.loadSkillsForWorkspace(workspaceId, {
        ...skillScopeOptions,
        ...(cwd !== undefined ? { cwd } : {}),
      });
    }
  }

  async function fetchSessionIntoList(sessionId: string, options?: ReadRequestOptions): Promise<'ok' | 'not-found' | 'error'> {
    if (options?.signal?.aborted) return 'error';
    try {
      const session = await getClientApi().getSession(sessionId, options);
      if (options?.signal?.aborted) return 'error';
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
      if ((opts?.urlMode ?? 'push') === 'push') deps.setMainView('chat');
      deps.writeSessionUrl(sessionId, opts?.urlMode ?? 'push');
      const generation = ++selectionGeneration;
      deps.setSessionLoading(loadingForBaseline);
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
      if (sessionViewsStore().unreadBySession[sessionId]) {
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
          if (generation === selectionGeneration && sessionsStore().activeSessionId === sessionId) deps.setSessionLoading(false);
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
        deps.setSessionLoading(false);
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
