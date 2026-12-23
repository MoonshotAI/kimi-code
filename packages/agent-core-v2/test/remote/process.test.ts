import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { useFakeTimers } from 'sinon';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { deferred, killProcessTree } from '@moonshot-ai/testkit/fixtures';

import { RemoteExecConnection } from '#/remote/client/connection';
import { RemoteProcessService } from '#/os/backends/remote/remoteProcess';
import {
  PROCESS_CLOSED_METHOD,
  PROCESS_EXITED_METHOD,
  PROCESS_OUTPUT_METHOD,
  type ProcessOutputNotification,
} from '#/remote/protocol/methods';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { ProcessManager } from '#/remote/server/processManager';
import { PROCESS_TERMINATION_GRACE_MS } from '#/remote/processLifecycle';
import {
  connectInProcess,
  connectSubprocess,
  createInProcessLoopback,
  RawClient,
  throttleClientPipe,
  type SpawnedExecutor,
} from './helpers/loopback';

const floodScript = 'const chunk = Buffer.from("y\\n".repeat(32768)); function flood() { while (process.stdout.write(chunk)) {} process.stdout.once("drain", flood); } flood();';
const FLOOD_CATCH_UP_BYTES = 4 * 1024 * 1024;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForDeath(pid: number, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  }
  throw new Error(`pid ${pid} is still alive`);
}

async function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
  });
  await new Promise<void>((resolve, reject) => {
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return Buffer.concat(chunks);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function floodPrefixMismatch(output: Buffer): number {
  const expected = Buffer.from('y\n'.repeat(Math.ceil(output.length / 2))).subarray(0, output.length);
  if (output.equals(expected)) return -1;
  return output.findIndex((byte, index) => byte !== expected[index]);
}

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function fromB64(value: string): string {
  return Buffer.from(value, 'base64').toString('utf8');
}

async function startProcess(
  raw: RawClient,
  id: number,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  raw.send({ id, method: 'process/start', params });
  return raw.nextResponse(id);
}

describe('process group over a subprocess loopback', () => {
  let connection: RemoteExecConnection;
  let spawned: SpawnedExecutor;
  let processes: RemoteProcessService;

  beforeAll(async () => {
    ({ connection, spawned } = await connectSubprocess());
    processes = new RemoteProcessService(connection, tmpdir(), 'bash');
  }, 60_000);

  afterAll(() => {
    connection.close();
    spawned.bridge.close();
  });

  it('runs a process end to end with stdout, stderr and exit code', async () => {
    const proc = await processes.spawn(process.execPath, ['-e', 'process.stdout.write("hello\\n"); process.stderr.write("err\\n"); process.exitCode = 3']);
    const [stdout, stderr, code] = await Promise.all([
      collect(proc.stdout),
      collect(proc.stderr),
      proc.wait(),
    ]);
    expect(stdout.toString()).toBe('hello\n');
    expect(stderr.toString()).toBe('err\n');
    expect(code).toBe(3);
    expect(proc.exitCode).toBe(3);
    expect(proc.pid).toBeGreaterThan(0);
  });

  it('spawns in the environment defaultCwd when the call omits cwd', async () => {
    const envCwd = await realpath(await mkdtemp(join(tmpdir(), 'kimi-remote-default-cwd-')));
    try {
      expect(envCwd).not.toBe(process.cwd());
      const envProcesses = new RemoteProcessService(connection, envCwd, 'bash');
      const proc = await envProcesses.spawn(process.execPath, ['-e', 'process.stdout.write(process.cwd())']);
      const [out, code] = await Promise.all([collect(proc.stdout), proc.wait()]);
      expect(code).toBe(0);
      expect(out.toString().trim()).toBe(envCwd);
    } finally {
      await rm(envCwd, { recursive: true, force: true });
    }
  });

  it('sends only explicit env overrides and never the local process env', async () => {
    const witness = 'REMOTE_EXEC_LOCAL_WITNESS_9F3X';
    vi.stubEnv(witness, 'local-secret');
    const withoutOverride = await processes.spawn(process.execPath, ['-e', `process.stdout.write('[' + (process.env[${JSON.stringify(witness)}] ?? '') + ']')`]);
    const [plainOut] = await Promise.all([collect(withoutOverride.stdout), withoutOverride.wait()]);
    expect(plainOut.toString()).toBe('[]');

    const withOverride = await processes.spawn(process.execPath, ['-e', `process.stdout.write('[' + (process.env[${JSON.stringify(witness)}] ?? '') + ']')`], {
      env: { [witness]: 'explicit' },
    });
    const [overrideOut] = await Promise.all([collect(withOverride.stdout), withOverride.wait()]);
    expect(overrideOut.toString()).toBe('[explicit]');
  });

  it('delivers tail output emitted after the exit event', async () => {
    const proc = await processes.spawn(process.execPath, ['-e', 'process.stdout.write("early"); setImmediate(() => process.stdout.write("late"))']);
    const code = await proc.wait();
    expect(code).toBe(0);
    const out = await collect(proc.stdout);
    expect(out.toString()).toBe('earlylate');
  });

  it('preserves multi-byte UTF-8 across output packets', async () => {
    const proc = await processes.spawn(process.execPath, ['-e', 'const bytes = Buffer.from("你好🙂世界结尾"); process.stdout.write(bytes.subarray(0, 1)); setImmediate(() => process.stdout.write(bytes.subarray(1)))']);
    const [out] = await Promise.all([collect(proc.stdout), proc.wait()]);
    expect(out.toString('utf8')).toBe('你好🙂世界结尾');
  });

  it('kills the whole process group on signal, including children of the leader', async () => {
    const proc = await processes.spawn(process.execPath, ['-e', `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); process.stdout.write(String(child.pid) + '\\n')`]);
    const childPid = await new Promise<number>((resolve, reject) => {
      let buffer = '';
      proc.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        const match = /(\d+)/.exec(buffer);
        if (match !== null) {
          resolve(Number(match[1]));
        }
      });
      setTimeout(() => {
        reject(new Error('timed out waiting for child pid'));
      }, 5_000);
    });
    expect(isAlive(childPid)).toBe(true);
    await proc.kill('SIGTERM');
    await proc.wait();
    await waitForDeath(childPid);
  });

  it.skipIf(process.platform === 'win32')('escalates to SIGKILL when the process ignores SIGTERM', async () => {
    const processId = randomUUID();
    await connection.call('process/start', {
      processId,
      argv: ['bash', '-c', 'trap "" TERM; sleep 300'],
      cwd: tmpdir(),
    });
    const started = Date.now();
    const exited = new Promise<{ exitCode?: number }>((resolve) => {
      const unsubscribe = connection.onNotification(PROCESS_EXITED_METHOD, (params) => {
        const event = params as { processId: string; exitCode: number };
        if (event.processId !== processId) return;
        unsubscribe();
        resolve({ exitCode: event.exitCode });
      });
    });
    await expect(
      connection.call('process/signal', { processId, signal: 'terminate' }),
    ).resolves.toEqual({});
    const result = await Promise.race([
      exited,
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error('process never exited after terminate'));
        }, 10_000);
      }),
    ]);
    expect(result.exitCode).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it.skipIf(process.platform === 'win32')('cleans group residue when the leader has already exited', async () => {
    const proc = await processes.spawn('sh', ['-c', 'sleep 300 & echo $!; exit 0']);
    const childPid = await new Promise<number>((resolve, reject) => {
      let buffer = '';
      proc.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        const match = /(\d+)/.exec(buffer);
        if (match !== null) {
          resolve(Number(match[1]));
        }
      });
      setTimeout(() => {
        reject(new Error('timed out waiting for child pid'));
      }, 5_000);
    });
    await proc.wait();
    expect(isAlive(childPid)).toBe(true);
    await proc.kill('SIGTERM');
    await waitForDeath(childPid);
  });

  it('kills all managed processes when the connection drops', async () => {
    const proc = await processes.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    expect(isAlive(proc.pid)).toBe(true);
    connection.close();
    spawned.bridge.close();
    await spawned.bridge.exited;
    await waitForDeath(proc.pid);
  }, 15_000);
});

describe('process group over an in-process executor', () => {
  let connection: RemoteExecConnection;
  let done: Promise<void>;
  let processes: RemoteProcessService;

  beforeEach(async () => {
    const connected = await connectInProcess();
    connection = connected.connection;
    done = connected.loopback.host.done;
    processes = new RemoteProcessService(connection, tmpdir(), '/bin/sh');
  });

  afterEach(async () => {
    vi.useRealTimers();
    connection.close();
    await done;
  });

  it('delivers stdin up to its end and keeps the environment, both outputs and the exit code apart', async () => {
    const proc = await processes.spawn(process.execPath, ['-e', `
      let input = '';
      process.stdin.on('data', (chunk) => { input += chunk; });
      process.stdin.on('end', () => {
        process.stderr.write('warn:' + process.env.REMOTE_FLAVOUR);
        process.stdout.write('got:' + input);
        process.exitCode = 7;
      });
    `], { env: { REMOTE_FLAVOUR: 'mint' } });
    const outputs = Promise.all([collect(proc.stdout), collect(proc.stderr)]);
    proc.stdin.write('one ');
    proc.stdin.end('two');

    const [stdout, stderr] = await outputs;
    expect(stdout.toString()).toBe('got:one two');
    expect(stderr.toString()).toBe('warn:mint');
    await expect(proc.wait()).resolves.toBe(7);
  });

  it('explains a command that cannot start and still runs the next one', async () => {
    const missingProgram = join(tmpdir(), 'no-such-program.exe');
    await expect(processes.spawn(missingProgram)).rejects.toMatchObject({
      name: 'HostProcessError',
      code: 'os.process.spawn_failed',
      message: expect.stringContaining(`failed to spawn "${missingProgram}"`),
      details: { errno: 'ENOENT' },
    });
    const missingCwd = join(tmpdir(), 'no-such-directory');
    await expect(processes.spawn(process.execPath, ['-e', ''], { cwd: missingCwd })).rejects.toMatchObject({
      name: 'HostProcessError',
      code: 'os.process.spawn_failed',
      message: `cwd ${missingCwd} does not exist or is not a directory`,
      details: { cwd: missingCwd },
    });

    const proc = await processes.spawn(process.execPath, ['-e', 'process.stdout.write("fine")']);
    expect((await collect(proc.stdout)).toString()).toBe('fine');
  });

  it('refuses a signal it cannot forward and leaves the process running', async () => {
    const proc = await processes.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000); process.stdout.write("up")']);
    await once(proc.stdout, 'data');
    await expect(proc.kill('SIGHUP')).rejects.toMatchObject({
      name: 'HostProcessError',
      code: 'os.process.kill_failed',
      message: 'unsupported signal for a remote process: SIGHUP',
    });
    expect(isAlive(proc.pid)).toBe(true);
    expect(proc.exitCode).toBeNull();

    await proc.kill('SIGKILL');
    expect(await proc.wait()).not.toBe(0);
    await waitForDeath(proc.pid);
  });

  it.skipIf(process.platform === 'win32')('kills a process that ignores a termination request only after the grace period', async () => {
    const proc = await processes.spawn(process.execPath, ['-e',
      'process.on("SIGTERM", () => { process.stdout.write("ignored"); }); setInterval(() => {}, 1000); process.stdout.write("up")',
    ]);
    expect(String(await once(proc.stdout, 'data'))).toBe('up');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ignored = once(proc.stdout, 'data');
    await proc.kill('SIGTERM');
    expect(String(await ignored)).toBe('ignored');

    await vi.advanceTimersByTimeAsync(PROCESS_TERMINATION_GRACE_MS - 1);
    expect(isAlive(proc.pid)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    expect(await proc.wait()).not.toBe(0);
    await waitForDeath(proc.pid);
  });

  it.skipIf(process.platform === 'win32')('kills what a finished command left running when it is asked to', async () => {
    const proc = await processes.spawn('sh', ['-c', 'sleep 300 </dev/null >/dev/null 2>&1 & echo $!; exit 0']);
    const childPid = Number((await collect(proc.stdout)).toString());
    onTestFinished(() => {
      if (isAlive(childPid)) process.kill(childPid, 'SIGKILL');
    });
    await expect(proc.wait()).resolves.toBe(0);
    expect(isAlive(childPid)).toBe(true);

    await proc.kill('SIGKILL');
    await waitForDeath(childPid);
  });

  it('pauses a command whose error output nobody reads and frees it once it is killed and discarded', async () => {
    const notify = vi.spyOn(connection, 'notify');
    const flowChanges = () => notify.mock.calls
      .filter(([method]) => method === 'process/flow')
      .map(([, params]) => (params as { paused: boolean }).paused);
    const proc = await processes.spawn(process.execPath, ['-e', floodScript.replaceAll('process.stdout', 'process.stderr')]);
    await vi.waitFor(() => {
      expect(flowChanges()).toEqual([true]);
    });
    expect(proc.exitCode).toBeNull();

    await proc.kill('SIGKILL');
    await proc.dispose();
    expect(flowChanges().slice(0, 2)).toEqual([true, false]);
    expect(await proc.wait()).not.toBe(0);
    expect([proc.stdin.destroyed, proc.stdout.destroyed, proc.stderr.destroyed]).toEqual([true, true, true]);
    await waitForDeath(proc.pid);
  });
});

describe('process output backpressure', () => {
  it('bounds an unread flood and resumes losslessly once the consumer catches up', async () => {
    const { connection, loopback } = await connectInProcess();
    const processes = new RemoteProcessService(connection, tmpdir(), 'bash');
    const proc = await processes.spawn(process.execPath, ['-e', floodScript]);

    await delay(500);
    const first = proc.stdout.readableLength;
    await delay(400);
    const second = proc.stdout.readableLength;
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(first);
    expect(second).toBeLessThan(1024 * 1024);

    const collected: Buffer[] = [];
    let collectedBytes = 0;
    await new Promise<void>((resolve) => {
      const keep = (chunk: Buffer): void => {
        collected.push(chunk);
        collectedBytes += chunk.length;
        if (collectedBytes < second + FLOOD_CATCH_UP_BYTES) return;
        proc.stdout.off('data', keep);
        proc.stdout.pause();
        resolve();
      };
      proc.stdout.on('data', keep);
    });
    await proc.kill('SIGKILL');
    await proc.wait();
    connection.close();
    await loopback.host.done;
    const output = Buffer.concat(collected);
    expect(output.length).toBeGreaterThan(second);
    expect(floodPrefixMismatch(output)).toBe(-1);
  }, 15_000);
});

describe('stdin write chain recovery', () => {
  it('exempts process/write from the request timeout and settles pending writes when the process dies', async () => {
    const { connection, loopback } = await connectInProcess({
      connect: { requestCallTimeoutMs: 400 },
    });
    const processes = new RemoteProcessService(connection, tmpdir(), 'bash');
    const proc = await processes.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const chunk = Buffer.alloc(1024 * 1024, 0x61);
      let firstSettled = false;
      const writeSent = once(loopback.clientInput, 'data');
      const firstWrite = new Promise<Error | null>((resolve) => {
        proc.stdin.write(chunk, (error) => {
          firstSettled = true;
          resolve(error ?? null);
        });
      });
      await writeSent;
      await connection.call('fs/getMetadata', { path: tmpdir() });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(firstSettled).toBe(false);
      expect(connection.closed).toBe(false);

      await proc.kill('SIGKILL');
      await expect(firstWrite).resolves.toBeNull();
      await proc.wait();

      const secondError = await new Promise<Error | null>((resolve) => {
        proc.stdin.write(Buffer.from('x'), (error) => {
          resolve(error ?? null);
        });
      });
      expect(secondError).toBeNull();
    } finally {
      vi.useRealTimers();
      if (!connection.closed && proc.exitCode === null) await proc.kill('SIGKILL');
      connection.close();
      await loopback.host.done;
    }
  }, 15_000);
});

describe('process protocol semantics', () => {
  it.skipIf(process.platform === 'win32')('rejects reusing a finished process id while its group is being terminated', async () => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    let childPid: number | undefined;
    try {
      await raw.handshake();
      await startProcess(raw, 1, {
        processId: 'finished-group',
        argv: ['sh', '-c', 'trap "" TERM; sleep 300 </dev/null >/dev/null 2>&1 & echo $!; exit 0'],
        cwd: tmpdir(),
      });
      await vi.waitFor(() => {
        expect(raw.notifications('process/closed')).toHaveLength(1);
      });
      childPid = Number(raw.notifications('process/output').map((event) => fromB64(event['chunkBase64'] as string)).join('').trim());
      expect(childPid).toBeGreaterThan(0);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const signalReply = once(loopback.serverOutput, 'data');
      raw.send({ id: 2, method: 'process/signal', params: { processId: 'finished-group', signal: 'terminate' } });
      await signalReply;
      expect((await raw.nextResponse(2))['result']).toEqual({});
      const reuseReply = once(loopback.serverOutput, 'data');
      raw.send({ id: 3, method: 'process/start', params: { processId: 'finished-group', argv: ['true'], cwd: tmpdir() } });
      await reuseReply;
      const reused = await raw.nextResponse(3);
      expect(reused['error']).toMatchObject({ code: -32600, message: 'duplicate process id finished-group' });
      await vi.advanceTimersByTimeAsync(PROCESS_TERMINATION_GRACE_MS - 1);
      expect(isAlive(childPid)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();
      await waitForDeath(childPid);
    } finally {
      vi.useRealTimers();
      loopback.clientInput.end();
      await loopback.host.done;
      if (childPid !== undefined && childPid > 0 && isAlive(childPid)) process.kill(childPid, 'SIGKILL');
    }
  });

  it('rejects malformed process requests without starting anything', async () => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    const cwd = tmpdir();
    const argv = [process.execPath, '-e', ''];
    const refusals: ReadonlyArray<readonly [string, Record<string, unknown>, number, string]> = [
      ['process/start', { argv, cwd }, -32602, 'processId must be a non-empty string'],
      ['process/start', { processId: 'p'.repeat(129), argv, cwd }, -32602, 'processId must be at most 128 characters'],
      ['process/start', { processId: 'p', argv: [], cwd }, -32602, 'argv must be a string array with a non-empty first element'],
      ['process/start', { processId: 'p', argv: [''], cwd }, -32602, 'argv must be a string array with a non-empty first element'],
      ['process/start', { processId: 'p', argv: [process.execPath, 1], cwd }, -32602, 'argv must be a string array with a non-empty first element'],
      ['process/start', { processId: 'p', argv, cwd: 'relative' }, -32600, 'cwd must be an absolute'],
      ['process/start', { processId: 'p', argv, cwd, env: ['A=1'] }, -32602, 'env must be an object of string values'],
      ['process/start', { processId: 'p', argv, cwd, env: { A: 1 } }, -32602, 'env.A must be a string'],
      ['process/write', { processId: 'p' }, -32602, 'chunkBase64 must be a string'],
      ['process/write', { processId: 'p', chunkBase64: b64('x'), eof: true }, -32602, 'eof writes must carry an empty chunk'],
      ['process/signal', { processId: 'p', signal: 'SIGTERM' }, -32602, 'signal must be interrupt, terminate or kill'],
      ['process/signal', { processId: 'p', signal: 'kill' }, -32600, 'unknown process id p'],
    ];
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');
    try {
      await raw.handshake();
      const errors: unknown[] = [];
      for (const [index, [method, params]] of refusals.entries()) {
        raw.send({ id: index + 10, method, params });
        errors.push((await raw.nextResponse(index + 10))['error']);
      }
      expect(errors).toEqual(refusals.map(([, , code, message]) => ({ code, message: expect.stringContaining(message) })));
      expect(spawn).not.toHaveBeenCalled();

      raw.send({ id: 5, method: 'process/write', params: { processId: 'gone', chunkBase64: b64('late input') } });
      expect((await raw.nextResponse(5))['result']).toEqual({});
    } finally {
      spawn.mockRestore();
      loopback.clientInput.end();
      await loopback.host.done;
    }
  });

  it('rejects a start whose id is terminated while the start is still in flight', async () => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    await raw.handshake();
    raw.sendRaw(
      `${JSON.stringify({ id: 1, method: 'process/start', params: { processId: 'late', argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'], cwd: tmpdir() } })}\n` +
        `${JSON.stringify({ id: 2, method: 'process/signal', params: { processId: 'late', signal: 'terminate' } })}\n`,
    );
    expect((await raw.nextResponse(2))['result']).toEqual({});
    const error = (await raw.nextResponse(1))['error'] as { code: number; message: string };
    expect(error.code).toBe(-32600);
    expect(error.message).toContain('terminated before it started');
    loopback.clientInput.end();
    await loopback.host.done;
  });

  it('keeps streaming descendant output after the leader exits', async () => {
    const { connection, loopback } = await connectInProcess();
    const directory = await mkdtemp(join(tmpdir(), 'remote-descendant-'));
    const script = join(directory, 'process.mjs');
    const goFile = join(directory, 'go');
    const pidFile = join(directory, 'descendant.pid');
    const events: { method: string; params: unknown }[] = [];
    const exited = deferred<unknown>();
    const closed = deferred();
    const subscriptions = [PROCESS_OUTPUT_METHOD, PROCESS_EXITED_METHOD, PROCESS_CLOSED_METHOD].map((method) =>
      connection.onNotification(method, (params) => {
        events.push({ method, params });
        if (method === PROCESS_EXITED_METHOD) exited.resolve(params);
        if (method === PROCESS_CLOSED_METHOD) closed.resolve();
      }),
    );
    onTestFinished(async () => {
      try {
        if (!existsSync(goFile)) await writeFile(goFile, '');
        if (existsSync(pidFile)) {
          const descendantPid = Number(await readFile(pidFile, 'utf8'));
          if (isAlive(descendantPid)) killProcessTree(descendantPid);
        }
      } finally {
        for (const unsubscribe of subscriptions) unsubscribe();
        connection.close();
        await loopback.host.done;
        await rm(directory, { recursive: true, force: true });
      }
    });
    await writeFile(script, `
import { spawn } from 'node:child_process';
import { existsSync, watch, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const [role, goFile, pidFile] = process.argv.slice(2);
if (role === 'leader') {
  const descendant = spawn(process.execPath, [fileURLToPath(import.meta.url), 'descendant', goFile, pidFile], {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  descendant.once('error', (error) => { throw error; });
  descendant.once('spawn', () => {
    descendant.unref();
    process.exit(0);
  });
} else {
  writeFileSync(pidFile, String(process.pid));
  await new Promise((resolve) => {
    const release = () => {
      if (!existsSync(goFile)) return;
      watcher.close();
      resolve();
    };
    const watcher = watch(dirname(goFile), release);
    release();
  });
  process.stdout.end('after leader exit\\n');
}
`);
    await connection.call('process/start', {
      processId: 'daemon',
      argv: [process.execPath, script, 'leader', goFile, pidFile],
      cwd: directory,
    });
    expect(await exited.promise).toEqual({ processId: 'daemon', exitCode: 0 });
    await writeFile(goFile, '');
    await closed.promise;

    const exitedIndex = events.findIndex((event) => event.method === PROCESS_EXITED_METHOD);
    const closedIndex = events.findIndex((event) => event.method === PROCESS_CLOSED_METHOD);
    const output = events.flatMap((event, index) => event.method === PROCESS_OUTPUT_METHOD
      ? [{ index, params: event.params as ProcessOutputNotification }]
      : []);
    expect(exitedIndex).toBeGreaterThanOrEqual(0);
    expect(closedIndex).toBeGreaterThan(exitedIndex);
    expect(events[closedIndex]?.params).toEqual({ processId: 'daemon' });
    expect(output.map((event) => fromB64(event.params.chunkBase64)).join('')).toBe('after leader exit\n');
    for (const event of output) {
      expect(event.params).toMatchObject({ processId: 'daemon', stream: 'stdout' });
      expect(event.index).toBeGreaterThan(exitedIndex);
      expect(event.index).toBeLessThan(closedIndex);
    }
  }, 15_000);

  it('keeps control calls responsive behind a data flood', async () => {
    const loopback = createInProcessLoopback();
    const throttled = throttleClientPipe(loopback, { bytesPerTick: 64 * 1024, tickMs: 25 });
    const connection = await RemoteExecConnection.connect(throttled.pipe, {
      clientName: 'remote-exec-test',
      clientVersion: '0.0.0',
    });
    await connection.call('process/start', {
      processId: 'cat',
      argv: [process.execPath, '-e', 'process.stdin.pipe(process.stdout)'],
      cwd: tmpdir(),
    });
    await connection.call('process/start', {
      processId: 'flood',
      argv: [process.execPath, '-e', floodScript],
      cwd: tmpdir(),
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 800);
    });
    expect(throttled.bufferedBytes()).toBeGreaterThan(64 * 1024);

    const started = Date.now();
    const write = connection.call('process/write', {
      processId: 'cat',
      chunkBase64: b64('ping'),
    });
    const signal = connection.call('process/signal', { processId: 'flood', signal: 'kill' });
    await expect(write).resolves.toEqual({});
    await expect(signal).resolves.toEqual({});

    expect(Date.now() - started).toBeLessThan(2_000);

    connection.close();
    throttled.releaseAll();
    await loopback.host.done;
  });

  it('disconnects when the pending outbound bytes breach the fuse', async () => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    await raw.handshake();
    const bigFile = join(tmpdir(), `remote-exec-fuse-${randomUUID()}`);
    await writeFile(bigFile, 'A'.repeat(1024 * 1024));
    loopback.serverOutput.pause();

    for (let i = 0; i < 70; i += 1) {
      raw.send({ id: 1000 + i, method: 'fs/readFile', params: { path: bigFile, maxBytes: 1024 * 1024 } });
    }
    const done = await Promise.race([
      loopback.host.done.then(() => 'shutdown' as const),
      new Promise<'timeout'>((resolve) => {
        setTimeout(() => {
          resolve('timeout');
        }, 15_000);
      }),
    ]);
    expect(done).toBe('shutdown');
    expect(loopback.logs.some((line) => line.includes('fuse'))).toBe(true);
    await rm(bigFile, { force: true });
  });

  it('backpressures writes when the child stops reading stdin', async () => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    await raw.handshake();
    await startProcess(raw, 1, {
      processId: 'blocker',
      argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
      cwd: tmpdir(),
    });

    const chunk = Buffer.alloc(1024 * 1024, 0x61).toString('base64');
    raw.send({
      id: 100,
      method: 'process/write',
      params: { processId: 'blocker', chunkBase64: chunk },
    });
    raw.send({ id: 200, method: 'process/signal', params: { processId: 'blocker', signal: 'kill' } });
    await raw.nextResponse(200, 30_000);
    expect((await raw.nextResponse(100, 30_000))['result']).toEqual({});
    loopback.clientInput.end();
    await loopback.host.done;
  });

  it.skipIf(process.platform === 'win32').each(['shutdown', 'terminate'] as const)('retains background groups beyond five seconds for %s', async (operation) => {
    const loopback = createInProcessLoopback();
    const raw = new RawClient(loopback);
    await raw.handshake();
    await startProcess(raw, 1, {
      processId: 'daemonizer',
      argv: ['sh', '-c', 'sleep 300 </dev/null >/dev/null 2>&1 & echo $!; exit 0'],
      cwd: tmpdir(),
    });
    let childPid = -1;
    const started = Date.now();
    while (childPid < 0 && Date.now() - started < 5_000) {
      const outputs = raw.notifications('process/output');
      for (const output of outputs) {
        const match = /(\d+)/.exec(fromB64(output['chunkBase64'] as string));
        if (match !== null) childPid = Number(match[1]);
      }
      if (childPid < 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
      }
    }
    expect(childPid).toBeGreaterThan(0);
    await vi.waitFor(() => {
      expect(raw.notifications('process/closed')).toHaveLength(1);
    });
    expect(isAlive(childPid)).toBe(true);
    try {
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      if (operation === 'terminate') {
        raw.send({ id: 2, method: 'process/signal', params: { processId: 'daemonizer', signal: 'terminate' } });
        expect((await raw.nextResponse(2))['result']).toEqual({});
      } else {
        loopback.clientInput.end();
        await loopback.host.done;
      }
      await waitForDeath(childPid);
    } finally {
      loopback.clientInput.end();
      await loopback.host.done;
      if (isAlive(childPid)) process.kill(childPid, 'SIGKILL');
    }
  }, 15_000);
});

describe('shutdown of a process that is still starting', () => {
  it('kills a spawn that finishes after shutdown begins', async () => {
    const host = new HostProcessService();
    const manager = new ProcessManager(() => {}, host);
    const script = join(tmpdir(), `remote-exec-starting-${process.pid}.mjs`);
    await writeFile(script, 'setTimeout(() => {}, 30_000);\n');
    const child = await host.spawn(process.execPath, [script], { cwd: tmpdir(), detached: true });
    const pid = child.pid;
    const kill = vi.spyOn(child, 'kill');
    const spawnStarted = deferred();
    let releaseSpawn: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      releaseSpawn = resolve;
    });
    const internals = manager as unknown as {
      startPipe(entry: { child?: typeof child; pid: number }, argv: string[], cwd: string, env: unknown): Promise<void>;
    };
    vi.spyOn(internals, 'startPipe').mockImplementation(async (entry) => {
      spawnStarted.resolve();
      await held;
      entry.child = child;
      entry.pid = pid;
    });
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const starting = manager.start({
        processId: 'late',
        argv: [process.execPath, script],
        cwd: tmpdir(),
      });
      await spawnStarted.promise;
      expect(internals.startPipe).toHaveBeenCalled();
      const terminating = manager.terminateAll();
      releaseSpawn!();
      await expect(starting).rejects.toThrow(/shutting down/);
      expect(kill).toHaveBeenCalledWith('SIGKILL');
      await vi.advanceTimersByTimeAsync(PROCESS_TERMINATION_GRACE_MS);
      await terminating;
      vi.useRealTimers();
      await waitForDeath(pid, 2_000);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      if (isAlive(pid)) await child.kill('SIGKILL');
      await child.dispose();
      manager.dispose();
      await rm(script, { force: true });
    }
  });
});

describe('finished process-group ownership', () => {
  it('does not evict live groups at the former cache limit and reaps missing groups', async () => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const clock = useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const manager = new ProcessManager(() => {}, new HostProcessService());
    const internals = manager as unknown as {
      processes: Map<string, unknown>;
      exitedGroups: Map<string, unknown>;
      maybeClose(entry: unknown): void;
    };
    try {
      for (let id = 1; id <= 4097; id += 1) {
        const entry = { processId: String(id), pid: id, exitCode: 0, openStreams: 0, closed: false };
        internals.processes.set(entry.processId, entry);
        internals.maybeClose(entry);
      }
      expect(internals.exitedGroups.size).toBe(4097);
      clock.tick(5_000);
      expect(internals.exitedGroups.size).toBe(4097);
      kill.mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
      clock.tick(5_000);
      expect(internals.exitedGroups.size).toBe(0);
    } finally { manager.dispose(); kill.mockRestore(); clock.restore(); Object.defineProperty(process, 'platform', { value: platform }); }
  });

  it('does not retain POSIX process groups for a Windows executor', async () => {
    vi.useFakeTimers();
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const manager = new ProcessManager(() => {}, new HostProcessService());
    const internals = manager as unknown as {
      processes: Map<string, unknown>;
      exitedGroups: Map<string, unknown>;
      maybeClose(entry: unknown): void;
    };
    try {
      const entry = {
        processId: 'windows',
        pid: 123,
        exitCode: 0,
        openStreams: 0,
        closed: false,
        killTimer: setTimeout(() => {}, 1_000),
      };
      internals.processes.set(entry.processId, entry);
      internals.maybeClose(entry);
      expect(internals.exitedGroups.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      manager.dispose();
      kill.mockRestore();
      Object.defineProperty(process, 'platform', { value: platform });
      vi.useRealTimers();
    }
  });

  it('does not schedule a grace kill for a Windows executor', async () => {
    vi.useFakeTimers();
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const manager = new ProcessManager(() => {}, new HostProcessService());
    const internals = manager as unknown as {
      beginTermination(entry: unknown): Promise<void>;
    };
    const entry = { child: { kill: vi.fn(async () => {}) }, killTimer: undefined };
    try {
      await internals.beginTermination(entry);
      expect(entry.child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(entry.killTimer).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      manager.dispose();
      Object.defineProperty(process, 'platform', { value: platform });
      vi.useRealTimers();
    }
  });
});
