import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppSession } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { getDraftPromotion, markDraftPromotion, resetDraftPromotion } from '../src/client/draftPromotion';
import { resetObservationScopes, sessionReadScope } from '../src/client/observationScope';
import { useSessionMutations } from '../src/composables/useSessionMutations';
import { permissionsStore } from '../src/stores/permissions';
import { sessionsStore } from '../src/stores/sessions';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { appSession } from '../src/testing/worktreeFixtures';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

afterEach(() => {
  resetClientApi();
  resetDraftPromotion();
  resetObservationScopes();
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
});

describe('useSessionMutations', () => {
  it('aborts reads of the previous session and drops a draft promotion that belongs to another session', () => {
    const { setActiveSessionId } = useSessionMutations();
    setActiveSessionId('a');
    const readsOfA = sessionReadScope.options('a').signal;
    markDraftPromotion({ workspaceId: 'w', sessionId: 'b' });

    setActiveSessionId('b');

    expect(readsOfA?.aborted).toBe(true);
    expect(sessionReadScope.options('b').signal?.aborted).toBe(false);
    expect(sessionsStore().activeSessionId).toBe('b');
    expect(getDraftPromotion()).toEqual({ workspaceId: 'w', sessionId: 'b' });

    permissionsStore().pickInDraft('yolo');
    setActiveSessionId(undefined);

    expect(sessionsStore().activeSessionId).toBeUndefined();
    expect(getDraftPromotion()).toBeNull();
    expect(permissionsStore().draftPick).toBeUndefined();
  });

  it('refreshes a session row once while any caller has a refresh in flight and keeps a title renamed meanwhile', async () => {
    const row = deferred<AppSession>();
    const getSession = vi.fn(() => row.promise);
    initClientApi(createFakeKimiWebApi({ getSession }));
    sessionsStore().setSessions([appSession({ id: 's1', title: 'old', messageCount: 1 })]);
    const { scheduleSessionRowRefresh: fromEvents } = useSessionMutations();
    const { scheduleSessionRowRefresh: fromTurnEnd } = useSessionMutations();

    fromEvents('s1');
    fromTurnEnd('s1');
    sessionsStore().updateSession('s1', (s) => ({ ...s, title: 'renamed' }));
    row.resolve(appSession({ id: 's1', title: 'server', messageCount: 5 }));
    await vi.waitFor(() => expect(sessionsStore().sessions[0]?.messageCount).toBe(5));

    expect(getSession).toHaveBeenCalledTimes(1);
    expect(sessionsStore().sessions[0]?.title).toBe('renamed');

    fromTurnEnd('s1');
    expect(getSession).toHaveBeenCalledTimes(2);
  });
});
