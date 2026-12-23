import { afterEach, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { waitForSessionExecution, type SessionExecutionState } from '../../src/renderer/client/lib';
import { browserControlTurn, createBrowserCommandGate, prepareBrowserExecution } from '../../src/renderer/lib/browserExecutionReadiness';
import { createBrowserUiRequestTracker } from '../../src/renderer/lib/browserUiCommandQueue';
import { isBrowserUiRequest } from '../../src/shared/browser-automation-ui';

afterEach(() => vi.useRealTimers());

it('keeps engine turn zero distinct from the trusted subagent path and rejects mixed identities', () => {
  const request = { requestId: 1, sessionId: 's1', mainTurnNumber: 0, command: { action: 'create_tab' } };
  expect(isBrowserUiRequest(request)).toBe(true);
  for (const mainTurnNumber of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
    expect(isBrowserUiRequest({ ...request, mainTurnNumber })).toBe(false);
  }
  const controller = { run: { agentId: 'worker', generation: 0, turnId: 0 } };
  expect(isBrowserUiRequest({ ...request, controller })).toBe(false);
  expect(isBrowserUiRequest({ requestId: 1, sessionId: 's1', controller, command: request.command })).toBe(true);
});

it('requires a live main request, a non-null KAP turn ID and no user takeover at handoff', () => {
  const ready = { status: 'running', turnId: 'kap-zero' } as const;
  expect(browserControlTurn(0, ready, false)).toBe('kap-zero');
  expect(() => browserControlTurn(undefined, ready, false)).toThrow('running turn');
  expect(() => browserControlTurn(0, ready, true)).toThrow('control changed');
  expect(() => browserControlTurn(0, { ...ready, turnId: null }, false)).toThrow('running turn');
  for (const status of ['paused', 'unknown', 'idle'] as const) {
    expect(() => browserControlTurn(0, { ...ready, status }, false)).toThrow('running turn');
  }
});

it('cancels a pending conversation load and releases the retained session once', async () => {
  vi.useFakeTimers();
  const requests = createBrowserUiRequestTracker();
  requests.accept(1);
  const lease = Object.assign(vi.fn(), { ready: new Promise<void>(() => {}) });
  const pending = prepareBrowserExecution(() => lease, 3000, undefined, requests.signal(1));
  requests.cancel(1);
  await expect(pending).rejects.toThrow('cancelled');
  expect(lease).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

for (const action of ['create_tab', 'activate_tab']) {
  it(`cancels ${action} during synchronization without acting on a late matching turn`, async () => {
    vi.useFakeTimers();
    const requests = createBrowserUiRequestTracker();
    requests.accept(1);
    const signal = requests.signal(1);
    const state = ref<SessionExecutionState>({ status: 'unknown', turnId: null });
    const lease = Object.assign(vi.fn(), { ready: Promise.resolve() });
    const gate = createBrowserCommandGate();
    const pending = gate.enter(action, 's', {
      receivedAt: Date.now(), controlled: false, resolving: () => false,
      prepare: budget => prepareBrowserExecution(() => lease, budget, timeoutMs => waitForSessionExecution({
        read: () => state.value, turnActive: () => false, timeoutMs, signal,
      }), signal),
    });
    await vi.advanceTimersByTimeAsync(30);
    requests.cancel(1);
    state.value = { status: 'running', turnId: 'late' };
    await expect(pending).rejects.toThrow('cancelled');
    expect(lease).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
}
