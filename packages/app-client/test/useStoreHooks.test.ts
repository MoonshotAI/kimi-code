import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../src/client/api';
import { setSessionLifecycleHandlers } from '../src/client/sessionLifecycle';
import { useStoreHooks } from '../src/composables/useStoreHooks';
import { sessionListStore } from '../src/stores/sessionList';
import { sessionsStore } from '../src/stores/sessions';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { appSession } from '../src/testing/worktreeFixtures';

const deleted = vi.fn();

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  setSessionLifecycleHandlers({ onSessionDeleted: deleted });
  sessionsStore().setSessions([appSession({ id: 's1' }), appSession({ id: 's2' })]);
});

afterEach(() => {
  setSessionLifecycleHandlers(null);
  sessionsStore().setSessions([]);
  resetClientApi();
  deleted.mockReset();
});

describe('useStoreHooks', () => {
  it('reports sessions deleted locally only while the store hooks are installed', async () => {
    const { installStoreHooks } = useStoreHooks();
    const uninstall = installStoreHooks();

    await sessionListStore().applySessionDeletedLocally('s1');
    expect(deleted).toHaveBeenCalledWith('s1');

    uninstall();
    await sessionListStore().applySessionDeletedLocally('s2');
    expect(deleted).toHaveBeenCalledTimes(1);
  });
});
