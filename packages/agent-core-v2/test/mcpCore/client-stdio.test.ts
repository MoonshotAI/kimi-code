import { describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';

import { deserializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import { readMcpLeftChildren, readMcpStarts } from '@moonshot-ai/testkit/fixtures';
import { join } from 'pathe';

import type { EnvironmentResolver } from '#/app/environment/environment';
import type { EnvironmentLease, EnvironmentStatus } from '#/environment/environment';
import { EnvironmentError, environmentIsReady } from '#/environment/environmentRegistry';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { mergeStdioEnv, StdioMcpClient, type StdioMcpClientOptions } from '#/mcpCore/client-stdio';
import { StdioFrameBuffer } from '#/mcpCore/client-stdio';
import { BoundedTail } from '#/mcpCore/client-stdio';
import type { McpServerStdioConfig } from '#/mcpCore/config-schema';
import { HostProcessService } from '#/os/backends/host/hostProcessService';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { McpClassifiedStartupError } from '#/mcpCore/client-shared';
import { expectRejection } from '#test/helpers/assertions';
import { waitForAssertion } from '#test/helpers/waitFor';

import {
  crashAfterConnectServer,
  cwdStdioServer,
  mockStdioServer,
  stderrThenExitServer,
} from './stubs';

function createClient(
  config: McpServerStdioConfig,
  options: Partial<StdioMcpClientOptions> = {},
): StdioMcpClient {
  const environment = Object.assign(
    new FakeEnvironment(
      { environmentId: 'local', generation: 'test' },
      {
        capabilities: ['process'],
        pathClass: process.platform === 'win32' ? 'win32' : 'posix',
      },
    ),
    { process: new HostProcessService() },
  );
  return new StdioMcpClient(config, {
    environmentResolver: {
      _serviceBrand: undefined,
      inspect: () => environment,
      acquire: () => ({
        environment,
        track: (resource) => resource,
        dispose: () => {},
      }),
      acquireWhenReady: async () => ({
        environment,
        track: (resource) => resource,
        dispose: () => {},
      }),
    },
    environmentId: 'local',
    defaultCwd: process.cwd(),
    ...options,
  });
}

interface EnvironmentClientHarness {
  readonly client: StdioMcpClient;
  readonly calls: string[];
  readonly spawnEnvs: Array<Record<string, string> | undefined>;
  readonly spawnCwds: Array<string | undefined>;
}

function createEnvironmentClient(
  config: McpServerStdioConfig,
  options: {
    environmentId?: string;
    status?: EnvironmentStatus;
    host?: Partial<FakeEnvironment['host']>;
    defaultCwd?: string;
  } = {},
): EnvironmentClientHarness {
  const environmentId = options.environmentId ?? 'local';
  const calls: string[] = [];
  const spawnEnvs: Array<Record<string, string> | undefined> = [];
  const spawnCwds: Array<string | undefined> = [];
  const hostProcess = new HostProcessService();
  const recordingProcess: IHostProcessService = {
    _serviceBrand: undefined,
    spawn: (command, args, spawnOptions) => {
      spawnEnvs.push(spawnOptions?.env);
      spawnCwds.push(spawnOptions?.cwd);
      return hostProcess.spawn(command, args, spawnOptions);
    },
  };
  const environment = new FakeEnvironment(
    { environmentId, generation: 'test' },
    {
      capabilities: ['process'],
      status: options.status ?? 'ready',
      pathClass: process.platform === 'win32' ? 'win32' : 'posix',
      host: options.host ?? { homeDir: process.cwd() },
    },
  );
  const connect = async (): Promise<void> => {
    calls.push('connect');
    environment.setStatus('ready');
  };
  Object.assign(environment, {
    process: recordingProcess,
    connect,
  });
  const lease = (): EnvironmentLease => ({
    environment,
    track: (resource) => resource,
    dispose: () => {},
  });
  const unavailable = (): never => {
    throw new EnvironmentError('environment.unavailable', `environment is ${environment.status}`);
  };
  const environmentResolver: EnvironmentResolver = {
    _serviceBrand: undefined,
    inspect: () => {
      calls.push('inspect');
      return environment;
    },
    acquire: () => {
      calls.push('acquire');
      if (!environmentIsReady(environment)) unavailable();
      return lease();
    },
    acquireWhenReady: async () => {
      calls.push('acquireWhenReady');
      if (!environmentIsReady(environment)) await connect();
      if (!environmentIsReady(environment)) unavailable();
      return lease();
    },
  };
  const client = new StdioMcpClient(config, {
    environmentResolver,
    environmentId,
    defaultCwd: options.defaultCwd ?? process.cwd(),
  });
  return { client, calls, spawnEnvs, spawnCwds };
}

function isPostCloseTransportError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes('Not connected') ||
    message.includes('Connection closed') ||
    message.includes('transport is not running')
  );
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function killEventName(signal: NodeJS.Signals | undefined): string {
  return `kill:${signal ?? 'SIGTERM'}`;
}

function killStillRunning(pids: readonly number[]): void {
  for (const pid of pids.filter((candidate) => processIsRunning(candidate))) {
    process.kill(pid, 'SIGKILL');
  }
}

async function firstStartedPid(startLog: string): Promise<number> {
  const [started] = await readMcpStarts(startLog);
  if (started === undefined) throw new Error('expected the stdio server to start');
  return started.pid;
}

describe('StdioMcpClient', () => {
  it('rejects a removed executor value instead of silently running on local', async () => {
    const client = createClient({
      transport: 'stdio',
      command: process.execPath,
      executor: 'kaos',
    });
    await expect(client.connect()).rejects.toThrowError(
      expect.objectContaining({ code: 'not_implemented' }),
    );
  });

  it('accepts executor local for backward compatibility', async () => {
    const client = createClient({ transport: 'stdio', ...mockStdioServer(), executor: 'local' });
    try {
      await client.connect();
      const result = await client.callTool('echo', { text: 'hello' });
      expect(result.content).toEqual([{ type: 'text', text: 'hello' }]);
    } finally {
      await client.close();
    }
  }, 15000);

  it('sends only the configured env overlay to a non-local environment', async () => {
    const harness = createEnvironmentClient(
      {
        transport: 'stdio',
        ...mockStdioServer(),
        env: { KIMI_TEST_LITERAL: 'literal' },
      },
      { environmentId: 'dev-box' },
    );
    try {
      await harness.client.connect();
      expect(harness.spawnEnvs).toEqual([{ KIMI_TEST_LITERAL: 'literal' }]);
      const result = await harness.client.callTool('read_env', { name: 'KIMI_TEST_LITERAL' });
      expect(result.content).toEqual([{ type: 'text', text: 'literal' }]);
    } finally {
      await harness.client.close();
    }
  }, 15000);

  it('uses defaultCwd when config.cwd is omitted', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-default-cwd-'));
    const client = createClient(
      {
        transport: 'stdio',
        ...cwdStdioServer(),
      },
      { defaultCwd: cwd },
    );
    try {
      await client.connect();
      const result = await client.callTool('get_cwd', {});
      const text = (result.content[0] as { type: 'text'; text: string }).text;
      expect(realpathSync(text)).toBe(realpathSync(cwd));
    } finally {
      await client.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 15000);

  it('prefers explicit config.cwd over defaultCwd', async () => {
    const defaultCwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-default-cwd-'));
    const configuredCwd = join(defaultCwd, 'configured');
    mkdirSync(configuredCwd);
    const client = createClient(
      {
        transport: 'stdio',
        ...cwdStdioServer(),
        cwd: configuredCwd,
      },
      { defaultCwd },
    );
    try {
      await client.connect();
      const result = await client.callTool('get_cwd', {});
      const text = (result.content[0] as { type: 'text'; text: string }).text;
      expect(realpathSync(text)).toBe(realpathSync(configuredCwd));
    } finally {
      await client.close();
      await rm(defaultCwd, { recursive: true, force: true });
      await rm(configuredCwd, { recursive: true, force: true });
    }
  }, 15000);

  it('resolves relative config.cwd from defaultCwd', async () => {
    const defaultCwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-relative-cwd-'));
    const configuredCwd = join(defaultCwd, 'tools', 'mcp');
    mkdirSync(configuredCwd, { recursive: true });
    const client = createClient(
      {
        transport: 'stdio',
        ...cwdStdioServer(),
        cwd: 'tools/mcp',
      },
      { defaultCwd },
    );
    try {
      await client.connect();
      const result = await client.callTool('get_cwd', {});
      const text = (result.content[0] as { type: 'text'; text: string }).text;
      expect(realpathSync(text)).toBe(realpathSync(configuredCwd));
    } finally {
      await client.close();
      await rm(defaultCwd, { recursive: true, force: true });
    }
  }, 15000);

  it('allows explicit config.cwd outside defaultCwd', async () => {
    const defaultCwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-default-cwd-'));
    const outsideCwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-outside-cwd-'));
    const client = createClient(
      {
        transport: 'stdio',
        ...cwdStdioServer(),
        cwd: outsideCwd,
      },
      { defaultCwd },
    );
    try {
      await client.connect();
      const result = await client.callTool('get_cwd', {});
      const text = (result.content[0] as { type: 'text'; text: string }).text;
      expect(realpathSync(text)).toBe(realpathSync(outsideCwd));
    } finally {
      await client.close();
      await rm(defaultCwd, { recursive: true, force: true });
      await rm(outsideCwd, { recursive: true, force: true });
    }
  }, 15000);

  it('roots a remote server at the target environment cwd instead of defaultCwd', async () => {
    const base = mkdtempSync(join(tmpdir(), 'kimi-mcp-remote-cwd-'));
    const remoteCwd = join(base, 'target');
    const remoteHome = join(base, 'remote-home');
    const explicitCwd = join(base, 'explicit');
    const carrierCwd = join(base, 'carrier');
    mkdirSync(remoteCwd);
    mkdirSync(remoteHome);
    mkdirSync(explicitCwd);
    mkdirSync(carrierCwd);
    const cases = [
      { config: {}, host: { homeDir: remoteHome, cwd: remoteCwd }, expected: remoteCwd },
      { config: {}, host: { homeDir: remoteHome }, expected: remoteHome },
      {
        config: { cwd: explicitCwd },
        host: { homeDir: remoteHome, cwd: remoteCwd },
        expected: explicitCwd,
      },
    ];
    const harnesses = cases.map(({ config, host }) =>
      createEnvironmentClient(
        { transport: 'stdio', ...cwdStdioServer(), ...config },
        { environmentId: 'dev-box', host, defaultCwd: carrierCwd },
      ),
    );
    try {
      for (const [index, harness] of harnesses.entries()) {
        await harness.client.connect();
        const result = await harness.client.callTool('get_cwd', {});
        const text = (result.content[0] as { type: 'text'; text: string }).text;
        expect(realpathSync(text)).toBe(realpathSync(cases[index]!.expected));
        const expectedCwd = cases[index]!.expected.replaceAll('\\', '/');
        expect(harness.spawnCwds.map((cwd) => cwd?.replaceAll('\\', '/'))).toEqual([expectedCwd]);
      }
    } finally {
      for (const harness of harnesses) await harness.client.close();
      await rm(base, { recursive: true, force: true });
    }
  }, 15000);

  it('connects, lists tools, and round-trips a text result', async () => {
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer(),
    });
    try {
      await client.connect();
      const tools = await client.listTools();
      expect(tools.map((t) => t.name).toSorted()).toEqual(['boom', 'echo', 'read_env', 'whoami']);
      const echo = tools.find((t) => t.name === 'echo');
      expect(echo?.description).toBe('Echoes input text');
      expect(echo?.inputSchema).toMatchObject({ type: 'object' });

      const result = await client.callTool('echo', { text: 'hello mcp' });
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: 'text', text: 'hello mcp' }]);
    } finally {
      await client.close();
    }
  }, 15000);

  it('propagates server-reported isError', async () => {
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer(),
    });
    try {
      await client.connect();
      const result = await client.callTool('boom', {});
      expect(result.isError).toBe(true);
      expect(result.content[0]).toEqual({ type: 'text', text: 'boom!' });
    } finally {
      await client.close();
    }
  }, 15000);

  it('forwards configured env to the spawned server', async () => {
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer(),
      env: { KIMI_TEST_ENV: 'forwarded-value' },
    });
    try {
      await client.connect();
      const result = await client.callTool('read_env', { name: 'KIMI_TEST_ENV' });
      expect(result.content).toEqual([{ type: 'text', text: 'forwarded-value' }]);
    } finally {
      await client.close();
    }
  }, 15000);

  it('inherits parent process env so PATH/HOME survive; config.env overrides on conflict', async () => {
    const parentOnly = `KIMI_TEST_PARENT_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const shared = `KIMI_TEST_SHARED_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    process.env[parentOnly] = 'from-parent';
    process.env[shared] = 'from-parent';
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer(),
      env: { [shared]: 'from-config' },
    });
    try {
      await client.connect();
      const inherited = await client.callTool('read_env', { name: parentOnly });
      expect(inherited.content).toEqual([{ type: 'text', text: 'from-parent' }]);
      const overridden = await client.callTool('read_env', { name: shared });
      expect(overridden.content).toEqual([{ type: 'text', text: 'from-config' }]);
    } finally {
      delete process.env[parentOnly];
      delete process.env[shared];
      await client.close();
    }
  }, 15000);

  it('captures recent stderr into a snapshot the manager can attach to errors', async () => {
    const banner = `kimi-test-stderr-${Date.now()}`;
    const client = createClient({
      transport: 'stdio',
      ...stderrThenExitServer(banner),
    });
    try {
      await expect(client.connect()).rejects.toThrow();
      expect(client.stderrSnapshot()).toContain(banner);
    } finally {
      await client.close();
    }
  }, 15000);

  it('keeps the stderr buffer bounded so noisy servers cannot exhaust memory', async () => {
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer(),
    });
    try {
      await client.connect();
      expect(StdioMcpClient.stderrBufferCapacity).toBeLessThanOrEqual(16 * 1024);
      expect(StdioMcpClient.stderrBufferCapacity).toBeGreaterThanOrEqual(1024);
    } finally {
      await client.close();
    }
  }, 15000);

  it('notifies a session-evidence listener with hard evidence when the child exits after connect', async () => {
    const banner = `kimi-test-crash-${Date.now()}`;
    const signalDir = mkdtempSync(join(tmpdir(), 'kimi-mcp-exit-signal-'));
    const exitSignal = join(signalDir, 'exit');
    const client = createClient({
      transport: 'stdio',
      ...crashAfterConnectServer({ whenFile: exitSignal, stderr: banner }),
    });
    const closes: Array<{ kind?: string; stderr?: string; error?: string }> = [];
    client.onSessionEvidence((evidence) => {
      closes.push({
        kind: evidence.kind,
        stderr: evidence.reason.stderr,
        error: evidence.reason.error?.message,
      });
    });
    try {
      await client.connect();
      expect(closes).toEqual([]);
      writeFileSync(exitSignal, '');
      for (let i = 0; i < 100; i++) {
        if (closes.length > 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(closes).toHaveLength(1);
      expect(closes[0]?.kind).toBe('hard');
      expect(closes[0]?.stderr ?? '').toContain(banner);
    } finally {
      await client.close();
      await rm(signalDir, { recursive: true, force: true });
    }
  }, 15000);

  it('fails a pending connect promptly when the child exits without speaking MCP', async () => {
    const probeCwd = mkdtempSync(join(tmpdir(), 'kimi-stdio-probe-'));
    const client = createClient({
      transport: 'stdio',
      command: process.execPath,
      args: ['--version'],
      cwd: probeCwd,
      startupTimeoutMs: 10_000,
    });
    const startedAt = Date.now();
    let failure: unknown;
    try {
      await client.connect();
    } catch (error) {
      failure = error;
    } finally {
      await client.close();
      await rm(probeCwd, { recursive: true, force: true });
    }
    expect(failure).toBeDefined();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it('buffers an early close and replays it on listener registration', async () => {
    const banner = `kimi-test-early-${Date.now()}`;
    const client = createClient({
      transport: 'stdio',
      ...crashAfterConnectServer({ code: 0, stderr: banner }),
    });
    try {
      await client.connect();
      const reply = await client.callTool('exit_after_reply', {});
      expect(reply.isError).toBe(false);
      const exitDeadline = Date.now() + 5000;
      while (Date.now() < exitDeadline && !client.stderrSnapshot().includes(banner)) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(client.stderrSnapshot()).toContain(banner);

      const drainDeadline = Date.now() + 5000;
      let transportConfirmedDead = false;
      while (Date.now() < drainDeadline) {
        try {
          await client.callTool('echo', { text: 'probe' });
        } catch (error) {
          if (isPostCloseTransportError(error)) {
            transportConfirmedDead = true;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(transportConfirmedDead).toBe(true);

      let received: { kind?: string; stderr?: string } | undefined;
      let syncedOnRegister = false;
      client.onSessionEvidence((evidence) => {
        syncedOnRegister = true;
        received = { kind: evidence.kind, stderr: evidence.reason.stderr };
      });
      expect(syncedOnRegister).toBe(true);
      expect(received).toBeDefined();
      expect(received?.kind).toBe('hard');
    } finally {
      await client.close();
    }
  }, 15000);

  it('does not fire session evidence when the caller closes the client itself', async () => {
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer(),
    });
    const closes: number[] = [];
    client.onSessionEvidence(() => closes.push(Date.now()));
    await client.connect();
    await client.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(closes).toEqual([]);
  }, 15000);

  it('does not fire session evidence when tracked resources are disposed without closing the client', async () => {
    const { client, tracked } = createTrackingClient({
      transport: 'stdio',
      ...mockStdioServer(),
    });
    const closes: number[] = [];
    client.onSessionEvidence(() => closes.push(Date.now()));
    await client.connect();
    expect(tracked).toHaveLength(2);
    for (const entry of tracked.toReversed()) {
      await entry.dispose();
    }
    await new Promise((r) => setTimeout(r, 200));
    expect(closes).toEqual([]);
    await client.close();
  }, 15000);

  function createTrackingClient(config: McpServerStdioConfig): {
    client: StdioMcpClient;
    tracked: Array<{ sessionId?: string; disposed: boolean; dispose: () => Promise<void> | void }>;
  } {
    const tracked: Array<{
      sessionId?: string;
      disposed: boolean;
      dispose: () => Promise<void> | void;
    }> = [];
    const environment = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        {
          capabilities: ['process'],
          pathClass: process.platform === 'win32' ? 'win32' : 'posix',
        },
      ),
      { process: new HostProcessService() },
    );
    const track = <T extends { dispose(): void | Promise<void> }>(
      resource: T,
      sessionId?: string,
    ): T => {
      const entry: {
        sessionId?: string;
        disposed: boolean;
        dispose: () => Promise<void> | void;
      } = {
        sessionId,
        disposed: false,
        dispose: () => {
          if (entry.disposed) return undefined;
          entry.disposed = true;
          return resource.dispose();
        },
      };
      tracked.push(entry);
      return new Proxy(resource, {
        get: (target, property) => {
          if (property === 'dispose') {
            return entry.dispose;
          }
          return Reflect.get(target, property, target);
        },
      });
    };
    const client = new StdioMcpClient(config, {
      environmentResolver: {
        _serviceBrand: undefined,
        inspect: () => environment,
        acquire: () => ({ environment, track, dispose: () => {} }),
        acquireWhenReady: async () => ({ environment, track, dispose: () => {} }),
      },
      environmentId: 'local',
      defaultCwd: process.cwd(),
      sessionId: 's1',
    });
    return { client, tracked };
  }

  it('disposes tracked environment resources on close', async () => {
    const { client, tracked } = createTrackingClient({
      transport: 'stdio',
      ...mockStdioServer(),
    });
    await client.connect();
    expect(tracked).toHaveLength(2);
    expect(tracked.every((entry) => entry.sessionId === 's1')).toBe(true);

    await client.close();

    expect(tracked.every((entry) => entry.disposed)).toBe(true);
  }, 15000);

  it('classifies a process-level ENOENT during startup as a config error', async () => {
    const fakeProc: IHostProcess = {
      _serviceBrand: undefined,
      pid: 4242,
      exitCode: 1,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      wait: () => Promise.reject(Object.assign(new Error('spawn definitely-missing ENOENT'), { code: 'ENOENT' })),
      kill: async () => {},
      dispose: () => {},
    };
    const processService: IHostProcessService = {
      _serviceBrand: undefined,
      spawn: () => Promise.resolve(fakeProc),
    };
    const environment = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        { capabilities: ['process'] },
      ),
      { process: processService },
    );
    const client = new StdioMcpClient(
      { transport: 'stdio', command: 'definitely-missing', args: [] },
      {
        environmentResolver: {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => ({ environment, track: (resource) => resource, dispose: () => {} }),
          acquireWhenReady: async () => ({ environment, track: (resource) => resource, dispose: () => {} }),
        },
        environmentId: 'local',
        defaultCwd: process.cwd(),
      },
    );
    await expectRejection(client.connect(), (err: unknown) => {
      expect(err).toBeInstanceOf(McpClassifiedStartupError);
      expect((err as McpClassifiedStartupError).failureKind).toBe('config');
      return true;
    });
  });

  it('does not hang when the process outlives its closed stdout', async () => {
    const stdout = new PassThrough();
    stdout.end();
    const fakeProc: IHostProcess = {
      _serviceBrand: undefined,
      pid: 4242,
      exitCode: null,
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      wait: () => new Promise<number>(() => {}),
      kill: async () => {},
      dispose: () => {},
    };
    const processService: IHostProcessService = {
      _serviceBrand: undefined,
      spawn: () => Promise.resolve(fakeProc),
    };
    const environment = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        { capabilities: ['process'] },
      ),
      { process: processService },
    );
    const client = new StdioMcpClient(
      { transport: 'stdio', command: 'fake', args: [] },
      {
        environmentResolver: {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => ({ environment, track: (resource) => resource, dispose: () => {} }),
          acquireWhenReady: async () => ({ environment, track: (resource) => resource, dispose: () => {} }),
        },
        environmentId: 'local',
        defaultCwd: process.cwd(),
      },
    );
    await expect(client.connect()).rejects.toThrow(/Connection closed/);
  }, 10000);

  it('terminates a child that closes stdout but keeps running', async () => {
    const stdout = new PassThrough();
    stdout.end();
    const kills: Array<NodeJS.Signals | undefined> = [];
    const fakeProc: IHostProcess = {
      _serviceBrand: undefined,
      pid: 4243,
      exitCode: null,
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      wait: () => new Promise<number>(() => {}),
      kill: async (signal) => {
        kills.push(signal);
      },
      dispose: () => {},
    };
    const processService: IHostProcessService = {
      _serviceBrand: undefined,
      spawn: () => Promise.resolve(fakeProc),
    };
    const environment = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        { capabilities: ['process'] },
      ),
      { process: processService },
    );
    const client = new StdioMcpClient(
      { transport: 'stdio', command: 'fake', args: [] },
      {
        environmentResolver: {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => ({ environment, track: (resource) => resource, dispose: () => {} }),
          acquireWhenReady: async () => ({
            environment,
            track: (resource) => resource,
            dispose: () => {},
          }),
        },
        environmentId: 'local',
        defaultCwd: process.cwd(),
      },
    );

    await expect(client.connect()).rejects.toThrow(/Connection closed/);

    const firstKillDeadline = Date.now() + 3000;
    while (Date.now() < firstKillDeadline && kills.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(kills[0]).toBeUndefined();

    const sigkillDeadline = Date.now() + 8000;
    while (Date.now() < sigkillDeadline && !kills.includes('SIGKILL')) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(kills).toContain('SIGKILL');
  }, 20000);

  it('releases the environment lease only after a self-exited server is terminated', async () => {
    const events: string[] = [];
    let resolveWait: (code: number) => void = () => {};
    const waitPromise = new Promise<number>((resolve) => {
      resolveWait = resolve;
    });
    const stdout = new PassThrough();
    stdout.end();
    const fakeProc: IHostProcess = {
      _serviceBrand: undefined,
      pid: 4244,
      exitCode: null,
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      wait: () => waitPromise,
      kill: async (signal) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        events.push(killEventName(signal));
        resolveWait(0);
      },
      isProcessGroupAlive: () => false,
      dispose: () => {},
    };
    const processService: IHostProcessService = {
      _serviceBrand: undefined,
      spawn: () => Promise.resolve(fakeProc),
    };
    const environment = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        { capabilities: ['process'] },
      ),
      { process: processService },
    );
    const lease = () => ({
      environment,
      track: <T>(resource: T): T => resource,
      dispose: () => {
        events.push('lease');
      },
    });
    const client = new StdioMcpClient(
      { transport: 'stdio', command: 'fake', args: [] },
      {
        environmentResolver: {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => lease(),
          acquireWhenReady: () => Promise.resolve(lease()),
        },
        environmentId: 'local',
        defaultCwd: process.cwd(),
      },
    );

    await expectRejection(client.connect(), (error: unknown) => {
      expect(String(error)).toMatch(/Connection closed/);
      return true;
    });
    await waitForAssertion(
      () => {
        expect(events).toContain('kill:SIGTERM');
      },
      { timeout: 5_000 },
    );
    await client.close();
    expect(events.indexOf('lease')).toBeGreaterThan(events.indexOf('kill:SIGTERM'));
  }, 15000);

  it('closes a stdio server by ending its stdin before any forced kill', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-mcp-eof-'));
    const eofMarker = join(dir, 'eof');
    const exitMarker = join(dir, 'exit');
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer({ stdinEofMarker: eofMarker, sigtermMarker: exitMarker }),
    });
    try {
      await client.connect();
      await client.close();
      expect(existsSync(eofMarker)).toBe(true);
      expect(existsSync(exitMarker)).toBe(false);
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 15000);

  it('still terminates a stdio server that ignores stdin EOF', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-mcp-eof-ignore-'));
    const eofMarker = join(dir, 'eof');
    const startLog = join(dir, 'starts.jsonl');
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer({ stdinEofMarker: eofMarker, ignoreStdinEof: true, startLog }),
    });
    try {
      await client.connect();
      const pid = await firstStartedPid(startLog);
      expect(processIsRunning(pid)).toBe(true);

      await client.close();

      expect(existsSync(eofMarker)).toBe(true);
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && processIsRunning(pid)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(processIsRunning(pid)).toBe(false);
    } finally {
      await client.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 15000);

  it.skipIf(process.platform === 'win32')('terminates a server that closes its stdout but keeps running', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-mcp-closed-stdout-'));
    const startLog = join(dir, 'starts.jsonl');
    const closeSignal = join(dir, 'close');
    const client = createClient({
      transport: 'stdio',
      ...mockStdioServer({ startLog, closeStdoutAfterConnect: { whenFile: closeSignal } }),
    });
    const evidence: string[] = [];
    client.onSessionEvidence((reported) => {
      evidence.push(reported.kind);
    });
    let servers: readonly number[] = [];
    try {
      await client.connect();
      servers = (await readMcpStarts(startLog)).map((start) => start.pid);
      expect(servers).toHaveLength(1);
      writeFileSync(closeSignal, '');
      await waitForAssertion(
        () => {
          expect(evidence).toEqual(['hard']);
        },
        { timeout: 5_000 },
      );
      await waitForAssertion(
        () => {
          expect(servers.filter((pid) => processIsRunning(pid))).toEqual([]);
        },
        { timeout: 8_000 },
      );
    } finally {
      await client.close();
      killStillRunning(servers);
      await rm(dir, { recursive: true, force: true });
    }
  }, 20000);

  it.skipIf(process.platform === 'win32')('terminates the processes a server leaves in its group when it exits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-mcp-left-child-'));
    const exitSignal = join(dir, 'exit');
    const childLog = join(dir, 'children.jsonl');
    const client = createClient({
      transport: 'stdio',
      ...crashAfterConnectServer({ whenFile: exitSignal, leaveChildLog: childLog }),
    });
    const evidence: string[] = [];
    client.onSessionEvidence((reported) => {
      evidence.push(reported.kind);
    });
    let children: readonly number[] = [];
    try {
      await client.connect();
      writeFileSync(exitSignal, '');
      await waitForAssertion(
        () => {
          expect(evidence).toEqual(['hard']);
        },
        { timeout: 5_000 },
      );
      children = await readMcpLeftChildren(childLog);
      expect(children).toHaveLength(1);
      await waitForAssertion(
        () => {
          expect(children.filter((pid) => processIsRunning(pid))).toEqual([]);
        },
        { timeout: 8_000 },
      );
    } finally {
      await client.close();
      killStillRunning(children);
      await rm(dir, { recursive: true, force: true });
    }
  }, 20000);
});

describe('mergeStdioEnv', () => {
  it('enables NODE_USE_ENV_PROXY for a proxy set only in the server config.env', () => {
    const merged = mergeStdioEnv({ HTTP_PROXY: 'http://corp:3128' }, { PATH: '/usr/bin' });
    expect(merged['HTTP_PROXY']).toBe('http://corp:3128');
    expect(merged['NODE_USE_ENV_PROXY']).toBe('1');
    expect(merged['NO_PROXY']).toBe('localhost,127.0.0.1,::1,[::1]');
    expect(merged['PATH']).toBe('/usr/bin');
  });

  it('does not inject NODE_USE_ENV_PROXY when no proxy is configured', () => {
    const merged = mergeStdioEnv(undefined, { PATH: '/usr/bin' });
    expect(merged['NODE_USE_ENV_PROXY']).toBeUndefined();
    expect(merged['PATH']).toBe('/usr/bin');
  });

  it('lets config.env override the parent env', () => {
    const merged = mergeStdioEnv({ FOO: 'override' }, { FOO: 'parent', PATH: '/x' });
    expect(merged['FOO']).toBe('override');
  });

  it('does not depend on a filesystem cwd fixture for env merging', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-mcp-env-'));
    await rm(dir, { recursive: true, force: true });
    expect(mergeStdioEnv(undefined, { PATH: dir })['PATH']).toBe(dir);
  });
});

describe('StdioFrameBuffer', () => {
  const frameOf = (payload: unknown): Buffer => Buffer.from(`${JSON.stringify(payload)}\n`);

  function splitInto(buffer: Buffer, chunkCount: number): Buffer[] {
    const size = Math.ceil(buffer.length / chunkCount);
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < buffer.length; offset += size) {
      chunks.push(buffer.subarray(offset, Math.min(offset + size, buffer.length)));
    }
    return chunks;
  }

  it('parses one large frame split across many small chunks', () => {
    const payload = { jsonrpc: '2.0' as const, id: 1, result: { text: 'x'.repeat(1024 * 1024) } };
    const frame = frameOf(payload);
    const split = splitInto(frame, 4096);
    const lines: string[] = [];
    const buffer = new StdioFrameBuffer();
    for (const chunk of split) {
      buffer.append(chunk);
      const line = buffer.readLine();
      if (line !== null) lines.push(line);
    }
    expect(lines).toHaveLength(1);
    expect(deserializeMessage(lines[0]!)).toEqual(payload);
  });

  it('parses two frames delivered in a single chunk', () => {
    const first = { jsonrpc: '2.0', id: 1, result: {} };
    const second = { jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } };
    const buffer = new StdioFrameBuffer();
    buffer.append(Buffer.concat([frameOf(first), frameOf(second)]));
    expect(buffer.readLine()).toBe(JSON.stringify(first));
    expect(buffer.readLine()).toBe(JSON.stringify(second));
    expect(buffer.readLine()).toBeNull();
  });

  it('keeps a frame that arrived in the same chunk as its predecessor', () => {
    const buffer = new StdioFrameBuffer();
    buffer.append(
      Buffer.from('{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":'),
    );
    expect(buffer.readLine()).toBe('{"jsonrpc":"2.0","method":"notifications/initialized"}');
    expect(buffer.readLine()).toBeNull();
    buffer.append(Buffer.from('"2.0","id":7,"result":{"ok":true}}\n'));
    expect(JSON.parse(buffer.readLine()!)).toEqual({ jsonrpc: '2.0', id: 7, result: { ok: true } });
    expect(buffer.readLine()).toBeNull();
  });

  it('strips a CRLF terminator like the SDK read buffer', () => {
    const buffer = new StdioFrameBuffer();
    buffer.append(Buffer.from('{"jsonrpc":"2.0","id":1,"result":{}}\r\n'));
    expect(buffer.readLine()).toBe('{"jsonrpc":"2.0","id":1,"result":{}}');
  });
});

describe('BoundedTail', () => {
  it('keeps small chunks untouched until the capacity is exceeded', () => {
    const tail = new BoundedTail(1024);
    tail.push('hello');
    expect(tail.snapshot()).toBe('hello');
  });

  it('keeps the last capacity bytes of a single overflowing chunk', () => {
    const tail = new BoundedTail(1024);
    tail.push('a'.repeat(2048));
    expect(tail.snapshot()).toBe('a'.repeat(1024));
  });

  it('keeps the tail across multiple pushes that overflow together', () => {
    const tail = new BoundedTail(1024);
    tail.push('x'.repeat(600));
    tail.push('y'.repeat(600));
    const snapshot = tail.snapshot();
    expect(snapshot.endsWith('y'.repeat(600))).toBe(true);
    expect(Buffer.byteLength(snapshot)).toBeLessThanOrEqual(1024);
  });

  it('does not split a surrogate pair at the cut boundary', () => {
    const tail = new BoundedTail(1024);
    tail.push('a'.repeat(1023) + '😀');
    const snapshot = tail.snapshot();
    expect(snapshot.endsWith('😀')).toBe(true);
    expect(Buffer.byteLength(snapshot)).toBeLessThanOrEqual(1024 + 4);
  });
});
