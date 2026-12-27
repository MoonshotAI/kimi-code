import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as nativeJoin } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import {
  HostProcessError,
  HostProcessErrorCode,
  IHostProcessService,
} from '#/os/interface/hostProcess';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';

async function collect(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const TASKKILL = 'C:\\Windows\\System32\\taskkill.exe';

describe('HostProcessService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.define(IHostProcessService, HostProcessService);
      },
    });
  });

  afterEach(() => {
    disposables.dispose();
  });

  it('spawns a process and captures stdout + exit code', async () => {
    const svc = ix.get(IHostProcessService);
    const proc = await svc.spawn('node', ['-e', 'process.stdout.write("ok")']);
    const out = await collect(proc.stdout);
    expect(out).toBe('ok');
    expect(await proc.wait()).toBe(0);
    expect(proc.exitCode).toBe(0);
  });

  it('passes env overrides to the child', async () => {
    const svc = ix.get(IHostProcessService);
    const proc = await svc.spawn('node', ['-e', 'process.stdout.write(process.env.FOO ?? "")'], {
      env: { FOO: 'bar' },
    });
    const out = await collect(proc.stdout);
    expect(out).toBe('bar');
    expect(await proc.wait()).toBe(0);
  });

  it.skipIf(process.platform === 'win32')('throws a coded error when the command does not exist', async () => {
    const svc = ix.get(IHostProcessService);
    await expect(svc.spawn('definitely-not-a-real-command-42')).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(HostProcessError);
      const error = err as HostProcessError;
      expect(error.code).toBe(HostProcessErrorCode.SpawnFailed);
      expect(error.code).toBe('os.process.spawn_failed');
      expect(error.details).toMatchObject({
        command: 'definitely-not-a-real-command-42',
        errno: 'ENOENT',
      });
      expect(error.cause).toBeInstanceOf(Error);
      return true;
    });
  });

  it('terminates a running process with kill()', async () => {
    const svc = ix.get(IHostProcessService);
    const proc = await svc.spawn('node', ['-e', 'setTimeout(() => {}, 30000)']);
    expect(proc.pid).toBeGreaterThan(0);
    await proc.kill('SIGTERM');
    const code = await proc.wait();
    expect(code).not.toBe(0);
  });

  it('force-kills the whole process group synchronously, including children that ignore SIGTERM', async () => {
    const svc = ix.get(IHostProcessService);
    const grandchild = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
    const proc = await svc.spawn('node', [
      '-e',
      `const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'ignore' }); console.log(child.pid); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)`,
    ]);
    let firstLine = '';
    for await (const chunk of proc.stdout) {
      firstLine += String(chunk);
      if (firstLine.includes('\n')) break;
    }
    const grandchildPid = Number(firstLine.trim());
    expect(grandchildPid).toBeGreaterThan(0);
    const isAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(isAlive(grandchildPid)).toBe(true);

    proc.forceKillSync?.();

    expect(await proc.wait()).not.toBe(0);
    await vi.waitFor(() => expect(isAlive(grandchildPid)).toBe(false));
    proc.forceKillSync?.();
    await proc.dispose();
  });

  it('terminates a process that outlives its timeout', async () => {
    const svc = ix.get(IHostProcessService);
    const proc = await svc.spawn('node', ['-e', 'setTimeout(() => {}, 30000)'], { timeout: 200 });
    const code = await proc.wait();
    expect(code).not.toBe(0);
  });

  it.skipIf(process.platform === 'win32')('still reaches the processes its group left behind after it exits', async () => {
    const svc = ix.get(IHostProcessService);
    const proc = await svc.spawn('node', [
      '-e',
      "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' }).unref()",
    ]);
    try {
      expect(await proc.wait()).toBe(0);
      expect(proc.isProcessGroupAlive?.()).toBe(true);
      await proc.kill('SIGKILL');
      await expect.poll(() => proc.isProcessGroupAlive?.()).toBe(false);
    } finally {
      await proc.kill('SIGKILL');
      await proc.dispose();
    }
  });

  it.skipIf(process.platform === 'win32')('signals only what a process left behind, and never a group whose id was taken over', async () => {
    const svc = ix.get(IHostProcessService);
    const proc = await svc.spawn('sh', ['-c', 'sleep 30 > /dev/null 2>&1 & read line']);
    const kill = vi.spyOn(process, 'kill');
    try {
      expect(proc.signalLeftovers?.('SIGKILL')).toBe(false);
      expect(kill).not.toHaveBeenCalled();

      proc.stdin.end();
      await proc.wait();
      expect(proc.signalLeftovers?.(0)).toBe(true);

      kill.mockImplementation(() => true);
      expect(proc.signalLeftovers?.('SIGKILL')).toBe(false);
      expect(kill).not.toHaveBeenCalledWith(-proc.pid, 'SIGKILL');
      kill.mockRestore();

      expect(proc.signalLeftovers?.('SIGTERM')).toBe(true);
      await expect.poll(() => proc.signalLeftovers?.(0)).toBe(false);
    } finally {
      kill.mockRestore();
      await proc.kill('SIGKILL');
      await proc.dispose();
    }
  });

  it.skipIf(process.platform !== 'win32')('executes a batch script resolved from PATH', async () => {
    const svc = ix.get(IHostProcessService);
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-spawn-cmd-'));
    try {
      await writeFile(nativeJoin(dir, 'echo-args.cmd'), '@echo %*\r\n');
      const proc = await svc.spawn('echo-args', ['hello', 'a b'], { env: { PATH: dir } });
      const out = await collect(proc.stdout);
      expect(out.trim()).toBe('"hello" "a b"');
      expect(await proc.wait()).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('redirects child stdout and stderr directly to outputFile without parent pipes', async () => {
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'host-proc-out-'));
    try {
      const outputFile = nativeJoin(dir, 'tasks', 'bash-test0000', 'output.log');
      const probe = 'const fs=require("node:fs");console.log("out");console.error("err");console.log(JSON.stringify({file:fs.fstatSync(1).isFile(),fifo:Boolean(fs.fstatSync(1).isFIFO?.())}))';
      const proc = await ix.get(IHostProcessService).spawn(process.execPath, ['-e', probe], { outputFile });
      expect(proc.outputFile).toBe(outputFile);
      expect(await collect(proc.stdout)).toBe('');
      expect(await proc.wait()).toBe(0);
      await proc.dispose();

      const content = await readFile(outputFile, 'utf8');
      expect(content).toContain('out\n');
      expect(content).toContain('err\n');
      expect(content).toContain('{"file":true,"fifo":false}');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('sets restrictive permissions on outputFile and its parent directories', async () => {
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'host-proc-mode-'));
    try {
      const outputFile = nativeJoin(dir, 'tasks', 'bash-mode0000', 'output.log');
      const proc = await ix.get(IHostProcessService).spawn(process.execPath, ['-e', ''], { outputFile });
      proc.stdin.end();
      await proc.wait();
      await proc.dispose();

      expect((await stat(outputFile)).mode & 0o777).toBe(0o600);
      expect((await stat(nativeJoin(dir, 'tasks'))).mode & 0o777).toBe(0o700);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('does not chmod existing ancestor directories of outputFile', async () => {
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'host-proc-anc-'));
    const parent = nativeJoin(dir, 'shared');
    await mkdir(parent, { mode: 0o755 });
    await chmod(parent, 0o755);
    try {
      const outputFile = nativeJoin(parent, 'nested', 'output.log');
      const proc = await ix.get(IHostProcessService).spawn(process.execPath, ['-e', ''], { outputFile });
      proc.stdin.end();
      await proc.wait();
      await proc.dispose();
      expect((await stat(parent)).mode & 0o777).toBe(0o755);
      expect((await stat(nativeJoin(parent, 'nested'))).mode & 0o777).toBe(0o700);
    } finally {
      await chmod(parent, 0o700).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a missing command with outputFile without an unhandled rejection', async () => {
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'host-proc-enoent-'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const outputFile = nativeJoin(dir, 'tasks', 'bash-enoent00', 'output.log');
      await expect(
        ix.get(IHostProcessService).spawn('definitely-not-a-real-command-outputfile-42', [], { outputFile }),
      ).rejects.toMatchObject({ code: HostProcessErrorCode.SpawnFailed });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps a detached background writer alive without SIGPIPE after the parent disposes the process handle', async () => {
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'host-proc-detach-'));
    try {
      const outputFile = nativeJoin(dir, 'output.log');
      const doneFile = nativeJoin(dir, 'done');
      const script = `setTimeout(() => { process.stdout.write("after-parent-dispose\\n"); require("node:fs").writeFileSync(${JSON.stringify(doneFile)}, "ok"); process.exit(0); }, 150)`;
      const proc = await ix.get(IHostProcessService).spawn(process.execPath, ['-e', script], { outputFile });
      proc.stdin.end();
      await proc.dispose();
      await vi.waitFor(async () => {
        expect(await readFile(doneFile, 'utf8').catch(() => '')).toBe('ok');
      });
      expect(await readFile(outputFile, 'utf8')).toBe('after-parent-dispose\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('HostProcessService on Windows', () => {
  let savedPlatform: string;
  let spawnedCommands: string[];
  let nativeSpawnOptions: Array<{ shell?: boolean; windowsHide?: boolean; stdio?: unknown }>;
  let nativeSpawnArgs: Array<readonly string[]>;
  let crossSpawnCalls: Array<{
    command: string;
    args: readonly string[];
    options: { cwd?: string; env?: Record<string, string>; windowsHide?: boolean; detached?: boolean };
  }>;
  let crossSpawnError: (Error & { code: string }) | undefined;
  let autoSpawn: boolean;
  let crossSpawnChild: (EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough }) | undefined;
  let taskkills: Array<{ kill: ReturnType<typeof vi.fn>; unref: ReturnType<typeof vi.fn> }>;
  let syncSpawns: Array<{ command: string; args: readonly string[]; options: { timeout?: number; windowsHide?: boolean } }>;

  beforeEach(() => {
    savedPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    spawnedCommands = [];
    nativeSpawnOptions = [];
    nativeSpawnArgs = [];
    crossSpawnCalls = [];
    crossSpawnError = undefined;
    autoSpawn = true;
    crossSpawnChild = undefined;
    taskkills = [];
    syncSpawns = [];
    vi.doMock('cross-spawn', () => ({
      default: (
        command: string,
        args: readonly string[],
        options: { cwd?: string; env?: Record<string, string>; windowsHide?: boolean; detached?: boolean },
      ) => {
        crossSpawnCalls.push({ command, args, options });
        if (crossSpawnError !== undefined) throw crossSpawnError;
        const child = Object.assign(new EventEmitter(), {
          pid: 4242,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: vi.fn(() => true),
          unref: vi.fn(),
        });
        crossSpawnChild = child;
        if (autoSpawn) queueMicrotask(() => child.emit('spawn'));
        return child;
      },
    }));
    vi.doMock('node:child_process', async (importOriginal) => ({
      ...(await importOriginal<typeof import('node:child_process')>()),
      spawnSync: (command: string, args: readonly string[], options: { timeout?: number; windowsHide?: boolean }) => {
        syncSpawns.push({ command, args, options });
        return { status: 0 };
      },
      spawn: (command: string, args: readonly string[], options: { shell?: boolean; windowsHide?: boolean }) => {
        spawnedCommands.push([command, ...args].join(' '));
        if (command !== TASKKILL) {
          nativeSpawnOptions.push(options);
          nativeSpawnArgs.push(args);
        }
        const child = Object.assign(new EventEmitter(), {
          pid: 4242,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: vi.fn(() => true),
          unref: vi.fn(),
        });
        if (command === TASKKILL) taskkills.push(child);
        else queueMicrotask(() => child.emit('spawn'));
        return child;
      },
    }));
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.doUnmock('cross-spawn');
    vi.doUnmock('node:child_process');
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: savedPlatform });
  });

  it('force-kills the process tree with a bounded synchronous taskkill until the process exits', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn('node', ['-e', 'setTimeout(() => {}, 30000)']);

    proc.forceKillSync?.();

    expect(syncSpawns).toEqual([
      { command: TASKKILL, args: ['/T', '/F', '/PID', '4242'], options: expect.objectContaining({ timeout: 5_000, windowsHide: true }) },
    ]);
    crossSpawnChild?.emit('exit', 1);
    proc.forceKillSync?.();
    expect(syncSpawns).toHaveLength(1);
  });

  it('reports Windows process group liveness until the child exits without probing a negative PID', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('no process group'), { code: 'ESRCH' });
    });
    const proc = await new WindowsHostProcessService().spawn('fake-tool');
    try {
      expect(proc.isProcessGroupAlive?.()).toBe(true);
      crossSpawnChild!.emit('exit', 0);
      expect(proc.isProcessGroupAlive?.()).toBe(false);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
      await proc.dispose();
    }
  });

  it.each([true, false])('preserves an explicit detached value of %s on Windows', async (detached) => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn('fake-tool', [], { detached });
    try {
      expect(crossSpawnCalls).toHaveLength(1);
      expect(crossSpawnCalls[0]!.options.detached).toBe(detached);
    } finally {
      await proc.dispose();
    }
  });

  it('keeps commands attached by default on Windows so their console programs open no window', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn('fake-tool');
    try {
      expect(crossSpawnCalls.map((call) => call.options)).toEqual([
        expect.objectContaining({ detached: false, windowsHide: true }),
      ]);
    } finally {
      await proc.dispose();
    }
  });

  it('lets the shell open the output file, so the command inherits no descriptor that would keep it on this console', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const dir = await mkdtemp(nativeJoin(tmpdir(), "it's output "));
    const outputFile = nativeJoin(dir, 'output.log');
    const command = [String.raw`printf '%s\n' 'a\nb "ü" $HOME'`, 'nosuch-command', 'echo "args: $#" >&2', 'if'].join('\n');
    const proc = await new WindowsHostProcessService().spawn('C:\\Git\\bin\\bash.exe', ['-c', command], { outputFile });
    try {
      const spawned = crossSpawnCalls[0] ?? { args: nativeSpawnArgs[0]!, options: nativeSpawnOptions[0]! };
      expect(spawned.options).toMatchObject({ stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, detached: false });
      if (savedPlatform === 'win32') return;
      const { spawnSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
      const direct = spawnSync('bash', ['-c', command], { encoding: 'utf8' });
      const expectedLine = /line (\d+): nosuch-command: command not found/.exec(direct.stderr)?.[1];
      expect(expectedLine).toBeDefined();
      const major = Number(/version (\d+)\./.exec(spawnSync('bash', ['--version'], { encoding: 'utf8' }).stdout)?.[1]);
      expect(spawnSync('bash', [...spawned.args], { encoding: 'utf8' })).toMatchObject({
        status: major >= 4 ? 2 : 1,
        stdout: '',
        stderr: '',
      });
      const output = await readFile(outputFile, 'utf8');
      expect(output.split('\n')).toEqual([
        String.raw`a\nb "ü" $HOME`,
        expect.stringMatching(new RegExp(`line ${expectedLine}: nosuch-command: command not found$`)),
        'args: 0',
        expect.stringMatching(/line [45]: syntax error/),
        '',
      ]);
    } finally {
      await proc.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('captures output under noclobber, runs leading-dash commands, and aborts if output redirection fails', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-shell-redirect-'));
    const svc = new WindowsHostProcessService();
    const procs: Array<{ dispose(): void }> = [];
    try {
      if (savedPlatform === 'win32') return;
      const { spawnSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process');

      const lastArgs = (): readonly string[] => (crossSpawnCalls.at(-1)?.args ?? nativeSpawnArgs.at(-1))!;

      const clobberFile = nativeJoin(dir, 'clobber.log');
      procs.push(await svc.spawn('C:\\Git\\bin\\bash.exe', ['-c', 'echo captured; echo err >&2'], { outputFile: clobberFile }));
      const clobberArgs = lastArgs();
      expect(
        spawnSync('bash', [...clobberArgs], {
          env: { ...process.env, SHELLOPTS: 'noclobber' },
          encoding: 'utf8',
        }),
      ).toMatchObject({ status: 0, stdout: '', stderr: '' });
      expect(await readFile(clobberFile, 'utf8')).toBe('captured\nerr\n');

      const dashFile = nativeJoin(dir, 'dash.log');
      procs.push(await svc.spawn('C:\\Git\\bin\\bash.exe', ['-c', '-not-a-command'], { outputFile: dashFile }));
      const dashArgs = lastArgs();
      expect(spawnSync('bash', [...dashArgs], { encoding: 'utf8' })).toMatchObject({
        status: 127,
        stdout: '',
        stderr: '',
      });
      expect(await readFile(dashFile, 'utf8')).toMatch(/-not-a-command: command not found/);

      const blockedFile = nativeJoin(dir, 'blocked.log');
      const markerFile = nativeJoin(dir, 'ran.txt');
      procs.push(await svc.spawn('C:\\Git\\bin\\bash.exe', ['-c', 'echo ran > ran.txt'], { outputFile: blockedFile }));
      const blockedArgs = lastArgs();
      await rm(blockedFile);
      await mkdir(blockedFile);
      const blockedResult = spawnSync('bash', [...blockedArgs], { cwd: dir, encoding: 'utf8' });
      expect(blockedResult.status).not.toBe(0);
      await expect(readFile(markerFile, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      for (const proc of procs) proc.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('falls back to taskkill when the shell cannot stop itself, and sweeps orphans without counting this process as killed', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn('C:\\Git\\bin\\bash.exe', ['-c', 'true']);
    const kill = proc.kill('SIGTERM');
    expect(taskkills).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5_000);

    const taskkill = taskkills[0] as unknown as EventEmitter & { stdout: PassThrough };
    taskkill.stdout.emit(
      'data',
      Buffer.from(
        `SUCCESS: The process with PID 5001 (child process of PID 4242) has been terminated.\r\n` +
          `SUCCESS: The process with PID 4242 (child process of PID ${process.pid}) has been terminated.\r\n`,
      ),
    );
    taskkill.emit('close', 0);
    await vi.advanceTimersByTimeAsync(5_000);
    await kill;

    const sweep = spawnedCommands.find((command) => command.startsWith('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe '))!;
    const killed = /\$killed = @\(([\d,]+)\)/.exec(sweep)![1]!.split(',').map(Number);
    expect(killed.toSorted((a, b) => a - b)).toEqual([4242, 5001]);
  });

  it('stops waiting for a taskkill that never exits and terminates it', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn('node', ['-e', 'setTimeout(() => {}, 30000)']);
    let killed = false;
    const kill = proc.kill('SIGTERM').then(() => {
      killed = true;
    });

    await vi.advanceTimersByTimeAsync(5_000);

    expect(spawnedCommands).toContain(`${TASKKILL} /T /F /PID 4242`);
    expect(killed).toBe(true);
    expect(taskkills).toHaveLength(1);
    expect(taskkills[0]?.kill).toHaveBeenCalled();
    expect(taskkills[0]?.unref).toHaveBeenCalled();
    await kill;
  });

  it('delegates spawning to cross-spawn with env and cwd forwarded', async () => {
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-spawn-cmd-'));
    try {
      const { HostProcessService: WindowsHostProcessService } = await import(
        '#/os/backends/node-local/hostProcessService'
      );
      await new WindowsHostProcessService().spawn('fake-tool', ['-y', 'some value'], {
        cwd: dir,
        env: { FOO: 'bar' },
      });
      expect(crossSpawnCalls).toHaveLength(1);
      const call = crossSpawnCalls[0]!;
      expect(call.command).toBe('fake-tool');
      expect(call.args).toEqual(['-y', 'some value']);
      expect(call.options.cwd).toBe(dir);
      expect(call.options.env?.['FOO']).toBe('bar');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('uses native spawn for commands with an explicit shell option', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    await new WindowsHostProcessService().spawn('fake-tool', [], { shell: true });
    expect(crossSpawnCalls).toEqual([]);
    expect(spawnedCommands).toEqual(['fake-tool']);
  });

  it.each([
    { kind: 'a resolved .exe path', command: nativeJoin(tmpdir(), 'git.exe') },
    { kind: 'a resolved .EXE path', command: nativeJoin(tmpdir(), 'GIT.EXE') },
    { kind: 'a resolved .com path', command: nativeJoin(tmpdir(), 'tool.com') },
  ])('starts $kind with native spawn', async ({ command }) => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn(command, ['status']);
    try {
      expect(crossSpawnCalls).toEqual([]);
      expect(spawnedCommands).toEqual([`${command} status`]);
      expect(nativeSpawnOptions).toEqual([expect.objectContaining({ windowsHide: true })]);
    } finally {
      await proc.dispose();
    }
  });

  it.each([
    { kind: 'a resolved .cmd path', command: nativeJoin(tmpdir(), 'npx.cmd') },
    { kind: 'a resolved .bat path', command: nativeJoin(tmpdir(), 'build.bat') },
    { kind: 'a bare program name', command: 'git' },
    { kind: 'a bare .exe name', command: 'git.exe' },
    { kind: 'a relative .exe path', command: nativeJoin('bin', 'git.exe') },
  ])('keeps cross-spawn for $kind', async ({ command }) => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn(command, ['status']);
    try {
      expect(crossSpawnCalls.map((call) => [call.command, ...call.args])).toEqual([[command, 'status']]);
      expect(spawnedCommands).toEqual([]);
    } finally {
      await proc.dispose();
    }
  });

  it('hides the console window by default for shell and cross-spawn launches', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const svc = new WindowsHostProcessService();
    await svc.spawn('fake-hook', [], { shell: true });
    await svc.spawn('fake-tool');
    expect(nativeSpawnOptions).toEqual([expect.objectContaining({ shell: true, windowsHide: true })]);
    expect(crossSpawnCalls.map((call) => call.options.windowsHide)).toEqual([true]);
  });

  it('normalizes a synchronous spawn failure into HostProcessError', async () => {
    crossSpawnError = Object.assign(new Error('The operation is not permitted'), { code: 'EINVAL' });
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const { HostProcessError: WindowsHostProcessError } = await import('#/os/interface/hostProcess');
    await expect(new WindowsHostProcessService().spawn('fake-tool.cmd')).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(WindowsHostProcessError);
      const error = err as HostProcessError;
      expect(error.code).toBe(HostProcessErrorCode.SpawnFailed);
      expect(error.details).toMatchObject({ command: 'fake-tool.cmd', errno: 'EINVAL' });
      expect(error.cause).toBe(crossSpawnError);
      return true;
    });
  });

  it('keeps the child spawn error as cause and handles pipe errors until cleanup closes them', async () => {
    autoSpawn = false;
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const svc = new WindowsHostProcessService();
    const pending = svc.spawn('fake-tool');
    const child = crossSpawnChild!;
    const pipes = [child.stdin, child.stdout, child.stderr];
    const pipeError = Object.assign(new Error('read ENOTCONN'), { code: 'ENOTCONN' });
    const spawnError = Object.assign(new Error('spawn fake-tool ENOENT'), { code: 'ENOENT' });
    for (const pipe of pipes) expect(() => pipe.emit('error', pipeError)).not.toThrow();
    child.emit('error', spawnError);
    for (const pipe of pipes) expect(() => pipe.emit('error', pipeError)).not.toThrow();
    await expect(pending).rejects.toSatisfy((error: HostProcessError) => {
      expect(error.code).toBe(HostProcessErrorCode.SpawnFailed);
      expect(error.details).toMatchObject({ command: 'fake-tool', errno: 'ENOENT' });
      expect(error.cause).toBe(spawnError);
      return true;
    });
    await vi.runAllTimersAsync();
    for (const pipe of pipes) {
      expect(pipe.destroyed).toBe(true);
      expect(pipe.listenerCount('error')).toBe(0);
      expect(pipe.listenerCount('close')).toBe(0);
    }
    autoSpawn = true;
    const next = await svc.spawn('fake-tool');
    await next.dispose();
  });

  it('hands successful pipes to the process without retaining startup listeners', async () => {
    const { HostProcessService: WindowsHostProcessService } = await import(
      '#/os/backends/node-local/hostProcessService'
    );
    const proc = await new WindowsHostProcessService().spawn('fake-tool');
    expect(crossSpawnChild!.stdin.listenerCount('error')).toBe(0);
    expect(crossSpawnChild!.stdin.listenerCount('close')).toBe(0);
    expect(crossSpawnChild!.stdout.listenerCount('error')).toBe(1);
    expect(crossSpawnChild!.stderr.listenerCount('error')).toBe(1);
    await proc.dispose();
  });
});

describe.runIf(process.platform === 'win32')('HostProcessService killing a Git Bash loop on Windows', () => {
  const shellsRunning = (script: string): string[] =>
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='bash.exe'" | Where-Object { $_.CommandLine -like '*${script}*' } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }; exit 0`],
      { encoding: 'utf8' },
    )
      .split(/\r?\n/)
      .filter(Boolean);

  it('leaves no forked shell behind', async () => {
    const bash = 'C:\\Program Files\\Git\\usr\\bin\\bash.exe';
    const marker = `leftover-${randomUUID()}`;
    const script = `: ${marker}; echo ready; while :; do ( : ); done`;
    const service = new HostProcessService();
    const running = await service.spawn(bash, ['-c', script]);
    await once(running.stdout, 'data');
    expect(shellsRunning(marker)).not.toEqual([]);
    await running.kill('SIGTERM');
    await running.wait();
    await running.dispose();

    for (let round = 0; round < 40; round++) {
      const proc = await service.spawn(bash, ['-c', script]);
      await once(proc.stdout, 'data');
      await proc.kill('SIGTERM');
      await proc.wait();
      await proc.dispose();
    }

    expect(shellsRunning(marker)).toEqual([]);
  }, 120_000);
});

describe.runIf(process.platform === 'win32')('HostProcessService stopping a Git Bash command on Windows', () => {
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const env = { PATH: `C:\\Program Files\\Git\\usr\\bin;${process.env['PATH']}` };
  const service = new HostProcessService();
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-stop-shell-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const firstPid = async (stdout: Readable): Promise<number> => Number(String((await once(stdout, 'data'))[0]).trim());

  it.each([
    ['kill', 'bash script.sh; true'],
    ['kill', 'bash script.sh | cat'],
    ['kill', 'bash script.sh & wait'],
    ['forceKillSync', 'bash script.sh; true'],
  ] as const)('ends a script the command started: %s, %s', async (stop, command) => {
    await writeFile(nativeJoin(dir, 'script.sh'), 'cat /proc/$$/winpid; while :; do sleep 0.1; done\n');
    const other = await service.spawn(bash, ['-c', 'cat /proc/$$/winpid; while :; do sleep 0.1; done'], { env });
    const otherPid = await firstPid(other.stdout);
    const proc = await service.spawn(bash, ['-c', command], { cwd: dir, env });
    const scriptPid = await firstPid(proc.stdout);
    expect(isAlive(scriptPid)).toBe(true);

    if (stop === 'kill') await proc.kill('SIGTERM');
    else proc.forceKillSync?.();

    try {
      await proc.wait();
      await expect.poll(() => isAlive(scriptPid), { timeout: 5_000 }).toBe(false);
      expect(isAlive(otherPid)).toBe(true);
    } finally {
      if (isAlive(scriptPid)) process.kill(scriptPid);
      await other.kill('SIGKILL');
      await other.wait();
      await proc.dispose();
      await other.dispose();
    }
  }, 60_000);

  it('never starts the next part of the command', async () => {
    // `taskkill /T` ends node first and the shell last, so many other children give the shell time to go on.
    const command = [
      `node -e "setInterval(() => {}, 1000)" & first=$!`,
      'for i in $(seq 150); do ping -n 1000 127.0.0.1 > /dev/null & done',
      'echo ready; wait $first; echo late > late.txt',
    ].join('; ');

    for (let round = 0; round < 4; round++) {
      const proc = await service.spawn(bash, ['-c', command], { cwd: dir, env });
      await once(proc.stdout, 'data');
      await proc.kill('SIGTERM');
      await proc.wait();
      await proc.dispose();
      await expect(readFile(nativeJoin(dir, 'late.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    }
  }, 120_000);
});

