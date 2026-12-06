import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, renameSync, rmSync, statSync, truncateSync } from 'node:fs';
import { mkdir, readFile, rename, rm, symlink } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Command } from 'commander';

import { t } from '#/i18n';
import { getDataDir } from '#/utils/paths';
import { createFileIfAbsent } from '#/utils/persistence';

import { detectNativeInstall } from '../../update/source';
import { getVersion } from '../../version';

const ENSURE_DAEMON_MARKER = '__KIMI_ENSURE_DAEMON__';
const ENSURE_DAEMON_MANAGED_BY = 'ensure-daemon';

const LOCK_FILE = 'ensure-daemon.lock';
const LOG_FILE = 'ensure-daemon.log';
const SOCKET_FILE = 'daemon.sock';
const AGENT_SOCKET_FILE = 'forwarded-ssh-agent.sock';
const POLL_INTERVAL_MS = 200;
const LOCK_MAX_ATTEMPTS = 225;
const START_MAX_ATTEMPTS = 150;
const SOCKET_TIMEOUT_MS = 2_000;
const LOG_ROTATE_BYTES = 8 * 1024 * 1024;

type EnsureDaemonErrorCode =
  | 'lock_timeout'
  | 'start_timeout'
  | 'version_mismatch_busy';

class EnsureDaemonError extends Error {
  constructor(
    readonly code: EnsureDaemonErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'EnsureDaemonError';
  }
}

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
  connectSocket(socketPath: string): Promise<DaemonConnection | undefined>;
  spawnServer(socketPath: string, logPath: string, agentSocket: string): void;
  wait(ms: number): Promise<void>;
}

export function daemonSocketPath(homeDir: string): string {
  const direct = join(homeDir, 'server', SOCKET_FILE);
  if (Buffer.byteLength(direct) <= 100) return direct;
  const hash = createHash('sha256').update(homeDir).digest('hex').slice(0, 16);
  return join(tmpdir(), `kimi-daemon-${hash}.sock`);
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function acquireLock(
  lockPath: string,
  wait: (ms: number) => Promise<void>,
): Promise<() => Promise<void>> {
  const owner = String(process.pid);
  for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt += 1) {
    try {
      // Publish the holder pid atomically: an exclusive create that already
      // carries its content, so a waiter never observes a lock whose pid has
      // not been written yet.
      await createFileIfAbsent(lockPath, owner);
      return async () => {
        const current = await readFile(lockPath, 'utf8').catch(() => undefined);
        if (current === owner) await rm(lockPath, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const raw = await readFile(lockPath, 'utf8').catch(() => '');
      const holder = Number.parseInt(raw, 10);
      const stale = Number.isNaN(holder) ? attempt > 0 : !pidAlive(holder);
      if (stale) {
        await stealStaleLock(lockPath, raw.trim());
      } else {
        await wait(POLL_INTERVAL_MS);
      }
    }
  }
  throw new EnsureDaemonError(
    'lock_timeout',
    t('cli.ensureDaemon.lockTimeout', { path: lockPath }),
  );
}

async function stealStaleLock(lockPath: string, expected: string): Promise<void> {
  const parked = `${lockPath}.${process.pid}.${Date.now()}.stale`;
  try {
    await rename(lockPath, parked);
  } catch {
    return;
  }
  const current = await readFile(parked, 'utf8').catch(() => '');
  if (current.trim() === expected) {
    await rm(parked, { force: true });
    return;
  }
  // The lock changed hands between the read and the rename: put the live
  // holder's content back instead of dropping it.
  await createFileIfAbsent(lockPath, current).catch(() => {});
  await rm(parked, { force: true });
}

function agentSocketPath(deps: EnsureDaemonDeps): string {
  return join(deps.homeDir, 'server', AGENT_SOCKET_FILE);
}

async function syncAgentSocket(deps: EnsureDaemonDeps): Promise<void> {
  const target = deps.sshAuthSock;
  const linkPath = agentSocketPath(deps);
  if (target === undefined || target.length === 0 || target === linkPath) return;
  await mkdir(dirname(linkPath), { recursive: true });
  const temp = `${linkPath}.${process.pid}.tmp`;
  await rm(temp, { force: true });
  await symlink(target, temp);
  await rename(temp, linkPath);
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
        t('cli.ensureDaemon.versionMismatchBusy', { version: existing.version }),
      );
    }
    let closed = false;
    for (let attempt = 0; attempt < START_MAX_ATTEMPTS; attempt += 1) {
      const probe = await deps.connectSocket(socketPath);
      if (probe === undefined) {
        closed = true;
        break;
      }
      probe.close();
      await deps.wait(POLL_INTERVAL_MS);
    }
    if (!closed) {
      throw new EnsureDaemonError(
        'start_timeout',
        t('cli.ensureDaemon.previousServerStuck'),
      );
    }
  }
  const logPath = join(deps.homeDir, 'server', LOG_FILE);
  deps.spawnServer(socketPath, logPath, agentSocketPath(deps));
  for (let attempt = 0; attempt < START_MAX_ATTEMPTS; attempt += 1) {
    const started = await deps.connectSocket(socketPath);
    if (started !== undefined) {
      return { version: deps.version, stream: started.stream };
    }
    await deps.wait(POLL_INTERVAL_MS);
  }
  throw new EnsureDaemonError(
    'start_timeout',
    t('cli.ensureDaemon.startTimeout', { path: logPath }),
  );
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

export function resolveDetachedArgv(args: readonly string[]): { command: string; args: string[] } {
  const base = detectNativeInstall()
    ? [process.execPath]
    : [process.execPath, ...process.execArgv, process.argv[1]!];
  const [command, ...rest] = base;
  return { command: command ?? process.execPath, args: [...rest, ...args] };
}

export function rotateDaemonLog(logPath: string): void {
  let size: number;
  try {
    size = statSync(logPath).size;
  } catch {
    return;
  }
  if (size < LOG_ROTATE_BYTES) return;
  const previous = `${logPath}.1`;
  try {
    rmSync(previous, { force: true });
    renameSync(logPath, previous);
  } catch {}
}

export const LOG_CAP_POLL_MS = 30_000;

export function enforceLogSizeCap(logPath: string, maxBytes: number): boolean {
  let size: number;
  try {
    size = statSync(logPath).size;
  } catch {
    return false;
  }
  if (size <= maxBytes) return false;
  try {
    truncateSync(logPath, 0);
    return true;
  } catch {
    return false;
  }
}

export function watchLogSize(
  logPath: string,
  maxBytes: number,
  pollMs = LOG_CAP_POLL_MS,
): () => void {
  enforceLogSizeCap(logPath, maxBytes);
  const timer = setInterval(() => {
    enforceLogSizeCap(logPath, maxBytes);
  }, pollMs);
  return () => {
    clearInterval(timer);
  };
}

export function startLogSizeWatchdog(logPath: string, maxBytes: number): void {
  const { command, args } = resolveDetachedArgv([
    'server',
    'log-cap',
    '--path',
    logPath,
    '--max-bytes',
    String(maxBytes),
  ]);
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

function spawnDetachedServer(socketPath: string, logPath: string, agentSocket: string): void {
  const { command, args } = resolveDetachedArgv([
    'server',
    '--socket',
    socketPath,
    '--log-level',
    'info',
    '--managed-by',
    ENSURE_DAEMON_MANAGED_BY,
  ]);
  mkdirSync(dirname(logPath), { recursive: true });
  rotateDaemonLog(logPath);
  const log = openSync(logPath, 'a', 0o600);
  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, SSH_AUTH_SOCK: agentSocket },
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
    if (child.pid === undefined) {
      throw new EnsureDaemonError(
        'start_timeout',
        t('cli.ensureDaemon.spawnFailed', { path: logPath }),
      );
    }
  } finally {
    closeSync(log);
  }
  startLogSizeWatchdog(logPath, LOG_ROTATE_BYTES);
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
): Promise<{ data?: T } | undefined> {
  return new Promise((resolve) => {
    let buffer = '';
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(undefined);
    }, SOCKET_TIMEOUT_MS);
    const onError = (): void => {
      cleanup();
      resolve(undefined);
    };
    const onClose = (): void => {
      cleanup();
      resolve(undefined);
    };
    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      const line = buffer.slice(0, newline).trim();
      cleanup();
      try {
        const frame = JSON.parse(line) as RpcResponseEnvelope;
        if (frame.status !== 200 || typeof frame.body !== 'string') {
          resolve(undefined);
          return;
        }
        resolve(JSON.parse(Buffer.from(frame.body, 'base64').toString('utf8')) as { data?: T });
      } catch {
        resolve(undefined);
      }
    };
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
    socket.write(
      `${JSON.stringify({ type: 'http.req', id, method, path, headers: { host: '127.0.0.1' } })}\n`,
    );
  });
}

async function connectUnixSocket(socketPath: string): Promise<DaemonConnection | undefined> {
  const socket = await new Promise<Duplex | undefined>((resolve) => {
    const client = createConnection(socketPath);
    const timer = setTimeout(() => {
      client.destroy();
      resolve(undefined);
    }, SOCKET_TIMEOUT_MS);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('error', () => {
      clearTimeout(timer);
      client.destroy();
      resolve(undefined);
    });
  });
  if (socket === undefined) return undefined;
  const meta = await rpcCall<{ server_version?: string }>(socket, 'meta', 'GET', '/api/v1/meta');
  if (meta?.data?.server_version === undefined) {
    socket.destroy();
    return undefined;
  }
  return {
    stream: socket,
    version: meta.data.server_version,
    stopIfIdle: async () => {
      const res = await rpcCall<{ ok?: boolean }>(
        socket,
        'stop',
        'POST',
        '/api/v1/shutdown?if_idle=true',
      );
      return res?.data?.ok === true;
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
  return {
    homeDir,
    version: getVersion(),
    sshAuthSock: process.env['SSH_AUTH_SOCK'],
    connectSocket: connectUnixSocket,
    spawnServer: spawnDetachedServer,
    wait: (ms) => sleep(ms),
  };
}

export function registerEnsureDaemonCommand(web: Command): void {
  web
    .command('log-cap', { hidden: true })
    .option('--path <path>')
    .option('--max-bytes <bytes>')
    .action((options: { path?: string; maxBytes?: string }) => {
      const logPath = options.path;
      const maxBytes = Number.parseInt(options.maxBytes ?? '', 10);
      if (
        logPath === undefined ||
        logPath.length === 0 ||
        !Number.isFinite(maxBytes) ||
        maxBytes <= 0
      ) {
        process.exitCode = 1;
        return;
      }
      watchLogSize(logPath, maxBytes);
    });

  web
    .command('ensure-daemon', { hidden: true })
    .description(t('cli.ensureDaemon.commandDescription'))
    .option('--probe', t('cli.ensureDaemon.probeDescription'))
    .action(async (options: { probe?: boolean }) => {
      const { HOST_API_LEVEL, HOST_PROTOCOL_VERSION } = await import('@moonshot-ai/kap-server');
      const report = (payload: Record<string, unknown>): void => {
        process.stdout.write(
          `${ENSURE_DAEMON_MARKER}${JSON.stringify({ protocol: HOST_PROTOCOL_VERSION, api_level: HOST_API_LEVEL, version: getVersion(), ...payload })}\n`,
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
