import { appendFileSync } from 'node:fs';
import { spawn as nodeSpawn, spawnSync, type SpawnSyncOptions } from 'node:child_process';

import { windowsSystemProgram } from '#/environment/programPath';
import type { ProcessTree, WindowsShell } from '#/os/interface/processTree';

const isWindows: boolean = process.platform === 'win32';
const TASKKILL_TIMEOUT_MS = 5_000;
const RECORDED_START_SLACK_MS = 10_000;

export const SHELL_ID_ENV = 'KIMI_CODE_SHELL_ID';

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
[ -z "$ended" ] || exit 0
[ -n "$2" ] || exit 1
exec "$taskkill" /T /F /PID "$2"`;

function stopShellCommand(shell: WindowsShell, pid: number | undefined): { args: string[]; env: NodeJS.ProcessEnv } {
  return {
    args: ['-c', STOP_SHELL_SCRIPT, 'stop', `${SHELL_ID_ENV}=${shell.id}`, pid === undefined ? '' : String(pid)],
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

function recordedTaskkillArgs(tree: ProcessTree): string[] {
  const script = [
    `$root = Get-CimInstance Win32_Process -Filter "ProcessId = ${tree.pid}"`,
    `$until = [DateTimeOffset]::FromUnixTimeMilliseconds(${tree.startedAtMs + RECORDED_START_SLACK_MS}).LocalDateTime`,
    `if ($root -and $root.ParentProcessId -eq ${tree.parentPid} -and $root.CreationDate -le $until) { taskkill /T /F /PID ${tree.pid} }`,
  ].join('; ');
  return ['-NoProfile', '-NonInteractive', '-Command', script];
}

function recordedRootArgs(tree: ProcessTree): string[] {
  return ['-o', 'etime=', '-p', String(tree.pid)];
}

type RecordedRoot = 'running' | 'exited' | 'replaced';

function recordedRootFrom(tree: ProcessTree, status: number | null, output: string): RecordedRoot {
  if (status === null) return 'replaced';
  const elapsed = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(output);
  if (status !== 0 || elapsed === null) return 'exited';
  const [days, hours, minutes, seconds] = elapsed.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number];
  const startedAtMs = Date.now() - (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1_000;
  return startedAtMs <= tree.startedAtMs + RECORDED_START_SLACK_MS ? 'running' : 'replaced';
}

function killRecordedRoot(tree: ProcessTree, root: RecordedRoot): void {
  if (root === 'running') killProcessTreeSync(tree);
  else if (root === 'exited') signalLeftoverGroup(tree.pid, 'SIGKILL');
}

function killedPidsFrom(output: string, tree: ProcessTree): number[] {
  const pids = new Set((output.match(/\d+/g) ?? []).map(Number));
  // The root's parent is the process that started it, whose other children must survive.
  pids.delete(tree.parentPid);
  pids.add(tree.pid);
  return [...pids];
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

export function signalLeftoverGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  // The system never reuses a pid while a group of that id has members, so a running
  // process with this pid means the group is gone and the id belongs to someone else.
  if (signalReaches(pid, 0)) return false;
  return signalReaches(-pid, signal);
}

export async function killProcessTree(tree: ProcessTree): Promise<void> {
  if (!isWindows) {
    killProcessTreeSync(tree);
    return;
  }
  const taskkillArgs = ['/T', '/F', '/PID', String(tree.pid)];
  if (tree.shell === undefined) {
    await runBounded(windowsSystemProgram('taskkill.exe'), taskkillArgs);
    return;
  }
  let output = '';
  const onOutput = (chunk: string): void => {
    output += chunk;
  };
  const { args, env } = stopShellCommand(tree.shell, tree.pid);
  if ((await runBounded(tree.shell.path, args, onOutput, env)) !== 0) {
    await runBounded(windowsSystemProgram('taskkill.exe'), taskkillArgs, onOutput);
  }
  await runBounded(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), orphanSweepArgs(killedPidsFrom(output, tree), tree.startedAtMs));
}

function probe(text: string): void {
  const log = process.env['PROBE_LOG'];
  if (log !== undefined) appendFileSync(log, `${text} at=${Date.now()}\n`);
}

export function killProcessTreeSync(tree: ProcessTree): void {
  if (isWindows) {
    const taskkillArgs = ['/T', '/F', '/PID', String(tree.pid)];
    const options: SpawnSyncOptions = { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS };
    if (tree.shell === undefined) {
      const began = Date.now();
      const killed = spawnSync(windowsSystemProgram('taskkill.exe'), taskkillArgs, { ...options, stdio: 'ignore' });
      probe(`taskkill ${tree.pid} status=${String(killed.status)} signal=${String(killed.signal)} error=${String(killed.error)} ms=${Date.now() - began}`);
      return;
    }
    const began = Date.now();
    probe(`shell ${tree.pid} begins`);
    const captured: SpawnSyncOptions = { ...options, stdio: ['ignore', 'pipe', 'ignore'] };
    const { args, env } = stopShellCommand(tree.shell, tree.pid);
    const stopped = spawnSync(tree.shell.path, args, { ...captured, env });
    let output = String(stopped.stdout ?? '');
    if (stopped.status !== 0) output += String(spawnSync(windowsSystemProgram('taskkill.exe'), taskkillArgs, captured).stdout ?? '');
    spawnSync(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), orphanSweepArgs(killedPidsFrom(output, tree), tree.startedAtMs), {
      ...options,
      stdio: 'ignore',
    });
    probe(`shell ${tree.pid} status=${String(stopped.status)} error=${String(stopped.error)} ms=${Date.now() - began}`);
    return;
  }
  if (tree.leaderExited === true) {
    signalLeftoverGroup(tree.pid, 'SIGKILL');
    return;
  }
  try {
    process.kill(-tree.pid, 'SIGKILL');
  } catch {
    signalReaches(tree.pid, 'SIGKILL');
  }
}

export async function killRecordedProcessTree(tree: ProcessTree): Promise<void> {
  let output = '';
  const onOutput = (chunk: string): void => {
    output += chunk;
  };
  if (!isWindows) {
    if (tree.leaderExited === true) {
      signalLeftoverGroup(tree.pid, 'SIGKILL');
      return;
    }
    const status = await runBounded('ps', recordedRootArgs(tree), onOutput);
    killRecordedRoot(tree, recordedRootFrom(tree, status, output));
    return;
  }
  if (tree.shell === undefined) {
    await runBounded(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), recordedTaskkillArgs(tree));
    return;
  }
  const { args, env } = stopShellCommand(tree.shell, undefined);
  if ((await runBounded(tree.shell.path, args, onOutput, env)) !== 0) {
    await runBounded(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), recordedTaskkillArgs(tree), onOutput);
  }
  await runBounded(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), orphanSweepArgs(killedPidsFrom(output, tree), tree.startedAtMs));
}

export function killRecordedProcessTreeSync(tree: ProcessTree): void {
  const options: SpawnSyncOptions = { windowsHide: true, timeout: TASKKILL_TIMEOUT_MS };
  const captured: SpawnSyncOptions = { ...options, stdio: ['ignore', 'pipe', 'ignore'] };
  if (!isWindows) {
    if (tree.leaderExited === true) {
      signalLeftoverGroup(tree.pid, 'SIGKILL');
      return;
    }
    const probe = spawnSync('ps', recordedRootArgs(tree), captured);
    killRecordedRoot(tree, recordedRootFrom(tree, probe.error === undefined ? probe.status : null, String(probe.stdout ?? '')));
    return;
  }
  if (tree.shell === undefined) {
    spawnSync(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), recordedTaskkillArgs(tree), { ...options, stdio: 'ignore' });
    return;
  }
  const { args, env } = stopShellCommand(tree.shell, undefined);
  const stopped = spawnSync(tree.shell.path, args, { ...captured, env });
  let output = String(stopped.stdout ?? '');
  if (stopped.status !== 0) output += String(spawnSync(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), recordedTaskkillArgs(tree), captured).stdout ?? '');
  spawnSync(windowsSystemProgram('WindowsPowerShell', 'v1.0', 'powershell.exe'), orphanSweepArgs(killedPidsFrom(output, tree), tree.startedAtMs), {
    ...options,
    stdio: 'ignore',
  });
}
