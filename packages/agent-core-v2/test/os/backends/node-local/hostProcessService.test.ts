import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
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

  it.skipIf(process.platform === 'win32')('force-kills the whole process group synchronously, including children that ignore SIGTERM', async () => {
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

  it('appends stdout and stderr directly to outputFile and closes the parent fd after spawn', async () => {
    const svc = ix.get(IHostProcessService);
    expect(svc.supportsOutputFile).toBe(true);
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-spawn-output-file-'));
    const outputFile = nativeJoin(dir, 'nested', 'output.log');
    const readyFile = nativeJoin(dir, 'ready');
    const releaseFile = nativeJoin(dir, 'release');
    try {
      const proc = await svc.spawn(
        process.execPath,
        [
          '-e',
          `const fs = require('node:fs');
process.stdout.write('out-1\\n');
process.stderr.write('err-1\\n');
fs.writeFileSync(${JSON.stringify(readyFile)}, 'ready');
const timer = setInterval(() => {
  if (fs.existsSync(${JSON.stringify(releaseFile)})) {
    clearInterval(timer);
    process.stdout.write('out-2\\n');
    process.exit(0);
  }
}, 20);`,
        ],
        { outputFile },
      );
      try {
        expect(proc.outputFile).toBe(outputFile);
        await vi.waitFor(async () => {
          const content = await readFile(outputFile, 'utf8').catch(() => '');
          expect(content).toContain('out-1\n');
          expect(content).toContain('err-1\n');
        });
        const parentHoldsOutputFile =
          process.platform === 'linux'
            ? (
                await Promise.all(
                  (await readdir('/proc/self/fd')).map((entry) =>
                    readlink(`/proc/self/fd/${entry}`).catch(() => ''),
                  ),
                )
              ).includes(outputFile)
            : false;
        expect(parentHoldsOutputFile).toBe(false);
        await writeFile(releaseFile, 'go');
        expect(await proc.wait()).toBe(0);
        const finalContent = await readFile(outputFile, 'utf8');
        expect(finalContent).toContain('out-1\n');
        expect(finalContent).toContain('err-1\n');
        expect(finalContent).toContain('out-2\n');
      } finally {
        await proc.kill('SIGKILL').catch(() => {});
        await proc.dispose();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('keeps open output streams draining on dispose with keepOpenOutputStreams so surviving grandchildren avoid SIGPIPE', async () => {
    const svc = ix.get(IHostProcessService);
    const dir = await mkdtemp(nativeJoin(tmpdir(), 'kimi-spawn-keep-open-'));
    const pidFile = nativeJoin(dir, 'grandchild.pid');
    const triggerFile = nativeJoin(dir, 'trigger');
    const resultFile = nativeJoin(dir, 'result.json');
    let grandchildPid: number | undefined;
    try {
      const grandchildScript = `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
let writeError = null;
process.stdout.on('error', (err) => { writeError ??= err.code || err.message; });
process.stderr.on('error', (err) => { writeError ??= err.code || err.message; });
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(triggerFile)})) return;
  clearInterval(timer);
  process.stdout.write('grandchild-stdout-after-dispose\\n', (stdoutErr) => {
    if (stdoutErr) writeError ??= stdoutErr.code || stdoutErr.message;
    process.stderr.write('grandchild-stderr-after-dispose\\n', (stderrErr) => {
      if (stderrErr) writeError ??= stderrErr.code || stderrErr.message;
      fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ ok: writeError === null, writeError }));
      process.exit(0);
    });
  });
}, 20);`;
      const proc = await svc.spawn(process.execPath, [
        '-e',
        `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchildScript)}], { stdio: 'inherit' }).unref();`,
      ]);
      expect(await proc.wait()).toBe(0);
      await vi.waitFor(async () => {
        const pidText = await readFile(pidFile, 'utf8').catch(() => '');
        expect(Number(pidText.trim())).toBeGreaterThan(0);
      });
      grandchildPid = Number((await readFile(pidFile, 'utf8')).trim());

      await proc.dispose({ keepOpenOutputStreams: true });
      await writeFile(triggerFile, 'write-now');

      await vi.waitFor(async () => {
        const raw = await readFile(resultFile, 'utf8').catch(() => '');
        expect(raw.length).toBeGreaterThan(0);
      });
      const result = JSON.parse(await readFile(resultFile, 'utf8')) as {
        readonly ok: boolean;
        readonly writeError: string | null;
      };
      expect(result).toEqual({ ok: true, writeError: null });
    } finally {
      if (grandchildPid !== undefined) {
        try {
          process.kill(grandchildPid, 'SIGKILL');
        } catch {
        }
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('HostProcessService on Windows', () => {
  let savedPlatform: string;
  let spawnedCommands: string[];
  let nativeSpawnOptions: Array<{ shell?: boolean; windowsHide?: boolean }>;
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
    spawnedCommands = [];
    nativeSpawnOptions = [];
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
        if (command !== 'taskkill') nativeSpawnOptions.push(options);
        const child = Object.assign(new EventEmitter(), {
          pid: 4242,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: vi.fn(() => true),
          unref: vi.fn(),
        });
        if (command === 'taskkill') taskkills.push(child);
        else queueMicrotask(() => child.emit('spawn'));
        return child;
      },
    }));
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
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
      { command: 'taskkill', args: ['/T', '/F', '/PID', '4242'], options: expect.objectContaining({ timeout: 5_000, windowsHide: true }) },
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

    expect(spawnedCommands).toContain('taskkill /T /F /PID 4242');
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
