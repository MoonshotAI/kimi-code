import { randomUUID } from 'node:crypto';
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { mkdir, open, stat } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { Readable, type Writable } from 'node:stream';

import spawn from 'cross-spawn';

import { BufferedReadable } from '#/_base/execEnv/bufferedReadable';
import {
  killProcessTree,
  killProcessTreeSync,
  SHELL_ID_ENV,
  signalLeftoverGroup,
} from '#/os/backends/node-local/processTree';
import type { ProcessTree, WindowsShell } from '#/os/interface/processTree';

import {
  HostProcessError,
  HostProcessErrorCode,
  IHostProcessService,
  type HostProcessOptions,
  type IHostProcess,
} from '#/os/interface/hostProcess';

const isWindows: boolean = process.platform === 'win32';
const WINDOWS_BINARY_EXTENSION = /\.(?:com|exe)$/i;
const WINDOWS_POSIX_SHELL = /(?:^|[\\/])(?:ba)?sh(?:\.exe)?$/i;

function usesCrossSpawn(command: string, options: HostProcessOptions): boolean {
  if (!isWindows || options.shell !== undefined) return false;
  return !(isAbsolute(command) && WINDOWS_BINARY_EXTENSION.test(command));
}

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

function waitForSpawn(
  child: ChildProcess,
  mergeStderr: boolean,
  shell: WindowsShell | undefined,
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
        const proc = new HostProcess(child, mergeStderr, outputFile, shell);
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

// Keeps the text on one line, so that the shell counts the lines of a command from its first one.
function quotedOnOneLine(value: string): string {
  // Git Bash on Windows can collapse a doubled backslash before Bash interprets the
  // ANSI-C string. Use the three-digit octal escape so a following digit stays literal.
  const escaped = value.replaceAll('\\', '\\134').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\r', '\\r');
  return `$'${escaped}'`;
}

// On Windows a child that inherits a file descriptor gets no hidden console of its own and shares
// the terminal Kimi draws on. So the shell opens the output file itself. `eval` reads the command
// only after that, so the shell's own message about a syntax error reaches the file too.
function redirectedByShell(args: readonly string[], outputFile: string): string[] | undefined {
  const [flag, command, ...rest] = args;
  if (flag !== '-c' || command === undefined) return undefined;
  // Bash maps a leading slash to its own root. Use the same file Node opened in the host.
  const target = quotedOnOneLine(resolve(outputFile).replaceAll('\\', '/'));
  return [flag, `exec >| ${target} 2>&1 || exit; eval -- ${quotedOnOneLine(command)}`, ...rest];
}

class HostProcess implements IHostProcess {
  declare readonly _serviceBrand: undefined;

  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly pid: number;
  readonly outputFile: string | undefined;
  readonly processTree: ProcessTree | undefined;

  private readonly _child: ChildProcess;
  private _exitCode: number | null = null;
  private readonly _exitPromise: Promise<number>;
  private _disposed = false;

  constructor(
    child: ChildProcess,
    mergeStderr: boolean,
    outputFile?: string,
    shell?: WindowsShell,
  ) {
    if (child.stdin === null || (outputFile === undefined && child.stdout === null)) {
      throw new HostProcessError(
        HostProcessErrorCode.SpawnFailed,
        'Process must be created with stdin/stdout pipes.',
      );
    }
    if (outputFile === undefined && !mergeStderr && child.stderr === null) {
      throw new HostProcessError(
        HostProcessErrorCode.SpawnFailed,
        'Process must be created with stderr pipe unless mergeStderr is set.',
      );
    }

    this._child = child;
    this.stdin = child.stdin;
    this.stdout = child.stdout === null ? Readable.from([]) : new BufferedReadable(child.stdout);
    this.stderr = mergeStderr
      ? this.stdout
      : child.stderr === null
        ? Readable.from([])
        : new BufferedReadable(child.stderr);
    this.pid = child.pid ?? -1;
    this.outputFile = outputFile;
    this.processTree = this.pid <= 0
      ? undefined
      : { pid: this.pid, parentPid: process.pid, startedAtMs: Date.now() - 1_000, ...(shell === undefined ? {} : { shell }) };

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
      if (this._exitCode === null && this.processTree !== undefined) await killProcessTree(this.processTree);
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
    if (this.processTree === undefined || this._exitCode !== null) return;
    killProcessTreeSync(this.processTree);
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

  signalLeftovers(signal: NodeJS.Signals | 0): boolean {
    if (isWindows || this.pid <= 0 || this._exitCode === null) return false;
    return signalLeftoverGroup(this.pid, signal);
  }

  unref(): void {
    this._child.unref();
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
    const spawnImpl = usesCrossSpawn(command, options) ? spawn : nodeSpawn;
    const shell = isWindows && WINDOWS_POSIX_SHELL.test(command) ? { path: command, id: randomUUID() } : undefined;
    const spawnOptions = shell === undefined ? options : { ...options, env: { ...options.env, [SHELL_ID_ENV]: shell.id } };
    let child: ChildProcess;
    try {
      if (options.outputFile === undefined) {
        child = spawnImpl(command, [...args], buildSpawnOptions(spawnOptions));
        return await waitForSpawn(child, options.mergeStderr ?? false, shell);
      }
      const directory = dirname(options.outputFile);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const redirected = shell === undefined ? undefined : redirectedByShell(args, options.outputFile);
      const fileHandle = await open(options.outputFile, 'w', 0o600);
      if (redirected !== undefined) {
        await fileHandle.close();
        child = spawnImpl(command, redirected, { ...buildSpawnOptions(spawnOptions), stdio: ['pipe', 'ignore', 'ignore'] });
        return await waitForSpawn(child, options.mergeStderr ?? false, shell, options.outputFile);
      }
      let spawned: Promise<IHostProcess>;
      try {
        child = spawnImpl(command, [...args], buildSpawnOptions(spawnOptions, fileHandle.fd));
        spawned = waitForSpawn(child, options.mergeStderr ?? false, shell, options.outputFile);
        void spawned.catch(() => {});
      } finally {
        await fileHandle.close();
      }
      return await spawned;
    } catch (error) {
      throw spawnFailedError(command, args, options.cwd, error);
    }
  }
}
