import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initClientApi, resetClientApi } from '../src/client/api';
import { useModelSwitching } from '../src/composables/useModelSwitching';
import { configStore } from '../src/stores/config';
import { modeStore } from '../src/stores/mode';
import { modelsStore } from '../src/stores/models';
import { sessionsStore } from '../src/stores/sessions';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../src/testing/workspaceViews';
import { appSession } from '../src/testing/worktreeFixtures';

beforeEach(() => {
  initClientApi(createFakeKimiWebApi({}));
});

afterEach(() => {
  vi.restoreAllMocks();
  modeStore().thinking = undefined;
  modeStore().draftThinkingExplicit = false;
  modelsStore().models = [];
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  showOnlyWorkspace(null);
  resetClientApi();
});

describe('useModelSwitching', () => {
  it('applies a thinking level right away when the model is not a managed one', async () => {
    modelsStore().models = [{ id: 'own', provider: 'openai', model: 'own', maxContextSize: 1 }];
    const { setThinking } = useModelSwitching();

    await expect(setThinking('on')).resolves.toBe(true);

    expect(modeStore().thinking).toBe('on');
    expect(useModelSwitching()).toBe(useModelSwitching());
  });

  it('never writes the default model for a session that runs on a remote host', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 'remote', workspaceId: 'ws', hostId: 'host' })]);
    sessionsStore().setActiveSessionId('remote');
    const updateConfig = vi.spyOn(configStore(), 'updateConfig');
    const { saveModelSelection } = useModelSwitching();

    await expect(saveModelSelection('own')).resolves.toBe(false);

    expect(updateConfig).not.toHaveBeenCalled();
  });
});
