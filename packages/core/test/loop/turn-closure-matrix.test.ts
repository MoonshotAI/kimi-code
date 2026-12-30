import { describe, expect, it } from 'vitest';

import { createUserMessage, extractText } from '#/llm/message';
import { createLoop, type LoopEmitted } from '#/loop/index';
import { loopProjection, toLoopRecord } from '#/loop/record';
import { ToolExecutor } from '#/tool/tool-executor';
import { deferred, done, fullRequester } from './helpers';

function typesOf(events: readonly LoopEmitted[]): string[] {
  return events.map((event) => event.type);
}

function foldMessages(events: readonly LoopEmitted[]) {
  const projection = loopProjection();
  return events.reduce((state, event, seq) => {
    const record = toLoopRecord(event);
    return record === undefined ? state : projection.reduce(state, { seq, time: 0, event: record });
  }, projection.initial());
}

describe('three-level lifecycle closure matrix', () => {
  it('closes Turn → Message → Step in order on pass and increments nextTurnId monotonically', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('ok')),
      executor: new ToolExecutor([]),
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.submit(createUserMessage('first', { promptId: 'p0', origin: { kind: 'user' } }));
      await loop.waitForIdle();
      expect(loop.state.nextTurnId).toBe(1);
      loop.submit(createUserMessage('second', { promptId: 'p1', origin: { kind: 'user' } }));
      await loop.waitForIdle();
      expect(loop.state.nextTurnId).toBe(2);

      expect(typesOf(events.filter((event) => 'turnId' in event && event.turnId === 0))).toEqual([
        'turn.starting',
        'turn.started',
        'message.appended',
        'step.starting',
        'step.started',
        'llm.ended',
        'message.appended',
        'step.ended',
        'turn.ended',
      ]);
      const stepStarting = events.find((event) => event.type === 'step.starting');
      const stepStarted = events.find((event) => event.type === 'step.started');
      expect(stepStarting).toMatchObject({ turnId: 0, step: 1, stepId: expect.any(String) });
      expect(stepStarted).toMatchObject({ turnId: 0, step: 1, stepId: (stepStarting as { stepId: string }).stepId });
      expect(events.find((event) => event.type === 'turn.starting')).toMatchObject({
        turnId: 0,
        trigger: 'normal',
        origin: { kind: 'user' },
        promptIds: ['p0'],
      });
    } finally {
      await loop.close();
    }
  });

  it('closes Turn hook block with started(startBlocked) → empty blocked message → ended(blocked) outside model history', async () => {
    let requests = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        requests += 1;
        return done('unreached');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': () => ({ type: 'blocked', cause: { by: 'guard', reason: 'blocked', message: 'denied' } }),
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.submit(createUserMessage('secret blocked input', { promptId: 'p_block', origin: { kind: 'user' } }));
      await loop.waitForIdle();

      const turnEvents = events.filter((event) => 'turnId' in event);
      expect(typesOf(turnEvents)).toEqual([
        'turn.starting',
        'turn.started',
        'message.appended',
        'turn.ended',
      ]);
      expect(turnEvents[1]).toMatchObject({ type: 'turn.started', startBlocked: true, promptIds: ['p_block'] });
      expect(turnEvents[2]).toMatchObject({ type: 'message.appended', blocked: true, promptId: 'p_block' });
      expect(turnEvents[2]?.type === 'message.appended' && turnEvents[2].message.content).toEqual([]);
      expect(JSON.stringify(turnEvents)).not.toContain('secret blocked input');
      expect(requests).toBe(0);
      expect(loop.state.messages).toEqual([]);
      expect(foldMessages(events).messages).toEqual([]);
      expect(loop.state.nextTurnId).toBe(1);
    } finally {
      await loop.close();
    }
  });

  it('closes startup-window ESC with paired started/ended(aborted), zero model calls, and monotonic turnIds [[0,1],[1,2]]', async () => {
    const entered = deferred();
    const release = deferred();
    const seenTurnIds: number[] = [];
    let gateFirst = true;
    const loop = createLoop({
      requester: fullRequester(() => done('after esc')),
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async () => {
          if (!gateFirst) return undefined;
          gateFirst = false;
          entered.resolve();
          await release.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    const states: string[] = [];
    loop.subscribe((event) => {
      events.push(event);
      if (event.type === 'turn.started') seenTurnIds.push(event.turnId);
    });
    const unsubState = loop.onDidChangeState(() => states.push(loop.state.status));
    try {
      loop.submit(createUserMessage('cancelled in hook', { promptId: 'p_esc', origin: { kind: 'user' } }));
      await entered.promise;
      expect(loop.state.status).toBe('running');
      loop.abort();
      release.resolve();
      await loop.waitForIdle();

      expect(loop.state.status).toBe('idle');
      expect(loop.state.nextTurnId).toBe(1);
      expect(states).toContain('running');
      expect(states.at(-1)).toBe('idle');
      expect(typesOf(events)).toEqual(['prompt.submitted', 'turn.starting', 'prompt.canceled', 'turn.started', 'turn.ended']);
      expect(events.at(-1)).toMatchObject({ type: 'turn.ended', outcome: { type: 'aborted' }, promptIds: [] });

      loop.submit(createUserMessage('next after esc', { promptId: 'p_next', origin: { kind: 'user' } }));
      await loop.waitForIdle();
      expect(seenTurnIds).toEqual([0, 1]);
      expect(loop.state.nextTurnId).toBe(2);
    } finally {
      release.resolve();
      unsubState();
      await loop.close();
    }
  });

  it('preserves a non-user opening origin on the paired turn.started when startup ESC withdraws all inputs', async () => {
    const entered = deferred();
    const release = deferred();
    const loop = createLoop({
      executor: new ToolExecutor([]),
      hook: {
        'turn.starting': async () => {
          entered.resolve();
          await release.promise;
          return undefined;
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

      const started = events.find((event) => event.type === 'turn.started');
      expect(started).toMatchObject({
        type: 'turn.started',
        turnId: 0,
        trigger: 'normal',
        origin: { kind: 'skill_activation' },
        promptIds: ['s_slash'],
      });
      expect(events.at(-1)).toMatchObject({ type: 'turn.ended', outcome: { type: 'aborted' }, promptIds: [] });
    } finally {
      release.resolve();
      await loop.close();
    }
  });

  it('treats message.appending before the first step.started as an atomic start zone on ESC', async () => {
    const appendEntered = deferred();
    const appendRelease = deferred();
    let requests = 0;
    const seen: string[][] = [];
    let gateAppend = true;
    const loop = createLoop({
      requester: fullRequester((request) => {
        requests += 1;
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('resumed');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'message.appending': async (event) => {
          if (!gateAppend || event.item.kind !== 'normal') return undefined;
          gateAppend = false;
          appendEntered.resolve();
          await appendRelease.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.submit(createUserMessage('half-input must not reach model', { promptId: 'p_half', origin: { kind: 'user' } }));
      await appendEntered.promise;
      loop.notify(createUserMessage('background task finished', {
        promptId: 'n_bg',
        origin: { kind: 'task' },
      }));
      loop.abort();
      appendRelease.resolve();
      await loop.waitForIdle();

      expect(requests).toBe(1);
      expect(seen).toEqual([['background task finished']]);
      expect(seen[0]!.some((text) => text.includes('half-input'))).toBe(false);
      expect(events.some((event) => event.type === 'prompt.canceled' && event.promptId === 'p_half' && event.canceled)).toBe(true);
      const firstTurnEvents = events.filter((event) => 'turnId' in event && event.turnId === 0);
      expect(firstTurnEvents.some((event) => event.type === 'step.started')).toBe(false);
      expect(firstTurnEvents.at(-1)).toMatchObject({ type: 'turn.ended', outcome: { type: 'aborted' } });
    } finally {
      appendRelease.resolve();
      await loop.close();
    }
  });

  it('emits empty blocked message for a single message.appending block without adding it to model history', async () => {
    const seen: string[][] = [];
    const loop = createLoop({
      requester: fullRequester((request) => {
        seen.push(request.content.messages.map((message) => extractText(message)));
        return done('ok');
      }),
      executor: new ToolExecutor([]),
      input: { messages: [createUserMessage('prior context')] },
      hook: {
        'message.appending': (event) =>
          event.item.kind === 'normal' ? { blocked: { by: 'guard', reason: 'blocked', message: 'denied' } } : undefined,
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.start();
      loop.submit(createUserMessage('blocked single message', { promptId: 'p_single', origin: { kind: 'user' } }));
      await loop.waitForIdle();

      const blockedAppend = events.find((event) => event.type === 'message.appended' && event.blocked === true);
      expect(blockedAppend).toMatchObject({ type: 'message.appended', promptId: 'p_single', blocked: true });
      expect(blockedAppend?.type === 'message.appended' && blockedAppend.message.content).toEqual([]);
      expect(seen).toEqual([['prior context']]);
      expect(loop.state.messages.map((message) => extractText(message))).not.toContain('blocked single message');
    } finally {
      await loop.close();
    }
  });

  it('closes step.starting block with step.started(startBlocked) → step.ended(blocked) → turn.ended(blocked)', async () => {
    let requests = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        requests += 1;
        return done('unreached');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': () => ({ blocked: { by: 'guard', reason: 'blocked', message: 'step denied' } }),
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.submit(createUserMessage('hello', { promptId: 'p_step_block', origin: { kind: 'user' } }));
      await loop.waitForIdle();

      const turnEvents = events.filter((event) => 'turnId' in event);
      expect(typesOf(turnEvents)).toEqual([
        'turn.starting',
        'turn.started',
        'message.appended',
        'step.starting',
        'step.started',
        'step.ended',
        'turn.ended',
      ]);
      expect(turnEvents[4]).toMatchObject({ type: 'step.started', startBlocked: true });
      expect(turnEvents[5]).toMatchObject({ type: 'step.ended', outcome: { type: 'blocked', at: 'step.starting' } });
      expect(turnEvents[6]).toMatchObject({ type: 'turn.ended', outcome: { type: 'blocked', at: 'step.starting' } });
      expect(requests).toBe(0);
    } finally {
      await loop.close();
    }
  });

  it('closes step.starting ESC with step.started → step.ended(aborted) → turn.ended(aborted) and zero model calls', async () => {
    const entered = deferred();
    const release = deferred();
    let requests = 0;
    const loop = createLoop({
      requester: fullRequester(() => {
        requests += 1;
        return done('unreached');
      }),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': async () => {
          entered.resolve();
          await release.promise;
          return undefined;
        },
      },
    });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    try {
      loop.submit(createUserMessage('hello', { promptId: 'p_step_esc', origin: { kind: 'user' } }));
      await entered.promise;
      loop.abort();
      release.resolve();
      await loop.waitForIdle();

      expect(typesOf(events.filter((event) => 'turnId' in event))).toEqual([
        'turn.starting',
        'turn.started',
        'message.appended',
        'step.starting',
        'step.started',
        'step.ended',
        'turn.ended',
      ]);
      expect(events.at(-2)).toMatchObject({ type: 'step.ended', outcome: { type: 'aborted' } });
      expect(events.at(-1)).toMatchObject({ type: 'turn.ended', outcome: { type: 'aborted' } });
      expect(requests).toBe(0);
    } finally {
      release.resolve();
      await loop.close();
    }
  });
});
