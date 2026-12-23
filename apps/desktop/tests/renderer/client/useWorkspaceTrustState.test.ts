import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useWorkspaceTrustState } from '../../../src/renderer/client/composables/useWorkspaceTrustState';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const provider = vi.hoisted(() => ({
  skillsByWorkspace: { value: {} as Record<string, unknown> },
  skillsBySession: { value: {} as Record<string, unknown> },
  loadSkillsForWorkspace: vi.fn(async () => true),
  loadSkillsForSession: vi.fn(async () => true),
}));

vi.mock('../../../src/renderer/client/composables/useModelProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useModelProvider')>()),
  useModelProvider: () => provider,
}));

const api = {
  getWorkspaceTrust: vi.fn(async () => ({ trusted: true })),
  trustWorkspace: vi.fn(async () => ({ trusted: true })),
};

let stop: (() => void) | undefined;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(api as never));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  workspacesStore().clearWorkspaceTrustState(['ws'], true);
  showOnlyWorkspace(null);
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  resetClientApi();
  vi.clearAllMocks();
});

describe('useWorkspaceTrustState', () => {
  it('returns one shared instance', () => {
    expect(useWorkspaceTrustState()).toBe(useWorkspaceTrustState());
  });

  it('reads the trust of the active workspace and loads its skills once it is trusted', async () => {
    showOnlyWorkspace('ws');
    const { activeWorkspaceTrust, observeActiveWorkspace } = useWorkspaceTrustState();

    stop = observeActiveWorkspace();

    await vi.waitFor(() => expect(activeWorkspaceTrust.value).toBe(true));
    expect(api.getWorkspaceTrust).toHaveBeenCalledWith('ws', expect.anything());
    await vi.waitFor(() => expect(provider.loadSkillsForWorkspace).toHaveBeenCalledWith('ws', expect.anything()));
  });

  it('loads skills for the workspace and its open session after the user trusts it', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws' })]);
    sessionsStore().setActiveSessionId('s1');
    const { trustWorkspace } = useWorkspaceTrustState();

    await expect(trustWorkspace('ws')).resolves.toEqual({ status: 'success', trusted: true });

    expect(provider.loadSkillsForWorkspace).toHaveBeenCalledWith('ws');
    expect(provider.loadSkillsForSession).toHaveBeenCalledWith('s1', expect.anything());
  });

  it('skips the session skills when they are already loaded', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws' })]);
    sessionsStore().setActiveSessionId('s1');
    provider.skillsBySession.value = { s1: [] };
    const { trustWorkspace } = useWorkspaceTrustState();

    await trustWorkspace('ws');

    expect(provider.loadSkillsForSession).not.toHaveBeenCalled();
    provider.skillsBySession.value = {};
  });
});
