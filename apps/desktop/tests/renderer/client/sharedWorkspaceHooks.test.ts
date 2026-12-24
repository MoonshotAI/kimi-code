import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppWorkspace } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useModelProvider } from '../../../src/renderer/client/composables/useModelProvider';
import { usePinnedOrdering } from '../../../src/renderer/client/composables/usePinnedOrdering';
import { useWorkspaceActions } from '../../../src/renderer/client/composables/useWorkspaceActions';
import { useWorkspaceLifecycle } from '../../../src/renderer/client/composables/useWorkspaceLifecycle';
import { useWorkspaceNavigation } from '../../../src/renderer/client/composables/useWorkspaceNavigation';
import { pinnedOrderStore } from '../../../src/renderer/client/stores/pinnedOrder';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { DaemonApiError } from '../../../src/renderer/core/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const api = {
  addWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  lookupWorktree: vi.fn(),
  updateWorkspace: vi.fn(),
};

function workspace(id: string, root: string, additionalDirs: string[] = []): AppWorkspace {
  return { id, root, name: id, kind: 'managed', sessionCount: 0, additionalDirs } as AppWorkspace;
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  api.lookupWorktree.mockResolvedValue(null);
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({ t: (key) => key });
  workspacesStore().workspaces = [workspace('w1', '/w1'), workspace('w2', '/w2')];
  sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'w1' })]);
  sessionsStore().setActiveSessionId('s1');
  workspacesStore().selectWorkspace('w1');
});

afterEach(() => {
  vi.restoreAllMocks();
  usePinnedOrdering().unpinWorkspace('w1');
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  workspacesStore().workspaces = [];
  workspacesStore().setStoredActiveWorkspaceId(null);
  resetClientApi();
  resetKimiClientDeps();
});

describe('workspace hooks without a client facade', () => {
  it('opens a workspace draft through the shared session route', () => {
    expect(useWorkspaceNavigation().openWorkspaceDraft('w2')).toBe(true);

    expect(workspacesStore().storedActiveWorkspaceId).toBe('w2');
    expect(sessionsStore().activeSessionId).toBeUndefined();
  });

  it('creates a workspace and leaves the open session for its draft', async () => {
    api.addWorkspace.mockResolvedValue(workspace('w3', '/w3'));

    await useWorkspaceActions().createWorkspace({ paths: ['/w3'] });

    expect(workspacesStore().storedActiveWorkspaceId).toBe('w3');
    expect(sessionsStore().activeSessionId).toBeUndefined();
  });

  it('invalidates loaded skills when the workspace directories change', async () => {
    const invalidate = vi.spyOn(useModelProvider(), 'invalidateSkillsForWorkspace');
    api.updateWorkspace.mockResolvedValue(workspace('w2', '/w2', ['/extra']));

    await useWorkspaceActions().saveWorkspace({ id: 'w2', additionalDirs: ['/extra'] });

    expect(invalidate).toHaveBeenCalledWith('w2');
  });

  it('translates failures with the translator configured after the hook was created', async () => {
    const { saveWorkspace } = useWorkspaceActions();
    setKimiClientDeps({ t: (key, params) => `${key}:${String(params?.['directory'])}` });
    const report = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});
    const error = new DaemonApiError({ code: 40006, msg: 'duplicate', requestId: 'r', details: [{ directory: '/b' }] });
    api.updateWorkspace.mockRejectedValue(error);

    expect(await saveWorkspace({ id: 'w2', additionalDirs: ['/b'] })).toBe(false);

    expect(report).toHaveBeenCalledWith('saveWorkspace', error, { message: 'workspace.dialog.duplicateDir:/b' }, expect.anything());
  });

  it('deletes a pinned workspace, removes its pin and leaves its open session', async () => {
    api.deleteWorkspace.mockResolvedValue(undefined);
    const { pinWorkspace } = usePinnedOrdering();
    pinWorkspace('w1');

    await useWorkspaceLifecycle().deleteWorkspace('w1');

    expect(workspacesStore().pinnedWorkspaceIds).not.toContain('w1');
    expect(pinnedOrderStore().pinnedOrder).not.toContain('ws:w1');
    expect(workspacesStore().workspaces.map(({ id }) => id)).toEqual(['w2']);
    expect(sessionsStore().activeSessionId).toBeUndefined();
  });
});
