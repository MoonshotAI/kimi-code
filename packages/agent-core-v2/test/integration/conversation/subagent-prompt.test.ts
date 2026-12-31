import { execFileSync } from 'node:child_process';

import { createTestHome } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { HostProcessService } from '#/os/backends/node-local/hostProcessService';

import {
  createTestAgent,
  execEnvServices,
  MOCK_PROVIDER,
  permissionModeServices,
  realHostServices,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

const completed = expect.objectContaining({
  event: 'turn.ended',
  args: expect.objectContaining({ reason: 'completed' }),
});

test('sends the explore subagent the caller prompt verbatim without a git-context block', async ({ model }) => {
  const home = await createTestHome('explore-prompt');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: home.workspace });
  const agent = createTestAgent(
    { model, cwd: home.workspace },
    await realHostServices(),
    execEnvServices({ processRunner: new HostProcessService() }),
    permissionModeServices('yolo'),
  );
  try {
    await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
    model.script(
      subagent({ prompt: 'Inspect the repository layout.', description: 'scout', subagent_type: 'explore' }),
      say('Main done.'),
    );
    model.lane('subagent').script(say('Explore done.'));

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Explore the repository.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const request = model.requests('subagent')[0]!.view;
    const userTexts = request.messages
      .filter((message) => message.role === 'user' && !message.text.startsWith('<system-reminder>'))
      .map((message) => message.text);
    expect(userTexts).toEqual(['Inspect the repository layout.']);
    expect(request.system).not.toContain('<git-context>');
  } finally {
    try {
      await agent.dispose();
    } finally {
      await home.remove();
    }
  }
});
