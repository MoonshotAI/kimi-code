import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { setSessionLifecycleHandlers } from '../../../src/renderer/client/client/sessionLifecycle';
import { useStoreHooks } from '../../../src/renderer/client/composables/useStoreHooks';
import { sessionListStore } from '../../../src/renderer/client/stores/sessionList';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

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
