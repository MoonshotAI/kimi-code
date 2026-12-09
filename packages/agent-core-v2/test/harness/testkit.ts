import { afterEach, beforeEach } from 'vitest';

import { openAIProtocol } from '@moonshot-ai/core/llm/builtin/protocol/openai/index';
import { createRequester, type InitializedLlmRequester } from '@moonshot-ai/core/llm/requester';
import { requestMetadataHeaders } from '#/agent/loop/requestMetadata';
import { createFakeModel, type FakeModel, type FakeModelOptions } from '@moonshot-ai/testkit/model';
import { describeModel, modelFixtures, verifyModelOnce, type ModelFixtures, type ModelFixtureDefinitions, type Use } from '@moonshot-ai/testkit/vitest';

import { openTestAgent, type AgentTestContext, type TestAgentInput } from './agent';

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
      const agent = await openTestAgent(...inputs, { model });
      try {
        await use(agent);
        verifyModelOnce(model);
      } finally {
        await agent.dispose();
      }
    },
  };
}

export function useTestkitModels(options: FakeModelOptions = {}): () => FakeModel {
  let created: FakeModel[] | undefined;
  beforeEach(({ onTestFailed, task }) => {
    const models: FakeModel[] = [];
    onTestFailed(() => {
      for (const model of models) process.stderr.write(`${task.name}\n${describeModel(model)}\n`);
    });
    created = models;
  });
  afterEach(async () => {
    const models = created;
    created = undefined;
    if (models === undefined) return;
    try {
      for (const model of models) verifyModelOnce(model);
    } finally {
      await Promise.all(models.map((model) => model.close()));
    }
  });
  return () => {
    if (created === undefined) throw new Error('useTestkitModels() only creates models inside tests, after its beforeEach hook ran.');
    const model = createFakeModel(options);
    created.push(model);
    return model;
  };
}

export function useTestkitModel(options: FakeModelOptions = {}): () => FakeModel {
  const newModel = useTestkitModels(options);
  let current: FakeModel | undefined;
  beforeEach(() => {
    current = newModel();
  });
  afterEach(() => {
    current = undefined;
  });
  return () => {
    if (current === undefined) throw new Error('useTestkitModel() is only ready inside tests, after its beforeEach hook created the model.');
    return current;
  };
}

export function testkitRequester(model: FakeModel): InitializedLlmRequester {
  return createRequester().with({
    protocol: { base: openAIProtocol },
    model: { spec: { provider: 'mock', name: 'mock-model' } },
    policy: { retry: { maxAttemptsPerStep: 1 } },
    endpoint: {
      baseUrl: 'https://provider.example.test/v1',
      headers: requestMetadataHeaders({ agentRole: 'main', sessionMode: 'interactive' }),
      credentials: { resolve: () => ({ apiKey: 'test-key' }) },
      fetch: model.fetch,
    },
  });
}
