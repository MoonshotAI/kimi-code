import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IModelCatalog } from '@moonshot-ai/agent-core-v2';
import { createActor, setup } from '@moonshot-ai/agent-core-v2/human/xstate2';
import { WebSocket, type RawData } from 'ws';

import { startServer } from '../src/start';
import { fakeModelCatalog } from './helpers/fakeModelCatalog';
import { fixedTokenAuth } from './helpers/fixedAuth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { sharedServer } from './helpers/sharedServer';

function rawToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data as ArrayBuffer).toString('utf8');
}

interface ConnectOptions {
  readonly protocols?: string[];
  readonly headers?: Record<string, string>;
}

function openConn(url: string, opts?: ConnectOptions): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, opts?.protocols, { headers: opts?.headers });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function expectRejected(url: string, opts?: ConnectOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, opts?.protocols, { headers: opts?.headers });
    const done = (err?: Error): void => {
      clearTimeout(t);
      ws.removeAllListeners();
      ws.on('error', () => {});
      try {
        ws.terminate();
      } catch {}
      if (err !== undefined) reject(err);
      else resolve();
    };
    const t = setTimeout(() => done(new Error('connection was not rejected within timeout')), 1500);
    ws.once('open', () => done(new Error('connection unexpectedly opened')));
    ws.once('error', () => done());
    ws.once('close', () => done());
  });
}

function upgradeStatus(port: number, path: string, token: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        authorization: `Bearer ${token}`,
      },
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('upgrade', (res) => {
      res.socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('WS upgrade auth', () => {
  const sockets: WebSocket[] = [];

  afterEach(() => {
    for (const ws of sockets.splice(0)) {
      try {
        ws.close();
      } catch {}
    }
  });

  function v1Url(): string {
    return `${sharedServer().base.replace(/^http/, 'ws')}/api/v1/ws`;
  }

  function token(): string {
    return sharedServer().token;
  }

  describe('/api/v1/ws', () => {
    const url = (): string => v1Url();

    it('accepts a valid bearer subprotocol and echoes it', async () => {
      const ws = await openConn(url(), {
        protocols: [`kimi-code.bearer.${token()}`],
      });
      sockets.push(ws);
      expect(ws.protocol).toBe(`kimi-code.bearer.${token()}`);
    });

    it('accepts a valid bearer Authorization header', async () => {
      const ws = await openConn(url(), {
        headers: { authorization: `Bearer ${token()}` },
      });
      sockets.push(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
    });

    it('rejects a wrong bearer token', async () => {
      await expectRejected(url(), { protocols: ['kimi-code.bearer.wrong'] });
    });

    it('rejects a connection with no token', async () => {
      await expectRejected(url());
    });
  });

  describe('/api/v1/debug/ws', () => {
    it('streams xstate inspection envelopes to an authorized client', async () => {
      const home = await mkdtemp(join(tmpdir(), 'kimi-kap-debug-ws-'));
      const server = await startServer({
        hostIdentity: TEST_HOST_IDENTITY,
        host: '127.0.0.1',
        port: 0,
        homeDir: home,
        logLevel: 'silent',
        debugEndpoints: true,
        authTokenService: fixedTokenAuth(),
        seeds: [[IModelCatalog, fakeModelCatalog()]],
      });
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/v1/debug/ws`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      sockets.push(ws);
      try {
        const envelope = await new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('no inspection envelope within timeout')),
            5000,
          );
          ws.on('message', (data) => {
            const frame = JSON.parse(rawToString(data)) as Record<string, unknown>;
            if (frame['eventType'] === 'debug.probe') {
              clearTimeout(timer);
              resolve(frame);
            }
          });
          ws.on('error', reject);
          ws.once('open', () => {
            const machine = setup({}).createMachine({
              id: 'debugWsProbe',
              initial: 'idle',
              states: { idle: { on: { 'debug.probe': 'done' } }, done: {} },
            });
            const actor = createActor(machine);
            actor.start();
            actor.send({ type: 'debug.probe' });
          });
        });
        expect(envelope['type']).toBe('@xstate.event');
        expect(envelope['logicId']).toBe('debugWsProbe');
        expect(typeof envelope['actorSessionId']).toBe('string');
        expect(typeof envelope['timestamp']).toBe('number');
      } finally {
        await server.close();
        await rm(home, { recursive: true, force: true });
      }
    });
  });

  it('rejects upgrades to a non-WS path', async () => {
    const badUrl = `${v1Url().replace('/api/v1/ws', '/api/v1/other')}`;
    await expectRejected(badUrl, { protocols: [`kimi-code.bearer.${token()}`] });
    const debugUrl = `${v1Url().replace('/api/v1/ws', '/api/v1/debug/ws')}`;
    await expectRejected(debugUrl, { protocols: [`kimi-code.bearer.${token()}`] });
  });
});

describe('WS upgrade auth failure limiter', () => {
  it('bans a source after repeated failed upgrades on a non-loopback bind', async () => {
    const home = await mkdtemp(join(tmpdir(), 'kimi-kap-ws-limit-'));
    const server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '0.0.0.0',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      insecureNoTls: true,
      authTokenService: fixedTokenAuth(),
    });
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        expect(await upgradeStatus(server.port, '/api/v1/ws', 'wrong')).toBe(401);
      }
      expect(await upgradeStatus(server.port, '/api/v1/ws', 'wrong')).toBe(429);
    } finally {
      await server.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
