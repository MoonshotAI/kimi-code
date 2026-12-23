// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../../src/renderer/core/lib';

const NOT_STARTED = 'Call startKimiClient() before useKimiWebClient().';
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
  vi.restoreAllMocks();
});

async function loadClient() {
  vi.resetModules();
  const { initClientApi, resetClientApi } = await import('../../../src/renderer/client/client/api');
  const { setKimiClientDeps, resetKimiClientDeps } = await import('../../../src/renderer/client/client/deps');
  const { createFakeKimiWebApi } = await import('../../../src/renderer/client/testing/fakeKimiWebApi');
  const { sessionViewsStore } = await import('../../../src/renderer/client/stores/sessionViews');
  const { configStore } = await import('../../../src/renderer/client/stores/config');
  const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
  initClientApi(createFakeKimiWebApi({
    setConfig: vi.fn(async () => {
      throw new Error('offline');
    }),
  } as never));
  setKimiClientDeps({ t: (key) => key });
  cleanups.push(() => {
    resetClientApi();
    resetKimiClientDeps();
  });
  const reloadUnread = vi.spyOn(sessionViewsStore(), 'reloadUnread');
  const pushOperationFailure = vi.spyOn(warningsStore(), 'pushOperationFailure').mockImplementation(() => {});
  const { startKimiClient, useKimiWebClient } = await import('../../../src/renderer/client/client/useKimiWebClient');
  return {
    startKimiClient: () => {
      const stop = startKimiClient();
      cleanups.push(stop);
      return stop;
    },
    useKimiWebClient,
    reloadUnread,
    pushOperationFailure,
    changeUnreadInAnotherWindow: () => window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.unread })),
    failConfigWrite: () => configStore().updateConfig({}),
  };
}

it('leaves the page and the stores alone when the client module is only imported', async () => {
  const client = await loadClient();

  client.changeUnreadInAnotherWindow();
  expect(await client.failConfigWrite()).toBe(false);

  expect(client.reloadUnread).not.toHaveBeenCalled();
  expect(client.pushOperationFailure).not.toHaveBeenCalled();
  expect(() => client.useKimiWebClient()).toThrow(NOT_STARTED);
});

it('wires page events and store hooks from startKimiClient until its stop function runs', async () => {
  const client = await loadClient();
  const stop = client.startKimiClient();
  expect(client.startKimiClient()).toBe(stop);

  client.changeUnreadInAnotherWindow();
  expect(await client.failConfigWrite()).toBe(false);
  expect(client.reloadUnread).toHaveBeenCalledOnce();
  expect(client.pushOperationFailure).toHaveBeenCalledWith('setConfig', expect.any(Error), undefined, expect.anything());
  expect(() => client.useKimiWebClient()).not.toThrow();

  stop();
  client.reloadUnread.mockClear();
  client.pushOperationFailure.mockClear();

  client.changeUnreadInAnotherWindow();
  expect(await client.failConfigWrite()).toBe(false);
  expect(client.reloadUnread).not.toHaveBeenCalled();
  expect(client.pushOperationFailure).not.toHaveBeenCalled();
  expect(() => client.useKimiWebClient()).toThrow(NOT_STARTED);
});

it('ignores a stale stop function after the client was started again', async () => {
  const client = await loadClient();
  const staleStop = client.startKimiClient();
  staleStop();
  client.startKimiClient();

  staleStop();

  client.changeUnreadInAnotherWindow();
  expect(client.reloadUnread).toHaveBeenCalledOnce();
  expect(() => client.useKimiWebClient()).not.toThrow();
});
