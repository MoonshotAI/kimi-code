import { createControlledPromise } from '@antfu/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { say, type FakeModel } from '@moonshot-ai/testkit/model';

import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ReminderFold } from '#/features/reminder/types';

import { createTestAgent, useTestkitModels, type TestAgentContext } from '../../harness';

function originVariant(message: { readonly attributes?: { readonly origin?: unknown } }): string | undefined {
  const origin = message.attributes?.origin as PromptOrigin | undefined;
  return origin?.kind === 'injection' ? origin.variant : origin?.kind;
}

function onceFold(variant: string): ReminderFold<boolean> {
  return {
    initial: () => false,
    reduce: (seen, message) => {
      const origin = message.attributes?.origin as PromptOrigin | undefined;
      return (origin?.kind === 'injection' && origin.variant === variant) || seen;
    },
  };
}

describe('AgentReminderService fixed emission order', () => {
  const newModel = useTestkitModels();
  let model: FakeModel;
  let ctx: TestAgentContext;
  let reminder: IAgentReminderService;
  let testHook: { dispose(): void } | undefined;

  beforeEach(async () => {
    model = newModel();
    ctx = createTestAgent({ model });
    await ctx.open();
    await ctx.restorePersisted();
    reminder = ctx.get(IAgentReminderService);
  });

  afterEach(async () => {
    testHook?.dispose();
    await ctx.dispose();
  });

  async function runPrompt(text: string): Promise<void> {
    model.script(say('done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
    await ctx.untilTurnEnd();
  }

  it('emits legacy and state reminders in one globally sorted batch before mailbox events', async () => {
    reminder.register('workdir_moved', () => 'workdir moved');
    reminder.register('loadable-tools', () => ({
      message: {
        role: 'system',
        content: [],
        tools: [{ name: 'dynamic_tool', description: 'dynamic', parameters: { type: 'object' } }],
      },
    }));
    reminder.register('plan_mode', () => 'plan active');
    reminder.registerState('subagent_roles', onceFold('subagent_roles'), (seen) =>
      seen ? undefined : { content: 'roles list' },
    );
    reminder.registerState('date_change', onceFold('date_change'), (seen) =>
      seen ? undefined : { content: 'today' },
    );
    reminder.registerState('subagent_models', onceFold('subagent_models'), (seen) =>
      seen ? undefined : { content: 'model pool' },
    );
    testHook = ctx.get(IAgentLoopService).addLoopHook({
      id: 'test-event',
      point: 'step.starting',
      order: -10,
      hook: () => {
        reminder.notify('plugin changed', { variant: 'plugin_change' });
      },
    });

    await runPrompt('hello');

    const messages = ctx.get(IAgentLoopService).messages();
    expect(messages.map(originVariant)).toEqual([
      'user',
      'subagent_models',
      'subagent_roles',
      'date_change',
      'plan_mode',
      'loadable-tools',
      'workdir_moved',
      'plugin_change',
      undefined,
    ]);

    const schemaMessage = messages.find((message) => originVariant(message) === 'loadable-tools');
    expect(schemaMessage?.role).toBe('system');
    if (schemaMessage?.role !== 'system') throw new Error('expected system schema message');
    expect(schemaMessage.tools?.map((tool) => tool.name)).toEqual(['dynamic_tool']);

    const outgoing = (model.requests('main')[0]!.body as {
      readonly messages: readonly { readonly role: string; readonly tools?: readonly unknown[] }[];
    }).messages;
    const outgoingSchema = outgoing.find((message) => message.tools !== undefined);
    expect(outgoingSchema?.role).toBe('system');
    expect(outgoingSchema?.tools).toHaveLength(1);
  });

  it('orders unlisted variants by registration order after all listed variants', async () => {
    reminder.register('custom_first', () => 'first');
    reminder.registerState('custom_second', onceFold('custom_second'), (seen) =>
      seen ? undefined : { content: 'second' },
    );
    reminder.register('workdir_moved', () => 'listed');
    reminder.register('custom_third', () => 'third');

    await runPrompt('hello');

    const variants = ctx.get(IAgentLoopService).messages().map(originVariant);
    expect(variants).toEqual(['user', 'workdir_moved', 'custom_first', 'custom_second', 'custom_third', undefined]);
  });

  it('collects providers concurrently and still emits in fixed variant order', async () => {
    const slowStarted = createControlledPromise<void>();
    const releaseSlow = createControlledPromise<void>();
    let fastFinished = false;
    let fastFinishedWhenSlowResolved = false;

    reminder.register('workdir_moved', () => {
      fastFinished = true;
      return 'fast correction';
    });
    reminder.registerState('subagent_roles', onceFold('subagent_roles'), async (seen) => {
      if (seen) return undefined;
      slowStarted.resolve();
      await releaseSlow;
      fastFinishedWhenSlowResolved = fastFinished;
      return { content: 'slow roles' };
    });

    const running = runPrompt('hello');
    await slowStarted;
    await vi.waitFor(() => {
      expect(fastFinished).toBe(true);
    });
    releaseSlow.resolve();
    await running;

    expect(fastFinishedWhenSlowResolved).toBe(true);
    const variants = ctx.get(IAgentLoopService).messages().map(originVariant);
    expect(variants).toEqual(['user', 'subagent_roles', 'workdir_moved', undefined]);
  });
});
