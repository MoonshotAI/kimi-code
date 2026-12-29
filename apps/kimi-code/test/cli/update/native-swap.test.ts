import { createHash } from 'node:crypto';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readUpdateInstallState } from '#/cli/update/install-state';
import { readStagedNativeUpdate } from '#/cli/update/native-stage';
import {
  maybeRelaunchWithStagedNativeUpdate,
  type NativeSwapDeps,
} from '#/cli/update/native-swap';
import { KIMI_CODE_UPDATE_REEXEC_ENV } from '#/constant/app';
import { getNativeStagedStateFile, getNativeStagingDir } from '#/utils/paths';
import type { UpdateChannel } from '#/cli/update/types';

function stagedExeFileName(version: string): string {
  return `kimi-${version}`;
}

const fsMocks = vi.hoisted(() => ({
  renameBlocker: null as null | ((src: string, dst: string) => boolean),
  renameErrorCode: undefined as string | undefined,
  linkError: null as string | null,
  copyBlocked: false,
  missingStat: null as null | ((file: string) => void),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: async (file: Parameters<typeof actual.stat>[0]) => {
      try {
        return await actual.stat(file);
      } catch (error) {
        fsMocks.missingStat?.(String(file));
        throw error;
      }
    },
    rename: async (
      src: Parameters<typeof actual.rename>[0],
      dst: Parameters<typeof actual.rename>[1],
    ) => {
      if (fsMocks.renameBlocker?.(String(src), String(dst)) === true) {
        throw Object.assign(new Error('injected rename failure'), { code: fsMocks.renameErrorCode });
      }
      return actual.rename(src, dst);
    },
    copyFile: async (
      src: Parameters<typeof actual.copyFile>[0],
      dst: Parameters<typeof actual.copyFile>[1],
    ) => {
      if (fsMocks.copyBlocked) throw new Error('injected copy failure');
      return actual.copyFile(src, dst);
    },
    link: async (
      src: Parameters<typeof actual.link>[0],
      dst: Parameters<typeof actual.link>[1],
    ) => {
      if (fsMocks.linkError !== null) {
        throw Object.assign(new Error('link() is not supported (mocked)'), {
          code: fsMocks.linkError,
        });
      }
      return actual.link(src, dst);
    },
  };
});

const CURRENT_VERSION = '0.6.0';
const STAGED_VERSION = '0.7.0';
const STAGED_EXE_SIZE = 42;

interface FakeChildHandlers {
  readonly onEvent: (event: 'error' | 'exit' | 'close', cb: (...args: unknown[]) => void) => void;
  readonly child: unknown;
}

function fakeChild(options: {
  readonly code?: number | null;
  readonly stdout?: string;
  readonly error?: Error;
  readonly signal?: NodeJS.Signals | null;
}): FakeChildHandlers {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const stdoutChunks: string[] = [];
  const stdoutListeners: Array<(chunk: Buffer) => void> = [];
  const child = {
    once(event: string, cb: (...args: unknown[]) => void) {
      listeners.set(event, cb);
    },
    stdout: {
      on(_event: 'data', cb: (chunk: Buffer) => void) {
        stdoutListeners.push(cb);
      },
    },
    kill: vi.fn(),
  };
  queueMicrotask(() => {
    if (options.error !== undefined) {
      listeners.get('error')?.(options.error);
      return;
    }
    if (options.stdout !== undefined) {
      for (const cb of stdoutListeners) cb(Buffer.from(options.stdout));
    }
    const code = options.code === undefined ? 0 : options.code;
    const signal = options.signal ?? null;
    listeners.get('close')?.(code, signal);
    listeners.get('exit')?.(code, signal);
  });
  void stdoutChunks;
  return { onEvent: () => {}, child };
}

interface SpawnCall {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly options: Record<string, unknown>;
}

function createSpawnMock(routes: {
  readonly smokeCode?: number;
  readonly smokeStdout?: string;
  readonly reexecCode?: number;
  readonly reexecError?: Error;
  readonly reexecSignal?: NodeJS.Signals;
}): { readonly calls: SpawnCall[]; readonly spawnImpl: NativeSwapDeps['spawnImpl'] } {
  const calls: SpawnCall[] = [];
  const spawnImpl = ((cmd: string, args: readonly string[], options: Record<string, unknown>) => {
    calls.push({ cmd, args, options });
    if (args[0] === '--version') {
      return fakeChild({
        code: routes.smokeCode ?? 0,
        stdout: routes.smokeStdout ?? `${STAGED_VERSION}\n`,
      }).child;
    }
    return fakeChild({
      code: routes.reexecSignal !== undefined ? null : (routes.reexecCode ?? 0),
      error: routes.reexecError,
      signal: routes.reexecSignal ?? null,
    }).child;
  }) as unknown as NativeSwapDeps['spawnImpl'];
  return { calls, spawnImpl };
}

async function seedStagedUpdate(
  exePath: string,
  version: string,
  options?: {
    readonly channel?: UpdateChannel;
    readonly manual?: boolean;
    readonly intent?: 'switch-channel';
  },
): Promise<void> {
  const stagingDir = getNativeStagingDir(exePath);
  await mkdir(stagingDir, { recursive: true });
  const exeBytes = Buffer.alloc(STAGED_EXE_SIZE, 1);
  await writeFile(join(stagingDir, stagedExeFileName(version)), exeBytes);
  await writeFile(
    getNativeStagedStateFile(exePath),
    `${JSON.stringify({
      version,
      target: 'linux-x64',
      exeFileName: stagedExeFileName(version),
      sha256: createHash('sha256').update(exeBytes).digest('hex'),
      exeSize: STAGED_EXE_SIZE,
      stagedAt: new Date().toISOString(),
      channel: options?.channel ?? 'latest',
      manual: options?.manual === true ? true : undefined,
      intent: options?.intent,
    }, null, 2)}\n`,
    'utf-8',
  );
}

function makeDeps(
  exePath: string,
  overrides: Partial<NativeSwapDeps> & { readonly spawnImpl: NativeSwapDeps['spawnImpl'] },
): NativeSwapDeps {
  return {
    exePath,
    argv: ['node', exePath, '--flag', 'value'],
    env: { PATH: '/usr/bin' },
    currentVersion: CURRENT_VERSION,
    isNative: true,
    exitImpl: vi.fn(),
    ...overrides,
  };
}

describe('maybeRelaunchWithStagedNativeUpdate', () => {
  let workDir: string;
  let exePath: string;
  let swapBackup: string;
  let homeDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'kimi-swap-test-'));
    homeDir = join(workDir, 'home');
    exePath = join(workDir, 'bin', 'kimi');
    swapBackup = join(getNativeStagingDir(exePath), 'swap-kimi.bak');
    await mkdir(join(workDir, 'bin'), { recursive: true });
    await writeFile(exePath, 'old-binary');
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    fsMocks.renameBlocker = null;
    fsMocks.renameErrorCode = undefined;
    fsMocks.linkError = null;
    fsMocks.copyBlocked = false;
    fsMocks.missingStat = null;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(workDir, { recursive: true, force: true });
  });

  it('does nothing when the re-exec guard env is set', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({});
    const env = { [KIMI_CODE_UPDATE_REEXEC_ENV]: '1' };
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl, env }),
    );
    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    expect(env[KIMI_CODE_UPDATE_REEXEC_ENV]).toBeUndefined();
    await expect(stat(getNativeStagedStateFile(exePath))).resolves.toBeDefined();
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('does nothing when not running as a native binary', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl, isNative: false }),
    );
    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('does nothing when nothing is staged', async () => {
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));
    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('discards a staged update that is not newer than the running version', async () => {
    await seedStagedUpdate(exePath, CURRENT_VERSION);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));
    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    await expect(stat(getNativeStagedStateFile(exePath))).rejects.toThrow();
    await expect(
      stat(join(getNativeStagingDir(exePath), stagedExeFileName(CURRENT_VERSION))),
    ).resolves.toBeDefined();
  });

  describe('channel switch', () => {
    const CANARY_VERSION = '0.5.0-canary.20261028012345-0123456';
    const STABLE_VERSION = '0.5.0';

    it('swaps latest over canary only when the stage carries confirmed switch intent', async () => {
      await seedStagedUpdate(exePath, STABLE_VERSION, { manual: true, intent: 'switch-channel' });
      const { calls, spawnImpl } = createSpawnMock({ smokeStdout: `${STABLE_VERSION}\n` });
      const relaunched = await maybeRelaunchWithStagedNativeUpdate(
        makeDeps(exePath, { spawnImpl, currentVersion: CANARY_VERSION }),
      );

      expect(relaunched).toBe(true);
      expect(calls[0]?.args).toEqual(['--version']);
      expect((await readFile(exePath)).equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
    });

    it('discards a newer cross-channel stage without switch intent', async () => {
      await seedStagedUpdate(exePath, STABLE_VERSION, { manual: true });
      const { calls, spawnImpl } = createSpawnMock({ smokeStdout: `${STABLE_VERSION}\n` });
      const relaunched = await maybeRelaunchWithStagedNativeUpdate(
        makeDeps(exePath, { spawnImpl, currentVersion: CANARY_VERSION }),
      );

      expect(relaunched).toBe(false);
      expect(calls).toHaveLength(0);
      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    });

    it('swaps canary over latest when the switch was confirmed', async () => {
      const target = '0.5.0-canary.20261029012345-89abcde';
      await seedStagedUpdate(exePath, target, {
        channel: 'canary',
        manual: true,
        intent: 'switch-channel',
      });
      const { calls, spawnImpl } = createSpawnMock({ smokeStdout: `${target}\n` });
      const relaunched = await maybeRelaunchWithStagedNativeUpdate(
        makeDeps(exePath, { spawnImpl, currentVersion: STABLE_VERSION }),
      );

      expect(relaunched).toBe(true);
      expect((await readFile(exePath)).equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
    });

    it('discards an older same-channel stage even when it carries switch intent', async () => {
      await seedStagedUpdate(exePath, '0.5.0-canary.20261027235959-fffffff', {
        channel: 'canary',
        manual: true,
        intent: 'switch-channel',
      });
      const { calls, spawnImpl } = createSpawnMock({});
      const relaunched = await maybeRelaunchWithStagedNativeUpdate(
        makeDeps(exePath, { spawnImpl, currentVersion: CANARY_VERSION }),
      );

      expect(relaunched).toBe(false);
      expect(calls).toHaveLength(0);
      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    });

    it('re-evaluates the channel relationship from the version running at swap time', async () => {
      await seedStagedUpdate(exePath, STABLE_VERSION, { manual: true, intent: 'switch-channel' });
      const { calls, spawnImpl } = createSpawnMock({ smokeStdout: `${STABLE_VERSION}\n` });
      const relaunched = await maybeRelaunchWithStagedNativeUpdate(
        makeDeps(exePath, { spawnImpl, currentVersion: '0.6.0' }),
      );

      expect(relaunched).toBe(false);
      expect(calls).toHaveLength(0);
      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    });
  });

  it('discards staged metadata whose exe is missing', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    await rm(join(getNativeStagingDir(exePath), stagedExeFileName(STAGED_VERSION)));
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));
    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('swaps in the staged exe, re-execs with the original argv and forwards the exit code', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({ reexecCode: 3 });
    const exitImpl = vi.fn();
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl, exitImpl }),
    );

    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.args).toEqual(['--version']);
    expect(calls[1]?.cmd).toBe(exePath);
    expect(calls[1]?.args).toEqual(['--flag', 'value']);
    expect((calls[1]?.options['env'] as Record<string, string>)[KIMI_CODE_UPDATE_REEXEC_ENV]).toBe('1');
    expect(calls[1]?.options['stdio']).toBe('inherit');
    expect(exitImpl).toHaveBeenCalledWith(3);

    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
    await expect(stat(swapBackup)).rejects.toThrow();
    await expect(stat(getNativeStagedStateFile(exePath))).rejects.toThrow();
    await expect(stat(getNativeStagingDir(exePath))).rejects.toThrow();
  });

  it('rolls back when the smoke check fails and records an install failure', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({ smokeCode: 1 });
    const exitImpl = vi.fn();
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl, exitImpl }),
    );

    expect(relaunched).toBe(false);
    expect(exitImpl).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    await expect(stat(getNativeStagedStateFile(exePath))).rejects.toThrow();

    const state = await readUpdateInstallState();
    expect(state.lastFailure).toMatchObject({ version: STAGED_VERSION, attempts: 1 });
  });

  it('rolls back when the smoke output does not contain the staged version', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { spawnImpl } = createSpawnMock({ smokeStdout: '0.0.0-bogus\n' });
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));
    expect(relaunched).toBe(false);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('rolls back when the smoke output merely contains the staged version as a substring', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { spawnImpl } = createSpawnMock({ smokeStdout: `${STAGED_VERSION}1\n` });
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));
    expect(relaunched).toBe(false);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it.each<{ problem: string; start: () => unknown }>([
    {
      problem: 'cannot be started',
      start: () => {
        throw new Error('spawn EACCES');
      },
    },
    { problem: 'is not a program', start: () => fakeChild({ error: new Error('spawn ENOEXEC') }).child },
  ])('keeps the working program when the downloaded one $problem', async ({ start }) => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const spawnImpl = vi.fn(start) as unknown as NativeSwapDeps['spawnImpl'];

    await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

    expect(spawnImpl).toHaveBeenCalledOnce();
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    expect(existsSync(getNativeStagedStateFile(exePath))).toBe(false);
    expect((await readUpdateInstallState()).lastFailure).toMatchObject({ version: STAGED_VERSION, attempts: 1 });
  });

  it('stops waiting for a downloaded program that hangs and keeps the working one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await seedStagedUpdate(exePath, STAGED_VERSION);
      const child = { once: vi.fn(), stdout: { on: vi.fn() }, kill: vi.fn() };
      const spawnImpl = vi.fn(() => child);
      const relaunched = maybeRelaunchWithStagedNativeUpdate(
        makeDeps(exePath, { spawnImpl: spawnImpl as unknown as NativeSwapDeps['spawnImpl'] }),
      );
      await vi.waitFor(() => {
        expect(spawnImpl).toHaveBeenCalledOnce();
      });
      await vi.advanceTimersByTimeAsync(30_000);

      await expect(relaunched).resolves.toBe(false);
      expect(child.kill).toHaveBeenCalledOnce();
      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
      expect((await readUpdateInstallState()).lastFailure).toMatchObject({ version: STAGED_VERSION, attempts: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the old program back when the new one cannot be moved into place', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    fsMocks.renameBlocker = (src, dst) => dst === exePath && src.endsWith(stagedExeFileName(STAGED_VERSION));
    const { calls, spawnImpl } = createSpawnMock({});

    await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

    expect(calls.map((call) => call.args)).toEqual([['--version']]);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    expect(existsSync(swapBackup)).toBe(false);
    expect(existsSync(getNativeStagedStateFile(exePath))).toBe(false);
    expect((await readUpdateInstallState()).lastFailure).toMatchObject({ version: STAGED_VERSION, attempts: 1 });
  });

  describe('when another program holds the files on Windows', () => {
    beforeEach(() => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
      fsMocks.renameErrorCode = 'EBUSY';
    });

    function lockStagedExe(failures: number): { attempts: number } {
      const seen = { attempts: 0 };
      fsMocks.renameBlocker = (src) => {
        if (!src.endsWith(stagedExeFileName(STAGED_VERSION))) return false;
        seen.attempts += 1;
        return seen.attempts <= failures;
      };
      return seen;
    }

    it.each(['EBUSY', 'EPERM', 'EACCES'])('installs the update once %s clears', async (code) => {
      fsMocks.renameErrorCode = code;
      await seedStagedUpdate(exePath, STAGED_VERSION);
      lockStagedExe(2);
      const { calls, spawnImpl } = createSpawnMock({});

      await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(true);

      expect(calls.map((call) => call.args)).toEqual([['--version'], ['--flag', 'value']]);
      expect(await readFile(exePath)).toEqual(Buffer.alloc(STAGED_EXE_SIZE, 1));
      expect(existsSync(swapBackup)).toBe(false);
      expect((await readUpdateInstallState()).lastFailure ?? null).toBeNull();
    });

    it('never moves the working program while the downloaded one is locked', async () => {
      await seedStagedUpdate(exePath, STAGED_VERSION);
      const moved: string[] = [];
      fsMocks.renameBlocker = (src) => {
        if (src === exePath) moved.push(src);
        return src.endsWith(stagedExeFileName(STAGED_VERSION));
      };
      const { spawnImpl } = createSpawnMock({});

      await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

      expect(moved).toEqual([]);
      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
      expect((await readUpdateInstallState()).lastFailure).toMatchObject({ version: STAGED_VERSION, attempts: 1 });
    });

    it('tries once more when the downloaded program is locked again at the last moment', async () => {
      await seedStagedUpdate(exePath, STAGED_VERSION);
      let moves = 0;
      fsMocks.renameBlocker = (src, dst) => {
        if (dst !== exePath || src === swapBackup) return false;
        moves += 1;
        return moves === 1;
      };
      const { spawnImpl } = createSpawnMock({});

      await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(true);

      expect(await readFile(exePath)).toEqual(Buffer.alloc(STAGED_EXE_SIZE, 1));
    });

    it('puts the working program back once its backup is released', async () => {
      await seedStagedUpdate(exePath, STAGED_VERSION);
      let rollbacks = 0;
      fsMocks.copyBlocked = true;
      fsMocks.renameBlocker = (src, dst) => {
        if (dst !== exePath) return false;
        if (src !== swapBackup) return true;
        rollbacks += 1;
        return rollbacks === 1;
      };
      const { spawnImpl } = createSpawnMock({});

      await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    });

    it('copies the working program back when its backup stays locked, and counts the failure', async () => {
      await seedStagedUpdate(exePath, STAGED_VERSION);
      let moves = 0;
      fsMocks.renameBlocker = (src, dst) => {
        if (src === swapBackup) return true;
        if (dst !== exePath || !src.endsWith(stagedExeFileName(STAGED_VERSION))) return false;
        moves += 1;
        return moves === 1;
      };
      const { spawnImpl } = createSpawnMock({});

      await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
      expect((await readUpdateInstallState()).lastFailure).toMatchObject({ version: STAGED_VERSION, attempts: 1 });
      expect((await readdir(getNativeStagingDir(exePath))).filter((name) => /\.\d+\.bak$/.test(name))).toEqual([]);
    });

    it('never deletes the working program when putting it back reports an error', async () => {
      await seedStagedUpdate(exePath, STAGED_VERSION);
      fsMocks.renameBlocker = (src, dst) => {
        if (dst !== exePath) return false;
        if (src === swapBackup) renameSync(src, dst);
        return true;
      };
      const { spawnImpl } = createSpawnMock({});

      await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    });

    it.each([
      { platform: 'win32', code: 'ENOENT' },
      { platform: 'linux', code: 'EBUSY' },
    ] as const)('does not wait for $code on $platform', async ({ platform, code }) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      fsMocks.renameErrorCode = code;
      await seedStagedUpdate(exePath, STAGED_VERSION);
      const seen = lockStagedExe(1);
      const { spawnImpl } = createSpawnMock({});

      await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

      expect(seen.attempts).toBe(1);
      expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    });
  });

  it('continues with the new program in place when starting it again throws', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const exitImpl = vi.fn();
    const spawnImpl = ((_cmd: string, args: readonly string[]) => {
      if (args[0] !== '--version') throw new Error('spawn EAGAIN');
      return fakeChild({ stdout: `${STAGED_VERSION}\n` }).child;
    }) as unknown as NativeSwapDeps['spawnImpl'];

    await expect(
      maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl, exitImpl })),
    ).resolves.toBe(false);

    expect(exitImpl).not.toHaveBeenCalled();
    expect((await readFile(exePath)).equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
  });

  it('continues startup with the old in-memory code when the re-exec spawn fails', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { spawnImpl } = createSpawnMock({ reexecError: new Error('spawn EACCES') });
    const exitImpl = vi.fn();
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl, exitImpl }),
    );
    expect(relaunched).toBe(false);
    expect(exitImpl).not.toHaveBeenCalled();
    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
  });

  it('forwards a signal-derived nonzero exit code when the re-exec child is killed', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { spawnImpl } = createSpawnMock({ reexecSignal: 'SIGKILL' });
    const exitImpl = vi.fn();
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl, exitImpl }),
    );
    expect(relaunched).toBe(true);
    expect(exitImpl).toHaveBeenCalledWith(137);
  });

  it('restores the staged metadata when the exe cannot be moved aside', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    await rm(exePath);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(['--version']);
    const restored = await readStagedNativeUpdate(exePath);
    expect(restored).toMatchObject({ version: STAGED_VERSION });
    await expect(
      stat(join(getNativeStagingDir(exePath), stagedExeFileName(STAGED_VERSION))),
    ).resolves.toBeDefined();
  });

  it('restores the staged metadata without hard-link support', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    fsMocks.linkError = 'ENOTSUP';
    await rm(exePath);
    const { spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    const restored = await readStagedNativeUpdate(exePath);
    expect(restored).toMatchObject({ version: STAGED_VERSION });
  });

  it('retains the claim when the restore hits a transient error', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    await rm(exePath);
    fsMocks.linkError = 'ENOSPC';
    const { spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(await readStagedNativeUpdate(exePath)).toBeNull();
    const names = await readdir(getNativeStagingDir(exePath));
    expect(names.some((name) => name.startsWith('staged.json.swap-'))).toBe(true);
  });

  it('restores an aged orphaned claim and swaps it on that very launch', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const claimPath = join(getNativeStagingDir(exePath), 'staged.json.swap-99999');
    await rename(getNativeStagedStateFile(exePath), claimPath);
    const old = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(claimPath, old, old);

    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
  });

  it('defers the swap while another instance holds the swap mutex', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    await writeFile(join(getNativeStagingDir(exePath), 'swap.lock'), 'other-instance');
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await readStagedNativeUpdate(exePath)).toMatchObject({ version: STAGED_VERSION });
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('sweeps an aged swap mutex and proceeds with the swap', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const mutexPath = join(getNativeStagingDir(exePath), 'swap.lock');
    await writeFile(mutexPath, 'crash-residue');
    const old = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(mutexPath, old, old);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    await expect(stat(mutexPath)).rejects.toThrow();
  });

  it('puts a young unparseable staged record back instead of destroying it', async () => {
    const stagingDir = getNativeStagingDir(exePath);
    await mkdir(stagingDir, { recursive: true });
    const stateFile = getNativeStagedStateFile(exePath);
    await writeFile(stateFile, '{', 'utf-8');
    const { spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(await readFile(stateFile, 'utf-8')).toBe('{');
  });

  it('discards an aged unparseable staged record as crash residue', async () => {
    const stagingDir = getNativeStagingDir(exePath);
    await mkdir(stagingDir, { recursive: true });
    const stateFile = getNativeStagedStateFile(exePath);
    await writeFile(stateFile, '{', 'utf-8');
    const old = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(stateFile, old, old);
    const { spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    await expect(stat(stateFile)).rejects.toThrow();
  });

  it('falls back to a pid-named backup when the plain .bak cannot be removed', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    await mkdir(swapBackup);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
    expect(await readdir(getNativeStagingDir(exePath))).toEqual(['swap-kimi.bak']);
    expect((await stat(swapBackup)).isDirectory()).toBe(true);
  });

  it.each(['startup', 'update', 'rollback'])('preserves installer and user backups during %s', async (action) => {
    await writeFile(`${exePath}.bak`, 'installer rollback copy');
    await writeFile(`${exePath}.20261226.bak`, 'manual backup');
    if (action !== 'startup') await seedStagedUpdate(exePath, STAGED_VERSION);
    if (action === 'rollback') {
      fsMocks.renameBlocker = (src, dst) => dst === exePath && src.endsWith(stagedExeFileName(STAGED_VERSION));
    }
    const { spawnImpl } = createSpawnMock({});

    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(action === 'update');
    expect(await readFile(exePath)).toEqual(action === 'update' ? Buffer.alloc(STAGED_EXE_SIZE, 1) : Buffer.from('old-binary'));
    expect(await readFile(`${exePath}.bak`, 'utf-8')).toBe('installer rollback copy');
    expect(await readFile(`${exePath}.20261226.bak`, 'utf-8')).toBe('manual backup');
  });

  it('sweeps stale backups from earlier swaps on startup', async () => {
    await mkdir(getNativeStagingDir(exePath));
    await writeFile(swapBackup, 'stale-backup');
    await writeFile(join(getNativeStagingDir(exePath), 'swap-kimi.12345.bak'), 'stale-backup');
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
    await expect(stat(swapBackup)).rejects.toThrow();
    await expect(stat(join(getNativeStagingDir(exePath), 'swap-kimi.12345.bak'))).rejects.toThrow();
  });

  it('leaves foreign .bak files alone during backup cleanup', async () => {
    await mkdir(getNativeStagingDir(exePath));
    const other = join(getNativeStagingDir(exePath), 'swap-kimi.notes.bak');
    await writeFile(other, 'keep');
    const empty = join(getNativeStagingDir(exePath), 'swap-kimi..bak');
    await writeFile(empty, 'keep');
    await writeFile(swapBackup, 'stale-backup');
    await writeFile(`${exePath}.config.bak`, 'user-backup');
    await writeFile(`${exePath}.notes.bak`, 'user-backup');
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    await expect(stat(swapBackup)).rejects.toThrow();
    expect(await readFile(other, 'utf-8')).toBe('keep');
    expect(await readFile(empty, 'utf-8')).toBe('keep');
    expect(await readFile(`${exePath}.config.bak`, 'utf-8')).toBe('user-backup');
    expect(await readFile(`${exePath}.notes.bak`, 'utf-8')).toBe('user-backup');
  });

  it('leaves a rollback copy alone when a swap starts after the initial lock check', async () => {
    const stagingDir = getNativeStagingDir(exePath);
    await mkdir(stagingDir);
    await writeFile(swapBackup, 'stale-backup');
    const mutex = join(stagingDir, 'swap.lock');
    fsMocks.missingStat = (file) => {
      if (file !== mutex) return;
      writeFileSync(mutex, 'other-instance');
      renameSync(exePath, swapBackup);
    };
    const { spawnImpl } = createSpawnMock({});

    await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

    expect(await readFile(mutex, 'utf-8')).toBe('other-instance');
    expect(await readFile(swapBackup, 'utf-8')).toBe('old-binary');
  });

  it('keeps the only recovery copy when a swap left no executable', async () => {
    await mkdir(getNativeStagingDir(exePath));
    await rename(exePath, swapBackup);
    const { spawnImpl } = createSpawnMock({});

    await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

    expect(await readFile(swapBackup, 'utf-8')).toBe('old-binary');
  });

  it('rechecks the running file after the smoke check before reusing a rollback path', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const spawnImpl = (() => {
      renameSync(exePath, swapBackup);
      return fakeChild({ stdout: `${STAGED_VERSION}\n` }).child;
    }) as unknown as NativeSwapDeps['spawnImpl'];

    await expect(maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }))).resolves.toBe(false);

    expect(await readFile(swapBackup, 'utf-8')).toBe('old-binary');
    expect(await readStagedNativeUpdate(exePath)).toMatchObject({ version: STAGED_VERSION });
  });

  it('leaves every artifact alone while another instance holds a fresh swap claim', async () => {
    const stagingDir = getNativeStagingDir(exePath);
    await mkdir(stagingDir, { recursive: true });
    const claimPath = join(stagingDir, 'staged.json.swap-4242');
    await writeFile(claimPath, '{}\n', 'utf-8');
    await writeFile(swapBackup, 'in-use-backup');
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    await expect(stat(claimPath)).resolves.toBeDefined();
    await expect(stat(swapBackup)).resolves.toBeDefined();
  });

  it('does not claim a newly staged update while another instance is mid-swap', async () => {
    const stagingDir = getNativeStagingDir(exePath);
    await mkdir(stagingDir, { recursive: true });
    const claimPath = join(stagingDir, 'staged.json.swap-4242');
    await writeFile(claimPath, '{}\n', 'utf-8');
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    await expect(stat(getNativeStagedStateFile(exePath))).resolves.toBeDefined();
    await expect(stat(claimPath)).resolves.toBeDefined();
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('cleans up stale swap claims without touching staged exes', async () => {
    const stagingDir = getNativeStagingDir(exePath);
    await mkdir(stagingDir, { recursive: true });
    const exeFileName = stagedExeFileName(STAGED_VERSION);
    const orphanedExe = join(stagingDir, exeFileName);
    await writeFile(orphanedExe, Buffer.alloc(STAGED_EXE_SIZE, 1));
    const claimPath = join(stagingDir, 'staged.json.swap-4242');
    await writeFile(
      claimPath,
      `${JSON.stringify({
        version: STAGED_VERSION,
        target: 'linux-x64',
        exeFileName,
        sha256: 'a'.repeat(64),
        exeSize: STAGED_EXE_SIZE,
        stagedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      }, null, 2)}\n`,
      'utf-8',
    );
    const past = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(claimPath, past, past);

    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    await expect(stat(claimPath)).rejects.toThrow();
    await expect(stat(orphanedExe)).resolves.toBeDefined();
  });

  it('keeps recovery artifacts when both the swap-in rename and the rollback fail', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    fsMocks.renameBlocker = (_src, dst) => dst === exePath;
    fsMocks.copyBlocked = true;
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(1);
    await expect(stat(exePath)).rejects.toThrow();
    expect(await readFile(swapBackup, 'utf-8')).toBe('old-binary');
    const stagingDir = getNativeStagingDir(exePath);
    await expect(
      stat(join(stagingDir, stagedExeFileName(STAGED_VERSION))),
    ).resolves.toBeDefined();
    await expect(
      stat(join(stagingDir, `staged.json.swap-${process.pid}`)),
    ).resolves.toBeDefined();
  });

  it('keeps the exe a fresh staged.json references when sweeping a stale claim', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const stagingDir = getNativeStagingDir(exePath);
    const claimPath = join(stagingDir, 'staged.json.swap-4242');
    await writeFile(
      claimPath,
      `${JSON.stringify({
        version: STAGED_VERSION,
        target: 'linux-x64',
        exeFileName: stagedExeFileName(STAGED_VERSION),
        sha256: 'a'.repeat(64),
        exeSize: STAGED_EXE_SIZE,
        stagedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      })}\n`,
      'utf-8',
    );
    const past = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(claimPath, past, past);

    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    await expect(stat(claimPath)).rejects.toThrow();
    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
  });

  it('discards a staged update whose exe fails the recorded checksum', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const stagingDir = getNativeStagingDir(exePath);
    const stagedExe = join(stagingDir, stagedExeFileName(STAGED_VERSION));
    await writeFile(stagedExe, Buffer.alloc(STAGED_EXE_SIZE, 2));
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    await expect(stat(getNativeStagedStateFile(exePath))).rejects.toThrow();
    await expect(stat(stagedExe)).resolves.toBeDefined();
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('leaves a staged update in place when automatic updates are disabled by env', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, {
        spawnImpl,
        env: { PATH: '/usr/bin', KIMI_CODE_NO_AUTO_UPDATE: '1' },
      }),
    );

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    await expect(stat(getNativeStagedStateFile(exePath))).resolves.toBeDefined();
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('applies a manually staged update even when automatic updates are disabled by env', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION, { manual: true });
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, {
        spawnImpl,
        env: { PATH: '/usr/bin', KIMI_CODE_NO_AUTO_UPDATE: '1' },
      }),
    );

    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
  });

  it('leaves an automatic stage in place when auto_install is disabled in the tui config', async () => {
    await mkdir(homeDir, { recursive: true });
    await writeFile(join(homeDir, 'tui.toml'), '[upgrade]\nauto_install = false\n', 'utf-8');
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    expect(calls).toHaveLength(0);
    await expect(stat(getNativeStagedStateFile(exePath))).resolves.toBeDefined();
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('applies a manual stage even when auto_install is disabled in the tui config', async () => {
    await mkdir(homeDir, { recursive: true });
    await writeFile(join(homeDir, 'tui.toml'), '[upgrade]\nauto_install = false\n', 'utf-8');
    await seedStagedUpdate(exePath, STAGED_VERSION, { manual: true });
    const { calls, spawnImpl } = createSpawnMock({});
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
  });

  it('does not overwrite a concurrently published stage when restoring the claim', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    fsMocks.renameBlocker = (src) => src === exePath;
    const v2 = '0.8.0';
    const spawnImpl = ((cmd: string, args: readonly string[]) => {
      if (args[0] === '--version') {
        const stagingDir = getNativeStagingDir(exePath);
        const v2Exe = stagedExeFileName(v2);
        writeFileSync(join(stagingDir, v2Exe), 'newer-binary');
        writeFileSync(
          getNativeStagedStateFile(exePath),
          `${JSON.stringify({
            version: v2,
            target: 'linux-x64',
            exeFileName: v2Exe,
            sha256: 'b'.repeat(64),
            exeSize: Buffer.byteLength('newer-binary'),
            stagedAt: new Date().toISOString(),
            channel: 'latest',
          })}\n`,
        );
        return fakeChild({ code: 0, stdout: `${STAGED_VERSION}\n` }).child;
      }
      return fakeChild({ code: 0 }).child;
    }) as unknown as NativeSwapDeps['spawnImpl'];
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl }));

    expect(relaunched).toBe(false);
    const staged = await readStagedNativeUpdate(exePath);
    expect(staged?.version).toBe(v2);
    await expect(
      stat(join(getNativeStagingDir(exePath), stagedExeFileName(STAGED_VERSION))),
    ).resolves.toBeDefined();
    expect(await readFile(exePath, 'utf-8')).toBe('old-binary');
  });

  it('stamps the claim with a fresh mtime so a concurrent launch does not misread it as stale', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const longAgo = new Date(Date.now() - 10 * 60 * 1000);
    await utimes(getNativeStagedStateFile(exePath), longAgo, longAgo);

    let releaseSmoke!: () => void;
    const smokeGate = new Promise<void>((resolve) => {
      releaseSmoke = resolve;
    });
    const spawnImplA = ((cmd: string, args: readonly string[]) => {
      if (args[0] !== '--version') return fakeChild({ code: 0 }).child;
      const listeners = new Map<string, (...args: unknown[]) => void>();
      const stdoutListeners: Array<(chunk: Buffer) => void> = [];
      const child = {
        once(event: string, cb: (...args: unknown[]) => void) {
          listeners.set(event, cb);
        },
        stdout: {
          on(_event: 'data', cb: (chunk: Buffer) => void) {
            stdoutListeners.push(cb);
          },
        },
        kill: vi.fn(),
      };
      const emitSmokeSuccess = (): void => {
        for (const cb of stdoutListeners) cb(Buffer.from(`${STAGED_VERSION}\n`));
        listeners.get('close')?.(0, null);
        listeners.get('exit')?.(0, null);
      };
      queueMicrotask(() => {
        void smokeGate.then(emitSmokeSuccess);
      });
      return child;
    }) as unknown as NativeSwapDeps['spawnImpl'];
    const promiseA = maybeRelaunchWithStagedNativeUpdate(makeDeps(exePath, { spawnImpl: spawnImplA }));

    const stagingDir = getNativeStagingDir(exePath);
    const claimPath = join(stagingDir, `staged.json.swap-${process.pid}`);
    await vi.waitFor(() => {
      expect(existsSync(claimPath)).toBe(true);
    });
    expect((await stat(claimPath)).mtimeMs).toBeGreaterThan(Date.now() - 60_000);

    const { calls: callsB, spawnImpl: spawnImplB } = createSpawnMock({});
    const relaunchedB = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl: spawnImplB }),
    );
    expect(relaunchedB).toBe(false);
    expect(callsB).toHaveLength(0);
    await expect(stat(claimPath)).resolves.toBeDefined();
    await expect(
      stat(join(stagingDir, stagedExeFileName(STAGED_VERSION))),
    ).resolves.toBeDefined();

    releaseSmoke();
    await expect(promiseA).resolves.toBe(true);
    const newExe = await readFile(exePath);
    expect(newExe.equals(Buffer.alloc(STAGED_EXE_SIZE, 1))).toBe(true);
  });

  it('strips OSC7577_TOKEN from the --version smoke check while preserving it for re-exec', async () => {
    await seedStagedUpdate(exePath, STAGED_VERSION);
    const { calls, spawnImpl } = createSpawnMock({});
    const env: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      OSC7577_TOKEN: 'swap-resume-token',
    };
    const relaunched = await maybeRelaunchWithStagedNativeUpdate(
      makeDeps(exePath, { spawnImpl, env }),
    );

    expect(relaunched).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.args).toEqual(['--version']);
    const smokeEnv = calls[0]?.options['env'] as NodeJS.ProcessEnv | undefined;
    expect(smokeEnv).toBeDefined();
    expect(smokeEnv?.['PATH']).toBe('/usr/bin');
    expect(smokeEnv?.['OSC7577_TOKEN']).toBeUndefined();
    expect(env['OSC7577_TOKEN']).toBe('swap-resume-token');

    const reexecEnv = calls[1]?.options['env'] as NodeJS.ProcessEnv | undefined;
    expect(reexecEnv?.['OSC7577_TOKEN']).toBe('swap-resume-token');
    expect(reexecEnv?.[KIMI_CODE_UPDATE_REEXEC_ENV]).toBe('1');
  });
});
