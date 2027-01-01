import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';

import { ISessionIndex, type Scope } from '@moonshot-ai/agent-core-v2';
import { removeDirectory, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say } from '@moonshot-ai/testkit/model';
import { KapRest, KapSocket } from '@moonshot-ai/testkit/kap';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { WebSocketServer } from 'ws';

import { ErrorCode } from '../src/protocol/error-codes';
import { HostConnectError, SshKapBridge } from '../src/services/hosts/sshKapBridge';
import { StdioHostSession } from '../src/services/hosts/stdioHostSession';
import { type RunningServer, type ServerStartOptions, startServer } from '../src/start';
import { attachRpcStream } from '../src/transport/stdioRpc';
import { bearerToken } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

const liveEndpoints = vi.hoisted(() => new WeakMap<Scope, WebSocketServer>());

vi.mock('../src/transport/ws/v1/registerWsV1', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/transport/ws/v1/registerWsV1')>();
  return {
    ...original,
    registerWsV1: (...args: Parameters<typeof original.registerWsV1>) => {
      const endpoint = original.registerWsV1(...args);
      liveEndpoints.set(args[0], endpoint);
      return endpoint;
    },
  };
});

const PROXY = '/api/v1/hosts/dev/proxy';

const LOCAL_CONFIG = `[hosts.dev]
host = "dev"

[providers.gateway]
type = "openai"
base_url = "https://gateway.example.test/v1"
api_key = "sk-gateway"

[models."gateway/large"]
provider = "gateway"
model = "large"
max_context_size = 200000
`;

async function start(name: string, config: string | { reopen: string }, options: Partial<ServerStartOptions> = {}): Promise<{ home: string; server: RunningServer }> {
  const home = typeof config === 'string' ? await realpath(await mkdtemp(join(tmpdir(), `kimi-${name}-`))) : config.reopen;
  if (typeof config === 'string') await writeFile(join(home, 'config.toml'), config);
  const server = await startServer({
    hostIdentity: TEST_HOST_IDENTITY,
    host: '127.0.0.1',
    port: 0,
    homeDir: home,
    logLevel: 'silent',
    ...options,
  });
  onTestFinished(async () => {
    await server.close();
    if (typeof config === 'string') await removeDirectory(home);
  });
  return { home, server };
}

function clientOf(server: RunningServer) {
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    rest: new KapRest(origin, () => bearerToken(server)),
    async connect(path: string): Promise<KapSocket> {
      const socket = await KapSocket.connect(`${origin.replace('http', 'ws')}${path}`, bearerToken(server));
      onTestFinished(() => socket.close());
      return socket;
    },
  };
}

async function hostPair(config: string | { reopen: string } = '') {
  const local = await start('local', LOCAL_CONFIG);
  const remote = await start('remote', config, { managedBy: 'ensure-daemon', disableAuth: true });
  const [near, far] = duplexPair();
  attachRpcStream(far, { app: remote.server.app, wssV1: liveEndpoints.get(remote.server.core)! });
  const session = new StdioHostSession(near);
  const ssh = vi.spyOn(SshKapBridge.prototype, 'connect').mockResolvedValue(session);
  onTestFinished(() => {
    ssh.mockRestore();
    session.close();
  });
  return { ...clientOf(local.server), local, remote, session };
}

describe('a session on a remote host', () => {
  it('is created there, follows live there and leaves nothing on this computer', async () => {
    const { rest, connect, local, remote } = await hostPair();
    const created = await rest.raw(`${PROXY}/api/v1/sessions`, { body: { title: 'Remote work', metadata: { cwd: remote.home } } });
    expect(created.status).toBe(200);
    expect(created.headers.get('content-type')).toContain('application/json');
    const { data: session } = (await created.json()) as { data: { id: string } };
    expect(await rest.get(`${PROXY}/api/v1/sessions/${session.id}`)).toMatchObject({ title: 'Remote work', cwd: slashPathOf(remote.home) });
    await expect(rest.get(`/api/v1/sessions/${session.id}`)).rejects.toMatchObject({ code: ErrorCode.SESSION_NOT_FOUND });
    expect(await local.server.core.accessor.get(ISessionIndex).get(session.id)).toBeUndefined();

    const socket = await connect(`${PROXY}/api/v1/ws`);
    await socket.subscribe(session.id);
    await rest.post(`${PROXY}/api/v1/sessions/${session.id}/profile`, { title: 'Renamed there' });
    await socket.waitFor((frame) => frame.type === 'session' && (frame['session'] as { title?: string }).title === 'Renamed there');
    expect([...remote.server.connectionRegistry.values()].map((connection) => connection.subscriptionSessionIds)).toEqual([[session.id]]);
    expect(local.server.connectionRegistry.size()).toBe(0);

    await socket.command({ type: 'unsubscribe', session_id: session.id });
    expect([...remote.server.connectionRegistry.values()].map((connection) => connection.subscriptionSessionIds)).toEqual([[]]);
    await socket.close();
    await vi.waitFor(() => {
      expect(remote.server.connectionRegistry.size()).toBe(0);
    });
  });

  it('ends its live connection with the reason the remote gave', async () => {
    const { connect, remote, session } = await hostPair();
    const invalid = await connect(`${PROXY}/api/v1/ws`);
    invalid.send({ type: 'subscribe', session_id: 'session_1' });
    await expect(invalid.waitFor(() => false)).rejects.toThrow('code 1008, reason "invalid message"');

    const unknown = await connect(`${PROXY}/api/v1/no-such-stream`);
    await expect(unknown.waitFor(() => false)).rejects.toThrow('code 1008, reason "unknown ws route"');

    const open = await connect(`${PROXY}/api/v1/ws`);
    await vi.waitFor(() => {
      expect(remote.server.connectionRegistry.size()).toBe(1);
    });
    session.close();
    await expect(open.waitFor(() => false)).rejects.toThrow('code 1001, reason "host connection closed"');
    await vi.waitFor(() => {
      expect(remote.server.connectionRegistry.size()).toBe(0);
    });

    const late = await connect(`${PROXY}/api/v1/ws`);
    await expect(late.waitFor(() => false)).rejects.toThrow('code 1001, reason "host session is closed"');
  });

  it('can use the model providers copied from this computer', async () => {
    const { rest } = await hostPair();
    const remoteConfig = () => rest.get(`${PROXY}/api/v1/config`);
    expect(await remoteConfig()).not.toHaveProperty('providers.gateway');

    expect(await rest.post('/api/v1/hosts:copy-providers', { id: 'dev' })).toEqual({ providers: ['gateway'] });

    expect(await remoteConfig()).toHaveProperty('providers.gateway');
  });

  it('routes remote prompts to the right provider across projects and a restart', async () => {
    const gateway = createFakeModel();
    const other = createFakeModel();
    const targets = new Map([
      ['https://gateway.example.test/v1/chat/completions', gateway],
      ['https://other.example.test/v1/chat/completions', other],
    ]);
    for (const model of [gateway, other]) {
      model.lane('main').unscripted({ reply: say('Received') });
      onTestFinished(async () => {
        try { model.verify(); } finally { await model.close(); }
      });
    }
    const native = globalThis.fetch;
    const router = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return (targets.get(url)?.fetch ?? native)(input, init);
    });
    onTestFinished(() => { router.mockRestore(); });

    const { rest, remote } = await hostPair(`[prompt_prediction]
enabled = false
[providers.other]
type = "openai"
base_url = "https://other.example.test/v1"
api_key = "synthetic-other"
[models."other/large"]
provider = "other"
model = "large"
max_context_size = 200000
`);
    await rest.post('/api/v1/hosts:copy-providers', { id: 'dev' });

    const sessions = PROXY + '/api/v1/sessions';
    const create = async (prefix: string) => {
      const cwd = await mkdtemp(join(remote.home, prefix));
      const { id } = await rest.post<{ id: string }>(sessions, { cwd });
      return sessions + '/' + id;
    };
    const ask = async (client: KapRest, path: string, text: string, model?: string) => {
      await client.put(path + '/prompts/' + text, { content: [{ type: 'text', text }], model });
      expect(await client.post(path + ':wait', { timeout_ms: 5000 })).toMatchObject({
        timed_out: false, session: { last_turn_outcome: 'completed' },
      });
    };
    const first = await create('one-');
    await ask(rest, first, 'first-question');
    await ask(rest, await create('two-'), 'other-project', 'other/large');
    await remote.server.close();
    const reopened = await hostPair({ reopen: remote.home });
    await ask(reopened.rest, first, 'continue-here');

    const deliveries = (text: string) => [gateway, other].map(model =>
      model.requests('main').some(req => req.userTextsSinceReply.includes(text)),
    );
    expect(deliveries('first-question')).toEqual([true, false]);
    expect(deliveries('other-project')).toEqual([false, true]);
    expect(deliveries('continue-here')).toEqual([true, false]);
    const resumed = gateway.requests('main').find(req => req.userTextsSinceReply.includes('continue-here'));
    expect(resumed?.texts('user')).toContain('first-question');
    expect(resumed?.texts('user')).not.toContain('other-project');
  });
});

describe('a remote host that cannot be used', () => {
  it('answers requests, live connections and provider copies with the reason instead of hanging', async () => {
    const { server } = await start('local', LOCAL_CONFIG);
    const { rest, connect } = clientOf(server);
    const refused = 'ssh: connect to host dev port 22: Connection refused';
    const ssh = vi.spyOn(SshKapBridge.prototype, 'connect').mockRejectedValue(new HostConnectError('connection_refused', refused));
    onTestFinished(() => {
      ssh.mockRestore();
    });

    const proxied = await rest.raw(`${PROXY}/api/v1/sessions`);
    expect(proxied.status).toBe(502);
    expect(await proxied.json()).toMatchObject({ code: ErrorCode.ENVIRONMENT_UNAVAILABLE, msg: refused, data: null });
    await expect(connect(`${PROXY}/api/v1/ws`)).rejects.toThrow('HTTP 502');
    await expect(rest.post('/api/v1/hosts:copy-providers', { id: 'dev' })).rejects.toMatchObject({ code: ErrorCode.ENVIRONMENT_UNAVAILABLE, body: { msg: refused } });
    expect(await rest.post('/api/v1/hosts:connect', { id: 'dev' })).toMatchObject({ id: 'dev', status: 'disconnected', connect_error: refused, connect_failure: 'connection_refused' });

    ssh.mockClear();
    for (const action of ['connect', 'copy-providers']) {
      await expect(rest.post(`/api/v1/hosts:${action}`, { id: 'gone' }), action).rejects.toMatchObject({
        code: ErrorCode.ENVIRONMENT_NOT_FOUND,
        body: { msg: 'host "gone" is not configured' },
      });
    }
    const missing = await rest.raw('/api/v1/hosts/gone/proxy/api/v1/sessions');
    expect(missing.status).toBe(502);
    expect(await missing.json()).toMatchObject({ msg: 'host "gone" is not configured' });
    expect(ssh).not.toHaveBeenCalled();
  });

  it('reports a failed connection test with the version found on the host', async () => {
    const { server } = await start('local', '');
    const { rest } = clientOf(server);
    const probe = vi.spyOn(SshKapBridge.prototype, 'probe');
    onTestFinished(() => {
      probe.mockRestore();
    });

    probe.mockRejectedValueOnce(new HostConnectError('executor_outdated', 'run kimi upgrade there', '0.40.0'));
    expect(await rest.post('/api/v1/hosts:test', { host: 'dev' })).toEqual({
      connected: false,
      remote_version: '0.40.0',
      connect_error: 'run kimi upgrade there',
      connect_failure: 'executor_outdated',
    });
    probe.mockRejectedValueOnce(new Error('ssh is not installed'));
    expect(await rest.post('/api/v1/hosts:test', { host: 'dev' })).toEqual({
      connected: false,
      connect_error: 'ssh is not installed',
      connect_failure: 'unknown',
    });
  });
});

it('drops a WebSocket opened at an address the server does not serve', async () => {
  const { server } = await start('local', '');
  const { connect } = clientOf(server);
  await expect(connect('/api/v1/no-such-stream')).rejects.toThrow('socket hang up');
  expect(server.connectionRegistry.size()).toBe(0);
  await expect(connect('/api/v1/ws')).resolves.toMatchObject({ isClosed: false });
});
