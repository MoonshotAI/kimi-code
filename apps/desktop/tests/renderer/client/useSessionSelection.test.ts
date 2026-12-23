import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useSessionRoute, useSessionSelection } from '../../../src/renderer/client/composables/useSessionSelection';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({
    getGitStatus: vi.fn().mockRejectedValue(new Error('not needed')),
    getSessionGoal: vi.fn(async () => null),
    getSessionWarnings: vi.fn(async () => []),
    listSkills: vi.fn(async () => []),
  } as never));
  setKimiClientDeps({ t: (key) => key });
  setConversationHooks({ connection: () => null });
});

afterEach(() => {
  vi.restoreAllMocks();
  useConversations().mainConversations.forget('s1');
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  sessionShellStore().sessionLoading = false;
  showOnlyWorkspace(null);
  setConversationHooks(null);
  resetClientApi();
  resetKimiClientDeps();
});

describe('useSessionSelection and useSessionRoute', () => {
  it('share one selection and one route across callers', () => {
    expect(useSessionSelection()).toBe(useSessionSelection());
    expect(useSessionRoute()).toBe(useSessionRoute());
  });

  it('opens a listed session, prefetches its conversation and writes its URL through the shared route', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws' })]);
    const writeSessionUrl = vi.spyOn(useSessionRoute(), 'writeSessionUrl').mockImplementation(() => undefined);
    const { selectSession } = useSessionSelection();

    await selectSession('s1', { skipTrack: true });

    expect(writeSessionUrl).toHaveBeenCalledWith('s1', 'push');
    expect(sessionsStore().activeSessionId).toBe('s1');
    expect(useConversations().mainConversations.getEntry('s1', 'main')).toBeDefined();
  });
});
