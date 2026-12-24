import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { PassThrough } from 'node:stream';

import { readMcpLeftChildren, readMcpStarts } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { EnvironmentLease, EnvironmentStatus } from '#/environment/environment';
import { EnvironmentError, environmentIsReady } from '#/environment/environmentRegistry';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import {
  mergeStdioEnv,
  StdioMcpClient,
  type StdioMcpClientOptions,
} from '#/mcpCore/client-stdio';
import { McpClassifiedStartupError } from '#/mcpCore/client-shared';
import type { McpServerStdioConfig } from '#/mcpCore/config-schema';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { IHostProcess, IHostProcessService } from '#/os/interface/hostProcess';
import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';

import {
  crashAfterConnectServer,
  cwdStdioServer,
  hostPathClass,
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
      { capabilities: ['process'], pathClass: hostPathClass },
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
      pathClass: hostPathClass,
      status: options.status ?? 'ready',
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

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killStillRunning(pids: readonly number[]): void {
  for (const pid of pids.filter(isRunning)) process.kill(pid, 'SIGKILL');
}

function isPostCloseTransportError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes('Not connected') ||
    message.includes('Connection closed') ||
    message.includes('transport is not running')
  );
}

describe('StdioMcpClient', () => {
  it('rejects a removed executor value instead of silently running on local', async () => {
    const client = createClient({ transport: 'stdio', command: process.execPath, executor: 'kaos' });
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

  it.runIf(process.platform === 'win32')('starts the installed program, not one of the same name in the working directory', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-same-name-'));
    copyFileSync(join(process.env['SystemRoot']!, 'System32', 'hostname.exe'), join(cwd, 'node.exe'));
    const client = createClient({ transport: 'stdio', ...cwdStdioServer(), command: 'node', cwd });
    try {
      await client.connect();
      const result = await client.callTool('get_cwd', {});
      expect(realpathSync((result.content[0] as { type: 'text'; text: string }).text)).toBe(realpathSync(cwd));
    } finally {
      await client.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 15000);

  it.runIf(process.platform === 'win32')('starts the program that PATH finds inside the project first', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-project-program-'));
    const bin = join(cwd, '.pixi', 'envs', 'default');
    mkdirSync(bin, { recursive: true });
    copyFileSync(process.execPath, join(bin, 'node.exe'));
    copyFileSync(join(process.env['SystemRoot']!, 'System32', 'hostname.exe'), join(cwd, 'node.exe'));
    vi.stubEnv('PATH', [bin, process.env['PATH']].join(delimiter));
    const client = createClient({ transport: 'stdio', ...cwdStdioServer(), command: 'node', cwd });
    try {
      await client.connect();
      const result = await client.callTool('get_cwd', {});
      expect(realpathSync((result.content[0] as { type: 'text'; text: string }).text)).toBe(realpathSync(cwd));
    } finally {
      vi.unstubAllEnvs();
      await client.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 15000);

  it.runIf(process.platform === 'win32')('starts a server program that is only in its working directory', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'kimi-mcp-program-in-cwd-'));
    copyFileSync(process.execPath, join(cwd, 'acme-server.exe'));
    const client = createClient({ transport: 'stdio', ...cwdStdioServer(), command: 'acme-server', cwd });
    try {
      await client.connect();
      const result = await client.callTool('get_cwd', {});
      expect(realpathSync((result.content[0] as { type: 'text'; text: string }).text)).toBe(realpathSync(cwd));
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
      { config: { cwd: explicitCwd }, host: { homeDir: remoteHome, cwd: remoteCwd }, expected: explicitCwd },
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
        expect(harness.spawnCwds).toEqual([cases[index]!.expected]);
      }
    } finally {
      for (const harness of harnesses) await harness.client.close();
      await rm(base, { recursive: true, force: true });
    }
  }, 15000);

  it('lists the tools from every page', async () => {
    const client = createClient({ transport: 'stdio', ...mockStdioServer({ toolsPerPage: 1 }) });
    onTestFinished(() => client.close());
    await client.connect();
    expect((await client.listTools()).map((tool) => tool.name)).toEqual(['echo', 'boom', 'read_env', 'whoami']);
  });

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
    vi.stubEnv(parentOnly, 'from-parent');
    vi.stubEnv(shared, 'from-parent');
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
      await vi.waitFor(() => expect(evidence).toEqual(['hard']), { timeout: 5_000 });
      await vi.waitFor(() => expect(servers.filter(isRunning)).toEqual([]), { timeout: 8_000 });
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
      await vi.waitFor(() => expect(evidence).toEqual(['hard']), { timeout: 5_000 });
      children = await readMcpLeftChildren(childLog);
      expect(children).toHaveLength(1);
      await vi.waitFor(() => expect(children.filter(isRunning)).toEqual([]), { timeout: 8_000 });
    } finally {
      await client.close();
      killStillRunning(children);
      await rm(dir, { recursive: true, force: true });
    }
  }, 20000);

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

  function createTrackingClient(
    config: McpServerStdioConfig,
  ): { client: StdioMcpClient; tracked: Array<{ sessionId?: string; disposed: boolean }> } {
    const tracked: Array<{ sessionId?: string; disposed: boolean }> = [];
    const environment = Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        { capabilities: ['process'], pathClass: hostPathClass },
      ),
      { process: new HostProcessService() },
    );
    const track = <T extends { dispose(): void | Promise<void> }>(
      resource: T,
      sessionId?: string,
    ): T => {
      const entry = { sessionId, disposed: false };
      tracked.push(entry);
      return new Proxy(resource, {
        get: (target, property) => {
          if (property === 'dispose') {
            return () => {
              if (entry.disposed) return undefined;
              entry.disposed = true;
              return target.dispose();
            };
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
    await expect(client.connect()).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(McpClassifiedStartupError);
      expect((err as McpClassifiedStartupError).failureKind).toBe('config');
      return true;
    });
  });

  it('does not hang when the process outlives its closed stdout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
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
    try {
      let settled = false;
      const connecting = client.connect().finally(() => {
        settled = true;
      });
      const rejected = expect(connecting).rejects.toThrow(/Connection closed/);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
    } finally {
      await vi.runAllTimersAsync();
    }
  }, 10000);

  function stubServerProcess(): { readonly process: IHostProcess; readonly signals: (NodeJS.Signals | undefined)[] } {
    const signals: (NodeJS.Signals | undefined)[] = [];
    let exit!: (code: number) => void;
    const exited = new Promise<number>((resolve) => {
      exit = resolve;
    });
    return {
      signals,
      process: {
        _serviceBrand: undefined,
        pid: 4242,
        exitCode: null,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        wait: () => exited,
        kill: async (signal) => {
          signals.push(signal);
          exit(143);
        },
        dispose: () => {},
      },
    };
  }

  function gatedEnvironmentClient(spawn: IHostProcessService['spawn']): {
    readonly client: StdioMcpClient;
    readonly connectEnvironment: () => void;
    readonly leaseReleases: () => number;
  } {
    let connectEnvironment!: () => void;
    const connected = new Promise<void>((resolve) => {
      connectEnvironment = resolve;
    });
    let releases = 0;
    const environment = Object.assign(
      new FakeEnvironment({ environmentId: 'dev-box', generation: 'test' }, { capabilities: ['process'] }),
      { process: { _serviceBrand: undefined, spawn } satisfies IHostProcessService },
    );
    const lease = (): EnvironmentLease => ({
      environment,
      track: (resource) => resource,
      dispose: () => {
        releases += 1;
      },
    });
    const client = new StdioMcpClient(
      { transport: 'stdio', command: 'server', args: [] },
      {
        environmentResolver: {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: lease,
          acquireWhenReady: async () => {
            await connected;
            return lease();
          },
        },
        environmentId: 'dev-box',
      },
    );
    return { client, connectEnvironment, leaseReleases: () => releases };
  }

  it('starts no server when it is closed while its environment is still connecting', async () => {
    const spawns: string[] = [];
    const harness = gatedEnvironmentClient(async (command) => {
      spawns.push(command);
      return stubServerProcess().process;
    });
    const connecting = harness.client.connect();
    await harness.client.close();
    harness.connectEnvironment();

    await expect(connecting).rejects.toThrow();
    expect(spawns).toEqual([]);
    expect(harness.leaseReleases()).toBe(1);
  });

  it('stops the server it was starting when it is closed meanwhile', async () => {
    const server = stubServerProcess();
    let spawnStarted!: () => void;
    const spawning = new Promise<void>((resolve) => {
      spawnStarted = resolve;
    });
    let finishSpawn!: () => void;
    const harness = gatedEnvironmentClient(() => {
      spawnStarted();
      return new Promise((resolve) => {
        finishSpawn = () => resolve(server.process);
      });
    });
    harness.connectEnvironment();
    const connecting = harness.client.connect();
    await spawning;
    await harness.client.close();
    finishSpawn();

    await expect(connecting).rejects.toThrow();
    expect(server.signals).toEqual([undefined]);
    expect(harness.leaseReleases()).toBe(1);
  });

  interface WireRequest {
    readonly id?: number;
    readonly method: string;
  }

  function wiredStreamClient(options: Partial<StdioMcpClientOptions> = {}): {
    readonly client: StdioMcpClient;
    readonly stdout: PassThrough;
    readonly signals: (NodeJS.Signals | undefined)[];
    readonly spawned: Promise<void>;
    readonly nextRequest: () => Promise<WireRequest>;
  } {
    const server = stubServerProcess();
    const stdin = server.process.stdin as PassThrough;
    const stdout = server.process.stdout as PassThrough;
    let markSpawned!: () => void;
    const spawned = new Promise<void>((resolve) => {
      markSpawned = resolve;
    });
    let pending = '';
    const queue: WireRequest[] = [];
    const waiters: Array<(request: WireRequest) => void> = [];
    stdin.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      while (true) {
        const newline = pending.indexOf('\n');
        if (newline === -1) break;
        const request = JSON.parse(pending.slice(0, newline)) as WireRequest;
        pending = pending.slice(newline + 1);
        if (request.id === undefined) continue;
        const waiter = waiters.shift();
        if (waiter !== undefined) waiter(request);
        else queue.push(request);
      }
    });
    const environment = Object.assign(
      new FakeEnvironment({ environmentId: 'local', generation: 'test' }, { capabilities: ['process'] }),
      {
        process: {
          _serviceBrand: undefined,
          spawn: async () => {
            markSpawned();
            return server.process;
          },
        } satisfies IHostProcessService,
      },
    );
    const client = new StdioMcpClient(
      { transport: 'stdio', command: 'server', args: [] },
      {
        environmentResolver: {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => ({ environment, track: (resource) => resource, dispose: () => {} }),
          acquireWhenReady: async () => ({ environment, track: (resource) => resource, dispose: () => {} }),
        },
        environmentId: 'local',
        ...options,
      },
    );
    return {
      client,
      stdout,
      signals: server.signals,
      spawned,
      nextRequest: () => {
        const queued = queue.shift();
        if (queued !== undefined) return Promise.resolve(queued);
        return new Promise((resolve) => {
          waiters.push(resolve);
        });
      },
    };
  }

  async function connectWiredClient(harness: ReturnType<typeof wiredStreamClient>, eol = '\n'): Promise<void> {
    const connecting = harness.client.connect();
    const init = await harness.nextRequest();
    harness.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: init.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          serverInfo: { name: 'wire-stub', version: '1.0.0' },
        },
      })}${eol}`,
    );
    await connecting;
  }

  async function writeInPieces(stdout: PassThrough, bytes: Buffer, pieceBytes: number): Promise<void> {
    for (let offset = 0; offset < bytes.length; offset += pieceBytes) {
      stdout.write(bytes.subarray(offset, Math.min(bytes.length, offset + pieceBytes)));
      await Promise.resolve();
    }
  }

  it('enforces a 32 MiB default stdio message limit', () => {
    expect(StdioMcpClient.maxMessageBytes).toBe(32 * 1024 * 1024);
  });

  it('round-trips a multi-MiB UTF-8 result from a real stdio server', async () => {
    const client = createClient({ transport: 'stdio', ...mockStdioServer() });
    const text = '中文🚀'.repeat(512 * 1024);
    try {
      await client.connect();
      const result = await client.callTool('echo', { text });
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: 'text', text }]);
    } finally {
      await client.close();
    }
  }, 15000);

  it('parses CRLF and byte-split UTF-8 messages batched into one stdout write', async () => {
    const harness = wiredStreamClient();
    try {
      await connectWiredClient(harness, '\r\n');
      const calling = harness.client.callTool('echo', { text: '你好🚀' });
      const request = await harness.nextRequest();
      const batch = Buffer.from(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: '日志📦' } })}\r\n` +
          `${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: '已收到🚀中文' }] } })}\r\n`,
        'utf8',
      );
      await writeInPieces(harness.stdout, batch, 3);
      await expect(calling).resolves.toEqual({
        content: [{ type: 'text', text: '已收到🚀中文' }],
        isError: false,
      });
    } finally {
      await harness.client.close();
    }
  });

  it('disconnects and terminates a server that floods stdout without a newline after connect', async () => {
    const harness = wiredStreamClient({ maxMessageBytes: 64 * 1024 });
    const evidence: Array<{ kind: string; error?: string }> = [];
    harness.client.onSessionEvidence((e) => {
      evidence.push({ kind: e.kind, error: e.reason.error?.message });
    });
    try {
      await connectWiredClient(harness);
      const calling = harness.client.callTool('flood', {});
      const rejection = expect(calling).rejects.toThrow(/Connection closed/);
      await harness.nextRequest();
      harness.stdout.write(Buffer.alloc(256 * 1024, 'x'));
      await rejection;
      await vi.waitFor(() => expect(harness.signals.length).toBeGreaterThan(0));
      expect(evidence).toEqual([
        { kind: 'hard', error: 'MCP stdio message exceeds the 64 KiB limit' },
      ]);
    } finally {
      await harness.client.close();
    }
  });

  it('rejects an oversized newline-terminated frame after connect and closes the server', async () => {
    const harness = wiredStreamClient({ maxMessageBytes: 64 * 1024 });
    const evidence: Array<{ kind: string; error?: string }> = [];
    harness.client.onSessionEvidence((e) => {
      evidence.push({ kind: e.kind, error: e.reason.error?.message });
    });
    try {
      await connectWiredClient(harness);
      const calling = harness.client.callTool('oversized', {});
      const rejection = expect(calling).rejects.toThrow(/Connection closed/);
      await harness.nextRequest();
      harness.stdout.write(Buffer.concat([Buffer.alloc(128 * 1024, 'a'), Buffer.from('\n')]));
      await rejection;
      await vi.waitFor(() => expect(harness.signals.length).toBeGreaterThan(0));
      expect(evidence).toEqual([
        { kind: 'hard', error: 'MCP stdio message exceeds the 64 KiB limit' },
      ]);
    } finally {
      await harness.client.close();
    }
  });

  it('keeps off-heap buffering bounded when concurrent servers flood past the message limit', async () => {
    const harnesses = Array.from({ length: 5 }, () => wiredStreamClient({ maxMessageBytes: 64 * 1024 }));
    try {
      for (const harness of harnesses) await connectWiredClient(harness);
      const calls = harnesses.map((harness) => harness.client.callTool('flood', {}));
      const rejections = calls.map((call) => expect(call).rejects.toThrow(/Connection closed/));
      for (const harness of harnesses) await harness.nextRequest();
      const baselineArrayBuffers = process.memoryUsage().arrayBuffers;
      const sharedChunk = Buffer.alloc(64 * 1024, 'x');
      for (let round = 0; round < 128; round++) {
        for (const harness of harnesses) harness.stdout.write(sharedChunk);
      }
      await Promise.all(rejections);
      for (const harness of harnesses) {
        await vi.waitFor(() => expect(harness.signals.length).toBeGreaterThan(0));
      }
      expect(process.memoryUsage().arrayBuffers - baselineArrayBuffers).toBeLessThan(4 * 1024 * 1024);
    } finally {
      for (const harness of harnesses) await harness.client.close();
    }
  });

  it('classifies an oversized startup flood as a protocol failure and terminates the server', async () => {
    const harness = wiredStreamClient({ maxMessageBytes: 16 * 1024 });
    try {
      const connecting = harness.client.connect();
      const rejection = expect(connecting).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(McpClassifiedStartupError);
        expect((err as McpClassifiedStartupError).failureKind).toBe('protocol');
        expect((err as Error).message).toContain('MCP stdio message exceeds the 16 KiB limit');
        return true;
      });
      await harness.spawned;
      harness.stdout.write(Buffer.alloc(64 * 1024, 'x'));
      await rejection;
      await vi.waitFor(() => expect(harness.signals.length).toBeGreaterThan(0));
    } finally {
      await harness.client.close();
    }
  });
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
