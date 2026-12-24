import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory, startHttpFixture, writeKimiConfig, type HttpEndpoint, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, held, say as answer, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';

interface SessionAnswer {
  readonly sessionId: string;
  readonly configOptions: ReadonlyArray<{ readonly id: string; readonly currentValue: string }>;
}

const REMOVED = 'acme/removed';
const REMAINING = 'acme/remaining';
const SWITCHED = `Model "${REMOVED}" is no longer available. This session now uses "${REMAINING}".`;

describe('when a provider registry removes a model without naming a replacement', () => {
  let homeDir: string;
  let registry: HttpEndpoint;
  let llm: FakeModel;
  let client: TestClient | undefined;
  let provider: string;
  let offered: string[];

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-removed-model-'));
    provider = 'acme';
    offered = ['removed', 'remaining'];
    llm = createFakeModel({ models: ['removed', 'remaining'] });
    await llm.listen();
    registry = await startHttpFixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        [provider]: {
          id: provider,
          name: provider,
          api: llm.baseUrl,
          type: 'openai',
          models: Object.fromEntries(offered.map((id) => [id, { id }])),
        },
      }));
    });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await registry.close();
    await llm.close();
    await removeDirectory(homeDir);
  });

  function model(providerId: string, name: string): NonNullable<KimiConfig['models']>[string] {
    return { provider: providerId, model: name, maxContextSize: 131_072 };
  }

  function registryProvider(): NonNullable<KimiConfig['providers']> {
    return { acme: { type: 'openai', baseUrl: llm.baseUrl, extra: { registry: 'reg' } } };
  }

  function registryModels(): NonNullable<KimiConfig['models']> {
    return { [REMOVED]: model('acme', 'removed'), [REMAINING]: model('acme', 'remaining') };
  }

  async function boot(config: Partial<KimiConfig> = {}, clientCapabilities: object = {}): Promise<TestClient> {
    await writeConfig(config);
    return connect(clientCapabilities);
  }

  async function writeConfig(config: Partial<KimiConfig>): Promise<void> {
    await writeKimiConfig(homeDir, {
      defaultModel: REMOVED,
      providers: registryProvider(),
      models: registryModels(),
      extra: {
        provider_registries: { reg: { url: `${registry.origin}/api.json`, api_key: 'sk-test' } },
        model_catalog: { refresh_on_start: false },
      },
      ...config,
    });
  }

  async function connect(clientCapabilities: object = {}): Promise<TestClient> {
    client = await createTestClient({ homeDir, disableAuth: false });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities });
    return client;
  }

  async function removeModel(acp: TestClient): Promise<void> {
    offered = ['remaining'];
    const { failed } = await acp.server.klient.global.kosong.refreshProviders({ scope: 'all' });
    expect(failed).toEqual([]);
  }

  function open(acp: TestClient): Promise<SessionAnswer> {
    return acp.send('session/new', { cwd: homeDir, mcpServers: [] }) as Promise<SessionAnswer>;
  }

  function selected(answer: Pick<SessionAnswer, 'configOptions'>): string {
    return answer.configOptions.find((option) => option.id === 'model')!.currentValue;
  }

  async function switchReported(acp: TestClient): Promise<void> {
    expect(JSON.stringify(await acp.waitForSessionUpdate('agent_message_chunk'))).toContain('is no longer available');
  }

  function askedModels(): string[] {
    return llm.requests().map((request) => (JSON.parse(request.rawBody) as { model: string }).model);
  }

  function say(acp: TestClient, sessionId: string): Promise<unknown> {
    return acp.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  }

  it('opens a session on a remaining model instead of asking the user to sign in', async () => {
    const acp = await boot();
    await removeModel(acp);
    expect(await readFile(join(homeDir, 'config.toml'), 'utf8')).not.toContain('default_model');

    const session = await open(acp);

    expect(selected(session)).toBe(REMAINING);
    llm.script(answer('hello'));
    await expect(say(acp, session.sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
  });

  it('still asks the user to sign in when no remaining model has credentials', async () => {
    const acp = await boot({
      defaultModel: undefined,
      providers: { bare: { type: 'openai', baseUrl: llm.baseUrl } },
      models: { 'bare/one': model('bare', 'one') },
      extra: {},
    });

    await expect(open(acp)).rejects.toThrow('Authentication required');
  });

  it('still asks the user to sign in when the default model has no credentials but another provider does', async () => {
    const acp = await boot({
      defaultModel: 'bare/one',
      providers: {
        bare: { type: 'openai', baseUrl: llm.baseUrl },
        keyed: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' },
      },
      models: { 'bare/one': model('bare', 'one'), 'keyed/two': model('keyed', 'two') },
      extra: {},
    });

    await expect(open(acp)).rejects.toThrow('Authentication required');
  });

  it('moves an open session to a remaining model, says so, and answers the next message', async () => {
    const acp = await boot();
    const session = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    const { params } = await acp.waitForSessionUpdate('config_option_update');
    expect(selected((params as { update: Pick<SessionAnswer, 'configOptions'> }).update)).toBe(REMAINING);
    expect(JSON.stringify(await acp.waitForSessionUpdate('agent_message_chunk'))).toContain(JSON.stringify(SWITCHED).slice(1, -1));
    llm.script(answer('hello'));
    await expect(say(acp, session.sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
  });

  it('reports the switch as a notice to editors that show notices', async () => {
    const acp = await boot({}, { session: { notices: {} } });
    await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    const { params } = await acp.waitForSessionUpdate('notice');
    expect((params as { update: object }).update).toMatchObject({ severity: 'warning', title: 'Model switched', description: SWITCHED });
  });

  it('moves a saved session to a remaining model when it is loaded after the removal', async () => {
    const before = await boot();
    const { sessionId } = await open(before);
    llm.script(answer('hello'));
    await say(before, sessionId);
    await before.close();
    const acp = await connect();
    await removeModel(acp);

    const loaded = (await acp.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] })) as SessionAnswer;

    expect(selected(loaded)).toBe(REMAINING);
    llm.script(answer('hello again'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['removed', 'remaining']);
  });

  it('answers the next message after another program removed the model from the shared config', async () => {
    const acp = await boot();
    const session = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await writeConfig({ defaultModel: undefined, models: { [REMAINING]: model('acme', 'remaining') } });
    await switchReported(acp);

    llm.script(answer('hello'));
    await expect(say(acp, session.sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
  });

  it('waits for the running answer to end before it reports the switch as text', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    llm.script(held('answer', answer('hello')));
    const answered = say(acp, sessionId);
    await llm.hold('answer').reached();

    await removeModel(acp);
    const { params } = await acp.waitForSessionUpdate('config_option_update');
    expect(selected((params as { update: Pick<SessionAnswer, 'configOptions'> }).update)).toBe(REMAINING);
    await acp.send('session/list');
    expect(JSON.stringify(acp.sessionUpdates())).not.toContain('is no longer available');

    llm.hold('answer').release();
    await expect(answered).resolves.toMatchObject({ stopReason: 'end_turn' });
    const updates = JSON.stringify(acp.sessionUpdates());
    expect(updates.indexOf('is no longer available')).toBeGreaterThan(updates.indexOf('hello'));
  });

  it('does not report a switch the user has already replaced with their own pick', async () => {
    const kept = { [REMAINING]: model('acme', 'remaining'), 'acme/picked': model('acme', 'picked') };
    const acp = await boot({ models: { ...registryModels(), ...kept } });
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    llm.script(held('answer', answer('hello')));
    const answered = say(acp, sessionId);
    await llm.hold('answer').reached();
    await writeConfig({ defaultModel: undefined, models: kept });
    await acp.waitForSessionUpdate('config_option_update');

    await acp.send('session/set_model', { sessionId, modelId: 'acme/picked' });
    llm.hold('answer').release();
    await answered;

    expect(JSON.stringify(acp.sessionUpdates())).not.toContain('is no longer available');
  });

  it('recovers when the user sets a default model after the removal', async () => {
    const providers = { ...registryProvider(), other: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } } as const;
    const models = { 'other/remaining': model('other', 'remaining') };
    const acp = await boot({ providers, models: { ...registryModels(), ...models } });
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    await writeConfig({ defaultModel: undefined, providers, models });
    const main = acp.server.klient.session(sessionId).agent('main');
    await vi.waitFor(async () => {
      expect(await acp.server.klient.global.kosong.listModels()).toHaveLength(1);
    });
    expect(await main.getModel()).toBe(REMOVED);

    await writeConfig({ defaultModel: 'other/remaining', providers, models });
    await switchReported(acp);

    expect(await main.getModel()).toBe('other/remaining');
  });

  it('keeps a Kimi Code session where it is when the user signs out', async () => {
    const other = { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } as const;
    const models = { 'other/remaining': model('other', 'remaining') };
    const acp = await boot({
      defaultModel: 'other/remaining',
      providers: { 'managed:kimi-code': { type: 'kimi', baseUrl: llm.baseUrl, apiKey: 'sk-test' }, other },
      models: { 'kimi-code/removed': model('managed:kimi-code', 'removed'), ...models },
      extra: {},
    });
    const { sessionId } = await open(acp);
    await acp.send('session/set_model', { sessionId, modelId: 'kimi-code/removed' });

    await writeConfig({ defaultModel: 'other/remaining', providers: { other }, models, extra: {} });
    await vi.waitFor(async () => {
      expect(await acp.server.klient.global.kosong.listModels()).toHaveLength(1);
    });

    await expect(say(acp, sessionId)).rejects.toThrow('kimi-code/removed');
    expect(llm.requests()).toEqual([]);
  });

  it('turns thinking off when the remaining model does not support it', async () => {
    const acp = await boot({
      models: {
        [REMOVED]: { ...model('acme', 'removed'), capabilities: ['thinking'], supportEfforts: ['max'], defaultEffort: 'max' },
        [REMAINING]: model('acme', 'remaining'),
      },
    });
    const { sessionId } = await open(acp);
    await acp.send('session/set_config_option', { sessionId, configId: 'thinking', value: 'max' });

    await writeConfig({ defaultModel: undefined, models: { [REMAINING]: model('acme', 'remaining') } });
    await switchReported(acp);

    expect(await acp.server.klient.session(sessionId).agent('main').getThinking()).toBe('off');
  });

  it('opens a session on the next model when the first one cannot be used', async () => {
    const acp = await boot({
      defaultModel: undefined,
      providers: { keyed: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } },
      models: {
        'keyed/broken': { provider: 'keyed', model: 'broken' },
        'keyed/remaining': model('keyed', 'remaining'),
      },
      extra: {},
    });

    expect(selected(await open(acp))).toBe('keyed/remaining');
  });

  it('opens a session on the next provider when a model with credentials cannot be selected', async () => {
    const acp = await boot({
      defaultModel: undefined,
      providers: {
        aws: { type: 'bedrock' },
        keyed: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' },
      },
      models: { 'aws/one': model('aws', 'one'), 'keyed/remaining': model('keyed', 'remaining') },
      extra: {},
    });

    expect(selected(await open(acp))).toBe('keyed/remaining');
  });

  it('keeps a Kimi Code session on another Kimi Code model', async () => {
    const kimi = { 'managed:kimi-code': { type: 'kimi', baseUrl: llm.baseUrl, apiKey: 'sk-test' } } as const;
    const acp = await boot({
      defaultModel: 'kimi-code/removed',
      providers: kimi,
      models: { 'kimi-code/removed': model('managed:kimi-code', 'removed'), 'kimi-code/remaining': model('managed:kimi-code', 'remaining') },
      extra: {},
    });
    const { sessionId } = await open(acp);
    await writeConfig({
      defaultModel: undefined,
      providers: kimi,
      models: { 'kimi-code/remaining': model('managed:kimi-code', 'remaining') },
      extra: {},
    });
    await switchReported(acp);

    llm.script(answer('hello'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
  });

  it('prefers the same provider over a default model on another provider', async () => {
    const acp = await boot({
      defaultModel: 'other/one',
      providers: { ...registryProvider(), other: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } },
      models: { ...registryModels(), 'other/one': model('other', 'one') },
    });
    const { sessionId } = await open(acp);
    await acp.send('session/set_model', { sessionId, modelId: REMOVED });

    await removeModel(acp);
    await switchReported(acp);

    llm.script(answer('hello'));
    await say(acp, sessionId);
    expect(askedModels()).toEqual(['remaining']);
  });

  it('uses the default model when the provider has no other model', async () => {
    const acp = await boot({
      defaultModel: 'other/remaining',
      providers: { ...registryProvider(), other: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } },
      models: { ...registryModels(), 'other/remaining': model('other', 'remaining') },
    });
    const { sessionId } = await open(acp);
    await acp.send('session/set_model', { sessionId, modelId: REMOVED });

    provider = 'third';
    await removeModel(acp);
    await switchReported(acp);

    llm.script(answer('hello'));
    await say(acp, sessionId);
    expect(await acp.server.klient.session(sessionId).agent('main').getModel()).toBe('other/remaining');
  });

  it('picks a thinking level the remaining model supports', async () => {
    const thinking = (supportEfforts: string[]) => ({ capabilities: ['thinking'], supportEfforts, defaultEffort: supportEfforts[0] });
    const acp = await boot({
      providers: { acme: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } },
      models: {
        [REMOVED]: { ...model('acme', 'removed'), ...thinking(['max']) },
        [REMAINING]: { ...model('acme', 'remaining'), ...thinking(['low', 'medium']) },
      },
    });
    const { sessionId } = await open(acp);
    await acp.send('session/set_config_option', { sessionId, configId: 'thinking', value: 'max' });
    await writeConfig({
      defaultModel: undefined,
      providers: { acme: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } },
      models: { [REMAINING]: { ...model('acme', 'remaining'), ...thinking(['low', 'medium']) } },
    });
    await switchReported(acp);

    llm.script(answer('hello'));
    await say(acp, sessionId);

    expect(await acp.server.klient.session(sessionId).agent('main').getThinking()).toBe('low');
  });

  it('leaves an open session alone when only providers the user did not pick remain', async () => {
    const acp = await boot();
    const session = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    provider = 'other';
    await removeModel(acp);
    await acp.waitForSessionUpdate('config_option_update');

    await expect(say(acp, session.sessionId)).rejects.toThrow(`Model \\"${REMOVED}\\" is not configured`);
    expect(askedModels()).toEqual([]);
    expect(selected(await open(acp))).toBe('other/remaining');
  });
});
