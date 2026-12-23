import { afterEach, describe, expect, it } from 'vitest';

import type { AppSession } from '../../../src/renderer/core/api';
import { useSidebarSessionLists } from '../../../src/renderer/client/composables/useSidebarSessionLists';
import { sessionListStore } from '../../../src/renderer/client/stores/sessionList';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

function rows(count: number, overrides: (index: number) => Partial<AppSession> = () => ({})): AppSession[] {
  return Array.from({ length: count }, (_, index) =>
    appSession({
      id: `s${index}`,
      workspaceId: 'ws',
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, count - index)).toISOString(),
      ...overrides(index),
    }),
  );
}

afterEach(() => {
  sessionsStore().setSessions([]);
  sessionListStore().resetSessionList();
  showOnlyWorkspace(null);
});

describe('useSidebarSessionLists', () => {
  it('stretches the first flat page to the oldest row that still waits for the user', () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions(rows(52, (index) => (index === 51 ? { pendingInteraction: 'question' } : {})));

    const { flatSessions } = useSidebarSessionLists();

    expect(flatSessions.value).toHaveLength(52);
    expect(flatSessions.value.at(-1)?.id).toBe('s51');
  });

  it('shares the archived list window between every caller', () => {
    showOnlyWorkspace('ws');
    sessionListStore().doneSessions = rows(55, () => ({ archived: true }));
    sessionListStore().doneSessionsHasMore = false;
    const { doneSessions, doneSessionsHasMore } = useSidebarSessionLists();
    const { loadMoreDoneSessions } = useSidebarSessionLists();

    expect(doneSessions.value).toHaveLength(50);
    expect(doneSessionsHasMore.value).toBe(true);

    loadMoreDoneSessions();

    expect(doneSessions.value).toHaveLength(55);
    expect(doneSessionsHasMore.value).toBe(false);
  });
});
