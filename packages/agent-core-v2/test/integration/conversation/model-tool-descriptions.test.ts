import { agent as subagent, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IModelSystemPromptService } from '#/app/modelSystemPrompt/modelSystemPrompt';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import {
  appService,
  createTestAgent,
  InMemoryWireRecordPersistence,
  MOCK_PROVIDER,
  testkitAgentFixtures,
  wireRecordPersistenceServices,
  type TestkitAgentFixtures,
} from '../../harness';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';

const cloud = appService(IModelSystemPromptService, {
  _serviceBrand: undefined,
  resolveForModel: async (model) => ({
    configVersion: 7,
    toolDescriptions: new Map([
      ['Bash', `Shell guidance for ${model.spec.name}\r\n`],
      ['Read', 'Cloud merged Read guidance.\n'],
      ['Agent', 'Cloud delegation guidance.\n'],
      ['Lookup', 'Should not replace a user tool.'],
      ['mcp__docs__search', 'Should not replace an MCP tool.'],
      ['Deferred', 'Should not replace a deferred tool.'],
      ['Unknown', 'Should not add a tool.'],
    ]),
  }),
});
const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(cloud, {
  initialConfig: {
    models: {
      fast: { provider: 'test-provider', model: 'k3.2-flash', maxContextSize: 1_000_000 },
      pro: { provider: 'test-provider', model: 'k3.1-pro', maxContextSize: 1_000_000 },
    },
  },
}));

async function turn(agent: TestkitAgentFixtures['agent']) {
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Continue.' }] });
  await agent.untilTurnEnd();
}

test('freezes only inline built-in descriptions at first bind and keeps model-specific restrictions', async ({ agent, model }) => {
  const registry = agent.get(IAgentToolRegistryService);
  const local = (name: string) =>
    stubNativeTool({ name, description: 'Local lookup.', execute: () => ({ output: 'OK' }) });
  registry.register(local('Lookup'), { source: 'user' });
  registry.register(local('mcp__docs__search'), { source: 'mcp' });
  registry.register(local('Deferred'), { source: 'builtin', disclosure: 'deferred' });
  const loop = agent.get(IAgentLoopService);
  await loop.setModel('fast');
  const localNames = ['Lookup', 'mcp__docs__search', 'Deferred'];
  for (const name of localNames) loop.addActiveTool(name);
  const original = loop.baselineTools();
  await loop.ready();
  expect(loop.baselineTools()).toEqual(original.map((tool) => {
    if (tool.name === 'Bash') return { ...tool, description: 'Shell guidance for k3.2-flash' };
    if (tool.name === 'Read') return { ...tool, description: 'Cloud merged Read guidance.' };
    if (tool.name === 'Agent') return { ...tool, description: 'Cloud delegation guidance.' };
    return tool;
  }));
  model.script(say('First.'), say('Second.'));
  await turn(agent);
  const first = model.requests('main')[0]!.view;
  expect(first.system).toContain('# Tool use');
  expect(first.tools.find((tool) => tool.name === 'Bash')?.description).toBe('Shell guidance for k3.2-flash');
  expect(first.tools.find((tool) => tool.name === 'Read')?.description).toBe('Cloud merged Read guidance.');
  expect(first.tools.find((tool) => tool.name === 'Agent')?.description).toBe('Cloud delegation guidance.');
  for (const name of localNames) {
    expect(first.tools.find((tool) => tool.name === name)?.description, name).toBe('Local lookup.');
  }
  expect(first.tools.some((tool) => tool.name === 'Unknown')).toBe(false);

  await agent.rpc.setModel({ model: 'pro' });
  await turn(agent);
  const second = model.requests('main')[1]!.view;
  expect(second.model).toBe('k3.1-pro');
  expect(second.tools.find((tool) => tool.name === 'Agent')?.description)
    .toContain('Cloud delegation guidance.\n\nDo not launch a subagent unless');
  expect(second.tools.filter((tool) => tool.name !== 'Agent')).toEqual(
    first.tools.filter((tool) => tool.name !== 'Agent'),
  );
});

test.for(['before', 'after'] as const)('resumes a /model binding %s the first turn', async (when, { agent, model, onTestFinished }) => {
  await agent.get(IAgentLoopService).ready();
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  if (when === 'after') {
    model.script(say('First.'));
    await turn(agent);
  }
  const resumed = await agent.resumeFromWire({
    beforeRestore: (fresh) => fresh.get(IAgentToolRegistryService).register(
      stubNativeTool({ name: 'mcp__docs__search', description: 'Local search.', execute: () => ({ output: 'OK' }) }),
      { source: 'mcp', disclosure: 'inline' },
    ),
  });
  onTestFinished(() => resumed.dispose());
  model.script(say('Resumed.'));
  await turn(resumed);
  const tools = model.requests('main').at(-1)!.view.tools;
  expect(tools.find((tool) => tool.name === 'Bash')?.description).toMatch(/^Shell guidance for /);
  const search = tools.find((tool) => tool.name === 'mcp__docs__search');
  if (when === 'before') expect(search?.description).toBe('Local search.');
  else expect(search).toBeUndefined();
});

test('keeps the same tools on a fork and cold resume even without the cloud rule', async ({ agent, model }) => {
  await agent.get(IAgentLoopService).ready();
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  const beforeFirstTurn = await agent.persistedWireRecords();
  model.script(say('First.'), say('Resumed.'));
  await turn(agent);
  const first = model.requests('main')[0]!.view;
  expect(first.tools.find((tool) => tool.name === 'Bash')?.description).toMatch(/^Shell guidance for /);

  const lifecycle = agent.get(IAgentLifecycleService);
  const fork = await lifecycle.fork(lifecycle.get(MAIN_AGENT_ID)!);
  const forkLoop = lifecycle.handleOf(fork.agentId)!.accessor.get(IAgentLoopService);
  expect(forkLoop.baselineTools()).toEqual(agent.get(IAgentLoopService).baselineTools());

  const resumed = createTestAgent(
    wireRecordPersistenceServices(new InMemoryWireRecordPersistence(beforeFirstTurn)),
    { model },
  );
  try {
    resumed.configure({ preserveProfile: true });
    await resumed.restorePersisted();
    await turn(resumed);
    expect(model.requests('main')[1]!.view.tools).toEqual(first.tools);
  } finally {
    await resumed.dispose();
  }
});

test('keeps a separately bound subagent on its local descriptions', async ({ agent, model }) => {
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  model.script(
    subagent({ prompt: 'Inspect the workspace.', description: 'scout', subagent_type: 'explore' }),
    say('Done.'),
  );
  model.lane('subagent').script(say('Done.'));
  await turn(agent);
  const main = model.requests('main')[0]!.view;
  const child = model.requests('subagent')[0]!.view;
  expect(main.tools.find((tool) => tool.name === 'Bash')?.description).toMatch(/^Shell guidance for /);
  expect(child.tools.find((tool) => tool.name === 'Bash')?.description).toContain('Execute a');
});

test('keeps Read on its local text-only description when ReadMediaFile is disabled', async ({ agent, model }) => {
  const loop = agent.get(IAgentLoopService);
  await loop.setModel('fast');
  loop.update({ disallowedTools: ['ReadMediaFile'] });
  model.script(say('Text only.'));
  await turn(agent);
  const request = model.requests('main')[0]!.view;
  expect(request.tools.find((tool) => tool.name === 'Bash')?.description).toBe('Shell guidance for k3.2-flash');
  expect(request.tools.find((tool) => tool.name === 'Read')?.description)
    .toContain('Read a UTF-8 or UTF-16 text file');
});
