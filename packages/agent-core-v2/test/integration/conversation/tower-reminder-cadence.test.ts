import { say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IFlagService } from '#/app/flag/flag';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';

import { appService, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';
import { stubFlag } from '../../app/flag/stubs';

const test = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(appService(IFlagService, stubFlag((id) => id === TOWER_FLAG_ID))),
);

const completed = expect.objectContaining({
  event: 'turn.ended',
  args: expect.objectContaining({ reason: 'completed' }),
});

function fullReminderCount(request: { readonly view: { readonly messages: readonly { readonly text: string }[] } }): number {
  return request.view.messages.filter(({ text }) => text.includes('Tower mode is active.')).length;
}

test('does not reinject the full tower reminder for a second user turn', async ({ agent, model }) => {
  model.script(say('first response'), say('second response'));
  await expect(agent.get(IAgentTowerService).enter()).resolves.toEqual({ entered: true });

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'first objective' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'second objective' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  expect(fullReminderCount(requests[0]!)).toBe(1);
  expect(fullReminderCount(requests[1]!)).toBe(1);
});
