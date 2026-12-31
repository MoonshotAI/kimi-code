import { deferred } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, httpError, say } from '@moonshot-ai/testkit/model';
import { expect, test as base, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { WINDOWS_PATH_HINT } from '#/agent/tools/os/glob/glob';
import { MAX_MEDIA_MEGABYTES } from '#/features/media/tools/read-media-file/read-media-file';
import { IConfigService } from '#/app/config/config';
import { IModelSystemPromptService } from '#/app/modelSystemPrompt/modelSystemPrompt';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import {
  appService,
  createTestAgent,
  hostEnvironmentServices,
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

function cloudTemplates(descriptions: Record<string, string>) {
  return appService(IModelSystemPromptService, {
    _serviceBrand: undefined,
    resolveForModel: async () => ({ configVersion: 8, toolDescriptions: new Map(Object.entries(descriptions)) }),
  });
}

const compactionTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(
  cloudTemplates({ Bash: '命令'.repeat(25_000) }),
  {
    initialConfig: {
      models: {
        small: { provider: 'test-provider', model: 'small', maxContextSize: 100_000, capabilities: ['tool_use'] },
      },
    },
  },
));

compactionTest('recovers from a 413 when the bound Bash description fills half the context window', async ({ agent, model }) => {
  await agent.rpc.setModel({ model: 'small' });
  model.script(httpError(413, { message: 'Request Entity Too Large' }), say('Recovered.'));
  model.lane('compaction').script(say('Compacted summary.'));

  await turn(agent);

  expect(model.requests('compaction')).toHaveLength(1);
  expect(model.requests('main')).toHaveLength(2);
  expect(model.requests('main')[1]!.texts('user').join('\n')).toContain('Compacted summary.');
});

const templates = cloudTemplates({
  Bash: 'Use ${SHELL_NAME}. ${TIMEOUT_GUIDANCE}\n${BACKGROUND_GUIDANCE}\nKeep ${HOME}.\n',
  Read: 'Text ${DEFAULT_N_LINES} lines, ${DEFAULT_MAX_CHARS}/${MAX_CHARS} chars, media ${MAX_MEDIA_MEGABYTES}MB.',
  ReadMediaFile: 'Media ${MAX_MEDIA_MEGABYTES}MB.',
  Glob: 'Find files.${WINDOWS_PATH_HINT}',
});
const templateTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(templates, {
  initialConfig: {
    models: {
      vision: { provider: 'test-provider', model: 'vision', maxContextSize: 1_000_000, capabilities: ['image_in', 'tool_use'] },
    },
  },
}));

templateTest('renders cloud templates with the local shell, guidance and configured read limits', async ({ agent, model }) => {
  await agent.get(IConfigService).set('read', { defaultMaxChars: 4567, maxChars: 12345 });
  await agent.get(IAgentLoopService).setModel(MOCK_PROVIDER.model);
  model.script(say('Done.'));
  await turn(agent);
  const tools = model.requests('main')[0]!.view.tools;
  const bash = tools.find((tool) => tool.name === 'Bash')?.description;
  expect(bash).toMatch(/^Use bash\. Set `timeout`/);
  expect(bash).toContain('run_in_background=true');
  expect(bash).toMatch(/Keep \$\{HOME\}\.$/);
  expect(tools.find((tool) => tool.name === 'Read')?.description)
    .toBe(`Text 2000 lines, 4567/12345 chars, media ${MAX_MEDIA_MEGABYTES}MB.`);
  expect(tools.find((tool) => tool.name === 'Glob')?.description).toBe('Find files.');
});

templateTest('renders the media limit for a standalone ReadMediaFile', async ({ agent, model }) => {
  const loop = agent.get(IAgentLoopService);
  await loop.setModel('vision');
  loop.update({ disallowedTools: ['Read'] });
  model.script(say('Done.'));
  await turn(agent);
  expect(model.requests('main')[0]!.view.tools.find((tool) => tool.name === 'ReadMediaFile')?.description)
    .toBe(`Media ${MAX_MEDIA_MEGABYTES}MB.`);
});

const windowsTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(
  templates, hostEnvironmentServices('C:\\Users\\test', 'win32'),
));

windowsTest('renders the Windows path hint for Glob on a Windows host', async ({ agent, model }) => {
  await agent.get(IAgentLoopService).setModel(MOCK_PROVIDER.model);
  model.script(say('Done.'));
  await turn(agent);
  expect(model.requests('main')[0]!.view.tools.find((tool) => tool.name === 'Glob')?.description)
    .toBe(`Find files.${WINDOWS_PATH_HINT}`);
});

const invalidTemplateTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(cloudTemplates({
  Bash: '${BACKGROUND_GUIDANCE}'.repeat(150),
  Glob: '${WINDOWS_PATH_HINT}',
  Read: 'Valid description.',
})));

invalidTemplateTest('keeps the local descriptions when expansion is oversized or empty', async ({ agent }) => {
  const loop = agent.get(IAgentLoopService);
  await loop.ready();
  const local = loop.baselineTools();
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  expect(loop.baselineTools()).toEqual(local.map((tool) =>
    tool.name === 'Read' ? { ...tool, description: 'Valid description.' } : tool,
  ));
});

templateTest('renders a restored binding before the first turn and preserves the result afterwards', async ({ agent, model, onTestFinished }) => {
  await agent.get(IAgentLoopService).ready();
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  await agent.get(IConfigService).set('read', { defaultMaxChars: 111, maxChars: 222 });
  const resumed = await agent.resumeFromWire();
  onTestFinished(() => resumed.dispose());
  model.script(say('First.'), say('Resumed.'));
  await turn(resumed);
  const read = model.requests('main')[0]!.view.tools.find((tool) => tool.name === 'Read');
  expect(read?.description).toBe(`Text 2000 lines, 111/222 chars, media ${MAX_MEDIA_MEGABYTES}MB.`);

  await resumed.get(IConfigService).set('read', { defaultMaxChars: 333, maxChars: 444 });
  const settled = await resumed.resumeFromWire();
  onTestFinished(() => settled.dispose());
  await turn(settled);
  expect(model.requests('main')[1]!.view.tools.find((tool) => tool.name === 'Read')).toEqual(read);
});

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

test('keeps both instructions from the first model when selections overlap', async ({ agent, model, onTestFinished }) => {
  const started = deferred();
  const release = deferred();
  const prompts = vi.spyOn(agent.get(IModelSystemPromptService), 'resolveForModel')
    .mockImplementation(async ({ spec }) => {
      started.resolve();
      await release.promise;
      return {
        configVersion: 7,
        systemPrompt: `Instructions for ${spec.name}`,
        toolDescriptions: new Map([['Bash', `Shell for ${spec.name}`]]),
      };
    });
  onTestFinished(() => prompts.mockRestore());

  const first = agent.rpc.setModel({ model: 'fast' });
  await started.promise;
  const second = agent.rpc.setModel({ model: 'pro' });
  release.resolve();
  await Promise.all([first, second]);

  model.script(say('Done.'));
  await turn(agent);
  const request = model.requests('main')[0]!.view;
  expect(request.model).toBe('k3.1-pro');
  expect(request.system).toBe('Instructions for k3.2-flash');
  expect(request.tools.find((tool) => tool.name === 'Bash')?.description).toBe('Shell for k3.2-flash');
});

test('lets the next selection bind when the first binding fails', async ({ agent, model, onTestFinished }) => {
  const prompts = vi.spyOn(agent.get(IModelSystemPromptService), 'resolveForModel')
    .mockRejectedValueOnce(new Error('Binding failed'))
    .mockResolvedValueOnce({
      configVersion: 7,
      systemPrompt: 'Pro instructions.',
      toolDescriptions: new Map([['Bash', 'Pro shell.']]),
    });
  onTestFinished(() => prompts.mockRestore());

  const first = agent.rpc.setModel({ model: 'fast' });
  const second = agent.rpc.setModel({ model: 'pro' });
  const third = agent.rpc.setModel({ model: 'fast' });
  await expect(first).rejects.toThrow('Binding failed');
  await Promise.all([second, third]);

  model.script(say('Done.'));
  await turn(agent);
  const request = model.requests('main')[0]!.view;
  expect(request.model).toBe('k3.2-flash');
  expect(request.system).toBe('Pro instructions.');
  expect(request.tools.find((tool) => tool.name === 'Bash')?.description).toBe('Pro shell.');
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
  expect(search?.description).toBe(when === 'before' ? 'Local search.' : undefined);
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
