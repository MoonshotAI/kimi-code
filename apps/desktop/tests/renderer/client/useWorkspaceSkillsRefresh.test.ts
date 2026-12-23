import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useWorkspaceSkillsRefresh } from '../../../src/renderer/client/composables/useWorkspaceSkillsRefresh';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appWorkspace } from '../../../src/renderer/client/testing/worktreeFixtures';

const provider = vi.hoisted(() => ({
  invalidateSkillsForWorkspace: vi.fn(),
  invalidateSkillsForSession: vi.fn(),
  loadSkillsForWorkspace: vi.fn(async () => true),
  loadSkillsForSession: vi.fn(async () => true),
}));

vi.mock('../../../src/renderer/client/composables/useModelProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/composables/useModelProvider')>()),
  useModelProvider: () => provider,
}));

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  showOnlyWorkspace('ws');
  workspacesStore().recordWorkspaceTrust('ws', true);
});

afterEach(() => {
  const { forgetWorkspaceSkillRoots } = useWorkspaceSkillsRefresh();
  forgetWorkspaceSkillRoots('ws');
  workspacesStore().clearWorkspaceTrustState(['ws'], true);
  showOnlyWorkspace(null);
  resetClientApi();
  vi.clearAllMocks();
});

describe('useWorkspaceSkillsRefresh', () => {
  it('reloads skills when the roots change and retries the same roots only after a failed load', async () => {
    const { refreshSkillsForRoots, hasFailedSkillsRefresh } = useWorkspaceSkillsRefresh();
    const workspace = appWorkspace('ws');
    provider.loadSkillsForWorkspace.mockResolvedValueOnce(false);

    refreshSkillsForRoots(workspace);
    await vi.waitFor(() => expect(hasFailedSkillsRefresh(workspace)).toBe(true));
    refreshSkillsForRoots(workspace);
    await vi.waitFor(() => expect(hasFailedSkillsRefresh(workspace)).toBe(false));
    refreshSkillsForRoots(workspace);

    expect(provider.loadSkillsForWorkspace).toHaveBeenCalledTimes(2);
    refreshSkillsForRoots({ ...workspace, additionalDirs: ['/extra'] });
    expect(provider.loadSkillsForWorkspace).toHaveBeenCalledTimes(3);
    expect(provider.invalidateSkillsForWorkspace).toHaveBeenCalledTimes(3);
  });

  it('starts over for a workspace whose refresh state was forgotten', () => {
    const { refreshSkillsForRoots, forgetWorkspaceSkillRoots } = useWorkspaceSkillsRefresh();
    const workspace = appWorkspace('ws');

    refreshSkillsForRoots(workspace);
    forgetWorkspaceSkillRoots('ws');
    refreshSkillsForRoots(workspace);

    expect(provider.loadSkillsForWorkspace).toHaveBeenCalledTimes(2);
  });
});
