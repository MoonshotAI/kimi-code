import { createServer, type Server } from 'node:http';
import { connect, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createPacProxyDispatcher,
  createProxyDispatcher,
  installGlobalProxyDispatcher,
  isProxyConfigured,
  makeNoProxyMatcher,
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

    const childEnv: Record<string, string> = {
      NO_PROXY: 'aug',
      no_proxy: 'aug',
    };
    reconcileChildNoProxy(childEnv, { no_proxy: '', NO_PROXY: 'internal.example.test' });
    expect(childEnv['NO_PROXY']).toBe('internal.example.test,localhost,127.0.0.1,::1,[::1]');
    expect(childEnv['no_proxy']).toBe('internal.example.test,localhost,127.0.0.1,::1,[::1]');
  });
});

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

  async function listen(server: Server): Promise<number> {
    track(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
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
      const target = connect(Number(authority.slice(split + 1)), authority.slice(0, split), () => {
        clientSocket.write(statusLine);
        if (head.length > 0) target.write(head);
        clientSocket.pipe(target);
        target.pipe(clientSocket);
      });
      target.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => target.destroy());
    });
    return { port: await listen(server), authorities };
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
});
