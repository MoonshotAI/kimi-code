import { expect, it, onTestFinished, vi } from 'vitest';
import { startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { startHttpProxy } from '@moonshot-ai/testkit/services';

vi.mock('../../../src/main/diagnostics/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

it('sends main-process requests through the proxy named in the environment', async () => {
  const target = await startHttpFixture((req, res) => {
    res.setHeader('connection', 'close');
    res.end(`proxied:${req.url ?? ''}`);
  });
  onTestFinished(() => target.close());
  const targetPort = Number(new URL(target.origin).port);
  const proxy = await startHttpProxy();
  onTestFinished(() => proxy.close());
  const globals = globalThis as Record<symbol, unknown>;
  const dispatcherBefore = globals[GLOBAL_DISPATCHER];
  onTestFinished(() => {
    globals[GLOBAL_DISPATCHER] = dispatcherBefore;
  });
  for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']) vi.stubEnv(name, proxy.url);
  for (const name of ['NO_PROXY', 'no_proxy', 'ALL_PROXY', 'all_proxy']) vi.stubEnv(name, '');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { installMainEnvProxy } = await import('../../../src/main/server/env-proxy');

  await Promise.all([installMainEnvProxy(), installMainEnvProxy()]);
  const response = await fetch(`http://api.example.test:${targetPort}/pulls/6715`);

  await expect(response.text()).resolves.toBe('proxied:/pulls/6715');
  expect(proxy.targets()).toEqual([`api.example.test:${targetPort}`]);
  proxy.verify();
});
