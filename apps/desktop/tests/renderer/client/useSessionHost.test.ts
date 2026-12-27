import { afterEach, describe, expect, it } from 'vitest';

import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../../../src/renderer/core/api';
import { useSessionHost } from '../../../src/renderer/client/composables/useSessionHost';
import { authStore } from '../../../src/renderer/client/stores/auth';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

afterEach(() => {
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  authStore().managedProviderStatus = null;
  modelsStore().models = [];
  showOnlyWorkspace(null);
});

describe('useSessionHost', () => {
  it('runs a session on its own host first, then on the host of its project, and a draft on the open project', () => {
    showOnlyWorkspace('ws', { hostId: 'project-host' });
    sessionsStore().setSessions([
      appSession({ id: 'pinned', workspaceId: 'ws', hostId: 'session-host' }),
      appSession({ id: 'plain', workspaceId: 'ws' }),
    ]);
    const { chatHostId } = useSessionHost();

    expect(chatHostId('pinned')).toBe('session-host');
    expect(chatHostId('plain')).toBe('project-host');
    expect(chatHostId()).toBe('project-host');
  });

  it('treats only a signed-in local session on a managed model as local managed work', () => {
    showOnlyWorkspace('ws');
    modelsStore().models = [
      { id: 'managed', provider: MANAGED_KIMI_CODE_PROVIDER_ID, model: 'managed', maxContextSize: 1 },
      { id: 'own', provider: 'openai', model: 'own', maxContextSize: 1 },
    ];
    sessionsStore().setSessions([
      appSession({ id: 'managed', workspaceId: 'ws', model: 'managed' }),
      appSession({ id: 'own', workspaceId: 'ws', model: 'own' }),
      appSession({ id: 'remote', workspaceId: 'ws', model: 'managed', hostId: 'remote' }),
    ]);
    const { isLocalManagedSession } = useSessionHost();

    expect(isLocalManagedSession('managed')).toBe(false);

    authStore().managedProviderStatus = 'authenticated';

    expect(isLocalManagedSession('managed')).toBe(true);
    expect(isLocalManagedSession('own')).toBe(false);
    expect(isLocalManagedSession('remote')).toBe(false);
  });
});
