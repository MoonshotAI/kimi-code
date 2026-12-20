import { say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentReminderService } from '#/features/reminder/reminderService';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

test('undo keeps a one-shot notice and regenerates only the withdrawn prompt disclosure', async ({ agent, model }) => {
  const reminder = agent.get(IAgentReminderService);
  reminder.register('session_notice', () => 'Keep this one-time notice.');
  reminder.register('current_context', () => 'Only for the withdrawn input.', 'prompt');
  model.script(say('Noted.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Draft the first version.' }] });
  await agent.untilTurnEnd();
  const first = model.request(0).texts('user').join('\n');
  expect(first).toContain('Keep this one-time notice.');
  expect(first).toContain('Only for the withdrawn input.');

  expect(await agent.rpc.undoHistory({ count: 1 })).toBe(1);
  const resumed = await agent.resumeFromWire();
  try {
    resumed.get(IAgentReminderService).register('current_context', () => 'Only for the new input.', 'prompt');
    model.expectCacheBreak('replace a withdrawn input while retaining the session notice', { at: 'history' });
    model.script(say('Done.'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Draft the revised version.' }] });
    await resumed.untilTurnEnd();
    const next = model.request(1).texts('user').join('\n');
    expect(next.match(/Keep this one-time notice\./g)).toHaveLength(1);
    expect(next).not.toContain('Only for the withdrawn input.');
    expect(next).toContain('Draft the revised version.');
    expect(next.indexOf('Only for the new input.')).toBeGreaterThan(next.indexOf('Draft the revised version.'));
  } finally {
    await resumed.dispose();
  }
});
