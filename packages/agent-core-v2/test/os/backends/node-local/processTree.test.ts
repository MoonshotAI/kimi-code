import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { killProcessTree, killProcessTreeSync } from '#/os/backends/node-local/processTree';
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
    for (const pid of started.splice(0)) if (isAlive(pid)) process.kill(pid, 'SIGKILL');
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
});

describe('killing a Git Bash command another process started on Windows', () => {
  const ENGINE_PID = 4000;
  const BASH: ProcessTree = { pid: 4242, parentPid: ENGINE_PID, startedAtMs: 1_000, shell: { path: 'C:\\Git\\bin\\bash.exe', id: 'shell-1' } };
  const OUTPUT =
    `SUCCESS: The process with PID 5001 (child process of PID 4242) has been terminated.\r\n` +
    `SUCCESS: The process with PID 4242 (child process of PID ${ENGINE_PID}) has been terminated.\r\n`;
  const savedPlatform = process.platform;
  let commands: { command: string; args: readonly string[] }[];

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    commands = [];
    vi.doMock('node:child_process', () => ({
      spawnSync: (command: string, args: readonly string[]) => {
        commands.push({ command, args });
        return { status: 0, stdout: OUTPUT };
      },
      spawn: (command: string, args: readonly string[]) => {
        commands.push({ command, args });
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn(), unref: vi.fn() });
        queueMicrotask(() => {
          child.stdout.emit('data', Buffer.from(OUTPUT));
          child.emit('close', 0);
        });
        return child;
      },
    }));
    vi.resetModules();
  });

  afterEach(() => {
    vi.doUnmock('node:child_process');
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: savedPlatform });
  });

  it.each(['killProcessTree', 'killProcessTreeSync'] as const)('%s stops the marked shell and sweeps its orphans, sparing the other children of its parent', async (name) => {
    const processTree = await import('#/os/backends/node-local/processTree');

    await processTree[name](BASH);

    expect(commands.map(({ command }) => command)).toEqual(['C:\\Git\\bin\\bash.exe', 'powershell.exe']);
    expect(commands[0]!.args).toContain('KIMI_CODE_SHELL_ID=shell-1');
    const killed = /\$killed = @\(([\d,]+)\)/.exec(commands[1]!.args.join(' '))![1]!.split(',').map(Number);
    expect(killed.toSorted((a, b) => a - b)).toEqual([4242, 5001]);
  });
});
