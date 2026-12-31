import { agent as subagent, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IModelSystemPromptService } from '#/features/systemPrompt/model/modelSystemPrompt';

import { MOCK_PROVIDER, appService, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const CLOUD_INSTRUCTIONS = 'You are tuned for this model in the cloud.';

const test = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    { enableSpContextReminders: true },
    appService(IModelSystemPromptService, {
      _serviceBrand: undefined,
      resolveForModel: async () => ({ systemPrompt: CLOUD_INSTRUCTIONS, configVersion: 1 }),
    }),
  ),
);

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

test('sends the cloud built-in instructions ahead of the local runtime context for the main agent and keeps subagents local', async ({ agent, model }) => {
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  model.script(
    subagent({ prompt: 'Inspect the workspace.', description: 'scout', subagent_type: 'explore' }),
    say('Done.'),
  );
  model.lane('subagent').script(say('Nothing unusual.'));

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Inspect the workspace.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const mainRequest = model.requests('main')[0]!;
  const mainSystem = mainRequest.view.system;
  expect(mainSystem.trim()).toBe(CLOUD_INSTRUCTIONS);
  expect(mainSystem).not.toContain('The directory listing of current working directory is:');
  expect(mainRequest.texts('user').join('\n')).toContain('The directory listing of current working directory is:');
  expect(mainSystem).not.toContain('# Tool use');

  const exploreSystem = model.requests('subagent')[0]!.view.system;
  expect(exploreSystem).not.toContain(CLOUD_INSTRUCTIONS);
  expect(exploreSystem).toContain('# Tool use');
});

test('delivers environment snapshot to subagent model requests without putting it in the system prompt', async ({ agent, model }) => {
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  model.script(
    subagent({ prompt: 'Inspect the workspace.', description: 'scout', subagent_type: 'explore' }),
    say('Done.'),
  );
  model.lane('subagent').script(say('Nothing unusual.'));

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Inspect the workspace.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const subagentRequest = model.requests('subagent')[0]!;
  expect(subagentRequest.view.system).not.toContain('# Environment');
  const reminders = subagentRequest.remindersSinceReply.join('\n');
  expect(reminders).toContain('You are running on **');
  expect(reminders).toContain('The current working directory is `');
  expect(reminders).toContain('The directory listing of current working directory is:');
});
