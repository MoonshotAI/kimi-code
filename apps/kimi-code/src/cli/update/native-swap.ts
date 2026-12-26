import { spawn } from 'node:child_process';
import { copyFile, readdir, readFile, rename, rmdir, stat, unlink, utimes } from 'node:fs/promises';
import { constants as osConstants } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { log } from '@moonshot-ai/kimi-code-sdk/lite';
import { takeProgramResumeToken } from '@moonshot-ai/pi-tui';

import {
  KIMI_CODE_NATIVE_STAGED_STATE_FILE_NAME,
  KIMI_CODE_UPDATE_REEXEC_ENV,
} from '#/constant/app';

import { readUpdateInstallState, writeUpdateInstallState } from './install-state';
import {
  hashFileSha256,
  parseStagedNativeUpdate,
  readStagedNativeUpdate,
  stagedExePath,
  type StagedNativeUpdate,
} from './native-stage';
import { isAutoUpdateDisabledByEnv, shouldAutoInstallUpdates } from './preflight';
import { decideUpdate } from './select';
import { getNativeStagedStateFile, getNativeStagingDir } from '#/utils/paths';
import { createFileIfAbsent } from '#/utils/persistence';

export interface NativeSwapDeps {
  readonly exePath: string;
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly currentVersion: string;
  readonly isNative: boolean;
  readonly spawnImpl?: typeof spawn;
  readonly exitImpl?: (code: number) => void;
}

export interface SpawnedChild {
  once(event: 'error', listener: (error: Error) => void): void;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
}

function isTruthy(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
  );
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: string }).code === 'EEXIST'
  );
}

const WINDOWS_LOCK_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EPERM', 'EACCES']);
const SWAP_RETRY_DELAYS_MS: readonly number[] = [50, 200, 450, 1300];
const SWAP_ATTEMPTS = 2;
const ROLLBACK_RETRY_DELAYS_MS: readonly number[] = [50, 200, 450];

function isTransientWindowsLock(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: string }).code : undefined;
  return process.platform === 'win32' && code !== undefined && WINDOWS_LOCK_CODES.has(code);
}

const SWAP_CLAIM_STALE_MS = 5 * 60 * 1000;

const SWAP_MUTEX_STALE_MS = 60_000;

const STAGED_PUBLISH_GRACE_MS = 60_000;

const SMOKE_CHECK_TIMEOUT_MS = process.platform === 'win32' ? 30_000 : 15_000;

function logSwap(message: string, payload: Record<string, unknown>): void {
  try {
    log.info(`native update swap: ${message}`, payload);
  } catch {}
}

async function recordSwapFailure(version: string): Promise<void> {
  try {
    const state = await readUpdateInstallState();
    const attempts =
      (state.lastFailure?.version === version ? state.lastFailure.attempts : 0) + 1;
    await writeUpdateInstallState({
      ...state,
      active: null,
      lastFailure: { version, failedAt: new Date().toISOString(), attempts },
    });
  } catch {}
}

function smokeCheck(
  exePath: string,
  staged: StagedNativeUpdate,
  env: NodeJS.ProcessEnv,
  spawnImpl: typeof spawn,
): Promise<boolean> {
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const smokeEnv: NodeJS.ProcessEnv = { ...env };
    takeProgramResumeToken(smokeEnv);
    let child: SpawnedChild & { readonly stdout?: NodeJS.ReadableStream | null; kill(): void };
    try {
      child = spawnImpl(exePath, ['--version'], {
        env: smokeEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }) as unknown as typeof child;
    } catch {
      finish(false);
      return;
    }
    const timeout = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(false);
    }, SMOKE_CHECK_TIMEOUT_MS);
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.once('error', () => {
      clearTimeout(timeout);
      finish(false);
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      finish(code === 0 && stdout.trim() === staged.version);
    });
  });
}

interface ClaimedStaged {
  readonly staged: StagedNativeUpdate;
  readonly claimedPath: string;
}

async function claimStagedUpdate(exePath: string): Promise<ClaimedStaged | null> {
  const stateFile = getNativeStagedStateFile(exePath);
  const claimedPath = `${stateFile}.swap-${process.pid}`;
  const before = await stat(stateFile).catch(() => null);
  const youngAtClaim =
    before === null || Date.now() - before.mtimeMs <= STAGED_PUBLISH_GRACE_MS;
  try {
    await utimes(stateFile, new Date(), new Date()).catch(() => {});
    await rename(stateFile, claimedPath);
  } catch {
    return null;
  }
  const staged = await readStagedNativeUpdate(exePath, claimedPath);
  if (staged === null) {
    const raw = await readFile(claimedPath, 'utf-8').catch(() => null);
    const wellFormed = raw !== null && parseStagedNativeUpdate(raw) !== null;
    if (!wellFormed && youngAtClaim) {
      await rename(claimedPath, stateFile).catch(() => {});
      return null;
    }
    await unlink(claimedPath).catch(() => {});
    return null;
  }
  return { staged, claimedPath };
}

async function restoreClaimedUpdate(exePath: string, claimedPath: string): Promise<void> {
  const content = await readFile(claimedPath, 'utf-8').catch(() => null);
  if (content === null) {
    await unlink(claimedPath).catch(() => {});
    return;
  }
  try {
    await createFileIfAbsent(getNativeStagedStateFile(exePath), content);
  } catch (error) {
    if (!isAlreadyExists(error)) return;
  }
  await unlink(claimedPath).catch(() => {});
}

async function discardClaimedUpdate(claimedPath: string): Promise<void> {
  await unlink(claimedPath).catch(() => {});
}

async function untilUnlocked(
  move: () => Promise<void>,
  delays: readonly number[],
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await move();
      return;
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !isTransientWindowsLock(error)) throw error;
      await sleep(delay);
    }
  }
}

function swapBackupStem(exePath: string): string {
  return join(getNativeStagingDir(exePath), `swap-${basename(exePath)}`);
}

async function rollback(bakPath: string, exePath: string): Promise<'moved' | 'copied' | 'failed'> {
  try {
    await untilUnlocked(() => rename(bakPath, exePath), ROLLBACK_RETRY_DELAYS_MS);
    return 'moved';
  } catch (error) {
    logSwap('failed to move the previous exe back, copying it', { exePath, bakPath, error: String(error) });
  }
  const copyPath = `${swapBackupStem(exePath)}.${Date.now()}.bak`;
  try {
    await copyFile(bakPath, copyPath);
    await untilUnlocked(() => rename(copyPath, exePath), ROLLBACK_RETRY_DELAYS_MS);
    return 'copied';
  } catch (error) {
    logSwap('failed to put the previous exe back', { exePath, bakPath, error: String(error) });
    await unlink(copyPath).catch(() => {});
    return 'failed';
  }
}

export interface SwapMutexHandle {
  release(): Promise<void>;
}

async function acquireSwapMutex(stagingDir: string): Promise<SwapMutexHandle | null> {
  const mutexPath = join(stagingDir, 'swap.lock');
  const marker = `${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await createFileIfAbsent(mutexPath, marker);
    } catch (error) {
      if (!isAlreadyExists(error)) {
        return null;
      }
      if (attempt === 1) return null;
      const info = await stat(mutexPath).catch(() => null);
      if (info !== null && Date.now() - info.mtimeMs <= SWAP_MUTEX_STALE_MS) return null;
      await unlink(mutexPath).catch(() => {});
      continue;
    }
    const published = await readFile(mutexPath, 'utf-8').catch(() => null);
    if (published !== marker) return null;
    return {
      release: async (): Promise<void> => {
        const current = await readFile(mutexPath, 'utf-8').catch(() => null);
        if (current !== marker) return;
        await unlink(mutexPath).catch(() => {});
      },
    };
  }
  return null;
}

async function cleanupStaleSwapClaims(exePath: string, entries: readonly string[]): Promise<boolean> {
  const stagingDir = getNativeStagingDir(exePath);
  let swapInProgress = false;
  for (const entry of entries) {
    if (!entry.startsWith(`${KIMI_CODE_NATIVE_STAGED_STATE_FILE_NAME}.swap-`)) continue;
    const full = join(stagingDir, entry);
    const info = await stat(full).catch(() => null);
    if (info === null) continue;
    if (Date.now() - info.mtimeMs < SWAP_CLAIM_STALE_MS) {
      swapInProgress = true;
      continue;
    }
    await restoreClaimedUpdate(exePath, full);
  }
  return swapInProgress;
}

async function executableInPlace(exePath: string): Promise<boolean> {
  const current = await stat(exePath).catch(() => null);
  return current?.isFile() ?? false;
}

async function sweepStaleNativeUpdateArtifacts(exePath: string): Promise<boolean> {
  const stagingDir = getNativeStagingDir(exePath);
  const entries = await readdir(stagingDir).catch(() => []);
  if (await cleanupStaleSwapClaims(exePath, entries)) return true;
  const mutexInfo = await stat(join(stagingDir, 'swap.lock')).catch(() => null);
  if (mutexInfo !== null && Date.now() - mutexInfo.mtimeMs <= SWAP_MUTEX_STALE_MS) return true;

  const base = basename(swapBackupStem(exePath));
  const backups = entries.filter(name => name.startsWith(base) && /^(?:\.\d+)?\.bak$/.test(name.slice(base.length)));
  if (backups.length === 0) return false;
  const mutex = await acquireSwapMutex(stagingDir);
  if (mutex === null) return true;
  try {
    if (!(await executableInPlace(exePath))) return true;
    for (const name of backups) {
      await unlink(join(stagingDir, name)).catch(() => {});
    }
  } finally {
    await mutex.release();
  }
  return false;
}

function reexec(
  deps: NativeSwapDeps & { readonly spawnImpl: typeof spawn },
): Promise<boolean> {
  return new Promise((resolve) => {
    let child: SpawnedChild;
    try {
      child = deps.spawnImpl(deps.exePath, deps.argv.slice(2), {
        stdio: 'inherit',
        env: { ...deps.env, [KIMI_CODE_UPDATE_REEXEC_ENV]: '1' },
      }) as unknown as SpawnedChild;
    } catch (error) {
      logSwap('re-exec spawn threw', { error: String(error) });
      resolve(false);
      return;
    }
    child.once('error', (error) => {
      logSwap('re-exec spawn failed', { error: error.message });
      resolve(false);
    });
    child.once('exit', (code, signal) => {
      resolve(true);
      const exitImpl = deps.exitImpl ?? ((exitCode: number) => process.exit(exitCode));
      if (code !== null) {
        exitImpl(code);
        return;
      }
      const signo = signal !== null ? (osConstants.signals[signal] ?? 0) : 0;
      exitImpl(signo > 0 ? 128 + signo : 1);
    });
  });
}

export async function maybeRelaunchWithStagedNativeUpdate(
  deps: NativeSwapDeps,
): Promise<boolean> {
  if (!deps.isNative) return false;
  const swapInProgress = await sweepStaleNativeUpdateArtifacts(deps.exePath);
  if (isTruthy(deps.env[KIMI_CODE_UPDATE_REEXEC_ENV])) {
    delete deps.env[KIMI_CODE_UPDATE_REEXEC_ENV];
    return false;
  }
  if (swapInProgress) {
    logSwap('another instance is mid-swap, skipping', { exePath: deps.exePath });
    return false;
  }

  const claimed = await claimStagedUpdate(deps.exePath);
  if (claimed === null) return false;
  const { staged, claimedPath } = claimed;
  const spawnImpl = deps.spawnImpl ?? spawn;

  const discard = async (): Promise<boolean> => {
    await discardClaimedUpdate(claimedPath);
    return false;
  };

  const plan = decideUpdate(deps.currentVersion, {
    channel: staged.channel,
    latest: staged.version,
  });
  const allowed = plan.kind === 'upgrade' || (
    plan.kind === 'switch-channel' &&
    staged.manual === true &&
    staged.intent === 'switch-channel'
  );
  if (!allowed) {
    logSwap('discarding staged update (not an allowed update)', {
      staged: staged.version,
      current: deps.currentVersion,
    });
    return discard();
  }

  if (
    staged.manual !== true &&
    (isAutoUpdateDisabledByEnv(deps.env) || !(await shouldAutoInstallUpdates()))
  ) {
    await restoreClaimedUpdate(deps.exePath, claimedPath);
    return false;
  }

  const digest = await hashFileSha256(stagedExePath(deps.exePath, staged));
  if (digest !== staged.sha256) {
    logSwap('staged exe failed checksum verification, discarding', {
      version: staged.version,
    });
    return discard();
  }

  const stagedExe = stagedExePath(deps.exePath, staged);

  if (!(await smokeCheck(stagedExe, staged, deps.env, spawnImpl))) {
    logSwap('smoke check failed, discarding staged update', { version: staged.version });
    await recordSwapFailure(staged.version);
    return discard();
  }

  const swapMutex = await acquireSwapMutex(getNativeStagingDir(deps.exePath));
  if (swapMutex === null) {
    logSwap('another instance is in its swap critical section, deferring', {
      exePath: deps.exePath,
    });
    await restoreClaimedUpdate(deps.exePath, claimedPath);
    return false;
  }
  try {
    if (!(await executableInPlace(deps.exePath))) {
      await restoreClaimedUpdate(deps.exePath, claimedPath);
      return false;
    }
    const stem = swapBackupStem(deps.exePath);
    let bakPath = `${stem}.bak`;
    try {
      await unlink(bakPath);
    } catch (error) {
      if (!isNotFound(error)) {
        bakPath = `${stem}.${process.pid}.bak`;
      }
    }
    const failSwap = async (): Promise<boolean> => {
      await recordSwapFailure(staged.version);
      return discard();
    };
    for (let attempt = 1; ; attempt += 1) {
      try {
        await untilUnlocked(() => rename(stagedExe, stagedExe), SWAP_RETRY_DELAYS_MS);
      } catch (error) {
        logSwap('staged exe cannot be moved, keeping the current exe', {
          exePath: deps.exePath,
          error: String(error),
        });
        return await failSwap();
      }

      try {
        await rename(deps.exePath, bakPath);
      } catch (error) {
        logSwap('failed to move exe aside', { exePath: deps.exePath, error: String(error) });
        await restoreClaimedUpdate(deps.exePath, claimedPath);
        return false;
      }

      try {
        await rename(stagedExe, deps.exePath);
        break;
      } catch (error) {
        logSwap('failed to move staged exe into place, rolling back', {
          exePath: deps.exePath,
          error: String(error),
        });
        const restored = await rollback(bakPath, deps.exePath);
        if (restored === 'failed') {
          logSwap('rollback failed, keeping recovery artifacts', {
            exePath: deps.exePath,
            bakPath,
          });
          await recordSwapFailure(staged.version);
          return false;
        }
        if (restored === 'moved' && attempt < SWAP_ATTEMPTS && isTransientWindowsLock(error)) continue;
        return await failSwap();
      }
    }

    await unlink(claimedPath).catch(() => {});
    await unlink(bakPath).catch(() => {});
    logSwap('swap succeeded, re-launching', { version: staged.version });
  } finally {
    await swapMutex.release();
  }
  await rmdir(getNativeStagingDir(deps.exePath)).catch(() => {});
  return reexec({ ...deps, spawnImpl });
}
