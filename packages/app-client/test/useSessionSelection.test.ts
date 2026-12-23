import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../src/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { setConversationHooks, useConversations } from '../src/composables/useConversations';
import { useSessionRoute, useSessionSelection } from '../src/composables/useSessionSelection';
import { sessionShellStore } from '../src/stores/sessionShell';
import { sessionsStore } from '../src/stores/sessions';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../src/testing/workspaceViews';
import { appSession } from '../src/testing/worktreeFixtures';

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
