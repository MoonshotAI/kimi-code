import { deferred } from '@moonshot-ai/testkit/fixtures';
import { expect, it, vi } from 'vitest';

import { DEFAULT_TASK_STOP_GRACE_MS } from '#/task/control';
import { textToolContent, ToolExecutor } from '#/tool/tool-executor';
import type { ToolAbandonHandler } from '#/tool/types';

async function startTool(collect: ToolAbandonHandler, explicit = false) {
  const started = deferred();
  const finish = deferred<string>();
  const written = deferred<number | undefined>();
  const executor = new ToolExecutor([{
    name: 'inspect',
    description: 'Inspect a project',
    parameters: { type: 'object' },
    execute: async (ctx) => {
      ctx.write('started\n');
      ctx.onAbandon?.(collect);
      started.resolve();
      const text = await finish.promise;
      written.resolve(ctx.write(text));
      return { content: textToolContent(text) };
    },
    stopping: (ctx) => {
      if (explicit) ctx.abandon({ content: textToolContent('supplied') });
    },
  }]);
  const handler = executor.execute({ type: 'function', id: 'inspect-1', name: 'inspect', arguments: '{}' }, undefined);
  await started.promise;
  return { handler, finish, written };
}

it('collects only at abandonment, appends once and still rejects writes from the late execution', async () => {
  const collect = vi.fn((reason: unknown) => ({
    appendOutput: 'finding',
    result: { content: textToolContent(`incomplete: ${String(reason)}`) },
  }));
  const { handler, finish, written } = await startTool(collect);
  vi.useFakeTimers();
  try {
    const stopped = handler.stop('interrupted');
    expect(collect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DEFAULT_TASK_STOP_GRACE_MS);
    expect(await stopped).toMatchObject({
      content: textToolContent('incomplete: interrupted'),
      outcome: { type: 'aborted', error: { type: 'abandoned', reason: 'interrupted' } },
    });
    finish.resolve('late');
    expect(await written.promise).toBeUndefined();
    expect(handler.output().preview).toBe('started\nfinding');
    expect(collect).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    finish.resolve('done');
  }
});

it.each(['returned', 'supplied'] as const)('prefers a %s result to the fallback', async (source) => {
  const collect = vi.fn(() => ({ result: { content: textToolContent('fallback') } }));
  const { handler, finish } = await startTool(collect, source === 'supplied');
  const stopped = handler.stop('interrupted');
  finish.resolve('returned');
  expect((await stopped).content).toEqual(textToolContent(source));
  expect(collect).not.toHaveBeenCalled();
});

it('keeps the original interruption and prior output if collecting a partial result fails', async () => {
  const { handler, finish } = await startTool(() => { throw new Error('unavailable'); });
  vi.useFakeTimers();
  try {
    const stopped = handler.stop('interrupted');
    vi.advanceTimersByTime(DEFAULT_TASK_STOP_GRACE_MS);
    expect(await stopped).toMatchObject({
      content: textToolContent('interrupted'),
      outcome: { type: 'aborted', error: { type: 'abandoned' } },
    });
    expect(handler.output().preview).toBe('started\n');
  } finally {
    vi.useRealTimers();
    finish.resolve('done');
  }
});
