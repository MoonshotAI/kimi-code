import { describe, expect, it } from 'vitest';

import { createUserMessage } from '#/llm/message';
import { createLoop, type LoopEmitted, type LoopState } from '#/loop/index';
import { loopProjection, toLoopRecord } from '#/loop/record';
import { ToolExecutor } from '#/tool/tool-executor';
import { deferred, done, fullRequester } from './helpers';

function observeTurnFacts(loop: ReturnType<typeof createLoop>) {
  const events: LoopEmitted[] = [];
  const turnAtEnd = new Map<number, LoopState['turn']>();
  loop.subscribe((event) => {
    events.push(event);
    if (event.type === 'turn.ended') turnAtEnd.set(event.turnId, loop.state.lastTurn);
  });
  return { events, turnAtEnd };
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
      startBlocked: false,
      gatePassed: false,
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

  it('keeps terminal trigger, gatePassed, promptIds and origin on state.lastTurn while delivering turn.ended', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('done')),
      executor: new ToolExecutor([]),
    });
    const { events, turnAtEnd } = observeTurnFacts(loop);
    loop.submit(createUserMessage('hello', { promptId: 'p_normal', origin: { kind: 'user' } }));
    await loop.waitForIdle();

    expect(events.some((event) => event.type === 'turn.ended' && event.turnId === 0)).toBe(true);
    expect(turnAtEnd.get(0)).toMatchObject({
      id: 0,
      kind: 'prompt',
      trigger: 'normal',
      starting: false,
      promptOnly: false,
      startBlocked: false,
      gatePassed: true,
      promptIds: ['p_normal'],
      headPromptId: 'p_normal',
      origin: { kind: 'user' },
    });
    expect(loop.state.turn).toBeUndefined();
    await loop.close();
  });

  it('keeps lastTurn pinned to the just-ended turn while the next queued turn is already active', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('done')),
      executor: new ToolExecutor([]),
    });
    const atEnd: Array<{ turnId: number; liveId: number | undefined; lastId: number | undefined; lastPromptIds: readonly string[] | undefined }> = [];
    loop.subscribe((event) => {
      if (event.type !== 'turn.ended') return;
      atEnd.push({
        turnId: event.turnId,
        liveId: loop.state.turn?.id,
        lastId: loop.state.lastTurn?.id,
        lastPromptIds: loop.state.lastTurn?.promptIds,
      });
    });
    loop.submit(createUserMessage('first', { promptId: 'p1', origin: { kind: 'user' } }));
    loop.submit(createUserMessage('second', { promptId: 'p2', origin: { kind: 'user' } }));
    await loop.waitForIdle();

    expect(atEnd).toEqual([
      { turnId: 0, liveId: 1, lastId: 0, lastPromptIds: ['p1'] },
      { turnId: 1, liveId: undefined, lastId: 1, lastPromptIds: ['p2'] },
    ]);
    await loop.close();
  });

  it('marks start-blocked normal turns as gatePassed=false with the blocked promptId', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('unreachable')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => ({ type: 'blocked', cause: { by: 'guard', reason: 'blocked' } }),
      },
    });
    const { turnAtEnd } = observeTurnFacts(loop);
    loop.submit(createUserMessage('blocked', { promptId: 'p_block', origin: { kind: 'user' } }));
    await loop.waitForIdle();

    expect(turnAtEnd.get(0)).toMatchObject({
      id: 0,
      trigger: 'normal',
      startBlocked: true,
      gatePassed: false,
      promptIds: ['p_block'],
    });
    await loop.close();
  });

  it('strips restored notify promptIds from lastTurn for start-blocked notify turns and piggybacked notifies', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('unreachable')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => ({ type: 'blocked', cause: { by: 'guard', reason: 'blocked' } }),
      },
    });
    const { turnAtEnd } = observeTurnFacts(loop);
    loop.notify(createUserMessage('blocked notify', { promptId: 'n_block', origin: { kind: 'task' } }));
    await loop.waitForIdle();

    expect(turnAtEnd.get(0)).toMatchObject({
      id: 0,
      trigger: 'notify',
      startBlocked: true,
      gatePassed: false,
      promptIds: [],
    });
    expect(loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_block']);
    expect(loop.state.held).toBe(true);

    loop.submit(createUserMessage('blocked normal', { promptId: 'p_head', origin: { kind: 'user' } }));
    await loop.waitForIdle();
    expect(turnAtEnd.get(1)).toMatchObject({
      id: 1,
      trigger: 'normal',
      startBlocked: true,
      gatePassed: false,
      promptIds: ['p_head'],
      headPromptId: 'p_head',
    });
    expect(loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_block']);
    await loop.close();
  });

  it('emits turn.started and turn.ended(aborted) without message.appended when aborted in turn.starting', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('replayed')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async (event) => {
          if (event.turnId !== 0) return;
          entered.resolve();
          await release.promise;
        },
      },
    });
    const { events, turnAtEnd } = observeTurnFacts(loop);
    const message = createUserMessage('abort in starting', { promptId: 'p_retract', origin: { kind: 'user' } });
    loop.submit(message);
    await entered.promise;
    loop.abort('stop starting');
    release.resolve();
    await loop.waitForIdle();

    expect(events.filter((event) => event.type === 'message.appended')).toEqual([]);
    expect(events.map((event) => event.type)).toEqual([
      'prompt.submitted',
      'turn.starting',
      'turn.started',
      'turn.ended',
    ]);
    expect(turnAtEnd.get(0)).toMatchObject({
      id: 0,
      starting: true,
      gatePassed: false,
      promptIds: [],
    });
    expect(loop.state.inbox.normal).toEqual([message]);
    expect(loop.state.held).toBe(true);
    expect(loop.state.nextTurnId).toBe(1);

    events.length = 0;
    loop.start();
    await loop.waitForIdle();
    expect(turnAtEnd.get(1)).toMatchObject({ id: 1, gatePassed: true, promptIds: ['p_retract'] });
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
    const { events, turnAtEnd } = observeTurnFacts(loop);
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
    expect(turnAtEnd.get(0)).toMatchObject({ id: 0, trigger: 'normal', gatePassed: true, promptIds: ['p_first'] });
    expect(turnAtEnd.get(1)).toMatchObject({ id: 1, trigger: 'notify', gatePassed: true, promptIds: ['p_second'] });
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

  it('marks promptOnly notify turns as gatePassed=true', async () => {
    const loop = createLoop({
      requester: fullRequester(() => {
        throw new Error('promptOnly must not request a model');
      }),
      executor: new ToolExecutor([]),
    });
    const { turnAtEnd } = observeTurnFacts(loop);
    loop.notify(createUserMessage('note one', { promptId: 'n_one', promptOnly: true, origin: { kind: 'task' } }));
    await loop.waitForIdle();

    expect(turnAtEnd.get(0)).toMatchObject({
      id: 0,
      trigger: 'notify',
      promptOnly: true,
      gatePassed: true,
      promptIds: ['n_one'],
    });
    await loop.close();
  });

  it('recovers headPromptId and origin from the last user message on resumed turns', async () => {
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
    const { turnAtEnd } = observeTurnFacts(recovered);
    recovered.resume();
    await recovered.waitForIdle();

    expect(turnAtEnd.get(0)).toMatchObject({
      id: 0,
      kind: 'resume',
      gatePassed: true,
      promptIds: ['p_resume'],
      headPromptId: 'p_resume',
      origin: { kind: 'user' },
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
    expect(contFacts.turnAtEnd.get(1)).toMatchObject({
      id: 1,
      kind: 'resume',
      trigger: 'continue',
      gatePassed: true,
      promptIds: [],
    });
    expect(contFacts.turnAtEnd.get(1)?.headPromptId).toBeUndefined();
    expect(contFacts.turnAtEnd.get(1)?.origin).toBeUndefined();
    await recoveredContinue.close();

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
          }
        },
      },
    });
    const userFacts = observeTurnFacts(recoveredUser);
    recoveredUser.resume();
    await recoveredUser.waitForIdle();
    expect(userFacts.turnAtEnd.get(0)).toMatchObject({
      id: 0,
      kind: 'resume',
      trigger: 'normal',
      promptIds: ['p_orig'],
      headPromptId: 'p_orig',
      origin: { kind: 'user' },
      message: orig,
    });
    await recoveredUser.close();
  });

  it('updates LoopTurn.message on message.appending rewrite and clears headPromptId on withdrawal', async () => {
    const appendEntered = deferred();
    const appendRelease = deferred();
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
      },
    });
    const { turnAtEnd } = observeTurnFacts(loop);
    loop.submit(createUserMessage('original text', { promptId: 'p_rewrite', origin: { kind: 'user' } }));
    await loop.waitForIdle();
    expect(turnAtEnd.get(0)?.message?.content).toEqual([{ type: 'text', text: 'rewritten text' }]);

    loop.submit(createUserMessage('withdrawn', { promptId: 'p_withdraw', origin: { kind: 'user' } }));
    await appendEntered.promise;
    loop.abort();
    appendRelease.resolve();
    await loop.waitForIdle();
    expect(turnAtEnd.get(1)).toMatchObject({
      id: 1,
      gatePassed: false,
      promptIds: [],
    });
    expect(turnAtEnd.get(1)?.headPromptId).toBeUndefined();
    expect(turnAtEnd.get(1)?.message).toBeUndefined();
    expect(turnAtEnd.get(1)?.origin).toBeUndefined();
    await loop.close();
  });
});
