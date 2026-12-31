import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync, renameSync, statSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, symlink } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import type { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import { HOST_API_LEVEL, HOST_PROTOCOL_VERSION } from '@moonshot-ai/kap-server/host-protocol';
import { connectIpcTls } from '@moonshot-ai/kap-server/ipc-tls';
import type { Command } from 'commander';

import { getDataDir } from '#/utils/paths';

import { detectNativeInstall } from '../../update/source';
import { getVersion } from '../../version';
import { EnsureDaemonError } from './shared';
import { loadWindowsIpcKey, spawnWindowsDaemon } from './windows-daemon';

const ENSURE_DAEMON_MARKER = '__KIMI_ENSURE_DAEMON__';
const ENSURE_DAEMON_MANAGED_BY = 'ensure-daemon';

const LOCK_FILE = 'ensure-daemon.lock';
const LOG_FILE = 'ensure-daemon.log';
const SOCKET_FILE = 'daemon.sock';
const AGENT_SOCKET_FILE = 'forwarded-ssh-agent.sock';
const POLL_INTERVAL_MS = 200;
const LOCK_MAX_ATTEMPTS = 225;
const START_TIMEOUT_MS = 30_000;
const START_FAST_POLL_INTERVAL_MS = 20;
const START_FAST_POLL_ATTEMPTS = 20;
const SOCKET_TIMEOUT_MS = 2_000;
const META_TIMEOUT_MS = 10_000;
const MAX_DAEMON_LOG_BYTES = 1024 * 1024;

export interface DaemonConnection {
  readonly stream: Duplex;
  readonly version: string;
  stopIfIdle(): Promise<boolean>;
  close(): void;
}

interface EnsureDaemonResult {
  readonly version: string;
  readonly stream: Duplex;
}

export interface EnsureDaemonDeps {
  readonly homeDir: string;
  readonly version: string;
  readonly sshAuthSock?: string;
  connectSocket(socketPath: string, deadline?: number): Promise<DaemonConnection | undefined>;
  spawnServer(socketPath: string, logPath: string, agentSocket: string): Promise<void> | void;
  wait(ms: number): Promise<void>;
}

export function daemonSocketPath(homeDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    let target: string;
    try {
      target = realpathSync.native(homeDir);
    } catch {
      target = /^[A-Za-z]:[\\/]/.test(homeDir) ? win32.resolve(homeDir) : resolve(homeDir);
    }
    const hash = createHash('sha256').update(target.replaceAll('/', '\\').toLowerCase()).digest('hex').slice(0, 16);
    return `\\\\.\\pipe\\kimi-daemon-${hash}`;
  }
  const direct = join(homeDir, 'server', SOCKET_FILE);
  if (Buffer.byteLength(direct) <= 100) return direct;
  const hash = createHash('sha256').update(homeDir).digest('hex').slice(0, 16);
  return join(tmpdir(), `kimi-daemon-${hash}.sock`);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function acquireLock(
  lockPath: string,
  wait: (ms: number) => Promise<void>,
): Promise<() => Promise<void>> {
  await mkdir(dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx');
      let written = false;
      try {
        await handle.writeFile(String(process.pid));
        written = true;
      } finally {
        await handle.close();
        if (!written) await rm(lockPath, { force: true });
      }
      return () => rm(lockPath, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const holder = Number.parseInt(await readFile(lockPath, 'utf8').catch(() => ''), 10);
      if ((!Number.isNaN(holder) && !pidAlive(holder)) || (Number.isNaN(holder) && attempt > 0)) {
        await rm(lockPath, { force: true });
      } else {
        await wait(POLL_INTERVAL_MS);
      }
    }
  }
  throw new EnsureDaemonError('lock_timeout', `timed out waiting for ${lockPath}`);
}

function agentSocketPath(deps: EnsureDaemonDeps): string {
  return join(deps.homeDir, 'server', AGENT_SOCKET_FILE);
}

async function syncAgentSocket(deps: EnsureDaemonDeps): Promise<void> {
  if (process.platform === 'win32') return;
  const target = deps.sshAuthSock;
  const linkPath = agentSocketPath(deps);
  if (target === undefined || target.length === 0 || target === linkPath) return;
  await mkdir(dirname(linkPath), { recursive: true });
  const temp = `${linkPath}.${process.pid}.tmp`;
  await rm(temp, { force: true });
  await symlink(target, temp);
  await rename(temp, linkPath);
}

async function pollDaemon<T>(
  deps: EnsureDaemonDeps,
  probe: (deadline: number) => Promise<T | undefined>,
  timeoutMessage: string,
): Promise<T> {
  const deadline = performance.now() + START_TIMEOUT_MS;
  for (let attempt = 0; performance.now() < deadline; attempt += 1) {
    try {
      const ready = await probe(deadline);
      if (ready !== undefined) return ready;
    } catch (error) {
      if (!(error instanceof EnsureDaemonError) || error.code !== 'start_timeout') throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    const interval = attempt < START_FAST_POLL_ATTEMPTS ? START_FAST_POLL_INTERVAL_MS : POLL_INTERVAL_MS;
    await deps.wait(Math.min(remaining, interval));
  }
  throw new EnsureDaemonError('start_timeout', timeoutMessage);
}

async function findOrStart(deps: EnsureDaemonDeps): Promise<EnsureDaemonResult> {
  const socketPath = daemonSocketPath(deps.homeDir);
  const existing = await deps.connectSocket(socketPath);
  if (existing !== undefined) {
    if (existing.version === deps.version) {
      return { version: deps.version, stream: existing.stream };
    }
    const stopped = await existing.stopIfIdle().finally(() => existing.close());
    if (!stopped) {
      throw new EnsureDaemonError(
        'version_mismatch_busy',
        `a kimi server of version ${existing.version} is still running work on this host; retry after it finishes`,
      );
    }
    await pollDaemon(deps, async (deadline) => {
      const probe = await deps.connectSocket(socketPath, deadline);
      if (probe === undefined) return true;
      probe.close();
      return undefined;
    }, 'the previous kimi server did not shut down in time');
  }
  const logPath = join(deps.homeDir, 'server', LOG_FILE);
  await deps.spawnServer(socketPath, logPath, agentSocketPath(deps));
  const started = await pollDaemon(
    deps,
    (deadline) => deps.connectSocket(socketPath, deadline),
    `the kimi server did not start; see ${logPath}`,
  );
  if (started.version !== deps.version) {
    started.close();
    throw new EnsureDaemonError(
      'version_mismatch_busy',
      `a kimi server of version ${started.version} started concurrently on this host; retry the connection`,
    );
  }
  return { version: started.version, stream: started.stream };
}

export async function ensureDaemon(deps: EnsureDaemonDeps): Promise<EnsureDaemonResult> {
  const release = await acquireLock(join(deps.homeDir, 'server', LOCK_FILE), (ms) => deps.wait(ms));
  try {
    await syncAgentSocket(deps);
    return await findOrStart(deps);
  } finally {
    await release();
  }
}

export function openRotatedDaemonLogSync(logPath: string): number {
  mkdirSync(dirname(logPath), { recursive: true });
  try {
    if (statSync(logPath).size >= MAX_DAEMON_LOG_BYTES) {
      renameSync(logPath, `${logPath}.prev`);
    }
  } catch {
  }
  return openSync(logPath, 'a', 0o600);
}

async function spawnDetachedServer(socketPath: string, logPath: string, agentSocket: string): Promise<void> {
  const argv = [
    ...(detectNativeInstall() ? [process.execPath] : [process.execPath, ...process.execArgv, process.argv[1]!]),
    'server',
    '--socket',
    socketPath,
    '--log-level',
    'info',
    '--managed-by',
    ENSURE_DAEMON_MANAGED_BY,
  ];
  if (process.platform === 'win32') {
    mkdirSync(dirname(logPath), { recursive: true });
    try {
      await spawnWindowsDaemon(argv);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new EnsureDaemonError('start_timeout', `unable to start the kimi server; see ${logPath}: ${message}`);
    }
    return;
  }
  const log = openRotatedDaemonLogSync(logPath);
  try {
    const child = spawn(
      argv[0]!,
      argv.slice(1),
      {
        detached: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, SSH_AUTH_SOCK: agentSocket },
      },
    );
    child.on('error', () => {});
    child.unref();
    if (child.pid === undefined) {
      throw new EnsureDaemonError('start_timeout', `unable to start the kimi server; see ${logPath}`);
    }
  } finally {
    closeSync(log);
  }
}

interface RpcResponseEnvelope {
  readonly status?: number;
  readonly body?: string;
}

function rpcCall<T>(
  socket: Duplex,
  id: string,
  method: string,
  path: string,
  timeoutMs = META_TIMEOUT_MS,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onDisconnect);
      socket.off('close', onDisconnect);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new EnsureDaemonError('start_timeout', `the kimi server did not respond to ${path} in time`));
    }, timeoutMs);
    const onDisconnect = (): void => {
      cleanup();
      resolve(undefined);
    };
    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      cleanup();
      try {
        const frame = JSON.parse(buffer.slice(0, newline)) as RpcResponseEnvelope;
        if (frame.status !== 200 || typeof frame.body !== 'string') {
          resolve(undefined);
          return;
        }
        const payload = JSON.parse(Buffer.from(frame.body, 'base64').toString('utf8')) as { data?: T } | null;
        resolve(payload?.data);
      } catch {
        resolve(undefined);
      }
    };
    socket.on('data', onData);
    socket.on('error', onDisconnect);
    socket.on('close', onDisconnect);
    socket.write(
      `${JSON.stringify({ type: 'http.req', id, method, path, headers: { host: '127.0.0.1' } })}\n`,
    );
  });
}

const TRANSIENT_SOCKET_CODES = new Set([
  'ENOENT',
  'ECONNREFUSED',
  'EBUSY',
  'EAGAIN',
  'ECONNRESET',
  'EPIPE',
  'EOF',
  'ECANCELED',
]);

export async function connectDaemonSocket(
  socketPath: string,
  ipcKey?: Buffer,
  deadline = Infinity,
): Promise<DaemonConnection | undefined> {
  const timeout = (limitMs: number): number => Math.max(1, Math.min(limitMs, Math.ceil(deadline - performance.now())));
  const socket = await new Promise<Duplex | undefined>((resolve, reject) => {
    const client = ipcKey === undefined ? createConnection(socketPath) : connectIpcTls(socketPath, ipcKey);
    let connected = false;
    const timer = setTimeout(() => {
      client.destroy();
      if (ipcKey === undefined) {
        reject(new EnsureDaemonError('start_timeout', `timed out connecting to kimi server socket ${socketPath}`));
      } else if (connected) {
        reject(new EnsureDaemonError('start_timeout', 'Windows IPC handshake timed out'));
      } else {
        resolve(undefined);
      }
    }, timeout(SOCKET_TIMEOUT_MS));
    client.once('connect', () => { connected = true; });
    client.once(ipcKey === undefined ? 'connect' : 'secureConnect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('close', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    client.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      client.destroy();
      if (ipcKey === undefined) {
        if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve(undefined);
        else reject(error);
      } else if (TRANSIENT_SOCKET_CODES.has(error.code ?? '')) {
        resolve(undefined);
      } else if (error.code?.endsWith('_BAD_RECORD_MAC') || error.code?.endsWith('_UNKNOWN_PSK_IDENTITY')) {
        reject(new EnsureDaemonError('ipc_auth_failed', 'Windows IPC authentication failed'));
      } else {
        reject(new EnsureDaemonError('start_timeout', error.message));
      }
    });
  });
  if (socket === undefined) return undefined;
  const meta = await rpcCall<{ server_version?: unknown }>(
    socket,
    'meta',
    'GET',
    '/api/v1/meta',
    timeout(META_TIMEOUT_MS),
  ).catch((error: unknown) => {
    socket.destroy();
    throw error;
  });
  if (typeof meta?.server_version !== 'string' || !meta.server_version) {
    socket.destroy();
    return undefined;
  }
  return {
    stream: socket,
    version: meta.server_version,
    stopIfIdle: async () => {
      const reply = await rpcCall<{ ok?: unknown }>(socket, 'stop', 'POST', '/api/v1/shutdown?if_idle=true');
      return reply?.ok === true;
    },
    close: () => {
      socket.destroy();
    },
  };
}

function relayStdio(
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  stream: Duplex,
): Promise<void> {
  if (stream.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      stdin.unpipe(stream);
      stream.unpipe(stdout);
      stream.destroy();
      resolve();
    };
    stream.on('close', finish);
    stream.on('error', finish);
    stdin.on('end', finish);
    stdin.on('close', finish);
    stdin.on('error', finish);
    stdout.on('error', finish);
    stdin.pipe(stream);
    stream.pipe(stdout, { end: false });
  });
}

function defaultDeps(): EnsureDaemonDeps {
  const homeDir = getDataDir();
  let ipcKey: Promise<Buffer> | undefined;
  return {
    homeDir,
    version: getVersion(),
    sshAuthSock: process.env['SSH_AUTH_SOCK'],
    connectSocket: async (socketPath, deadline) => {
      const key = process.platform === 'win32' ? await (ipcKey ??= loadWindowsIpcKey(homeDir)) : undefined;
      return connectDaemonSocket(socketPath, key, deadline);
    },
    spawnServer: spawnDetachedServer,
    wait: (ms) => sleep(ms),
  };
}

export function registerEnsureDaemonCommand(web: Command): void {
  web
    .command('ensure-daemon', { hidden: true })
    .description('Internal: reuse or start a background server and bridge stdio to its socket.')
    .option('--probe', 'Only report the host protocol and version.')
    .action(async (options: { probe?: boolean }) => {
      const report = (payload: Record<string, unknown>): void => {
        process.stdout.write(
          `${ENSURE_DAEMON_MARKER}${JSON.stringify({
            protocol: HOST_PROTOCOL_VERSION,
            api_level: HOST_API_LEVEL,
            version: getVersion(),
            windows_ipc: process.platform === 'win32' ? true : undefined,
            ...payload,
          })}\n`,
        );
      };
      if (options.probe === true) {
        report({});
        return;
      }
      try {
        const daemon = await ensureDaemon(defaultDeps());
        report({});
        await relayStdio(process.stdin, process.stdout, daemon.stream);
      } catch (error) {
        const code = error instanceof EnsureDaemonError ? error.code : 'unknown';
        const message = error instanceof Error ? error.message : String(error);
        report({ error: code, message });
        process.exitCode = 1;
      }
    });
}
