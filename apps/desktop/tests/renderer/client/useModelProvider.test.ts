import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { useChatGate, useModelProvider } from '../../../src/renderer/client/composables/useModelProvider';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { showOnlyWorkspace } from '../../../src/renderer/client/testing/workspaceViews';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

const logs = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/core/lib')>();
  return { ...actual, logError: logs.error };
});

const unauthorized = (): DaemonApiError => new DaemonApiError({ code: 40112, msg: 'unauthorized', requestId: 'r1' });

const api: Record<string, unknown> = {};

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(api as never));
  setKimiClientDeps({ t: (key) => key });
});

afterEach(() => {
  for (const key of Object.keys(api)) delete api[key];
  useChatGate().dismissSendFailureVerdict();
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  sessionRuntimeStore().sessionStatusSettledBySession = {};
  modelsStore().models = [];
  warningsStore().warnings = [];
  showOnlyWorkspace(null);
  resetClientApi();
  resetKimiClientDeps();
  logs.error.mockReset();
});

describe('useModelProvider and useChatGate', () => {
  it('share one provider and one chat gate across callers', () => {
    expect(useModelProvider()).toBe(useModelProvider());
    expect(useChatGate().sendFailureVerdict).toBe(useChatGate().sendFailureVerdict);
  });

  it('lets a session send while its model is still unknown or while it runs on a remote host', () => {
    showOnlyWorkspace('ws');
    modelsStore().models = [{ id: 'own', provider: 'openai', model: 'own', maxContextSize: 1 }];
    sessionsStore().setSessions([
      appSession({ id: 'local', workspaceId: 'ws', model: '' }),
      appSession({ id: 'remote', workspaceId: 'ws', hostId: 'host', model: '' }),
    ]);
    sessionsStore().setActiveSessionId('local');
    const { chatGateVerdict } = useChatGate();

    expect(chatGateVerdict.value).toBe('ok');

    sessionRuntimeStore().sessionStatusSettledBySession = { local: true };
    expect(chatGateVerdict.value).toBe('pick-model');

    sessionsStore().setActiveSessionId('remote');
    expect(chatGateVerdict.value).toBe('ok');
  });

  it('turns an auth failure of a send into a verdict for that session until it is dismissed', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws' })]);
    const { mapSendAuthFailure, sendFailureVerdict, dismissSendFailureVerdict } = useChatGate();

    expect(await mapSendAuthFailure(new Error('boom'), 's1')).toBeNull();
    expect(sendFailureVerdict.value).toBeNull();

    expect(await mapSendAuthFailure(unauthorized(), 's1')).toBe('login');
    expect(sendFailureVerdict.value).toEqual({ verdict: 'login', sessionId: 's1' });

    dismissSendFailureVerdict();
    expect(sendFailureVerdict.value).toBeNull();
  });

  it('maps a failed skill activation of the provider through the chat gate', async () => {
    showOnlyWorkspace('ws');
    sessionsStore().setSessions([appSession({ id: 's1', workspaceId: 'ws' })]);
    api.activateSkill = vi.fn(async () => {
      throw unauthorized();
    });
    const { activateSkill } = useModelProvider();
    const { sendFailureVerdict } = useChatGate();

    expect(await activateSkill('review', '', [], 's1')).toBe(false);

    expect(sendFailureVerdict.value).toEqual({ verdict: 'login', sessionId: 's1' });
    expect(logs.error).toHaveBeenCalledWith('[kimi-code] operation failed: activateSkill', expect.any(DaemonApiError));
  });
});
