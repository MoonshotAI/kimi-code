import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useSessionWorktreeSync } from '../../../src/renderer/client/composables/useSessionWorktreeSync';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const api = { getGitStatus: vi.fn(() => new Promise(() => undefined)) };

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(api as never));
});

afterEach(() => {
  sessionsStore().setSessions([]);
  showOnlyWorkspace(null);
  resetClientApi();
  vi.clearAllMocks();
});

describe('useSessionWorktreeSync', () => {
  it('reloads the directory views of a session whose working directory moved', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws', cwd: '/repo' })]);
    const { observeSessionWorktrees } = useSessionWorktreeSync();
    const stop = observeSessionWorktrees();

    sessionsStore().updateSession('s1', (session) => ({ ...session, cwd: '/repo/.worktrees/feature' }));
    await nextTick();
    stop();

    expect(api.getGitStatus).toHaveBeenCalledWith('s1', undefined, expect.anything());
  });
});
