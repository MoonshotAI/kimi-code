// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { KimiEventConnection } from '@moonshot-ai/app-core/api';

import { initClientApi, resetClientApi } from '../src/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { setEventConn } from '../src/stores/connection';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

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
  const { startKimiClient } = await import('../src/client/useKimiWebClient');
  stop = startKimiClient();
});

afterEach(() => {
  stop?.();
  setEventConn(null);
  resetClientApi();
  resetKimiClientDeps();
});

function returnToPage(): void {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

it('keeps a live socket when the page comes back', () => {
  returnToPage();
  window.dispatchEvent(new Event('focus'));
  expect(reconnect).not.toHaveBeenCalled();
});

it('reconnects at once when the page comes back to a socket that is no longer open', () => {
  health = { connected: false, open: false, stale: false };
  returnToPage();
  expect(reconnect).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event('pageshow'));
  window.dispatchEvent(new Event('online'));
  expect(reconnect).toHaveBeenCalledTimes(3);
});

it('reconnects when the page comes back to an open socket that has gone silent', () => {
  health = { connected: true, open: true, stale: true };
  window.dispatchEvent(new Event('focus'));
  expect(reconnect).toHaveBeenCalledOnce();
});
