import { afterEach, describe, expect, it } from 'vitest';

import { useConversationStatus } from '../../../src/renderer/client/composables/useConversationStatus';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

afterEach(() => {
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  filesStore().clearSessionGitStatus('s1');
  modelsStore().models = [];
  showOnlyWorkspace(null);
});

describe('useConversationStatus', () => {
  it('describes the open session with its model display name, git branch and sorted changes', () => {
    showOnlyWorkspace('ws');
    modelsStore().models = [{ id: 'openai/gpt', provider: 'openai', model: 'gpt', displayName: 'GPT', maxContextSize: 1 }];
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws', model: 'openai/gpt', cwd: '/repo/app' })]);
    sessionsStore().setActiveSessionId('s1');
    const { status, gitInfo, changes } = useConversationStatus();

    expect(status.value).toMatchObject({ model: 'GPT', modelId: 'openai/gpt', branch: 'app', cwd: '/repo/app', isGitRepo: false });

    filesStore().setSessionGitStatus('s1', {
      branch: 'main',
      ahead: 1,
      behind: 0,
      entries: { 'b.ts': 'M', 'a.ts': 'A' },
      additions: 0,
      deletions: 0,
      pullRequest: null,
    });

    expect(gitInfo.value).toEqual({ branch: 'main', ahead: 1, behind: 0 });
    expect(changes.value).toEqual([{ path: 'a.ts', status: 'A' }, { path: 'b.ts', status: 'M' }]);
    expect(status.value).toMatchObject({ branch: 'main', isGitRepo: true });
  });
});
