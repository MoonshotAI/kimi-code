import { readFileSync, unlinkSync } from 'node:fs';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  currentProcessLiveness,
  processStampAlive,
} from '@moonshot-ai/agent-core-v2/_base/utils/processLiveness';

export interface RemoteControlLockInfo {
  readonly pid: number;
  readonly nonce: string;
  readonly localOrigin: string;
  readonly deviceId: string;
  readonly url: string;
  readonly startedAt: number;
  readonly liveness?: string;
}

interface RemoteControlLockDisk {
  readonly pid: number;
  readonly nonce: string;
  readonly local_origin: string;
  readonly device_id: string;
  readonly url: string;
  readonly started_at: number;
  readonly liveness?: string;
}

export class RemoteControlAlreadyRunningError extends Error {
  readonly holder: RemoteControlLockInfo;

  constructor(holder: RemoteControlLockInfo) {
    super(formatRemoteControlAlreadyRunning(holder));
    this.name = 'RemoteControlAlreadyRunningError';
    this.holder = holder;
  }
}

export function formatRemoteControlAlreadyRunning(holder: RemoteControlLockInfo): string {
  return [
    `Remote Control is already running on this machine (pid ${holder.pid}, ${holder.localOrigin}, since ${new Date(holder.startedAt).toLocaleString()}).`,
    `Use the existing link: ${holder.url}`,
    'To start a new one here, stop the other `kimi web --remote-control` process first.',
  ].join('\n');
}

export function remoteControlLockPath(homeDir: string): string {
  return join(homeDir, 'server', 'rc.json');
}

export const REMOTE_CONTROL_LOGOUT_GATE_ORIGIN = 'logout in progress';

export interface RemoteControlLock {
  release(): Promise<void>;
}

interface HeldRemoteControlLock {
  readonly lockPath: string;
  readonly nonce: string;
}

const MAX_ACQUIRE_ATTEMPTS = 3;

const heldLocks = new Set<HeldRemoteControlLock>();

let exitListener: (() => void) | undefined;

export async function acquireRemoteControlLock(
  homeDir: string,
  details: { localOrigin: string; deviceId: string; url: string },
): Promise<RemoteControlLock> {
  const lockPath = remoteControlLockPath(homeDir);
  await mkdir(dirname(lockPath), { recursive: true });
  const liveness = currentProcessLiveness();
  const info: RemoteControlLockInfo = {
    pid: process.pid,
    nonce: hexNonce(),
    localOrigin: details.localOrigin,
    deviceId: details.deviceId,
    url: details.url,
    startedAt: Date.now(),
    ...(liveness === undefined ? {} : { liveness }),
  };
  for (let attempt = 0; ; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx');
      try {
        await handle.writeFile(encodeLock(info));
      } finally {
        await handle.close();
      }
      const held: HeldRemoteControlLock = { lockPath, nonce: info.nonce };
      heldLocks.add(held);
      watchExit();
      return {
        release: async () => {
          await releaseRemoteControlLock(lockPath, info.nonce);
          forgetHeldLock(held);
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= MAX_ACQUIRE_ATTEMPTS) {
        throw error;
      }
      const raw = await readLockFile(lockPath);
      const holder = raw === undefined ? undefined : decodeLock(raw);
      if (holder !== undefined && holderAlive(holder)) {
        throw new RemoteControlAlreadyRunningError(holder);
      }
      if (!(await removeRemoteControlLockFileIfUnchanged(lockPath, raw))) continue;
    }
  }
}

export async function inspectRemoteControlLock(
  homeDir: string,
): Promise<RemoteControlLockInfo | undefined> {
  const lockPath = remoteControlLockPath(homeDir);
  const raw = await readLockFile(lockPath);
  const info = raw === undefined ? undefined : decodeLock(raw);
  if (info === undefined) return undefined;
  if (!holderAlive(info)) {
    await removeRemoteControlLockFileIfUnchanged(lockPath, raw);
    return undefined;
  }
  return info;
}

export async function releaseRemoteControlLockHeldBy(
  homeDir: string,
  pid: number,
): Promise<boolean> {
  const lockPath = remoteControlLockPath(homeDir);
  const raw = await readLockFile(lockPath);
  const info = raw === undefined ? undefined : decodeLock(raw);
  if (info === undefined || info.pid !== pid) return false;
  const removed = await removeRemoteControlLockFileIfUnchanged(lockPath, raw);
  if (removed && pid === process.pid) forgetHeldLocksAt(lockPath);
  return removed;
}

function watchExit(): void {
  if (exitListener !== undefined) return;
  exitListener = releaseHeldLocksOnExit;
  process.on('exit', exitListener);
}

function unwatchExit(): void {
  if (exitListener === undefined) return;
  process.off('exit', exitListener);
  exitListener = undefined;
}

function forgetHeldLock(held: HeldRemoteControlLock): void {
  heldLocks.delete(held);
  if (heldLocks.size === 0) unwatchExit();
}

function forgetHeldLocksAt(lockPath: string): void {
  for (const held of heldLocks) {
    if (held.lockPath === lockPath) heldLocks.delete(held);
  }
  if (heldLocks.size === 0) unwatchExit();
}

function releaseHeldLocksOnExit(): void {
  for (const held of heldLocks) {
    releaseRemoteControlLockSync(held.lockPath, held.nonce);
  }
  heldLocks.clear();
  unwatchExit();
}

function releaseRemoteControlLockSync(lockPath: string, nonce: string): void {
  let raw: string;
  try {
    raw = readFileSync(lockPath, 'utf8');
  } catch {
    return;
  }
  const info = decodeLock(raw);
  if (info === undefined || info.nonce !== nonce) return;
  try {
    unlinkSync(lockPath);
  } catch {
    return;
  }
}

async function releaseRemoteControlLock(lockPath: string, nonce: string): Promise<void> {
  const raw = await readLockFile(lockPath);
  const info = raw === undefined ? undefined : decodeLock(raw);
  if (info === undefined || info.nonce !== nonce) return;
  await removeRemoteControlLockFileIfUnchanged(lockPath, raw);
}

export async function removeRemoteControlLockFileIfUnchanged(
  lockPath: string,
  expectedRaw: string | undefined,
): Promise<boolean> {
  const current = await readLockFile(lockPath);
  if (current !== expectedRaw) return false;
  await removeFile(lockPath);
  return true;
}

async function readLockFile(lockPath: string): Promise<string | undefined> {
  try {
    return await readFile(lockPath, 'utf8');
  } catch {
    return undefined;
  }
}

function hexNonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

function encodeLock(info: RemoteControlLockInfo): string {
  const disk: RemoteControlLockDisk = {
    pid: info.pid,
    nonce: info.nonce,
    local_origin: info.localOrigin,
    device_id: info.deviceId,
    url: info.url,
    started_at: info.startedAt,
    ...(info.liveness === undefined ? {} : { liveness: info.liveness }),
  };
  return JSON.stringify(disk);
}

function decodeLock(raw: string): RemoteControlLockInfo | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<RemoteControlLockDisk>;
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.nonce === 'string' &&
      typeof parsed.local_origin === 'string' &&
      typeof parsed.device_id === 'string' &&
      typeof parsed.url === 'string' &&
      typeof parsed.started_at === 'number'
    ) {
      return {
        pid: parsed.pid,
        nonce: parsed.nonce,
        localOrigin: parsed.local_origin,
        deviceId: parsed.device_id,
        url: parsed.url,
        startedAt: parsed.started_at,
        ...(typeof parsed.liveness === 'string' && parsed.liveness.length > 0
          ? { liveness: parsed.liveness }
          : {}),
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function removeFile(lockPath: string): Promise<void> {
  try {
    await unlink(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function holderAlive(holder: RemoteControlLockInfo): boolean {
  return processStampAlive({
    pid: holder.pid,
    startedAt: holder.startedAt,
    ...(holder.liveness === undefined ? {} : { liveness: holder.liveness }),
  });
}
