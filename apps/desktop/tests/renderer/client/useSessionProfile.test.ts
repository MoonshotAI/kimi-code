import { afterEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, type AppAgentState, type AppSessionProfileUpdate } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useMainAgentState } from '../../../src/renderer/client/composables/useMainAgentState';
import { useSessionProfile } from '../../../src/renderer/client/composables/useSessionProfile';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const logs = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/core/lib')>();
  return { ...actual, logError: logs.error };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const saved: AppSessionProfileUpdate = { session: appSession({ id: 's1' }) };

afterEach(() => {
  resetClientApi();
  sessionsStore().setSessions([]);
  sessionRuntimeStore().profileWriteChainBySid.clear();
  permissionsStore().clearSession('s1');
  agentStatesStore().$resetSession('s1');
  warningsStore().warnings = [];
  logs.error.mockReset();
});

describe('useSessionProfile', () => {
  it('writes one session profile in order for every caller and settles after the last write', async () => {
    const first = deferred<AppSessionProfileUpdate>();
    const updateSession = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => saved);
    initClientApi(createFakeKimiWebApi({ updateSession }));
    sessionsStore().setSessions([appSession({ id: 's1' })]);
    const { persistSessionProfile: fromComposer } = useSessionProfile();
    const { persistSessionProfile: fromHeader, whenSessionProfileSettled } = useSessionProfile();

    const plan = fromComposer({ planMode: true }, 's1');
    const swarm = fromHeader({ swarmMode: true }, 's1');
    let settled = false;
    void whenSessionProfileSettled('s1').then(() => {
      settled = true;
    });
    await Promise.resolve();

    expect(updateSession).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    first.resolve(saved);

    expect(await plan).toBe(true);
    expect(await swarm).toBe(true);
    await vi.waitFor(() => expect(settled).toBe(true));
    expect(updateSession.mock.calls.map((call) => call[1])).toEqual([{ planMode: true }, { swarmMode: true }]);
  });

  it('reports a failed write and keeps the writes queued behind it failing too', async () => {
    const updateSession = vi.fn()
      .mockImplementationOnce(async () => {
        throw new DaemonApiError({ code: 50000, msg: 'boom', requestId: '' });
      })
      .mockImplementationOnce(async () => saved);
    initClientApi(createFakeKimiWebApi({ updateSession }));
    sessionsStore().setSessions([appSession({ id: 's1' })]);
    const { persistSessionProfile } = useSessionProfile();

    const failed = persistSessionProfile({ planMode: true }, 's1');
    const queued = persistSessionProfile({ swarmMode: true }, 's1');

    expect(await failed).toBe(false);
    expect(await queued).toBe(false);
    expect(updateSession).toHaveBeenCalledTimes(2);
    expect(logs.error).toHaveBeenCalledWith('[kimi-code] operation failed: persistSessionProfile', expect.any(DaemonApiError));
    expect(warningsStore().warnings).toHaveLength(1);
  });

  describe('a new session with its own thinking level', () => {
    const agent = (permissionMode: 'manual' | 'auto', profileRevision: number): AppAgentState => ({
      status: 'idle',
      compacting: false,
      model: 'm',
      thinking: 'high',
      permissionMode,
      planMode: false,
      swarmMode: false,
      towerMode: false,
      profileRevision,
    });

    async function savePermission(pushedMeanwhile?: AppAgentState) {
      const answer = deferred<AppSessionProfileUpdate>();
      initClientApi(createFakeKimiWebApi({ updateSession: () => answer.promise }));
      sessionsStore().setSessions([appSession({ id: 's1' })]);
      permissionsStore().materializeDraft('s1', 'manual');
      const written = useSessionProfile().persistSessionProfile({ thinking: 'high', permissionMode: 'manual' }, 's1', true);
      if (pushedMeanwhile !== undefined) {
        useMainAgentState().applyMainAgentState('s1', agentStatesStore().setState('s1', 'main', pushedMeanwhile));
      }
      answer.resolve({ ...saved, agent: agent('manual', 2) });
      await written;
      return permissionsStore().forSession('s1');
    }

    it('shows the saved permission before the server pushes the state of the session', async () => {
      expect(await savePermission()).toBe('manual');
    });

    it('shows the permission another window picked before the answer arrived', async () => {
      expect(await savePermission(agent('auto', 3))).toBe('auto');
    });
  });
});
