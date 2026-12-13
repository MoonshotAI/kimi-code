import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { startHttpProxy, type HttpProxy } from '@moonshot-ai/testkit/services';
import { fetch as undiciFetch, type Dispatcher } from 'undici';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createProxyDispatcher } from '#/_base/utils/proxy';

let proxy: HttpProxy;
let target: Server;
let targetPort: number;
let dispatcher: Dispatcher | undefined;

beforeEach(async () => {
  proxy = await startHttpProxy();
  target = createServer((request, response) => {
    response.setHeader('connection', 'close');
    response.end(`target:${request.url ?? ''}`);
  });
  await new Promise<void>((resolve) => {
    target.listen(0, '127.0.0.1', resolve);
  });
  targetPort = (target.address() as AddressInfo).port;
});

afterEach(async () => {
  await dispatcher?.close();
  dispatcher = undefined;
  await proxy.close();
  target.closeAllConnections();
  await new Promise<void>((resolve) => {
    target.close(() => resolve());
  });
});

describe('the testkit HTTP proxy carries the real proxy dispatcher', () => {
  it('tunnels a request made through HTTP_PROXY and records the host the client asked for', async () => {
    dispatcher = createProxyDispatcher({ HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url });

    const response = await undiciFetch(`http://api.example.test:${String(targetPort)}/feedback`, { dispatcher });

    expect(await response.text()).toBe('target:/feedback');
    expect(proxy.targets()).toEqual([`api.example.test:${String(targetPort)}`]);
    expect(() => proxy.verify()).not.toThrow();
  });

  it('is bypassed for hosts listed in NO_PROXY', async () => {
    dispatcher = createProxyDispatcher({ HTTP_PROXY: proxy.url, NO_PROXY: '127.0.0.1' });

    const response = await undiciFetch(`http://127.0.0.1:${String(targetPort)}/direct`, { dispatcher });

    expect(await response.text()).toBe('target:/direct');
    expect(proxy.requests()).toEqual([]);
  });
});
