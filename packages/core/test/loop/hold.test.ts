import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAssistantMessage, createUserMessage, extractText, type Message, type ToolCall } from '#/llm/message';
import type { LlmRunControl } from '#/llm/policy/policy';
import type { LlmRequest } from '#/llm/request';
import { contentsOf, mergeFields, requesterContents, type LlmDimension, type LlmRequestPart, type LlmRequester } from '#/llm/requester';
import type { LlmOutcome } from '#/llm/response';
import { emptyUsage } from '#/llm/usage';
import type { LoopToolContext, LoopToolExecutor } from '#/loop/create-loop';
import type { LoopEmitted } from '#/loop/contract/emitted';
import { createLoop, type FullLoopLlmRequester } from '#/loop/index';
import { ToolExecutor } from '#/tool/tool-executor';

type Fields = Readonly<Record<string, unknown>>;
type Generate = (request: LlmRequest, control: LlmRunControl) => LlmOutcome | Promise<LlmOutcome>;

function fullRequester(generate: Generate, filled: LlmRequestPart = {}): FullLoopLlmRequester {
  const complete = (rest: LlmRequestPart): LlmRequest =>
    mergeFields(filled as Fields, rest as Fields) as unknown as LlmRequest;
  return {
    [requesterContents]: filled,
    with: ((next: LlmRequestPart | LlmRequester<LlmDimension>) =>
      fullRequester(generate, mergeFields(filled as Fields, contentsOf(next) as Fields) as LlmRequestPart)) as FullLoopLlmRequester['with'],
    request: complete,
    generate: async (rest, control) => generate(complete(rest), control),
  };
}

function done(text: string): LlmOutcome {
  const usage = emptyUsage();
  return { type: 'done', message: createAssistantMessage([{ type: 'text', text }], [], { usage }), usage };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const executor: LoopToolExecutor = {
  execute: () => {
    throw new Error('unexpected tool call');
  },
};

const reminder = (text: string): Message => createUserMessage(`<system-reminder>${text}</system-reminder>`);

describe('loop holds and quiesceAndClose', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('grants quiescence on a held loop with only parked reminders without flushing them early', async () => {
    const seen: string[][] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('first reply');
      }),
      executor,
    });
    try {
      loop.remind(reminder('parked-note'));
      expect(loop.state.held).toBe(true);
      expect(loop.state.hasPendingWork).toBe(false);
      const hold = loop.tryAcquireHold('quiescence');
      expect(hold).toBeDefined();
      expect(loop.state.inbox.remind).toHaveLength(1);
      expect(loop.state.messages).toHaveLength(0);
      expect(loop.tryAcquireHold('quiescence')).toBeUndefined();
      expect(loop.tryAcquireHold('history')).toBeUndefined();

      hold!.dispose();
      expect(loop.state.messages).toHaveLength(0);
      loop.submit(createUserMessage('first question', { promptId: 'p1' }));
      await loop.waitForIdle();
      expect(seen).toEqual([['first question', '<system-reminder>parked-note</system-reminder>']]);
    } finally {
      await loop.close();
    }
  });

  it('flushes unheld reminders into history before granting quiescence and before idle', async () => {
    const loop = createLoop({ requester: fullRequester(() => done('ok')), executor });
    try {
      loop.start();
      loop.remind(reminder('direct-flush'));
      expect(loop.state.inbox.remind).toHaveLength(0);
      expect(loop.state.messages.map((message) => extractText(message))).toEqual([
        '<system-reminder>direct-flush</system-reminder>',
      ]);
      await loop.waitForIdle();

      const entered = deferred();
      const active = loop.runTurn(createUserMessage('hold turn'));
      const stop = loop.subscribe((event) => {
        if (event.type !== 'step.started') return;
        entered.resolve();
      });
      await entered.promise;
      loop.remind(reminder('during-turn'));
      expect(loop.state.inbox.remind).toHaveLength(1);
      expect(loop.tryAcquireHold('quiescence')).toBeUndefined();
      stop();
      await active;
      await loop.waitForIdle();
      expect(loop.state.inbox.remind).toHaveLength(0);
      expect(loop.state.messages.some((message) => extractText(message).includes('during-turn'))).toBe(true);

      let reentrantHold: ReturnType<typeof loop.tryAcquireHold>;
      const duringDispatch = loop.subscribe((event) => {
        if (event.type !== 'message.appended' || event.source !== 'remind' || event.message === undefined) return;
        if (!extractText(event.message).includes('seed-flush')) return;
        loop.remind(reminder('reentrant-flush'));
        reentrantHold = loop.tryAcquireHold('quiescence');
      });
      loop.remind(reminder('seed-flush'));
      duringDispatch();
      expect(reentrantHold!).toBeDefined();
      expect(loop.state.inbox.remind).toHaveLength(0);
      expect(loop.state.messages.some((message) => extractText(message).includes('reentrant-flush'))).toBe(true);
      reentrantHold!.dispose();
      await loop.waitForIdle();
    } finally {
      await loop.close();
    }
  });

  it('rejects quiescence for queued normal and unheld notify triggers while granting it for parked prompt-only notifications', async () => {
    const seen: string[] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(extractText(request.content.messages.at(-1)!));
        return done('reply');
      }),
      executor,
      input: { inbox: { normal: [createUserMessage('queued-normal', { promptId: 'p_normal' })] } },
    });
    try {
      await loop.waitForIdle();
      expect(loop.state.held).toBe(true);
      expect(loop.state.hasPendingWork).toBe(true);
      expect(loop.tryAcquireHold('quiescence')).toBeUndefined();
      loop.start();
      await loop.waitForIdle();
      expect(seen).toEqual(['queued-normal']);

      const gate = loop.acquireGate()!;
      loop.notify(createUserMessage('gated-notify', { promptId: 'n_gated' }));
      await loop.waitForIdle();
      expect(loop.state.held).toBe(false);
      expect(loop.state.inbox.notify).toHaveLength(1);
      expect(loop.tryAcquireHold('quiescence')).toBeUndefined();
      gate.dispose();
      await loop.waitForIdle();
      expect(seen).toEqual(['queued-normal', 'gated-notify']);

      loop.recordNotification(createUserMessage('parked-notify', { promptId: 'n_parked' }));
      await loop.waitForIdle();
      expect(loop.state.held).toBe(true);
      expect(loop.state.inbox.notify).toHaveLength(1);
      expect(loop.state.hasPendingWork).toBe(true);
      const parkedHold = loop.tryAcquireHold('quiescence');
      expect(parkedHold).toBeDefined();
      parkedHold!.dispose();
      expect(loop.state.held).toBe(true);
      expect(loop.state.inbox.notify).toHaveLength(1);
      expect(seen).toEqual(['queued-normal', 'gated-notify']);

      loop.notify(createUserMessage('wake-notify', { promptId: 'n_wake' }));
      await loop.waitForIdle();
      expect(seen).toEqual(['queued-normal', 'gated-notify', 'wake-notify']);
      expect(loop.state.hasPendingWork).toBe(false);
    } finally {
      await loop.close();
    }
  });

  it('grants quiescence after aborting a turn with a parked background task completion and delivers it on the next prompt', async () => {
    const seen: string[][] = [];
    const bgStarted = deferred();
    const bgDone = deferred();
    const turn2Requesting = deferred();
    const asyncEnded = deferred();
    let requestIndex = 0;
    const call: ToolCall = { type: 'function', id: 'call_bg', name: 'bg', arguments: '{}' };
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'bg',
      description: 'background work',
      parameters: { type: 'object' },
      execute: async () => {
        bgStarted.resolve();
        await bgDone.promise;
        return { content: [{ type: 'text', text: 'bg finished' }] };
      },
    }]);
    const loop = createLoop({
      requester: fullRequester((request, control) => {
        requestIndex += 1;
        seen.push(request.content.messages.map((message) => extractText(message)));
        if (requestIndex === 1) {
          const usage = emptyUsage();
          return { type: 'done', message: createAssistantMessage([], [call], { usage }), usage };
        }
        if (requestIndex === 2) return done('first reply');
        if (requestIndex === 3) {
          turn2Requesting.resolve();
          return new Promise<LlmOutcome>((resolve) => {
            control.signal.addEventListener('abort', () => {
              resolve({ type: 'aborted', message: null, reason: control.signal.reason });
            }, { once: true });
          });
        }
        return done('after parked completion');
      }),
      executor: tools,
    });
    loop.subscribe((event) => {
      if (event.type === 'tool.async_ended') asyncEnded.resolve();
    });
    try {
      const first = loop.runTurn(createUserMessage('start background task', { promptId: 'p_first' }));
      await bgStarted.promise;
      loop.detachTool('call_bg');
      expect((await first).type).toBe('done');

      loop.submit(createUserMessage('cancel me', { promptId: 'p_second' }));
      await turn2Requesting.promise;
      bgDone.resolve();
      await asyncEnded.promise;

      loop.abort();
      await loop.waitForIdle();
      expect(loop.state.status).toBe('idle');
      expect(loop.state.held).toBe(true);
      expect(loop.state.inbox.normal).toHaveLength(0);
      expect(loop.state.inbox.notify).toHaveLength(1);

      const quiescence = loop.tryAcquireHold('quiescence');
      expect(quiescence).toBeDefined();
      await loop.reset(async () => ({ messages: [...loop.state.messages] }));
      quiescence!.dispose();
      await loop.waitForIdle();
      expect(loop.state.held).toBe(true);
      expect(loop.state.inbox.notify).toHaveLength(1);
      expect(seen).toHaveLength(3);

      loop.submit(createUserMessage('next question', { promptId: 'p_third' }));
      await loop.waitForIdle();
      expect(loop.state.inbox.notify).toHaveLength(0);
      expect(seen).toHaveLength(4);
      expect(seen[3]?.at(-2)).toBe('next question');
      expect(seen[3]?.at(-1)).toContain('bg finished');
    } finally {
      bgDone.resolve();
      await loop.close();
    }
  });

  it('preserves a preexisting intake hold when releasing a history hold with a parked prompt-only notification', async () => {
    const seen: string[] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(extractText(request.content.messages.at(-1)!));
        return done('reply');
      }),
      executor,
    });
    try {
      loop.recordNotification(createUserMessage('restored task completion', { promptId: 'n_restored' }));
      await loop.waitForIdle();
      expect(loop.state.held).toBe(true);
      expect(loop.state.hasPendingWork).toBe(true);

      const historyHold = loop.tryAcquireHold('history');
      expect(historyHold).toBeDefined();
      historyHold!.dispose();
      await loop.waitForIdle();

      expect(loop.state.held).toBe(true);
      expect(seen).toEqual([]);
      expect(loop.state.inbox.notify).toHaveLength(1);
    } finally {
      await loop.close();
    }
  });

  it('suppresses scheduling across gate release while a hold is active and drains normal before notify', async () => {
    const requests: { readonly last: string; readonly count: number }[] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        requests.push({
          last: extractText(request.content.messages.at(-1)!),
          count: request.content.messages.length,
        });
        return done('reply');
      }),
      executor,
    });
    try {
      const gate = loop.acquireGate()!;
      const hold = loop.tryAcquireHold('quiescence');
      expect(hold).toBeDefined();
      loop.submit(createUserMessage('first normal', { promptId: 'p1' }));
      loop.submit(createUserMessage('second normal', { promptId: 'p2' }));
      loop.notify(createUserMessage('parked notify', { promptId: 'n1' }));
      loop.start();
      gate.dispose();
      await loop.waitForIdle();
      expect(requests).toHaveLength(0);
      expect(loop.state.status).toBe('idle');
      expect(loop.state.hasPendingWork).toBe(true);
      expect(loop.tryAcquireHold('quiescence')).toBeUndefined();

      hold!.dispose();
      await loop.waitForIdle();
      expect(requests).toEqual([
        { last: 'first normal', count: 1 },
        { last: 'parked notify', count: 4 },
      ]);
      const ended: number[] = [];
      loop.subscribe((event) => {
        if (event.type === 'turn.ended') ended.push(event.turnId);
      });
      expect(loop.state.nextTurnId).toBe(3);
      expect(ended).toEqual([]);
    } finally {
      await loop.close();
    }
  });

  it('lets an active turn finish and runs queued turns under a history hold while keeping holds mutually exclusive', async () => {
    const entered = deferred();
    const release = deferred();
    const seen: string[] = [];
    const loop = createLoop({
      requester: fullRequester(async (request) => {
        seen.push(extractText(request.content.messages.at(-1)!));
        entered.resolve();
        await release.promise;
        return done('done');
      }),
      executor,
    });
    try {
      loop.submit(createUserMessage('active', { promptId: 'p1' }));
      await entered.promise;
      expect(loop.tryAcquireHold('quiescence')).toBeUndefined();
      const snapshot = loop.tryAcquireHold('history');
      expect(snapshot).toBeDefined();
      expect(loop.tryAcquireHold('history')).toBeUndefined();
      loop.submit(createUserMessage('queued behind snapshot', { promptId: 'p2' }));
      release.resolve();
      await loop.waitForIdle();
      expect(seen).toEqual(['active', 'queued behind snapshot']);
      expect(loop.state.status).toBe('idle');
      expect(loop.state.hasPendingWork).toBe(false);
      expect(loop.tryAcquireHold('quiescence')).toBeUndefined();
      expect(loop.tryAcquireHold('history')).toBeUndefined();

      snapshot!.dispose();
      const quiescence = loop.tryAcquireHold('quiescence');
      expect(quiescence).toBeDefined();
      quiescence!.dispose();
    } finally {
      await loop.close();
    }
  });

  it('quiesceAndClose cancels queued and starting-window work and flushes parked reminders', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor,
      hook: {
        'turn.starting': () => new Promise(() => {}),
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    loop.remind(reminder('close-note'));
    loop.submit(createUserMessage('starting prompt', { promptId: 'p_start' }));
    loop.submit(createUserMessage('queued prompt', { promptId: 'p_queued' }));
    loop.notify(createUserMessage('queued notify', { promptId: 'n_queued' }));
    expect(loop.state.status).toBe('running');

    await loop.quiesceAndClose({ reason: 'removed', timeoutMs: 1_000 });
    const canceled = events.filter((event): event is Extract<LoopEmitted, { type: 'prompt.canceled' }> => event.type === 'prompt.canceled');
    expect(canceled).toEqual([
      { type: 'prompt.canceled', promptId: 'p_start', canceled: true, startingTurnId: 0 },
      { type: 'prompt.canceled', promptId: 'p_queued', canceled: true },
      { type: 'prompt.canceled', promptId: 'n_queued', canceled: true },
    ]);
    expect(events.some((event) => event.type === 'turn.ended')).toBe(false);
    expect(loop.state.nextTurnId).toBe(0);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual([
      '<system-reminder>close-note</system-reminder>',
    ]);
    expect(loop.state.inbox.normal).toHaveLength(0);
    expect(loop.state.inbox.notify).toHaveLength(0);
    expect(loop.submit(createUserMessage('after close'))).toBeUndefined();
  });

  it('closes a held loop with only a parked reminder immediately under quiesceAndClose', async () => {
    const loop = createLoop({ requester: fullRequester(() => done('unused')), executor });
    loop.remind(reminder('btw-note'));
    const started = Date.now();
    await loop.quiesceAndClose({ timeoutMs: 3_000 });
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(loop.state.quiescing).toBe(true);
    expect(loop.state.messages.map((message) => extractText(message))).toEqual([
      '<system-reminder>btw-note</system-reminder>',
    ]);
  });

  it('clamps negative quiesceAndClose fallback delays and force-closes hung turns', async () => {
    const delays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: (...args: unknown[]) => void, timeout?: number, ...args: unknown[]) => {
      if (typeof timeout === 'number') delays.push(timeout);
      return originalSetTimeout(handler, timeout, ...args);
    }) as unknown as typeof setTimeout);
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor,
      hook: {
        'turn.starting': () => new Promise(() => {}),
      },
    });
    loop.submit(createUserMessage('hung', { promptId: 'p_hung' }));
    await loop.quiesceAndClose({ timeoutMs: -50 });
    expect(delays.length).toBeGreaterThan(0);
    expect(delays.every((delay) => delay >= 0)).toBe(true);
    expect(delays).toContain(0);
  });
});

describe('loop prompt queue', () => {
  it('moves only queued normal prompts and notifies queue changes across the lifecycle', async () => {
    const snapshots: string[][] = [];
    const loop = createLoop({
      requester: fullRequester(() => done('reply')),
      executor,
    });
    const ids = (): string[] => loop.state.inbox.normal.map((message) => message.attributes!.promptId!);
    loop.onDidChangeQueue(() => snapshots.push(ids()));
    try {
      const gate = loop.acquireGate()!;
      loop.submit(createUserMessage('A', { promptId: 'p_a' }));
      loop.submit(createUserMessage('B', { promptId: 'p_b' }));
      loop.submit(createUserMessage('C', { promptId: 'p_c' }));
      expect(loop.moveQueued('p_c', 'p_a')).toBe(true);
      expect(ids()).toEqual(['p_c', 'p_a', 'p_b']);
      expect(loop.moveQueued('p_c')).toBe(true);
      expect(ids()).toEqual(['p_a', 'p_b', 'p_c']);
      expect(loop.moveQueued('p_b', 'p_b')).toBe(true);
      expect(loop.moveQueued('missing', 'p_a')).toBe(false);
      expect(loop.moveQueued('p_a', 'missing')).toBe(false);
      expect(() => loop.moveQueued(1 as unknown as string)).toThrow(TypeError);
      expect(() => loop.moveQueued('p_a', 1 as unknown as string)).toThrow(TypeError);

      loop.cancel('p_b');
      expect(ids()).toEqual(['p_a', 'p_c']);
      expect(snapshots).toEqual([
        ['p_a'],
        ['p_a', 'p_b'],
        ['p_a', 'p_b', 'p_c'],
        ['p_c', 'p_a', 'p_b'],
        ['p_a', 'p_b', 'p_c'],
        ['p_a', 'p_c'],
      ]);

      gate.dispose();
      await loop.waitForIdle();
      expect(ids()).toEqual([]);
      expect(snapshots.at(-2)).toEqual(['p_c']);
      expect(snapshots.at(-1)).toEqual([]);
      expect(loop.moveQueued('p_a')).toBe(false);
    } finally {
      await loop.close();
    }
  });

  it('pauses queued prompts at the turn boundary while gated and resumes in the moved order on release', async () => {
    const entered = deferred();
    const release = deferred();
    const seen: string[] = [];
    const continuations: (string | undefined)[] = [];
    const loop = createLoop({
      requester: fullRequester(async (request) => {
        const text = extractText(request.content.messages.at(-1)!);
        seen.push(text);
        if (text === 'A') {
          entered.resolve();
          await release.promise;
        }
        return done(`reply:${text}`);
      }),
      executor,
    });
    try {
      loop.subscribe((event) => {
        if (event.type === 'turn.ended') continuations.push(event.continuation);
      });
      loop.submit(createUserMessage('A', { promptId: 'p_a' }));
      await entered.promise;
      const gate = loop.acquireGate()!;
      loop.submit(createUserMessage('B', { promptId: 'p_b' }));
      loop.submit(createUserMessage('C', { promptId: 'p_c' }));
      expect(loop.moveQueued('p_c', 'p_b')).toBe(true);
      release.resolve();
      await loop.waitForIdle();
      expect(seen).toEqual(['A']);
      expect(continuations).toEqual(['turn']);
      expect(loop.state.inbox.normal.map((message) => message.attributes?.promptId)).toEqual(['p_c', 'p_b']);
      expect(loop.state.hasPendingWork).toBe(true);

      gate.dispose();
      await loop.waitForIdle();
      expect(seen).toEqual(['A', 'C', 'B']);
      expect(continuations).toEqual(['turn', 'turn', 'none']);
      expect(loop.state.hasPendingWork).toBe(false);
    } finally {
      await loop.close();
    }
  });

  it('runs steered queued prompts and sendNow messages ahead of remaining normal prompts', async () => {
    const entered = deferred();
    const release = deferred();
    const seen: string[] = [];
    const continuations: (string | undefined)[] = [];
    const loop = createLoop({
      requester: fullRequester(async (request) => {
        const userTexts = request.content.messages
          .filter((message) => message.role === 'user')
          .map((message) => extractText(message));
        const text = userTexts.at(-1)!;
        seen.push(text);
        if (text === 'A') {
          entered.resolve();
          await release.promise;
        }
        return done(`reply:${text}`);
      }),
      executor,
    });
    try {
      loop.subscribe((event) => {
        if (event.type === 'turn.ended') continuations.push(event.continuation);
      });
      loop.submit(createUserMessage('A', { promptId: 'p_a' }));
      await entered.promise;
      loop.submit(createUserMessage('B', { promptId: 'p_b' }));
      loop.submit(createUserMessage('C', { promptId: 'p_c' }));
      loop.steer(['p_c']);
      loop.sendNow(createUserMessage('D', { promptId: 'p_d' }));
      release.resolve();
      await loop.waitForIdle();
      expect(seen).toEqual(['A', 'D', 'B']);
      expect(loop.state.messages.filter((message) => message.role === 'user').map((message) => extractText(message)))
        .toEqual(['A', 'C', 'D', 'B']);
      expect(continuations).toEqual(['turn', 'turn', 'turn', 'none']);
    } finally {
      await loop.close();
    }
  });
});

describe('loop intake hold after manual stop', () => {
  const call: ToolCall = { type: 'function', id: 'call_bg', name: 'bg', arguments: '{}' };

  function backgroundTool() {
    const started = deferred();
    const finish = deferred();
    const tools = new ToolExecutor<LoopToolContext>([{
      name: 'bg',
      description: 'background work',
      parameters: { type: 'object' },
      execute: async () => {
        started.resolve();
        await finish.promise;
        return { content: [{ type: 'text', text: 'bg finished' }] };
      },
    }]);
    return { started, finish, tools };
  }

  function toolCallOutcome(): LlmOutcome {
    const usage = emptyUsage();
    return { type: 'done', message: createAssistantMessage([], [call], { usage }), usage };
  }

  function untilAborted(control: LlmRunControl): Promise<LlmOutcome> {
    return new Promise<LlmOutcome>((resolve) => {
      control.signal.addEventListener('abort', () => {
        resolve({ type: 'aborted', message: null, reason: control.signal.reason });
      }, { once: true });
    });
  }

  it('stays held when a background task finishes after a manual stop and delivers it with the next prompt', async () => {
    const seen: string[][] = [];
    const continuations: (string | undefined)[] = [];
    const stepTwoRequesting = deferred();
    const asyncEnded = deferred();
    const bg = backgroundTool();
    const loop = createLoop({
      requester: fullRequester((request, control) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        if (seen.length === 1) return toolCallOutcome();
        if (seen.length === 2) {
          stepTwoRequesting.resolve();
          return untilAborted(control);
        }
        return done('after stop');
      }),
      executor: bg.tools,
    });
    loop.subscribe((event) => {
      if (event.type === 'tool.async_ended') asyncEnded.resolve();
      if (event.type === 'turn.ended') continuations.push(event.continuation);
    });
    try {
      const first = loop.runTurn(createUserMessage('start background task', { promptId: 'p_first' }));
      await bg.started.promise;
      loop.detachTool('call_bg');
      await stepTwoRequesting.promise;

      loop.abort();
      expect((await first).type).toBe('aborted');
      await loop.waitForIdle();
      expect(continuations).toEqual(['background']);
      expect(loop.state.held).toBe(true);

      bg.finish.resolve();
      await asyncEnded.promise;
      await loop.waitForIdle();
      expect(loop.state.status).toBe('idle');
      expect(loop.state.held).toBe(true);
      expect(seen).toHaveLength(2);
      expect(continuations).toEqual(['background']);
      expect(loop.state.inbox.notify).toHaveLength(1);

      loop.submit(createUserMessage('next question', { promptId: 'p_next' }));
      await loop.waitForIdle();
      expect(loop.state.inbox.notify).toHaveLength(0);
      expect(seen).toHaveLength(3);
      expect(seen[2]?.at(-2)).toBe('next question');
      expect(seen[2]?.at(-1)).toContain('bg finished');
    } finally {
      bg.finish.resolve();
      await loop.close();
    }
  });

  it('wakes after a completed turn when its background task finishes', async () => {
    const seen: string[][] = [];
    const continuations: (string | undefined)[] = [];
    const asyncEnded = deferred();
    const bg = backgroundTool();
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        if (seen.length === 1) return toolCallOutcome();
        return done(seen.length === 2 ? 'first reply' : 'after background');
      }),
      executor: bg.tools,
    });
    loop.subscribe((event) => {
      if (event.type === 'tool.async_ended') asyncEnded.resolve();
      if (event.type === 'turn.ended') continuations.push(event.continuation);
    });
    try {
      const first = loop.runTurn(createUserMessage('start background task', { promptId: 'p_first' }));
      await bg.started.promise;
      loop.detachTool('call_bg');
      expect((await first).type).toBe('done');
      expect(continuations).toEqual(['background']);

      bg.finish.resolve();
      await asyncEnded.promise;
      await loop.waitForIdle();
      expect(seen).toHaveLength(3);
      expect(seen[2]?.at(-1)).toContain('bg finished');
      expect(continuations).toEqual(['background', 'none']);
      expect(loop.state.inbox.notify).toHaveLength(0);
    } finally {
      bg.finish.resolve();
      await loop.close();
    }
  });

  it('runs the promised follow-up turn when a background completion is already pending at a manual stop', async () => {
    const seen: string[][] = [];
    const continuations: (string | undefined)[] = [];
    const stepTwoRequesting = deferred();
    const completionStarted = deferred();
    const message = deferred<ReturnType<typeof createUserMessage>>();
    const bg = backgroundTool();
    const loop = createLoop({
      requester: fullRequester((request, control) => {
        seen.push(request.content.messages.map((item) => extractText(item)));
        if (seen.length === 1) return toolCallOutcome();
        if (seen.length === 2) {
          stepTwoRequesting.resolve();
          return untilAborted(control);
        }
        return done('after pending completion');
      }),
      executor: bg.tools,
      completionMessage: () => {
        completionStarted.resolve();
        return message.promise;
      },
    });
    loop.subscribe((event) => {
      if (event.type === 'turn.ended') continuations.push(event.continuation);
    });
    try {
      const first = loop.runTurn(createUserMessage('start background task', { promptId: 'p_first' }));
      await bg.started.promise;
      loop.detachTool('call_bg');
      await stepTwoRequesting.promise;
      bg.finish.resolve();
      await completionStarted.promise;
      expect(loop.state.completionPending).toBe(true);

      loop.abort();
      expect((await first).type).toBe('aborted');
      expect(continuations).toEqual(['turn']);

      message.resolve(createUserMessage('pending bg finished'));
      await loop.waitForIdle();
      expect(seen).toHaveLength(3);
      expect(seen[2]?.at(-1)).toBe('pending bg finished');
      expect(continuations).toEqual(['turn', 'none']);
    } finally {
      bg.finish.resolve();
      message.resolve(createUserMessage('unused'));
      await loop.close();
    }
  });


  it('stays held when a background task finishes while a manual stop is still unwinding', async () => {
    const seen: string[][] = [];
    const continuations: (string | undefined)[] = [];
    const stepTwoRequesting = deferred();
    const asyncEnded = deferred();
    const bg = backgroundTool();
    const loop = createLoop({
      requester: fullRequester((request, control) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        if (seen.length === 1) return toolCallOutcome();
        if (seen.length === 2) {
          stepTwoRequesting.resolve();
          return new Promise<LlmOutcome>((resolve) => {
            control.signal.addEventListener('abort', () => {
              bg.finish.resolve();
              void asyncEnded.promise.then(() => {
                resolve({ type: 'aborted', message: null, reason: control.signal.reason });
              });
            }, { once: true });
          });
        }
        return done('after stop');
      }),
      executor: bg.tools,
    });
    loop.subscribe((event) => {
      if (event.type === 'tool.async_ended') asyncEnded.resolve();
      if (event.type === 'turn.ended') continuations.push(event.continuation);
    });
    try {
      const first = loop.runTurn(createUserMessage('start background task', { promptId: 'p_first' }));
      await bg.started.promise;
      loop.detachTool('call_bg');
      await stepTwoRequesting.promise;

      loop.abort();
      expect((await first).type).toBe('aborted');
      await loop.waitForIdle();
      expect(seen).toHaveLength(2);
      expect(continuations).toEqual(['none']);
      expect(loop.state.held).toBe(true);
      expect(loop.state.inbox.notify).toHaveLength(1);

      loop.submit(createUserMessage('next question', { promptId: 'p_next' }));
      await loop.waitForIdle();
      expect(seen).toHaveLength(3);
      expect(seen[2]?.at(-2)).toBe('next question');
      expect(seen[2]?.at(-1)).toContain('bg finished');
    } finally {
      bg.finish.resolve();
      await loop.close();
    }
  });

  it('stays held when a background completion message settles after a manual stop that it raced', async () => {
    const seen: string[][] = [];
    const continuations: (string | undefined)[] = [];
    const stepTwoRequesting = deferred();
    const completionStarted = deferred();
    const message = deferred<ReturnType<typeof createUserMessage>>();
    const asyncEnded = deferred();
    const bg = backgroundTool();
    const loop = createLoop({
      requester: fullRequester((request, control) => {
        seen.push(request.content.messages.map((item) => extractText(item)));
        if (seen.length === 1) return toolCallOutcome();
        if (seen.length === 2) {
          stepTwoRequesting.resolve();
          return new Promise<LlmOutcome>((resolve) => {
            control.signal.addEventListener('abort', () => {
              bg.finish.resolve();
              void completionStarted.promise.then(() => {
                resolve({ type: 'aborted', message: null, reason: control.signal.reason });
              });
            }, { once: true });
          });
        }
        return done('after stop');
      }),
      executor: bg.tools,
      completionMessage: () => {
        completionStarted.resolve();
        return message.promise;
      },
    });
    loop.subscribe((event) => {
      if (event.type === 'tool.async_ended') asyncEnded.resolve();
      if (event.type === 'turn.ended') continuations.push(event.continuation);
    });
    try {
      const first = loop.runTurn(createUserMessage('start background task', { promptId: 'p_first' }));
      await bg.started.promise;
      loop.detachTool('call_bg');
      await stepTwoRequesting.promise;

      loop.abort();
      expect((await first).type).toBe('aborted');
      expect(continuations).toEqual(['none']);

      message.resolve(createUserMessage('raced bg finished'));
      await asyncEnded.promise;
      await loop.waitForIdle();
      expect(seen).toHaveLength(2);
      expect(continuations).toEqual(['none']);
      expect(loop.state.held).toBe(true);
      expect(loop.state.inbox.notify).toHaveLength(1);
    } finally {
      bg.finish.resolve();
      message.resolve(createUserMessage('unused'));
      await loop.close();
    }
  });

  it('keeps the manual stop hold when a reset fails before a background task finishes', async () => {
    const seen: string[][] = [];
    const stepTwoRequesting = deferred();
    const asyncEnded = deferred();
    const bg = backgroundTool();
    const loop = createLoop({
      requester: fullRequester((request, control) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        if (seen.length === 1) return toolCallOutcome();
        if (seen.length === 2) {
          stepTwoRequesting.resolve();
          return untilAborted(control);
        }
        return done('after stop');
      }),
      executor: bg.tools,
    });
    loop.subscribe((event) => {
      if (event.type === 'tool.async_ended') asyncEnded.resolve();
    });
    try {
      const first = loop.runTurn(createUserMessage('start background task', { promptId: 'p_first' }));
      await bg.started.promise;
      loop.detachTool('call_bg');
      await stepTwoRequesting.promise;

      loop.abort();
      expect((await first).type).toBe('aborted');
      await loop.waitForIdle();
      expect(loop.state.held).toBe(true);

      await expect(loop.reset(async () => {
        throw new Error('reset failed');
      })).rejects.toThrow('reset failed');
      expect(loop.state.held).toBe(true);

      bg.finish.resolve();
      await asyncEnded.promise;
      await loop.waitForIdle();
      expect(seen).toHaveLength(2);
      expect(loop.state.held).toBe(true);
      expect(loop.state.inbox.notify).toHaveLength(1);
    } finally {
      bg.finish.resolve();
      await loop.close();
    }
  });
});
