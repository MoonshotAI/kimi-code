import { call, say, type ModelRequest } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { historyEntryFromContext } from '#/agent/loop/history';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentUserToolService } from '#/agent/userTool/userTool';
import { IConfigService } from '#/app/config/config';
import type { ModelRecord } from '#/features/providerCatalog/catalog/model/model';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';

import { MOCK_PROVIDER, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

type Agent = TestkitAgentFixtures['agent'];

const TEXT_ONLY_MODEL = {
  image_in: false,
  video_in: false,
  audio_in: false,
  thinking: false,
  tool_use: true,
  dynamically_loaded_tools: false,
};

async function runTurn(agent: Agent, text: string): Promise<void> {
  await agent.rpc.prompt({ input: [{ type: 'text', text }] });
  await agent.untilTurnEnd();
}

function textAddedSince(earlier: ModelRequest, later: ModelRequest): string {
  return later.view.messages
    .slice(earlier.view.messages.length)
    .map((message) => message.text)
    .join('\n');
}

function liveToolDescription(agent: Agent, name: string): string | undefined {
  return agent.toolsData().find((tool) => tool.name === name)?.description;
}

function requestToolDescription(request: ModelRequest, name: string): string | undefined {
  return request.view.tools.find((tool) => tool.name === name)?.description;
}

function liveToolActive(agent: Agent, name: string): boolean | undefined {
  return agent.toolsData().find((tool) => tool.name === name)?.active;
}

function maxOutputTokens(request: ModelRequest): number | undefined {
  const body = request.body as { max_tokens?: number; max_completion_tokens?: number };
  return body.max_completion_tokens ?? body.max_tokens;
}

async function refreshSessionModel(agent: Agent, change: (record: ModelRecord) => ModelRecord): Promise<void> {
  const config = agent.get(IConfigService);
  const models = config.get<Readonly<Record<string, ModelRecord>>>('models');
  const record = models[MOCK_PROVIDER.model];
  if (record === undefined) throw new Error(`the models section has no ${MOCK_PROVIDER.model} entry to refresh`);
  await config.replace('models', { ...models, [MOCK_PROVIDER.model]: change(record) });
}

function executableTool(name: string): AgentCoreTool<Record<string, unknown>> {
  return stubNativeTool({
  name,
  description: `${name} verification tool.`,
  parameters: { type: 'object', properties: {} },
  prepared: { description: `${name} verification tool.`, approvalRule: name },
  execute: async () => ({ output: 'ok' }),
});
}

function toolNames(request: ModelRequest): string[] {
  return request.view.tools.map((tool) => tool.name);
}

test('keeps turn and operation request tools frozen at the loop-start baseline', async ({ agent, model }) => {
  const loop = agent.get(IAgentLoopService);
  const registry = agent.get(IAgentToolRegistryService);
  const userTools = agent.get(IAgentUserToolService);

  model.script(say('turn one'), say('turn two'), say('turn three'), say('operation done'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
  await agent.untilTurnEnd();
  const first = toolNames(model.requests('main')[0]!);
  expect(first).toContain('Read');

  loop.update({ activeToolNames: [...first] });
  registry.register(executableTool('TowerMid'));
  loop.addActiveTool('TowerMid');
  userTools.register({
    name: 'UserMid',
    description: 'UserMid tool.',
    parameters: { type: 'object', properties: {} },
  });
  expect(loop.getActiveToolNames()).toContain('TowerMid');
  expect(loop.getActiveToolNames()).toContain('UserMid');

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
  await agent.untilTurnEnd();
  expect(toolNames(model.requests('main')[1]!)).toEqual(first);

  loop.removeActiveTool('Read');
  expect(loop.getActiveToolNames()).not.toContain('Read');

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'third' }] });
  await agent.untilTurnEnd();
  expect(toolNames(model.requests('main')[2]!)).toEqual(first);

  userTools.unregister('UserMid');
  const signal = new AbortController().signal;
  model.expectCacheBreak('the test sends its own messages through an operation request', { at: 'history' });
  agent.skipResumeCheck('the last request carries the operation request messages, not the conversation history a resume rebuilds');
  await loop.requester.with({
    content: { messages: [{ role: 'user', content: [{ type: 'text', text: 'summarize' }] }] },
    attributes: { kind: 'verify_active_tools' },
    policy: { retry: { maxAttemptsPerStep: 1 } },
  }).generate({}, { signal });
  const requests = model.requests('main');
  expect(requests).toHaveLength(4);
  expect(toolNames(requests[3]!)).toEqual(first);
});

test('keeps the compaction-style operation request prefix-aligned with the turn request', async ({
  agent,
  model,
}) => {
  const loop = agent.get(IAgentLoopService);
  const lookupTool: AgentCoreTool<{ query: string }> = stubNativeTool({
  name: 'Lookup',
  description: 'Look up a short test value.',
  parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    },
  prepared: { approvalRule: 'Lookup' },
  execute: async () => ({ output: 'lookup-result' }),
});
  agent.get(IAgentToolRegistryService).register(lookupTool);
  model.script(
    call('Lookup', { query: 'moon' }, { text: 'I will look it up.' }),
    say('The lookup result is lookup-result.'),
  );
  model.lane('compaction').script(say('summary'));

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Look up moon' }] });
  await agent.untilApproval(true);
  await agent.untilTurnEnd();
  expect(model.requests('main')).toHaveLength(2);
  const turn = model.requests('main')[1]!;

  loop.update({ activeToolNames: [...toolNames(turn), 'Lookup'] });
  loop.removeActiveTool('Read');
  expect(loop.getActiveToolNames()).not.toContain('Read');

  const instruction = createUserMessage('Compact the conversation.');
  const messages = [...loop.history(), instruction].map(historyEntryFromContext);
  const signal = new AbortController().signal;
  await loop.requester.with({
    content: { messages },
    attributes: { kind: 'compaction' },
    policy: { retry: { maxAttemptsPerStep: 1 } },
  }).generate({}, { signal });

  const operations = model.requests('compaction');
  expect(operations).toHaveLength(1);
  const operation = operations[0]!;
  expect(operation.view.system).toBe(turn.view.system);
  expect(operation.view.tools).toEqual(turn.view.tools);
  expect(operation.view.messages.length).toBe(turn.view.messages.length + 2);
  expect(operation.view.messages.slice(0, turn.view.messages.length)).toEqual(turn.view.messages);
});

test('keeps the tool list when a user tool is registered or removed between turns, and tells the model each time', async ({
  agent,
  model,
}) => {
  const userTools = agent.get(IAgentUserToolService);
  const parameters = { type: 'object', properties: {} };
  model.script(say('turn one'), say('turn two'), say('turn three'));

  await runTurn(agent, 'first');
  userTools.register({ name: 'UserMid', description: 'UserMid tool.', parameters });
  userTools.register({ name: 'UserKept', description: 'UserKept tool.', parameters });
  await runTurn(agent, 'second');
  userTools.unregister('UserMid');
  await runTurn(agent, 'third');

  const [first, second, third] = model.requests('main');
  expect(toolNames(first!)).not.toContain('UserMid');
  expect(second!.view.tools).toEqual(first!.view.tools);
  expect(third!.view.tools).toEqual(first!.view.tools);
  expect(textAddedSince(first!, second!)).toContain('UserMid');
  expect(textAddedSince(first!, second!)).toContain('UserKept');
  expect(textAddedSince(second!, third!)).toContain('UserMid');
});

test('keeps the tool list when the subagent model pool changes between turns, and announces the new pool without resending the Agent description', async ({
  agent,
  model,
}) => {
  const config = agent.get(IConfigService);
  await config.replace('models', {
    ...config.get<Readonly<Record<string, ModelRecord>>>('models'),
    'provider/vision': {
      provider: 'test-provider',
      model: 'vision-model',
      maxContextSize: 262_144,
      capabilities: ['image_in', 'tool_use'],
    },
  });
  await agent.get(IAgentLoopService).bindProfile({ profile: 'agent', model: MOCK_PROVIDER.model });
  model.script(say('turn one'), say('turn two'), say('turn three'));

  await runTurn(agent, 'first');
  await config.replace('secondaryModel', {
    defaultModel: 'provider/vision',
    models: { 'provider/vision': 'reads images' },
  });
  await runTurn(agent, 'second');
  await runTurn(agent, 'third');

  const [first, second, third] = model.requests('main');
  const liveAgent = liveToolDescription(agent, 'Agent');
  expect(liveAgent).toBeDefined();
  expect(liveAgent).toBe(requestToolDescription(first!, 'Agent'));
  expect(second!.view.tools).toEqual(first!.view.tools);
  expect(third!.view.tools).toEqual(first!.view.tools);
  expect(textAddedSince(first!, second!)).toContain('provider/vision');
  expect(textAddedSince(first!, second!)).not.toContain(liveAgent);
});

test('keeps the Read tool description when the Read limits change between turns, without a description reminder', async ({
  agent,
  model,
}) => {
  model.script(say('turn one'), say('turn two'), say('turn three'));

  await runTurn(agent, 'first');
  await agent.get(IConfigService).set('read', { maxChars: 12_345, defaultMaxChars: 6_789 });
  await runTurn(agent, 'second');
  await runTurn(agent, 'third');

  const [first, second, third] = model.requests('main');
  const liveRead = liveToolDescription(agent, 'Read');
  expect(liveRead).toBeDefined();
  expect(liveRead).not.toBe(requestToolDescription(first!, 'Read'));
  expect(second!.view.tools).toEqual(first!.view.tools);
  expect(third!.view.tools).toEqual(first!.view.tools);
  expect(textAddedSince(first!, second!)).not.toContain(liveRead);
});

test('keeps the tool list when a tool is disabled and enabled again in the configuration', async ({
  agent,
  model,
}) => {
  const config = agent.get(IConfigService);
  model.script(say('turn one'), say('turn two'), say('turn three'));

  await runTurn(agent, 'first');
  await config.set('tools', { disabled: ['Glob'] });
  await runTurn(agent, 'second');
  const globActiveWhileDisabled = liveToolActive(agent, 'Glob');
  await config.set('tools', { disabled: [] });
  await runTurn(agent, 'third');

  const [first, second, third] = model.requests('main');
  expect(globActiveWhileDisabled).toBe(false);
  expect(liveToolActive(agent, 'Glob')).toBe(true);
  expect(toolNames(first!)).toContain('Glob');
  expect(second!.view.tools).toEqual(first!.view.tools);
  expect(third!.view.tools).toEqual(first!.view.tools);
});

function expectRefreshConversation(model: TestkitAgentFixtures['model']): void {
  const requests = model.requests('main');
  const cache = model.promptCache().filter((entry) => entry.role === 'main');
  expect(requests).toHaveLength(3);
  const [first, second, third] = requests;
  expect(cache[0]?.cacheKey).toBeTruthy();
  expect(cache.map((entry) => entry.baseline)).toEqual([undefined, first!.index, second!.index]);
  expect(requests.map((request) => request.userTextsSinceReply)).toEqual([['first'], ['second'], ['third']]);
  expect(second!.texts('assistant')).toEqual(['turn one']);
  expect(third!.texts('assistant')).toEqual(['turn one', 'turn two']);
  expect(third!.view.messages.slice(0, second!.view.messages.length)).toEqual(second!.view.messages);
}

test('keeps the prefix when a model catalog refresh changes the thinking support or the context window of the session model', async ({
  agent,
  model,
}) => {
  agent.configure({ provider: MOCK_PROVIDER, modelCapabilities: TEXT_ONLY_MODEL });
  model.script(say('turn one'), say('turn two'), say('turn three'));

  await runTurn(agent, 'first');
  await refreshSessionModel(agent, (record) => ({
    ...record,
    maxContextSize: 64_000,
    capabilities: [...(record.capabilities ?? []), 'thinking'],
  }));
  await runTurn(agent, 'second');
  await runTurn(agent, 'third');

  const [first, second, third] = model.requests('main');
  expectRefreshConversation(model);
  expect(maxOutputTokens(first!)).toBeGreaterThan(64_000);
  expect(maxOutputTokens(third!)).toBe(64_000);
  expect(second!.view.tools).toEqual(first!.view.tools);
  expect(third!.view.tools).toEqual(first!.view.tools);
});

for (const capability of ['image_in', 'video_in']) {
  test(`keeps the tool list when a model catalog refresh gives the session model ${capability}`, async ({
    agent,
    model,
  }) => {
    agent.configure({ provider: MOCK_PROVIDER, modelCapabilities: TEXT_ONLY_MODEL });
    model.script(say('turn one'), say('turn two'), say('turn three'));

    await runTurn(agent, 'first');
    await refreshSessionModel(agent, (record) => ({
      ...record,
      capabilities: [...(record.capabilities ?? []), capability],
    }));
    await runTurn(agent, 'second');
    await runTurn(agent, 'third');

    const [first, second, third] = model.requests('main');
    expect(toolNames(first!)).toContain('Read');
    expect(toolNames(first!)).not.toContain('ReadMediaFile');
    expect(second!.view.tools).toEqual(first!.view.tools);
    expect(third!.view.tools).toEqual(first!.view.tools);
    expectRefreshConversation(model);
  });
}

test('breaks the prefix once when a catalog refresh adds select_tools for dynamically_loaded_tools', async ({
  agent,
  model,
}) => {
  agent.configure({ provider: MOCK_PROVIDER, modelCapabilities: TEXT_ONLY_MODEL });
  model.script(say('turn one'), say('turn two'), say('turn three'));

  await runTurn(agent, 'first');
  await refreshSessionModel(agent, (record) => ({
    ...record,
    capabilities: [...(record.capabilities ?? []), 'dynamically_loaded_tools'],
  }));
  await runTurn(agent, 'second');
  model.expectCacheBreak('a model catalog refresh added a tool to the request', { at: 'header' });
  await runTurn(agent, 'third');

  const [first, second, third] = model.requests('main');
  expect(toolNames(first!)).not.toContain('select_tools');
  expect(second!.view.tools).toEqual(first!.view.tools);
  expect(toolNames(third!)).toContain('select_tools');
  expectRefreshConversation(model);
  expect(third!.view.tools).toHaveLength(second!.view.tools.length + 1);
  expect(third!.view.tools.filter((item) => item.name !== 'select_tools')).toEqual(second!.view.tools);
  expect(third!.view.system).toBe(second!.view.system);
  expect(model.promptCache().find((entry) => entry.request === third!.index)?.break?.region).toBe('tools');
  expect(model.promptCache().filter((entry) => entry.role === 'main').map((entry) => entry.break?.part))
    .toEqual([undefined, undefined, 'header']);
});
