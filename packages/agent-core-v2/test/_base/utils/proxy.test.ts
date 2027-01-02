import { createSign, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';

import { getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { afterEach, assert, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createPacProxyDispatcher,
  createProxyDispatcher,
  installGlobalProxyDispatcher,
  isProxyConfigured,
  makeNoProxyMatcher,
  onDispatcherProxyUsed,
  onGlobalProxyUsed,
  proxyEnvForChild,
  reconcileChildNoProxy,
  resolveNoProxy,
  resolveSocksProxy,
} from '#/_base/utils/proxy';

describe('proxy utilities', () => {
  it('detects HTTP, HTTPS, ALL_PROXY, and SOCKS proxy configuration', () => {
    expect(isProxyConfigured({})).toBe(false);
    expect(isProxyConfigured({ HTTP_PROXY: 'http://p:3128' })).toBe(true);
    expect(isProxyConfigured({ http_proxy: 'http://p:3128' })).toBe(true);
    expect(isProxyConfigured({ HTTPS_PROXY: 'http://p:3128' })).toBe(true);
    expect(isProxyConfigured({ HTTP_PROXY: '   ' })).toBe(false);
    expect(isProxyConfigured({ ALL_PROXY: 'socks5://127.0.0.1:1080' })).toBe(true);
    expect(isProxyConfigured({ ALL_PROXY: 'http://proxy:8080' })).toBe(true);
  });

  it('resolves NO_PROXY with loopback protection and wildcard passthrough', () => {
    expect(resolveNoProxy({})).toBe('localhost,127.0.0.1,::1,[::1]');
    expect(resolveNoProxy({ NO_PROXY: 'example.com, 127.0.0.1' })).toBe(
      'example.com,127.0.0.1,localhost,::1,[::1]',
    );
    expect(resolveNoProxy({ no_proxy: 'internal' })).toBe(
      'internal,localhost,127.0.0.1,::1,[::1]',
    );
    expect(resolveNoProxy({ NO_PROXY: '*' })).toBe('*');
  });

  it('parses SOCKS proxy URLs from proxy env vars', () => {
    expect(resolveSocksProxy({})).toBeUndefined();
    expect(resolveSocksProxy({ HTTP_PROXY: 'http://p:3128' })).toBeUndefined();
    expect(resolveSocksProxy({ ALL_PROXY: 'socks5://10.0.0.1' })).toEqual({
      type: 5,
      host: '10.0.0.1',
      port: 1080,
    });
    expect(resolveSocksProxy({ ALL_PROXY: 'socks4://127.0.0.1:1080' })).toEqual({
      type: 4,
      host: '127.0.0.1',
      port: 1080,
    });
    expect(resolveSocksProxy({ ALL_PROXY: 'socks5://user:pass@127.0.0.1:1080' })).toEqual({
      type: 5,
      host: '127.0.0.1',
      port: 1080,
      userId: 'user',
      password: 'pass',
    });
  });

  it('matches NO_PROXY host, wildcard, subdomain, port, and IPv6 entries', () => {
    expect(makeNoProxyMatcher('*')('example.com')).toBe(true);

    const bypass = makeNoProxyMatcher('localhost,.example.com,::1');
    expect(bypass('localhost')).toBe(true);
    expect(bypass('example.com')).toBe(true);
    expect(bypass('sub.example.com')).toBe(true);
    expect(bypass('[::1]')).toBe(true);
    expect(bypass('other.example.test')).toBe(false);

    const portBypass = makeNoProxyMatcher('api.example.com:443');
    expect(portBypass('api.example.com', 443)).toBe(true);
    expect(portBypass('api.example.com', 80)).toBe(false);
  });

  it('builds dispatchers for HTTP and SOCKS proxy configurations', () => {
    const http = { id: 'http' } as never;
    const socks = { id: 'socks' } as never;
    const makeHttpAgent = vi.fn().mockReturnValue(http);
    const makeSocksAgent = vi.fn().mockReturnValue(socks);

    expect(
      createProxyDispatcher(
        { HTTP_PROXY: 'http://p:3128', NO_PROXY: 'corp' },
        { makeHttpAgent, makeSocksAgent },
      ),
    ).toBe(http);
    expect(makeHttpAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        httpProxy: 'http://p:3128',
        noProxy: 'corp,localhost,127.0.0.1,::1,[::1]',
      }),
    );

    expect(
      createProxyDispatcher(
        { ALL_PROXY: 'socks5://127.0.0.1:1080', NO_PROXY: 'corp' },
        { makeHttpAgent, makeSocksAgent },
      ),
    ).toBe(socks);
    expect(makeSocksAgent).toHaveBeenCalledWith({
      proxy: { type: 5, host: '127.0.0.1', port: 1080 },
      noProxy: 'corp,localhost,127.0.0.1,::1,[::1]',
    });
  });

  it('warns about a proxy address it cannot use and connects directly', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    onTestFinished(() => stderr.mockRestore());

    expect(createProxyDispatcher({ HTTPS_PROXY: 'http://proxy host:3128' })).toBeUndefined();
    expect(stderr.mock.calls.map(([text]) => String(text))).toEqual([
      expect.stringMatching(/^kimi: ignoring invalid proxy configuration \(.+\); connecting directly\n$/),
    ]);
    expect(createProxyDispatcher({ ALL_PROXY: 'socks5://proxy host:1080' })).toBeUndefined();
    expect(isProxyConfigured({ ALL_PROXY: 'socks5://proxy host:1080' })).toBe(false);
  });

  it('installs the global dispatcher only when a proxy dispatcher exists', () => {
    const dispatcher = { id: 'dispatcher' } as never;
    const setGlobalDispatcher = vi.fn();
    const createDispatcher = vi.fn().mockReturnValue(dispatcher);

    expect(
      installGlobalProxyDispatcher(
        { HTTP_PROXY: 'http://p:3128' },
        { setGlobalDispatcher, createProxyDispatcher: createDispatcher },
      ),
    ).toBe(true);
    expect(setGlobalDispatcher).toHaveBeenCalledWith(dispatcher);

    setGlobalDispatcher.mockClear();
    createDispatcher.mockReturnValue(undefined);
    expect(
      installGlobalProxyDispatcher(
        {},
        { setGlobalDispatcher, createProxyDispatcher: createDispatcher },
      ),
    ).toBe(false);
    expect(setGlobalDispatcher).not.toHaveBeenCalled();
  });

  it('prepares proxy env for child processes and reconciles NO_PROXY overrides', () => {
    expect(proxyEnvForChild({})).toEqual({});
    expect(proxyEnvForChild({ ALL_PROXY: 'socks5://127.0.0.1:1080' })).toEqual({});
    expect(proxyEnvForChild({ HTTP_PROXY: 'http://p:3128', NO_PROXY: 'corp' })).toEqual({
      NODE_USE_ENV_PROXY: '1',
      NO_PROXY: 'corp,localhost,127.0.0.1,::1,[::1]',
      no_proxy: 'corp,localhost,127.0.0.1,::1,[::1]',
      HTTP_PROXY: 'http://p:3128',
      http_proxy: 'http://p:3128',
    });

    const noProxy = 'localhost,127.0.0.1,::1,[::1]';
    const base = { NODE_USE_ENV_PROXY: '1', NO_PROXY: noProxy, no_proxy: noProxy };
    expect(proxyEnvForChild({ https_proxy: 'http://p:3129' })).toEqual({ ...base, HTTPS_PROXY: 'http://p:3129', https_proxy: 'http://p:3129' });
    expect(proxyEnvForChild({ ALL_PROXY: 'http://p:3130', HTTP_PROXY: 'http://p:3128' })).toEqual({
      ...base,
      HTTP_PROXY: 'http://p:3128',
      http_proxy: 'http://p:3128',
      HTTPS_PROXY: 'http://p:3130',
      https_proxy: 'http://p:3130',
    });

    const childEnv: Record<string, string> = {
      NO_PROXY: 'aug',
      no_proxy: 'aug',
    };
    reconcileChildNoProxy(childEnv, { no_proxy: '', NO_PROXY: 'internal.example.test' });
    expect(childEnv['NO_PROXY']).toBe('internal.example.test,localhost,127.0.0.1,::1,[::1]');
    expect(childEnv['no_proxy']).toBe('internal.example.test,localhost,127.0.0.1,::1,[::1]');
  });
});

function derEncode(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  let length: Buffer;
  if (body.length < 0x80) length = Buffer.from([body.length]);
  else if (body.length < 0x100) length = Buffer.from([0x81, body.length]);
  else length = Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}

function createEphemeralCertificate(dnsName = 'localhost'): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const oid = (hex: string) => derEncode(0x06, Buffer.from(hex, 'hex'));
  const seq = (...parts: Buffer[]) => derEncode(0x30, ...parts);
  const algorithm = seq(oid('2a8648ce3d040302'));
  const name = seq(derEncode(0x31, seq(oid('550403'), derEncode(0x0c, Buffer.from('pac-test', 'utf8')))));
  const utcTime = (timestamp: number): Buffer => {
    const date = new Date(timestamp);
    const pad = (value: number) => String(value).padStart(2, '0');
    const text = `${String(date.getUTCFullYear()).slice(2)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
    return derEncode(0x17, Buffer.from(text, 'ascii'));
  };
  const now = Date.now();
  const extensions = seq(
    seq(oid('551d13'), derEncode(0x04, seq(derEncode(0x01, Buffer.from([0xff]))))),
    seq(
      oid('551d11'),
      derEncode(0x04, seq(
        derEncode(0x82, Buffer.from(dnsName, 'utf8')),
        derEncode(0x87, Buffer.from([127, 0, 0, 1])),
      )),
    ),
  );
  const tbs = seq(
    derEncode(0xa0, derEncode(0x02, Buffer.from([2]))),
    derEncode(0x02, Buffer.from([1])),
    algorithm,
    name,
    seq(utcTime(now - 3_600_000), utcTime(now + 86_400_000)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    derEncode(0xa3, extensions),
  );
  const signature = createSign('SHA256').update(tbs).end().sign(privateKey);
  const certificate = seq(tbs, algorithm, derEncode(0x03, Buffer.from([0]), signature)).toString('base64');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${certificate.match(/.{1,64}/g)?.join('\n')}\n-----END CERTIFICATE-----\n`,
  };
}

describe('createPacProxyDispatcher', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.allSettled(closers.splice(0).map((close) => close()));
  });

  function track<T extends Server>(server: T): T {
    const sockets = new Set<Socket>();
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    closers.push(async () => {
      for (const socket of sockets) socket.destroy();
      if (!server.listening) return;
      await new Promise<void>((resolve) => { server.close(() => resolve()); });
    });
    return server;
  }

  async function listen(server: Server, port = 0): Promise<number> {
    track(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
    return (server.address() as AddressInfo).port;
  }

  async function closedPort(): Promise<number> {
    const server = createNetServer();
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
    const port = (server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
    return port;
  }

  async function startTarget(): Promise<{ port: number; paths: string[] }> {
    const paths: string[] = [];
    const server = createServer((req, res) => {
      paths.push(req.url ?? '');
      res.setHeader('connection', 'close');
      res.setHeader('etag', '"pac-ok"');
      res.end('pac-ok');
    });
    return { port: await listen(server), paths };
  }

  async function startConnectProxy(
    statusLine = 'HTTP/1.1 200 Connection Established\r\n\r\n',
    options: { port?: number; forwardHost?: string } = {},
  ): Promise<{ port: number; authorities: string[] }> {
    const authorities: string[] = [];
    const server = createServer();
    server.on('connect', (req, clientSocket, head) => {
      const authority = req.url ?? '';
      authorities.push(authority);
      if (!statusLine.startsWith('HTTP/1.1 200')) {
        clientSocket.end(statusLine);
        return;
      }
      const split = authority.lastIndexOf(':');
      const target = connect(Number(authority.slice(split + 1)), options.forwardHost ?? authority.slice(0, split), () => {
        clientSocket.write(statusLine);
        if (head.length > 0) target.write(head);
        clientSocket.pipe(target);
        target.pipe(clientSocket);
      });
      target.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => target.destroy());
    });
    return { port: await listen(server, options.port), authorities };
  }

  async function startSilentProxy(): Promise<{ port: number; connections: () => number }> {
    let connections = 0;
    const server = createServer();
    server.on('connect', (_req, clientSocket: Socket) => {
      connections += 1;
      clientSocket.on('error', () => {});
    });
    return { port: await listen(server), connections: () => connections };
  }

  async function startSocks5Proxy(): Promise<{ port: number; destinations: number[] }> {
    const destinations: number[] = [];
    const server = createNetServer((socket) => {
      socket.once('data', (greeting: Buffer) => {
        if (greeting[0] !== 0x05) {
          socket.destroy();
          return;
        }
        socket.write(Buffer.from([0x05, 0x00]));
        socket.once('data', (request: Buffer) => {
          if (request[1] !== 0x01 || request[3] !== 0x01) {
            socket.destroy();
            return;
          }
          const host = `${request[4]}.${request[5]}.${request[6]}.${request[7]}`;
          const port = request.readUInt16BE(8);
          destinations.push(port);
          const target = connect(port, host, () => {
            socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            socket.pipe(target);
            target.pipe(socket);
          });
          target.on('error', () => socket.destroy());
          socket.on('error', () => target.destroy());
        });
      });
      socket.on('error', () => {});
    });
    track(server as unknown as Server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    return { port: (server.address() as AddressInfo).port, destinations };
  }

  async function fetchText(url: string, dispatcher: ReturnType<typeof createPacProxyDispatcher>): Promise<string> {
    const res = await fetch(url, { dispatcher: dispatcher as never });
    expect(res.status).toBe(200);
    return res.text();
  }

  function trackUsage(dispatcher: ReturnType<typeof createPacProxyDispatcher>): { used: () => boolean; stop: () => void } {
    assert.isDefined(dispatcher);
    let used = false;
    const stop = onDispatcherProxyUsed(dispatcher, () => { used = true; });
    return { used: () => used, stop };
  }

  it('returns undefined when the PAC chain contains no proxy candidates', () => {
    expect(createPacProxyDispatcher([])).toBeUndefined();
    expect(createPacProxyDispatcher([undefined])).toBeUndefined();
  });

  it('advances past an unreachable primary proxy to the secondary proxy', async () => {
    const target = await startTarget();
    const deadPort = await closedPort();
    const secondary = await startConnectProxy();
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${deadPort}`, `http://127.0.0.1:${secondary.port}`, undefined],
      { noProxy: '' },
    );
    closers.push(async () => { await dispatcher?.close(); });

    await expect(fetchText(`http://127.0.0.1:${target.port}/upload`, dispatcher)).resolves.toBe('pac-ok');
    expect(secondary.authorities).toEqual([`127.0.0.1:${target.port}`]);
    expect(target.paths).toEqual(['/upload']);
  });

  it('bounds a hanging primary proxy by connectTimeoutMs and prefers the working hop on later requests', async () => {
    const target = await startTarget();
    const silent = await startSilentProxy();
    const secondary = await startConnectProxy();
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${silent.port}`, `http://127.0.0.1:${secondary.port}`, undefined],
      { noProxy: '', connectTimeoutMs: 120 },
    );
    closers.push(async () => { await dispatcher?.close(); });

    const startedAt = Date.now();
    await expect(fetchText(`http://127.0.0.1:${target.port}/first`, dispatcher)).resolves.toBe('pac-ok');
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(silent.connections()).toBe(1);
    expect(secondary.authorities).toEqual([`127.0.0.1:${target.port}`]);

    await expect(fetchText(`http://127.0.0.1:${target.port}/second`, dispatcher)).resolves.toBe('pac-ok');
    expect(silent.connections()).toBe(1);
    expect(secondary.authorities).toEqual([`127.0.0.1:${target.port}`, `127.0.0.1:${target.port}`]);
  });

  it('falls back to DIRECT when proxies refuse CONNECT or are unreachable', async () => {
    const target = await startTarget();
    const deadPort = await closedPort();
    const rejecting = await startConnectProxy('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${deadPort}`, `http://127.0.0.1:${rejecting.port}`, undefined],
      { noProxy: '' },
    );
    closers.push(async () => { await dispatcher?.close(); });

    await expect(fetchText(`http://127.0.0.1:${target.port}/direct`, dispatcher)).resolves.toBe('pac-ok');
    expect(rejecting.authorities).toEqual([`127.0.0.1:${target.port}`]);
    expect(target.paths).toEqual(['/direct']);
  });

  it('does not connect directly when every proxy fails and the PAC chain has no DIRECT entry', async () => {
    const target = await startTarget();
    const deadPort = await closedPort();
    const dispatcher = createPacProxyDispatcher([`http://127.0.0.1:${deadPort}`], { noProxy: '' });
    closers.push(async () => { await dispatcher?.close(); });

    await expect(fetchText(`http://127.0.0.1:${target.port}/blocked`, dispatcher)).rejects.toThrow();
    expect(target.paths).toEqual([]);
  });

  it('keeps loopback targets direct even when the PAC chain only lists a dead proxy', async () => {
    const target = await startTarget();
    const deadPort = await closedPort();
    const dispatcher = createPacProxyDispatcher([`http://127.0.0.1:${deadPort}`]);
    closers.push(async () => { await dispatcher?.close(); });

    await expect(fetchText(`http://127.0.0.1:${target.port}/loopback`, dispatcher)).resolves.toBe('pac-ok');
    expect(target.paths).toEqual(['/loopback']);
  });

  async function startSignedInSocksProxy(forwardTo: (port: number) => number | undefined): Promise<{ port: number; requests: string[] }> {
    const requests: string[] = [];
    const text = (bytes: Buffer, at: number) => bytes.subarray(at + 1, at + 1 + bytes[at]!).toString();
    const server = createNetServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => {
        socket.write(Buffer.from([0x05, 0x02]));
        socket.once('data', (login: Buffer) => {
          const user = text(login, 1);
          const password = text(login, 2 + user.length);
          socket.write(Buffer.from([0x01, 0x00]));
          socket.once('data', (request: Buffer) => {
            const host = text(request, 4);
            const port = request.readUInt16BE(5 + host.length);
            requests.push(`${user}:${password} ${host}:${String(port)}`);
            const target = forwardTo(port);
            socket.write(Buffer.from([0x05, target === undefined ? 0x05 : 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            if (target === undefined) return;
            const upstream = connect(target, '127.0.0.1');
            upstream.on('error', () => socket.destroy());
            socket.on('close', () => upstream.destroy());
            socket.pipe(upstream).pipe(socket);
          });
        });
      });
    });
    return { port: await listen(server as unknown as Server), requests };
  }

  it('reaches every host through the SOCKS proxy of the environment except those in NO_PROXY', async () => {
    const target = await startTarget();
    const tlsTarget = await startTlsTarget(createEphemeralCertificate('api.example.test'));
    const socks = await startSignedInSocksProxy((port) => ({ 80: target.port, 443: tlsTarget.port })[port]);
    const dispatcher = createProxyDispatcher({ ALL_PROXY: `socks5://me:s%2Fcret@127.0.0.1:${String(socks.port)}` });
    assert.isDefined(dispatcher);
    closers.push(() => dispatcher.destroy());

    const direct = trackUsage(dispatcher);
    await expect(fetchText(`http://127.0.0.1:${String(target.port)}/local`, dispatcher)).resolves.toBe('pac-ok');
    direct.stop();
    expect([direct.used(), socks.requests]).toEqual([false, []]);

    const proxied = trackUsage(dispatcher);
    await expect(fetchText('http://api.example.test/v1', dispatcher)).resolves.toBe('pac-ok');
    proxied.stop();
    expect([proxied.used(), socks.requests]).toEqual([true, ['me:s/cret api.example.test:80']]);
    expect(target.paths).toEqual(['/local', '/v1']);

    await expect(fetch('https://api.example.test/secure', { dispatcher: dispatcher as never })).rejects.toMatchObject({ cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } });
    expect(socks.requests.at(-1)).toBe('me:s/cret api.example.test:443');
    expect([tlsTarget.connections(), tlsTarget.paths]).toEqual([1, []]);

    await expect(fetch('http://api.example.test:8080/', { dispatcher: dispatcher as never })).rejects.toMatchObject({ cause: { message: expect.stringContaining('ConnectionRefused') } });
    expect(socks.requests.at(-1)).toBe('me:s/cret api.example.test:8080');
  });

  it('falls back from an unreachable HTTP proxy to a SOCKS5 proxy', async () => {
    const target = await startTarget();
    const deadPort = await closedPort();
    const socks = await startSocks5Proxy();
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${deadPort}`, `socks5://127.0.0.1:${socks.port}`, undefined],
      { noProxy: '' },
    );
    closers.push(async () => { await dispatcher?.close(); });

    await expect(fetchText(`http://127.0.0.1:${target.port}/socks`, dispatcher)).resolves.toBe('pac-ok');
    expect(socks.destinations).toEqual([target.port]);
    expect(target.paths).toEqual(['/socks']);
  });

  it('retries a recovered primary proxy after falling back to DIRECT', async () => {
    const target = await startTarget();
    const primaryPort = await closedPort();
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${primaryPort}`, undefined],
      { noProxy: '' },
    );
    closers.push(async () => { await dispatcher?.close(); });

    const direct = trackUsage(dispatcher);
    await expect(fetchText(`http://127.0.0.1:${target.port}/direct-first`, dispatcher)).resolves.toBe('pac-ok');
    direct.stop();
    expect(direct.used()).toBe(false);

    const recovered = await startConnectProxy(undefined, { port: primaryPort });
    const proxied = trackUsage(dispatcher);
    await expect(fetchText(`http://127.0.0.1:${target.port}/proxied-second`, dispatcher)).resolves.toBe('pac-ok');
    proxied.stop();
    expect(recovered.authorities).toEqual([`127.0.0.1:${target.port}`]);
    expect(target.paths).toEqual(['/direct-first', '/proxied-second']);
    expect(proxied.used()).toBe(true);
  });

  it('expires a preferred fallback proxy so a recovered primary is retried and stays preferred', async () => {
    const target = await startTarget();
    const primaryPort = await closedPort();
    const secondary = await startConnectProxy();
    let clock = 10_000;
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${primaryPort}`, `http://127.0.0.1:${secondary.port}`, undefined],
      { noProxy: '', fallbackTtlMs: 60_000, now: () => clock },
    );
    closers.push(async () => { await dispatcher?.close(); });

    await expect(fetchText(`http://127.0.0.1:${target.port}/fallback`, dispatcher)).resolves.toBe('pac-ok');
    expect(secondary.authorities).toEqual([`127.0.0.1:${target.port}`]);

    const primary = await startConnectProxy(undefined, { port: primaryPort });
    clock += 30_000;
    await expect(fetchText(`http://127.0.0.1:${target.port}/within-ttl`, dispatcher)).resolves.toBe('pac-ok');
    expect(primary.authorities).toEqual([]);
    expect(secondary.authorities).toHaveLength(2);

    clock += 30_001;
    await expect(fetchText(`http://127.0.0.1:${target.port}/after-ttl`, dispatcher)).resolves.toBe('pac-ok');
    expect(primary.authorities).toEqual([`127.0.0.1:${target.port}`]);
    expect(secondary.authorities).toHaveLength(2);

    clock += 120_000;
    await expect(fetchText(`http://127.0.0.1:${target.port}/primary-stays-preferred`, dispatcher)).resolves.toBe('pac-ok');
    expect(primary.authorities).toHaveLength(2);
    expect(secondary.authorities).toHaveLength(2);
  });

  it('renews the fallback TTL only after probing an unreachable primary again', async () => {
    const target = await startTarget();
    let primaryAttempts = 0;
    const primaryServer = createNetServer((socket) => {
      primaryAttempts += 1;
      socket.destroy();
    });
    track(primaryServer as unknown as Server);
    await new Promise<void>((resolve, reject) => {
      primaryServer.once('error', reject);
      primaryServer.listen(0, '127.0.0.1', () => resolve());
    });
    const primaryPort = (primaryServer.address() as AddressInfo).port;
    const secondary = await startConnectProxy();
    let clock = 1_000;
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${primaryPort}`, `http://127.0.0.1:${secondary.port}`, undefined],
      { noProxy: '', fallbackTtlMs: 60_000, now: () => clock },
    );
    closers.push(async () => { await dispatcher?.close(); });

    await expect(fetchText(`http://127.0.0.1:${target.port}/first`, dispatcher)).resolves.toBe('pac-ok');
    expect(primaryAttempts).toBe(1);

    clock += 45_000;
    await expect(fetchText(`http://127.0.0.1:${target.port}/cached`, dispatcher)).resolves.toBe('pac-ok');
    expect(primaryAttempts).toBe(1);

    clock += 20_000;
    await expect(fetchText(`http://127.0.0.1:${target.port}/reprobe`, dispatcher)).resolves.toBe('pac-ok');
    expect(primaryAttempts).toBe(2);

    clock += 45_000;
    await expect(fetchText(`http://127.0.0.1:${target.port}/cached-again`, dispatcher)).resolves.toBe('pac-ok');
    expect(primaryAttempts).toBe(2);
    expect(secondary.authorities).toHaveLength(4);
  });

  it('scopes proxy usage to tracked requests across proxied requests and a later DIRECT fallback', async () => {
    const target = await startTarget();
    const proxy = createServer();
    const authorities: string[] = [];
    proxy.on('connect', (req, clientSocket, head) => {
      const authority = req.url ?? '';
      authorities.push(authority);
      const upstream = connect(target.port, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });
    const proxyPort = await listen(proxy);
    const dispatcher = createPacProxyDispatcher([`http://127.0.0.1:${proxyPort}`, undefined], { noProxy: '' });
    closers.push(async () => { await dispatcher?.close(); });

    const first = trackUsage(dispatcher);
    await expect(fetchText(`http://127.0.0.1:${target.port}/first`, dispatcher)).resolves.toBe('pac-ok');
    first.stop();
    expect(first.used()).toBe(true);

    const second = trackUsage(dispatcher);
    await expect(fetchText(`http://127.0.0.1:${target.port}/second`, dispatcher)).resolves.toBe('pac-ok');
    second.stop();
    expect(second.used()).toBe(true);
    expect(authorities).toEqual([`127.0.0.1:${target.port}`, `127.0.0.1:${target.port}`]);

    await new Promise<void>((resolve) => { proxy.close(() => resolve()); });

    const direct = trackUsage(dispatcher);
    await expect(fetchText(`http://127.0.0.1:${target.port}/direct-after-proxy`, dispatcher)).resolves.toBe('pac-ok');
    direct.stop();
    expect(direct.used()).toBe(false);
    expect(target.paths).toEqual(['/first', '/second', '/direct-after-proxy']);
  });

  it('records proxy usage only for proxied hops, not DIRECT fallbacks or NO_PROXY bypasses', async () => {
    const target = await startTarget();
    const deadPort = await closedPort();
    const proxy = await startConnectProxy(undefined, { forwardHost: '127.0.0.1' });
    const proxyUrl = `http://127.0.0.1:${proxy.port}`;

    const pacDirect = createPacProxyDispatcher([`http://127.0.0.1:${deadPort}`, undefined], { noProxy: '' });
    closers.push(async () => { await pacDirect?.close(); });
    const direct = trackUsage(pacDirect);
    await expect(fetchText(`http://127.0.0.1:${target.port}/pac-direct`, pacDirect)).resolves.toBe('pac-ok');
    direct.stop();
    expect(direct.used()).toBe(false);

    const pacBypass = createPacProxyDispatcher([proxyUrl]);
    closers.push(async () => { await pacBypass?.close(); });
    const bypassed = trackUsage(pacBypass);
    await expect(fetchText(`http://127.0.0.1:${target.port}/pac-bypass`, pacBypass)).resolves.toBe('pac-ok');
    bypassed.stop();
    expect(bypassed.used()).toBe(false);

    const envBypass = createProxyDispatcher({ HTTP_PROXY: proxyUrl, NO_PROXY: '*' });
    closers.push(async () => { await envBypass?.close(); });
    const wildcard = trackUsage(envBypass);
    await expect(fetchText(`http://127.0.0.1:${target.port}/env-wildcard`, envBypass)).resolves.toBe('pac-ok');
    wildcard.stop();
    expect(wildcard.used()).toBe(false);

    const envLoopback = createProxyDispatcher({ HTTP_PROXY: proxyUrl });
    closers.push(async () => { await envLoopback?.close(); });
    const loopback = trackUsage(envLoopback);
    await expect(fetchText(`http://127.0.0.1:${target.port}/env-loopback`, envLoopback)).resolves.toBe('pac-ok');
    loopback.stop();
    expect(loopback.used()).toBe(false);
    expect(proxy.authorities).toEqual([]);

    const envProxied = createProxyDispatcher({ HTTP_PROXY: proxyUrl });
    closers.push(async () => { await envProxied?.close(); });
    const proxied = trackUsage(envProxied);
    await expect(fetchText(`http://env-proxy.invalid:${target.port}/env-proxied`, envProxied)).resolves.toBe('pac-ok');
    proxied.stop();
    expect(proxied.used()).toBe(true);
    expect(proxy.authorities).toEqual([`env-proxy.invalid:${target.port}`]);
  });

  it('tracks global env proxy usage only for proxied requests when NO_PROXY does not bypass the proxy', async () => {
    const target = await startTarget();
    const proxy = await startConnectProxy(undefined, { forwardHost: '127.0.0.1' });
    const proxyUrl = `http://127.0.0.1:${proxy.port}`;
    const previous = getGlobalDispatcher();
    let usedGlobal = false;
    let stopGlobal = (): void => {};

    try {
      expect(installGlobalProxyDispatcher({ HTTP_PROXY: proxyUrl })).toBe(true);
      stopGlobal = onGlobalProxyUsed(() => { usedGlobal = true; });
      const proxied = await fetch(`http://global-proxy.invalid:${target.port}/global-proxied`);
      expect(await proxied.text()).toBe('pac-ok');
      expect(usedGlobal).toBe(true);
      expect(proxy.authorities).toEqual([`global-proxy.invalid:${target.port}`]);

      usedGlobal = false;
      const loopback = await fetch(`http://127.0.0.1:${target.port}/global-loopback-after-proxy`);
      expect(await loopback.text()).toBe('pac-ok');
      expect(usedGlobal).toBe(false);
      stopGlobal();
      await getGlobalDispatcher().close();

      expect(installGlobalProxyDispatcher({ HTTP_PROXY: proxyUrl, NO_PROXY: '*' })).toBe(true);
      stopGlobal = onGlobalProxyUsed(() => { usedGlobal = true; });
      const bypassed = await fetch(`http://127.0.0.1:${target.port}/global-bypass`);
      expect(await bypassed.text()).toBe('pac-ok');
      expect(usedGlobal).toBe(false);
      expect(proxy.authorities).toEqual([`global-proxy.invalid:${target.port}`]);
      await getGlobalDispatcher().close();
    } finally {
      stopGlobal();
      setGlobalDispatcher(previous);
    }
  });

  async function startTlsTarget(credentials: { key: string; cert: string }): Promise<{ port: number; paths: string[]; connections: () => number }> {
    const paths: string[] = [];
    let connections = 0;
    const server = createHttpsServer(credentials, (req, res) => {
      paths.push(req.url ?? '');
      res.setHeader('connection', 'close');
      res.end('pac-ok');
    });
    server.on('connection', () => { connections += 1; });
    return { port: await listen(server), paths, connections: () => connections };
  }

  async function startTlsFaultProxy(fault: 'drop' | 'blackhole'): Promise<{ port: number; authorities: string[] }> {
    const authorities: string[] = [];
    const server = createServer();
    server.on('connect', (req, clientSocket: Socket) => {
      authorities.push(req.url ?? '');
      clientSocket.on('error', () => {});
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (fault === 'drop') {
        clientSocket.once('data', () => { clientSocket.destroy(); });
      } else {
        clientSocket.on('data', () => {});
      }
    });
    return { port: await listen(server), authorities };
  }

  it('continues PAC failover when proxies drop or blackhole the tunnel during TLS setup', async () => {
    const credentials = createEphemeralCertificate();
    const target = await startTlsTarget(credentials);
    const drop = await startTlsFaultProxy('drop');
    const blackhole = await startTlsFaultProxy('blackhole');
    const secondary = await startConnectProxy();
    const dispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${drop.port}`, `http://127.0.0.1:${blackhole.port}`, `http://127.0.0.1:${secondary.port}`, undefined],
      { noProxy: '', connectTimeoutMs: 150, ca: credentials.cert },
    );
    closers.push(async () => { await dispatcher?.close(); });

    const usage = trackUsage(dispatcher);
    await expect(fetchText(`https://localhost:${target.port}/tls-failover`, dispatcher)).resolves.toBe('pac-ok');
    usage.stop();
    expect(drop.authorities).toEqual([`localhost:${target.port}`]);
    expect(blackhole.authorities).toEqual([`localhost:${target.port}`]);
    expect(secondary.authorities).toEqual([`localhost:${target.port}`]);
    expect(target.paths).toEqual(['/tls-failover']);
    expect(usage.used()).toBe(true);

    const dropForDirect = await startTlsFaultProxy('drop');
    const directDispatcher = createPacProxyDispatcher(
      [`http://127.0.0.1:${dropForDirect.port}`, undefined],
      { noProxy: '', ca: credentials.cert },
    );
    closers.push(async () => { await directDispatcher?.close(); });
    const directUsage = trackUsage(directDispatcher);
    await expect(fetchText(`https://localhost:${target.port}/tls-direct`, directDispatcher)).resolves.toBe('pac-ok');
    directUsage.stop();
    expect(dropForDirect.authorities).toEqual([`localhost:${target.port}`]);
    expect(target.paths).toEqual(['/tls-failover', '/tls-direct']);
    expect(directUsage.used()).toBe(false);
  });

  async function startTlsConnectProxy(credentials: { key: string; cert: string }): Promise<{ port: number; authorities: string[]; connections: () => number }> {
    const authorities: string[] = [];
    let connections = 0;
    const server = createHttpsServer(credentials);
    server.on('connection', () => { connections += 1; });
    server.on('connect', (req, clientSocket: Socket, head: Buffer) => {
      const authority = req.url ?? '';
      authorities.push(authority);
      const split = authority.lastIndexOf(':');
      const target = connect(Number(authority.slice(split + 1)), authority.slice(0, split), () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) target.write(head);
        clientSocket.pipe(target);
        target.pipe(clientSocket);
      });
      target.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => target.destroy());
    });
    return { port: await listen(server), authorities, connections: () => connections };
  }

  it('continues PAC failover when an HTTPS proxy fails its own TLS certificate validation', async () => {
    const credentials = createEphemeralCertificate();
    const target = await startTlsTarget(credentials);
    const untrustedPrimary = await startTlsConnectProxy(createEphemeralCertificate());
    const secondary = await startConnectProxy();
    const dispatcher = createPacProxyDispatcher(
      [`https://127.0.0.1:${untrustedPrimary.port}`, `http://127.0.0.1:${secondary.port}`, undefined],
      { noProxy: '', ca: credentials.cert },
    );
    closers.push(async () => { await dispatcher?.close(); });

    const usage = trackUsage(dispatcher);
    await expect(fetchText(`https://localhost:${target.port}/https-proxy-failover`, dispatcher)).resolves.toBe('pac-ok');
    usage.stop();
    expect(untrustedPrimary.connections()).toBe(1);
    expect(untrustedPrimary.authorities).toEqual([]);
    expect(secondary.authorities).toEqual([`localhost:${target.port}`]);
    expect(target.paths).toEqual(['/https-proxy-failover']);
    expect(usage.used()).toBe(true);

    const directFallback = createPacProxyDispatcher(
      [`https://127.0.0.1:${untrustedPrimary.port}`, undefined],
      { noProxy: '', ca: credentials.cert },
    );
    closers.push(async () => { await directFallback?.close(); });
    const directUsage = trackUsage(directFallback);
    await expect(fetchText(`https://localhost:${target.port}/https-proxy-direct`, directFallback)).resolves.toBe('pac-ok');
    directUsage.stop();
    expect(directUsage.used()).toBe(false);
    expect(target.paths).toEqual(['/https-proxy-failover', '/https-proxy-direct']);

    const unreachableTarget = await closedPort();
    const noSecondary = createPacProxyDispatcher(
      [`https://127.0.0.1:${untrustedPrimary.port}`],
      { noProxy: '', ca: credentials.cert },
    );
    closers.push(async () => { await noSecondary?.close(); });
    await expect(
      fetch(`https://localhost:${unreachableTarget}/no-secondary`, { dispatcher: noSecondary as never }),
    ).rejects.toMatchObject({ cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } });
    expect(untrustedPrimary.connections()).toBe(3);
  });

  it('does not fail over to later proxies or DIRECT when target TLS certificate validation fails', async () => {
    const credentials = createEphemeralCertificate();
    const target = await startTlsTarget(credentials);
    const primary = await startConnectProxy();
    const secondary = await startConnectProxy();
    const chain = [`http://127.0.0.1:${primary.port}`, `http://127.0.0.1:${secondary.port}`, undefined];

    const untrusted = createPacProxyDispatcher(chain, { noProxy: '' });
    closers.push(async () => { await untrusted?.close(); });
    await expect(
      fetch(`https://localhost:${target.port}/untrusted`, { dispatcher: untrusted as never }),
    ).rejects.toMatchObject({ cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } });
    expect(primary.authorities).toEqual([`localhost:${target.port}`]);
    expect(secondary.authorities).toEqual([]);
    expect(target.connections()).toBe(1);
    expect(target.paths).toEqual([]);

    const wrongName = createEphemeralCertificate('other.example.test');
    const wrongNameTarget = await startTlsTarget(wrongName);
    const altNameDispatcher = createPacProxyDispatcher(chain, { noProxy: '', ca: wrongName.cert });
    closers.push(async () => { await altNameDispatcher?.close(); });
    await expect(
      fetch(`https://localhost:${wrongNameTarget.port}/wrong-name`, { dispatcher: altNameDispatcher as never }),
    ).rejects.toMatchObject({ cause: { code: 'ERR_TLS_CERT_ALTNAME_INVALID' } });
    expect(primary.authorities).toEqual([`localhost:${target.port}`, `localhost:${wrongNameTarget.port}`]);
    expect(secondary.authorities).toEqual([]);
    expect(wrongNameTarget.connections()).toBe(1);
    expect(wrongNameTarget.paths).toEqual([]);
  });
});
