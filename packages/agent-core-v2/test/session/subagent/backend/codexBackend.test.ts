import { describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { IConfigService } from '#/app/config/config';
import type { IProcess, ISessionProcessRunner } from '#/session/process/processRunner';
import { CodexBackend } from '#/session/subagent/backend/codexBackend';

const FAKE_SERVER = fileURLToPath(new URL('./fixtures/fake-codex-server.mjs', import.meta.url));

function spawnFakeServer(env: Record<string, string> = {}): IProcess {
  const child = spawn(process.execPath, [FAKE_SERVER], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    pid: child.pid ?? 0,
    exitCode: null,
    wait: () => new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 0))),
    kill: (signal) => {
      child.kill(signal);
      return Promise.resolve();
    },
    dispose: () => {
      child.kill();
      return Promise.resolve();
    },
  };
}

function makeRunner(env: Record<string, string> = {}): ISessionProcessRunner {
  return {
    _serviceBrand: undefined,
    exec: async (_args, options) => spawnFakeServer({ ...options?.env, ...env }),
  };
}

function makeCapturingRunner(env: Record<string, string> = {}): {
  runner: ISessionProcessRunner;
  spawned: () => IProcess | undefined;
} {
  let last: IProcess | undefined;
  return {
    runner: {
      _serviceBrand: undefined,
      exec: async (_args, options) => {
        last = spawnFakeServer({ ...options?.env, ...env });
        return last;
      },
    },
    spawned: () => last,
  };
}

async function waitForStderrMarker(proc: IProcess | undefined, marker: string): Promise<void> {
  const stderr = proc?.stderr;
  if (stderr === undefined) throw new Error('fake server has no stderr');
  const deadline = Date.now() + 10_000;
  let buffered = '';
  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer | string): void => {
      buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (!buffered.includes(marker)) return;
      stderr.off('data', onData);
      resolve();
    };
    stderr.on('data', onData);
    const timer = setTimeout(() => {
      stderr.off('data', onData);
      reject(new Error(`timed out waiting for ${marker}`));
    }, Math.max(1, deadline - Date.now()));
    timer.unref?.();
  });
}

function makeConfig(overrides: Record<string, unknown> = {}): IConfigService {
  return {
    _serviceBrand: undefined,
    get: () => ({ codex: { command: process.execPath, args: [FAKE_SERVER], ...overrides } }),
  } as unknown as IConfigService;
}

describe('CodexBackend', () => {
  it('drives one turn and collects the assistant text', async () => {
    const backend = new CodexBackend(makeRunner(), makeConfig());
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: new AbortController().signal,
    });
    const result = await run.result;
    expect(result).toEqual({ output: 'hello world', stopReason: 'completed' });
    await run.dispose();
  });

  it('settles as aborted when the request signal aborts', async () => {
    const backend = new CodexBackend(makeRunner({ FAKE_CODEX_SLOW_MS: '500' }), makeConfig());
    const controller = new AbortController();
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: controller.signal,
    });
    controller.abort();
    const result = await run.result;
    expect(result.stopReason).toBe('aborted');
    await run.dispose();
  });

  it('rejects when the server process fails to spawn', async () => {
    const backend = new CodexBackend(
      {
        _serviceBrand: undefined,
        exec: async () => {
          throw new Error('spawn failed');
        },
      },
      makeConfig(),
    );
    await expect(
      backend.start({ prompt: 'x', cwd: '/ws', signal: new AbortController().signal }),
    ).rejects.toThrow('spawn failed');
  });

  it('settles as aborted when the signal aborts after the turn was dispatched', async () => {
    const { runner, spawned } = makeCapturingRunner({ FAKE_CODEX_NO_COMPLETE: '1' });
    const backend = new CodexBackend(runner, makeConfig());
    const controller = new AbortController();
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: controller.signal,
    });
    await waitForStderrMarker(spawned(), 'RUN_TURN_ANSWERED');
    controller.abort();
    const outcome = await Promise.race([
      run.result,
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 5_000)),
    ]);
    expect(typeof outcome === 'string' ? outcome : outcome.stopReason).toBe('aborted');
    await run.dispose();
  }, 20_000);

  it('settles as error when the server exits after the turn was dispatched', async () => {
    const { runner, spawned } = makeCapturingRunner({ FAKE_CODEX_EXIT_AFTER_TURN: '1' });
    const backend = new CodexBackend(runner, makeConfig());
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: new AbortController().signal,
    });
    await waitForStderrMarker(spawned(), 'RUN_TURN_ANSWERED');
    const outcome = await Promise.race([
      run.result,
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 5_000)),
    ]);
    expect(typeof outcome === 'string' ? outcome : outcome.stopReason).toBe('error');
    await run.dispose();
  }, 20_000);

  it('settles as aborted when the request signal is already aborted', async () => {
    const backend = new CodexBackend(makeRunner(), makeConfig());
    const controller = new AbortController();
    controller.abort();
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: controller.signal,
    });
    const outcome = await Promise.race([
      run.result,
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 5_000)),
    ]);
    expect(typeof outcome === 'string' ? outcome : outcome.stopReason).toBe('aborted');
    await run.dispose();
  }, 20_000);
});
