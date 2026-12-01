import { describe, expect, it } from 'bun:test';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import type { IConfigService } from '#/app/config/config';
import type { IProcess, ISessionProcessRunner } from '#/session/process/processRunner';
import { AcpBackend } from '#/session/subagent/backend/acpBackend';
import type { SubagentBackendResult } from '#/session/subagent/backend/subagentBackend';

interface FakeAgent {
  readonly proc: IProcess;
  readonly promptSeen: Promise<void>;
  readonly kills: () => number;
}

function makeFakeAgent(options: { readonly killClosesStreams?: boolean } = {}): FakeAgent {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let kills = 0;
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
    kill: () => {
      kills += 1;
      if (options.killClosesStreams !== false) {
        stdout.destroy();
        stdin.destroy();
      }
      return Promise.resolve();
    },
    dispose: () => {},
  };
  return { proc, promptSeen, kills: () => kills };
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
    exec: () => Promise.resolve(proc),
  };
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
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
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
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
    expect(stopReasonOf(outcome)).toBe('aborted');
    await run.dispose();
  }, 20_000);

  it('settles as aborted even when the child survives the abort', async () => {
    const agent = makeFakeAgent({ killClosesStreams: false });
    const backend = new AcpBackend(makeRunner(agent.proc), makeConfig());
    const controller = new AbortController();
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: controller.signal,
    });
    await agent.promptSeen;
    controller.abort();
    const outcome = await Promise.race([run.result, hungAfter(5_000)]);
    expect(outcome).toEqual({ output: '', stopReason: 'aborted' });
    await run.dispose();
  }, 20_000);

  it('terminates the child exactly once when disposed without a prior abort', async () => {
    const agent = makeFakeAgent();
    const backend = new AcpBackend(makeRunner(agent.proc), makeConfig());
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: new AbortController().signal,
    });
    await run.dispose();
    expect(agent.kills()).toBe(1);
  }, 20_000);
});
