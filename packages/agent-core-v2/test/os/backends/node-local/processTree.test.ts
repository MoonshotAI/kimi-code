import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { killProcessTree, killProcessTreeSync, killRecordedProcessTree, killRecordedProcessTreeSync } from '#/os/backends/node-local/processTree';
import type { ProcessTree } from '#/os/interface/processTree';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform === 'win32')('killing a process tree another process started', () => {
  const started: number[] = [];

  afterEach(() => {
    for (const pid of started.splice(0)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
  });

  async function startShell(script: string): Promise<{ tree: ProcessTree; child: number; exited: Promise<unknown> }> {
    const shell = spawn('sh', ['-c', script], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = once(shell, 'exit');
    const [line] = (await once(shell.stdout, 'data')) as [Buffer];
    const child = Number(line.toString().trim());
    started.push(child);
    return { tree: { pid: shell.pid!, parentPid: process.pid, startedAtMs: Date.now() }, child, exited };
  }

  it('ends the process and its children', async () => {
    const { tree, child, exited } = await startShell('sleep 60 & echo $!; wait');

    await killProcessTree(tree);
    await exited;

    await expect.poll(() => isAlive(child)).toBe(false);
  });

  it('ends what a process left behind after it exited', async () => {
    const { tree, child, exited } = await startShell('sleep 60 & echo $!');
    await exited;
    expect(isAlive(child)).toBe(true);

    killProcessTreeSync({ ...tree, leaderExited: true });

    await expect.poll(() => isAlive(child)).toBe(false);
  });

  it('spares a process that took over the id of one that exited', async () => {
    const { tree, child } = await startShell('sleep 60 & echo $!; wait');

    killProcessTreeSync({ ...tree, leaderExited: true });

    expect([isAlive(tree.pid), isAlive(child)]).toEqual([true, true]);
    killProcessTreeSync(tree);
  });

  it.each([
    ['killRecordedProcessTree', killRecordedProcessTree],
    ['killRecordedProcessTreeSync', killRecordedProcessTreeSync],
  ] as const)('%s ends a recorded process that is still running, and its children', async (_name, kill) => {
    const { tree, child, exited } = await startShell('sleep 60 & echo $!; wait');

    await kill(tree);
    await exited;

    await expect.poll(() => isAlive(child)).toBe(false);
  });

  it.each([
    ['killRecordedProcessTree', killRecordedProcessTree],
    ['killRecordedProcessTreeSync', killRecordedProcessTreeSync],
  ] as const)('%s ends what a recorded process left behind after it exited', async (_name, kill) => {
    const { tree, child, exited } = await startShell('sleep 60 & echo $!');
    await exited;
    expect(isAlive(child)).toBe(true);

    await kill(tree);

    await expect.poll(() => isAlive(child)).toBe(false);
  });

  it.each([
    ['killRecordedProcessTree', killRecordedProcessTree],
    ['killRecordedProcessTreeSync', killRecordedProcessTreeSync],
  ] as const)('%s spares a process that started long after the recorded one', async (_name, kill) => {
    const { tree, child } = await startShell('sleep 60 & echo $!; wait');

    await kill({ ...tree, startedAtMs: tree.startedAtMs - 3_600_000 });

    expect([isAlive(tree.pid), isAlive(child)]).toEqual([true, true]);
    killProcessTreeSync(tree);
  });
});

describe('killing a Git Bash command another process started on Windows', () => {
  const ENGINE_PID = 4000;
  const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const BASH: ProcessTree = { pid: 4242, parentPid: ENGINE_PID, startedAtMs: 1_000, shell: { path: 'C:\\Git\\bin\\bash.exe', id: 'shell-1' } };
  const OUTPUT =
    `SUCCESS: The process with PID 5001 (child process of PID 4242) has been terminated.\r\n` +
    `SUCCESS: The process with PID 4242 (child process of PID ${ENGINE_PID}) has been terminated.\r\n`;
  const savedPlatform = process.platform;
  let commands: { command: string; args: readonly string[] }[];
  let statuses: number[];

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    commands = [];
    statuses = [];
    vi.doMock('node:child_process', () => ({
      spawnSync: (command: string, args: readonly string[]) => {
        commands.push({ command, args });
        return { status: statuses.shift() ?? 0, stdout: OUTPUT };
      },
      spawn: (command: string, args: readonly string[]) => {
        commands.push({ command, args });
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn(), unref: vi.fn() });
        queueMicrotask(() => {
          child.stdout.emit('data', Buffer.from(OUTPUT));
          child.emit('close', statuses.shift() ?? 0);
        });
        return child;
      },
    }));
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('node:child_process');
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: savedPlatform });
  });

  it.each(['killProcessTree', 'killProcessTreeSync'] as const)('%s stops the marked shell and sweeps its orphans, sparing the other children of its parent', async (name) => {
    const processTree = await import('#/os/backends/node-local/processTree');

    await processTree[name](BASH);

    expect(commands.map(({ command }) => command)).toEqual(['C:\\Git\\bin\\bash.exe', POWERSHELL]);
    expect(commands[0]!.args).toContain('KIMI_CODE_SHELL_ID=shell-1');
    const killed = /\$killed = @\(([\d,]+)\)/.exec(commands[1]!.args.join(' '))![1]!.split(',').map(Number);
    expect(killed.toSorted((a, b) => a - b)).toEqual([4242, 5001]);
  });

  it.each(['killRecordedProcessTree', 'killRecordedProcessTreeSync'] as const)('%s stops the marked shell by its mark alone', async (name) => {
    const processTree = await import('#/os/backends/node-local/processTree');

    await processTree[name](BASH);

    expect(commands.map(({ command }) => command)).toEqual(['C:\\Git\\bin\\bash.exe', POWERSHELL]);
    expect(commands[0]!.args.slice(-2)).toEqual(['KIMI_CODE_SHELL_ID=shell-1', '']);
  });

  it.each(['killRecordedProcessTree', 'killRecordedProcessTreeSync'] as const)('%s ends a recorded shell nothing carries the mark of only while it is still the process that was started', async (name) => {
    statuses = [1, 0, 0];
    const processTree = await import('#/os/backends/node-local/processTree');

    await processTree[name](BASH);

    expect(commands.map(({ command }) => command)).toEqual(['C:\\Git\\bin\\bash.exe', POWERSHELL, POWERSHELL]);
    expect(commands[1]!.args.at(-1)).toBe(
      '$root = Get-CimInstance Win32_Process -Filter "ProcessId = 4242"; ' +
      '$until = [DateTimeOffset]::FromUnixTimeMilliseconds(11000).LocalDateTime; ' +
      'if ($root -and $root.ParentProcessId -eq 4000 -and $root.CreationDate -le $until) { taskkill /T /F /PID 4242 }',
    );
  });

  it.each(['killRecordedProcessTree', 'killRecordedProcessTreeSync'] as const)('%s ends a recorded process without a shell only while it is still the process that was started', async (name) => {
    const processTree = await import('#/os/backends/node-local/processTree');

    await processTree[name]({ pid: 4300, parentPid: ENGINE_PID, startedAtMs: 2_000 });

    expect(commands).toEqual([{
      command: POWERSHELL,
      args: ['-NoProfile', '-NonInteractive', '-Command',
        '$root = Get-CimInstance Win32_Process -Filter "ProcessId = 4300"; ' +
        '$until = [DateTimeOffset]::FromUnixTimeMilliseconds(12000).LocalDateTime; ' +
        'if ($root -and $root.ParentProcessId -eq 4000 -and $root.CreationDate -le $until) { taskkill /T /F /PID 4300 }'],
    }]);
  });
});
