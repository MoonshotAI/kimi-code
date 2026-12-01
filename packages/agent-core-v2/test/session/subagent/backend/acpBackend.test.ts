import { describe, expect, it } from 'bun:test';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import type { IConfigService } from '#/app/config/config';
import type { IProcess, ISessionProcessRunner } from '#/session/process/processRunner';
import { AcpBackend } from '#/session/subagent/backend/acpBackend';

interface FakeAgent {
  readonly proc: IProcess;
  readonly promptSeen: Promise<void>;
}

function makeFakeAgent(): FakeAgent {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let resolvePrompt: (() => void) | undefined;
  const promptSeen = new Promise<void>((resolve) => {
    resolvePrompt = resolve;
  });
  const lines = createInterface({ input: stdin, crlfDelay: Infinity });
  lines.on('line', (line: string) => {
    if (line.trim().length === 0) return;
    const message = JSON.parse(line) as { id?: unknown; method?: unknown };
    if (message.method === 'initialize') {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } })}\n`);
      return;
    }
    if (message.method === 'session/new') {
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'session-1' } })}\n`);
      return;
    }
    if (message.method === 'session/prompt') {
      resolvePrompt?.();
    }
  });
  const proc: IProcess = {
    stdin,
    stdout,
    stderr,
    pid: 1,
    exitCode: null,
    wait: () => new Promise<number>(() => {}),
    kill: async () => {
      stdout.destroy();
      stdin.destroy();
    },
    dispose: () => {},
  };
  return { proc, promptSeen };
}

function makeConfig(): IConfigService {
  return {
    _serviceBrand: undefined,
    get: () => ({ acp: { command: 'fake-acp' } }),
  } as unknown as IConfigService;
}

function makeRunner(proc: IProcess): ISessionProcessRunner {
  return {
    _serviceBrand: undefined,
    exec: async () => proc,
  };
}

describe('AcpBackend', () => {
  it('settles as aborted when the signal aborts while the prompt is in flight', async () => {
    const agent = makeFakeAgent();
    const backend = new AcpBackend(makeRunner(agent.proc), makeConfig());
    const controller = new AbortController();
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: controller.signal,
    });
    await agent.promptSeen;
    controller.abort();
    const outcome = await Promise.race([
      run.result,
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 5_000)),
    ]);
    expect(outcome).toEqual({ output: '', stopReason: 'aborted' });
    await run.dispose();
  }, 20_000);

  it('settles as aborted when the request signal is already aborted', async () => {
    const agent = makeFakeAgent();
    const backend = new AcpBackend(makeRunner(agent.proc), makeConfig());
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
