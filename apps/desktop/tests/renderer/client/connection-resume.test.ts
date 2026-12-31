// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { KimiEventConnection } from '../../../src/renderer/core/api';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import { setEventConn } from '../../../src/renderer/client/stores/connection';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import './clientModulesLoaded';

let health = { connected: true, open: true, stale: false };
const reconnect = vi.fn();
let stop: (() => void) | undefined;

function connection(): KimiEventConnection {
  return {
    subscribeConversation: vi.fn(),
    unsubscribeConversation: vi.fn(),
    setDebugContext: vi.fn(),
    watchTaskOutput: vi.fn(),
    unwatchTaskOutput: vi.fn(),
    stopTask: vi.fn(),
    backgroundTask: vi.fn(),
    health: () => health,
    reconnect,
    close: vi.fn(),
  };
}

beforeEach(async () => {
  initClientApi(createFakeKimiWebApi());
  setKimiClientDeps({ t: key => key });
  health = { connected: true, open: true, stale: false };
  reconnect.mockClear();
  setEventConn(connection());
  const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
  stop = startKimiClient();
});

afterEach(() => {
  stop?.();
  setEventConn(null);
  resetClientApi();
  resetKimiClientDeps();
});

it.each([
  { socket: 'live', health: { connected: true, open: true, stale: false }, reconnects: 0 },
  { socket: 'closed', health: { connected: false, open: false, stale: false }, reconnects: 1 },
  { socket: 'silent', health: { connected: true, open: true, stale: true }, reconnects: 1 },
])('reconnects $reconnects time(s) when the page comes back to a $socket socket', ({ health: state, reconnects }) => {
  health = state;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  expect(reconnect).toHaveBeenCalledTimes(reconnects);
});
