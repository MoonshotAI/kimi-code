import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname } from 'node:path';

export const SUPERAGENT_LOCK_STALE_MS = 15_000;
export const SUPERAGENT_LOCK_HEARTBEAT_MS = 5_000;
export const SUPERAGENT_LOCK_POLL_MS = 25;
export const SUPERAGENT_LOCK_TIMEOUT_MS = SUPERAGENT_LOCK_STALE_MS + 5_000;

export type SuperAgentLockErrorCode = 'superagent.locked';

export interface SuperAgentLockHolder {
  readonly pid: number;
  readonly host: string;
  readonly token: string;
  readonly at: number;
  readonly heartbeat?: string;
}

export class SuperAgentLockError extends Error {
  readonly code: SuperAgentLockErrorCode = 'superagent.locked';
  readonly holder?: SuperAgentLockHolder;

  constructor(message: string, holder?: SuperAgentLockHolder) {
    super(message);
    this.name = 'SuperAgentLockError';
    this.holder = holder;
  }
}

export interface SuperAgentLockOptions {
  readonly staleMs?: number;
  readonly heartbeatMs?: number;
  readonly acquireTimeoutMs?: number;
  readonly pollMs?: number;
  readonly pid?: number;
  readonly host?: string;
  readonly now?: () => number;
}

export interface HeldSuperAgentLock {
  readonly path: string;
  readonly token: string;
  assertHeld(): Promise<void>;
  refresh(): Promise<void>;
  release(): Promise<void>;
}

interface LockTiming {
  readonly staleMs: number;
  readonly heartbeatMs: number;
  readonly acquireTimeoutMs: number;
  readonly pollMs: number;
  readonly pid: number;
  readonly host: string;
  readonly now: () => number;
}

interface LockFileSnapshot {
  readonly raw: string;
  readonly holder?: SuperAgentLockHolder;
}

const RETRYABLE_REMOVE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function timingOf(options: SuperAgentLockOptions): LockTiming {
  return {
    staleMs: options.staleMs ?? SUPERAGENT_LOCK_STALE_MS,
    heartbeatMs: options.heartbeatMs ?? SUPERAGENT_LOCK_HEARTBEAT_MS,
    acquireTimeoutMs: options.acquireTimeoutMs ?? SUPERAGENT_LOCK_TIMEOUT_MS,
    pollMs: options.pollMs ?? SUPERAGENT_LOCK_POLL_MS,
    pid: options.pid ?? process.pid,
    host: options.host ?? hostname(),
    now: options.now ?? Date.now,
  };
}

function parseHolder(raw: string): SuperAgentLockHolder | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  if (!isRecord(parsed)) return undefined;
  const pid = parsed['pid'];
  const host = parsed['host'];
  const token = parsed['token'];
  const at = parsed['at'];
  const heartbeat = parsed['heartbeat'];
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (typeof host !== 'string' || host.length === 0) return undefined;
  if (typeof token !== 'string' || token.length === 0) return undefined;
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined;
  if (heartbeat !== undefined && typeof heartbeat !== 'string') return undefined;
  return heartbeat === undefined ? { pid, host, token, at } : { pid, host, token, at, heartbeat };
}

async function removePath(path: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(path, { force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return;
      lastError = error;
      if (code === undefined || !RETRYABLE_REMOVE_CODES.has(code)) break;
      await sleep(10);
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error(`failed to remove ${path}`, { cause: lastError });
}

async function readLockFile(path: string): Promise<LockFileSnapshot | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const holder = parseHolder(raw);
  return holder === undefined ? { raw } : { raw, holder };
}

async function createLockFile(
  path: string,
  timing: LockTiming,
): Promise<SuperAgentLockHolder | undefined> {
  const token = randomUUID();
  const heartbeat = timing.heartbeatMs > 0 ? `${path}.heartbeat-${token}` : undefined;
  const holder: SuperAgentLockHolder = {
    pid: timing.pid,
    host: timing.host,
    token,
    at: timing.now(),
    ...(heartbeat === undefined ? {} : { heartbeat }),
  };
  try {
    await writeFile(path, `${JSON.stringify(holder)}\n`, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
    try {
      await removePath(path);
    } catch (cleanupError) {
      throw new SuperAgentLockError(
        `failed to write the superagent lock ${path}: ${messageOf(error)}; removing the partial lock also failed: ${messageOf(cleanupError)}`,
        holder,
      );
    }
    throw error;
  }
  if (heartbeat !== undefined) {
    try {
      await writeFile(heartbeat, token, 'utf8');
    } catch (error) {
      await removePath(path);
      throw new SuperAgentLockError(
        `created the superagent lock ${path} but failed to create its heartbeat ${heartbeat}: ${messageOf(error)}`,
        holder,
      );
    }
  }
  return holder;
}

async function holderAgeMs(holder: SuperAgentLockHolder, timing: LockTiming): Promise<number> {
  let last = holder.at;
  if (holder.heartbeat !== undefined) {
    try {
      const beat = await stat(holder.heartbeat);
      if (beat.mtimeMs > last) last = beat.mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return timing.now() - last;
}

async function fileAgeMs(path: string, timing: LockTiming): Promise<number | undefined> {
  try {
    return timing.now() - (await stat(path)).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function reclaimLock(path: string, observedRaw: string): Promise<boolean> {
  const quarantine = `${path}.stale-${randomUUID()}`;
  try {
    await rename(path, quarantine);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  let moved: string;
  try {
    moved = await readFile(quarantine, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  if (moved !== observedRaw) {
    try {
      await link(quarantine, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    await removePath(quarantine);
    return false;
  }
  const holder = parseHolder(moved);
  if (holder?.heartbeat !== undefined) await removePath(holder.heartbeat);
  await removePath(quarantine);
  return true;
}

function holdLock(
  path: string,
  holder: SuperAgentLockHolder,
  timing: LockTiming,
): HeldSuperAgentLock {
  let released = false;
  let lost = false;
  let heartbeatError: unknown;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stopTimer = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const refresh = async (): Promise<void> => {
    if (released || lost) return;
    const current = await readLockFile(path);
    if (current?.holder?.token !== holder.token) {
      lost = true;
      stopTimer();
      return;
    }
    if (holder.heartbeat !== undefined) {
      const now = new Date(timing.now());
      try {
        await utimes(holder.heartbeat, now, now);
      } catch (error) {
        lost = true;
        heartbeatError = error;
        stopTimer();
        throw error;
      }
    }
  };

  const assertHeld = async (): Promise<void> => {
    if (released) {
      throw new SuperAgentLockError(
        `the superagent lock ${path} was already released by this holder`,
        holder,
      );
    }
    if (lost) {
      const detail =
        heartbeatError === undefined ? '' : `: heartbeat failed (${messageOf(heartbeatError)})`;
      throw new SuperAgentLockError(
        `this holder lost the superagent lock ${path}${detail}`,
        holder,
      );
    }
    const current = await readLockFile(path);
    if (current?.holder?.token !== holder.token) {
      lost = true;
      stopTimer();
      throw new SuperAgentLockError(
        `another process holds the superagent lock ${path}`,
        current?.holder,
      );
    }
  };

  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    stopTimer();
    const current = await readLockFile(path);
    if (current?.holder?.token === holder.token) await removePath(path);
    if (holder.heartbeat !== undefined) await removePath(holder.heartbeat);
  };

  if (timing.heartbeatMs > 0) {
    timer = setInterval(() => {
      refresh().catch((error: unknown) => {
        lost = true;
        heartbeatError = error;
        stopTimer();
      });
    }, timing.heartbeatMs);
    timer.unref();
  }

  return { path, token: holder.token, assertHeld, refresh, release };
}

export async function acquireSuperAgentLock(
  path: string,
  options: SuperAgentLockOptions = {},
): Promise<HeldSuperAgentLock> {
  const timing = timingOf(options);
  await mkdir(dirname(path), { recursive: true });
  const deadline = timing.now() + timing.acquireTimeoutMs;
  for (;;) {
    const created = await createLockFile(path, timing);
    if (created !== undefined) return holdLock(path, created, timing);
    const current = await readLockFile(path);
    if (current === undefined) continue;
    const age =
      current.holder === undefined
        ? await fileAgeMs(path, timing)
        : await holderAgeMs(current.holder, timing);
    if (age !== undefined && age >= timing.staleMs) {
      const reclaimed = await reclaimLock(path, current.raw);
      if (reclaimed) continue;
    }
    if (timing.now() >= deadline) {
      const detail =
        current.holder === undefined
          ? 'the lock file is unreadable'
          : `held by pid ${String(current.holder.pid)} on ${current.holder.host} since ${new Date(current.holder.at).toISOString()}`;
      throw new SuperAgentLockError(
        `timed out after ${String(timing.acquireTimeoutMs)}ms waiting for the superagent lock ${path} (${detail})`,
        current.holder,
      );
    }
    await sleep(timing.pollMs);
  }
}
