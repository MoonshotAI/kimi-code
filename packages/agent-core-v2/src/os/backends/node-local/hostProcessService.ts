import { randomUUID } from 'node:crypto';
import { spawn as nodeSpawn, spawnSync, type ChildProcess, type SpawnOptions, type SpawnSyncOptions } from 'node:child_process';
import { mkdir, open, stat } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { Readable, type Writable } from 'node:stream';

import spawn from 'cross-spawn';

import { BufferedReadable } from '#/_base/execEnv/bufferedReadable';
import { windowsSystemProgram } from '#/environment/programPath';

import {
  HostProcessError,
  HostProcessErrorCode,
  IHostProcessService,
  type HostProcessOptions,
  type IHostProcess,
} from '#/os/interface/hostProcess';

const isWindows: boolean = process.platform === 'win32';
const TASKKILL_TIMEOUT_MS = 5_000;
const WINDOWS_BINARY_EXTENSION = /\.(?:com|exe)$/i;
const WINDOWS_POSIX_SHELL = /(?:^|[\\/])(?:ba)?sh(?:\.exe)?$/i;

const SHELL_ID_ENV = 'KIMI_CODE_SHELL_ID';

// `taskkill /T` alone cannot stop a Git Bash command. It ends the running program before the shell,
// which then starts the next part of the command, and it misses the MSYS programs the shell started:
// their Windows parent is already gone. So the MSYS processes carrying the shell's id are ended from
// the top down, each shell confirmed gone before its children. Prints the Windows ids it ended.
const STOP_SHELL_SCRIPT = `
taskkill=$SYSTEMROOT/System32/taskkill.exe
ended=
for pass in 1 2 3 4 5; do
  members= parents=
  for dir in /proc/[0-9]*; do
    while IFS= read -r -d '' entry; do
      [ "$entry" = "$1" ] || continue
      pid=\${dir#/proc/} parent=
      read -r parent < "$dir/ppid"
      read -r winpid < "$dir/winpid" && echo "$winpid"
      members="$members $pid" parents="$parents $parent"
      eval "parent_$pid=\\$parent"
      break
    done < "$dir/environ"
  done
  [ -n "$members" ] || break
  ended=1 level= leaves= trees=
  for pid in $members; do
    eval "parent=\\$parent_$pid"
    case "$members " in *" $parent "*) ;; *) level="$level $pid" ;; esac
  done
  while [ -n "$level" ]; do
    shells= next=
    for pid in $level; do
      case "$parents " in *" $pid "*) shells="$shells $pid" ;; *) leaves="$leaves $pid" ;; esac
    done
    for pid in $members; do
      eval "parent=\\$parent_$pid"
      case "$level " in *" $parent "*) next="$next $pid" ;; esac
    done
    if [ -n "$shells" ]; then
      kill -KILL $shells
      limit=$((SECONDS + 3))
      while kill -0 $shells && [ $SECONDS -lt $limit ]; do :; done
    fi
    level=$next
  done
  for pid in $leaves; do
    winpid=
    read -r winpid < "/proc/$pid/winpid" && trees="$trees /PID $winpid"
  done
  [ -z "$trees" ] || "$taskkill" /T /F $trees
  [ -z "$leaves" ] || kill -KILL $leaves
done
[ -n "$ended" ] || exec "$taskkill" /T /F /PID "$2"
exit 0`;

interface WindowsShell {
  readonly path: string;
  readonly id: string;
}

function stopShellCommand(shell: WindowsShell, pid: number): { args: string[]; env: NodeJS.ProcessEnv } {
  return {
    args: ['-c', STOP_SHELL_SCRIPT, 'stop', `${SHELL_ID_ENV}=${shell.id}`, String(pid)],
    // Keep MSYS from rewriting `/T` into a path, and the user's startup file from running.
    env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*', MSYS_NO_PATHCONV: '1', BASH_ENV: '' },
  };
}

// MSYS creates a forked child suspended and resumes it from the parent. A child that
// was not visible yet when its parent ended stays suspended for good.
function orphanSweepArgs(killedPids: readonly number[], startedAtMs: number): string[] {
  const script = [
    `$killed = @(${killedPids.join(',')})`,
    `$since = [DateTimeOffset]::FromUnixTimeMilliseconds(${startedAtMs}).LocalDateTime`,
    '$all = Get-CimInstance Win32_Process',
    '$live = @($all | ForEach-Object { $_.ProcessId })',
    '$all | Where-Object { $killed -contains $_.ParentProcessId -and $live -notcontains $_.ParentProcessId -and $_.CreationDate -ge $since } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }',
  ].join('; ');
  return ['-NoProfile', '-NonInteractive', '-Command', script];
}

function killedPidsFrom(output: string, rootPid: number): number[] {
  const pids = new Set((output.match(/\d+/g) ?? []).map(Number));
  // The root's parent is this process, and its other children must survive.
  pids.delete(process.pid);
  pids.add(rootPid);
  return [...pids];
}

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

async function runBounded(
  command: string,
  args: readonly string[],
  onOutput?: (chunk: string) => void,
  env?: NodeJS.ProcessEnv,
): Promise<number | null> {
  const child = nodeSpawn(command, args, {
    stdio: onOutput === undefined ? 'ignore' : ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    env,
  });
  if (onOutput !== undefined) child.stdout?.on('data', (data: Buffer) => onOutput(data.toString()));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const exitCode = await Promise.race([
    new Promise<number | null>((resolve) => {
      child.once('error', () => {
        resolve(null);
      });
      child.once('close', resolve);
    }),
    new Promise<undefined>((resolve) => {
      timeout = setTimeout(() => {
        resolve(undefined);
      }, TASKKILL_TIMEOUT_MS);
      timeout.unref?.();
    }),
  ]);
  clearTimeout(timeout);
  if (exitCode !== undefined) return exitCode;
  child.stdout?.destroy();
  child.unref();
  child.kill();
  return null;
}

function signalReaches(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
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
  private readonly _startedAtMs = Date.now() - 1_000;

  constructor(
    child: ChildProcess,
    mergeStderr: boolean,
    outputFile?: string,
    private readonly _shell?: WindowsShell,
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
      if (this._shell === undefined) {
        await runBounded(windowsSystemProgram('taskkill.exe'), taskkillArgs);
        return;
      }
      let output = '';
      const onOutput = (chunk: string): void => {
        output += chunk;
      };
      const { args, env } = stopShellCommand(this._shell, this.pid);
      if ((await runBounded(this._shell.path, args, onOutput, env)) !== 0) {
        await runBounded(windowsSystemProgram('taskkill.exe'), taskkillArgs, onOutput);
      }
      await runBounded(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), orphanSweepArgs(killedPidsFrom(output, this.pid), this._startedAtMs));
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
      const taskkillArgs = ['/T', '/F', '/PID', String(this.pid)];
      const options: SpawnSyncOptions = { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS };
      if (this._shell === undefined) {
        spawnSync(windowsSystemProgram('taskkill.exe'), taskkillArgs, { ...options, stdio: 'ignore' });
        return;
      }
      const captured: SpawnSyncOptions = { ...options, stdio: ['ignore', 'pipe', 'ignore'] };
      const { args, env } = stopShellCommand(this._shell, this.pid);
      const stopped = spawnSync(this._shell.path, args, { ...captured, env });
      let output = String(stopped.stdout ?? '');
      if (stopped.status !== 0) output += String(spawnSync(windowsSystemProgram('taskkill.exe'), taskkillArgs, captured).stdout ?? '');
      spawnSync(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), orphanSweepArgs(killedPidsFrom(output, this.pid), this._startedAtMs), {
        ...options,
        stdio: 'ignore',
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

  signalLeftovers(signal: NodeJS.Signals | 0): boolean {
    if (isWindows || this.pid <= 0 || this._exitCode === null) return false;
    // The system never reuses a pid while a group of that id has members, so a running
    // process with this pid means the group is gone and the id belongs to someone else.
    if (signalReaches(this.pid, 0)) return false;
    return signalReaches(-this.pid, signal);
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
      const fileHandle = await open(options.outputFile, 'w', 0o600);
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
