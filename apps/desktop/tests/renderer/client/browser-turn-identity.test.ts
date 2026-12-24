import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import { setConversationHooks, useConversations } from '../../../src/renderer/client/composables/useConversations';
import { useMainConversation } from '../../../src/renderer/client/composables/useMainConversation';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { connectionStore } from '../../../src/renderer/client/stores/connection';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';

const session = 'browser-session';
const other = 'different-session';

function turn(number: number, status: 'running' | 'ended'): ConversationTurn {
  return {
    turn_id: `kap-${number}`, turn_number: number, ordinal: number, kind: 'agent', status,
    started_at: '2026-12-18T08:19:28.134Z', items: [], steps: [],
  };
}

function load(id: string, latest: ConversationTurn) {
  const { mainConversations } = useConversations();
  mainConversations.activate(id, 'main');
  mainConversations.handleFrame(id, 'main', { type: 'turns', turns: [latest], has_more: false });
}

function setup() {
  vi.useFakeTimers();
  setConversationHooks({ connection: () => null });
  connectionStore().markConnected();
  const { sessionExecutionState, awaitSessionExecutionState } = useMainConversation();
  const { mainConversations } = useConversations();
  load(session, turn(0, 'ended'));
  return {
    read: (expected: number) => sessionExecutionState(session, expected),
    wait: (expected: number, signal?: AbortSignal) => awaitSessionExecutionState(session, 3000, expected, signal),
    start: (number: number) => mainConversations.handleFrame(session, 'main', { type: 'turn.started', turn: turn(number, 'running') }),
    end: (number: number) => mainConversations.handleFrame(session, 'main', { type: 'turn.ended', turn: turn(number, 'ended') }),
  };
}

afterEach(() => {
  for (const id of [session, other]) useConversations().mainConversations.forget(id);
  promptStore().setInFlight(session, false);
  sessionsStore().setActiveSessionId(undefined);
  agentStatesStore().$resetSession(session);
  connectionStore().markDisconnected();
  setConversationHooks(null);
  vi.useRealTimers();
});

describe('browser turn identity', () => {
  for (const order of ['before', 'during']) {
    it(`keeps waiting when the submit acknowledgment arrives ${order} the browser request`, async () => {
      const ui = setup();
      promptStore().setInFlight(session, true);
      if (order === 'before') promptStore().setInFlight(session, false);
      const wait = ui.wait(1);
      promptStore().setInFlight(session, false);
      await vi.advanceTimersByTimeAsync(75);
      ui.start(1);
      await vi.advanceTimersByTimeAsync(60);
      await expect(wait).resolves.toEqual({ status: 'running', turnId: 'kap-1' });
    });
  }

  it('does not borrow the previous turn ID when the agent becomes busy before its conversation arrives', async () => {
    const ui = setup();
    agentStatesStore().setState(session, 'main', { status: 'running', compacting: false, planMode: false, swarmMode: false, towerMode: false });
    expect(ui.read(1).status).not.toBe('running');
    const wait = ui.wait(1);
    ui.start(1);
    await vi.advanceTimersByTimeAsync(60);
    await expect(wait).resolves.toEqual({ status: 'running', turnId: 'kap-1' });
  });

  it('rejects the previous request when a newer turn is already running', () => {
    const ui = setup();
    ui.start(2);
    expect(ui.read(1).status).not.toBe('running');
    expect(ui.read(2)).toEqual({ status: 'running', turnId: 'kap-2' });
  });

  it('never takes the displayed session as evidence about another one', async () => {
    const ui = setup();
    load(other, turn(1, 'running'));
    sessionsStore().setActiveSessionId(other);
    const wait = ui.wait(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect((await wait).status).not.toBe('running');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tears down the pending wait when the request is cancelled and ignores late frames', async () => {
    const ui = setup();
    const stop = new AbortController();
    const wait = ui.wait(1, stop.signal);
    stop.abort();
    await expect(wait).rejects.toThrow('cancelled');
    expect(vi.getTimerCount()).toBe(0);
    ui.start(1);
    await expect(ui.wait(1, stop.signal)).rejects.toThrow('cancelled');
  });

  it('refuses a turn which ended even if its agent still reports running', () => {
    const ui = setup();
    ui.start(1);
    agentStatesStore().setState(session, 'main', { status: 'running', compacting: false, planMode: false, swarmMode: false, towerMode: false });
    ui.end(1);
    expect(ui.read(1).status).not.toBe('running');
  });
});
