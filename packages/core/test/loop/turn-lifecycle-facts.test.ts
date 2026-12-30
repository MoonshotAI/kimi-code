import { describe, expect, it } from 'vitest';

import { createUserMessage } from '#/llm/message';
import { createLoop, type LoopEmitted } from '#/loop/index';
import { loopProjection, toLoopRecord } from '#/loop/record';
import { ToolExecutor } from '#/tool/tool-executor';
import { deferred, done, fullRequester } from './helpers';

type TurnStartedEvent = Extract<LoopEmitted, { type: 'turn.started' }>;
type TurnResumedEvent = Extract<LoopEmitted, { type: 'turn.resumed' }>;
type TurnEndedEvent = Extract<LoopEmitted, { type: 'turn.ended' }>;

function observeTurnFacts(loop: ReturnType<typeof createLoop>) {
  const events: LoopEmitted[] = [];
  const started = new Map<number, TurnStartedEvent>();
  const resumed = new Map<number, TurnResumedEvent>();
  const ended = new Map<number, TurnEndedEvent>();
  loop.subscribe((event) => {
    events.push(event);
    if (event.type === 'turn.started') started.set(event.turnId, event);
    else if (event.type === 'turn.resumed') resumed.set(event.turnId, event);
    else if (event.type === 'turn.ended') ended.set(event.turnId, event);
  });
  return { events, started, resumed, ended };
}

function fold(events: readonly LoopEmitted[]) {
  const projection = loopProjection();
  return events.reduce((state, event, seq) => {
    const record = toLoopRecord(event);
    return record === undefined ? state : projection.reduce(state, { seq, time: 0, event: record });
  }, projection.initial());
}

describe('core turn lifecycle facts', () => {
  it('exposes unannounced starting pending inputs on state.turn before gate pass', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('ok')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async () => {
          entered.resolve();
          await release.promise;
        },
      },
    });
    const message = createUserMessage('queued head', { promptId: 'p_start', origin: { kind: 'user' } });
    loop.submit(message);
    await entered.promise;

    const turn = loop.state.turn;
    expect(turn).toMatchObject({
      id: 0,
      kind: 'prompt',
      trigger: 'normal',
      starting: true,
      promptIds: ['p_start'],
      headPromptId: 'p_start',
      origin: { kind: 'user' },
    });
    expect(turn?.pending).toEqual([{ kind: 'normal', message }]);
    expect(loop.state.inbox.normal).toEqual([]);

    release.resolve();
    await loop.waitForIdle();
    expect(loop.state.turn).toBeUndefined();
    await loop.close();
  });

  it('emits terminal promptIds and origin on turn.started and turn.ended without state.lastTurn', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('done')),
      executor: new ToolExecutor([]),
    });
    const { events, started, ended } = observeTurnFacts(loop);
    loop.submit(createUserMessage('hello', { promptId: 'p_normal', origin: { kind: 'user' } }));
    await loop.waitForIdle();

    expect(events.some((event) => event.type === 'turn.ended' && event.turnId === 0)).toBe(true);
    expect(started.get(0)).toMatchObject({
      turnId: 0,
      trigger: 'normal',
      promptIds: ['p_normal'],
      origin: { kind: 'user' },
    });
    expect(ended.get(0)).toMatchObject({
      turnId: 0,
      outcome: { type: 'done' },
      promptIds: ['p_normal'],
    });
    expect(loop.state.turn).toBeUndefined();
    await loop.close();
  });

  it('carries the just-ended turn promptIds on turn.ended while the next queued turn is already active', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('done')),
      executor: new ToolExecutor([]),
    });
    const atEnd: Array<{ turnId: number; liveId: number | undefined; endedPromptIds: readonly string[] | undefined }> = [];
    loop.subscribe((event) => {
      if (event.type !== 'turn.ended') return;
      atEnd.push({
        turnId: event.turnId,
        liveId: loop.state.turn?.id,
        endedPromptIds: event.promptIds,
      });
    });
    loop.submit(createUserMessage('first', { promptId: 'p1', origin: { kind: 'user' } }));
    loop.submit(createUserMessage('second', { promptId: 'p2', origin: { kind: 'user' } }));
    await loop.waitForIdle();

    expect(atEnd).toEqual([
      { turnId: 0, liveId: 1, endedPromptIds: ['p1'] },
      { turnId: 1, liveId: undefined, endedPromptIds: ['p2'] },
    ]);
    await loop.close();
  });

  it('marks start-blocked normal turns with startBlocked on turn.started and the blocked promptId on turn.ended', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('unreachable')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => ({ type: 'blocked', cause: { by: 'guard', reason: 'blocked' } }),
      },
    });
    const { started, ended } = observeTurnFacts(loop);
    loop.submit(createUserMessage('blocked', { promptId: 'p_block', origin: { kind: 'user' } }));
    await loop.waitForIdle();

    expect(started.get(0)).toMatchObject({
      turnId: 0,
      trigger: 'normal',
      startBlocked: true,
      promptIds: ['p_block'],
      origin: { kind: 'user' },
    });
    expect(ended.get(0)).toMatchObject({
      turnId: 0,
      outcome: { type: 'blocked', at: 'turn.starting' },
      promptIds: ['p_block'],
    });
    await loop.close();
  });

  it('strips restored notify promptIds from turn.started and turn.ended for start-blocked notify turns and piggybacked notifies', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('unreachable')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => ({ type: 'blocked', cause: { by: 'guard', reason: 'blocked' } }),
      },
    });
    const { started, ended } = observeTurnFacts(loop);
    loop.notify(createUserMessage('blocked notify', { promptId: 'n_block', origin: { kind: 'task' } }));
    await loop.waitForIdle();

    expect(started.get(0)).toMatchObject({
      turnId: 0,
      trigger: 'notify',
      startBlocked: true,
      promptIds: [],
    });
    expect(started.get(0)?.origin).toBeUndefined();
    expect(ended.get(0)).toMatchObject({
      turnId: 0,
      outcome: { type: 'blocked', at: 'turn.starting' },
      promptIds: [],
    });
    expect(loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_block']);
    expect(loop.state.held).toBe(true);

    loop.submit(createUserMessage('blocked normal', { promptId: 'p_head', origin: { kind: 'user' } }));
    await loop.waitForIdle();
    expect(started.get(1)).toMatchObject({
      turnId: 1,
      trigger: 'normal',
      startBlocked: true,
      promptIds: ['p_head'],
      origin: { kind: 'user' },
    });
    expect(ended.get(1)).toMatchObject({
      turnId: 1,
      outcome: { type: 'blocked', at: 'turn.starting' },
      promptIds: ['p_head'],
    });
    expect(loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_block']);
    await loop.close();
  });

  it('emits neither turn.started nor turn.ended and keeps nextTurnId unchanged when aborted in turn.starting', async () => {
    const entered = deferred();
    const release = deferred();
    let blockedFirst = true;
    const loop = createLoop({
      requester: fullRequester(() => done('replayed')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async () => {
          if (!blockedFirst) return;
          blockedFirst = false;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const { events, started, ended } = observeTurnFacts(loop);
    const states: string[] = [];
    const unsubscribeState = loop.onDidChangeState(() => {
      states.push(loop.state.status);
    });
    const message = createUserMessage('abort in starting', { promptId: 'p_retract', origin: { kind: 'user' } });
    loop.submit(message);
    await entered.promise;
    expect(loop.state.status).toBe('running');
    loop.abort('stop starting');
    release.resolve();
    await loop.waitForIdle();

    expect(events.filter((event) => event.type === 'message.appended')).toEqual([]);
    expect(events.map((event) => event.type)).toEqual(['prompt.submitted']);
    expect(started.size).toBe(0);
    expect(ended.size).toBe(0);
    expect(loop.state.inbox.normal).toEqual([message]);
    expect(loop.state.held).toBe(true);
    expect(loop.state.nextTurnId).toBe(0);
    expect(states).toContain('running');
    expect(states.at(-1)).toBe('idle');

    events.length = 0;
    loop.start();
    await loop.waitForIdle();
    expect(started.get(0)).toMatchObject({ turnId: 0, promptIds: ['p_retract'], origin: { kind: 'user' } });
    expect(ended.get(0)).toMatchObject({ turnId: 0, outcome: { type: 'done' }, promptIds: ['p_retract'] });
    expect(loop.state.nextTurnId).toBe(1);
    unsubscribeState();
    await loop.close();
  });

  it('tags prompt.steered with activeTurnId and includes steered prompts in state.turn.promptIds', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester((request) => {
        const users = request.content.messages.filter((message) => message.role === 'user');
        return done(`saw ${users.length}`);
      }),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': async () => {
          entered.resolve();
          await release.promise;
        },
      },
    });
    const { events, started, ended } = observeTurnFacts(loop);
    loop.submit(createUserMessage('first', { promptId: 'p_first', origin: { kind: 'user' } }));
    await entered.promise;
    loop.submit(createUserMessage('second', { promptId: 'p_second', origin: { kind: 'user' } }));
    loop.steer(['p_second']);
    release.resolve();
    await loop.waitForIdle();

    expect(events.find((event) => event.type === 'prompt.steered')).toMatchObject({
      type: 'prompt.steered',
      promptIds: ['p_second'],
      activeTurnId: 0,
    });
    expect(started.get(0)).toMatchObject({ turnId: 0, trigger: 'normal', promptIds: ['p_first'] });
    expect(ended.get(0)).toMatchObject({ turnId: 0, promptIds: ['p_first'] });
    expect(started.get(1)).toMatchObject({ turnId: 1, trigger: 'notify', promptIds: ['p_second'] });
    expect(ended.get(1)).toMatchObject({ turnId: 1, promptIds: ['p_second'] });
    expect(loop.state.messages.at(-1)).toMatchObject({ content: [{ type: 'text', text: 'saw 2' }] });
    await loop.close();
  });

  it('omits activeTurnId on prompt.steered while the active turn is still in turn.starting', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('done')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async (event) => {
          if (!event.pending.some((item) => item.kind === 'normal' && item.message.attributes?.promptId === 'p_first')) return;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const { events } = observeTurnFacts(loop);
    loop.submit(createUserMessage('first', { promptId: 'p_first', origin: { kind: 'user' } }));
    await entered.promise;
    expect(loop.state.turn?.starting).toBe(true);
    loop.submit(createUserMessage('second', { promptId: 'p_second', origin: { kind: 'user' } }));
    loop.steer(['p_second']);
    expect(events.find((event) => event.type === 'prompt.steered')).toMatchObject({
      type: 'prompt.steered',
      promptIds: ['p_second'],
    });
    expect(events.find((event) => event.type === 'prompt.steered')).not.toHaveProperty('activeTurnId');
    release.resolve();
    await loop.waitForIdle();
    await loop.close();
  });

  it('emits promptOnly and promptIds on turn.started and turn.ended for promptOnly notify turns', async () => {
    const loop = createLoop({
      requester: fullRequester(() => {
        throw new Error('promptOnly must not request a model');
      }),
      executor: new ToolExecutor([]),
    });
    const { started, ended } = observeTurnFacts(loop);
    loop.notify(createUserMessage('note one', { promptId: 'n_one', promptOnly: true, origin: { kind: 'task' } }));
    await loop.waitForIdle();

    expect(started.get(0)).toMatchObject({
      turnId: 0,
      trigger: 'notify',
      promptOnly: true,
      promptIds: ['n_one'],
      origin: { kind: 'task' },
    });
    expect(ended.get(0)).toMatchObject({
      turnId: 0,
      outcome: { type: 'done', cause: { by: 'loop', reason: 'prompt_only' } },
      promptIds: ['n_one'],
    });
    await loop.close();
  });

  it('recovers origin on turn.resumed and promptIds on turn.ended from the last user message on resumed turns', async () => {
    const entered = deferred();
    const release = deferred();
    const first = createLoop({
      requester: fullRequester(async () => {
        entered.resolve();
        await release.promise;
        return done('first');
      }),
      executor: new ToolExecutor([]),
    });
    const { events: firstEvents } = observeTurnFacts(first);
    first.submit(createUserMessage('original prompt', { promptId: 'p_resume', origin: { kind: 'user' } }));
    await entered.promise;
    const crashed = fold(firstEvents);
    expect(crashed.unfinished).toBeDefined();
    release.resolve();
    await first.close();

    const recovered = createLoop({
      requester: fullRequester(() => done('resumed')),
      executor: new ToolExecutor([]),
      input: { messages: crashed.messages, nextTurnId: crashed.nextTurnId, unfinished: crashed.unfinished },
    });
    const { resumed, ended } = observeTurnFacts(recovered);
    recovered.resume();
    await recovered.waitForIdle();

    expect(resumed.get(0)).toMatchObject({
      turnId: 0,
      trigger: 'normal',
      origin: { kind: 'user' },
      promptIds: [],
    });
    expect(ended.get(0)).toMatchObject({
      turnId: 0,
      outcome: { type: 'done' },
      promptIds: ['p_resume'],
    });
    await recovered.close();
  });

  it('keeps promptIds empty on resumed continue turns and latches opening across mid-turn reminders', async () => {
    const orig = createUserMessage('orig prompt', { promptId: 'p_orig', origin: { kind: 'user' } });
    const recoveredContinue = createLoop({
      requester: fullRequester(() => done('resumed continue')),
      executor: new ToolExecutor([]),
      input: {
        messages: [orig],
        nextTurnId: 2,
        unfinished: { turnId: 1, trigger: 'continue', step: 1, stepUnfinished: true, appended: true },
      },
    });
    const contFacts = observeTurnFacts(recoveredContinue);
    recoveredContinue.resume();
    await recoveredContinue.waitForIdle();
    expect(contFacts.resumed.get(1)).toMatchObject({
      turnId: 1,
      trigger: 'continue',
      promptIds: [],
    });
    expect(contFacts.resumed.get(1)?.origin).toBeUndefined();
    expect(contFacts.ended.get(1)).toMatchObject({
      turnId: 1,
      promptIds: [],
    });
    await recoveredContinue.close();

    let liveOpeningAtStep2: ReturnType<typeof createLoop>['state']['turn'];
    const recoveredUser = createLoop({
      requester: fullRequester(() => done('resumed user')),
      executor: new ToolExecutor([]),
      input: {
        messages: [orig],
        nextTurnId: 1,
        unfinished: { turnId: 0, trigger: 'normal', step: 1, stepUnfinished: true, appended: true },
      },
      hook: {
        'step.starting': (event) => {
          if (event.step === 2) {
            recoveredUser.remind(createUserMessage('mid-turn injection', { promptId: 'r_inj', origin: { kind: 'injection' } }));
            liveOpeningAtStep2 = recoveredUser.state.turn;
          }
        },
      },
    });
    const userFacts = observeTurnFacts(recoveredUser);
    recoveredUser.resume();
    await recoveredUser.waitForIdle();
    expect(liveOpeningAtStep2).toMatchObject({
      id: 0,
      kind: 'resume',
      trigger: 'normal',
      promptIds: ['p_orig'],
      headPromptId: 'p_orig',
      origin: { kind: 'user' },
      message: orig,
    });
    expect(userFacts.ended.get(0)).toMatchObject({
      turnId: 0,
      promptIds: ['p_orig'],
    });
    await recoveredUser.close();
  });

  it('updates LoopTurn.message on message.appending rewrite and clears promptIds on withdrawal', async () => {
    const appendEntered = deferred();
    const appendRelease = deferred();
    let liveAfterRewrite: ReturnType<typeof createLoop>['state']['turn'];
    const loop = createLoop({
      requester: fullRequester(() => done('ok')),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async (event) => {
          if (event.item.kind !== 'normal') return undefined;
          if (event.item.message.attributes?.promptId === 'p_rewrite') {
            return {
              message: {
                ...event.item.message,
                content: [{ type: 'text', text: 'rewritten text' }],
              },
            };
          }
          appendEntered.resolve();
          await appendRelease.promise;
          return undefined;
        },
        'step.starting': () => {
          liveAfterRewrite = loop.state.turn;
        },
      },
    });
    const { ended } = observeTurnFacts(loop);
    loop.submit(createUserMessage('original text', { promptId: 'p_rewrite', origin: { kind: 'user' } }));
    await loop.waitForIdle();
    expect(liveAfterRewrite?.message?.content).toEqual([{ type: 'text', text: 'rewritten text' }]);

    loop.submit(createUserMessage('withdrawn', { promptId: 'p_withdraw', origin: { kind: 'user' } }));
    await appendEntered.promise;
    loop.abort();
    appendRelease.resolve();
    await loop.waitForIdle();
    expect(ended.get(1)).toMatchObject({
      turnId: 1,
      outcome: { type: 'aborted' },
      promptIds: [],
    });
    await loop.close();
  });

  it('notifies onDidChangeState on starting-window user abort and gate transitions', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async () => {
          entered.resolve();
          await release.promise;
        },
      },
    });
    const transitions: Array<{ status: string; gated: boolean }> = [];
    const unsubscribe = loop.onDidChangeState(() => {
      transitions.push({ status: loop.state.status, gated: loop.state.gated });
    });
    const gate = loop.acquireGate()!;
    await Promise.resolve();
    expect(transitions.at(-1)).toEqual({ status: 'idle', gated: true });
    gate.dispose();
    await Promise.resolve();
    expect(transitions.at(-1)).toEqual({ status: 'idle', gated: false });

    const { events } = observeTurnFacts(loop);
    loop.submit(createUserMessage('cancel starting', { promptId: 'p_state_abort', origin: { kind: 'user' } }));
    await entered.promise;
    expect(transitions.some((entry) => entry.status === 'running')).toBe(true);
    loop.abort();
    release.resolve();
    await loop.waitForIdle();
    expect(transitions.at(-1)).toEqual({ status: 'idle', gated: false });
    expect(events.filter((event) => event.type === 'turn.started' || event.type === 'turn.ended')).toEqual([]);
    expect(events.filter((event) => event.type === 'prompt.canceled')).toEqual([
      { type: 'prompt.canceled', promptId: 'p_state_abort', canceled: true },
    ]);
    expect(loop.state.nextTurnId).toBe(0);
    unsubscribe();
    await loop.close();
  });
});
