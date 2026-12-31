import type { KapFrame } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, say, think, withUsage, type FakeProviderType, type ProtocolName } from '@moonshot-ai/testkit/model';
import { test as base, describe, expect } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

test('exposes the configured model alias and sends the wire model name through its provider', async ({ kap, model }) => {
  expect(await kap.rest.get('/api/v1/providers/testkit')).toMatchObject({ id: 'testkit', models: ['testkit'] });
  await kap.writeConfig( { ...fakeModelConfig(model, {
    type: 'openai',
    alias: 'e2e/stub',
    providerAlias: 'e2e',
    modelName: 'stub',
    maxContextSize: 128_000,
    apiKey: 'test-key',
  }), promptPrediction: { enabled: false } });
  await kap.restart();

  expect(await kap.rest.get('/api/v1/providers/e2e')).toMatchObject({ id: 'e2e', type: 'openai', models: ['e2e/stub'] });
  expect(await kap.rest.get('/api/v1/config')).toMatchObject({ default_model: 'e2e/stub' });
  model.script(say('ready'));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'check the selected model');
  await kap.waitIdle(session.id);
  expect(model.requests('main')).toMatchObject([{ authorization: 'Bearer test-key', view: { model: 'stub' } }]);
  expect((await kap.turns(session.id))[0]).toMatchObject({ outcome: 'completed' });
});

test('sets a model whose alias includes its provider through the catalog action', async ({ kap, model }) => {
  const alias = 'lab/blue';
  await kap.writeConfig( { ...fakeModelConfig(model, { alias, providerAlias: 'lab' }), promptPrediction: { enabled: false } });
  await kap.restart();
  expect(await kap.rest.get('/api/v1/auth')).toMatchObject({ models_ready: true });
  expect(await kap.rest.get('/api/v1/models')).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ model: alias })]) });
  expect(await kap.rest.post('/api/v1/models/' + encodeURIComponent(alias) + ':set_default')).toMatchObject({
    default_model: alias, model: { model: alias },
  });
  const provider = { id: 'lab', models: [alias] };
  expect(await kap.rest.get('/api/v1/providers')).toMatchObject({ items: expect.arrayContaining([expect.objectContaining(provider)]) });
  expect(await kap.rest.get('/api/v1/providers/lab')).toMatchObject(provider);
});

const PROVIDERS: ReadonlyArray<{ readonly type: FakeProviderType; readonly protocol: ProtocolName; readonly path: RegExp }> = [
  { type: 'kimi', protocol: 'openai', path: /^\/v1\/chat\/completions$/ },
  { type: 'openai', protocol: 'openai', path: /^\/v1\/chat\/completions$/ },
  { type: 'anthropic', protocol: 'anthropic', path: /^\/v1\/messages/ },
  { type: 'google-genai', protocol: 'google', path: /^\/v1beta\/models\/testkit-model:streamGenerateContent/ },
];

describe.each(PROVIDERS)('the engine talking to a $type provider', ({ type, protocol, path }) => {
  const test = base.extend<ScenarioFixtures>(scenarioFixtures({ provider: type }));

  test('decodes thinking, a tool call, its result and the final answer', async ({ kap, model }) => {
    model.script(
      withUsage({ input: 40, output: 8, cacheRead: 10 }, think('plan the call', bash(`echo via-${type}`, { text: 'Checking.' }))),
      say('all done'),
    );
    const session = await kap.createSession();

    await kap.prompt(session.id, 'go');
    await kap.waitIdle(session.id);

    const [first, second] = model.requests('main');
    expect(first).toMatchObject({ protocol, firstUserText: 'go' });
    expect(first?.path).toMatch(path);
    expect(first?.tools).toContain('Bash');
    const toolResult = second?.view.messages.find((message) => message.role === 'tool');
    expect(toolResult?.text).toContain(`via-${type}`);
    const [turn] = await kap.turns(session.id);
    expect(turn?.['outcome']).toBe('completed');
    const items = turn?.items ?? [];
    expect(items.find((item) => item.type === 'tool_call')).toMatchObject({ name: 'Bash', outcome: 'completed' });
    expect(items.filter((item) => item.type === 'assistant_message').map((item) => item['text'])).toEqual(['Checking.', 'all done']);
    expect(items.find((item) => item.type === 'reasoning')).toMatchObject({ text: 'plan the call' });
    expect(turn?.['steps']).toEqual(
      expect.arrayContaining([expect.objectContaining({ index: 1, usage: expect.objectContaining({ input_cache_read: 10, output: 8 }) })]),
    );
  });
});

describe.each(PROVIDERS)('the engine reading a $type stream split at random byte boundaries', ({ type }) => {
  const test = base.extend<ScenarioFixtures>(scenarioFixtures({ provider: type, modelOptions: { chunking: { seed: 20_261_119, maxBytes: 5 } } }));

  test('rebuilds multi-byte text, reasoning and tool arguments exactly', async ({ kap, model }) => {
    model.script(think('想一想🙂', bash('echo 你好，世界🙂', { text: '先检查一下。' })), say('完成了 ✅'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'go');
    await kap.waitIdle(session.id);

    const [turn] = await kap.turns(session.id);
    expect(turn?.['outcome']).toBe('completed');
    const items = turn?.items ?? [];
    expect(items.find((item) => item.type === 'reasoning')).toMatchObject({ text: '想一想🙂' });
    expect(items.find((item) => item.type === 'tool_call')).toMatchObject({ name: 'Bash', outcome: 'completed' });
    expect(model.requests('main')[1]?.view.messages.find((message) => message.role === 'tool')?.text).toContain('你好，世界🙂');
    expect(items.filter((item) => item.type === 'assistant_message').map((item) => item['text'])).toEqual(['先检查一下。', '完成了 ✅']);
  });
});

describe.each(PROVIDERS)('the engine keeping one prompt cache prefix with a $type provider', ({ type }) => {
  const test = base.extend<ScenarioFixtures>(scenarioFixtures({ provider: type, modelOptions: { checkPromptCache: true, reportCachedTokens: true } }));

  test('extends the previous request on every step and turn and records the cached tokens', async ({ kap, model }) => {
    model.script(bash(`echo cache-${type}`), say('first answer'), say('second answer'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'run it');
    await kap.waitIdle(session.id);
    await kap.prompt(session.id, 'run it again');
    await kap.waitIdle(session.id);

    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map(({ request, baseline, reusedFrom }) => ({ request, baseline, reusedFrom }))).toEqual([
      { request: main[0]?.request, baseline: undefined, reusedFrom: undefined },
      { request: main[1]?.request, baseline: main[0]?.request, reusedFrom: main[0]?.request },
      { request: main[2]?.request, baseline: main[1]?.request, reusedFrom: main[1]?.request },
    ]);
    expect(main.map((entry) => entry.break)).toEqual([undefined, undefined, undefined]);
    const [, second] = await kap.turns(session.id);
    expect(second?.['steps']).toEqual([expect.objectContaining({ usage: expect.objectContaining({ input_cache_read: main[2]?.reusedTokens }) })]);
    expect(main[2]?.reusedTokens).toBeGreaterThan(0);
  });
});

describe('renaming a provider', () => {
  test('keeps an open session on its model and answering when the provider is renamed by its display name', async ({ kap, model }) => {
    const config = fakeModelConfig(model, {
      type: 'openai',
      alias: 'alt/model-a',
      providerAlias: 'alt',
      modelName: 'model-a',
      maxContextSize: 128_000,
      apiKey: 'alt-key',
    });
    await kap.writeConfig( { ...config, promptPrediction: { enabled: false } });
    await kap.restart();
    model.script(say('before the rename'), say('after the rename'));
    const session = await kap.createSession({ agentConfig: { model: 'alt/model-a' } });
    await kap.prompt(session.id, 'first question');
    await kap.waitIdle(session.id);
    const socket = await kap.connect();
    await socket.subscribe(session.id);
    const isMainAgentFrame = (frame: KapFrame): boolean =>
      frame.type === 'agent' && frame['session_id'] === session.id && frame['agent_id'] === 'main';
    await socket.waitFor((frame) => isMainAgentFrame(frame) && frame['model'] === 'alt/model-a');

    const beforeRename = socket.mark();
    const renamed = await kap.rest.put<{ provider: { id: string; display_name?: string } }>('/api/v1/providers/alt', {
      type: 'openai',
      base_url: config.providers!['alt']!.baseUrl!,
      display_name: '我的网关',
      models: [{ model: 'model-a', max_context_size: 128_000 }],
    });
    expect(renamed.provider).toMatchObject({ id: 'alt', display_name: '我的网关' });

    await kap.prompt(session.id, 'second question');
    await socket.waitFor((frame) => frame.type === 'turn.ended' && frame['session_id'] === session.id, { after: beforeRename });
    await kap.waitIdle(session.id);
    const afterRename = socket.frames.slice(beforeRename).filter(isMainAgentFrame);
    expect(afterRename.filter((frame) => frame['missing_model'] !== undefined)).toEqual([]);
    expect((await kap.turns(session.id)).map((turn) => turn['outcome'])).toEqual(['completed', 'completed']);
    expect(model.requests('main').at(-1)).toMatchObject({ authorization: 'Bearer alt-key', view: { model: 'model-a' } });
    await socket.close();
  });
});
