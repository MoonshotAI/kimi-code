import { getClientApi } from './api';
import type { AppSession, HostRoutingControls, ReadRequestOptions, TaskSessionSource } from '@moonshot-ai/app-core/api';
import { taskSessionPages } from '../composables/useWorkspaceTasks';
import { sessionReadScope } from './observationScope';
import { isDaemonApiError } from '@moonshot-ai/app-core/api';
import type { SessionUrlMode } from '@moonshot-ai/app-core/lib';
import { isWorktreeSession, workspaceRootKey } from '@moonshot-ai/app-core/lib';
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
import type { UseModelProviderState } from './useModelProviderState';
import type { SessionCreatedSource } from '../contracts';

const SESSION_NOT_FOUND_CODE = 40401;

export interface SessionSelectionDeps {
  modelProvider: UseModelProviderState;
  hasLoadedMessages: (sessionId: string) => boolean;
  hasCachedConversation?: (sessionId: string) => boolean;
  whenMainConversationLoaded?: (sessionId: string) => Promise<void>;
  prefetchMainConversation?: (sessionId: string) => void;
  markSessionStatusSettled: (sessionId: string) => void;
  appendSession: (session: AppSession) => void;
  setActiveSessionId: (id: string | undefined) => void;
  writeSessionUrl: (sessionId: string | undefined, mode: SessionUrlMode, taskSource?: TaskSessionSource) => void;
  setMainView: (view: 'chat' | 'sessionAdmin') => void;
  setSessionLoading: (loading: boolean) => void;
}

export function createSessionSelection(deps: SessionSelectionDeps) {
  const { refresh: refreshSessionInfo } = useSessionInfo();
  const { pushOperationFailure, refreshSessionWarnings } = useWarningActions();
  const { loadGitStatus } = useWorkspaceFiles();
  let navigationAttempt = 0;
  let selectionGeneration = 0;
  let boundSource: { source: TaskSessionSource; blocked: boolean; release: () => void } | undefined;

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
      taskSource?: TaskSessionSource;
    },
  ): Promise<void> {
    const sessionSource = opts?.source ?? 'sidebar';
    const attempt = ++navigationAttempt;
    const completeOpen =
      opts?.skipTrack === true || sessionsStore().activeSessionId === sessionId
        ? undefined
        : startSessionOpenTiming(sessionId);
    if (boundSource?.source.sessionId === sessionId && boundSource.blocked) {
      warningsStore().pushWarning({ severity: 'warning', title: t('workspace.taskCenter.sourceChanged') });
      return;
    }
    if (!sessionsStore().sessions.some((s) => s.id === sessionId)) {
      if ((await fetchSessionIntoList(sessionId)) !== 'ok') {
        return;
      }
      if (attempt !== navigationAttempt) {
        return;
      }
    }
    if (boundSource && boundSource.source.sessionId !== sessionId) {
      boundSource.release();
      boundSource = undefined;
    }
    const messagesLoaded = deps.hasLoadedMessages(sessionId);
    const isResumedNavigation = sessionsStore().activeSessionId !== sessionId;
    const loadingForBaseline = !messagesLoaded;
    try {
      if (loadingForBaseline) deps.prefetchMainConversation?.(sessionId);
      if ((opts?.urlMode ?? 'push') === 'push' || opts?.taskSource) deps.setMainView('chat');
      deps.writeSessionUrl(sessionId, opts?.urlMode ?? 'push', opts?.taskSource);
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

  async function openTaskSession(source: TaskSessionSource, compose: boolean, onConflict: () => void, mode: SessionUrlMode = 'push'): Promise<number | undefined> {
    const attempt = ++navigationAttempt;
    const { sessionId, workspaceId, expectedHostId } = source;
    const hasConversation = () => deps.hasCachedConversation?.(sessionId) ?? deps.hasLoadedMessages(sessionId);
    const compatible = () => {
      const existing = sessionsStore().sessions.find(row => row.id === sessionId);
      return existing ? (existing.hostId ?? null) === expectedHostId : !hasConversation();
    };
    try {
      if (!compatible()) throw new Error('Conflicting cached session');
      const router = getClientApi() as Partial<HostRoutingControls>;
      if (!router.prepareTaskSource) throw new Error('Host routing unavailable');
      const bind = await router.prepareTaskSource(source);
      if (attempt !== navigationAttempt) return;
      const input = { workspaceId, archived: compose ? false : 'all' as const, query: sessionId };
      let summary: AppSession | undefined;
      for await (const rows of taskSessionPages(expectedHostId ?? undefined, input, new AbortController().signal)) {
        summary = rows.find(row => row.id === sessionId && (!compose || (!row.archived && !row.parentSessionId)));
        if (summary) break;
      }
      if (attempt !== navigationAttempt) return;
      if (!summary || !compatible()) throw new Error('Conflicting source session');
      const release = bind(() => {
        if (boundSource?.source === source) boundSource.blocked = true;
        navigationAttempt++;
        warningsStore().pushWarning({ severity: 'warning', title: t('workspace.taskCenter.sourceChanged') });
        onConflict();
      }, hasConversation());
      boundSource = { source, release, blocked: false };
      sessionsStore().upsertSessionSorted({ ...summary, hostId: expectedHostId ?? undefined, workspaceId });
      const selected = selectSession(sessionId, { source: 'deep_link', taskSource: source, urlMode: mode });
      const generation = navigationAttempt;
      await selected;
      return generation === navigationAttempt && sessionsStore().activeSessionId === sessionId ? generation : undefined;
    } catch {
      if (attempt === navigationAttempt) warningsStore().pushWarning({ severity: 'warning', title: t('workspace.taskCenter.sourceChanged') });
      return;
    }
  }

  async function openSessionLink(sessionId: string, source: SessionCreatedSource): Promise<number | undefined> {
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
    const selected = selectSession(sessionId, { source });
    const generation = navigationAttempt;
    await selected;
    return generation === navigationAttempt ? generation : undefined;
  }

  function beginNavigation(): number {
    return ++navigationAttempt;
  }

  function isCurrentNavigation(navigation: number): boolean {
    return navigation === navigationAttempt;
  }

  function boundTaskSource(sessionId?: string) {
    return boundSource && boundSource.source.sessionId === sessionId ? boundSource : undefined;
  }

  function taskSourceForSession(sessionId: string): TaskSessionSource | undefined {
    if (!sessionId) return;
    const binding = boundTaskSource(sessionId);
    if (binding) return binding.blocked ? undefined : binding.source;
    const matches = sessionsStore().sessions.filter(session => session.id === sessionId);
    if (matches.length !== 1) return;
    const session = matches[0]!;
    const workspaces = workspacesStore();
    const workspaceId = workspaces.workspaceIdForSession(session);
    let workspace = workspaces.workspaceById.get(workspaceId);
    if (session.workspaceId === undefined && workspace?.hostId !== session.hostId) {
      const root = workspaceRootKey(session.cwd);
      const candidates = [...workspaces.workspaceById.values()].filter(project =>
        project.hostId === session.hostId && workspaceRootKey(project.root) === root,
      );
      if (candidates.length !== 1) return;
      workspace = candidates[0]!;
    }
    if (!workspace || session.hostId !== workspace.hostId) return;
    return { sessionId, workspaceId: workspace.id, expectedHostId: session.hostId ?? null };
  }

  return {
    boundTaskSource,
    taskSourceForSession,
    navigationGeneration: () => navigationAttempt,
    refreshSessionSidecars,
    fetchSessionIntoList,
    backfillPinnedSession,
    selectSession,
    openSessionLink,
    openTaskSession,
    beginNavigation,
    isCurrentNavigation,
  };
}

export type UseSessionSelection = ReturnType<typeof createSessionSelection>;
