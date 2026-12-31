import { say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { AgentLoopEvent, onLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { queuedPromptQueueLength } from '#/agent/prompt/promptQueueFacts';
import { IEventBus } from '#/app/event/eventBus';
import { permissionModeServices, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const ledgerTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

describe('AgentLoopService prompt ledger', () => {
  ledgerTest('retains start-blocked prompt content, createdAt and turnId after later turns overwrite lastTurn', async ({ agent: ctx, model }) => {
    ctx.configure({});
    const loop = ctx.get(IAgentLoopService);
    await loop.ready();
    let blockFirst = true;
    const hook = loop.addLoopHook({
      id: 'block-first-prompt',
      point: 'turn.starting',
      hook: () => {
        if (!blockFirst) return undefined;
        blockFirst = false;
        return { type: 'blocked', cause: { by: 'guard', reason: 'blocked', message: 'denied by hook' } };
      },
    });
    try {
      const createdAt = '2026-12-28T04:00:00.000Z';
      const first = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'blocked original text' }],
        attributes: { promptId: 'p_blocked', origin: { kind: 'user' }, createdAt },
      });
      await loop.settled();
      await ctx.untilTurnEnd();
      expect(first.id).toBe('p_blocked');

      model.script(say('second turn done'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second turn' }] });
      await ctx.untilTurnEnd();

      const snapshot = loop.promptSnapshot('p_blocked');
      expect(snapshot).toMatchObject({
        id: 'p_blocked',
        state: 'blocked',
        turnId: 0,
        createdAt,
        message: { role: 'user', content: [{ type: 'text', text: 'blocked original text' }] },
      });
    } finally {
      hook.dispose();
    }
  });

  ledgerTest('publishes loop turn.ended on the bus before settling the prompt ledger', async ({ agent: ctx, model }) => {
    ctx.configure({});
    const bus = ctx.get(IEventBus);
    const loop = ctx.get(IAgentLoopService);
    const order: string[] = [];
    const subscriptions = [
      bus.subscribe(AgentLoopEvent, (envelope) => {
        if (envelope.event.type === 'turn.ended') {
          order.push(`loop:turn.ended:${loop.promptSnapshot('p_order')?.state ?? 'missing'}`);
        }
      }),
    ];
    try {
      model.script(say('ok'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }], promptId: 'p_order' });
      await ctx.untilTurnEnd();
      expect(order).toEqual(['loop:turn.ended:pending']);
      expect(loop.promptSnapshot('p_order')?.state).toBe('completed');
    } finally {
      for (const sub of subscriptions) sub.dispose();
    }
  });

  ledgerTest('settles prompt on dropped turn when message.appending blocks and clears journal turn state (P0-1)', async ({ agent: ctx, model }) => {
    ctx.configure({});
    const loop = ctx.get(IAgentLoopService);
    await loop.ready();
    let blockAppend = true;
    let blockStep = true;
    const appendHook = loop.addLoopHook({
      id: 'block-append-p0-1',
      point: 'message.appending',
      hook: () => {
        if (!blockAppend) return undefined;
        blockAppend = false;
        return { blocked: { by: 'hook', reason: 'blocked', message: 'append denied' } };
      },
    });
    const stepHook = loop.addLoopHook({
      id: 'abort-step-p0-1',
      point: 'step.starting',
      hook: () => {
        if (!blockStep) return undefined;
        blockStep = false;
        loop.loop.abort('non-user abort');
        return undefined;
      },
    });
    try {
      const first = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'blocked append' }],
        attributes: { promptId: 'p_dropped', origin: { kind: 'user' } },
      });
      await loop.settled();
      expect(loop.promptSnapshot(first.id)).toMatchObject({ id: 'p_dropped', state: 'cancelled', turnId: 0 });

      model.script(say('clean next turn'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'next turn' }], promptId: 'p_after_drop' });
      await loop.settled();
      expect(loop.promptSnapshot('p_after_drop')).toMatchObject({ id: 'p_after_drop', state: 'completed', turnId: 1 });
    } finally {
      appendHook.dispose();
      stepHook.dispose();
    }
  });

  ledgerTest('preserves cancelled queued message metadata, exposes snapshot inside Core prompt.submitted, hides historical prompts after reset, and clears turnId on restored blocked notify (P1-1, P1-2, P2-1, P2-3)', async ({ agent: ctx, model }) => {
    ctx.configure({});
    const loop = ctx.get(IAgentLoopService);
    const bus = ctx.get(IEventBus);
    await loop.ready();
    let seenInSubmitted: ReturnType<typeof loop.promptSnapshot> | undefined;
    const submittedSub = onLoopEvent(bus, 'prompt.submitted', (event) => {
      if (event.message.attributes?.promptId === 'p_sync') seenInSubmitted = loop.promptSnapshot('p_sync');
    });
    try {
      model.script(say('first reply'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first' }], promptId: 'p_sync' });
      await ctx.untilTurnEnd();
      expect(seenInSubmitted).toMatchObject({ id: 'p_sync', state: 'pending' });
      expect(loop.promptSnapshot('p_sync')).toMatchObject({ id: 'p_sync', state: 'completed' });

      // Cancel a queued prompt and confirm full original message metadata is retained.
      let releaseHook: (() => void) | undefined;
      const entered = new Promise<void>((resolve) => {
        const sub = loop.addLoopHook({
          id: 'hold-starting-for-cancel',
          point: 'turn.starting',
          hook: async (event) => {
            if (!event.pending.some((item) => item.kind === 'normal' && item.message.attributes?.promptId === 'p_hold')) return;
            resolve();
            await new Promise<void>((done) => {
              releaseHook = done;
            });
            sub.dispose();
          },
        });
      });
      model.script(say('held reply'));
      loop.submit({ role: 'user', content: [{ type: 'text', text: 'held' }], attributes: { promptId: 'p_hold', origin: { kind: 'user' } } });
      await entered;
      const createdAt = '2026-12-28T05:00:00.000Z';
      loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'queued to cancel' }],
        attributes: { promptId: 'p_cancel_q', userMessageId: 'um_q', origin: { kind: 'user' }, createdAt },
      });
      expect(loop.cancel({ promptId: 'p_cancel_q' })).toBe(true);
      expect(loop.promptSnapshot('p_cancel_q')).toMatchObject({
        id: 'p_cancel_q',
        userMessageId: 'um_q',
        createdAt,
        state: 'cancelled',
        message: { role: 'user', content: [{ type: 'text', text: 'queued to cancel' }] },
      });
      releaseHook?.();
      await loop.settled();

      // Restored start-blocked notify must stay pending with turnId undefined.
      const blockHook = loop.addLoopHook({
        id: 'block-notify-p2-3',
        point: 'turn.starting',
        hook: (event) => event.trigger === 'notify'
          ? { type: 'blocked', cause: { by: 'guard', reason: 'blocked' } }
          : undefined,
      });
      const note = loop.notify({
        role: 'user',
        content: [{ type: 'text', text: 'blocked notify' }],
        attributes: { promptId: 'n_blocked', origin: { kind: 'task' } },
      });
      await loop.settled();
      blockHook.dispose();
      const noteSnap = loop.promptSnapshot(note.id);
      expect(noteSnap?.state).toBe('pending');
      expect(noteSnap?.turnId).toBeUndefined();

      // After reset, historical message from loop.state.messages must not report pending.
      await loop.loop.reset(async () => ({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'old history' }], attributes: { promptId: 'p_hist', origin: { kind: 'user' } } }],
        nextTurnId: 5,
      }));
      expect(loop.promptSnapshot('p_hist')).toBeUndefined();
    } finally {
      submittedSub.dispose();
    }
  });

  ledgerTest('does not duplicate active prompt in snapshot().queue during message.appending or report idle notify as queued (P1-3, P1-4)', async ({ agent: ctx, model }) => {
    ctx.configure({});
    const loop = ctx.get(IAgentLoopService);
    const bus = ctx.get(IEventBus);
    await loop.ready();
    const queuedEvents: Array<{ promptId: string; queueLength: number }> = [];
    const abortedEvents: string[] = [];
    const recordAdmission = (event: Parameters<typeof queuedPromptQueueLength>[1]): void => {
      const promptId = event.message.attributes?.promptId;
      const queueLength = queuedPromptQueueLength(loop, event);
      if (promptId !== undefined && queueLength !== undefined) queuedEvents.push({ promptId, queueLength });
    };
    const subs = [
      onLoopEvent(bus, 'prompt.submitted', recordAdmission),
      onLoopEvent(bus, 'prompt.notified', recordAdmission),
      onLoopEvent(bus, 'prompt.canceled', (event) => { if (event.canceled) abortedEvents.push(event.promptId); }),
    ];
    let releaseAppend: (() => void) | undefined;
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => { resolveEntered = resolve; });
    const hook = loop.addLoopHook({
      id: 'hold-append-p1-3',
      point: 'message.appending',
      hook: async (event) => {
        if (event.item.kind !== 'normal' || event.item.message.attributes?.promptId !== 'p_no_dup') return;
        resolveEntered();
        await new Promise<void>((done) => { releaseAppend = done; });
      },
    });
    try {
      model.script(say('ok'));
      loop.submit({ role: 'user', content: [{ type: 'text', text: 'no dup' }], attributes: { promptId: 'p_no_dup', origin: { kind: 'user' } } });
      await entered;
      const snap = loop.snapshot();
      expect(snap.activePromptId).toBe('p_no_dup');
      expect(snap.queue.some((entry) => entry.attributes?.promptId === 'p_no_dup')).toBe(false);
      releaseAppend?.();
      await loop.settled();

      // Core-emitted notify while idle must not be reported as queued.
      queuedEvents.length = 0;
      model.script(say('notify reply'));
      loop.loop.notify({ role: 'user', content: [{ type: 'text', text: 'idle bg note' }], attributes: { promptId: 'n_idle', origin: { kind: 'task' } } });
      await loop.settled();
      expect(queuedEvents).toEqual([]);
      expect(abortedEvents).toEqual([]);
    } finally {
      releaseAppend?.();
      hook.dispose();
      for (const sub of subs) sub.dispose();
    }
  });

  ledgerTest('never attaches a mismatched LoopTurn when AgentLoopEvent turnId differs (P1-5)', async ({ agent: ctx, model }) => {
    ctx.configure({});
    const loop = ctx.get(IAgentLoopService);
    const bus = ctx.get(IEventBus);
    await loop.ready();
    const mismatches: Array<{ eventType: string; eventTurnId: number; turnId: number }> = [];
    let activeTurnId: number | undefined;
    const sub = bus.subscribe(AgentLoopEvent, (envelope) => {
      const event = envelope.event;
      if (event.type === 'turn.starting' || event.type === 'turn.resumed') activeTurnId = event.turnId;
      else if (event.type === 'turn.ended') activeTurnId = undefined;
      else if ('turnId' in event && activeTurnId !== undefined && activeTurnId !== event.turnId) {
        mismatches.push({ eventType: event.type, eventTurnId: event.turnId, turnId: activeTurnId });
      }
    });
    try {
      model.script(say('first'), say('second'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'one' }], promptId: 'p_m1' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'two' }], promptId: 'p_m2' });
      await loop.settled();
      loop.remind({ role: 'user', content: [{ type: 'text', text: 'parked reminder' }], attributes: { promptId: 'r_m3' } });
      loop.flushReminders();
      await loop.settled();
      expect(mismatches).toEqual([]);
    } finally {
      sub.dispose();
    }
  });
});
