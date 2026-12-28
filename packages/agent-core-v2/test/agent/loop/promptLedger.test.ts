import { say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { TurnEnded } from '#/agent/loop/turnOps';
import { PromptCompleted } from '#/agent/prompt/promptEvents';
import { IEventBus } from '#/app/event/eventBus';
import { IEventDispatcher } from '#/state/eventDispatcher';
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

  ledgerTest('publishes TurnEnded before PromptCompleted on the bus', async ({ agent: ctx, model }) => {
    ctx.configure({});
    const bus = ctx.get(IEventBus);
    const dispatcher = ctx.get(IEventDispatcher);
    const order: string[] = [];
    const subscriptions = [
      bus.subscribe(AgentLoopEvent, (envelope) => {
        if (envelope.event.type === 'turn.ended') order.push('loop:turn.ended');
      }),
      bus.subscribe(PromptCompleted, () => order.push('prompt.completed')),
      dispatcher.onDidDispatch(TurnEnded, () => order.push('durable:turn.ended')),
    ];
    try {
      model.script(say('ok'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await ctx.untilTurnEnd();
      expect(order).toEqual(['loop:turn.ended', 'durable:turn.ended', 'prompt.completed']);
    } finally {
      for (const sub of subscriptions) sub.dispose();
    }
  });
});
