import { say } from '@moonshot-ai/testkit/model';
import { expect, it as base, vi } from 'vitest';

import { IAgentReminderService } from '#/features/reminder/reminderService';
import { systemReminderContent } from '#/features/reminder/systemReminder';
import { runWillBeginStepHooks } from '../../agent/loop/stubs';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const it = base.extend<TestkitAgentFixtures>(testkitAgentFixtures({ enableSpContextReminders: true }));
const fold = { initial: () => null, reduce: () => null };

interface StepStartingHooksView {
  readonly hook: {
    'step.starting'(
      event: { turnId: number; step: number; messages: readonly unknown[]; profile: object },
      signal: AbortSignal,
    ): Promise<unknown>;
  };
}

it('queues providers in one batch by priority and then registration order', async ({ agent }) => {
  await agent.restorePersisted();
  const loop = agent.context;
  const remind = vi.spyOn(loop, 'remind');
  const reminders = agent.get(IAgentReminderService);
  reminders.register('first', () => 'first provider');
  reminders.register('date_change', () => 'date provider');
  reminders.register('second', () => 'second provider');

  await runWillBeginStepHooks(loop);

  expect(remind.mock.calls).toMatchObject([[
    { attributes: { origin: { variant: 'date_change' } } },
    { attributes: { origin: { variant: 'first' } } },
    { attributes: { origin: { variant: 'second' } } },
  ]]);
  expect(loop.history().map(systemReminderContent)).toEqual(['date provider', 'first provider', 'second provider']);
});

it('commits sorted state strings before draining the provider and non-string state batch', async ({ agent, model }) => {
  await agent.restorePersisted();
  const loop = agent.context;
  const remind = vi.spyOn(loop, 'remind');
  const reminders = agent.get(IAgentReminderService);
  reminders.register('provider', () => 'provider text');
  reminders.registerState('normal_state', fold, () => ({ content: 'normal state' }));
  reminders.registerState('workdir_moved', fold, () => ({ content: 'priority state', ownerPromptId: 'ignored' }));
  reminders.registerState('date_change', fold, () => ({
    content: [{ type: 'text', text: 'state parts' }],
    ownerPromptId: 'owner',
  }));

  model.script(say('done'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
  await agent.untilTurnEnd();

  expect(remind.mock.calls).toMatchObject([[
    { attributes: { origin: { variant: 'provider' } } },
    { attributes: { origin: { variant: 'date_change', ownerPromptId: 'owner' } } },
  ]]);
  const variants = ['workdir_moved', 'normal_state', 'provider', 'date_change'];
  const history = loop.history().filter((message) =>
    message.origin?.kind === 'injection' && variants.includes(message.origin.variant),
  );
  expect(history.map((message) => message.origin)).toMatchObject(variants.map((variant) => ({ variant })));
  expect(history[0]?.origin).not.toHaveProperty('ownerPromptId');
  expect(history.slice(0, 3).map(systemReminderContent)).toEqual(['priority state', 'normal state', 'provider text']);
  expect(history[3]?.content).toEqual([{ type: 'text', text: 'state parts' }]);
});

it('queues provider reminders even when a missing step append blocks the hook', async ({ agent }) => {
  await agent.restorePersisted();
  const loop = agent.context;
  await loop.ready();
  const reminders = agent.get(IAgentReminderService);
  reminders.register('provider', () => 'queued provider');
  reminders.registerState('state', fold, () => ({ content: 'step reminder' }));
  const registry = Reflect.get(loop, 'loopHooks') as StepStartingHooksView;

  const result = await registry.hook['step.starting'](
    { turnId: 20, step: 2, messages: loop.rawHistory(), profile: {} },
    new AbortController().signal,
  );
  loop.flushReminders();

  expect(result).toMatchObject({
    blocked: { by: 'context-injector', reason: 'hook_failed', message: expect.stringContaining('append') },
  });
  expect(loop.history().map(systemReminderContent)).toEqual(['queued provider']);
});
