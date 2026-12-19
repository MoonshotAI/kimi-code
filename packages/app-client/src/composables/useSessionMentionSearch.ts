import { computed } from 'vue';
import type { AppSession } from '@moonshot-ai/app-core/api';
import { useHostProfile, useSessionMentions } from '@moonshot-ai/app-core/composables';
import { filterListedSessions } from '@moonshot-ai/app-core/lib';
import { getClientApi } from '../client/api';
import { t } from '../client/deps';
import {
  sessionMentionCandidates as buildSessionMentionCandidates,
  sessionMentionTitle,
  type SessionMentionCandidate,
} from '../lib/sessionReferences';
import { formatTime, sessionViewsStore } from '../stores/sessionViews';
import { sessionsStore } from '../stores/sessions';
import { useWorkspaceViews } from './useWorkspaceViews';

const SESSION_MENTION_SEARCH_PAGE_SIZE = 50;

function createSessionMentionSearch() {
  const { activeWorkspaceId, visibleWorkspace, workspacesView } = useWorkspaceViews();

  function mentionCandidatesFrom(sessions: readonly AppSession[]): SessionMentionCandidate[] {
    return buildSessionMentionCandidates({
      sessions,
      activeSessionId: sessionsStore().activeSessionId,
      activeWorkspaceId: activeWorkspaceId.value,
      workspaceName: (id) => workspacesView.value.find((workspace) => workspace.id === id)?.name,
      formatTime: (iso) => formatTime(t, iso),
    });
  }

  const sessionMentionsAvailable = computed(
    () => useSessionMentions().sessionMentions.value && visibleWorkspace.value?.hostId === undefined,
  );

  const sessionMentionCandidates = computed<SessionMentionCandidate[]>(() => {
    if (!sessionMentionsAvailable.value) return [];
    const _trackedClock = sessionViewsStore().sessionTimeClock;
    return mentionCandidatesFrom(filterListedSessions(sessionsStore().sessions, useHostProfile().visibilityKind.value));
  });

  function sessionLinkTitle(sessionId: string): string | undefined {
    const session = sessionsStore().sessions.find((candidate) => candidate.id === sessionId);
    return session === undefined ? undefined : sessionMentionTitle(session);
  }

  async function loadSessionLinkTitle(sessionId: string): Promise<string | undefined> {
    try {
      return sessionMentionTitle(await getClientApi().getSession(sessionId, { background: true }));
    } catch {
      return undefined;
    }
  }

  async function searchSessionMentions(query: string, options: { signal: AbortSignal }): Promise<SessionMentionCandidate[]> {
    if (!sessionMentionsAvailable.value) return [];
    const page = await getClientApi().listSessions(
      { query, pageSize: SESSION_MENTION_SEARCH_PAGE_SIZE, hasPrompt: true, localOnly: true },
      options,
    );
    return mentionCandidatesFrom(page.items);
  }

  return {
    sessionMentionsAvailable,
    sessionMentionCandidates,
    searchSessionMentions,
    sessionLinkTitle,
    loadSessionLinkTitle,
  };
}

let sharedSearch: ReturnType<typeof createSessionMentionSearch> | undefined;

export function useSessionMentionSearch() {
  sharedSearch ??= createSessionMentionSearch();
  return sharedSearch;
}
