import { describe, expect, it } from 'vitest';

import { createUserMessage, extractText, type ToolCall, type ToolMessage } from '@moonshot-ai/core/llm/message';
import { batch, call, held, say, type Step } from '@moonshot-ai/testkit/model';
import type {
  Loop,
  LoopEmitted,
  FullLoopLlmRequester,
  StepStartingEvent,
  ToolBatchStartingEvent,
  TurnHooks,
} from '@moonshot-ai/core/loop/index';
import { createTurnHookRegistry } from '@moonshot-ai/core/loop/index';
import { testkitRequester, useTestkitModels } from '../../../harness';
import { createTestLoop as createLoop, loopHookRegistry } from './factory';
import type { LoopToolContext } from '@moonshot-ai/core/loop/create-loop';
import type { ToolExecuteContext, ToolExecutorHook, ToolReturn } from '@moonshot-ai/core/tool/types';
import { executorFrom, successfulExecutor } from './executor';

const newModel = useTestkitModels({ checkCalls: false });

function scriptedModel(...steps: readonly Step[]) {
  const model = newModel();
  model.script(...steps);
  return model;
}

function requester(...steps: readonly Step[]): FullLoopLlmRequester {
  return testkitRequester(scriptedModel(...steps));
}

function once(loop: Loop, match: (event: LoopEmitted) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const stop = loop.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve();
    });
  });
}

const prompt = (text: string) => createUserMessage(text);
const callTool = (id: string, name: string) => call(name, {}, { id });

describe('step.starting', () => {
  it('fires once per step with current input and awaits blocking hooks in order', async () => {
    const tool = { name: 'lookup', description: 'Find things', parameters: { type: 'object', properties: {} } };
    const seen: StepStartingEvent[] = [];
    const order: string[] = [];
    let announceFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => { announceFirst = resolve; });
    let releaseFirst!: () => void;
    const firstRelease = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const scripted = requester(callTool('c1', 'lookup'), say('end'));
    const loop = createLoop({
      requester: scripted,
      executor: successfulExecutor(['lookup']),
      input: { profile: { tools: [tool] } },
      hooks: [
        {
          point: 'step.starting',
          id: 'first',
          hook: async (event) => {
            seen.push(event);
            order.push(`first:${event.step}`);
            if (event.step !== 1) return;
            announceFirst();
            await firstRelease;
          },
        },
        {
          point: 'step.starting',
          id: 'second',
          hook: (event) => {
            order.push(`second:${event.step}`);
          },
        },
      ],
    });
    loop.setSystemPrompt('sp');
    const stepStarts: Extract<LoopEmitted, { type: 'step.started' }>[] = [];
    loop.subscribe((event) => {
      if (event.type === 'step.started') stepStarts.push(event);
    });
    const entry = prompt('hello');
    const running = loop.runTurn(entry);
    await firstStarted;
    expect(order).toEqual(['first:1']);
    releaseFirst();
    expect((await running).type).toBe('done');
    expect(order).toEqual(['first:1', 'second:1', 'first:2', 'second:2']);
    expect(stepStarts.map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [0, 2],
    ]);
    expect(stepStarts.every((event) => typeof event.stepId === 'string' && event.stepId.length > 0)).toBe(true);
    expect(stepStarts[0]?.stepId).not.toBe(stepStarts[1]?.stepId);
    expect(seen.map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [0, 2],
    ]);
    expect(seen[0]?.messages).toEqual([entry]);
    expect(seen[0]?.profile).toEqual({ systemPrompt: 'sp', tools: [tool] });
    expect(seen[1]?.messages.map((item) => item.role)).toEqual(['user', 'assistant', 'tool']);
    await loop.close();
  });

  it('also fires for the next step of a resumed turn', async () => {
    const seen: StepStartingEvent[] = [];
    const events: LoopEmitted[] = [];
    const scripted = requester(say('resumed'));
    const loop = createLoop({
      requester: scripted,
      executor: successfulExecutor(['lookup', 'alpha', 'beta', 'work'], ''),
      hooks: [
        {
          point: 'step.starting',
          hook: (event) => {
            seen.push(event);
          },
        },
      ],
      input: {
        messages: [prompt('old')],
        nextTurnId: 1,
        unfinished: { turnId: 0, trigger: 'normal', step: 1, stepUnfinished: true, appended: true },
      },
    });
    loop.subscribe((event) => events.push(event));
    expect(loop.state.status).toBe('interrupted');
    const ended = once(loop, (event) => event.type === 'turn.ended');
    loop.continue();
    await ended;
    expect(events.find((event) => event.type === 'turn.resumed')).toMatchObject({ turnId: 0, step: 1 });
    expect(seen.map((event) => [event.turnId, event.step])).toEqual([[0, 2]]);
    await loop.close();
  });

  it('rejects history replacement for every reason during an in-flight request and settles it once idle', async () => {
    const model = scriptedModel(held('late', say('late answer')));
    const active = createLoop({ requester: testkitRequester(model), executor: successfulExecutor(['lookup', 'alpha', 'beta', 'work'], '') });
    const running = active.runTurn(prompt('stale context'));
    await model.hold('late').reached();
    for (const reason of ['clear', 'context.clear', 'compaction', 'fork']) {
      expect(active.setContext([], reason, { keepFrom: 0, fields: { probe: reason } })).toMatchObject({
        type: 'context.rejected',
        reason,
        keepFrom: 0,
        fields: { probe: reason },
      });
    }
    expect(active.state.messages.map((entry) => extractText(entry))).toEqual(['stale context']);
    model.hold('late').release();
    expect((await running).type).toBe('done');
    await active.waitForIdle();
    expect(active.setContext([], 'clear')?.type).toBe('context.settled');
    expect(active.state.messages).toEqual([]);
    await active.close();
  });

  it('ends the turn blocked at step.starting when a hook blocks', async () => {
    const model = scriptedModel();
    const events: LoopEmitted[] = [];
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: successfulExecutor(['lookup', 'alpha', 'beta', 'work'], ''),
      hooks: [{ point: 'step.starting', id: 'guard', hook: () => ({ blocked: { reason: 'no' } }) }],
    });
    loop.subscribe((event) => events.push(event));
    const outcome = await loop.runTurn(prompt('hello'));
    expect(outcome).toEqual({ type: 'blocked', at: 'step.starting', cause: { by: 'guard', reason: 'no' } });
    expect(model.requests()).toHaveLength(0);
    expect(events.find((event) => event.type === 'step.ended')).toMatchObject({
      outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'guard', reason: 'no' } },
    });
    expect(events.find((event) => event.type === 'turn.ended')).toMatchObject({
      outcome: { type: 'blocked', at: 'step.starting', cause: { by: 'guard', reason: 'no' } },
    });
    await loop.close();
  });

  it('compacts turn-intake reminders, keeps step-starting mailbox reminders across reason=compaction, and appends re-armed reminders after setContext', async () => {
    const model = scriptedModel(say('done'));
    const seenStepMessages: string[][] = [];
    const inboxAfterCompaction: string[][] = [];
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: successfulExecutor(['lookup']),
      hooks: [
        {
          point: 'step.starting',
          id: 'compaction',
          hook: (event) => {
            seenStepMessages.push(event.messages.map((message) => extractText(message)));
            loop.remind(prompt('queued-before-compaction'));
            expect(loop.setContext([prompt('compacted summary')], 'compaction')?.type).toBe('context.settled');
            inboxAfterCompaction.push(loop.state.inbox.remind.map((message) => extractText(message)));
            loop.remind(prompt('re-armed reminder'));
            return undefined;
          },
        },
      ],
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    const ended = once(loop, (event) => event.type === 'turn.ended');
    loop.remind(prompt('pre-turn reminder'));
    loop.submit(prompt('user prompt'));
    await ended;
    expect(events.find((event) => event.type === 'turn.ended')).toMatchObject({ outcome: { type: 'done' } });
    expect(seenStepMessages).toEqual([['user prompt', 'pre-turn reminder']]);
    expect(inboxAfterCompaction).toEqual([['queued-before-compaction']]);
    expect(model.request(0).view.messages.map((message) => message.text)).toEqual([
      'compacted summary',
      'queued-before-compaction',
      're-armed reminder',
    ]);
    await loop.close();
  });

  it('keeps step-starting mailbox reminders for non-compaction setContext reasons and drains them after the new context', async () => {
    const model = scriptedModel(say('done'));
    const inboxAfterSplice: string[][] = [];
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: successfulExecutor(['lookup']),
      hooks: [
        {
          point: 'step.starting',
          id: 'fork',
          hook: () => {
            loop.remind(prompt('surviving reminder'));
            expect(loop.setContext([prompt('replaced context')], 'fork')?.type).toBe('context.settled');
            inboxAfterSplice.push(loop.state.inbox.remind.map((message) => extractText(message)));
            return undefined;
          },
        },
      ],
    });
    expect((await loop.runTurn(prompt('user prompt'))).type).toBe('done');
    expect(inboxAfterSplice).toEqual([['surviving reminder']]);
    expect(model.request(0).view.messages.map((message) => message.text)).toEqual([
      'replaced context',
      'surviving reminder',
    ]);
    await loop.close();
  });

  it('settles a compaction setContext at step.starting with its checkpoint while keeping reminders for the new context', async () => {
    const model = scriptedModel(say('done'));
    const inboxAtHook: string[][] = [];
    const settled: LoopEmitted[] = [];
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: successfulExecutor(['lookup']),
      hooks: [
        {
          point: 'step.starting',
          id: 'compaction-replace',
          hook: () => {
            loop.remind(prompt('queued during step start'));
            expect(loop.setContext([prompt('compaction summary')], 'compaction', {
              keepFrom: 1,
              fields: { compaction: { compactedCount: 1 } },
            })?.type).toBe('context.settled');
            inboxAtHook.push(loop.state.inbox.remind.map((message) => extractText(message)));
            return undefined;
          },
        },
      ],
    });
    loop.subscribe((event) => {
      if (event.type === 'context.settled') settled.push(event);
    });
    expect((await loop.runTurn(prompt('stale context'))).type).toBe('done');
    expect(inboxAtHook).toEqual([['queued during step start']]);
    expect(settled).toMatchObject([
      { reason: 'compaction', keepFrom: 1, fields: { compaction: { compactedCount: 1 } } },
    ]);
    expect(model.request(0).view.messages.map((message) => message.text)).toEqual([
      'compaction summary',
      'queued during step start',
    ]);
    await loop.close();
  });
});

function createExecutor(
  hook: ToolExecutorHook<LoopToolContext>,
  execute: (context: ToolExecuteContext<unknown, LoopToolContext>) => Promise<ToolReturn> = async () => ({ content: [] }),
) {
  return executorFrom(['alpha', 'beta'], execute, hook);
}

describe('tool.batch-starting', () => {
  it('settles every call of a denied batch as blocked and continues the turn', async () => {
    const executed: string[] = [];
    const perCall: string[] = [];
    const continuing: number[] = [];
    const stopping: number[] = [];
    const events: LoopEmitted[] = [];
    const tools = createExecutor(
      {
        starting: (context) => {
          perCall.push(context.call.id);
        },
      },
      async (context) => {
        executed.push(context.call.name);
        return { content: [] };
      },
    );
    const scripted = requester(batch(callTool('c1', 'alpha'), callTool('c2', 'beta')), say('final'));
    const loop = createLoop({
      requester: scripted,
      executor: tools,
      hooks: [
        {
          point: 'tool.batch-starting',
          id: 'swarm',
          hook: () => ({
            blocked: { reason: 'denied' },
            result: { content: [{ type: 'text' as const, text: 'nope' }] },
          }),
        },
        {
          point: 'step.continuing',
          hook: (event) => {
            continuing.push(event.step);
          },
        },
        {
          point: 'step.stopping',
          hook: (event) => {
            stopping.push(event.step);
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    expect(executed).toEqual([]);
    expect(perCall).toEqual([]);
    expect(events.filter((event) => event.type === 'tool.started').map((event) => event.toolCall.id)).toEqual([
      'c1',
      'c2',
    ]);
    const ended = events.filter((event) => event.type === 'tool.ended');
    expect(ended).toHaveLength(2);
    expect(ended[0]).toMatchObject({
      turnId: 0,
      step: 1,
      toolCallId: 'c1',
      outcome: { type: 'blocked', cause: { by: 'swarm', reason: 'denied' } },
    });
    expect(ended[1]).toMatchObject({
      turnId: 0,
      step: 1,
      toolCallId: 'c2',
      outcome: { type: 'blocked', cause: { by: 'swarm', reason: 'denied' } },
    });
    expect(loop.state.messages.map((entry) => entry.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'tool',
      'assistant',
    ]);
    const entries = loop.state.messages.filter((entry): entry is ToolMessage => entry.role === 'tool');
    expect(entries.map((entry) => extractText(entry))).toEqual(['nope', 'nope']);
    expect(entries.every((entry) => entry.attributes?.isError === true)).toBe(true);
    expect(continuing).toEqual([1]);
    expect(stopping).toEqual([1, 2]);
    await loop.close();
  });

  it('lets per-call hooks and the executor run when no hook blocks the batch', async () => {
    const executed: string[] = [];
    const perCall: string[] = [];
    const batches: ToolBatchStartingEvent[] = [];
    const events: LoopEmitted[] = [];
    const tools = createExecutor(
      {
        starting: (context) => {
          perCall.push(context.call.id);
        },
      },
      async (context) => {
        executed.push(context.call.name);
        return { content: [{ type: 'text' as const, text: 'ok' }] };
      },
    );
    const scripted = requester(batch(callTool('c1', 'alpha'), callTool('c2', 'beta')), say('final'));
    const loop = createLoop({
      requester: scripted,
      executor: tools,
      hooks: [
        {
          point: 'tool.batch-starting',
          hook: (event) => {
            batches.push(event);
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    expect(batches).toHaveLength(1);
    expect(batches[0]?.toolCalls.map((toolCall) => toolCall.id)).toEqual(['c1', 'c2']);
    expect(perCall).toEqual(['c1', 'c2']);
    expect(executed).toEqual(['alpha', 'beta']);
    const ended = events.filter((event) => event.type === 'tool.ended');
    expect(ended).toHaveLength(2);
    expect(ended.every((event) => event.outcome.type === 'succeeded')).toBe(true);
    await loop.close();
  });
});

describe('tool.permitting', () => {
  it('runs permitting after starting and executes the rewritten call without native stopTurn', async () => {
    const order: string[] = [];
    const seen: ToolCall[] = [];
    const executed: ToolCall[] = [];
    const events: LoopEmitted[] = [];
    const rewritten: ToolCall = { type: 'function', id: 'c1', name: 'alpha', arguments: '{"safe":true}' };
    const tools = createExecutor(
      {
        validating: () => ({ args: { safe: true } }),
        starting: () => {
          order.push('starting');
        },
        permitting: (context) => {
          order.push('permitting');
          seen.push({ ...context.call, arguments: JSON.stringify(context.args) });
        },
      },
      async (context) => {
        executed.push({ ...context.call, arguments: JSON.stringify(context.args) });
        return { content: [{ type: 'text' as const, text: 'ok' }] };
      },
    );
    const scripted = requester(callTool('c1', 'alpha'), say('final'));
    const loop = createLoop({ requester: scripted, executor: tools });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    expect(order).toEqual(['starting', 'permitting']);
    expect(seen).toEqual([rewritten]);
    expect(executed).toEqual([rewritten]);
    expect(events.filter((event) => event.type === 'tool.started')).toHaveLength(1);
    expect(events.find((event) => event.type === 'tool.started')).toMatchObject({
      toolCall: { ...rewritten, arguments: '{}' },
      args: { safe: true },
    });
    expect(events.find((event) => event.type === 'tool.ended')).toMatchObject({
      outcome: { type: 'succeeded' },
    });
    await loop.close();
  });

  it('skips permitting and execution on a starting block without stopping the next step', async () => {
    const permitting: string[] = [];
    const executed: string[] = [];
    const events: LoopEmitted[] = [];
    const tools = createExecutor(
      {
        starting: () => ({
          reject: 'dirty',
          result: { content: [{ type: 'text' as const, text: 'nope' }], outcome: 'failed', reason: 'dirty' },
        }),
        permitting: (context) => {
          permitting.push(context.call.id);
        },
      },
      async (context) => {
        executed.push(context.call.name);
        return { content: [] };
      },
    );
    const scripted = requester(callTool('c1', 'alpha'), say('final'));
    const loop = createLoop({ requester: scripted, executor: tools });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    expect(permitting).toEqual([]);
    expect(executed).toEqual([]);
    expect(events.find((event) => event.type === 'tool.ended')).toMatchObject({
      outcome: {
        type: 'failed',
        isError: true,
      },
    });
    await loop.close();
  });

  it('settles a permitting rejection as a failed result in the history', async () => {
    const executed: string[] = [];
    const events: LoopEmitted[] = [];
    const tools = createExecutor(
      {
        permitting: () => ({
          reject: 'denied',
          result: { content: [{ type: 'text' as const, text: 'nope' }], outcome: 'failed', reason: 'denied' },
        }),
      },
      async (context) => {
        executed.push(context.call.name);
        return { content: [] };
      },
    );
    const scripted = requester(callTool('c1', 'alpha'), say('final'));
    const loop = createLoop({ requester: scripted, executor: tools });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    expect(executed).toEqual([]);
    expect(events.find((event) => event.type === 'tool.ended')).toMatchObject({
      outcome: { type: 'failed' },
    });
    const entries = loop.state.messages.filter((entry): entry is ToolMessage => entry.role === 'tool');
    expect(entries).toHaveLength(1);
    expect(extractText(entries[0]!)).toBe('nope');
    expect(entries[0]?.attributes?.isError).toBe(true);
    await loop.close();
  });

  it('returns hook failures as failed results without native stopTurn', async () => {
    const events: LoopEmitted[] = [];
    const tools = createExecutor(
      {
        permitting: () => {
          throw new Error('oops');
        },
      },
      async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }),
    );
    const scripted = requester(callTool('c1', 'alpha'), say('final'));
    const loop = createLoop({ requester: scripted, executor: tools });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    const entry = loop.state.messages.find((item): item is ToolMessage => item.role === 'tool');
    expect(extractText(entry!)).toContain('permitting hook failed for "alpha": oops');
    expect(entry?.attributes?.stopTurn).toBeUndefined();
    await loop.close();

    const failedTools = createExecutor({}, async () => {
      throw new Error('boom');
    });
    const failedScript = requester(callTool('c1', 'alpha'), say('final'));
    const failedLoop = createLoop({ requester: failedScript, executor: failedTools });
    const failedEvents: LoopEmitted[] = [];
    failedLoop.subscribe((event) => failedEvents.push(event));
    expect((await failedLoop.runTurn(prompt('work'))).type).toBe('done');
    expect(failedEvents.find((event) => event.type === 'tool.ended')).toMatchObject({
      outcome: { type: 'failed', isError: true },
    });
    await failedLoop.close();
  });
});

describe('hook failure policies', () => {
  it('suspends a throwing step.starting hook with the pause policy and continues', async () => {
    const model = scriptedModel(say('one'), say('two'));
    const events: LoopEmitted[] = [];
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: successfulExecutor(['lookup', 'alpha', 'beta', 'work'], ''),
      hooks: [
        {
          point: 'step.starting',
          id: 'flaky',
          onFailure: 'pause',
          hook: () => {
            throw new Error('oops');
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    const followup = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 1);
    expect((await loop.runTurn(prompt('hello'))).type).toBe('done');
    await followup;
    const failed = events.filter((event) => event.type === 'hook.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ point: 'step.starting', hookId: 'flaky', paused: true });
    expect(loopHookRegistry(loop).list().find((hook) => hook.id === 'flaky')?.paused).toBe(true);
    expect(model.requests()).toHaveLength(2);
    await loop.close();
  });

  it('converges throwing step hooks with the block policy into failed turns without queuing notify follow-ups', async () => {
    const startingError = new Error('nope');
    const scripted = requester();
    const events: LoopEmitted[] = [];
    const loop = createLoop({
      requester: scripted,
      executor: successfulExecutor(['lookup', 'alpha', 'beta', 'work'], ''),
      hooks: [
        {
          point: 'step.starting',
          id: 'strict',
          onFailure: 'block',
          hook: () => {
            throw startingError;
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    const outcome = await loop.runTurn(prompt('hello'));
    expect(outcome).toEqual({ type: 'failed', error: startingError });
    expect(events.find((event) => event.type === 'step.ended')).toMatchObject({
      outcome: {
        type: 'blocked',
        at: 'step.starting',
        cause: { by: 'strict', reason: 'hook_failed', message: '[hook failed] step.starting: nope' },
      },
    });
    expect(loop.state.inbox.notify).toEqual([]);
    expect(events.filter((event) => event.type === 'prompt.notified')).toEqual([]);
    const failed = events.filter((event) => event.type === 'hook.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ point: 'step.starting', hookId: 'strict', paused: false });
    await loop.close();

    const stopError = new Error('stop');
    const stoppingEvents: LoopEmitted[] = [];
    const stoppingLoop = createLoop({
      requester: requester(say('before stop')),
      executor: successfulExecutor(['lookup', 'alpha', 'beta', 'work'], ''),
      hooks: [
        {
          point: 'step.stopping',
          id: 'strict-stopping',
          onFailure: 'block',
          hook: () => {
            throw stopError;
          },
        },
      ],
    });
    stoppingLoop.subscribe((event) => stoppingEvents.push(event));
    const stoppingOutcome = await stoppingLoop.runTurn(prompt('hello'));
    expect(stoppingOutcome).toEqual({ type: 'failed', error: stopError });
    expect(stoppingEvents.find((event) => event.type === 'step.ended')).toMatchObject({
      outcome: { type: 'done', cause: { by: 'strict-stopping', reason: 'step_hook_failed' } },
    });
    expect(stoppingLoop.state.inbox.notify).toEqual([]);
    expect(stoppingEvents.filter((event) => event.type === 'prompt.notified')).toEqual([]);
    expect(stoppingEvents.filter((event) => event.type === 'hook.failed')).toHaveLength(1);
    await stoppingLoop.close();
  });

  it('applies a tool.batch-starting block-policy failure to every call', async () => {
    const executed: string[] = [];
    const events: LoopEmitted[] = [];
    const scripted = requester(batch(callTool('c1', 'alpha'), callTool('c2', 'beta')), say('final'));
    const loop = createLoop({
      requester: scripted,
      executor: executorFrom(['alpha', 'beta'], async (context) => {
        executed.push(context.call.name);
        return { content: [] };
      }),
      hooks: [
        {
          point: 'tool.batch-starting',
          id: 'batch-strict',
          onFailure: 'block',
          hook: () => {
            throw new Error('bang');
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    expect(executed).toEqual([]);
    const ended = events.filter((event) => event.type === 'tool.ended');
    expect(ended).toHaveLength(2);
    for (const event of ended) {
      expect(event).toMatchObject({
        turnId: 0,
        step: 1,
        outcome: { type: 'blocked', cause: { by: 'batch-strict', reason: 'hook_failed' } },
      });
    }
    expect(events.findIndex((event) => event.type === 'hook.failed')).toBeGreaterThan(
      events.findLastIndex((event) => event.type === 'tool.ended'),
    );
    const tools = loop.state.messages.filter((entry) => entry.role === 'tool');
    expect(tools.map((entry) => extractText(entry))).toEqual([
      '[hook failed] tool.batch-starting: bang',
      '[hook failed] tool.batch-starting: bang',
    ]);
    await loop.waitForIdle();
    await loop.close();
  });
});

describe('turn.starting observational scheduling', () => {
  it('continues queued user prompts in order even when turn.starting returns blocked', async () => {
    const model = scriptedModel(say('first reply'), say('second reply'), say('third reply'));
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: successfulExecutor([]),
      hooks: [
        {
          point: 'turn.starting',
          hook: (event) => {
            const blocked = event.pending.some((item) => extractText(item.message) === 'block me');
            return (blocked ? { type: 'blocked' as const, cause: { by: 'prompt' as const, reason: 'blocked' as const } } : undefined) as unknown as void;
          },
        },
      ],
    });
    const gate = loop.acquireGate();
    if (!gate) throw new Error('expected gate');
    loop.submit(createUserMessage('first', { promptId: 'p_first' }));
    loop.submit(createUserMessage('block me', { promptId: 'p_block' }));
    loop.submit(createUserMessage('third', { promptId: 'p_third' }));
    const settled = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 2);
    gate.dispose();
    await settled;

    expect(loop.state.status).toBe('idle');
    expect(loop.state.held).toBe(false);
    expect(loop.state.inbox.normal).toEqual([]);
    expect(model.requests()).toHaveLength(3);
    await loop.close();
  });

  it('runs a notify-only turn normally even when turn.starting returns blocked', async () => {
    const model = scriptedModel(say('seed reply'), say('notify reply'));
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: successfulExecutor([]),
      hooks: [
        {
          point: 'turn.starting',
          hook: (event) => {
            const notifyOnly = event.pending.length > 0 && event.pending.every((item) => item.kind === 'notify');
            return (notifyOnly ? { type: 'blocked' as const, cause: { by: 'prompt' as const, reason: 'blocked' as const } } : undefined) as unknown as void;
          },
        },
        {
          point: 'step.stopping',
          hook: (event) => {
            if (event.turnId === 0) loop.notify(createUserMessage('background', { promptId: 'n_1' }));
          },
        },
      ],
    });
    loop.submit(createUserMessage('seed', { promptId: 'p_seed' }));
    await once(loop, (event) => event.type === 'turn.ended' && event.turnId === 1);

    expect(loop.state.status).toBe('idle');
    expect(loop.state.held).toBe(false);
    expect(model.requests()).toHaveLength(2);
    await loop.close();
  });
});

describe('notify turn handoff', () => {
  it('ends the current turn after a tool step and consumes notify in a new turn', async () => {
    const events: LoopEmitted[] = [];
    const scripted = requester(callTool('c1', 'alpha'), say('notified'), say('after reset'));
    const loop = createLoop({
      requester: scripted,
      executor: createExecutor({}),
      hooks: [
        {
          point: 'step.stopping',
          hook: (event) => {
            if (event.turnId === 0) loop.notify(prompt('new input'));
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    const followup = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 1);
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    await followup;
    expect(events.filter((event) => event.type === 'step.started').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [1, 1],
    ]);
    expect(events.find((event) => event.type === 'turn.ended' && event.turnId === 0)).toMatchObject({
      outcome: { type: 'done', cause: { by: 'loop', reason: 'notify' } },
    });
    const notifyAppend = events.find((event) => event.type === 'message.appended' && event.source === 'notify');
    expect(notifyAppend).toMatchObject({ turnId: 1 });
    expect(notifyAppend).not.toHaveProperty('step');

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const resetting = loop.reset(async () => {
      await gate;
      return { messages: loop.state.messages, nextTurnId: 0, historyRevision: 0 };
    });
    loop.notify(prompt('after reset'));
    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(2);
    const afterReset = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 2);
    release();
    await resetting;
    loop.start();
    await afterReset;
    expect(loopHookRegistry(loop).list()).toHaveLength(1);
    expect(events.filter((event) => event.type === 'step.started').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    expect(events.filter((event): event is Extract<LoopEmitted, { type: 'message.appended' }> => event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify')).map((event) => event.message)).toEqual([
      prompt('work'),
      prompt('new input'),
      prompt('after reset'),
    ]);
    await loop.close();
  });

  it('hands each steered entry to its own turn without changing identity', async () => {
    const events: LoopEmitted[] = [];
    const starting: number[] = [];
    const scripted = requester(callTool('c1', 'alpha'), say('second'));
    const first = createUserMessage('first', { promptId: 'first' });
    const second = createUserMessage('second', { promptId: 'second' });
    const loop = createLoop({
      requester: scripted,
      executor: createExecutor({}),
      hooks: [
        {
          point: 'step.starting',
          hook: (event) => {
            starting.push(event.turnId);
          },
        },
        {
          point: 'step.stopping',
          hook: (event) => {
            if (event.turnId !== 0) return;
            loop.submit(first);
            loop.submit(second);
            loop.sendNowQueued(['second', 'first']);
            loop.sendNowQueued(['first']);
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    const followup = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 2);
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    await followup;
    expect(starting).toEqual([0, 2]);
    expect(events.find((event) => event.type === 'prompt.steered')).toMatchObject({
      promptIds: ['first', 'second'],
      messages: [first, second],
    });
    expect(events.filter((event) => event.type === 'message.appended' && event.source === 'notify')).toMatchObject([
      { turnId: 1, message: first },
      { turnId: 2, message: second },
    ]);
    expect(events.find((event) => event.type === 'turn.ended' && event.turnId === 1)).toMatchObject({
      outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
    });
    expect(events.filter((event) => event.type === 'step.started').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [2, 1],
    ]);
    await loop.close();
  });

  it('appends reminders immediately before the next request without splitting the turn', async () => {
    const events: LoopEmitted[] = [];
    const scripted = requester(callTool('c1', 'alpha'), say('final'));
    const loop = createLoop({
      requester: scripted,
      executor: createExecutor({}),
      hooks: [
        {
          point: 'step.stopping',
          hook: (event) => {
            if (event.turnId === 0 && event.step === 1) loop.remind(prompt('reminder'));
          },
        },
      ],
    });
    loop.subscribe((event) => events.push(event));
    expect((await loop.runTurn(prompt('work'))).type).toBe('done');
    const secondStep = events.findIndex((event) => event.type === 'step.started' && event.step === 2);
    const reminder = events.findIndex((event) => event.type === 'message.appended' && event.source === 'remind');
    expect(secondStep).toBeGreaterThanOrEqual(0);
    expect(reminder).toBeGreaterThan(secondStep);
    expect(events[reminder]).toMatchObject({ turnId: 0, step: 2, message: { role: 'user' } });
    expect(events.filter((event) => event.type === 'turn.ended').map((event) => event.turnId)).toEqual([0]);
    await loop.close();
  });

  it('keeps recorded notifications parked until later intake releases them', async () => {
    const events: LoopEmitted[] = [];
    const loop = createLoop({
      requester: requester(say('first'), say('queued')),
      executor: createExecutor({}),
    });
    loop.subscribe((event) => events.push(event));
    try {
      expect((await loop.runTurn(prompt('first'))).type).toBe('done');
      expect(loop.state.held).toBe(false);

      loop.recordNotification(prompt('restored'));

      expect(loop.state.turn).toBeUndefined();
      expect(events.filter((event) => event.type === 'turn.started').map((event) => event.turnId)).toEqual([0]);

      const followup = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 2);
      loop.submit(prompt('queued'));
      await followup;

      expect(events.filter((event) => event.type === 'turn.started').map((event) => [event.turnId, event.trigger])).toEqual([
        [0, 'normal'],
        [1, 'normal'],
        [2, 'notify'],
      ]);
      expect(events.find((event) => event.type === 'turn.ended' && event.turnId === 2)).toMatchObject({
        outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
      });
    } finally {
      await loop.close();
    }
  });

  it('resumes interrupted and queued turns before a prompt-only notification', async () => {
    const events: LoopEmitted[] = [];
    const starting: number[] = [];
    const scripted = requester(say('queued'));
    const loop = createLoop({
      requester: scripted,
      executor: createExecutor({}),
      hooks: [{ point: 'step.starting', hook: (event) => { starting.push(event.turnId) } }],
      input: {
        messages: [prompt('old')],
        inbox: { normal: [prompt('queued')] },
        nextTurnId: 1,
        unfinished: { turnId: 0, trigger: 'normal', step: 1, stepUnfinished: true, appended: true },
      },
    });
    loop.subscribe((event) => events.push(event));
    loop.recordNotification(prompt('wake'));
    const followup = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 2);
    loop.resume();
    await followup;
    expect(events.find((event) => event.type === 'turn.resumed')).toMatchObject({ turnId: 0, step: 1 });
    expect(events.find((event) => event.type === 'turn.ended' && event.turnId === 0)).toMatchObject({
      outcome: { type: 'done', cause: { by: 'loop', reason: 'notify' } },
    });
    expect(events.filter((event) => event.type === 'turn.started').map((event) => [event.turnId, event.trigger])).toEqual([
      [1, 'normal'],
      [2, 'notify'],
    ]);
    expect(events.filter((event) => event.type === 'step.started').map((event) => [event.turnId, event.step])).toEqual([
      [1, 1],
    ]);
    expect(starting).toEqual([1]);
    expect(events.find((event) => event.type === 'turn.ended' && event.turnId === 2)).toMatchObject({
      outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
    });
    await loop.close();

    const ordinaryEvents: LoopEmitted[] = [];
    const ordinary = createLoop({
      requester: requester(say('ordinary')),
      executor: createExecutor({}),
      input: { inbox: { normal: [prompt('queued')] } },
    });
    ordinary.subscribe((event) => ordinaryEvents.push(event));
    ordinary.notify(prompt('ordinary'));
    const ordinaryEnded = once(ordinary, (event) => event.type === 'turn.ended' && event.turnId === 1);
    ordinary.start();
    await ordinaryEnded;
    expect(ordinaryEvents.filter((event) => event.type === 'step.started').map((event) => [event.turnId, event.step])).toEqual([
      [1, 1],
    ]);
    expect(ordinaryEvents.find((event) => event.type === 'turn.ended' && event.turnId === 0)).toMatchObject({
      outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
    });
    await ordinary.close();

    const executableEvents: LoopEmitted[] = [];
    const executable = createLoop({
      requester: requester(say('ordinary')),
      executor: createExecutor({}),
      input: { inbox: { notify: [prompt('ordinary')] } },
    });
    executable.subscribe((event) => executableEvents.push(event));
    executable.recordNotification(prompt('restored'));
    const executableEnded = once(executable, (event) => event.type === 'turn.ended' && event.turnId === 1);
    executable.start();
    await executableEnded;
    expect(executableEvents.filter((event) => event.type === 'step.started').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
    ]);
    expect(executableEvents.find((event) => event.type === 'turn.ended' && event.turnId === 1)).toMatchObject({
      outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
    });
    await executable.close();
  });

  it('interrupts an in-flight text response for sendNow and consumes it in a new turn', async () => {
    const events: LoopEmitted[] = [];
    const model = scriptedModel(held('partial', say(['partial', ' never sent']), 1), say('notified'));
    const loop = createLoop({
      requester: testkitRequester(model),
      executor: createExecutor({}),
    });
    loop.subscribe((event) => events.push(event));
    const firstRequest = once(loop, (event) => event.type === 'llm.delta.part');
    const followup = once(loop, (event) => event.type === 'turn.ended' && event.turnId === 1);
    const first = loop.runTurn(prompt('work'));
    await firstRequest;

    loop.sendNow(prompt('new input'));

    expect(await first).toMatchObject({ type: 'done', cause: { by: 'loop', reason: 'steered' } });
    await followup;
    expect(model.requests().map((request) => request.state)).toEqual(['aborted', 'finished']);
    expect(events.filter((event) => event.type === 'turn.started').map((event) => event.turnId)).toEqual([0, 1]);
    const notifyAppend = events.find((event) => event.type === 'message.appended' && event.source === 'notify');
    expect(notifyAppend).toMatchObject({ turnId: 1, message: prompt('new input') });
    expect(notifyAppend).not.toHaveProperty('step');
    await loop.close();
  });

  it('delivers turn.ended after the loop settles and keeps scheduling afterwards', async () => {
    const settled: Array<{ status: string; activeTurn: number | undefined }> = [];
    const failures: unknown[] = [];
    const loop = createLoop({
      requester: requester(say('one'), say('two')),
      executor: createExecutor({}),
      onListenerError: (error) => failures.push(error),
    });
    loop.subscribe((event) => {
      if (event.type !== 'turn.ended') return;
      settled.push({ status: loop.state.status, activeTurn: loop.state.turn?.id });
      throw new Error('listener boom');
    });
    expect((await loop.runTurn(prompt('one'))).type).toBe('done');
    expect(settled).toEqual([{ status: 'idle', activeTurn: undefined }]);
    expect(failures).toHaveLength(1);
    expect(loop.state.status).toBe('idle');
    expect((await loop.runTurn(prompt('two'))).type).toBe('done');
    expect(settled).toHaveLength(2);
    expect(failures).toHaveLength(2);
    await loop.close();

    const events: LoopEmitted[] = [];
    const queued = createLoop({
      requester: requester(say('first'), say('second')),
      executor: createExecutor({}),
    });
    queued.subscribe((event) => events.push(event));
    queued.subscribe((event) => {
      if (event.type === 'turn.started' && event.turnId === 0) queued.submit(prompt('next'));
    });
    const followup = once(queued, (event) => event.type === 'turn.ended' && event.turnId === 1);
    expect((await queued.runTurn(prompt('work'))).type).toBe('done');
    await followup;
    const terminal = events.findIndex((event) => event.type === 'turn.ended' && event.turnId === 0);
    const restarted = events.findIndex((event) => event.type === 'turn.started' && event.turnId === 1);
    expect(terminal).toBeGreaterThanOrEqual(0);
    expect(restarted).toBeGreaterThan(terminal);
    await queued.close();
  });
});

describe('turn host hooks', () => {
  it('registers once and rejects any further registration', () => {
    const registry = createTurnHookRegistry();
    const hooks: TurnHooks = {
      starting: async () => undefined,
      requesting: async () => undefined,
      continuing: async () => undefined,
      ending: async () => undefined,
    };
    registry.registerTurnHooks(hooks);
    expect(registry.list()).toHaveLength(4);
    expect(() => registry.registerTurnHooks(hooks)).toThrow('turn hooks already registered');
    expect(registry.list()).toHaveLength(4);
  });
});
