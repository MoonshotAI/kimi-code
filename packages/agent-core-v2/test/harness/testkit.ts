import type { FakeModel } from '@moonshot-ai/testkit/model';
import { say } from '@moonshot-ai/testkit/model';
import { modelFixtures, verifyModelOnce, type ModelFixtures, type ModelFixtureDefinitions, type Use } from '@moonshot-ai/testkit/vitest';

import { createTestAgent, type AgentTestContext, type TestAgentInput, type TestModelEndpoint } from './agent';

export interface TestkitAgentFixtures extends ModelFixtures {
  agent: AgentTestContext;
}

export interface TestkitAgentFixtureDefinitions extends ModelFixtureDefinitions {
  readonly agent: (context: ModelFixtures, use: Use<AgentTestContext>) => Promise<void>;
}

interface OwnRequests {
  mainCount: number;
}

export function testkitAgentFixtures(...inputs: readonly TestAgentInput[]): TestkitAgentFixtureDefinitions {
  return {
    ...modelFixtures(),
    agent: async ({ model }, use) => {
      const own: OwnRequests = { mainCount: 0 };
      const agent = createTestAgent(...inputs, { model: countingOwnRequests(model, own) });
      try {
        await use(agent);
        verifyModelOnce(model);
        await expectResumeKeepsThePromptCache(agent, model, own);
      } finally {
        await agent.dispose();
      }
    },
  };
}

function countingOwnRequests(model: FakeModel, own: OwnRequests): TestModelEndpoint {
  return {
    fetch: async (input, init) => {
      const response = await model.fetch(input, init);
      own.mainCount = model.requests('main').length;
      return response;
    },
  };
}

async function expectResumeKeepsThePromptCache(agent: AgentTestContext, model: FakeModel, own: OwnRequests): Promise<void> {
  if (agent.resumeCheckSkipReason !== undefined) return;
  const mainCount = model.requests('main').length;
  if (mainCount === 0 || mainCount !== own.mainCount) return;
  const resumed = await agent.resumeFromWire();
  try {
    model.script(say('Resumed.'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Continue after the resume.' }] });
    await resumed.untilTurnEnd();
  } finally {
    await resumed.dispose();
  }
  model.verify();
}
