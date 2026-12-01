import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Command } from 'commander';

import { registerSuperAgentCommand } from '#/cli/sub/superagent';
import {
  SuperAgentApiError,
  createSuperAgentApi,
  listSuperAgentServers,
  probeSuperAgentServer,
  reachableOrigin,
  type SuperAgentServer,
  type SuperAgentStatus,
} from '#/cli/sub/superagent/client';
import {
  applySuperAgentServerEnv,
  handleLogs,
  handleStart,
  handleStatus,
  handleStop,
  type SuperAgentCommandDeps,
} from '#/cli/sub/superagent/command';
import {
  DaemonStartTimeoutError,
  daemonWebArgs,
  readLogTail,
  waitForSuperAgent,
  type DaemonRecord,
  type DaemonRuntime,
} from '#/cli/sub/superagent/daemon';
import { parseServerOptions } from '#/cli/sub/web/shared';
import { t } from '#/i18n';
import { createSuperAgentClient } from '#/tui/commands/superagent';

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

const STATUS: SuperAgentStatus = {
  workspace_id: 'ws-1',
  started: true,
  paused: false,
  policy_version: '1',
  accept_mode: 'observe',
  setup: { ready: true, problems: [] },
  tickets: { open: 2, ended: 1, attention: 1, review: 0, working: 1, idle: 0 },
  evaluations: 3,
  effects: 4,
  sources: 5,
  health: { ok: true, errors: 0 },
  last_event_seq: 7,
  updated_at: 1_700_000_000_000,
};

function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: 'success', data, request_id: 'test' });
}

function fail(code: number, msg: string): Response {
  return Response.json({ code, msg, data: null, request_id: 'test' });
}

interface FakeServer {
  readonly origin: string;
  readonly requests: { method: string; path: string; auth: string | null }[];
}

function fakeServer(
  handler: (request: Request, path: string) => Response | Promise<Response>,
): FakeServer {
  const requests: { method: string; path: string; auth: string | null }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        auth: request.headers.get('authorization'),
      });
      return handler(request, new URL(request.url).pathname);
    },
  });
  cleanups.push(() => {
    void server.stop(true);
  });
  return { origin: `http://127.0.0.1:${server.port}`, requests };
}

function statusHandler(request: Request, path: string): Response {
  if (path === '/api/v1/superagent/status') return ok(STATUS);
  if (path === '/api/v1/superagent/pause') return ok({ paused: true });
  if (path === '/api/v1/shutdown') return ok({ ok: true });
  return fail(404, `${request.method} ${path}`);
}

function setupWaitingHandler(request: Request, path: string): Response {
  if (path === '/api/v1/superagent/status') {
    return ok({
      ...STATUS,
      setup: {
        ready: false,
        problems: [
          {
            code: 'empty_allowlist',
            detail: 'No source has an allowed sender',
            setting: 'superagent.allowed',
          },
        ],
      },
    });
  }
  return fail(404, `${request.method} ${path}`);
}

function serverEntry(origin: string, pid = 4242): SuperAgentServer {
  return {
    pid,
    host: '127.0.0.1',
    port: Number(new URL(origin).port),
    origin,
    startedAt: 1,
  };
}

function makeDeps(overrides: Partial<SuperAgentCommandDeps> = {}): {
  deps: SuperAgentCommandDeps;
  out: () => string;
  err: () => string;
} {
  const io = { out: '', err: '' };
  const deps: SuperAgentCommandDeps = {
    homeDir: '/tmp/kimi-superagent-test-home',
    cwd: '/tmp/kimi-superagent-test-cwd',
    env: {},
    stdout: {
      write(chunk: string | Uint8Array) {
        io.out += String(chunk);
        return true;
      },
    },
    stderr: {
      write(chunk: string | Uint8Array) {
        io.err += String(chunk);
        return true;
      },
    },
    listServers: async () => [],
    resolveToken: () => 'secret-token',
    tryResolveToken: () => 'secret-token',
    connect: createSuperAgentApi,
    startForeground: async () => {},
    daemon: fakeDaemon().runtime,
    sleep: async () => {},
    pidAlive: () => false,
    signalPid: () => true,
    pollIntervalMs: 1,
    startTimeoutMs: 200,
    stopTimeoutMs: 50,
    ...overrides,
  };
  return { deps, out: () => io.out, err: () => io.err };
}

function fakeDaemon(log: string | null = 'daemon booted'): {
  runtime: DaemonRuntime;
  records: DaemonRecord[];
  state: { spawnPid: number | undefined; spawnCalls: number };
} {
  const records: DaemonRecord[] = [];
  const state: { spawnPid: number | undefined; spawnCalls: number } = {
    spawnPid: 4242,
    spawnCalls: 0,
  };
  const runtime: DaemonRuntime = {
    logPath: '/tmp/kimi-superagent/daemon.log',
    spawn() {
      state.spawnCalls += 1;
      return state.spawnPid;
    },
    readRecord: async () => records.at(-1),
    writeRecord: async (record) => {
      records.push(record);
    },
    clearRecord: async () => {
      records.length = 0;
    },
    tailLog: async () => (log === null ? undefined : log),
    lock: async () => async () => {},
  };
  return { runtime, records, state };
}

describe('kimi superagent registration', () => {
  it('registers start/status/stop/host/logs with their options', () => {
    const program = new Command('kimi').exitOverride();
    registerSuperAgentCommand(program);

    const superagent = program.commands.find((command) => command.name() === 'superagent');
    expect(superagent).toBeDefined();
    expect(superagent?.commands.map((command) => command.name()).toSorted()).toEqual([
      'host',
      'logs',
      'start',
      'status',
      'stop',
    ]);

    const start = superagent?.commands.find((command) => command.name() === 'start');
    const startOptions = start?.options.map((option) => option.long) ?? [];
    expect(startOptions).toContain('--daemon');
    expect(startOptions).toContain('--port');

    const stop = superagent?.commands.find((command) => command.name() === 'stop');
    expect(stop?.options.map((option) => option.long)).toContain('--server');

    const host = superagent?.commands.find((command) => command.name() === 'host');
    expect(host?.options.map((option) => option.long)).toContain('--stdio');

    const logs = superagent?.commands.find((command) => command.name() === 'logs');
    expect(logs?.options.map((option) => option.long)).toContain('--lines');
  });

  it('rejects a --lines that is not a plain decimal integer', async () => {
    const program = new Command('kimi').exitOverride();
    registerSuperAgentCommand(program);
    const errors: string[] = [];
    const spy = spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      errors.push(String(chunk));
      return true;
    });
    const previousExitCode = process.exitCode;
    try {
      await program.parseAsync(['node', 'kimi', 'superagent', 'logs', '--lines', '20x']);
      expect(errors.join('')).toContain(t('cli.superagent.linesInvalid', { value: '20x' }));
      expect(process.exitCode).toBe(1);
    } finally {
      spy.mockRestore();
      process.exitCode = previousExitCode;
    }
  });

  it('prints usage and examples in --help', async () => {
    const program = new Command('kimi').exitOverride();
    registerSuperAgentCommand(program);
    let out = '';
    program.configureOutput({
      writeOut: (text: string) => {
        out += text;
      },
      writeErr: () => {},
    });

    await program.parseAsync(['node', 'kimi', 'superagent', '--help']).catch(() => {});
    const flat = out.replaceAll(/\s+/g, ' ');
    expect(flat).toContain(t('cli.commandDescriptions.superagent'));
    expect(flat).toContain(t('cli.commandDescriptions.superagentStart'));
    expect(flat).toContain(t('cli.superagent.examples').replaceAll(/\s+/g, ' ').slice(0, 60));
  });
});

describe('superagent status command', () => {
  it('exits 3 and lists what setup is missing', async () => {
    const server = fakeServer(setupWaitingHandler);
    const { deps, out } = makeDeps({
      listServers: async () => [serverEntry(server.origin)],
    });

    expect(await handleStatus(deps)).toBe(3);
    expect(out()).toContain(t('cli.superagent.statusSetupWaiting', { count: '1' }));
    expect(out()).toContain(
      t('cli.superagent.statusSetupProblem', {
        code: 'empty_allowlist',
        detail: 'No source has an allowed sender',
        setting: 'superagent.allowed',
      }),
    );
  });

  it('prints the runtime status of the live server', async () => {
    const server = fakeServer(statusHandler);
    const { deps, out, err } = makeDeps({
      listServers: async () => [serverEntry(server.origin)],
    });

    expect(await handleStatus(deps)).toBe(0);
    expect(err()).toBe('');
    expect(out()).toContain(
      t('cli.superagent.statusEndpoint', { origin: server.origin, pid: 4242 }),
    );
    expect(out()).toContain(t('tui.superagent.statusWorkspace', { workspace: 'ws-1' }));
    expect(out()).toContain(t('cli.superagent.statusRuntimeStarted'));
    expect(out()).toContain(
      t('tui.superagent.statusState', { state: t('tui.superagent.stateRunning') }),
    );
    expect(out()).toContain(t('tui.superagent.statusAcceptMode', { mode: 'observe' }));
    expect(out()).toContain(
      t('cli.superagent.statusCounts', {
        open: 2,
        idle: 0,
        working: 1,
        review: 0,
        attention: 1,
        ended: 1,
      }),
    );
    expect(out()).toContain(
      t('cli.superagent.statusPolicy', {
        version: '1',
        evaluations: 3,
        effects: 4,
        sources: 5,
      }),
    );
    expect(out()).toContain(
      t('cli.superagent.statusUpdated', {
        seq: 7,
        time: new Date(STATUS.updated_at).toISOString(),
      }),
    );
    expect(server.requests.map((request) => request.path)).toEqual([
      '/api/v1/superagent/status',
      '/api/v1/superagent/status',
    ]);
    expect(server.requests[0]?.auth).toBe('Bearer secret-token');
  });

  it('fails with a clear message when no server is running', async () => {
    const { deps, out, err } = makeDeps();
    expect(await handleStatus(deps)).toBe(1);
    expect(out()).toBe('');
    expect(err()).toContain(t('tui.superagent.noServer'));
  });

  it('fails when the server token is missing', async () => {
    const server = fakeServer(statusHandler);
    const { deps, err } = makeDeps({
      listServers: async () => [serverEntry(server.origin)],
      resolveToken: () => {
        throw new Error(t('tui.superagent.noToken'));
      },
    });

    expect(await handleStatus(deps)).toBe(1);
    expect(err()).toContain(t('tui.superagent.noToken'));
  });

  it('explains an unavailable runtime and how to enable it', async () => {
    const server = fakeServer(() => fail(40423, 'superagent is not enabled'));
    const { deps, err } = makeDeps({
      listServers: async () => [serverEntry(server.origin)],
    });

    expect(await handleStatus(deps)).toBe(1);
    expect(err()).toContain(
      t('tui.superagent.apiError', {
        code: 40423,
        message: 'superagent is not enabled',
      }),
    );
    expect(err()).toContain(t('tui.superagent.startHint'));
  });
});

describe('superagent stop command', () => {
  it('pauses the runtime without touching the server', async () => {
    const server = fakeServer(statusHandler);
    const { deps, out } = makeDeps({
      listServers: async () => [serverEntry(server.origin)],
    });

    expect(await handleStop({ server: false }, deps)).toBe(0);
    expect(out()).toContain(t('tui.superagent.paused'));
    expect(server.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'GET /api/v1/superagent/status',
      'POST /api/v1/superagent/pause',
    ]);
  });

  it('stops the detached server it started when --server is given', async () => {
    const server = fakeServer(statusHandler);
    const daemon = fakeDaemon();
    daemon.records.push({ pid: 4242, origin: server.origin, startedAt: 1 });
    const { deps, out } = makeDeps({
      daemon: daemon.runtime,
      listServers: async () => [serverEntry(server.origin)],
      pidAlive: () => !server.requests.some((request) => request.path === '/api/v1/shutdown'),
    });

    expect(await handleStop({ server: true }, deps)).toBe(0);
    expect(server.requests.map((request) => request.path)).toContain('/api/v1/shutdown');
    expect(out()).toContain(t('cli.superagent.serverStopped', { pid: 4242 }));
    expect(daemon.records).toEqual([]);
  });

  it('leaves a server it did not start running', async () => {
    const server = fakeServer(statusHandler);
    const { deps, out } = makeDeps({
      listServers: async () => [serverEntry(server.origin)],
      pidAlive: () => true,
    });

    expect(await handleStop({ server: true }, deps)).toBe(0);
    expect(out()).toContain(t('cli.superagent.serverNotManaged'));
    expect(server.requests.map((request) => request.path)).not.toContain('/api/v1/shutdown');
  });

  it('ignores a pid file that names another server', async () => {
    const server = fakeServer(statusHandler);
    const daemon = fakeDaemon();
    daemon.records.push({ pid: 1, origin: server.origin, startedAt: 1 });
    const { deps, out } = makeDeps({
      daemon: daemon.runtime,
      listServers: async () => [serverEntry(server.origin)],
      pidAlive: () => true,
    });

    expect(await handleStop({ server: true }, deps)).toBe(0);
    expect(out()).toContain(t('cli.superagent.serverNotManaged'));
    expect(server.requests.map((request) => request.path)).not.toContain('/api/v1/shutdown');
  });

  it('reports a detached server that does not exit, after falling back to SIGTERM', async () => {
    const server = fakeServer(statusHandler);
    const daemon = fakeDaemon();
    daemon.records.push({ pid: 4242, origin: server.origin, startedAt: 1 });
    const signals: { pid: number; signal: NodeJS.Signals }[] = [];
    const { deps, err } = makeDeps({
      daemon: daemon.runtime,
      listServers: async () => [serverEntry(server.origin)],
      pidAlive: () => true,
      signalPid: (pid, signal) => {
        signals.push({ pid, signal });
        return true;
      },
      stopTimeoutMs: 0,
    });

    expect(await handleStop({ server: true }, deps)).toBe(1);
    expect(signals).toEqual([{ pid: 4242, signal: 'SIGTERM' }]);
    expect(err()).toContain(t('cli.superagent.serverStopTimeout', { pid: 4242 }));
    expect(daemon.records.length).toBe(1);
  });

  it('fails when no server is running', async () => {
    const { deps, err } = makeDeps();
    expect(await handleStop({ server: false }, deps)).toBe(1);
    expect(err()).toContain(t('tui.superagent.noServer'));
  });
});

describe('superagent start command', () => {
  it('reports the status of an already running server instead of starting one', async () => {
    const server = fakeServer(statusHandler);
    const daemon = fakeDaemon();
    let foregroundCalls = 0;
    const { deps, out } = makeDeps({
      daemon: daemon.runtime,
      listServers: async () => [serverEntry(server.origin)],
      startForeground: async () => {
        foregroundCalls += 1;
      },
    });

    expect(await handleStart({ daemon: false, port: 58627 }, deps)).toBe(0);
    expect(out()).toContain(t('tui.superagent.alreadyRunning', { origin: server.origin }));
    expect(out()).toContain(t('tui.superagent.statusWorkspace', { workspace: 'ws-1' }));
    expect(daemon.state.spawnCalls).toBe(0);
    expect(foregroundCalls).toBe(0);
  });

  it('runs the server in the foreground with the requested port', async () => {
    const ports: number[] = [];
    const { deps, out } = makeDeps({
      startForeground: async (port) => {
        ports.push(port);
      },
    });

    expect(await handleStart({ daemon: false, port: 59000 }, deps)).toBe(0);
    expect(ports).toEqual([59000]);
    expect(out()).toContain(t('tui.superagent.startTitle'));
  });

  it('spawns a detached daemon, polls it, and prints its status', async () => {
    const server = fakeServer(statusHandler);
    const daemon = fakeDaemon('server booting\n');
    let listCalls = 0;
    const { deps, out } = makeDeps({
      daemon: daemon.runtime,
      listServers: async () => {
        listCalls += 1;
        return listCalls <= 2 ? [] : [serverEntry(server.origin)];
      },
    });

    expect(await handleStart({ daemon: true, port: 58627 }, deps)).toBe(0);
    expect(out()).toContain(
      t('cli.superagent.daemonStarted', { pid: 4242, origin: server.origin }),
    );
    expect(out()).toContain(t('cli.superagent.daemonLog', { path: daemon.runtime.logPath }));
    expect(out()).toContain(t('tui.superagent.statusWorkspace', { workspace: 'ws-1' }));
    expect(daemon.records).toHaveLength(2);
    expect(daemon.records.at(-1)).toMatchObject({ pid: 4242, origin: server.origin });
  });

  it('fails when the daemon cannot be spawned', async () => {
    const daemon = fakeDaemon();
    daemon.state.spawnPid = undefined;
    const { deps, err } = makeDeps({ daemon: daemon.runtime });

    expect(await handleStart({ daemon: true, port: 58627 }, deps)).toBe(1);
    expect(err()).toContain(t('cli.ensureDaemon.spawnFailed', { path: daemon.runtime.logPath }));
  });

  it('fails with the log tail when the runtime never starts', async () => {
    const daemon = fakeDaemon('error: superagent failed to start\n');
    const { deps, err } = makeDeps({
      daemon: daemon.runtime,
      startTimeoutMs: 0,
    });

    expect(await handleStart({ daemon: true, port: 58627 }, deps)).toBe(1);
    expect(err()).toContain(t('cli.ensureDaemon.startTimeout', { path: daemon.runtime.logPath }));
    expect(err()).toContain(t('cli.superagent.daemonLogTail', { count: 20 }));
    expect(err()).toContain('error: superagent failed to start');
  });
});

describe('superagent logs command', () => {
  it('prints the requested number of trailing lines', async () => {
    const daemon = fakeDaemon();
    const { deps, out } = makeDeps({ daemon: daemon.runtime });

    expect(await handleLogs({ lines: 20 }, deps)).toBe(0);
    expect(out()).toBe('daemon booted\n');
  });

  it('fails when the daemon log does not exist', async () => {
    const daemon = fakeDaemon(null);
    const { deps, out, err } = makeDeps({ daemon: daemon.runtime });

    expect(await handleLogs({ lines: 20 }, deps)).toBe(1);
    expect(out()).toBe('');
    expect(err()).toContain(t('cli.superagent.logsMissing', { path: daemon.runtime.logPath }));
  });
});

describe('superagent daemon internals', () => {
  it('picks the live server out of the instance registry', async () => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-superagent-home-'));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, 'server', 'instances'), { recursive: true });
    writeFileSync(
      join(home, 'server', 'instances', '01JTEST0000000000000000000.json'),
      JSON.stringify({
        server_id: '01JTEST0000000000000000000',
        pid: process.pid,
        host: '127.0.0.1',
        port: 58627,
        started_at: 1,
        heartbeat_at: Date.now(),
      }),
    );
    writeFileSync(
      join(home, 'server', 'instances', '01JTEST0000000000000000001.json'),
      JSON.stringify({
        server_id: '01JTEST0000000000000000001',
        pid: 999_999_999,
        host: '127.0.0.1',
        port: 58628,
        started_at: 2,
        heartbeat_at: Date.now(),
      }),
    );

    const servers = await listSuperAgentServers(home);
    expect(servers.map((server) => server.origin)).toEqual(['http://127.0.0.1:58627']);
    expect(servers[0]?.pid).toBe(process.pid);
  });

  it('drops an instance whose heartbeat expired', async () => {
    const home = mkdtempSync(join(tmpdir(), 'kimi-superagent-stale-'));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, 'server', 'instances'), { recursive: true });
    writeFileSync(
      join(home, 'server', 'instances', '01JTEST0000000000000000002.json'),
      JSON.stringify({
        server_id: '01JTEST0000000000000000002',
        pid: process.pid,
        host: '127.0.0.1',
        port: 58629,
        started_at: 1,
        heartbeat_at: Date.now() - 120_000,
      }),
    );

    expect(await listSuperAgentServers(home)).toEqual([]);
  });

  it('retries discovery until the spawned daemon answers', async () => {
    const server = fakeServer(statusHandler);
    let calls = 0;
    const sleeps: number[] = [];
    const result = await waitForSuperAgent({
      homeDir: '/tmp/kimi-superagent-test-home',
      pid: 4242,
      logPath: '/tmp/kimi-superagent/daemon.log',
      timeoutMs: 1_000,
      intervalMs: 5,
      listServers: async () => {
        calls += 1;
        return calls <= 1 ? [] : [serverEntry(server.origin)];
      },
      resolveToken: () => 'secret-token',
      connect: createSuperAgentApi,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(result.origin).toBe(server.origin);
    expect(result.status.workspace_id).toBe('ws-1');
    expect(sleeps).toEqual([5]);
  });

  it('stops retrying when the server answers that the runtime is unavailable', async () => {
    const server = fakeServer(() => fail(40423, 'superagent is not enabled'));
    const sleeps: number[] = [];

    const attempt = waitForSuperAgent({
      homeDir: '/tmp/kimi-superagent-test-home',
      pid: 4242,
      logPath: '/tmp/kimi-superagent/daemon.log',
      timeoutMs: 1_000,
      intervalMs: 5,
      listServers: async () => [serverEntry(server.origin)],
      resolveToken: () => 'secret-token',
      connect: createSuperAgentApi,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    await expect(attempt).rejects.toBeInstanceOf(SuperAgentApiError);
    expect(sleeps).toEqual([]);
  });

  it('times out when the spawned daemon never appears', async () => {
    const attempt = waitForSuperAgent({
      homeDir: '/tmp/kimi-superagent-test-home',
      pid: 4242,
      logPath: '/tmp/kimi-superagent/daemon.log',
      timeoutMs: 0,
      intervalMs: 5,
      listServers: async () => [],
      resolveToken: () => undefined,
      connect: createSuperAgentApi,
      sleep: async () => {},
    });

    await expect(attempt).rejects.toBeInstanceOf(DaemonStartTimeoutError);
  });

  it('tails the last lines of a log file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-superagent-log-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const logPath = join(dir, 'daemon.log');
    writeFileSync(logPath, 'a\nb\nc\n');

    expect(await readLogTail(logPath, 2)).toBe('b\nc');
    expect(await readLogTail(logPath, 10)).toBe('a\nb\nc');
    expect(await readLogTail(join(dir, 'missing.log'), 2)).toBeUndefined();
  });

  it('runs the daemon with logging on stderr so the token-bearing ready line stays out of the log', () => {
    const args = daemonWebArgs(58627);
    expect(args).toEqual([
      'web',
      '--port',
      '58627',
      '--no-open',
      '--log-level',
      'info',
      '--log-to-stderr',
    ]);
    expect(parseServerOptions({ logToStderr: true }).logToStderr).toBe(true);
    expect(parseServerOptions({}).logToStderr).toBeUndefined();
  });
});

describe('superagent api client', () => {
  it('surfaces the server error code and message', async () => {
    const server = fakeServer(() => fail(40423, 'superagent is not enabled'));
    const attempt = createSuperAgentApi(server.origin, 'secret-token').status();
    await expect(attempt).rejects.toBeInstanceOf(SuperAgentApiError);
    await expect(attempt).rejects.toMatchObject({
      code: 40423,
      message: 'superagent is not enabled',
    });
  });

  it('reports an unreachable server', async () => {
    const api = createSuperAgentApi('http://127.0.0.1:1', 'secret-token');
    const prefix = t('tui.superagent.requestFailed', { error: '\u0000' }).split('\u0000')[0] ?? '';
    try {
      await api.status();
      throw new Error('expected the request to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message.startsWith(prefix)).toBe(true);
    }
  });

  it('reports an HTTP-level failure with the status instead of a raw template', async () => {
    const server = fakeServer(
      () =>
        new Response(
          JSON.stringify({
            statusCode: 404,
            error: 'Not Found',
            message: 'Route GET:/api/v1/superagent/status not found',
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
    );
    const attempt = createSuperAgentApi(server.origin, 'secret-token').status();
    await expect(attempt).rejects.toBeInstanceOf(SuperAgentApiError);
    await expect(attempt).rejects.toMatchObject({
      code: 404,
      message: 'Route GET:/api/v1/superagent/status not found',
    });
    const rendered = t('tui.superagent.apiError', {
      code: 404,
      message: 'Route GET:/api/v1/superagent/status not found',
    });
    expect(rendered).not.toContain('{{');
  });

  it('probes whether a server exposes the SuperAgent API', async () => {
    const good = fakeServer(() => ok(STATUS));
    const broken = fakeServer(
      () =>
        new Response(
          JSON.stringify({
            statusCode: 404,
            error: 'Not Found',
            message: 'Route GET:/api/v1/superagent/status not found',
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
    );

    expect(await probeSuperAgentServer(serverEntry(good.origin), 'secret-token')).toBe(true);
    expect(await probeSuperAgentServer(serverEntry(broken.origin), 'secret-token')).toBe(false);
    expect(await probeSuperAgentServer(serverEntry('http://127.0.0.1:1'), 'secret-token')).toBe(
      false,
    );
  });

  it('picks the newest server that exposes the SuperAgent API', async () => {
    const broken = fakeServer(
      () =>
        new Response(
          JSON.stringify({
            statusCode: 404,
            error: 'Not Found',
            message: 'Route GET:/api/v1/superagent/status not found',
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        ),
    );
    const good = fakeServer(statusHandler);
    const { deps, out } = makeDeps({
      listServers: async () => [serverEntry(good.origin, 1), serverEntry(broken.origin, 2)],
    });

    expect(await handleStatus(deps)).toBe(0);
    expect(out()).toContain(good.origin);
  });
});

describe('superagent loopback origin guard', () => {
  it('only builds an origin for a loopback literal host', () => {
    expect(reachableOrigin('127.0.0.1', 1)).toBe('http://127.0.0.1:1');
    expect(reachableOrigin('localhost', 2)).toBe('http://localhost:2');
    expect(reachableOrigin('::1', 3)).toBe('http://[::1]:3');
    expect(reachableOrigin('127.5.5.5', 4)).toBe('http://127.5.5.5:4');
    expect(reachableOrigin('0.0.0.0', 5)).toBe('http://127.0.0.1:5');
    expect(reachableOrigin('::', 6)).toBe('http://127.0.0.1:6');
    expect(reachableOrigin('', 7)).toBe('http://127.0.0.1:7');

    for (const host of [
      'evil.example.com',
      '127.0.0.1@127.0.0.1',
      'user:pass@127.0.0.1',
      '127.0.0.1 ',
      ' 127.0.0.1',
      '127.0.0.1/evil',
      '127.0.0.1\\evil',
      '127.0.0.1?x=1',
      '127.0.0.1#fragment',
      '128.0.0.1',
      '127.0.0.256',
      'localhost.evil.example',
    ]) {
      expect(reachableOrigin(host, 58627)).toBeUndefined();
    }
  });

  it('drops a registry host that is not a loopback literal', async () => {
    const home = restHome([
      { host: 'evil.example.com', port: 58627, startedAt: 1 },
      { host: '127.0.0.1@127.0.0.1', port: 58628, startedAt: 2 },
      { host: '127.0.0.1', port: 58629, startedAt: 3 },
    ]);

    const servers = await listSuperAgentServers(home);
    expect(servers.map((server) => server.origin)).toEqual(['http://127.0.0.1:58629']);
  });

  it('never sends the server token to an unvalidated origin', async () => {
    const server = fakeServer(statusHandler);
    const port = Number(new URL(server.origin).port);

    for (const origin of [
      `http://evil.example.com:${port}`,
      `http://evil@127.0.0.1:${port}`,
      `https://127.0.0.1:${port}`,
      'not a url',
    ]) {
      expect(
        await probeSuperAgentServer({ ...serverEntry(server.origin), origin }, 'secret-token'),
      ).toBe(false);
    }
    expect(server.requests).toEqual([]);
  });
});

describe('applySuperAgentServerEnv', () => {
  it('enables the experiment without touching the dev-server flag', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };

    applySuperAgentServerEnv(env);

    expect(env['KIMI_CODE_EXPERIMENTAL_SUPERAGENT']).toBe('1');
    expect(env['KIMI_CODE_DEV_SERVER']).toBeUndefined();
    expect(env['PATH']).toBe('/usr/bin');
  });
});

function restHome(instances: { host: string; port: number; startedAt: number }[]): string {
  const home = mkdtempSync(join(tmpdir(), 'kimi-superagent-rest-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'server', 'instances'), { recursive: true });
  writeFileSync(join(home, 'server.token'), 'secret-token');
  instances.forEach((instance, index) => {
    writeFileSync(
      join(home, 'server', 'instances', `01JTEST000000000000000000${index}.json`),
      JSON.stringify({
        server_id: `01JTEST000000000000000000${index}`,
        pid: process.pid,
        host: instance.host,
        port: instance.port,
        started_at: instance.startedAt,
        heartbeat_at: Date.now(),
      }),
    );
  });
  return home;
}

async function withRestHome<T>(home: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env['KIMI_CODE_HOME'];
  process.env['KIMI_CODE_HOME'] = home;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env['KIMI_CODE_HOME'];
    else process.env['KIMI_CODE_HOME'] = previous;
  }
}

describe('superagent rest fallback', () => {
  it('never sends the server token to an unvalidated host', async () => {
    const server = fakeServer(statusHandler);
    const home = restHome([
      { host: '127.0.0.1@127.0.0.1', port: Number(new URL(server.origin).port), startedAt: 1 },
    ]);

    const attempt = withRestHome(home, () => createSuperAgentClient());
    await expect(attempt).rejects.toThrow(t('tui.superagent.noServer'));
    expect(server.requests).toEqual([]);
  });

  it('drops a registry host that is not a loopback literal', async () => {
    const server = fakeServer(statusHandler);
    const port = Number(new URL(server.origin).port);
    const home = restHome([
      { host: 'evil.example.com', port, startedAt: 2 },
      { host: '127.0.0.1 ', port, startedAt: 1 },
    ]);

    const attempt = withRestHome(home, () => createSuperAgentClient());
    await expect(attempt).rejects.toThrow(t('tui.superagent.noServer'));
    expect(server.requests).toEqual([]);
  });

  it('probes the newest servers in parallel instead of one after another', async () => {
    const good = fakeServer(statusHandler);
    const stalled = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Promise<Response>(() => {}),
    });
    cleanups.push(() => {
      void stalled.stop(true);
    });
    const home = restHome([
      { host: '127.0.0.1', port: Number(new URL(good.origin).port), startedAt: 1 },
      { host: '127.0.0.1', port: stalled.port ?? 0, startedAt: 2 },
    ]);

    const startedAt = Date.now();
    const client = await withRestHome(home, () => createSuperAgentClient());
    const elapsed = Date.now() - startedAt;

    expect(client.origin).toBe(good.origin);
    expect(elapsed).toBeLessThan(4_000);
  });
});
