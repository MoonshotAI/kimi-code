import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { AppAgentState } from '../../../src/renderer/core/api';
import { useMainAgentState } from '../../../src/renderer/client/composables/useMainAgentState';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { sessionRuntimeStore } from '../../../src/renderer/client/stores/sessionRuntime';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { appSession } from '../../../src/renderer/client/testing/worktreeFixtures';

function agentState(overrides: Partial<AppAgentState> = {}): AppAgentState {
  return { status: 'idle', compacting: false, planMode: false, swarmMode: false, towerMode: false, ...overrides };
}

afterEach(() => {
  vi.useRealTimers();
  sessionsStore().setSessions([]);
  sessionRuntimeStore().sessionStatusSettledBySession = {};
});

describe('useMainAgentState', () => {
  it('ends a status wait as soon as another caller marks the session settled', async () => {
    vi.useFakeTimers();
    const { whenSessionStatusSettled } = useMainAgentState();
    const { markSessionStatusSettled } = useMainAgentState();
    const waiting = whenSessionStatusSettled('s1');

    markSessionStatusSettled('s1');
    await waiting;

    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the model of a session with a pending model switch when a state frame arrives', () => {
    sessionsStore().setSessions([appSession({ id: 's1', model: 'picked' })]);
    sessionRuntimeStore().markModelPending('s1');
    const { applyMainAgentState } = useMainAgentState();

    applyMainAgentState('s1', agentState({ model: 'daemon' }));

    expect(sessionsStore().sessions[0]?.model).toBe('picked');
    expect(sessionRuntimeStore().sessionStatusSettledBySession.s1).toBe(true);
  });

  it('applies the known main agent state and usage to sessions that join the list', async () => {
    agentStatesStore().setState('s2', 'main', agentState({ model: 'daemon' }));
    agentStatesStore().setUsage('s2', 'main', { contextTokens: 42, contextLimit: 100 });
    const { observeNewSessionAgentState } = useMainAgentState();
    const stop = observeNewSessionAgentState();

    sessionsStore().setSessions([appSession({ id: 's2', model: '' })]);
    await nextTick();
    stop();

    expect(sessionsStore().sessions[0]?.model).toBe('daemon');
    expect(sessionsStore().sessions[0]?.usage.contextTokens).toBe(42);
    expect(sessionsStore().sessions[0]?.usage.contextLimit).toBe(100);
    expect(sessionRuntimeStore().sessionStatusSettledBySession.s2).toBe(true);
  });
});
