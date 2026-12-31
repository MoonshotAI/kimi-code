import type { ChildProcess } from 'node:child_process';
import * as childProcess from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import { HOST_API_LEVEL, HOST_PROTOCOL_VERSION, resolveServerInstancesDir, startServer } from '@moonshot-ai/kap-server';
import { createTestHome, TIMEOUTS, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKimiCodeHostIdentity } from '#/cli/host-identity';
import { registerWebCommand } from '#/cli/sub/web';
import { connectDaemonSocket, daemonSocketPath } from '#/cli/sub/web/ensure-daemon';
import { handleWebCommand, type WebCommandDeps } from '#/cli/sub/web/run';
import { tryResolveServerToken } from '#/cli/sub/web/shared';
import { getVersion } from '#/cli/version';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const TERMINATION_SIGNALS = new Set(['SIGINT', 'SIGTERM', 'SIGHUP']);
const MARKER = '__KIMI_ENSURE_DAEMON__';

let testHome: TestHome;
let home: string;
let signals: Map<string, () => void>[];
let exitCode: typeof process.exitCode;

beforeEach(async () => {
  testHome = await createTestHome('web');
  home = testHome.dataDir;
  vi.stubEnv('KIMI_CODE_HOME', home);
  vi.stubEnv('KIMI_CODE_DEV_SERVER', '1');
  exitCode = process.exitCode;
  process.exitCode = undefined;
  signals = [];
  const on = process.on.bind(process);
  let current: Map<string, () => void> | undefined;
  vi.spyOn(process, 'on').mockImplementation((event: string | symbol, listener: (...args: never[]) => void) => {
    if (typeof event !== 'string' || !TERMINATION_SIGNALS.has(event)) return on(event as 'exit', listener as () => void);
    if (event === 'SIGINT') {
      current = new Map();
      signals.push(current);
    }
    current?.set(event, listener as () => void);
    return process;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = exitCode;
  await testHome.remove();
});

function spyExit() {
  return vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
}

function captureStdout(): () => string {
  let text = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    text += String(chunk);
    return true;
  });
  return () => text;
}

function textSink() {
  let text = '';
  return {
    write(chunk: string | Uint8Array): boolean {
      text += String(chunk);
      return true;
    },
    text: () => text,
  };
}

function kimi(...args: string[]): Promise<unknown> {
  const program = new Command('kimi').exitOverride();
  registerWebCommand(program);
  return program.parseAsync(['node', 'kimi', ...args]);
}

async function sessionsStatus(origin: string, token: string): Promise<number> {
  const response = await fetch(`${origin}/api/v1/sessions`, { headers: { Authorization: `Bearer ${token}` } });
  await response.arrayBuffer();
  return response.status;
}

function registeredServers(): string[] {
  const dir = resolveServerInstancesDir(home);
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
}

describe('kimi web on a real port', { timeout: TIMEOUTS.server + TIMEOUTS.wait }, () => {
  it('prints a --json link whose one-time token opens the server, saves neither, and stops it on Ctrl+C', async () => {
    const exit = spyExit();
    const stdout = captureStdout();

    void kimi('web', '--json', '--port', '0');
    await vi.waitFor(() => {
      expect(stdout()).toMatch(/\n$/);
    }, { timeout: TIMEOUTS.server });
    const boot = JSON.parse(stdout()) as { origin: string; ws_url: string; token: string };

    expect(boot.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(boot.ws_url).toBe(`${boot.origin.replace('http', 'ws')}/api/v1/ws`);
    await expect(sessionsStatus(boot.origin, boot.token)).resolves.toBe(200);
    await expect(sessionsStatus(boot.origin, `${boot.token.slice(1)}x`)).resolves.toBe(401);
    expect(tryResolveServerToken(home)).toBeUndefined();
    expect(registeredServers()).toEqual([]);

    signals[0]?.get('SIGINT')?.();
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalled();
    }, { timeout: TIMEOUTS.wait });
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    await expect(fetch(boot.origin)).rejects.toThrow();
  });

  it('opens the link of the port it really got when the requested one is taken', async () => {
    const exit = spyExit();
    const occupied = createServer();
    await new Promise<void>((resolve) => {
      occupied.listen(0, '127.0.0.1', resolve);
    });
    const taken = (occupied.address() as AddressInfo).port;
    const stdout = textSink();
    const openUrl = vi.fn();

    try {
      void handleWebCommand(
        { port: String(taken), open: true },
        { openUrl, resolveToken: () => tryResolveServerToken(home), stdout, stderr: textSink() },
      );
      await vi.waitFor(() => {
        expect(openUrl).toHaveBeenCalled();
      }, { timeout: TIMEOUTS.server });
      const url = new URL(String(openUrl.mock.calls[0]?.[0]));

      expect(url.port).not.toBe(String(taken));
      expect(stdout.text()).toContain(`${url.origin}/`);
      await expect(sessionsStatus(url.origin, url.hash.replace('#token=', ''))).resolves.toBe(200);
      expect(registeredServers()).toHaveLength(1);

      signals[0]?.get('SIGTERM')?.();
      await vi.waitFor(() => {
        expect(exit).toHaveBeenCalledExactlyOnceWith(0);
      }, { timeout: TIMEOUTS.wait });
      expect(registeredServers()).toEqual([]);
    } finally {
      occupied.close();
    }
  });

  it('leaves no server behind when Remote Control cannot start', async () => {
    let origin = '';

    await expect(
      handleWebCommand(
        { port: '0', remoteControl: true },
        {
          startRemoteControl: async (options) => {
            origin = options.localOrigin;
            const token = options.localServerToken;
            expect(await sessionsStatus(origin, typeof token === 'string' ? token : token())).toBe(200);
            throw new Error('relay refused the device');
          },
          openUrl: vi.fn(),
          resolveToken: () => tryResolveServerToken(home),
          stdout: textSink(),
          stderr: textSink(),
        },
      ),
    ).rejects.toThrow('relay refused the device');

    await expect(fetch(origin)).rejects.toThrow();
    expect(registeredServers()).toEqual([]);
  });

  it('stops the server and exits 1 when ending Remote Control fails', async () => {
    const exit = spyExit();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((_chunk, done?: unknown) => {
      if (typeof done === 'function') done();
      return true;
    });
    const stdout = textSink();
    let origin = '';
    const startRemoteControl: WebCommandDeps['startRemoteControl'] = async (options) => {
      origin = options.localOrigin;
      return {
        deviceId: 'device-1',
        deviceName: 'example-device',
        url: 'https://example.test/devices/device-1/',
        relayOrigin: 'https://example.test',
        closed: new Promise(() => {}),
        close: async () => {
          throw new Error('relay did not answer');
        },
      };
    };

    void handleWebCommand(
      { port: '0', remoteControl: true },
      { startRemoteControl, openUrl: vi.fn(), resolveToken: () => tryResolveServerToken(home), stdout, stderr: textSink() },
    );
    await vi.waitFor(() => {
      expect(stdout.text()).toContain('https://example.test/devices/device-1/');
    }, { timeout: TIMEOUTS.server });
    signals[0]?.get('SIGHUP')?.();
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    }, { timeout: TIMEOUTS.wait });

    expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join('')).toBe(
      'Kimi web: foreground shutdown hook failed: relay did not answer\n',
    );
    await expect(fetch(origin)).rejects.toThrow();
    expect(registeredServers()).toEqual([]);
  });
});

function connectBridge() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(stdout as unknown as typeof process.stdout);
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]();
  const nextLine = async (): Promise<string> => String((await lines.next()).value);
  const done = kimi('server', 'ensure-daemon');
  return {
    done,
    async hello(): Promise<Record<string, unknown>> {
      const line = await nextLine();
      expect(line.slice(0, MARKER.length)).toBe(MARKER);
      return JSON.parse(line.slice(MARKER.length)) as Record<string, unknown>;
    },
    async meta(): Promise<Record<string, unknown>> {
      stdin.write(`${JSON.stringify({ type: 'http.req', id: 'm1', method: 'GET', path: '/api/v1/meta', headers: { host: '127.0.0.1' } })}\n`);
      const frame = JSON.parse(await nextLine()) as { id: string; status: number; body: string };
      expect(frame).toMatchObject({ id: 'm1', status: 200 });
      return (JSON.parse(Buffer.from(frame.body, 'base64').toString('utf8')) as { data: Record<string, unknown> }).data;
    },
    end: () => stdin.end(),
  };
}

describe.skipIf(process.platform === 'win32')('kimi server ensure-daemon over a unix socket', { timeout: TIMEOUTS.server + TIMEOUTS.wait }, () => {
  const spawn = vi.mocked(childProcess.spawn);
  const greeting = { protocol: HOST_PROTOCOL_VERSION, api_level: HOST_API_LEVEL, version: getVersion() };

  beforeEach(() => {
    spawn.mockClear();
  });

  function runSpawnedCommandInProcess(): void {
    spawn.mockImplementationOnce(((_command: string, args: readonly string[]) => {
      void kimi(...args.slice(args.indexOf('server')));
      return { pid: 4242, on: vi.fn(), unref: vi.fn() } as unknown as ChildProcess;
    }) as unknown as typeof childProcess.spawn);
  }

  async function stopSpawnedServer(): Promise<void> {
    const exit = spyExit();
    signals.at(-1)?.get('SIGTERM')?.();
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    }, { timeout: TIMEOUTS.wait });
  }

  it('starts one detached server, relays requests to it, and lets the next connection reuse it', async () => {
    vi.stubEnv('SSH_AUTH_SOCK', '/tmp/ssh-1/agent.100');
    runSpawnedCommandInProcess();

    const first = connectBridge();
    await expect(first.hello()).resolves.toEqual(greeting);
    await expect(first.meta()).resolves.toMatchObject({ server_version: getVersion() });
    first.end();
    await first.done;

    const second = connectBridge();
    await expect(second.hello()).resolves.toEqual(greeting);
    await expect(second.meta()).resolves.toMatchObject({ server_version: getVersion() });
    second.end();
    await second.done;

    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0]).toEqual([
      process.execPath,
      [...process.execArgv, process.argv[1], 'server', '--socket', daemonSocketPath(home), '--log-level', 'info', '--managed-by', 'ensure-daemon'],
      {
        detached: true,
        stdio: ['ignore', expect.any(Number), expect.any(Number)],
        env: expect.objectContaining({ KIMI_CODE_HOME: home, SSH_AUTH_SOCK: join(home, 'server', 'forwarded-ssh-agent.sock') }),
      },
    ]);
    expect(process.exitCode).toBeUndefined();
    await stopSpawnedServer();
    expect(existsSync(daemonSocketPath(home))).toBe(false);
  });

  it('replaces an idle server of another version before connecting', async () => {
    const old = await startServer({
      hostIdentity: createKimiCodeHostIdentity('0.0.1'), homeDir: home, logLevel: 'silent', serverVersion: '0.0.1',
      socketPath: daemonSocketPath(home), managedBy: 'ensure-daemon',
    });
    runSpawnedCommandInProcess();

    try {
      const bridge = connectBridge();
      await expect(bridge.hello()).resolves.toEqual(greeting);
      await expect(bridge.meta()).resolves.toMatchObject({ server_version: getVersion() });
      bridge.end();
      await bridge.done;
      expect(spawn).toHaveBeenCalledOnce();
      await stopSpawnedServer();
    } finally {
      await old.close();
    }
  });

  it('exits once and releases the socket on API shutdown', async () => {
    const exit = spyExit();
    runSpawnedCommandInProcess();

    const bridge = connectBridge();
    await expect(bridge.hello()).resolves.toEqual(greeting);
    await expect(bridge.meta()).resolves.toMatchObject({ server_version: getVersion() });
    bridge.end();
    await bridge.done;

    const conn = await connectDaemonSocket(daemonSocketPath(home));
    expect(conn).toBeDefined();
    try {
      await expect(conn!.stopIfIdle()).resolves.toBe(true);
    } finally {
      conn?.close();
    }

    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    }, { timeout: TIMEOUTS.wait });
    expect(existsSync(daemonSocketPath(home))).toBe(false);
  });

  const encoded = (body: unknown): string => Buffer.from(JSON.stringify(body)).toString('base64');

  it.each<{ reply: string; answer: (socket: Socket) => void }>([
    { reply: 'hangs up', answer: (socket) => socket.end() },
    { reply: 'returns null', answer: (socket) => socket.write(`${JSON.stringify({ status: 200, body: encoded(null) })}\n`) },
    { reply: 'answers with something else', answer: (socket) => socket.write('SSH-2.0-OpenSSH\n') },
    { reply: 'answers with an error', answer: (socket) => socket.write(`${JSON.stringify({ status: 500, body: encoded({ data: { server_version: getVersion() } }) })}\n`) },
    { reply: 'does not name its version', answer: (socket) => socket.write(`${JSON.stringify({ status: 200, body: encoded({ data: {} }) })}\n`) },
  ])('starts its own server when the process on the socket $reply, and reports it when that fails', async ({ answer }) => {
    const socketPath = daemonSocketPath(home);
    await mkdir(join(home, 'server'), { recursive: true });
    const stranger = createServer((socket) => {
      socket.once('data', () => {
        answer(socket);
      });
    });
    await new Promise<void>((resolve) => {
      stranger.listen(socketPath, resolve);
    });
    spawn.mockImplementationOnce((() => ({ pid: undefined, on: vi.fn(), unref: vi.fn() })) as unknown as typeof childProcess.spawn);

    try {
      const bridge = connectBridge();
      const log = join(home, 'server', 'ensure-daemon.log');
      await expect(bridge.hello()).resolves.toEqual({
        ...greeting,
        error: 'start_timeout',
        message: `unable to start the kimi server; see ${log}`,
      });
      await bridge.done;
      expect(process.exitCode).toBe(1);
      expect(spawn).toHaveBeenCalledOnce();
      await expect(readFile(log, 'utf8')).resolves.toBe('');
      expect(existsSync(join(home, 'server', 'ensure-daemon.lock'))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => stranger.close(() => resolve()));
    }
  });
});

describe('kimi server kill with a lock left by an old version', () => {
  const PID = 987_654;

  async function writeLock(): Promise<string> {
    const lock = join(home, 'server', 'lock');
    await mkdir(join(home, 'server'), { recursive: true });
    await writeFile(lock, JSON.stringify({ pid: PID, host: '127.0.0.1', port: 4_321 }));
    await writeFile(join(home, 'server.token'), 'old-token\n');
    return lock;
  }

  function killProcess(onSignal: (signal: NodeJS.Signals) => void, alive: () => boolean | string) {
    return vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal !== 0) onSignal(signal as NodeJS.Signals);
      const state = alive();
      if (state === true) return true;
      throw Object.assign(new Error('kill failed'), { code: state === false ? 'ESRCH' : state });
    });
  }

  it('asks the recorded server to shut down with its token, ends the process and removes the lock', async () => {
    const lock = await writeLock();
    const stdout = captureStdout();
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const request = vi.fn<typeof fetch>(async () => {
      throw new Error('connection refused');
    });
    vi.stubGlobal('fetch', request);
    let alive = true;
    const kill = killProcess(() => { alive = false; }, () => alive);

    await kimi('server', 'kill');

    expect(request).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:4321/api/v1/shutdown', {
      method: 'POST',
      headers: { Authorization: 'Bearer old-token' },
      signal: expect.any(AbortSignal),
    });
    expect(kill.mock.calls).toEqual([[PID, 0], [PID, 'SIGTERM'], [PID, 0]]);
    expect(stdout()).toBe(`Legacy Kimi server (pid ${PID}) stopped.\n`);
    expect(existsSync(lock)).toBe(false);
  });

  it('keeps the lock and exits 1 when the process belongs to another user', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const lock = await writeLock();
    const exit = spyExit();
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('connection refused');
    }));
    const sent: string[] = [];
    killProcess((signal) => { sent.push(signal); }, () => 'EPERM');

    try {
      const done = kimi('server', 'kill');
      await vi.waitFor(() => {
        expect(sent).toEqual(['SIGTERM']);
      });
      await vi.advanceTimersByTimeAsync(6_000);
      await done;
    } finally {
      vi.useRealTimers();
    }

    expect(sent).toEqual(['SIGTERM', 'SIGKILL']);
    expect(stderr).toHaveBeenLastCalledWith(`Failed to stop legacy Kimi server (pid ${PID}); insufficient permissions?\n`);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(existsSync(lock)).toBe(true);
  });
});
