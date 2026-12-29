import { computed } from 'vue';
import type { AppSession } from '../../core/api';
import {
  basename,
  filterListedSessions,
  isSessionWorktreeSettingUp,
  isVisibleToClient,
  parsePinnedEntryKey,
  partitionByPinned,
  reconcilePinnedOrder,
  sessionEnvironmentTag,
  sessionStatusEntry,
  type SessionDisplayStatusInput,
  type SessionPendingCounts,
  type SessionStatusEntry,
} from '../../core/lib';
import type { PinnedEntry, Session, WorkspaceGroup } from '../../core/client/types';
import { createSessionRowMemo, createWorkspaceGroupMemo } from '../../core/client';
import { useHostProfile } from '../../core/composables';
import { t } from '../client/deps';
import { approvalsStore } from '../stores/approvals';
import { hostsStore } from '../stores/hosts';
import { pinnedOrderStore } from '../stores/pinnedOrder';
import { projectsStore } from '../stores/projects';
import { promptStore } from '../stores/prompt';
import { formatTime, sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { SESSIONS_INITIAL_PAGE_SIZE, workspacesStore } from '../stores/workspaces';
import { useMainAgentState } from './useMainAgentState';
import { folderShowsMore } from './useTowerOnlyFolders';
import { useWorkspaceViews } from './useWorkspaceViews';

function createSessionViews() {
  const views = sessionViewsStore();
  const { isMainCompactingOrStarting } = useMainAgentState();
  const { towerChatWorkspaceIds, towerOnlyWorkspaceIds, visibleWorkspaceIds, workspaceById, workspacesView } = useWorkspaceViews();

  const sessionById = computed<ReadonlyMap<string, AppSession>>(
    () => new Map(sessionsStore().sessions.map((session) => [session.id, session])),
  );

  const mainChatIds = computed<ReadonlySet<string>>(
    () => new Set(projectsStore().projects.flatMap((project) => project.coordinatorSessionId ?? [])),
  );
  const projectNameById = computed<ReadonlyMap<string, string>>(
    () => new Map(projectsStore().projects.map((project) => [project.id, project.name])),
  );

  function isMainTurnActive(sessionId: string, listed?: boolean): boolean {
    return (
      (promptStore().inFlightBySession[sessionId] ?? false) ||
      (listed ?? sessionById.value.get(sessionId)?.mainTurnActive ?? false)
    );
  }

  function isSessionRowBusy(session: AppSession): boolean {
    return (
      isMainTurnActive(session.id, session.mainTurnActive) ||
      isMainCompactingOrStarting(session.id) ||
      isSessionWorktreeSettingUp(session)
    );
  }

  const forViewRows = createSessionRowMemo();
  const flatRows = createSessionRowMemo();
  const projectRows = createSessionRowMemo();
  const pinnedRows = createSessionRowMemo();
  const desktopGroups = createWorkspaceGroupMemo();
  const desktopPinnedGroups = createWorkspaceGroupMemo();
  const mobileGroups = createWorkspaceGroupMemo();

  const pendingBySession = computed<Record<string, SessionPendingCounts>>(() => {
    const out: Record<string, SessionPendingCounts> = Object.fromEntries(Object.entries(views.localApprovalCounts).map(([sid, count]) => [sid, { approvals: count, questions: 0 }]));
    for (const [sid, list] of Object.entries(approvalsStore().approvalsBySession)) {
      if (list.length > 0) (out[sid] ??= { approvals: 0, questions: 0 }).approvals += list.length;
    }
    for (const [sid, list] of Object.entries(approvalsStore().questionsBySession)) {
      if (list.length > 0) (out[sid] ??= { approvals: 0, questions: 0 }).questions = list.length;
    }
    return out;
  });

  function statusInputOf(
    s: AppSession,
    busy: boolean = isSessionRowBusy(s),
  ): Omit<SessionDisplayStatusInput, 'approvalCount' | 'questionCount'> {
    return {
      busy,
      unread: views.unreadBySession[s.id] ?? false,
      pendingInteraction: s.pendingInteraction,
      lastTurnReason: s.lastTurnReason,
    };
  }

  function entryOf(s: AppSession, busy?: boolean): SessionStatusEntry {
    return sessionStatusEntry(statusInputOf(s, busy), pendingBySession.value[s.id]);
  }

  function sessionStatusFor(
    sessionId: string,
    overrides?: { busy?: boolean; unread?: boolean; pending?: SessionPendingCounts },
  ): SessionStatusEntry {
    const s = sessionById.value.get(sessionId);
    return sessionStatusEntry(
      {
        busy: overrides?.busy ?? (s !== undefined && isSessionRowBusy(s)),
        unread: overrides?.unread ?? (views.unreadBySession[sessionId] ?? false),
        pendingInteraction: overrides?.pending === undefined ? s?.pendingInteraction : 'none',
        lastTurnReason: s?.lastTurnReason,
      },
      overrides?.pending ?? pendingBySession.value[sessionId],
    );
  }

  const listedSessions = computed<readonly AppSession[]>(() =>
    filterListedSessions(sessionsStore().sessions, useHostProfile().visibilityKind.value),
  );

  const sessions = computed<Session[]>(() => {
    const _trackedClock = views.sessionTimeClock;
    return sessionsStore().sessions
      .toSorted((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .map((s) => {
        const busy = isSessionRowBusy(s);
        const entry = entryOf(s, busy);
        return {
          id: s.id,
          title: s.title,
          time: formatTime(t, s.updatedAt),
          busy,
          status: entry.status,
          unread: views.unreadBySession[s.id] ?? false,
          approvals: entry.approvals,
          questions: entry.questions,
          pendingInteraction: s.pendingInteraction,
          lastTurnReason: s.lastTurnReason,
          updatedAt: s.updatedAt,
          archived: s.archived,
          workspaceId: workspacesStore().workspaceIdForSession(s),
          cwd: s.cwd,
          ...(s.projectId ? { projectId: s.projectId } : {}),
        };
      });
  });

  const sessionsForView = computed<Session[]>(() => {
    const _trackedClock = views.sessionTimeClock;
    const { workspaceIdForSession } = workspacesStore();
    return forViewRows(
      listedSessions.value
        .filter((s) => !s.parentSessionId && visibleWorkspaceIds.value.has(workspaceIdForSession(s)))
        .map((s) => ({
          ...baseRow(s),
          ...placedRow(s, workspaceById.value, workspaceIdForSession),
          lastPrompt: s.lastPrompt,
          pullRequest: s.pullRequest,
        })),
    );
  });

  const flatSessionsAll = computed<Session[]>(() => {
    const _trackedClock = views.sessionTimeClock;
    const { workspaceIdForSession } = workspacesStore();
    const pinnedSet = new Set(sessionsStore().pinnedSessionIds);
    const byUpdatedDesc = (a: AppSession, b: AppSession) =>
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    const frontier = views.flatSessionsFrontier;
    const rows: AppSession[] = [];
    for (const s of listedSessions.value) {
      if (
        s.parentSessionId ||
        s.archived ||
        Boolean(s.projectId) ||
        pinnedSet.has(s.id) ||
        !visibleWorkspaceIds.value.has(workspaceIdForSession(s))
      ) {
        continue;
      }
      const hasStatus = entryOf(s).status !== 'idle';
      if (!hasStatus && frontier !== null && new Date(s.updatedAt).getTime() < frontier) continue;
      rows.push(s);
    }
    rows.sort(byUpdatedDesc);
    return flatRows(
      rows.map((s) => ({
        ...baseRow(s),
        ...placedRow(s, workspaceById.value, workspaceIdForSession),
        lastPrompt: s.lastPrompt,
        updatedAt: s.updatedAt,
        cwdLabel: s.cwd ? basename(s.cwd) : '-',
        pullRequest: s.pullRequest,
      })),
    );
  });

  const unpinnedFlatSessionsAll = computed<Session[]>(() => {
    const pinned = new Set(workspacesStore().pinnedWorkspaceIds);
    if (pinned.size === 0) return flatSessionsAll.value;
    return flatSessionsAll.value.filter((s) => !pinned.has(s.workspaceId ?? ''));
  });

  const projectSessions = computed<Session[]>(() => {
    const _trackedClock = views.sessionTimeClock;
    const { workspaceIdForSession } = workspacesStore();
    const pinnedSet = new Set(sessionsStore().pinnedSessionIds);
    const byUpdatedDesc = (a: AppSession, b: AppSession) =>
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    const rows = listedSessions.value
      .filter(
        (s) =>
          Boolean(s.projectId) &&
          !s.parentSessionId &&
          !s.archived &&
          (!pinnedSet.has(s.id) || mainChatIds.value.has(s.id)) &&
          visibleWorkspaceIds.value.has(workspaceIdForSession(s)),
      )
      .toSorted(byUpdatedDesc);
    return projectRows(
      rows.map((s) => ({
        ...baseRow(s),
        ...placedRow(s, workspaceById.value, workspaceIdForSession),
        lastPrompt: s.lastPrompt,
        updatedAt: s.updatedAt,
        cwdLabel: s.cwd ? basename(s.cwd) : '-',
        pullRequest: s.pullRequest,
      })),
    );
  });

  function rowTitle(s: { id: string; title: string }): string {
    if (s.title !== '') return s.title;
    const held = promptStore().heldFirstPromptBySession[s.id];
    if (held === undefined) return s.title;
    const text = held.content
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join(' ')
      .trim();
    return text.split('\n')[0]?.slice(0, 80) ?? s.title;
  }

  function baseRow(s: AppSession): Session {
    const busy = isSessionRowBusy(s);
    const entry = entryOf(s, busy);
    return {
      id: s.id,
      title: rowTitle(s),
      time: formatTime(t, s.updatedAt),
      busy,
      status: entry.status,
      unread: views.unreadBySession[s.id] ?? false,
      approvals: entry.approvals,
      questions: entry.questions,
      pendingInteraction: s.pendingInteraction,
      lastTurnReason: s.lastTurnReason,
      ...(s.projectId ? { projectId: s.projectId } : {}),
      environment: sessionEnvironmentTag(s),
    };
  }

  function placedRow(
    s: AppSession,
    workspaceById: ReadonlyMap<string, { readonly name: string; readonly hostId?: string }>,
    workspaceIdForSession: (s: AppSession) => string,
  ): Pick<Session, 'workspaceId' | 'workspaceName' | 'hostId'> {
    const workspaceId = workspaceIdForSession(s);
    const ws = workspaceById.get(workspaceId);
    return { workspaceId, workspaceName: ws?.name, hostId: ws?.hostId };
  }

  function buildWorkspaceGroups(excludePinned: boolean): WorkspaceGroup[] {
    const _trackedClock = views.sessionTimeClock;
    const pinnedSet = new Set(sessionsStore().pinnedSessionIds);
    const byId = new Map<string, Session[]>();
    const pinnedCountByWorkspace = new Map<string, number>();
    for (const s of listedSessions.value.toSorted(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )) {
      if (s.parentSessionId) continue;
      if (s.archived) continue;
      if (s.projectId) continue;
      const wid = workspacesStore().workspaceIdForSession(s);
      if (excludePinned && pinnedSet.has(s.id)) {
        pinnedCountByWorkspace.set(wid, (pinnedCountByWorkspace.get(wid) ?? 0) + 1);
        continue;
      }
      const view: Session = { ...baseRow(s), updatedAt: s.updatedAt };
      const list = byId.get(wid) ?? [];
      list.push(view);
      byId.set(wid, list);
    }
    return workspacesView.value.map((w) => {
      const unavailable = hostsStore().unavailable(w.hostId);
      return {
        workspace: w,
        sessions: unavailable ? [] : byId.get(w.id) ?? [],
        pinnedCount: unavailable ? 0 : pinnedCountByWorkspace.get(w.id) ?? 0,
        hasMore: !unavailable && folderShowsMore(w.id, towerChatWorkspaceIds.value.has(w.id)),
        loadingMore: !unavailable && (workspacesStore().sessionsLoadingMoreByWorkspace[w.id] ?? false),
        initialCount: workspacesStore().sessionsInitialCountByWorkspace[w.id] ?? SESSIONS_INITIAL_PAGE_SIZE,
      };
    });
  }

  const allWorkspaceGroups = computed<WorkspaceGroup[]>(() => desktopGroups(buildWorkspaceGroups(true)));

  function withoutTowerOnly(groups: WorkspaceGroup[]): WorkspaceGroup[] {
    const towerOnly = towerOnlyWorkspaceIds.value;
    return towerOnly.size === 0 ? groups : groups.filter((group) => !towerOnly.has(group.workspace.id));
  }

  const workspaceGroups = computed<WorkspaceGroup[]>(() => withoutTowerOnly(allWorkspaceGroups.value));

  const unpinnedWorkspaceGroups = computed<WorkspaceGroup[]>(() => {
    const pinned = new Set(workspacesStore().pinnedWorkspaceIds);
    return workspaceGroups.value.filter((group) => !pinned.has(group.workspace.id));
  });

  const pinnedWorkspaceGroups = computed<WorkspaceGroup[]>(() => {
    const byId = new Map(allWorkspaceGroups.value.map((group) => [group.workspace.id, group]));
    const pinned = workspacesStore().pinnedWorkspaceIds
      .map((id) => byId.get(id))
      .filter((group): group is WorkspaceGroup => group !== undefined);
    return desktopPinnedGroups(pinned);
  });

  const mobileWorkspaceGroups = computed<WorkspaceGroup[]>(() => mobileGroups(withoutTowerOnly(buildWorkspaceGroups(false))));

  const pinnedSessions = computed<Session[]>(() => {
    const _trackedClock = views.sessionTimeClock;
    const { workspaceIdForSession } = workspacesStore();
    const candidates = listedSessions.value.filter(
      (s) =>
        !s.parentSessionId &&
        !s.archived &&
        !mainChatIds.value.has(s.id) &&
        visibleWorkspaceIds.value.has(workspaceIdForSession(s)),
    );
    const pinned = partitionByPinned(candidates, sessionsStore().pinnedSessionIds).pinned;
    return pinnedRows(
      pinned.map((s) => ({
        ...baseRow(s),
        ...placedRow(s, workspaceById.value, workspaceIdForSession),
        ...(s.projectId && projectNameById.value.has(s.projectId)
          ? { workspaceName: projectNameById.value.get(s.projectId) }
          : {}),
        updatedAt: s.updatedAt,
        pinned: true,
        cwdLabel: s.cwd ? basename(s.cwd) : '-',
        pullRequest: s.pullRequest,
      })),
    );
  });

  let prevPinnedEntries: PinnedEntry[] = [];

  const pinnedEntries = computed<PinnedEntry[]>(() => {
    const groupsById = new Map(
      pinnedWorkspaceGroups.value.map((group) => [group.workspace.id, group]),
    );
    const sessionsById = new Map(
      pinnedSessions.value.map((session) => [session.id, session]),
    );
    const orderedKeys = reconcilePinnedOrder(
      pinnedOrderStore().pinnedOrder,
      workspacesStore().pinnedWorkspaceIds,
      sessionsStore().pinnedSessionIds,
    );
    const next: PinnedEntry[] = [];
    for (const key of orderedKeys) {
      const parsed = parsePinnedEntryKey(key);
      if (!parsed) continue;
      if (parsed.kind === 'workspace') {
        const group = groupsById.get(parsed.id);
        if (group) next.push({ key, kind: 'workspace', group });
      } else {
        const session = sessionsById.get(parsed.id);
        if (session) next.push({ key, kind: 'session', session });
      }
    }
    if (
      next.length === prevPinnedEntries.length &&
      next.every((entry, idx) => {
        const prev = prevPinnedEntries[idx]!;
        return (
          prev.key === entry.key &&
          prev.kind === entry.kind &&
          (entry.kind === 'workspace'
            ? prev.kind === 'workspace' && prev.group === entry.group
            : prev.kind === 'session' && prev.session === entry.session)
        );
      })
    ) {
      return prevPinnedEntries;
    }
    prevPinnedEntries = next;
    return next;
  });

  const activeSessionTitle = computed<string>(() => {
    const id = sessionsStore().activeSessionId;
    return sessionsStore().sessions.find((s) => s.id === id)?.title ?? '';
  });

  const activeSessionPinned = computed<boolean>(() => {
    const id = sessionsStore().activeSessionId;
    return !!id && sessionsStore().pinnedSessionIds.includes(id);
  });

  const activeSessionPinnable = computed<boolean>(() => {
    const id = sessionsStore().activeSessionId;
    return !!id && !mainChatIds.value.has(id);
  });

  const activeSessionArchived = computed<boolean>(() => {
    const id = sessionsStore().activeSessionId;
    if (!id) return false;
    return sessionsStore().sessions.find((s) => s.id === id)?.archived === true;
  });

  function recentSessionsForWorkspace(
    workspaceId: string | null,
    limit: number,
    doneSessions: AppSession[],
  ): Session[] {
    if (!workspaceId) return [];
    const ws = workspaceById.value.get(workspaceId);
    if (hostsStore().unavailable(ws?.hostId)) return [];
    const toRow = (s: AppSession, doneAt?: string): Session => {
      const busy = doneAt === undefined && isSessionRowBusy(s);
      const entry = doneAt === undefined ? entryOf(s, busy) : sessionStatusEntry({ busy: false, unread: false });
      return {
        id: s.id,
        title: rowTitle(s),
        time: formatTime(t, doneAt ?? s.updatedAt),
        busy,
        status: entry.status,
        unread: doneAt === undefined && (views.unreadBySession[s.id] ?? false),
        approvals: entry.approvals,
        questions: entry.questions,
        pendingInteraction: doneAt === undefined ? s.pendingInteraction : undefined,
        lastTurnReason: doneAt === undefined ? s.lastTurnReason : undefined,
        lastPrompt: s.lastPrompt,
        updatedAt: doneAt ?? s.updatedAt,
        workspaceId,
        workspaceName: ws?.name,
        hostId: ws?.hostId,
        archived: doneAt !== undefined,
        cwdLabel: s.cwd ? basename(s.cwd) : '-',
        pullRequest: s.pullRequest,
        environment: sessionEnvironmentTag(s),
      };
    };
    const open = listedSessions.value
      .filter(
        (s) =>
          !s.parentSessionId &&
          !s.archived &&
          !s.projectId &&
          workspacesStore().workspaceIdForSession(s) === workspaceId,
      )
      .toSorted((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    const done = doneSessions.filter(
      (s) =>
        !s.projectId &&
        isVisibleToClient(s.visibility, useHostProfile().visibilityKind.value) &&
        workspacesStore().workspaceIdForSession(s) === workspaceId,
    );
    return [
      ...open.map((s) => toRow(s)),
      ...done.map((s) => toRow(s, s.updatedAt)),
    ].slice(0, limit);
  }

  return {
    sessions,
    sessionsForView,
    flatSessionsAll,
    unpinnedFlatSessionsAll,
    projectSessions,
    allWorkspaceGroups,
    workspaceGroups,
    unpinnedWorkspaceGroups,
    pinnedWorkspaceGroups,
    mobileWorkspaceGroups,
    pinnedSessions,
    pinnedEntries,
    pendingBySession,
    activeSessionTitle,
    activeSessionPinned,
    activeSessionPinnable,
    activeSessionArchived,
    isMainTurnActive,
    sessionStatusFor,
    recentSessionsForWorkspace,
  };
}

let sharedViews: ReturnType<typeof createSessionViews> | undefined;

export function useSessionViews() {
  sharedViews ??= createSessionViews();
  return sharedViews;
}
