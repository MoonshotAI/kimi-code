import { spawn as nodeSpawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open, stat, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, type Writable } from 'node:stream';

import spawn from 'cross-spawn';

import { BufferedReadable } from '#/_base/execEnv/bufferedReadable';

import {
  HostProcessError,
  HostProcessErrorCode,
  IHostProcessService,
  type HostProcessDisposeOptions,
  type HostProcessOptions,
  type IHostProcess,
} from '#/os/interface/hostProcess';

const isWindows: boolean = process.platform === 'win32';
const TASKKILL_TIMEOUT_MS = 5_000;

function buildSpawnOptions(options: HostProcessOptions, outputFd?: number): SpawnOptions {
  const detached = options.detached ?? !isWindows;
  const spawnOptions: SpawnOptions = {
    cwd: options.cwd,
    env: buildEnv(options.env),
    stdio: outputFd !== undefined ? ['pipe', outputFd, outputFd] : ['pipe', 'pipe', 'pipe'],
    detached,
    windowsHide: options.windowsHide ?? true,
    timeout: options.timeout,
  };

  if (options.shell !== undefined) {
    spawnOptions.shell = options.shell;
  }

  return spawnOptions;
}

function buildEnv(overrides: Record<string, string> | undefined): Record<string, string> | undefined {
  if (overrides === undefined) {
    return undefined;
  }
  return { ...(process.env as Record<string, string>), ...overrides };
}

function releaseOutputReadable(stream: Readable): void {
  if (stream instanceof BufferedReadable) {
    if (stream.ended || stream.destroyed) {
      stream.destroy();
    } else {
      stream.drainAndUnref();
    }
    return;
  }
  stream.destroy();
}

function waitForSpawn(
  child: ChildProcess,
  mergeStderr: boolean,
  outputFile?: string,
): Promise<IHostProcess> {
  return new Promise((resolve, reject) => {
    const streams = [child.stdin, child.stdout, child.stderr].filter(
      (stream): stream is Readable | Writable => stream !== null,
    );
    let streamError: Error | undefined;
    const onStreamError = (error: Error): void => {
      streamError ??= error;
    };
    const releaseStreams = streams.map((stream) => {
      const onClose = (): void => {
        stream.off('error', onStreamError);
      };
      stream.on('error', onStreamError);
      stream.once('close', onClose);
      return (): void => {
        stream.off('error', onStreamError);
        stream.off('close', onClose);
      };
    });
    const onSpawn = (): void => {
      try {
        if (streamError !== undefined) throw streamError;
        const proc = new HostProcess(child, mergeStderr, outputFile);
        child.off('error', onError);
        for (const release of releaseStreams) release();
        resolve(proc);
      } catch (error) {
        onError(error as Error);
      }
    };
    const onError = (err: Error): void => {
      child.off('spawn', onSpawn);
      child.off('error', onError);
      for (const stream of streams) stream.destroy();
      reject(err);
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
}

function spawnFailedError(
  command: string,
  args: readonly string[],
  cwd: string | undefined,
  error: unknown,
): HostProcessError {
  const err = error as NodeJS.ErrnoException;
  return new HostProcessError(
    HostProcessErrorCode.SpawnFailed,
    `Failed to spawn "${command}": ${err.message}`,
    {
      details: { command, args: [...args], cwd, errno: err.code },
      cause: error,
    },
  );
}

class HostProcess implements IHostProcess {
  declare readonly _serviceBrand: undefined;

  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly pid: number;
  readonly outputFile: string | undefined;

  private readonly _child: ChildProcess;
  private _exitCode: number | null = null;
  private readonly _exitPromise: Promise<number>;
  private _disposed = false;

  constructor(child: ChildProcess, mergeStderr: boolean, outputFile?: string) {
    if (child.stdin === null) {
      throw new HostProcessError(
        HostProcessErrorCode.SpawnFailed,
        'Process must be created with stdin pipe.',
      );
    }

    this._child = child;
    this.stdin = child.stdin;
    this.outputFile = outputFile;

    if (outputFile !== undefined) {
      const empty = Readable.from([]);
      this.stdout = empty;
      this.stderr = empty;
    } else {
      if (child.stdout === null) {
        throw new HostProcessError(
          HostProcessErrorCode.SpawnFailed,
          'Process must be created with stdin/stdout pipes.',
        );
      }
      if (!mergeStderr && child.stderr === null) {
        throw new HostProcessError(
          HostProcessErrorCode.SpawnFailed,
          'Process must be created with stderr pipe unless mergeStderr is set.',
        );
      }
      this.stdout = new BufferedReadable(child.stdout);
      this.stderr = mergeStderr
        ? this.stdout
        : new BufferedReadable(child.stderr as Readable);
    }
    this.pid = child.pid ?? -1;

    this._exitPromise = new Promise<number>((resolve, reject) => {
      child.on('exit', (code: number | null) => {
        this._exitCode = code ?? -1;
        resolve(this._exitCode);
      });
      child.on('error', (error: Error) => {
        reject(error);
      });
    });
  }

  get exitCode(): number | null {
    return this._exitCode;
  }

  async wait(): Promise<number> {
    return this._exitPromise;
  }

  async kill(signal?: NodeJS.Signals): Promise<void> {
    if (this.pid <= 0) {
      return;
    }

    if (isWindows) {
      if (this._exitCode !== null) return;
      const taskkillArgs = ['/T', '/F', '/PID', String(this.pid)];
      const killer = nodeSpawn('taskkill', taskkillArgs, {
        stdio: 'ignore',
        windowsHide: true,
      });
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const exited = await Promise.race([
        new Promise<true>((resolve) => {
          const done = (): void => {
            resolve(true);
          };
          killer.once('error', done);
          killer.once('close', done);
        }),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => {
            resolve(false);
          }, TASKKILL_TIMEOUT_MS);
          timeout.unref?.();
        }),
      ]);
      clearTimeout(timeout);
      if (!exited) {
        killer.unref();
        killer.kill();
      }
      return;
    }

    try {
      process.kill(-this.pid, signal ?? 'SIGTERM');
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ESRCH') return;
      if (err.code === 'EPERM') {
        try {
          this._child.kill(signal ?? 'SIGTERM');
        } catch {
        }
        return;
      }
      throw new HostProcessError(
        HostProcessErrorCode.KillFailed,
        `Failed to kill process ${this.pid}: ${err.message}`,
        {
          details: { pid: this.pid, signal: signal ?? 'SIGTERM', errno: err.code },
          cause: error,
        },
      );
    }
  }

  forceKillSync(): void {
    if (this.pid <= 0 || this._exitCode !== null) return;
    if (isWindows) {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(this.pid)], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: TASKKILL_TIMEOUT_MS,
      });
      return;
    }
    try {
      process.kill(-this.pid, 'SIGKILL');
    } catch {
      try {
        this._child.kill('SIGKILL');
      } catch {
      }
    }
  }

  isProcessGroupAlive(): boolean {
    if (this.pid <= 0) return false;
    if (isWindows) return this._exitCode === null;
    try {
      process.kill(-this.pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  }

  dispose(options?: HostProcessDisposeOptions): void {
    if (this._disposed) return;
    this._disposed = true;
    this.stdin.destroy();
    if (options?.keepOpenOutputStreams === true) {
      releaseOutputReadable(this.stdout);
      if (this.stderr !== this.stdout) {
        releaseOutputReadable(this.stderr);
      }
      return;
    }
    this.stdout.destroy();
    if (this.stderr !== this.stdout) {
      this.stderr.destroy();
    }
  }
}

export class HostProcessService implements IHostProcessService {
  declare readonly _serviceBrand: undefined;
  readonly supportsOutputFile = true;

  async spawn(
    command: string,
    args: readonly string[] = [],
    options: HostProcessOptions = {},
  ): Promise<IHostProcess> {
    if (options.cwd !== undefined) {
      const cwdStat = await stat(options.cwd).catch(() => undefined);
      if (cwdStat === undefined || !cwdStat.isDirectory()) {
        throw new HostProcessError(
          HostProcessErrorCode.SpawnFailed,
          `Failed to spawn "${command}": cwd ${options.cwd} does not exist or is not a directory`,
          {
            details: { command, args: [...args], cwd: options.cwd },
          },
        );
      }
    }
    let outputHandle: FileHandle | undefined;
    try {
      if (options.outputFile !== undefined) {
        await mkdir(dirname(options.outputFile), { recursive: true });
        outputHandle = await open(
          options.outputFile,
          constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND,
          0o600,
        );
      }
      const spawnOptions = buildSpawnOptions(options, outputHandle?.fd);
      const spawnImpl = isWindows && options.shell === undefined ? spawn : nodeSpawn;
      const child = spawnImpl(command, [...args], spawnOptions);
      return await waitForSpawn(child, options.mergeStderr ?? false, options.outputFile);
    } catch (error) {
      throw spawnFailedError(command, args, options.cwd, error);
    } finally {
      await outputHandle?.close();
    }
  }
}
