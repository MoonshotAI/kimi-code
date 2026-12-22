import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppSession } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useSessionWorkReconcile } from '../../../src/renderer/client/composables/useSessionWorkReconcile';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

function listing(sessions: AppSession[]) {
  return { items: sessions, hasMore: false, nextPageToken: null, total: sessions.length };
}

function useListing(result: Promise<ReturnType<typeof listing>>): void {
  initClientApi(createFakeKimiWebApi({ listSessions: vi.fn(() => result) } as never));
}

afterEach(() => {
  connectionStore().markDisconnected();
  sessionsStore().setSessions([]);
  resetClientApi();
});

describe('useSessionWorkReconcile', () => {
  it('replaces stale work state with the listed baseline after a reconnect', async () => {
    sessionsStore().setSessions([appSession({ id: 's1', busy: true, mainTurnActive: true })]);
    connectionStore().markConnected();
    useListing(Promise.resolve(listing([appSession({ id: 's1', busy: false })])));
    const { reconcileSessionWorkAfterReconnect } = useSessionWorkReconcile();

    await reconcileSessionWorkAfterReconnect();

    expect(sessionsStore().sessions[0]).toMatchObject({ id: 's1', busy: false, mainTurnActive: false });
    expect(connectionStore().sessionWorkBaseline.run).toBeNull();
  });

  it('keeps the live state of a session that reported work while the listing was in flight', async () => {
    sessionsStore().setSessions([appSession({ id: 's1', busy: true, mainTurnActive: true })]);
    connectionStore().markConnected();
    let resolveListing!: (value: ReturnType<typeof listing>) => void;
    useListing(new Promise((resolve) => {
      resolveListing = resolve;
    }));
    const { reconcileSessionWorkAfterReconnect } = useSessionWorkReconcile();

    const reconciled = reconcileSessionWorkAfterReconnect();
    connectionStore().sessionWorkBaseline.run?.workEventSessions.add('s1');
    resolveListing(listing([appSession({ id: 's1', busy: false })]));
    await reconciled;

    expect(sessionsStore().sessions[0]).toMatchObject({ id: 's1', busy: true, mainTurnActive: true });
  });
});
