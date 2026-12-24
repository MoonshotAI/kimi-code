import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import {
  bootstrap,
  IAppendLogStore,
  IMcpOAuthService,
  ISessionIndexMirror,
  ISessionLockService,
  logSeed,
  prepareAppShutdown,
  resolveLoggingConfig,
  shutdownApp,
  type Scope,
} from '#/index';

import { stubClientIdentity } from '../bootstrap/stubs';

const test = base.extend<HomeFixtures>({ ...homeFixtures() });
const ID = 'session_1';

function start({ dataDir, home, workspace }: TestHome): Scope {
  return bootstrap(
    { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
    logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
  ).app;
}

function firstCall(spy: { readonly mock: { readonly invocationCallOrder: readonly number[] } }): number {
  expect(spy.mock.invocationCallOrder).not.toHaveLength(0);
  return spy.mock.invocationCallOrder[0]!;
}

test('shutting the app down drains writers, lets the host tear down what it added, then disposes and releases', async ({ testHome }) => {
  const app = start(testHome);
  const locks = app.accessor.get(ISessionLockService);
  locks.hold(ID);
  expect(locks.peekHolder(ID)?.pid).toBe(process.pid);

  const mirrorDrain = vi.spyOn(app.accessor.get(ISessionIndexMirror), 'drain');
  const oauthShutdown = vi.spyOn(app.accessor.get(IMcpOAuthService), 'shutdown');
  const dispose = vi.spyOn(app.instantiation, 'disposeAsync');
  const retirements = vi.spyOn(app.accessor.get(IAppendLogStore), 'drainRetirements');
  const releaseAll = vi.spyOn(locks, 'releaseAll');
  const heldBeforeDispose: boolean[] = [];
  const beforeDispose = vi.fn(async () => {
    heldBeforeDispose.push(app.accessor.get(ISessionLockService).held(ID));
  });

  await shutdownApp(app, { beforeDispose });

  expect(heldBeforeDispose).toEqual([true]);
  const order = [mirrorDrain, oauthShutdown, beforeDispose, dispose, retirements].map(firstCall);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  expect(releaseAll.mock.invocationCallOrder.at(-1)).toBeGreaterThan(firstCall(retirements));
  expect(locks.held(ID)).toBe(false);
  expect(locks.peekHolder(ID)).toBeUndefined();
});

test('a host with nothing of its own to tear down shuts down the same way', async ({ testHome }) => {
  const app = start(testHome);
  const locks = app.accessor.get(ISessionLockService);
  locks.hold(ID);
  const oauthShutdown = vi.spyOn(app.accessor.get(IMcpOAuthService), 'shutdown');

  await shutdownApp(app);

  expect(oauthShutdown).toHaveBeenCalled();
  expect(locks.peekHolder(ID)).toBeUndefined();
  expect(() => app.accessor.get(ISessionLockService)).toThrow();
});

test('a failing host teardown surfaces and leaves the app for the caller to dispose', async ({ testHome }) => {
  const app = start(testHome);
  const dispose = vi.spyOn(app.instantiation, 'disposeAsync');

  await expect(
    shutdownApp(app, {
      beforeDispose: () => {
        throw new Error('host teardown failed');
      },
    }),
  ).rejects.toThrow('host teardown failed');
  expect(dispose).not.toHaveBeenCalled();

  await shutdownApp(app);
  expect(dispose).toHaveBeenCalled();
});

test('shutting down again after the app is gone runs the same steps without failing', async ({ testHome }) => {
  const app = start(testHome);
  const locks = app.accessor.get(ISessionLockService);
  locks.hold(ID);
  const beforeDispose = vi.fn();

  await shutdownApp(app, { beforeDispose });
  await shutdownApp(app, { beforeDispose });

  expect(beforeDispose).toHaveBeenCalledTimes(2);
  expect(locks.peekHolder(ID)).toBeUndefined();
});

test('an app prepared for shutdown can still be shut down after its scope was disposed first', async ({ testHome }) => {
  const app = start(testHome);
  const locks = app.accessor.get(ISessionLockService);
  locks.hold(ID);
  prepareAppShutdown(app);

  app.dispose();
  await app.instantiation.disposeAsync();
  await shutdownApp(app);

  expect(locks.peekHolder(ID)).toBeUndefined();
});
