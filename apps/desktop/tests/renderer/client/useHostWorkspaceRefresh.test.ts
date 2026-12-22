import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useHostWorkspaceRefresh } from '../../../src/renderer/client/composables/useHostWorkspaceRefresh';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { sessionListStore } from '../../../src/renderer/client/stores/sessionList';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appWorkspace } from '../../../src/renderer/client/testing/worktreeFixtures';

let stop: (() => void) | undefined;

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
});

afterEach(() => {
  stop?.();
  stop = undefined;
  showOnlyWorkspace(null);
  resetClientApi();
  vi.restoreAllMocks();
});

describe('useHostWorkspaceRefresh', () => {
  it('points the model catalog at the host of the visible workspace', () => {
    const setActiveHost = vi.spyOn(modelsStore(), 'setActiveHost');
    showOnlyWorkspace('ws', { hostId: 'h1' });
    const { observeActiveHostModels } = useHostWorkspaceRefresh();

    stop = observeActiveHostModels();

    expect(setActiveHost).toHaveBeenCalledWith('h1');
  });

  it('loads the first session page of every workspace on a host', () => {
    const loadFirstWorkspacePage = vi.spyOn(sessionListStore(), 'loadFirstWorkspacePage').mockResolvedValue(undefined as never);
    workspacesStore().workspaces = [appWorkspace('a', { hostId: 'h1' }), appWorkspace('b', { hostId: 'h2' }), appWorkspace('c', { hostId: 'h1' })];
    const { loadHostSessions } = useHostWorkspaceRefresh();

    loadHostSessions('h1');

    expect(loadFirstWorkspacePage.mock.calls).toEqual([['a'], ['c']]);
  });
});
