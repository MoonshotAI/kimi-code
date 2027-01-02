import { afterEach, describe, expect, it, vi } from 'vitest';

import { DaemonApiError, type KimiEventConnection } from '../../../src/renderer/core/api';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';

const logs = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/core/lib')>();
  return { ...actual, logError: logs.error };
});

function fakeConnection() {
  return { subscribeConversation: vi.fn(), unsubscribeConversation: vi.fn() };
}

afterEach(() => {
  const { mainConversations, auxiliaryConversations } = useConversations();
  mainConversations.forget('s1');
  auxiliaryConversations.forget('s1');
  setConversationHooks(null);
  warningsStore().warnings = [];
  logs.error.mockReset();
});

describe('useConversations', () => {
  it('shares one pair of pools that subscribe through the connection and report to listeners set after creation', () => {
    const { mainConversations, auxiliaryConversations } = useConversations();
    const connection = fakeConnection();
    const onPage = vi.fn();
    const onAuxiliaryChange = vi.fn();
    setConversationHooks({
      connection: () => connection as unknown as KimiEventConnection,
      main: { onPage },
      auxiliary: { onChange: onAuxiliaryChange },
    });

    expect(useConversations().mainConversations).toBe(mainConversations);

    mainConversations.activate('s1', 'main');
    mainConversations.handleFrame('s1', 'main', { type: 'turns', turns: [], has_more: false });
    auxiliaryConversations.activate('s1', 'side');
    auxiliaryConversations.handleFrame('s1', 'side', { type: 'turns', turns: [], has_more: false });

    expect(connection.subscribeConversation).toHaveBeenCalledWith('s1', 'main');
    expect(connection.subscribeConversation).toHaveBeenCalledWith('s1', 'side');
    expect(onPage).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', agentId: 'main' }), [], true);
    expect(onAuxiliaryChange).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', agentId: 'side' }));
  });

  it('reports a main conversation that fails to load as an operation failure', () => {
    const { mainConversations } = useConversations();
    const onLoadFailed = vi.fn();
    setConversationHooks({ connection: () => null, main: { onLoadFailed } });

    mainConversations.activate('s1', 'main');
    mainConversations.handleFrame('s1', 'main', { type: 'turns.failed', code: 50000, msg: 'boom' });

    expect(onLoadFailed).not.toHaveBeenCalled();
    expect(warningsStore().warnings).toHaveLength(1);
    expect(logs.error).toHaveBeenCalledWith('[kimi-code] operation failed: loadConversation', expect.any(DaemonApiError));
  });
});
