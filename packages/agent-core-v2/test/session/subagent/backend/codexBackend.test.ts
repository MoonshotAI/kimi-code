import { describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import type { IConfigService } from '#/app/config/config';
import type { IProcess, ISessionProcessRunner } from '#/session/process/processRunner';
import { CodexBackend } from '#/session/subagent/backend/codexBackend';
import type { SubagentBackendResult } from '#/session/subagent/backend/subagentBackend';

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
      exec: (_args, options) => {
        last = spawnFakeServer({ ...options?.env, ...env });
        return Promise.resolve(last);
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

interface ScriptedServer {
  readonly proc: IProcess;
  readonly requests: Array<Record<string, unknown>>;
  readonly runTurnSeen: Promise<void>;
  reply(id: unknown, result: unknown): void;
  notify(method: string, params: unknown): void;
  exit(): Promise<void>;
  end(): void;
}

function nextMacrotask(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(() => {
      resolve();
    }, 0);
  });
}

function makeScriptedServer(): ScriptedServer {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const requests: Array<Record<string, unknown>> = [];
  let resolveExit: ((code: number) => void) | undefined;
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  let markRunTurn: (() => void) | undefined;
  const runTurnSeen = new Promise<void>((resolve) => {
    markRunTurn = resolve;
  });
  const lines = createInterface({ input: stdin, crlfDelay: Infinity });
  lines.on('line', (line: string) => {
    if (line.trim().length === 0) return;
    const message = JSON.parse(line) as Record<string, unknown>;
    requests.push(message);
    if (message['method'] === 'initialize') {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message['id'], result: { protocolVersion: 1 } })}\n`);
      return;
    }
    if (message['method'] === 'startThread') {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message['id'], result: { threadId: 'thread-1' } })}\n`);
      return;
    }
    if (message['method'] === 'runTurn') markRunTurn?.();
  });
  const proc: IProcess = {
    stdin,
    stdout,
    stderr: new PassThrough(),
    pid: 1,
    exitCode: null,
    wait: () => exited,
    kill: async () => {},
    dispose: () => {},
  };
  return {
    proc,
    requests,
    runTurnSeen,
    reply: (id, result) => {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    },
    notify: (method, params) => {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    exit: async () => {
      resolveExit?.(0);
      await exited;
    },
    end: () => {
      stdout.end();
    },
  };
}

function makeConfig(overrides: Record<string, unknown> = {}): IConfigService {
  return {
    _serviceBrand: undefined,
    get: () => ({ codex: { command: process.execPath, args: [FAKE_SERVER], ...overrides } }),
  } as unknown as IConfigService;
}

function stopReasonOf(outcome: SubagentBackendResult | string): string {
  return typeof outcome === 'string' ? outcome : outcome.stopReason;
}

function hungAfter(timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve) => {
    setTimeout(() => {
      resolve('hung');
    }, timeoutMs);
  });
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
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
    expect(stopReasonOf(outcome)).toBe('aborted');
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
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
    expect(stopReasonOf(outcome)).toBe('error');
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
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
    expect(stopReasonOf(outcome)).toBe('aborted');
    await run.dispose();
  }, 20_000);

  it('settles as error when the server exits before the turn response is parsed', async () => {
    const scripted = makeScriptedServer();
    const backend = new CodexBackend(
      { _serviceBrand: undefined, exec: () => Promise.resolve(scripted.proc) },
      makeConfig(),
    );
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: new AbortController().signal,
    });
    await scripted.runTurnSeen;
    await scripted.exit();
    scripted.reply(scripted.requests.at(-1)?.['id'], { turnId: 'turn-1' });
    scripted.end();
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
    expect(stopReasonOf(outcome)).toBe('error');
    await run.dispose();
  }, 20_000);

  it('keeps a completed turn when the server exits while its frames are still buffered', async () => {
    const scripted = makeScriptedServer();
    const backend = new CodexBackend(
      { _serviceBrand: undefined, exec: () => Promise.resolve(scripted.proc) },
      makeConfig(),
    );
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: new AbortController().signal,
    });
    await scripted.runTurnSeen;
    scripted.reply(scripted.requests.at(-1)?.['id'], { turnId: 'turn-1' });
    await nextMacrotask();
    await scripted.exit();
    scripted.notify('turn/updated', { threadId: 'thread-1', turnId: 'turn-1', text: 'hello ' });
    scripted.notify('turn/updated', { threadId: 'thread-1', turnId: 'turn-1', text: 'world' });
    scripted.notify('turn/complete', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      status: 'completed',
    });
    scripted.end();
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
    expect(outcome).toEqual({ output: 'hello world', stopReason: 'completed' });
    await run.dispose();
  }, 20_000);
});
