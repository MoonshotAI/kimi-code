import { computed, ref } from 'vue';
import { basename, isVisibleToClient, sessionEnvironmentTag, sessionStatusEntry } from '../../core/lib';
import { useHostProfile } from '../../core/composables';
import type { Session } from '../../core/client/types';
import { t } from '../client/deps';
import { FLAT_SESSIONS_PAGE_SIZE, sessionListStore } from '../stores/sessionList';
import { formatTime, sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { useFlatSessions } from './useFlatSessions';
import { useSessionViews } from './useSessionViews';
import { useWorkspaceViews } from './useWorkspaceViews';

function createSidebarSessionLists() {
  const {
    flatSessionsAll,
    unpinnedFlatSessionsAll: sidebarFlatSessionsAll,
    pendingBySession,
    recentSessionsForWorkspace: recentSessionRows,
  } = useSessionViews();
  const {
    loadMoreFlatSessions: loadMoreFlatSessionPages,
    ensureSidebarFlatSessions: ensureSidebarFlatSessionPages,
  } = useFlatSessions();
  const { visibleWorkspaceIds, workspaceById } = useWorkspaceViews();

  function recentSessionsForWorkspace(workspaceId: string | null, limit = 6): Session[] {
    return recentSessionRows(workspaceId, limit, sessionListStore().doneSessions);
  }

  const flatVisibleCount = ref(FLAT_SESSIONS_PAGE_SIZE);

  const flatRenderCount = computed<number>(() => {
    const all = flatSessionsAll.value;
    let window = flatVisibleCount.value;
    for (let i = all.length - 1; i >= window; i--) {
      if (all[i]!.status !== 'idle') {
        window = i + 1;
        break;
      }
    }
    return window;
  });

  const flatSessions = computed<Session[]>(() =>
    flatSessionsAll.value.slice(0, flatRenderCount.value),
  );

  const flatSessionsHasMore = computed(
    () =>
      sessionListStore().flatSessionsHasMore || flatRenderCount.value < flatSessionsAll.value.length,
  );

  function loadMoreFlatSessions(): void {
    flatVisibleCount.value = flatRenderCount.value + FLAT_SESSIONS_PAGE_SIZE;
    if (
      flatVisibleCount.value > flatSessionsAll.value.length &&
      sessionListStore().flatSessionsHasMore
    ) {
      void loadMoreFlatSessionPages();
    }
  }

  const sidebarFlatVisibleCount = ref(FLAT_SESSIONS_PAGE_SIZE);

  const sidebarFlatRenderCount = computed<number>(() => {
    const all = sidebarFlatSessionsAll.value;
    let window = sidebarFlatVisibleCount.value;
    for (let i = all.length - 1; i >= window; i--) {
      if (all[i]!.status !== 'idle') {
        window = i + 1;
        break;
      }
    }
    return window;
  });

  const sidebarFlatSessions = computed<Session[]>(() =>
    sidebarFlatSessionsAll.value.slice(0, sidebarFlatRenderCount.value),
  );

  const sidebarFlatSessionsHasMore = computed(
    () =>
      sessionListStore().flatSessionsHasMore ||
      sidebarFlatRenderCount.value < sidebarFlatSessionsAll.value.length,
  );

  function ensureSidebarFlatSessions(): Promise<void> {
    return ensureSidebarFlatSessionPages(sidebarFlatVisibleCount.value);
  }

  function loadMoreSidebarFlatSessions(): void {
    sidebarFlatVisibleCount.value = sidebarFlatRenderCount.value + FLAT_SESSIONS_PAGE_SIZE;
    if (
      sidebarFlatVisibleCount.value > sidebarFlatSessionsAll.value.length &&
      sessionListStore().flatSessionsHasMore
    ) {
      void loadMoreFlatSessionPages({
        excludePinnedWorkspaces: true,
        minUnpinnedCount: sidebarFlatVisibleCount.value,
      });
    }
  }

  const doneVisibleCount = ref(FLAT_SESSIONS_PAGE_SIZE);

  const doneSessionsAll = computed<Session[]>(() => {
    const _trackedClock = sessionViewsStore().sessionTimeClock;
    const visibilityKind = useHostProfile().visibilityKind.value;
    return sessionListStore().doneSessions
      .filter(
        (s) =>
          isVisibleToClient(s.visibility, visibilityKind) &&
          visibleWorkspaceIds.value.has(workspacesStore().workspaceIdForSession(s)),
      )
      .map((s) => {
        const workspaceId = workspacesStore().workspaceIdForSession(s);
        const ws = workspaceById.value.get(workspaceId);
        const live = sessionsStore().sessions.find((p) => p.id === s.id);
        const updatedAt =
          live !== undefined && new Date(live.updatedAt).getTime() > new Date(s.updatedAt).getTime()
            ? live.updatedAt
            : s.updatedAt;
        const busy = live?.busy ?? s.busy;
        const pendingInteraction = live?.pendingInteraction ?? s.pendingInteraction;
        const lastTurnReason = live?.lastTurnReason ?? s.lastTurnReason;
        const unread = sessionViewsStore().unreadBySession[s.id] ?? false;
        const entry = sessionStatusEntry(
          { busy, unread, pendingInteraction, lastTurnReason },
          pendingBySession.value[s.id],
        );
        return {
          id: s.id,
          title: s.title,
          time: formatTime(t, updatedAt),
          busy,
          status: entry.status,
          unread,
          approvals: entry.approvals,
          questions: entry.questions,
          pendingInteraction,
          lastTurnReason,
          lastPrompt: s.lastPrompt,
          updatedAt,
          workspaceId,
          workspaceName: ws?.name,
          hostId: ws?.hostId,
          archived: true,
          cwdLabel: s.cwd ? basename(s.cwd) : '-',
          pullRequest: s.pullRequest,
          environment: sessionEnvironmentTag(s),
        };
      })
      .toSorted((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  });

  const doneSessions = computed<Session[]>(() =>
    doneSessionsAll.value.slice(0, doneVisibleCount.value),
  );

  const doneSessionsHasMore = computed(
    () => sessionListStore().doneSessionsHasMore || doneVisibleCount.value < doneSessionsAll.value.length,
  );

  function loadMoreDoneSessions(): void {
    doneVisibleCount.value += FLAT_SESSIONS_PAGE_SIZE;
    if (doneVisibleCount.value > doneSessionsAll.value.length && sessionListStore().doneSessionsHasMore) {
      void sessionListStore().loadMoreDoneSessions();
    }
  }

  return {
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
  };
}

let sharedLists: ReturnType<typeof createSidebarSessionLists> | undefined;

export function useSidebarSessionLists() {
  sharedLists ??= createSidebarSessionLists();
  return sharedLists;
}
