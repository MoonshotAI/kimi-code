import { describe, expect, it } from 'vitest';

import { createUserMessage, type ToolCall } from '#/llm/message';
import type { LoopToolContext } from '#/loop/create-loop';
import { createLoop } from '#/loop/index';
import { ToolExecutor } from '#/tool/tool-executor';
import { DEFAULT_TASK_STOP_GRACE_MS } from '#/task/control';
import { deferred, done, fullRequester } from './helpers';

describe('tool signal isolation from turn and step abort signals', () => {
  it('stops only non-detached tools via abortBatch on turn abort and ends turn within TaskControl grace while detached signal survives', async () => {
    expect(DEFAULT_TASK_STOP_GRACE_MS).toBe(2_000);
    const fgToolCall: ToolCall = { type: 'function', id: 'call_fg_tool', name: 'fg_task', arguments: '{}' };
    const bgToolCall: ToolCall = { type: 'function', id: 'call_bg_tool', name: 'bg_task', arguments: '{}' };
    const fgStarted = deferred();
    const bgStarted = deferred();
    const fgRelease = deferred();
    const bgRelease = deferred();
    let fgToolSignal: AbortSignal | undefined;
    let bgToolSignal: AbortSignal | undefined;
    let fgWorkReturned = false;

    const executor = new ToolExecutor<LoopToolContext>([
      {
        name: 'fg_task',
        description: 'foreground tool ignoring stop signal until test releases it',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          fgToolSignal = ctx.signal;
          fgStarted.resolve();
          await fgRelease.promise;
          fgWorkReturned = true;
          return { content: [{ type: 'text', text: 'fg finished late' }] };
        },
      },
      {
        name: 'bg_task',
        description: 'detaches itself and keeps running in background',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          bgToolSignal = ctx.signal;
          ctx.detach('background work');
          bgStarted.resolve();
          await bgRelease.promise;
          return { content: [{ type: 'text', text: 'bg finished later' }] };
        },
      },
    ]);

    const turnScopeSignals: AbortSignal[] = [];
    const loop = createLoop({
      requester: fullRequester(() => done('', { toolCalls: [fgToolCall, bgToolCall] })),
      executor,
      hook: {
        'turn.starting': (_event, signal) => {
          turnScopeSignals.push(signal);
          return undefined;
        },
      },
    });

    const bgDetachedEvent = loop.wait('tool.ended', {
      match: (event) => event.toolCallId === bgToolCall.id && event.detached,
    });
    loop.submit(createUserMessage('run fg and bg tools'));
    await Promise.all([fgStarted.promise, bgStarted.promise, bgDetachedEvent]);

    expect(fgToolSignal).toBeDefined();
    expect(bgToolSignal).toBeDefined();
    expect(fgToolSignal).not.toBe(bgToolSignal);
    expect(turnScopeSignals).toHaveLength(1);
    const turnScopeSignal = turnScopeSignals[0]!;
    expect(fgToolSignal).not.toBe(turnScopeSignal);
    expect(bgToolSignal).not.toBe(turnScopeSignal);

    const startedAt = Date.now();
    loop.abort('abort running tool batch');
    await loop.waitForIdle();
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(DEFAULT_TASK_STOP_GRACE_MS + 3_000);
    expect(turnScopeSignal.aborted).toBe(true);
    expect(fgToolSignal!.aborted).toBe(true);
    expect(bgToolSignal!.aborted).toBe(false);
    expect(fgWorkReturned).toBe(false);
    expect(loop.state.status).toBe('idle');
    expect(loop.state.calls.some((call) => call.toolCall.id === bgToolCall.id && call.detached)).toBe(true);

    fgRelease.resolve();
    bgRelease.resolve();
    await loop.close();
  });

  it('keeps handler task signal independent of external steer/turn signals and stops it only via stop (abortBatch)', async () => {
    const toolStarted = deferred();
    const releaseTool = deferred();
    let taskSignal: AbortSignal | undefined;
    const executor = new ToolExecutor([
      {
        name: 'external_signal_probe',
        description: 'records task signal',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          taskSignal = ctx.signal;
          toolStarted.resolve();
          await releaseTool.promise;
          return { content: [{ type: 'text', text: 'ok' }] };
        },
      },
    ]);
    const steerSignal = new AbortController();
    const handler = executor.execute(
      { type: 'function', id: 'call_external_probe', name: 'external_signal_probe', arguments: '{}' },
      { origin: 'loop', turnId: 1, steerSignal: steerSignal.signal },
    );
    await toolStarted.promise;

    expect(taskSignal).toBeDefined();
    expect(taskSignal).not.toBe(steerSignal.signal);
    expect(taskSignal!.aborted).toBe(false);

    steerSignal.abort('steer');
    expect(taskSignal!.aborted).toBe(false);
    expect(handler.snapshot().status).toBe('running');

    const stopped = handler.stop('explicit abortBatch stop');
    expect(taskSignal!.aborted).toBe(true);
    releaseTool.resolve();
    await stopped;
    await handler.wait();
  });
});
