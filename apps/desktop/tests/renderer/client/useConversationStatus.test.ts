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
  modelsStore().providers = [];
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
    expect(status.value.nativeContext).toBeUndefined();
  });

  it('sets nativeContext to true when the active model belongs to a plugin agent provider', () => {
    showOnlyWorkspace('ws');
    modelsStore().providers = [
      { id: 'recode-agent', displayName: 'Recode', type: 'agent', hasApiKey: false, status: 'connected', models: ['recode-agent/sonnet'] },
      { id: 'openai', displayName: 'OpenAI', type: 'openai', hasApiKey: true, status: 'connected', models: ['openai/gpt'] },
    ];
    modelsStore().models = [
      { id: 'recode-agent/sonnet', provider: 'recode-agent', model: 'sonnet', displayName: 'Claude Sonnet', maxContextSize: 200_000 },
      { id: 'openai/gpt', provider: 'openai', model: 'gpt', displayName: 'GPT', maxContextSize: 128_000 },
    ];
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws', model: 'recode-agent/sonnet', cwd: '/repo/app' })]);
    sessionsStore().setActiveSessionId('s1');

    const { status } = useConversationStatus();
    expect(status.value.nativeContext).toBe(true);

    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws', model: 'openai/gpt', cwd: '/repo/app' })]);
    expect(status.value.nativeContext).toBeUndefined();
  });

  it('follows the user from one session to another', () => {
    showOnlyWorkspace('ws');
    modelsStore().models = ['fast', 'smart'].map((model) => ({ id: model, provider: 'openai', model, displayName: `The ${model} one`, maxContextSize: 1 }));
    const session = (id: string, model: string, contextTokens: number) => {
      const row = appSession({ id, workspaceId: 'ws', model, cwd: `/repo/${id}` });
      return { ...row, usage: { ...row.usage, contextTokens, contextLimit: 1_000 } };
    };
    sessionsStore().setSessions([session('s1', 'fast', 100), session('s2', 'smart', 200)]);
    const { status } = useConversationStatus();
    const first = { model: 'The fast one', modelId: 'fast', ctxUsed: 100, cwd: '/repo/s1' };
    const second = { model: 'The smart one', modelId: 'smart', ctxUsed: 200, cwd: '/repo/s2' };

    sessionsStore().setActiveSessionId('s2');
    expect(status.value).toMatchObject(second);
    sessionsStore().setActiveSessionId('s1');
    expect(status.value).toMatchObject(first);
    sessionsStore().setActiveSessionId('s2');
    expect(status.value).toMatchObject(second);
  });
});
