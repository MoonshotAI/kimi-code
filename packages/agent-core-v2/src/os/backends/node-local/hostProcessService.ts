import { spawn as nodeSpawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { stat } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';

import spawn from 'cross-spawn';

import { BufferedReadable } from '#/_base/execEnv/bufferedReadable';

import {
  HostProcessError,
  HostProcessErrorCode,
  IHostProcessService,
  type HostProcessOptions,
  type IHostProcess,
  type IHostProcessGroup,
} from '#/os/interface/hostProcess';

const isWindows: boolean = process.platform === 'win32';
const TASKKILL_TIMEOUT_MS = 5_000;
const PROCESS_GROUP_POLL_MS = 1_000;

function buildSpawnOptions(options: HostProcessOptions): SpawnOptions {
  const detached = options.detached ?? !isWindows;
  const spawnOptions: SpawnOptions = {
    cwd: options.cwd,
    env: buildEnv(options.env),
    stdio: options.mergeStderr ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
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

function waitForSpawn(child: ChildProcess, mergeStderr: boolean): Promise<IHostProcess> {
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
        const proc = new HostProcess(child, mergeStderr);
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

  private readonly _child: ChildProcess;
  private readonly _stdoutPipe: BufferedReadable;
  private readonly _stderrPipe: BufferedReadable;
  private _exitCode: number | null = null;
  private readonly _exitPromise: Promise<number>;
  private _disposed = false;
  private _groupAdopted = false;

  constructor(child: ChildProcess, mergeStderr: boolean) {
    if (child.stdin === null || child.stdout === null) {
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

    this._child = child;
    this.stdin = child.stdin;
    this._stdoutPipe = new BufferedReadable(child.stdout);
    this._stderrPipe = mergeStderr
      ? this._stdoutPipe
      : new BufferedReadable(child.stderr as Readable);
    this.stdout = this._stdoutPipe;
    this.stderr = this._stderrPipe;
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
    return processGroupExists(this.pid);
  }

  adoptProcessGroup(killGraceMs: number): IHostProcessGroup | undefined {
    if (isWindows || this._groupAdopted || this._exitCode === null || !this.isProcessGroupAlive()) return undefined;
    this._groupAdopted = true;
    const pipes = [...new Set([this._stdoutPipe, this._stderrPipe])].flatMap((pipe) => pipe.releaseSource() ?? []);
    return new HostProcessGroup(this.pid, pipes, killGraceMs);
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this.stdin.destroy();
    this.stdout.destroy();
    if (this.stderr !== this.stdout) {
      this.stderr.destroy();
    }
  }
}

class HostProcessGroup implements IHostProcessGroup {
  private alive = true;
  private readonly exited: Promise<void>;
  private resolveExited: () => void = () => {};
  private readonly poll: ReturnType<typeof setInterval>;
  private forceKillTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly pgid: number,
    private readonly pipes: readonly Readable[],
    private readonly killGraceMs: number,
  ) {
    this.exited = new Promise<void>((resolve) => {
      this.resolveExited = resolve;
    });
    for (const pipe of pipes) {
      pipe.on('error', () => {});
      pipe.resume();
    }
    this.poll = setInterval(() => {
      this.refresh();
    }, PROCESS_GROUP_POLL_MS);
    this.poll.unref?.();
  }

  wait(): Promise<void> {
    return this.exited;
  }

  forceKillSync(): void {
    if (this.refresh()) signalProcessGroup(this.pgid, 'SIGKILL');
  }

  forceKillAfterGrace(): void {
    if (!this.refresh() || this.forceKillTimer !== undefined) return;
    this.forceKillTimer = setTimeout(() => {
      this.forceKillSync();
    }, this.killGraceMs);
    this.forceKillTimer.unref?.();
  }

  dispose(): void {
    if (!this.refresh()) return;
    signalProcessGroup(this.pgid, 'SIGTERM');
    this.forceKillAfterGrace();
  }

  private refresh(): boolean {
    if (!this.alive) return false;
    if (processGroupExists(this.pgid)) return true;
    this.alive = false;
    clearInterval(this.poll);
    clearTimeout(this.forceKillTimer);
    for (const pipe of this.pipes) pipe.destroy();
    this.resolveExited();
    return false;
  }
}

function processGroupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function signalProcessGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
  }
}

export class HostProcessService implements IHostProcessService {
  declare readonly _serviceBrand: undefined;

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
    const spawnOptions = buildSpawnOptions(options);
    const spawnImpl = isWindows && options.shell === undefined ? spawn : nodeSpawn;
    let child: ChildProcess;
    try {
      child = spawnImpl(command, [...args], spawnOptions);
      return await waitForSpawn(child, options.mergeStderr ?? false);
    } catch (error) {
      throw spawnFailedError(command, args, options.cwd, error);
    }
  }
}
