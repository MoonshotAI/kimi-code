import { getClientApi } from '../client/api';
import { isPageTokenMismatchError, type ReadRequestOptions, type SessionsPage } from '@moonshot-ai/app-core/api';
import {
  FLAT_SESSIONS_PAGE_SIZE,
  sessionListStore,
  withFallbackSessionTitle,
} from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { sessionViewsStore } from '../stores/sessionViews';
import { workspacesStore } from '../stores/workspaces';
import { useSessionViews } from './useSessionViews';
import { useWorkspaceViews } from './useWorkspaceViews';
import { useWarningActions } from './useWarningActions';

const FLAT_LOAD_MORE_MAX_PAGES = 5;

export function useFlatSessions() {
  const list = sessionListStore();
  const { pushOperationFailure } = useWarningActions();
  const { unpinnedFlatSessionsAll } = useSessionViews();
  const { workspacesView } = useWorkspaceViews();

  function isTombstoned(sessionId: string): boolean {
    return list.hasArchiveTombstone(sessionId) || list.hasDeletedTombstone(sessionId);
  }

  function upsertFlatSessionsPage(
    page: SessionsPage,
    opts?: { resetFrontier?: boolean; excludePinnedWorkspaces?: boolean },
  ): number {
    const existing = new Set(sessionsStore().sessions.map((s) => s.id));
    const fresh = page.items
      .filter((s) => !existing.has(s.id) && !isTombstoned(s.id) && ((s.lastPrompt ?? '').length > 0 || Boolean(s.projectId)))
      .map(withFallbackSessionTitle);
    for (const s of fresh) list.notePoolInsert(s.id);
    if (fresh.length > 0) sessionsStore().setSessions([...sessionsStore().sessions, ...fresh]);
    for (const item of page.items) {
      if (existing.has(item.id) && item.pullRequest !== undefined) {
        const pr = item.pullRequest;
        sessionsStore().updateSession(item.id, (s) => (s.pullRequest === pr ? s : { ...s, pullRequest: pr }));
      }
    }
    if (page.items.length > 0) {
      const pageOldest = Math.min(...page.items.map((s) => Date.parse(s.updatedAt)));
      const frontier = sessionViewsStore().flatSessionsFrontier;
      sessionViewsStore().setFlatSessionsFrontier(
        opts?.resetFrontier === true || frontier === null
          ? pageOldest
          : Math.min(frontier, pageOldest),
      );
    }
    list.flatSessionsNextPageToken = page.nextPageToken;
    list.flatSessionsHasMore = page.hasMore;
    const visibleWorkspaceIds = new Set(workspacesView.value.map((w) => w.id));
    const pinnedWorkspaceIds =
      opts?.excludePinnedWorkspaces === true
        ? new Set(workspacesStore().pinnedWorkspaceIds)
        : null;
    return page.items.filter((s) => {
      if (((s.lastPrompt ?? '').length === 0 && !s.projectId) || isTombstoned(s.id)) return false;
      const wid = workspacesStore().workspaceIdForSession({ workspaceId: s.workspaceId, cwd: s.cwd });
      if (!visibleWorkspaceIds.has(wid)) return false;
      if (pinnedWorkspaceIds?.has(wid)) return false;
      return true;
    }).length;
  }

  async function fetchFlatSessionsFirstPage(options?: ReadRequestOptions): Promise<void> {
    const requestOptions = list.backgroundReadOptions(options);
    requestOptions.signal.throwIfAborted();
    const page = await getClientApi().listSessions({
      pageSize: FLAT_SESSIONS_PAGE_SIZE,
      include: 'git',
    }, requestOptions);
    requestOptions.signal.throwIfAborted();
    upsertFlatSessionsPage(page, { resetFrontier: true });
    list.flatSessionsSeeded = true;
  }

  async function ensureFlatSessions(): Promise<void> {
    if (list.flatSessionsSeeded || list.flatSessionsLoading) return;
    const options = list.backgroundReadOptions();
    list.flatSessionsLoading = true;
    try {
      await fetchFlatSessionsFirstPage(options);
    } catch (err) {
      if (!options.signal.aborted) pushOperationFailure('ensureFlatSessions', err);
    } finally {
      if (!options.signal.aborted) list.flatSessionsLoading = false;
    }
  }

  async function loadMoreFlatSessions(opts?: {
    excludePinnedWorkspaces?: boolean;
    minUnpinnedCount?: number;
  }): Promise<void> {
    if (list.flatSessionsLoading || list.flatSessionsLoadingMore) return;
    if (!list.flatSessionsHasMore) return;
    const options = list.backgroundReadOptions();
    list.flatSessionsLoadingMore = true;
    try {
      if (!list.flatSessionsSeeded) {
        await fetchFlatSessionsFirstPage(options);
        if (
          opts?.excludePinnedWorkspaces !== true ||
          unpinnedFlatSessionsAll.value.length >=
            (opts.minUnpinnedCount ?? FLAT_SESSIONS_PAGE_SIZE)
        ) {
          return;
        }
      }
      if (list.flatSessionsNextPageToken === null) return;
      for (let attempt = 0; attempt < FLAT_LOAD_MORE_MAX_PAGES; attempt += 1) {
        options.signal.throwIfAborted();
        const pageToken = list.flatSessionsNextPageToken;
        if (pageToken === null || !list.flatSessionsHasMore) break;
        let page: SessionsPage;
        try {
          page = await getClientApi().listSessions({
            pageSize: FLAT_SESSIONS_PAGE_SIZE,
            pageToken,
            include: 'git',
          }, options);
        } catch (err) {
          options.signal.throwIfAborted();
          if (!isPageTokenMismatchError(err)) throw err;
          list.flatSessionsNextPageToken = null;
          await fetchFlatSessionsFirstPage(options);
          break;
        }
        options.signal.throwIfAborted();
        const added = upsertFlatSessionsPage(page, {
          excludePinnedWorkspaces: opts?.excludePinnedWorkspaces,
        });
        if (opts?.excludePinnedWorkspaces === true && opts.minUnpinnedCount !== undefined) {
          if (unpinnedFlatSessionsAll.value.length >= opts.minUnpinnedCount) break;
        } else if (added > 0) {
          break;
        }
      }
    } catch (err) {
      if (!options.signal.aborted) pushOperationFailure('loadMoreFlatSessions', err);
    } finally {
      if (!options.signal.aborted) list.flatSessionsLoadingMore = false;
    }
  }

  async function ensureSidebarFlatSessions(
    minUnpinnedCount = FLAT_SESSIONS_PAGE_SIZE,
  ): Promise<void> {
    await ensureFlatSessions();
    if (
      list.flatSessionsSeeded &&
      list.flatSessionsHasMore &&
      unpinnedFlatSessionsAll.value.length < minUnpinnedCount
    ) {
      await loadMoreFlatSessions({
        excludePinnedWorkspaces: true,
        minUnpinnedCount,
      });
    }
  }

  return {
    fetchFlatSessionsFirstPage,
    ensureFlatSessions,
    loadMoreFlatSessions,
    ensureSidebarFlatSessions,
  };
}
