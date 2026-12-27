import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppSession } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { getDraftPromotion, markDraftPromotion, resetDraftPromotion } from '../../../src/renderer/client/client/draftPromotion';
import { resetObservationScopes, sessionReadScope } from '../../../src/renderer/client/client/observationScope';
import { useSessionMutations } from '../../../src/renderer/client/composables/useSessionMutations';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const inputHistory = vi.hoisted(() => ({ settled: [] as Array<{ id: string | undefined; draft: unknown; promotion: unknown }> }));

vi.mock('../../../src/renderer/client/composables/useInputHistory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables/useInputHistory')>();
  const { getDraftPromotion: promotionNow } = await import('../../../src/renderer/client/client/draftPromotion');
  return {
    ...actual,
    settleDraftInputHistory: (id: string | undefined, draft?: unknown) => {
      inputHistory.settled.push({ id, draft, promotion: promotionNow() });
    },
  };
});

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
  showOnlyWorkspace(null);
  inputHistory.settled = [];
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

  it('settles the draft prompt history of the open project once the draft promotion is resolved', () => {
    showOnlyWorkspace('ws');
    markDraftPromotion({ workspaceId: 'ws', sessionId: 'other' });
    const { setActiveSessionId } = useSessionMutations();

    setActiveSessionId('created');

    expect(inputHistory.settled).toEqual([
      { id: 'created', draft: { workspaceId: 'ws', starting: false }, promotion: null },
    ]);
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
