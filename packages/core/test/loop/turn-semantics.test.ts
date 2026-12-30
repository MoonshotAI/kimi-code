import { describe, expect, it } from 'vitest';

import { createLoopHookRegistry } from '#/hook/loop/registry';
import { createAssistantMessage, createUserMessage, extractText, type ToolCall } from '#/llm/message';
import { emptyUsage } from '#/llm/usage';
import {
  createLoop,
  createMaxStepsExceededError,
  createMaxStepsHook,
  loopProjection,
  toLoopRecord,
  type LoopEmitted,
  type LoopRecord,
} from '#/loop/index';
import type { LoopToolContext } from '#/loop/create-loop';
import { ToolExecutor } from '#/tool/tool-executor';
import { deferred, done, fullRequester } from './helpers';

function fold(events: readonly LoopEmitted[]) {
  const projection = loopProjection();
  return events.reduce((state, event, seq) => {
    const record = toLoopRecord(event);
    return record === undefined ? state : projection.reduce(state, { seq, time: 0, event: record as LoopRecord });
  }, projection.initial());
}

function labels(events: readonly LoopEmitted[]): string[] {
  return events.flatMap((event): string[] => {
    if (event.type === 'turn.started') return [`turn.started:${event.trigger}`];
    if (event.type === 'turn.resumed') return [`turn.resumed:${event.step}`];
    if (event.type === 'step.started') return [`step.started:${event.step}`];
    if (event.type === 'message.appended') {
      return [`message.appended:${event.source}:${event.step ?? 'turn'}${event.blocked === undefined ? '' : ':blocked'}`];
    }
    if (event.type === 'step.ended') return [`step.ended:${event.step}:${event.outcome.type}`];
    if (event.type === 'turn.ended') return [`turn.ended:${event.outcome.type}`];
    if (event.type === 'prompt.canceled') return [`prompt.canceled:${event.promptId}:${event.startingTurnId ?? 'none'}`];
    return [];
  });
}

describe('honest turn lifecycle and authoritative envelopes', () => {
  it('emits turn.started with the raw trigger, appends the user message at turn level, then runs output steps with tools', async () => {
    const hookOrder: string[] = [];
    const call: ToolCall = { type: 'function', id: 'call_1', name: 'work', arguments: '{}' };
    let requests = 0;
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'work',
      description: 'work',
      parameters: { type: 'object' },
      execute: async () => ({ content: [{ type: 'text', text: 'tool ok' }] }),
    }]);
    const loop = createLoop({
      requester: fullRequester(() => {
        requests += 1;
        return requests === 1
          ? done('', { toolCalls: [call], requestId: 'req-1' })
          : done('final reply', { requestId: 'req-2', finish: { finishReason: 'completed', rawFinishReason: 'stop' } });
      }),
      executor: tools,
      hook: {
        'turn.starting': () => {
          hookOrder.push('turn.starting');
        },
        'message.appending': (event) => {
          hookOrder.push(`message.appending:${event.item.kind}:${event.step ?? 'turn'}`);
          if (event.item.kind !== 'normal') return undefined;
          return {
            message: {
              ...event.item.message,
              content: [...event.item.message.content, { type: 'text' as const, text: ' [hook-part]' }],
            },
          };
        },
        'step.starting': (event) => {
          hookOrder.push(`step.starting:${event.step}`);
        },
        'step.stopping': (event) => {
          hookOrder.push(`step.stopping:${event.step}`);
        },
        'step.continuing': (event) => {
          hookOrder.push(`step.continuing:${event.step}`);
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.submit(createUserMessage('hello', { promptId: 'p1', origin: { kind: 'skill_activation' } }));
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'message.appended:llm:1',
      'message.appended:tool:1',
      'step.ended:1:continue',
      'step.started:2',
      'message.appended:llm:2',
      'step.ended:2:done',
      'turn.ended:done',
    ]);
    expect(hookOrder).toEqual([
      'turn.starting',
      'message.appending:normal:turn',
      'step.starting:1',
      'step.stopping:1',
      'step.continuing:1',
      'step.starting:2',
      'step.stopping:2',
    ]);

    const started = events.find((event): event is Extract<LoopEmitted, { type: 'turn.started' }> => event.type === 'turn.started')!;
    expect(started).toMatchObject({
      turnId: 0,
      trigger: 'normal',
      promptId: 'p1',
      promptIds: ['p1'],
      origin: { kind: 'skill_activation' },
    });
    expect(extractText(started.message!)).toBe('hello');

    const normalAppend = events.find((event): event is Extract<LoopEmitted, { type: 'message.appended' }> => event.type === 'message.appended' && event.source === 'normal')!;
    expect(extractText(normalAppend.message!)).toBe('hello [hook-part]');

    const ended = events.find((event): event is Extract<LoopEmitted, { type: 'turn.ended' }> => event.type === 'turn.ended')!;
    expect(ended).toMatchObject({
      turnId: 0,
      outcome: { type: 'done' },
      promptId: 'p1',
      promptIds: ['p1'],
      origin: { kind: 'skill_activation' },
      requestId: 'req-2',
      continuation: 'none',
    });
    expect(ended).not.toHaveProperty('stopReason');
    expect(ended.durationMs).toBeGreaterThanOrEqual(0);
    expect(events.some((event) => event.type === 'message.appended' && event.source === 'normal' && event.step !== undefined)).toBe(false);
    expect(JSON.stringify(events)).not.toContain('turn.rejected');
    expect(fold(events).messages).toEqual(loop.state.messages);
    await loop.close();
  });

  it('appends initial reminders and hook-failure notify at turn level and step.starting reminders inside the output step', async () => {
    const registry = createLoopHookRegistry();
    let failOnce = true;
    registry.addLoopHook({
      point: 'message.appending',
      id: 'flaky-append',
      hook: (event) => {
        if (event.item.kind === 'normal' && failOnce) {
          failOnce = false;
          throw new Error('append hook exploded');
        }
      },
    });
    registry.addLoopHook({
      point: 'step.starting',
      id: 'remind-in-starting',
      hook: (event) => {
        if (event.step === 1) {
          loop.remind(createUserMessage('late reminder'));
        }
      },
    });
    const seen: string[][] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('ok');
      }),
      executor: new ToolExecutor([]),
      hook: registry.hook,
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.remind(createUserMessage('early reminder 1'), createUserMessage('early reminder 2'));
    loop.submit(createUserMessage('question', { promptId: 'p_multi' }));
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'message.appended:notify:turn',
      'message.appended:remind:turn',
      'message.appended:remind:turn',
      'step.started:1',
      'message.appended:remind:1',
      'message.appended:llm:1',
      'step.ended:1:done',
      'turn.ended:done',
    ]);
    expect(seen).toEqual([[
      'question',
      expect.stringContaining('append hook exploded'),
      'early reminder 1',
      'early reminder 2',
      'late reminder',
    ]]);
    expect(events.find((event) => event.type === 'turn.ended')).toMatchObject({
      promptId: 'p_multi',
      promptIds: ['p_multi'],
    });
    await loop.close();
  });

  it('appends promptOnly inputs at turn level and ends with done(prompt_only) without steps', async () => {
    const loop = createLoop({
      requester: fullRequester(() => {
        throw new Error('promptOnly must not request a model');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': (event) => ({
          message: { ...event.item.message, content: [{ type: 'text' as const, text: 'rewritten notify' }] },
        }),
        'step.starting': () => {
          throw new Error('promptOnly must not run step.starting');
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.notify(createUserMessage('raw notify', { promptId: 'np1', promptOnly: true, origin: { kind: 'task' } }));
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:notify',
      'message.appended:notify:turn',
      'turn.ended:done',
    ]);
    const started = events.find((event): event is Extract<LoopEmitted, { type: 'turn.started' }> => event.type === 'turn.started')!;
    expect(started).toMatchObject({ promptOnly: true, promptId: 'np1', promptIds: ['np1'], origin: { kind: 'task' } });
    expect(extractText(started.message!)).toBe('raw notify');
    expect(extractText(loop.state.messages[0]!)).toBe('rewritten notify');

    const ended = events.find((event): event is Extract<LoopEmitted, { type: 'turn.ended' }> => event.type === 'turn.ended')!;
    expect(ended).toMatchObject({
      outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
      durationMs: 0,
      stopReason: 'prompt_only',
      promptId: 'np1',
      promptIds: ['np1'],
      origin: { kind: 'task' },
    });
    await loop.close();
  });

  it('records a blocked prompt as a payload-only append, returns reminders and notify to the mailbox, and ends blocked', async () => {
    const cause = { by: 'guard', reason: 'blocked', message: 'denied by test' };
    const seen: string[][] = [];
    const appending: string[] = [];
    const registry = createLoopHookRegistry();
    registry.addLoopHook({
      point: 'turn.starting',
      id: 'noisy-start',
      hook: (event) => {
        if (event.pending.some((item) => item.kind === 'normal' && extractText(item.message).includes('BLOCK'))) {
          throw new Error('starting hook warn');
        }
      },
    });
    registry.addLoopHook({
      point: 'turn.starting',
      id: 'guard-start',
      hook: (event) => {
        const blocked = event.pending.some(
          (item) => item.kind === 'normal' && extractText(item.message).includes('BLOCK'),
        );
        return blocked ? { type: 'blocked' as const, cause } : undefined;
      },
    });
    registry.addLoopHook({
      point: 'message.appending',
      id: 'observe-append',
      hook: (event) => {
        appending.push(extractText(event.item.message));
      },
    });
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('after block');
      }),
      executor: new ToolExecutor([]),
      hook: registry.hook,
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.remind(createUserMessage('blocked reminder'));
    loop.submit(createUserMessage('please BLOCK me', { promptId: 'p_block', origin: { kind: 'user' } }));
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn:blocked',
      'turn.ended:blocked',
      'turn.started:notify',
      'message.appended:notify:turn',
      'message.appended:remind:turn',
      'step.started:1',
      'message.appended:llm:1',
      'step.ended:1:done',
      'turn.ended:done',
    ]);

    const blockedStart = events.find((event): event is Extract<LoopEmitted, { type: 'turn.started' }> => event.type === 'turn.started' && event.turnId === 0)!;
    expect(blockedStart).toMatchObject({ promptId: 'p_block', promptIds: ['p_block'], origin: { kind: 'user' } });
    expect(blockedStart).not.toHaveProperty('message');
    const blockedAppend = events.find((event) => event.type === 'message.appended' && event.source === 'normal')!;
    expect(blockedAppend).toEqual({ type: 'message.appended', turnId: 0, source: 'normal', promptId: 'p_block', blocked: cause });
    expect(appending).not.toContain('please BLOCK me');

    const blockedEnd = events.find((event): event is Extract<LoopEmitted, { type: 'turn.ended' }> => event.type === 'turn.ended' && event.turnId === 0)!;
    expect(blockedEnd).toMatchObject({
      outcome: { type: 'blocked', at: 'turn.starting', cause },
      promptId: 'p_block',
      promptIds: ['p_block'],
      origin: { kind: 'user' },
      continuation: 'turn',
    });
    const records = events.flatMap((event) => toLoopRecord(event) ?? []);
    expect(JSON.stringify(records)).not.toContain('please BLOCK me');
    expect(seen).toEqual([[expect.stringContaining('starting hook warn'), 'blocked reminder']]);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual([
      expect.stringContaining('starting hook warn'),
      'blocked reminder',
      'after block',
    ]);
    expect(loop.state.inbox.normal).toEqual([]);
    expect(loop.state.inbox.notify).toEqual([]);
    expect(loop.state.nextTurnId).toBe(2);
    expect(fold(events).messages).toEqual(loop.state.messages);
    await loop.close();
  });

  it('returns a blocked notify-only trigger and its reminders to the mailbox and retries on next wake', async () => {
    let blockNotify = true;
    const seen: string[][] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('ok');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': (event) => {
          if (blockNotify && event.trigger === 'notify') {
            return { type: 'blocked' as const, cause: { by: 'guard', reason: 'blocked' } };
          }
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.remind(createUserMessage('notify reminder'));
    loop.notify(createUserMessage('notify-only input', { promptId: 'n_block', origin: { kind: 'task' } }));
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:notify',
      'turn.ended:blocked',
    ]);
    expect(loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_block']);
    expect(loop.state.inbox.remind.map((message) => extractText(message))).toEqual(['notify reminder']);
    expect(loop.state.messages).toEqual([]);
    expect(loop.state.held).toBe(true);
    expect(loop.state.nextTurnId).toBe(1);

    blockNotify = false;
    events.length = 0;
    loop.submit(createUserMessage('wake up', { promptId: 'p_wake' }));
    await loop.waitForIdle();
    expect(seen).toEqual([['wake up', 'notify-only input', 'notify reminder']]);
    expect(loop.state.inbox.notify).toEqual([]);
    await loop.close();
  });

  it('retracts an unannounced turn aborted during turn.starting and reuses its turnId', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('after restart')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async () => {
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.submit(createUserMessage('abort in starting', { promptId: 'p_abort' }));
    await entered.promise;
    loop.abort('stop starting');
    release.resolve();
    await loop.waitForIdle();

    expect(labels(events)).toEqual([]);
    expect(loop.state.inbox.normal.map((message) => message.attributes?.promptId)).toEqual(['p_abort']);
    expect(loop.state.held).toBe(true);
    expect(loop.state.nextTurnId).toBe(0);

    events.length = 0;
    loop.start();
    await loop.waitForIdle();
    expect(events.find((event) => event.type === 'turn.started')).toMatchObject({ turnId: 0, promptId: 'p_abort' });
    await loop.close();
  });

  it('retracts a cancelled starting turn with prompt.canceled(startingTurnId) and carries reminders into the reused turnId', async () => {
    const entered = deferred();
    const release = deferred();
    const seen: string[][] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('survivor reply');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async (event) => {
          if (!event.pending.some((item) => item.kind === 'normal' && item.message.attributes?.promptId === 'p_first')) return;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.remind(createUserMessage('early reminder'));
    loop.submit(createUserMessage('cancel me', { promptId: 'p_first' }));
    loop.submit(createUserMessage('survivor', { promptId: 'p_second' }));
    await entered.promise;
    loop.remind(createUserMessage('late reminder'));

    expect(loop.cancel('p_first')).toEqual({
      type: 'prompt.canceled',
      promptId: 'p_first',
      canceled: false,
    });
    loop.abort();
    release.resolve();
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'prompt.canceled:p_first:none',
      'prompt.canceled:p_first:0',
      'turn.started:normal',
      'message.appended:normal:turn',
      'message.appended:remind:turn',
      'message.appended:remind:turn',
      'step.started:1',
      'message.appended:llm:1',
      'step.ended:1:done',
      'turn.ended:done',
    ]);
    expect(events.find((event) => event.type === 'turn.started')).toMatchObject({ turnId: 0, promptId: 'p_second' });
    expect(seen).toEqual([['survivor', 'early reminder', 'late reminder']]);
    await loop.close();
  });

  it('commits inputs one by one so aborting during the second append keeps the first in history and restores the rest', async () => {
    const secondEntered = deferred();
    const releaseSecond = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async (event) => {
          if (event.item.kind === 'remind' && extractText(event.item.message) === 'remind 1') {
            secondEntered.resolve();
            await releaseSecond.promise;
          }
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.remind(createUserMessage('remind 1'), createUserMessage('remind 2'));
    loop.submit(createUserMessage('keep me', { promptId: 'p_keep' }));
    await secondEntered.promise;

    loop.abort('abort mid-input');
    releaseSecond.resolve();
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'turn.ended:aborted',
    ]);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual(['keep me']);
    expect(loop.state.inbox.normal).toEqual([]);
    expect(loop.state.inbox.remind.map((message) => extractText(message))).toEqual(['remind 1', 'remind 2']);
    expect(loop.state.held).toBe(true);
    expect(loop.state.nextTurnId).toBe(1);
    await loop.close();
  });

  it('cancels an announced in-flight append without retracting the turn or restoring the cancelled prompt', async () => {
    const appendEntered = deferred();
    const appendRelease = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async (event) => {
          if (event.item.kind !== 'normal') return;
          appendEntered.resolve();
          await appendRelease.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.submit(createUserMessage('cancel active', { promptId: 'p_active', origin: { kind: 'user' } }));
    await appendEntered.promise;
    loop.abort();
    appendRelease.resolve();
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'prompt.canceled:p_active:none',
      'turn.ended:aborted',
    ]);
    expect(loop.state.messages).toEqual([]);
    expect(loop.state.inbox.normal).toEqual([]);
    expect(loop.state.nextTurnId).toBe(1);
    await loop.close();
  });

  it('counts only output steps for createMaxStepsHook', async () => {
    const call: ToolCall = { type: 'function', id: 'call_loop', name: 'work', arguments: '{}' };
    const registry = createLoopHookRegistry();
    registry.addLoopHook(createMaxStepsHook(() => 2));
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'work',
      description: 'work',
      parameters: { type: 'object' },
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    }]);
    const outputSteps: number[] = [];
    const loop = createLoop({
      requester: fullRequester(() => done('', { toolCalls: [call] })),
      executor: tools,
      hook: {
        ...registry.hook,
        'step.continuing': (event) => {
          outputSteps.push(event.step);
          return registry.hook['step.continuing']?.(event, new AbortController().signal) as never;
        },
      },
    });

    loop.remind(createUserMessage('extra input 1'), createUserMessage('extra input 2'));
    const outcome = await loop.runTurn(createUserMessage('max steps check'));

    expect(outputSteps).toEqual([1, 2]);
    expect(outcome).toEqual({ type: 'failed', error: createMaxStepsExceededError(2) });
    await loop.close();
  });

  it('resolves continue turns from history in turn.started and turn.ended envelopes', async () => {
    const lastUser = createUserMessage('previous question', { promptId: 'q_prev', origin: { kind: 'user' } });
    const loop = createLoop({
      requester: fullRequester(() => done('continued reply')),
      executor: new ToolExecutor([]),
      input: { messages: [lastUser], nextTurnId: 5 },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    loop.continue({ force: true });
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:continue',
      'step.started:1',
      'message.appended:llm:1',
      'step.ended:1:done',
      'turn.ended:done',
    ]);
    const started = events.find((event): event is Extract<LoopEmitted, { type: 'turn.started' }> => event.type === 'turn.started')!;
    expect(started).toMatchObject({
      turnId: 5,
      trigger: 'continue',
      message: lastUser,
      promptId: 'q_prev',
      promptIds: ['q_prev'],
      origin: { kind: 'user' },
    });
    expect(events.find((event) => event.type === 'turn.ended')).toMatchObject({
      turnId: 5,
      promptId: 'q_prev',
      promptIds: ['q_prev'],
      origin: { kind: 'user' },
    });
    await loop.close();
  });

  it('restores an unconsumed trigger interrupted before its append and does not lose it', async () => {
    const appendEntered = deferred();
    const neverRelease = deferred();
    const first = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async (event) => {
          if (event.item.kind !== 'normal') return;
          appendEntered.resolve();
          await neverRelease.promise;
        },
      },
    });
    const records: LoopEmitted[] = [];
    first.subscribe((event) => records.push(event));
    const trigger = createUserMessage('crash before append', { promptId: 'p_crash_1', origin: { kind: 'user' } });
    first.submit(trigger);
    await appendEntered.promise;

    const crashed = fold(records);
    expect(crashed.unfinished).toMatchObject({
      turnId: 0,
      step: 0,
      stepUnfinished: false,
      appended: false,
      message: trigger,
    });
    void first.close();

    const seen: string[][] = [];
    const recovered = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('recovered');
      }),
      executor: new ToolExecutor([]),
      input: { messages: crashed.messages, nextTurnId: crashed.nextTurnId, unfinished: crashed.unfinished },
    });
    const recoveryEvents: LoopEmitted[] = [];
    recovered.subscribe((event) => recoveryEvents.push(event));

    recovered.start();
    await recovered.waitForIdle();

    expect(labels(recoveryEvents)).toEqual([
      'turn.ended:aborted',
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'message.appended:llm:1',
      'step.ended:1:done',
      'turn.ended:done',
    ]);
    expect(recoveryEvents[0]).toMatchObject({
      type: 'turn.ended',
      turnId: 0,
      promptId: 'p_crash_1',
      promptIds: ['p_crash_1'],
      continuation: 'turn',
    });
    expect(seen).toEqual([['crash before append']]);
    expect(recovered.state.messages.filter((message) => message.role === 'user')).toHaveLength(1);
    await recovered.close();
  });

  it('resumes after a crash during a later append without duplicating the already-appended trigger', async () => {
    const remindEntered = deferred();
    const neverRelease = deferred();
    const first = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async (event) => {
          if (event.item.kind === 'normal') {
            return { message: { ...event.item.message, content: [{ type: 'text' as const, text: 'rewritten trigger' }] } };
          }
          remindEntered.resolve();
          await neverRelease.promise;
        },
      },
    });
    const records: LoopEmitted[] = [];
    first.subscribe((event) => records.push(event));
    first.remind(createUserMessage('pending reminder'));
    first.submit(createUserMessage('raw trigger', { promptId: 'p_crash_2', origin: { kind: 'user' } }));
    await remindEntered.promise;

    const crashed = fold(records);
    expect(crashed.messages.map((message) => extractText(message))).toEqual(['rewritten trigger']);
    expect(crashed.unfinished).toMatchObject({
      turnId: 0,
      step: 0,
      stepUnfinished: false,
      appended: true,
    });
    expect(crashed.unfinished?.message).toBeUndefined();
    void first.close();

    const seen: string[][] = [];
    const recovered = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('resumed reply');
      }),
      executor: new ToolExecutor([]),
      input: { messages: crashed.messages, nextTurnId: crashed.nextTurnId, unfinished: crashed.unfinished },
    });
    const recoveryEvents: LoopEmitted[] = [];
    recovered.subscribe((event) => recoveryEvents.push(event));

    recovered.resume();
    await recovered.waitForIdle();

    expect(labels(recoveryEvents)).toEqual([
      'turn.resumed:0',
      'step.started:1',
      'message.appended:llm:1',
      'step.ended:1:done',
      'turn.ended:done',
    ]);
    const resumed = recoveryEvents.find((event): event is Extract<LoopEmitted, { type: 'turn.resumed' }> => event.type === 'turn.resumed')!;
    expect(resumed).toMatchObject({
      turnId: 0,
      step: 0,
      trigger: 'normal',
      promptId: 'p_crash_2',
      promptIds: ['p_crash_2'],
      origin: { kind: 'user' },
    });
    expect(extractText(resumed.message!)).toBe('rewritten trigger');
    expect(recoveryEvents.find((event) => event.type === 'turn.ended')).toMatchObject({
      turnId: 0,
      promptId: 'p_crash_2',
      promptIds: ['p_crash_2'],
      origin: { kind: 'user' },
    });
    expect(seen).toEqual([['rewritten trigger']]);
    expect(recovered.state.messages.map((message) => extractText(message))).toEqual(['rewritten trigger', 'resumed reply']);
    await recovered.close();
  });

  it('commits parked reminders at turn level after the aborted step when aborted during an in-flight request', async () => {
    const requesting = deferred();
    const loop = createLoop({
      requester: fullRequester((_request, control) => {
        requesting.resolve();
        return new Promise((resolve) => {
          control.signal.addEventListener('abort', () => {
            resolve({ type: 'aborted', message: null, reason: control.signal.reason });
          }, { once: true });
        });
      }),
      executor: new ToolExecutor([]),
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const running = loop.runTurn(createUserMessage('cancel in request', { promptId: 'p_close_1' }));
    await requesting.promise;
    loop.remind(createUserMessage('closing reminder'));
    loop.abort('user stop');

    await expect(running).resolves.toEqual({ type: 'aborted', reason: 'user stop' });
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'step.ended:1:aborted',
      'message.appended:remind:turn',
      'turn.ended:aborted',
    ]);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual([
      'cancel in request',
      'closing reminder',
    ]);
    expect(events.at(-1)?.type).toBe('turn.ended');
    await loop.close();
  });

  it('commits parked reminders at turn level after the aborted step when cancelled during tool execution', async () => {
    const call: ToolCall = { type: 'function', id: 'call_slow', name: 'slow', arguments: '{}' };
    const toolStarted = deferred();
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'slow',
      description: 'slow',
      parameters: { type: 'object' },
      execute: (context) => {
        toolStarted.resolve();
        return new Promise((resolve) => {
          context.signal.addEventListener('abort', () => {
            resolve({ content: [{ type: 'text', text: 'stopped' }] });
          }, { once: true });
        });
      },
    }]);
    const loop = createLoop({
      requester: fullRequester(() => done('', { toolCalls: [call] })),
      executor: tools,
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const running = loop.runTurn(createUserMessage('run slow tool', { promptId: 'p_close_tool' }));
    await toolStarted.promise;
    loop.remind(createUserMessage('interruption reminder'));
    loop.abort('cancel tool');

    await expect(running).resolves.toEqual({ type: 'aborted', reason: 'cancel tool' });
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'message.appended:llm:1',
      'message.appended:tool:1',
      'step.ended:1:aborted',
      'message.appended:remind:turn',
      'turn.ended:aborted',
    ]);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual([
      'run slow tool',
      '',
      'stopped',
      'interruption reminder',
    ]);
    await loop.close();
  });

  it('preserves ownerEnding reminders exactly once when a repeated abort forces close before ownerEnding', async () => {
    const requesting = deferred();
    const stoppingEntered = deferred();
    const neverReleaseStopping = deferred();
    const loop = createLoop({
      requester: fullRequester((_request, control) => {
        requesting.resolve();
        return new Promise((resolve) => {
          control.signal.addEventListener('abort', () => {
            resolve({ type: 'aborted', message: null, reason: control.signal.reason });
          }, { once: true });
        });
      }),
      executor: new ToolExecutor([]),
      hook: {
        'step.stopping': async (event) => {
          if (event.draft.type !== 'aborted') return undefined;
          stoppingEntered.resolve();
          await neverReleaseStopping.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const running = loop.runTurn(createUserMessage('force close me', { promptId: 'p_force' }));
    await requesting.promise;
    loop.remind(createUserMessage('interruption on repeated cancel'));
    loop.abort('first cancel');
    await stoppingEntered.promise;
    loop.abort('second cancel');

    await expect(running).resolves.toEqual({ type: 'aborted', reason: 'first cancel' });
    await loop.waitForIdle();
    neverReleaseStopping.resolve();
    await Promise.resolve();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'step.ended:1:aborted',
      'message.appended:remind:turn',
      'turn.ended:aborted',
    ]);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual([
      'force close me',
      'interruption on repeated cancel',
    ]);
    expect(events.filter((event) => event.type === 'message.appended' && event.source === 'remind')).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('turn.ended');
    await loop.close();
  });

  it('commits parked reminders exactly once when loop.close force-closes a hung turn', async () => {
    const loop = createLoop({
      requester: fullRequester(() => new Promise(() => {})),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => undefined,
        'step.starting': () => undefined,
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const running = loop.runTurn(createUserMessage('hung request', { promptId: 'p_hung_close' }));
    await loop.wait('step.started');
    loop.remind(createUserMessage('reminder before close'));
    const closing = loop.close();

    await expect(running).resolves.toMatchObject({ type: 'aborted' });
    await closing;

    expect(events.filter((event) => event.type === 'message.appended' && event.source === 'remind')).toHaveLength(1);
    const reminderAppend = events.find((event): event is Extract<LoopEmitted, { type: 'message.appended' }> => event.type === 'message.appended' && event.source === 'remind')!;
    expect(extractText(reminderAppend.message!)).toBe('reminder before close');
    expect(events.at(-1)?.type).toBe('turn.ended');
  });

  it('never carries blocked on turn.started even when turn.starting blocks', async () => {
    const cause = { by: 'guard', reason: 'blocked', message: 'not allowed' };
    let shouldBlock = true;
    const loop = createLoop({
      requester: fullRequester(() => done('ok')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => (shouldBlock ? { type: 'blocked' as const, cause } : undefined),
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    await loop.runTurn(createUserMessage('blocked prompt', { promptId: 'p_blocked' }));
    shouldBlock = false;
    await loop.runTurn(createUserMessage('allowed prompt', { promptId: 'p_allowed' }));

    const starts = events.filter((event): event is Extract<LoopEmitted, { type: 'turn.started' }> => event.type === 'turn.started');
    expect(starts).toHaveLength(2);
    expect(starts.every((event) => !('blocked' in event))).toBe(true);
    expect(starts[0]).not.toHaveProperty('message');
    expect(extractText(starts[1]!.message!)).toBe('allowed prompt');
    expect(events.find((event) => event.type === 'turn.ended')).toMatchObject({
      outcome: { type: 'blocked', at: 'turn.starting', cause },
    });
    await loop.close();
  });

  it('emits step.started before step.starting and keeps pre-request reminders, llm, and tool events inside the step', async () => {
    const call: ToolCall = { type: 'function', id: 'call_nested', name: 'work', arguments: '{}' };
    let requests = 0;
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'work',
      description: 'work',
      parameters: { type: 'object' },
      execute: async () => ({ content: [{ type: 'text', text: 'tool done' }] }),
    }]);
    const loop = createLoop({
      requester: fullRequester(() => {
        requests += 1;
        return requests === 1 ? done('', { toolCalls: [call] }) : done('finished');
      }),
      executor: tools,
      hook: {
        'step.starting': (event) => {
          if (event.step !== 1) return;
          loop.remind(createUserMessage('injected reminder 1'), createUserMessage('injected reminder 2'));
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const outcome = await loop.runTurn(createUserMessage('nested step check'));
    expect(outcome.type).toBe('done');

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'message.appended:remind:1',
      'message.appended:remind:1',
      'message.appended:llm:1',
      'message.appended:tool:1',
      'step.ended:1:continue',
      'step.started:2',
      'message.appended:llm:2',
      'step.ended:2:done',
      'turn.ended:done',
    ]);
    const scopedTypes = ['llm.started', 'llm.requested', 'llm.ended', 'tool.started', 'tool.ended'];
    const scoped = events.filter((event) => scopedTypes.includes(event.type));
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.every((event) => 'step' in event && (event.step === 1 || event.step === 2))).toBe(true);
    await loop.close();
  });

  it('closes the step when aborted during a pre-request append', async () => {
    const appendEntered = deferred();
    const releaseAppend = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('unreached')),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': (event) => {
          if (event.step === 1) loop.remind(createUserMessage('pending pre-request reminder'));
        },
        'message.appending': async (event) => {
          if (event.item.kind !== 'remind') return undefined;
          appendEntered.resolve();
          await releaseAppend.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const running = loop.runTurn(createUserMessage('abort nested input'));
    await appendEntered.promise;
    loop.abort('stop nested input');
    releaseAppend.resolve();

    await expect(running).resolves.toEqual({ type: 'aborted', reason: 'stop nested input' });
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'step.ended:1:aborted',
      'turn.ended:aborted',
    ]);
    await loop.close();
  });

  it('restores unfinished to the step after a pre-request append and resumes without reusing step numbers', async () => {
    const requesting = deferred();
    const neverResolve = deferred<never>();
    const first = createLoop({
      requester: fullRequester(() => {
        requesting.resolve();
        return neverResolve.promise;
      }),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': (event) => {
          if (event.step === 1) first.remind(createUserMessage('persisted pre-request reminder'));
        },
      },
    });
    const records: LoopEmitted[] = [];
    first.subscribe((event) => records.push(event));
    first.submit(createUserMessage('question before crash', { promptId: 'p_nested_crash_1', origin: { kind: 'user' } }));
    await requesting.promise;

    const crashed = fold(records);
    expect(crashed.unfinished).toMatchObject({
      turnId: 0,
      step: 1,
      stepUnfinished: true,
      appended: true,
    });
    void first.close();

    const seen: string[][] = [];
    const recovered = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('resumed after request crash');
      }),
      executor: new ToolExecutor([]),
      input: { messages: crashed.messages, nextTurnId: crashed.nextTurnId, unfinished: crashed.unfinished },
    });
    const recoveryEvents: LoopEmitted[] = [];
    recovered.subscribe((event) => recoveryEvents.push(event));

    recovered.resume();
    await recovered.waitForIdle();

    expect(labels(recoveryEvents)).toEqual([
      'step.ended:1:continue',
      'turn.resumed:1',
      'step.started:2',
      'message.appended:llm:2',
      'step.ended:2:done',
      'turn.ended:done',
    ]);
    expect(seen).toEqual([['question before crash', 'persisted pre-request reminder']]);
    await recovered.close();
  });

  it('closes the step and resumes when a crash happens during a pre-request append', async () => {
    const appendEntered = deferred();
    const neverAppend = deferred();
    const first = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': (event) => {
          if (event.step === 1) first.remind(createUserMessage('uncommitted pre-request reminder'));
        },
        'message.appending': async (event) => {
          if (event.item.kind !== 'remind') return undefined;
          appendEntered.resolve();
          await neverAppend.promise;
          return undefined;
        },
      },
    });
    const records: LoopEmitted[] = [];
    first.subscribe((event) => records.push(event));
    first.submit(createUserMessage('trigger before nested crash', { promptId: 'p_nested_crash_2', origin: { kind: 'user' } }));
    await appendEntered.promise;

    const crashed = fold(records);
    expect(crashed.unfinished).toMatchObject({
      turnId: 0,
      step: 1,
      stepUnfinished: true,
      appended: true,
    });
    expect(crashed.messages.map((message) => extractText(message))).toEqual(['trigger before nested crash']);
    void first.close();

    const seen: string[][] = [];
    const recovered = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('resumed after nested input crash');
      }),
      executor: new ToolExecutor([]),
      input: { messages: crashed.messages, nextTurnId: crashed.nextTurnId, unfinished: crashed.unfinished },
    });
    const recoveryEvents: LoopEmitted[] = [];
    recovered.subscribe((event) => recoveryEvents.push(event));

    recovered.resume();
    await recovered.waitForIdle();

    expect(labels(recoveryEvents)).toEqual([
      'step.ended:1:continue',
      'turn.resumed:1',
      'step.started:2',
      'message.appended:llm:2',
      'step.ended:2:done',
      'turn.ended:done',
    ]);
    expect(seen).toEqual([['trigger before nested crash']]);
    expect(recovered.state.messages.filter((message) => message.role === 'user')).toHaveLength(1);
    await recovered.close();
  });
});

describe('single input cursor', () => {
  it('returns an in-flight step input and the inputs queued behind it to the inbox once when the turn aborts', async () => {
    const appendEntered = deferred();
    const releaseAppend = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('unreached')),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': (event) => {
          if (event.step === 1) loop.remind(createUserMessage('in-flight reminder'), createUserMessage('queued reminder'));
        },
        'message.appending': async (event) => {
          if (event.item.kind !== 'remind' || extractText(event.item.message) !== 'in-flight reminder') return undefined;
          appendEntered.resolve();
          await releaseAppend.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    const running = loop.runTurn(createUserMessage('question'));
    await appendEntered.promise;
    loop.abort('stop during append');
    releaseAppend.resolve();

    await expect(running).resolves.toEqual({ type: 'aborted', reason: 'stop during append' });
    await loop.waitForIdle();

    expect(labels(events)).toEqual([
      'turn.started:normal',
      'message.appended:normal:turn',
      'step.started:1',
      'step.ended:1:aborted',
      'turn.ended:aborted',
    ]);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual(['question']);
    expect(loop.state.inbox.remind.map((message) => extractText(message))).toEqual([
      'in-flight reminder',
      'queued reminder',
    ]);
    await loop.close();
  });
});

describe('requester and profile snapshot frozen at construction', () => {
  it('uses the requester and profile captured when the turn is constructed even when both change on prompt.submitted', async () => {
    const seenA: (string | undefined)[] = [];
    const seenB: number[] = [];
    const baseA = fullRequester((request) => {
      seenA.push(request.profile?.systemPrompt);
      return done('reply from A');
    });
    const baseB = fullRequester(() => {
      seenB.push(1);
      return done('reply from B');
    });
    const loop = createLoop({
      requester: baseA,
      executor: new ToolExecutor([]),
      input: { profile: { systemPrompt: 'initial sys' } },
    });
    let swapped = false;
    loop.subscribe((event) => {
      if (event.type !== 'prompt.submitted' || swapped) return;
      swapped = true;
      loop.setRequester(baseB);
      loop.setSystemPrompt('changed sys');
    });

    const outcome = await loop.runTurn(createUserMessage('snapshot check'));
    expect(outcome.type).toBe('done');
    expect(swapped).toBe(true);
    expect(seenA).toEqual(['initial sys']);
    expect(seenB).toEqual([]);
    await loop.close();
  });

  it('lets a failed step go on with another requester in the same turn once that is applied', async () => {
    const asked: string[] = [];
    const events: LoopEmitted[] = [];
    const failing = fullRequester(() => {
      asked.push('A');
      return { type: 'failed', error: { kind: 'connection', message: 'gone', retryable: false } };
    });
    const working = fullRequester(() => {
      asked.push('B');
      return done('reply from B');
    });
    let apply = false;
    const loop = createLoop({
      requester: failing,
      executor: new ToolExecutor([]),
      hook: {
        'step.stopping': ({ draft }) => {
          if (draft.type !== 'failed' || asked.length > 2) return undefined;
          loop.setRequester(working);
          if (apply) loop.applyRequesterToTurn();
          apply = true;
          return { type: 'continue', cause: { reason: 'another requester' } };
        },
      },
    });
    loop.subscribe((event) => events.push(event));
    loop.applyRequesterToTurn();
    const outcome = await loop.runTurn(createUserMessage('question'));
    expect(outcome.type).toBe('done');
    expect(asked).toEqual(['A', 'A', 'B']);
    expect(events.filter((event) => event.type === 'turn.started' || event.type === 'turn.ended')).toHaveLength(2);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual(['question', 'reply from B']);
    await loop.close();
  });
});

describe('announced pre-append cancellation', () => {
  it.each([
    { kind: 'normal' as const, origin: { kind: 'user' as const }, canceled: true, notifyRestored: 0 },
    { kind: 'notify' as const, origin: { kind: 'task' as const }, canceled: false, notifyRestored: 1 },
  ])('handles uncommitted $kind input on user cancel (canceled=$canceled)', async ({ kind, origin, canceled, notifyRestored }) => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async () => {
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      const message = createUserMessage(`${kind} input`, { promptId: `p_${kind}`, origin });
      if (kind === 'normal') loop.submit(message);
      else loop.notify(message);
      await entered.promise;
      loop.abort();
      release.resolve();
      await loop.waitForIdle();

      expect(events.filter((event) => event.type === 'turn.started')).toMatchObject([{ turnId: 0, trigger: kind }]);
      expect(events.filter((event) => event.type === 'prompt.canceled')).toEqual(
        canceled ? [{ type: 'prompt.canceled', promptId: `p_${kind}`, canceled: true }] : [],
      );
      expect(events.filter((event) => event.type === 'turn.ended')).toMatchObject([{ turnId: 0, outcome: { type: 'aborted' } }]);
      expect(loop.state.inbox.normal).toEqual([]);
      expect(loop.state.inbox.notify.map((item) => item.attributes?.promptId)).toHaveLength(notifyRestored);
    } finally {
      release.resolve();
      await loop.close();
    }
  });
});

describe('continue turn crash recovery', () => {
  it('keeps the announced continue envelope payload without recording the historical prompt as an unconsumed trigger', async () => {
    const entered = deferred();
    const release = deferred();
    let turn = 0;
    const loop = createLoop({
      requester: fullRequester(() => done(`reply ${turn}`)),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': async (event) => {
          if (event.turnId !== 1) return;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      await loop.runTurn(createUserMessage('original question', { promptId: 'p_orig', origin: { kind: 'user' } }));
      turn = 1;
      loop.continue({ force: true });
      await entered.promise;

      const started = events.findLast((event) => event.type === 'turn.started');
      expect(started).toMatchObject({
        turnId: 1,
        trigger: 'continue',
        promptId: 'p_orig',
        promptIds: ['p_orig'],
        origin: { kind: 'user' },
      });
      expect(extractText(started!.message!)).toBe('original question');

      const folded = fold(events);
      expect(folded.unfinished).toMatchObject({ turnId: 1, trigger: 'continue' });
      expect(folded.unfinished?.message).toBeUndefined();

      const recovered = createLoop({
        requester: fullRequester(() => done('recovered')),
        executor: new ToolExecutor([]),
        input: { messages: folded.messages, nextTurnId: folded.nextTurnId, unfinished: folded.unfinished },
      });
      try {
        expect(recovered.state.inbox.normal).toEqual([]);
        expect(recovered.state.inbox.notify).toEqual([]);
      } finally {
        await recovered.close();
      }
    } finally {
      release.resolve();
      await loop.close();
    }
  });
});

describe('step facts and settlement envelopes', () => {
  it('emits slimmed Loop llm.ended in LoopRecord without message or headers echoes', async () => {
    const usage = { ...emptyUsage(), inputOther: 10, output: 5 };
    let calls = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        calls += 1;
        if (calls === 1) {
          return {
            type: 'done',
            message: createAssistantMessage([{ type: 'text', text: 'hello' }], [], {
              usage,
              headers: { 'x-secret': 'omit-me' },
              finish: { finishReason: 'completed', rawFinishReason: 'stop' },
              messageId: 'msg-1',
            }),
            usage,
            requestId: 'req-done',
            headers: { 'x-secret': 'omit-me' },
            finish: { finishReason: 'completed', rawFinishReason: 'stop' },
            messageId: 'msg-1',
          };
        }
        return {
          type: 'failed',
          error: { kind: 'provider', message: 'boom', retryable: false },
          requestId: 'req-failed',
          message: createAssistantMessage([{ type: 'text', text: 'partial' }], [], { usage }),
          headers: { 'x-secret': 'omit-me' },
        };
      }),
      executor: new ToolExecutor([]),
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      await loop.runTurn(createUserMessage('done step'));
      await expect(loop.runTurn(createUserMessage('failed step'))).resolves.toMatchObject({ type: 'failed' });
      const ended = events.filter((event) => event.type === 'llm.ended');
      expect(ended[0]?.outcome).toMatchObject({
        type: 'done',
        usage: { inputOther: 10, output: 5 },
        requestId: 'req-done',
        finish: { finishReason: 'completed' },
        messageId: 'msg-1',
      });
      expect(ended[1]?.outcome).toMatchObject({
        type: 'failed',
        error: { kind: 'provider', message: 'boom' },
        requestId: 'req-failed',
      });
      for (const event of ended) {
        expect(event.outcome).not.toHaveProperty('message');
        expect(event.outcome).not.toHaveProperty('headers');
        const record = toLoopRecord(event);
        expect(record).toBeDefined();
        expect(record).not.toHaveProperty('message');
        expect(JSON.stringify(record)).not.toContain('omit-me');
      }
    } finally {
      await loop.close();
    }
  });

  it('passes step llm settlement and model-ordered RawToolOutcome tools to step hooks', async () => {
    const releaseSlow = deferred();
    const calls: ToolCall[] = [
      { type: 'function', id: 'c_slow', name: 'slow', arguments: '{}' },
      { type: 'function', id: 'c_fast', name: 'fast', arguments: '{}' },
      { type: 'function', id: 'c_syn', name: 'syn', arguments: '{}' },
    ];
    const tools = new ToolExecutor<LoopToolContext>([
      {
        name: 'slow',
        description: 'slow',
        parameters: { type: 'object' },
        execute: async (ctx) => {
          await releaseSlow.promise;
          ctx.set({ isError: true });
          return { content: [{ type: 'text', text: 'slow soft error' }] };
        },
      },
      {
        name: 'fast',
        description: 'fast',
        parameters: { type: 'object' },
        execute: async () => ({ content: [{ type: 'text', text: 'fast ok' }] }),
      },
      {
        name: 'syn',
        description: 'syn',
        parameters: { type: 'object' },
        prepare: () => ({ type: 'synthetic', prepared: undefined, result: { content: [{ type: 'text', text: 'syn ok' }] } }),
      },
    ]);
    const seen: { point: string; llm: unknown; toolIds: string[]; outcomes: unknown[] }[] = [];
    let requests = 0;
    const loop = createLoop({
      requester: fullRequester(() => (++requests === 1
        ? done('', { toolCalls: calls, requestId: 'req-step', finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' } })
        : done('done'))),
      executor: tools,
      hook: {
        'step.stopping': (event) => {
          if (event.step !== 1) return undefined;
          seen.push({
            point: 'step.stopping',
            llm: event.llm,
            toolIds: event.tools.map((tool) => tool.toolCall.id),
            outcomes: event.tools.map((tool) => tool.outcome),
          });
          queueMicrotask(() => releaseSlow.resolve());
          return undefined;
        },
        'step.continuing': (event) => {
          seen.push({
            point: 'step.continuing',
            llm: event.llm,
            toolIds: event.tools.map((tool) => tool.toolCall.id),
            outcomes: event.tools.map((tool) => tool.outcome),
          });
          return undefined;
        },
      },
    });
    try {
      const running = loop.runTurn(createUserMessage('parallel tools'));
      setTimeout(() => releaseSlow.resolve(), 20);
      await running;
      expect(seen.length).toBeGreaterThanOrEqual(2);
      for (const entry of seen) {
        expect(entry.llm).toMatchObject({ type: 'done', requestId: 'req-step', finish: { finishReason: 'tool_calls' } });
        expect(entry.toolIds).toEqual(['c_slow', 'c_fast', 'c_syn']);
        expect(entry.outcomes[0]).toMatchObject({ type: 'succeeded', output: 'slow soft error', isError: true });
        expect(entry.outcomes[1]).toMatchObject({ type: 'succeeded', output: 'fast ok', synthetic: false });
        expect(entry.outcomes[2]).toMatchObject({ type: 'succeeded', output: 'syn ok', synthetic: true });
      }
    } finally {
      releaseSlow.resolve();
      await loop.close();
    }
  });
});

describe('starting-window targeted cancel and non-user notify preservation', () => {
  it('cancelStarting withdraws an unannounced notify head with any reason and retracts without re-queueing', async () => {
    const entered = deferred();
    const release = deferred();
    let requests = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        requests += 1;
        return done('unexpected');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async () => {
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.notify(createUserMessage('task done', {
        promptId: 'n_task',
        origin: { kind: 'task' },
      }));
      await entered.promise;
      expect(loop.cancelStarting('n_task', 'Timed out')).toEqual({
        type: 'prompt.canceled',
        promptId: 'n_task',
        canceled: true,
        startingTurnId: 0,
      });
      release.resolve();
      await loop.waitForIdle();

      expect(labels(events)).toEqual(['prompt.canceled:n_task:0']);
      expect(loop.state.inbox.notify).toEqual([]);
      expect(loop.state.inbox.normal).toEqual([]);
      expect(loop.state.nextTurnId).toBe(0);
      expect(requests).toBe(0);
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it('user abort during an unannounced notify turn keeps the notification without prompt.canceled and delivers it on next wake', async () => {
    const entered = deferred();
    const release = deferred();
    const seen: string[][] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('ok');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async (event) => {
          if (event.trigger !== 'notify') return;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.notify(createUserMessage('task done', {
        promptId: 'n_task',
        origin: { kind: 'task' },
      }));
      await entered.promise;
      loop.abort();
      release.resolve();
      await loop.waitForIdle();

      expect(labels(events)).toEqual([]);
      expect(loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_task']);
      expect(loop.state.held).toBe(true);
      expect(seen).toEqual([]);

      loop.submit(createUserMessage('wake up', { promptId: 'p_wake' }));
      await loop.waitForIdle();
      expect(seen).toEqual([['wake up', 'task done']]);
      expect(loop.state.inbox.notify).toEqual([]);
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it('user abort during turn.starting still withdraws a normal skill_activation head instead of parking it in inbox.normal', async () => {
    const entered = deferred();
    const release = deferred();
    const seen: string[][] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('ok');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async (event) => {
          if (event.trigger !== 'normal') return;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.submit(createUserMessage('/review', {
        promptId: 's_slash',
        origin: { kind: 'skill_activation' },
      }));
      await entered.promise;
      loop.abort();
      release.resolve();
      await loop.waitForIdle();

      expect(labels(events)).toEqual(['prompt.canceled:s_slash:0']);
      expect(loop.state.inbox.normal).toEqual([]);
      expect(loop.state.inbox.notify).toEqual([]);
      expect(seen).toEqual([]);

      loop.submit(createUserMessage('next question', { promptId: 'p_next' }));
      await loop.waitForIdle();
      expect(seen).toEqual([['next question']]);
    } finally {
      release.resolve();
      await loop.close();
    }
  });
});
