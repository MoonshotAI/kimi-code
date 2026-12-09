import { spawn as spawnProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { detectNativeInstall } from '#/cli/update/source';
import { t } from '#/i18n';
import { getNativeRuntimeFile } from '#/native/native-assets';
import { getDataDir } from '#/utils/paths';

import { SUPERAGENT_HOST_ASSET } from '../../../scripts/native/manifest.mjs';
import {
  SuperAgentApiError,
  type SuperAgentClient,
  type SuperAgentEvaluationFilter,
  type SuperAgentPolicyPatch,
  type SuperAgentTicketFilter,
} from '../commands/superagent';
import { SUPERAGENT_DAEMON_ORIGIN } from '../constant/superagent';

const BINARY_NAME =
  process.platform === 'win32' ? 'kimi-superagent-host.exe' : 'kimi-superagent-host';
const LEASE_TTL_MS = 15_000;
const GRACE_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
const CONNECT_ATTEMPTS = 40;
const CONNECT_RETRY_MS = 150;
const STATUS_PROBE_ATTEMPTS = 12;
const STATUS_PROBE_RETRY_MS = 300;
const SPAWN_COOLDOWN_MS = 120_000;
const KEY_READ_ATTEMPTS = 20;
const KEY_READ_RETRY_MS = 150;

const lastSpawnAt = new Map<string, number>();

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function packageRoot(): string {
  let dir = import.meta.dir;
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return import.meta.dir;
}

export function resolveEmbeddedSuperAgentHostBinary(): string | undefined {
  try {
    const path = getNativeRuntimeFile(SUPERAGENT_HOST_ASSET.key);
    return path !== null && existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

export function resolveSuperAgentHostBinary(): string | undefined {
  const override = process.env['KIMI_SUPERAGENT_HOST_BINARY'];
  if (override !== undefined && override.length > 0 && existsSync(override)) return override;
  const root = packageRoot();
  const target = `${process.platform}-${process.arch}`;
  const execDir = dirname(process.execPath);
  const candidates = [
    join(root, 'native', 'superagent-host', target, BINARY_NAME),
    join(root, 'native', 'superagent-host', BINARY_NAME),
    join(execDir, 'superagent-host', BINARY_NAME),
    join(execDir, BINARY_NAME),
    join(root, 'rust', 'target', 'release', BINARY_NAME),
    join(root, 'rust', 'target', 'debug', BINARY_NAME),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? resolveEmbeddedSuperAgentHostBinary();
}

function endpointHash(homeDir: string, workDir: string): string {
  return createHash('sha256')
    .update(`${homeDir}\u0000${resolve(workDir)}`)
    .digest('hex')
    .slice(0, 16);
}

export function superAgentHostEndpoint(homeDir: string, workDir: string): string {
  const hash = endpointHash(homeDir, workDir);
  if (process.platform === 'win32') return `\\\\.\\pipe\\kimi-superagent-${hash}`;
  const direct = join(homeDir, 'superagent', `host-${hash}.sock`);
  if (Buffer.byteLength(direct) <= 100) return direct;
  const runtimeDir = process.env['XDG_RUNTIME_DIR'];
  const short = `kimi-sa-${hash.slice(0, 12)}.sock`;
  if (runtimeDir !== undefined && runtimeDir.length > 0) {
    const candidate = join(runtimeDir, short);
    if (Buffer.byteLength(candidate) <= 100) return candidate;
  }
  const home = join(homeDir, short);
  return Buffer.byteLength(home) <= 100 ? home : join(tmpdir(), short);
}

export function superAgentHostKeyFile(homeDir: string, workDir: string): string {
  return join(homeDir, 'superagent', `host-${endpointHash(homeDir, workDir)}.key`);
}

function errorForFrame(frame: Record<string, unknown>): Error {
  const error = frame['error'];
  const message =
    typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : t('tui.superagent.daemonError');
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  const numeric = typeof code === 'string' && /^\d+$/.test(code) ? Number(code) : undefined;
  return numeric === undefined ? new Error(message) : new SuperAgentApiError(numeric, message);
}

function transportError(error: unknown): Error {
  const failure = error instanceof Error ? error : new Error(String(error));
  Object.defineProperty(failure, 'transport', { value: true, enumerable: true });
  return failure;
}

class DaemonConnection {
  private nextId = 1;
  private buffer = '';
  private readonly pending = new Map<number, PendingRequest>();
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private leaseId: string | undefined;
  private closed = false;

  constructor(
    private readonly socket: Socket,
    private readonly key: string,
  ) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.onData(chunk);
    });
    socket.on('close', () => {
      this.failAll(transportError(new Error(t('tui.superagent.daemonClosed'))));
    });
    socket.on('error', () => {
      this.failAll(transportError(new Error(t('tui.superagent.daemonConnectionFailed'))));
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const index = this.buffer.indexOf('\n');
      if (index < 0) return;
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line.length === 0) continue;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const id = typeof frame['id'] === 'number' ? frame['id'] : undefined;
      if (id === undefined) continue;
      const entry = this.pending.get(id);
      if (entry === undefined) continue;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (frame['ok'] === true) entry.resolve(frame['data'] ?? null);
      else entry.reject(errorForFrame(frame));
    }
  }

  private failAll(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  request(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(transportError(new Error(t('tui.superagent.daemonConnectionClosed'))));
    }
    return this.send(method, params, timeoutMs);
  }

  private send(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(transportError(new Error(t('tui.superagent.daemonTimeout', { method }))));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const frame = JSON.stringify({ id, method, params, auth: this.key });
      this.socket.write(frame + '\n', (error) => {
        if (error === undefined || error === null) return;
        const entry = this.pending.get(id);
        if (entry === undefined) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        reject(transportError(error));
      });
    });
  }

  async acquireLease(): Promise<void> {
    const data = (await this.request('lease.acquire', {}, 5_000)) as {
      readonly lease_id?: unknown;
      readonly heartbeat_ms?: unknown;
    };
    if (typeof data.lease_id !== 'string') {
      throw new Error(t('tui.superagent.daemonNoLease'));
    }
    this.leaseId = data.lease_id;
    const interval =
      typeof data.heartbeat_ms === 'number' && data.heartbeat_ms > 0 ? data.heartbeat_ms : 5_000;
    this.heartbeat = setInterval(() => {
      void this.renew();
    }, interval);
    this.heartbeat.unref?.();
  }

  private async renew(): Promise<void> {
    if (this.closed || this.leaseId === undefined) return;
    try {
      await this.request('lease.renew', { lease_id: this.leaseId }, 5_000);
    } catch {}
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat !== undefined) clearInterval(this.heartbeat);
    try {
      if (this.leaseId !== undefined) {
        await this.send('lease.release', { lease_id: this.leaseId }, 2_000);
      }
    } catch {}
    this.socket.end();
    this.socket.destroy();
  }
}

function connectEndpoint(endpoint: string, timeoutMs = 2_000): Promise<Socket | undefined> {
  return new Promise<Socket | undefined>((resolve) => {
    const socket = createConnection(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(undefined);
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

function hostChildArgv(): string[] {
  if (detectNativeInstall()) return [process.execPath, 'superagent', 'host', '--stdio'];
  const entry = process.argv[1];
  return entry === undefined || entry.length === 0
    ? [process.execPath, 'superagent', 'host', '--stdio']
    : [process.execPath, ...process.execArgv, entry, 'superagent', 'host', '--stdio'];
}

function spawnDaemon(
  binary: string,
  endpoint: string,
  cwd: string,
  childArgv: readonly string[],
  keyFile: string,
): void {
  const argv = childArgv.length > 0 ? [...childArgv] : hostChildArgv();
  const logPath = join(getDataDir(), 'superagent', 'host.log');
  let log: number | undefined;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    log = openSync(logPath, 'a');
  } catch {
    log = undefined;
  }
  const child = spawnProcess(
    binary,
    [
      '--endpoint',
      endpoint,
      '--cwd',
      cwd,
      '--key-file',
      keyFile,
      '--child',
      argv[0] ?? process.execPath,
      ...argv.slice(1).flatMap((arg) => ['--child-arg', arg]),
      '--lease-ttl-ms',
      String(LEASE_TTL_MS),
      '--grace-ms',
      String(GRACE_MS),
    ],
    { detached: true, stdio: ['ignore', 'ignore', log ?? 'ignore'], windowsHide: true },
  );
  child.on('error', () => {});
  child.unref();
  if (log !== undefined) {
    try {
      closeSync(log);
    } catch {}
  }
}

function createDaemonClient(connection: DaemonConnection): SuperAgentClient {
  const call = <T>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
    connection.request(method, params) as Promise<T>;
  return {
    origin: SUPERAGENT_DAEMON_ORIGIN,
    status: () => call('superagent.status'),
    listTickets: (filter: SuperAgentTicketFilter = {}) =>
      call('superagent.list_tickets', { ...filter }),
    listSpaces: () => call('superagent.list_spaces'),
    ticket: (ticketId) => call('superagent.ticket', { ticketId }),
    listSources: () => call('superagent.list_sources'),
    pollSource: (sourceId) => call('superagent.poll_source', { sourceId }),
    health: () => call('superagent.health'),
    policy: () => call('superagent.policy'),
    updatePolicy: (patch: SuperAgentPolicyPatch) =>
      call('superagent.update_policy', patch as unknown as Record<string, unknown>),
    resetPolicy: () => call('superagent.reset_policy'),
    listEvaluations: (filter: SuperAgentEvaluationFilter = {}) =>
      call('superagent.list_evaluations', { ...filter }),
    stopTicket: (ticketId) => call('superagent.stop_ticket', { ticketId }),
    retryTicket: (ticketId) => call('superagent.retry_ticket', { ticketId }),
    resumeTicket: (ticketId) => call('superagent.resume_ticket', { ticketId }),
    answerTicket: (ticketId, answer, attentionId) =>
      call('superagent.answer_ticket', {
        ticketId,
        answer,
        ...(attentionId === undefined ? {} : { attentionId }),
      }),
    pause: async () => {
      await call('superagent.pause');
    },
    resume: async () => {
      await call('superagent.resume');
    },
  };
}

export interface SuperAgentDaemonOptions {
  readonly homeDir?: string;
  readonly workDir: () => string;
  readonly binaryPath?: string;
  readonly childArgv?: readonly string[];
  readonly spawn?: (
    binary: string,
    endpoint: string,
    cwd: string,
    childArgv: readonly string[],
    keyFile: string,
  ) => void;
  readonly connect?: (endpoint: string) => Promise<Socket | undefined>;
  readonly wait?: (ms: number) => Promise<void>;
}

export interface SuperAgentDaemonHandle {
  readonly client: SuperAgentClient;
  close(): Promise<void>;
}

async function readHostKey(
  keyFile: string,
  wait: (ms: number) => Promise<void>,
): Promise<string | undefined> {
  for (let attempt = 0; attempt < KEY_READ_ATTEMPTS; attempt += 1) {
    try {
      const key = readFileSync(keyFile, 'utf8').trim();
      if (key.length > 0) return key;
    } catch {}
    await wait(KEY_READ_RETRY_MS);
  }
  return undefined;
}

export async function openSuperAgentDaemon(
  options: SuperAgentDaemonOptions,
): Promise<SuperAgentDaemonHandle | undefined> {
  const binary = options.binaryPath ?? resolveSuperAgentHostBinary();
  if (binary === undefined) return undefined;
  const homeDir = options.homeDir ?? getDataDir();
  const endpoint = superAgentHostEndpoint(homeDir, options.workDir());
  const keyFile = superAgentHostKeyFile(homeDir, options.workDir());
  const connect = options.connect ?? connectEndpoint;
  const spawn = options.spawn ?? spawnDaemon;
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  let socket = await connect(endpoint);
  if (socket === undefined) {
    const last = lastSpawnAt.get(endpoint);
    if (last !== undefined && Date.now() - last < SPAWN_COOLDOWN_MS) return undefined;
    lastSpawnAt.set(endpoint, Date.now());
    spawn(binary, endpoint, options.workDir(), options.childArgv ?? [], keyFile);
    for (let attempt = 0; attempt < CONNECT_ATTEMPTS && socket === undefined; attempt += 1) {
      await wait(CONNECT_RETRY_MS);
      socket = await connect(endpoint);
    }
  }
  if (socket === undefined) return undefined;
  lastSpawnAt.delete(endpoint);

  const key = await readHostKey(keyFile, wait);
  if (key === undefined) {
    socket.destroy();
    return undefined;
  }

  const connection = new DaemonConnection(socket, key);
  try {
    await connection.acquireLease();
    let ready = false;
    for (let attempt = 0; attempt < STATUS_PROBE_ATTEMPTS && !ready; attempt += 1) {
      try {
        await connection.request('superagent.status', {}, 10_000);
        ready = true;
      } catch {
        await wait(STATUS_PROBE_RETRY_MS);
      }
    }
    if (!ready) throw new Error(t('tui.superagent.daemonNoRuntime'));
  } catch {
    await connection.close();
    return undefined;
  }

  return { client: createDaemonClient(connection), close: () => connection.close() };
}
