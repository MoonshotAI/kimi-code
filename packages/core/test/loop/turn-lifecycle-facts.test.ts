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
      announced: false,
      startBlocked: false,
      gatePassed: false,
      promptIds: [],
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
      announced: true,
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

  it('reports announced promptIds on lastTurn for start-blocked notify turns whose inputs return to the inbox', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('unreachable')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': (event) => event.trigger === 'notify'
          ? { type: 'blocked', cause: { by: 'guard', reason: 'blocked' } }
          : undefined,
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
      promptIds: ['n_block'],
    });
    expect(loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_block']);
    expect(loop.state.held).toBe(true);
    await loop.close();
  });

  it('emits volatile turn.retracted after restoring an unannounced turn without persisting it', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      requester: fullRequester(() => done('replayed')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async (event) => {
          if (!event.pending.some((item) => item.kind === 'normal')) return;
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

    expect(events.filter((event) => event.type === 'turn.started' || event.type === 'turn.ended')).toEqual([]);
    const retracted = events.find((event) => event.type === 'turn.retracted');
    expect(retracted).toEqual({ type: 'turn.retracted', turnId: 0, pending: [{ kind: 'normal', message }] });
    expect(retracted !== undefined && toLoopRecord(retracted)).toBeUndefined();
    expect(loop.state.inbox.normal).toEqual([message]);
    expect(loop.state.held).toBe(true);
    expect(loop.state.nextTurnId).toBe(0);

    events.length = 0;
    loop.start();
    await loop.waitForIdle();
    expect(turnAtEnd.get(0)).toMatchObject({ id: 0, gatePassed: true, promptIds: ['p_retract'] });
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

  it('omits activeTurnId on prompt.steered while the active turn is still unannounced in turn.starting', async () => {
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
    expect(loop.state.turn?.announced).toBe(false);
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
});
