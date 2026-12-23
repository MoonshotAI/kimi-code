import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { KimiEventConnection } from '../../../src/renderer/core/api';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useMainConversation } from '../../../src/renderer/client/composables/useMainConversation';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

const AT = '2026-01-01T00:00:00.000Z';

function agentTurn(status: 'running' | 'ended'): ConversationTurn {
  return {
    turn_id: 't0',
    ordinal: 0,
    turn_number: 1,
    kind: 'agent',
    status,
    outcome: status === 'ended' ? 'completed' : undefined,
    started_at: AT,
    steps: [],
    items: [],
  };
}

afterEach(() => {
  const { mainConversations } = useConversations();
  for (const id of ['a', 'b', 's1']) mainConversations.forget(id);
  sessionsStore().setActiveSessionId(undefined);
  connectionStore().markDisconnected();
  setConversationHooks(null);
});

describe('useMainConversation', () => {
  it('holds the conversation of the open session and parks the one left behind', async () => {
    setConversationHooks({
      connection: () => ({ subscribeConversation: vi.fn(), unsubscribeConversation: vi.fn() }) as unknown as KimiEventConnection,
    });
    const { observeActiveMainConversation, mainConversationOf } = useMainConversation();
    const stop = observeActiveMainConversation();

    sessionsStore().setActiveSessionId('a');
    await nextTick();
    expect(mainConversationOf('a')?.holders).toBe(1);

    sessionsStore().setActiveSessionId('b');
    await nextTick();
    stop();

    expect(mainConversationOf('a')?.holders).toBe(0);
    expect(mainConversationOf('b')?.holders).toBe(1);
  });

  it('knows the main turn state only once connected and loaded', () => {
    setConversationHooks({ connection: () => null });
    const { mainConversations } = useConversations();
    const { sessionExecutionState, mainTurnRunning, hasLoadedMessages } = useMainConversation();
    mainConversations.activate('s1', 'main');

    expect(hasLoadedMessages('s1')).toBe(false);
    expect(sessionExecutionState('s1')).toEqual({ turnId: null, status: 'unknown' });

    mainConversations.handleFrame('s1', 'main', { type: 'turns', turns: [agentTurn('running')], has_more: false });
    connectionStore().markConnected();

    expect(hasLoadedMessages('s1')).toBe(true);
    expect(mainTurnRunning('s1')).toBe(true);
    expect(sessionExecutionState('s1')).toEqual({ turnId: 't0', status: 'running' });
  });
});
