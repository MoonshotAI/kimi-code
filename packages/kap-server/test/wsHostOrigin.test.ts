import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { fixedTokenAuth } from './helpers/fixedAuth';

const TOKEN = 'test-token';

interface ConnectOptions {
  readonly headers?: Record<string, string>;
}

function openConn(url: string, opts?: ConnectOptions): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, [`kimi-code.bearer.${TOKEN}`], { headers: opts?.headers });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function expectRejected(url: string, opts?: ConnectOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, [`kimi-code.bearer.${TOKEN}`], { headers: opts?.headers });
    const done = (err?: Error): void => {
      clearTimeout(t);
      ws.removeAllListeners();
      try {
        ws.terminate();
      } catch {
      }
      if (err !== undefined) reject(err);
      else resolve();
    };
    const t = setTimeout(
      () => done(new Error('connection was not rejected within timeout')),
      1500,
    );
    ws.once('open', () => done(new Error('connection unexpectedly opened')));
    ws.once('error', () => done());
    ws.once('close', () => done());
  });
}

describe('WS upgrade Host/Origin checks', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let v1Url: string;
  const sockets: WebSocket[] = [];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-ws-host-origin-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      authTokenService: fixedTokenAuth(TOKEN),
    });
    v1Url = `ws://127.0.0.1:${server.port}/api/v1/ws`;
  });

  afterEach(() => {
    for (const ws of sockets.splice(0)) {
      try {
        ws.close();
      } catch {
      }
    }
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  describe('/api/v1/ws', () => {
    const url = (): string => v1Url;

    it('rejects a spoofed Host before token validation', async () => {
      await expectRejected(url(), { headers: { Host: 'evil.com' } });
    });

    it('rejects a disallowed browser Origin', async () => {
      await expectRejected(url(), { headers: { origin: 'http://evil.com' } });
    });

    it.each(['null', 'not a url', 'file://127.0.0.1', 'custom://127.0.0.1', 'http://127.0.0.1/path'])(
      'rejects invalid or non-http(s) Origin %s',
      async (origin) => {
        await expectRejected(url(), { headers: { origin } });
      },
    );

    it('allows a normal Host and a Node client with no Origin', async () => {
      const ws = await openConn(url());
      sockets.push(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
    });
  });

  it('allows explicitly allowed web and desktop Origins while still rejecting Origin: null', async () => {
    await server?.close();
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      authTokenService: fixedTokenAuth(TOKEN),
      corsOrigins: ['https://app.example.test', 'app://renderer'],
    });
    const url = `ws://127.0.0.1:${server.port}/api/v1/ws`;
    const webWs = await openConn(url, { headers: { origin: 'https://app.example.test' } });
    sockets.push(webWs);
    expect(webWs.readyState).toBe(WebSocket.OPEN);

    const desktopWs = await openConn(url, { headers: { origin: 'app://renderer' } });
    sockets.push(desktopWs);
    expect(desktopWs.readyState).toBe(WebSocket.OPEN);

    await expectRejected(url, { headers: { origin: 'null' } });
  });
});
