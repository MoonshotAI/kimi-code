import { afterEach, beforeEach } from 'vitest';

import { createFakeModel, type FakeModel, type FakeModelOptions } from '@moonshot-ai/testkit/model';
import { describeModel, modelFixtures, verifyModelOnce, type ModelFixtures, type ModelFixtureDefinitions, type Use } from '@moonshot-ai/testkit/vitest';

import { createTestAgent, type AgentTestContext, type TestAgentInput } from './agent';

export interface TestkitAgentFixtures extends ModelFixtures {
  agent: AgentTestContext;
}

export interface TestkitAgentFixtureDefinitions extends ModelFixtureDefinitions {
  readonly agent: (context: ModelFixtures, use: Use<AgentTestContext>) => Promise<void>;
}

export function testkitAgentFixtures(...inputs: readonly TestAgentInput[]): TestkitAgentFixtureDefinitions {
  return {
    ...modelFixtures(),
    agent: async ({ model }, use) => {
      const agent = createTestAgent(...inputs, { model });
      try {
        await use(agent);
        verifyModelOnce(model);
      } finally {
        await agent.dispose();
      }
    },
  };
}

export function useTestkitModel(options: FakeModelOptions = {}): () => FakeModel {
  let current: FakeModel | undefined;
  beforeEach(({ onTestFailed, task }) => {
    const model = createFakeModel(options);
    onTestFailed(() => {
      process.stderr.write(`${task.name}\n${describeModel(model)}\n`);
    });
    current = model;
  });
  afterEach(async () => {
    const model = current;
    current = undefined;
    if (model === undefined) return;
    try {
      verifyModelOnce(model);
    } finally {
      await model.close();
    }
  });
  return () => {
    if (current === undefined) throw new Error('useTestkitModel() is only ready inside tests, after its beforeEach hook created the model.');
    return current;
  };
}
