import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { t } from '#/i18n';

import { acquireLock, resolveDetachedArgv, startLogSizeWatchdog } from '../web/ensure-daemon';
import {
  SuperAgentApiError,
  type SuperAgentApi,
  type SuperAgentServer,
  type SuperAgentStatus,
} from './client';

export const SUPERAGENT_ENV = 'KIMI_CODE_EXPERIMENTAL_SUPERAGENT';

const LOG_FILE = 'daemon.log';
const PID_FILE = 'daemon.pid';
const LOCK_FILE = 'start.lock';

export const SUPERAGENT_LOG_MAX_BYTES = 8 * 1024 * 1024;

export interface DaemonRecord {
  readonly pid: number;
  readonly origin: string;
  readonly startedAt: number;
}

export interface DaemonRuntime {
  readonly logPath: string;
  spawn(port: number, cwd: string, env: NodeJS.ProcessEnv): number | undefined;
  readRecord(): Promise<DaemonRecord | undefined>;
  writeRecord(record: DaemonRecord): Promise<void>;
  clearRecord(): Promise<void>;
  tailLog(lines: number): Promise<string | undefined>;
  lock(): Promise<() => Promise<void>>;
}

export interface WaitForSuperAgentInput {
  readonly homeDir: string;
  readonly pid: number;
  readonly logPath: string;
  readonly timeoutMs: number;
  readonly intervalMs: number;
  readonly listServers: (homeDir: string) => Promise<readonly SuperAgentServer[]>;
  readonly resolveToken: (homeDir: string) => string | undefined;
  readonly connect: (origin: string, token: string) => SuperAgentApi;
  readonly sleep: (ms: number) => Promise<void>;
}

export class DaemonStartTimeoutError extends Error {
  constructor(readonly logPath: string) {
    super(t('cli.ensureDaemon.startTimeout', { path: logPath }));
    this.name = 'DaemonStartTimeoutError';
  }
}

export function superAgentDaemonDir(homeDir: string): string {
  return join(homeDir, 'superagent');
}

export function daemonLogPath(homeDir: string): string {
  return join(superAgentDaemonDir(homeDir), LOG_FILE);
}

export function daemonPidPath(homeDir: string): string {
  return join(superAgentDaemonDir(homeDir), PID_FILE);
}

export function daemonLockPath(homeDir: string): string {
  return join(superAgentDaemonDir(homeDir), LOCK_FILE);
}

export function daemonWebArgs(port: number): string[] {
  return ['web', '--port', String(port), '--no-open', '--log-level', 'info', '--log-to-stderr'];
}

export function openSuperAgentDaemonLog(logPath: string): number {
  mkdirSync(dirname(logPath), { recursive: true });
  return openSync(logPath, 'a', 0o600);
}

export function spawnSuperAgentDaemon(input: {
  readonly homeDir: string;
  readonly port: number;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}): number | undefined {
  const logPath = daemonLogPath(input.homeDir);
  const { command, args } = resolveDetachedArgv(daemonWebArgs(input.port));
  const log = openSuperAgentDaemonLog(logPath);
  try {
    const child = spawn(command, args, {
      cwd: input.cwd,
      detached: true,
      stdio: ['ignore', 'ignore', log],
      env: { ...input.env, [SUPERAGENT_ENV]: '1' },
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
    startLogSizeWatchdog(logPath, SUPERAGENT_LOG_MAX_BYTES);
    return child.pid;
  } finally {
    closeSync(log);
  }
}

export async function readLogTail(logPath: string, lines: number): Promise<string | undefined> {
  if (lines <= 0) return '';
  let text: string;
  try {
    text = await readFile(logPath, 'utf8');
  } catch {
    return;
  }
  const entries = text.split('\n');
  if (entries.at(-1) === '') entries.pop();
  return entries.slice(-lines).join('\n');
}

export async function readDaemonRecord(homeDir: string): Promise<DaemonRecord | undefined> {
  let raw: string;
  try {
    raw = await readFile(daemonPidPath(homeDir), 'utf8');
  } catch {
    return;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<DaemonRecord>;
    if (
      typeof parsed.pid !== 'number' ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.origin !== 'string' ||
      typeof parsed.startedAt !== 'number'
    ) {
      return undefined;
    }
    return { pid: parsed.pid, origin: parsed.origin, startedAt: parsed.startedAt };
  } catch {
    return undefined;
  }
}

export async function writeDaemonRecord(homeDir: string, record: DaemonRecord): Promise<void> {
  const path = daemonPidPath(homeDir);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

export async function clearDaemonRecord(homeDir: string): Promise<void> {
  await rm(daemonPidPath(homeDir), { force: true });
}

export function createDaemonRuntime(homeDir: string): DaemonRuntime {
  return {
    logPath: daemonLogPath(homeDir),
    spawn(port, cwd, env) {
      return spawnSuperAgentDaemon({ homeDir, port, cwd, env });
    },
    readRecord: () => readDaemonRecord(homeDir),
    writeRecord: (record) => writeDaemonRecord(homeDir, record),
    clearRecord: () => clearDaemonRecord(homeDir),
    tailLog: (lines) => readLogTail(daemonLogPath(homeDir), lines),
    lock: () =>
      acquireLock(
        daemonLockPath(homeDir),
        (ms) =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, ms);
          }),
      ),
  };
}

export async function waitForSuperAgent(
  input: WaitForSuperAgentInput,
): Promise<{ origin: string; status: SuperAgentStatus }> {
  const deadline = Date.now() + input.timeoutMs;
  for (;;) {
    const servers = await input.listServers(input.homeDir).catch(() => []);
    const mine = servers.find((server) => server.pid === input.pid);
    if (mine !== undefined) {
      const token = input.resolveToken(input.homeDir);
      if (token !== undefined) {
        try {
          const status = await input.connect(mine.origin, token).status();
          if (status.started) return { origin: mine.origin, status };
        } catch (error) {
          if (error instanceof SuperAgentApiError) throw error;
        }
      }
    }
    if (Date.now() >= deadline) throw new DaemonStartTimeoutError(input.logPath);
    await input.sleep(input.intervalMs);
  }
}
